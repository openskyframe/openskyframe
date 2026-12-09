import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import { pathToFileURL } from "node:url";
import { openAdministration } from "./administration.ts";
import { applicationVersion } from "./application-version.ts";
import { nodeVersionRefusal } from "./node-runtime.ts";
import { systemBackupScheduleTimer } from "./backup-schedule.ts";
import { systemGoogleSyncTimer, systemGoogleTransport, type GoogleSyncTimer, type GoogleTransport } from "./google-transport.ts";
import type { Migration } from "./household-migrations.ts";
import { standardOutputLog, type OperationalLog } from "./operational-log.ts";
import { listenerOrigin, readServerSettings } from "./server-settings.ts";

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
  /**
   * The function through which every request to Google goes. The server's own main brings the built-in HTTP client;
   * a test brings a fake Google. Without one no request reaches Google.
   */
  googleTransport?: GoogleTransport;
  /** Starts Google calendar sync cycles. The server's own main brings the system timer; without one no cycle runs on a timer. */
  googleSyncTimer?: GoogleSyncTimer;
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

export async function startAdministrationServer(options: ServerOptions) {
  const server = createServer({
    cert: readFileSync(options.certPath),
    key: readFileSync(options.keyPath),
    minVersion: "TLSv1.2",
    requestTimeout: 15_000,
    headersTimeout: 10_000,
  });
  server.setTimeout(30_000);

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
    const application = openAdministration({
      directory: options.directory, origin, buildIdentity: options.buildIdentity, migrations: options.migrations,
      version: options.version, backupScheduleTimer: systemBackupScheduleTimer, backupDestination: options.backupDestination,
      log: options.log, googleTransport: options.googleTransport, googleSyncTimer: options.googleSyncTimer,
    });

    async function serve(request: IncomingMessage, response: ServerResponse) {
      if (request.headers.host?.toLowerCase() !== parsed.host || !request.url?.startsWith("/") || request.url.startsWith("//")) {
        return reject(response, 400, "Open the configured OpenSkyframe server address.");
      }
      if (request.method !== "GET" && request.method !== "POST") {
        return reject(response, 405, "Method unavailable.");
      }
      let body: string | undefined;
      if (request.method === "POST") {
        body = await readForm(request);
        if (body === undefined) return reject(response, 413, "The form submission is too large.");
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      const result = await application.handle(new Request(origin + request.url, { method: request.method, headers, body }));
      const content = await result.text();
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(content);
    }

    server.on("request", (request, response) => {
      void serve(request, response).catch(() => {
        if (!response.headersSent) reject(response, 500, "OpenSkyframe could not complete the request.");
        else response.destroy();
      });
    });

    return {
      origin,
      get setupCode() { return application.setupCode; },
      async close() {
        await new Promise<void>((resolve, rejectClose) => {
          server.close((error) => error ? rejectClose(error) : resolve());
        });
        application.close();
      },
    };
  } catch (error) {
    server.close();
    throw error;
  }
}

async function main() {
  // Before anything else: on a Node outside the supported range the server reads no setting and opens no data.
  const refusal = nodeVersionRefusal(process.versions.node);
  if (refusal) throw new Error(refusal);
  // The first line, before the settings are read and the household database is migrated, so a start that fails
  // still shows which version failed.
  console.log(`OpenSkyframe ${applicationVersion} is starting.`);
  const { directory, host, port, certPath, keyPath, origin, buildIdentity, backupDestination } = readServerSettings(process.env);
  if (!certPath || !keyPath || port === undefined) {
    throw new Error("Set OPENSKYFRAME_TLS_CERT and OPENSKYFRAME_TLS_KEY and use a valid OPENSKYFRAME_PORT.");
  }
  const running = await startAdministrationServer({
    directory, host, port, certPath, keyPath, origin, buildIdentity, backupDestination, log: standardOutputLog,
    googleTransport: systemGoogleTransport, googleSyncTimer: systemGoogleSyncTimer,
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
  // Standard output carries the operational log, which is collected and kept: the setup code is written apart from it.
  if (running.setupCode) console.error(`One-time administrator setup code: ${running.setupCode}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "OpenSkyframe could not start.");
    process.exitCode = 1;
  }
}
