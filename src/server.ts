import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pathToFileURL } from "node:url";
import { openAdministration } from "./administration.ts";
import { applicationVersion } from "./application-version.ts";
import { nodeVersionRefusal } from "./node-runtime.ts";
import { systemBackupScheduleTimer } from "./backup-schedule.ts";
import { DataDirectoryInUse, dataDirectoryInUseText } from "./directory-lock.ts";
import { errorName, ownWords, reportCrashes } from "./error-name.ts";
import type { Migration } from "./household-migrations.ts";
import type { ProfileDeletionCheck } from "./household-profiles.ts";
import { noOperationalLog, standardOutputLog, type OperationalLog } from "./operational-log.ts";
import { loggedPath } from "./served-paths.ts";
import { listenerOrigin, readServerSettings } from "./server-settings.ts";
import { systemClock } from "./system-clock.ts";

interface ServerOptions {
  directory: string;
  host: string;
  port: number;
  certPath: string;
  keyPath: string;
  origin?: string;
  /** The commit this build was made from, when the deployment supplied it. */
  buildIdentity?: string;
  /** The backup destination the deployment configured, if any. */
  backupDestination?: string;
  /** The migrations this build of the server holds. A test brings its own to stand in for a later build. */
  migrations?: readonly Migration[];
  /** The operational log. The server's own main brings standard output; without one nothing is logged. */
  log?: OperationalLog;
  /** The version this build reports. A test brings its own to stand in for another build. */
  version?: string;
  /** The checks asked before a household profile is deleted. A test brings its own to stand in for a component that refuses. */
  profileDeletionChecks?: readonly ProfileDeletionCheck[];
  /** The text of the screensaver plugin that the wall displays run. A test brings its own. */
  screensaverPlugin?: string;
  /** The clock, in milliseconds, in place of the system's. A test brings its own. */
  now?: () => number;
}

const maxFormBytes = 8 * 1024;

async function readForm(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxFormBytes) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function reject(response: ServerResponse, status: number, message: string) {
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
  response.end(message);
}

/** What answers the listener's requests: one handler, opened once the listener knows its origin. */
export interface RequestHandler {
  /** `address` is the one the request's connection comes from, or null when the client was gone before it could be read. */
  handle(request: Request, address: string | null): Promise<Response>;
  close(): void;
}

/** The listener closes a connection after this long without activity. A long-lived reply sends something more often. */
const idleTimeout = 30_000;

/**
 * Sends a reply's body as the handler produces it, byte for byte. When the browser goes away before the body ends,
 * the body is cancelled, which the handler observes as its stream's cancellation.
 */
async function sendReply(reply: Response, response: ServerResponse) {
  if (response.destroyed) {
    // The browser went away while its request was answered.
    await reply.body?.cancel();
    return;
  }
  // As a list of names and values: a reply that sets two cookies has two headers of one name.
  response.writeHead(reply.status, [...reply.headers].flat());
  if (!reply.body) {
    response.end();
    return;
  }
  await pipeline(Readable.fromWeb(reply.body as NodeReadableStream<Uint8Array>), response);
}

/** The certificate or its key. The setting is named and not the path, which can hold any text. */
function readTlsFile(path: string, setting: "OPENSKYFRAME_TLS_CERT" | "OPENSKYFRAME_TLS_KEY") {
  try {
    return readFileSync(path);
  } catch (error) {
    throw new Error(`The file that ${setting} names could not be read.`, { cause: error });
  }
}

/** How many lines of failed requests are logged in each counted minute, so that a browser that asks for a failing page again and again fills no log. */
const failedRequestLines = 20;
const minute = 60_000;

/**
 * Logs failed requests, each by its path as the log may show it, and only so many of them in each counted minute: one is
 * counted from its first failed request, and the next from the first after it is over.
 */
function failedRequestLog(log: OperationalLog, now: () => number) {
  let since = -Infinity;
  let lines = 0;
  return (requested: string | undefined, outcome: "failed" | "cut-short", status: number, error?: string) => {
    const at = now();
    // A clock that was set back begins a new minute, too.
    if (at - since >= minute || at < since) {
      since = at;
      lines = 0;
    }
    lines += 1;
    if (lines <= failedRequestLines) log({ step: "request", outcome, path: loggedPath(requested), status, error });
    else if (lines === failedRequestLines + 1) log({ step: "request", outcome: "more-not-logged" });
  };
}

/** What a reply's sending fails with when the browser went away before or during it, rather than by a fault of the server's. */
const browserLeft: readonly string[] = ["ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_UNABLE_TO_PIPE"];

/** Starts the HTTPS listener and answers every request it accepts with the handler `open` returns for its origin. */
export async function startHttpsListener(
  options: Pick<ServerOptions, "host" | "port" | "certPath" | "keyPath" | "origin" | "log" | "now">,
  open: (origin: string) => RequestHandler,
) {
  const logFailedRequest = failedRequestLog(options.log ?? noOperationalLog, options.now ?? systemClock);
  const server = createServer({
    cert: readTlsFile(options.certPath, "OPENSKYFRAME_TLS_CERT"),
    key: readTlsFile(options.keyPath, "OPENSKYFRAME_TLS_KEY"),
    minVersion: "TLSv1.2",
    requestTimeout: 15_000,
    headersTimeout: 10_000,
  });
  server.setTimeout(idleTimeout);

  await new Promise<void>((resolve, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(options.port, options.host, () => {
      server.off("error", rejectListen);
      resolve();
    });
  });

  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("The HTTPS listener has no IP address.");
    const requestedOrigin = options.origin ?? listenerOrigin(options.host, address.port);
    const parsed = new URL(requestedOrigin);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.pathname !== "/"
      || parsed.search || parsed.hash || parsed.hostname === "0.0.0.0" || parsed.hostname === "[::]") {
      throw new Error("Set OPENSKYFRAME_ORIGIN to the HTTPS address that browsers use to reach this server.");
    }
    const origin = parsed.origin;
    const handler = open(origin);

    async function serve(request: IncomingMessage, response: ServerResponse) {
      // Read before anything is awaited: a connection that has closed no longer tells it. One that its client reset as it
      // asked tells none even here, nor when its TLS handshake ended (seen with Node 22 and 24).
      const address = request.socket.remoteAddress ?? null;
      if (request.headers.host?.toLowerCase() !== parsed.host || !request.url?.startsWith("/") || request.url.startsWith("//")) {
        return reject(response, 400, "Open the configured OpenSkyframe server address.");
      }
      if (request.method !== "GET" && request.method !== "POST") {
        return reject(response, 405, "Method unavailable.");
      }
      let body: string | undefined;
      if (request.method === "POST") {
        try {
          body = await readForm(request);
        } catch {
          // The browser went away before it had sent its form.
          return void response.destroy();
        }
        if (body === undefined) return reject(response, 413, "The form submission is too large.");
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const reply = await handler.handle(new Request(origin + request.url, { method: request.method, headers, body }), address);
      if (reply.status === 500) logFailedRequest(request.url, "failed", 500);
      try {
        await sendReply(reply, response);
      } catch (error) {
        // Before its first byte a reply that fails is a request that failed, as below.
        if (!response.headersSent) throw error;
        const name = errorName(error);
        if (reply.status !== 500 && !browserLeft.includes(name)) logFailedRequest(request.url, "cut-short", reply.status, name);
        response.destroy();
      }
    }

    server.on("request", (request, response) => {
      void serve(request, response).catch((error: unknown) => {
        logFailedRequest(request.url, "failed", 500, errorName(error));
        reject(response, 500, "OpenSkyframe could not complete the request.");
      });
    });

    return {
      origin,
      async close() {
        await new Promise<void>((resolve, rejectClose) => {
          server.close((error) => error ? rejectClose(error) : resolve());
        });
        handler.close();
      },
    };
  } catch (error) {
    server.close();
    throw error;
  }
}

export async function startAdministrationServer(options: ServerOptions) {
  let application: ReturnType<typeof openAdministration> | undefined;
  const listener = await startHttpsListener(options, (origin) => application = openAdministration({
    directory: options.directory, origin, buildIdentity: options.buildIdentity, migrations: options.migrations,
    version: options.version, backupScheduleTimer: systemBackupScheduleTimer, backupDestination: options.backupDestination,
    log: options.log, profileDeletionChecks: options.profileDeletionChecks, screensaverPlugin: options.screensaverPlugin, now: options.now,
  }));
  return {
    origin: listener.origin,
    get setupCode() { return application?.setupCode; },
    close: () => listener.close(),
  };
}

async function main() {
  // Before anything else: on a Node outside the supported range the server reads no setting and opens no data.
  const refusal = nodeVersionRefusal(process.versions.node);
  if (refusal) throw new Error(refusal);
  // The first line, before the settings are read and the household database is migrated, so a start that fails
  // still shows which version failed.
  console.log(`OpenSkyframe ${applicationVersion} is starting.`);
  const { directory, host, port, certPath, keyPath, origin, buildIdentity, backupDestination, commandLine } = readServerSettings(process.env);
  if (!certPath || !keyPath || port === undefined) {
    throw new Error("Set OPENSKYFRAME_TLS_CERT and OPENSKYFRAME_TLS_KEY and use a valid OPENSKYFRAME_PORT.");
  }
  const running = await startAdministrationServer({
    directory, host, port, certPath, keyPath, origin, buildIdentity, backupDestination, log: standardOutputLog,
  });
  const stop = () => {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    void running.close().catch(() => { process.exitCode = 1; });
  };
  // Listened for before the server says it is available: a signal with no listener ends the process at once, as a
  // power cut does, and the stop line is never written.
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  console.log(`OpenSkyframe ${applicationVersion} is available at ${running.origin}/`);
  // The setup code is never printed: the log a service manager or container runtime collects would keep it. It is
  // kept in an owner-only file in the data directory, which the setup-code command shows.
  if (running.setupCode) console.log(`The first administrator is not claimed yet. Show the one-time setup code with: ${commandLine} setup-code`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  reportCrashes("OpenSkyframe");
  try {
    await main();
  } catch (error) {
    console.error(error instanceof DataDirectoryInUse ? dataDirectoryInUseText : ownWords(error) ?? `OpenSkyframe could not start: ${errorName(error)}.`);
    process.exitCode = 1;
  }
}
