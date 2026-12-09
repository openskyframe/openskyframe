// The command-line entry point of a server installation: `node src/command.ts <command>`. Each command reads the
// settings the server reads, exits zero on success, and exits non-zero with a one-line reason on failure, so that
// a deployment wrapper branches on the exit status alone.
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:https";
import type { TLSSocket } from "node:tls";
import { pathToFileURL } from "node:url";
import { healthPath, type HealthReply } from "./health.ts";
import { listenerOrigin, readServerSettings } from "./server-settings.ts";

interface CommandResult {
  /** The exit status: zero on success. */
  status: number;
  /** One line: what was found, or the reason for the failure. */
  output: string;
}

const usage = "Usage: node src/command.ts health [--expect-version <version>] [--expect-schema-version <number>] [--wait <seconds>]";

/** A failure the command reports as its one-line reason. Waiting longer would not change it. */
class CommandFailure extends Error {}

/** How long the health command waits for a server to answer when it is not told, in seconds. */
const defaultHealthWait = 10;
/** The pause between two attempts to reach a server that has not answered, in milliseconds. */
const healthRetryPause = 100;
const maxHealthReplyBytes = 4 * 1024;

function readHealthArguments(args: readonly string[]) {
  const options: { expectedVersion?: string; expectedSchemaVersion?: number; wait: number } = { wait: defaultHealthWait };
  for (let index = 0; index < args.length; index += 2) {
    const value = args[index + 1];
    if (value === undefined) return undefined;
    if (args[index] === "--expect-version") options.expectedVersion = value;
    else if (args[index] === "--expect-schema-version" && /^\d+$/.test(value)) options.expectedSchemaVersion = Number(value);
    else if (args[index] === "--wait" && /^\d+(\.\d+)?$/.test(value)) options.wait = Number(value);
    else return undefined;
  }
  return options;
}

function isHealthReply(value: unknown): value is HealthReply {
  if (typeof value !== "object" || value === null) return false;
  const { status, version, schemaVersion } = value as Record<string, unknown>;
  return (status === "working" || status === "failing") && typeof version === "string"
    && (schemaVersion === undefined || typeof schemaVersion === "number");
}

/**
 * Sends one health request to the server's own listener, with the configured host name, and gives its reply, or
 * nothing when no server answered within the limit. The connection is accepted for exactly the configured
 * certificate and no other, whatever authority signed it, so the command needs no trust configuration; the request
 * holds no secret, and nothing of a reply is read before the certificate has been compared.
 */
function askHealth(listener: { host: string; port: number; hostName: string; certificate: X509Certificate }, limit: number) {
  return new Promise<HealthReply | undefined>((resolve, reject) => {
    const asked = request({
      host: listener.host, port: listener.port, path: healthPath, method: "GET", headers: { Host: listener.hostName },
      agent: false, rejectUnauthorized: false, timeout: Math.max(1, limit),
    }, (response) => {
      const presented = (response.socket as TLSSocket).getPeerX509Certificate();
      if (!presented?.raw.equals(listener.certificate.raw)) {
        asked.destroy();
        return reject(new CommandFailure("The server that answered presents a certificate that is not the configured one."));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= maxHealthReplyBytes) chunks.push(chunk);
      });
      response.on("error", () => resolve(undefined));
      response.on("end", () => {
        let reply: unknown;
        try {
          reply = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          // What answered is not a health reply.
        }
        if (isHealthReply(reply)) resolve(reply);
        else reject(new CommandFailure("The server that answered did not answer the health request. Check OPENSKYFRAME_ORIGIN."));
      });
    });
    asked.on("timeout", () => asked.destroy());
    asked.on("error", () => resolve(undefined));
    asked.on("close", () => resolve(undefined));
    asked.end();
  });
}

async function checkHealth(args: readonly string[], environment: Record<string, string | undefined>) {
  const options = readHealthArguments(args);
  if (!options) throw new CommandFailure(usage);
  const settings = readServerSettings(environment);
  if (settings.port === undefined) throw new CommandFailure("Use a valid OPENSKYFRAME_PORT.");
  if (!settings.certPath) throw new CommandFailure("Set OPENSKYFRAME_TLS_CERT to the certificate the server is configured with.");
  let certificate;
  let hostName;
  try {
    certificate = new X509Certificate(readFileSync(settings.certPath));
    hostName = new URL(settings.origin ?? listenerOrigin(settings.host, settings.port)).host;
  } catch {
    throw new CommandFailure("OPENSKYFRAME_TLS_CERT and OPENSKYFRAME_ORIGIN must be the certificate and the address the server is configured with.");
  }
  // A server that listens on every address is asked at this machine's own.
  const host = settings.host === "0.0.0.0" ? "127.0.0.1" : settings.host === "::" ? "::1" : settings.host;
  const listener = { host, port: settings.port, hostName, certificate };

  const deadline = Date.now() + options.wait * 1000;
  let reply = await askHealth(listener, deadline - Date.now());
  while (!reply && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(healthRetryPause, deadline - Date.now())));
    reply = await askHealth(listener, deadline - Date.now());
  }
  if (!reply) throw new CommandFailure(`No OpenSkyframe server answered the health request within ${options.wait} seconds.`);
  if (options.expectedVersion !== undefined && reply.version !== options.expectedVersion) {
    throw new CommandFailure(`The server reports version ${reply.version}, and version ${options.expectedVersion} was expected.`);
  }
  if (reply.status !== "working" || reply.schemaVersion === undefined) {
    throw new CommandFailure(`OpenSkyframe ${reply.version} is failing: it cannot read the household database.`);
  }
  if (options.expectedSchemaVersion !== undefined && reply.schemaVersion !== options.expectedSchemaVersion) {
    throw new CommandFailure(`The server reports schema version ${reply.schemaVersion}, and schema version ${options.expectedSchemaVersion} was expected.`);
  }
  return `OpenSkyframe ${reply.version} is working, at schema version ${reply.schemaVersion}.`;
}

/**
 * Runs a command with its arguments and the environment the settings are read from, and gives its exit status and
 * its one line of output. `health` asks the running server for its health reply and succeeds when the server is
 * working and reports the version and the schema version expected of it, when any is.
 */
export async function runCommand(
  [command, ...args]: readonly string[], { environment }: { environment: Record<string, string | undefined> },
): Promise<CommandResult> {
  try {
    if (command !== "health") throw new CommandFailure(usage);
    return { status: 0, output: await checkHealth(args, environment) };
  } catch (error) {
    return { status: 1, output: error instanceof CommandFailure ? error.message : "OpenSkyframe could not complete the command." };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { status, output } = await runCommand(process.argv.slice(2), { environment: process.env });
  if (status === 0) console.log(output);
  else console.error(output);
  process.exitCode = status;
}
