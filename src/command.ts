// The command-line entry point of a server installation: `node src/command.ts <subcommand> ...`. Each subcommand
// exits zero on success, 2 when it was not asked properly, and 1 with a one-line reason on any other failure, so
// that a deployment wrapper branches on the exit status alone.
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { request } from "node:https";
import { Readable, type Writable } from "node:stream";
import type { TLSSocket } from "node:tls";
import { pathToFileURL } from "node:url";
import { applicationVersion } from "./application-version.ts";
import { DamagedBackupArchive, MalformedKey, openBackupArchive, WrongRecoveryKey } from "./backup-archive.ts";
import {
  CertificateSetupRefused, certificateAuthorityFile, isServerAddress, renewServerCertificate, setUpCertificates, type CertificateLocations,
} from "./certificates.ts";
import { reportCrashes } from "./error-name.ts";
import { healthPath, type HealthReply } from "./health.ts";
import { keptSetupCode } from "./setup-code.ts";
import { nodeVersionRefusal } from "./node-runtime.ts";
import { listenerOrigin, readServerSettings } from "./server-settings.ts";
import type { Migration } from "./household-migrations.ts";
import { noOperationalLog, standardOutputLog, type OperationalLog } from "./operational-log.ts";
import type { DiagnosticsSectionSource } from "./diagnostics.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import type { AdministratorPasswordResetOptions } from "./administrator-password-reset.ts";
import { administratorPasswordLength, validAdministratorPasswordLength } from "./household.ts";
import type { UpdateEndingStep } from "./update-ending.ts";
import { installStepParts, versionPattern, type InstallStep, type InstallStepPartName, type InstallStepPartResult } from "./update-sequence.ts";
import {
  isUpdateRolledBackReason, updateEndingCommands, updateNotStartedReasons, updateRolledBackReasons, type LeftVersion,
} from "./updates.ts";

export type { InstallStep } from "./update-sequence.ts";

export interface CommandOptions {
  /**
   * The running Node version, checked against the supported range before anything else: `process.versions.node`
   * when run from a shell. A test brings its own to stand in for an unsupported runtime; without it nothing is checked.
   */
  nodeVersion?: string;
  /**
   * Where a command reads what must not be an argument, such as the recovery key: standard input when run from a
   * shell. Without it there is nothing to read.
   */
  input?: Readable;
  /** Where a prompt is written when the input is a terminal: standard error when run from a shell. */
  prompt?: Writable;
  /** The settings a command reads, as the server reads them: the environment when run from a shell. */
  environment?: Record<string, string | undefined>;
  /** The free space at a path, in bytes, for preparing an update. A test brings its own to stand in for a full disk. */
  freeSpace?: (path: string) => number;
  /**
   * The migrations of the installed version, for preparing and completing an update, for the schema version the
   * update command expects of it, and for diagnostics. A test brings its own to stand in for another build.
   */
  migrations?: readonly Migration[];
  /** The version installed. A test brings its own to stand in for another build. */
  version?: string;
  /**
   * The install step of the installation path, when the update command calls its parts from Node. Without it, the
   * update command answers a caller that performs the parts: it names the next part and is told the result.
   */
  installStep?: InstallStep;
  /**
   * The operational log, where each update step writes its line: standard output when run from a shell. Without
   * one nothing is logged.
   */
  log?: OperationalLog;
  /** Diagnostics sections registered beside the components' own. A test brings its own to stand in for a component's. */
  diagnosticsSections?: readonly DiagnosticsSectionSource[];
  /**
   * Tables declared to the credential registry beside the household store's own, for a restore. A test brings its
   * own, with the migration that adds them, to stand in for a component that stores a credential.
   */
  credentials?: readonly TableDeclaration[];
  /** The cost a new administrator password is hashed at, the server's own unless given. A test brings a small one. */
  passwordCost?: number;
  /** The system's temporary directory, for a restore onto a data directory not there yet. A test brings its own. */
  temporaryDirectory?: string;
  /**
   * Called after each step of completing or rolling back an update. A test throws from it to stand in for a power
   * cut there, and runs the command again to finish.
   */
  interruptUpdateEnding?: (step: UpdateEndingStep) => void;
}

export interface CommandResult {
  /** The exit status: zero when the command did what was asked, 2 when it was not asked properly, 1 otherwise. */
  status: number;
  /** What the command says: on failure, the reason in one line. */
  output: string;
}

type Command = (args: readonly string[], options: CommandOptions) => Promise<CommandResult>;

/** The flag that confirms a restore may set aside the household database already in the data directory. */
const replaceHouseholdFlag = "--replace-household";

/** The flag after which renew-certificate is given the program, and its arguments, that restarts the server. */
const restartFlag = "--restart";

/** How each subcommand is used, in the one usage line every misuse is answered with. */
const usage = "Usage: node src/command.ts <subcommand>. Subcommands: "
  + "health [--expect-version <version>] [--expect-schema-version <number>] [--wait <seconds>]; "
  + "diagnostics, which prints the diagnostics report without a running server; "
  + "open-archive <backup archive> <output file>, with the recovery key asked for at the prompt or read from standard input; "
  + `restore <backup archive> [${replaceHouseholdFlag}], with the server stopped and the recovery key asked for at the prompt or read from standard input; `
  + "benchmark-household [--seed <number>], which generates the benchmark household into a fresh data directory, with the "
  + "administrator password asked for at the prompt or read from standard input; "
  + "reset-administrator-password, with the server stopped and the new password asked for at the prompt or read from standard input; "
  + "back-up-now, which writes an on-demand backup archive to the backup destination with the server stopped; "
  + "prepare-update, with the server stopped; "
  + "complete-update, with the new version, once it passes the health command; "
  + `roll-back-update --reason <${Object.keys(updateRolledBackReasons).join(" | ")}>, with the previous version and the server stopped; `
  + `update --to <version> [--part <${installStepParts.join(" | ")}> --result <succeeded | failed>], with the installed version, `
  + "which prints the next part as its last line (next-part: stop | install <version> | start | check-health <version> <schema version>), "
  + "or the outcome after \"finished: \" once the update is finished, or the reason after \"stopped: \" when it stops with the update not finished; "
  + "set-up-certificates <address>, which issues the certificate authority and a server certificate for the server's LAN address "
  + "and changes nothing that exists; "
  + `renew-certificate [--address <address>] [${restartFlag} <program> [<argument>...]], which issues a new server certificate `
  + "from the same certificate authority, then restarts the server with the program given and checks its health; "
  + "setup-code, which shows the one-time setup code until the first administrator is claimed with it.";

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

async function checkHealth(options: NonNullable<ReturnType<typeof readHealthArguments>>, environment: Record<string, string | undefined>) {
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
 * Asks the running server for its health reply, and succeeds when the server is working and reports the version and
 * the schema version expected of it, when any is.
 */
const health: Command = async (args, { environment = {} }) => {
  const options = readHealthArguments(args);
  if (!options) return { status: 2, output: usage };
  try {
    return { status: 0, output: await checkHealth(options, environment) };
  } catch (error) {
    return { status: 1, output: error instanceof CommandFailure ? error.message : "OpenSkyframe could not complete the command." };
  }
};

/** A terminal that can stop showing what is typed into it. */
interface Terminal extends Readable {
  isTTY: true;
  setRawMode(raw: boolean): unknown;
}

function isTerminal(input: Readable): input is Terminal {
  return "isTTY" in input && input.isTTY === true && "setRawMode" in input && typeof input.setRawMode === "function";
}

class Interrupted extends Error {}

/** How long a command waits for each line it asks for, in minutes: time to get a key or a password from another room. */
const promptLimit = 15;

/** A line was not given within the limit, as when the terminal was closed and left the command running in a container. */
class PromptTimedOut extends Interrupted {}

/** What a command says when a line it asked for, named as in "recovery key", was not given in time. */
const promptTimedOut = (secret: string) => `No ${secret} was given within ${promptLimit} minutes. Run the command again.`;

/** The signals that ask a program to end, from a service manager, a container runtime, a closed terminal or a person. */
const endingSignals = ["SIGTERM", "SIGHUP", "SIGINT", "SIGQUIT"] as const;

/**
 * The next line of the input, as bytes, without its line break. The input is paused after it, and what a terminal
 * already sent beyond it is kept for the next line. At a terminal in raw mode the keys that a terminal acts on by
 * itself arrive as bytes: the backspace key takes the last character back, and Ctrl+C and Ctrl+D interrupt. So does
 * `ending`, and the time limit.
 */
function readLine(input: Readable, atTerminal: boolean, ending: AbortSignal) {
  return new Promise<Buffer>((resolve, reject) => {
    const line: number[] = [];
    const limit = setTimeout(() => fail(new PromptTimedOut()), promptLimit * 60_000);
    function stop() {
      clearTimeout(limit);
      ending.removeEventListener("abort", interrupt);
      input.off("data", read).off("end", end).off("error", fail);
      input.pause();
    }
    function interrupt() { fail(new Interrupted()); }
    function end() {
      stop();
      resolve(Buffer.from(line));
    }
    function fail(error: Error) {
      stop();
      reject(error);
    }
    function read(chunk: Buffer | string) {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      for (const [index, byte] of bytes.entries()) {
        if (byte === 0x0a || byte === 0x0d) {
          end();
          if (atTerminal && index + 1 < bytes.length) input.unshift(bytes.subarray(index + 1));
          return;
        }
        if (atTerminal && (byte === 0x03 || byte === 0x04)) return fail(new Interrupted());
        if (atTerminal && (byte === 0x7f || byte === 0x08)) {
          // A character outside ASCII is several bytes, of which every one but the first begins with the bits 10.
          while (line.length > 0 && (line.pop()! & 0xc0) === 0x80);
        } else {
          line.push(byte);
        }
      }
    }
    if (ending.aborted) return interrupt();
    ending.addEventListener("abort", interrupt);
    // Input that has ended says so only once.
    if (input.readableEnded || input.destroyed) return end();
    input.on("data", read).on("end", end).on("error", fail);
    // Reading does not go on by itself after a pause.
    input.resume();
  });
}

/**
 * Reads secrets from the input, each one line. At a terminal each is asked for at a prompt and none is shown as it is
 * typed, so that a secret is left neither on the screen nor in the shell's history. The terminal shows nothing typed
 * from before the first prompt until after the last line, and then again, however the reading ends.
 *
 * A signal to end interrupts the reading, and the command then ends by itself. Left to Node, it would put the terminal
 * back and pass the signal on, which does not end the first process of a container: the prompt would stay, and show
 * what is typed. A signal that no program can catch, SIGKILL, leaves the terminal as it is.
 */
async function readSecrets<Result>(
  { input = Readable.from([]), prompt }: CommandOptions, read: (ask: (label: string) => Promise<Buffer>, atTerminal: boolean) => Promise<Result>,
) {
  const terminal = isTerminal(input) ? input : undefined;
  const ending = new AbortController();
  const end = () => ending.abort();
  for (const signal of endingSignals) process.on(signal, end);
  try {
    terminal?.setRawMode(true);
    return await read(async (label) => {
      if (!terminal) return readLine(input, false, ending.signal);
      prompt?.write(label);
      try {
        return await readLine(terminal, true, ending.signal);
      } finally {
        prompt?.write("\n");
      }
    }, terminal !== undefined);
  } finally {
    terminal?.setRawMode(false);
    for (const signal of endingSignals) process.off(signal, end);
  }
}

/** One secret on a line of its own, such as a recovery key. */
async function readSecretLine(label: string, options: CommandOptions) {
  return (await readSecrets(options, (ask) => ask(label))).toString();
}

/**
 * The new administrator password: asked for twice at a terminal, since it is not shown, and read once from any other
 * input. It is kept to the last space as it was typed, as the setup page keeps it. What is not text, or holds a control
 * character other than a tab, such as an arrow key pressed at the prompt, is refused: it could not be typed on the
 * sign-in page, and would lock the administrator out. What is wrong with the first entry is said after the second, so
 * that a second one pasted along with it is neither shown nor left to the shell.
 */
function askNewPassword(options: CommandOptions): ReturnType<AdministratorPasswordResetOptions["askPassword"]> {
  const { min, max } = administratorPasswordLength;
  return readSecrets<Awaited<ReturnType<typeof askNewPassword>>>(options, async (ask, atTerminal) => {
    const typed = await ask(`New administrator password, ${min} to ${max} characters, not shown as you type: `);
    if (atTerminal && !typed.equals(await ask("New administrator password again: "))) return { notGiven: "passwords-differ" };
    if (typed.length === 0) return { notGiven: "no-password" };
    let password;
    try {
      password = new TextDecoder("utf-8", { fatal: true }).decode(typed);
    } catch {
      return { notGiven: "password-not-characters" };
    }
    if (/[\x00-\x08\x0a-\x1f\x7f-\x9f]/.test(password)) return { notGiven: "password-not-characters" };
    if (!validAdministratorPasswordLength(password)) return { notGiven: "password-length" };
    return { password };
  // Interrupted at the prompt, or an input that cannot be read, such as a terminal that was closed.
  }).catch((error: unknown) => ({ notGiven: error instanceof PromptTimedOut ? "prompt-timed-out" : "no-password" }));
}

function errorCode(error: unknown) {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

/** What a command that an update under way refuses says of it, given the version it is to, when that is known. */
function updateUnderWay(to?: string) {
  return `An update${to === undefined ? "" : ` to version ${to}`} is under way. Finish it first: run the update command `
    + `again${to === undefined ? "" : ` with --to ${to}`}.`;
}

/** Whether an argument is a recovery key, which a command refuses to take there. */
function givesRecoveryKey(args: readonly string[]) {
  return args.some((argument) => /age-secret-key-/i.test(argument));
}

const recoveryKeyAsArgument: CommandResult = {
  status: 2,
  output: "The recovery key must not be given as an argument, where other accounts and the shell's history can see it. Supply it at the prompt or on standard input.",
};

/** Opens a backup archive with the recovery key and writes the database it holds to a new file. */
const openArchive: Command = async (args, options) => {
  if (givesRecoveryKey(args)) return recoveryKeyAsArgument;
  const [archive, to] = args;
  if (args.length !== 2 || !archive || !to) return { status: 2, output: usage };
  let recoveryKey: string;
  try {
    recoveryKey = (await readSecretLine("Recovery key: ", options)).trim();
  } catch (error) {
    if (error instanceof PromptTimedOut) return { status: 1, output: `${promptTimedOut("recovery key")} Nothing was written.` };
    if (error instanceof Interrupted) return { status: 1, output: "No recovery key was given. Nothing was written." };
    throw error;
  }
  if (!recoveryKey) return { status: 1, output: "No recovery key was given. Supply it at the prompt or on standard input. Nothing was written." };
  try {
    await openBackupArchive({ archive, recoveryKey, to });
  } catch (error) {
    if (error instanceof WrongRecoveryKey || error instanceof DamagedBackupArchive) return { status: 1, output: `${error.message} Nothing was written.` };
    if (error instanceof MalformedKey) return { status: 1, output: `${error.message} Nothing was written.` };
    if (errorCode(error) === "EEXIST") return { status: 1, output: `${to} is already there. Give the name of a file that does not exist yet.` };
    if (errorCode(error) === "ENOENT") return { status: 1, output: `There is no backup archive at ${archive}, or no directory for ${to}. Nothing was written.` };
    // Any other reason is named by its code alone: a message from below could repeat what it was given.
    return { status: 1, output: `The backup archive could not be opened (${errorCode(error) ?? "unexpected failure"}). Nothing was written.` };
  }
  return { status: 0, output: `The backup archive was opened. The household database it holds is in ${to}.` };
};

/**
 * Restores a backup archive onto the data directory, with the server stopped or never started: the recovery key is
 * asked for at the prompt or read from standard input, and is written nowhere. Nothing in the data directory changes
 * until the whole archive has been checked.
 */
const restoreCommand: Command = async (args, options) => {
  const { environment = {}, migrations, credentials = [], log = noOperationalLog, temporaryDirectory } = options;
  if (givesRecoveryKey(args)) {
    log({ step: "restore", outcome: "refused", reason: "recovery-key-as-argument" });
    return recoveryKeyAsArgument;
  }
  const [archive, ...flags] = args;
  if (!archive || archive.startsWith("--") || flags.length > 1 || flags.some((flag) => flag !== replaceHouseholdFlag)) {
    return { status: 2, output: usage };
  }
  const { directory } = readServerSettings(environment);
  // Loaded only for the commands that open the household database, so that the others load no database module.
  const [{ restoreHousehold }, { credentialRegistry }] = await Promise.all([import("./restore.ts"), import("./household-store.ts")]);
  let restored;
  let timedOut = false;
  try {
    restored = await restoreHousehold({
      directory, archive, replaceHousehold: flags.length === 1, migrations, credentials: [...credentialRegistry, ...credentials], log, temporaryDirectory,
      askRecoveryKey: async () => {
        try {
          return (await readSecretLine("Recovery key: ", options)).trim() || undefined;
        } catch (error) {
          if (!(error instanceof Interrupted)) throw error;
          timedOut = error instanceof PromptTimedOut;
          return undefined;
        }
      },
    });
  } catch (error) {
    log({ step: "restore", outcome: "refused", reason: "not-restored" });
    // Named by its code alone: a message from below could repeat what it was given.
    return { status: 1, output: `The backup archive could not be restored (${errorCode(error) ?? "unexpected failure"}).` };
  }
  if (restored.outcome === "restored") {
    log({ step: "restore", outcome: "restored", archiveSchemaVersion: restored.archiveSchemaVersion, schemaVersion: restored.schemaVersion });
    const setAside = restored.setAside ? ` The household database that was in the data directory is set aside as ${restored.setAside}.` : "";
    return {
      status: 0,
      output: `The household was restored from the backup archive ${restored.archiveName}, made at ${new Date(restored.archiveMadeAt).toISOString()}, `
        + `and is at schema version ${restored.schemaVersion}.${setAside} Start the server. Each wall display must be paired again, `
        + "and each integration authorized again.",
    };
  }
  log({ step: "restore", outcome: "refused", reason: restored.reason });
  const said = restored.reason === "schema-version-newer"
    ? `The backup archive is at schema version ${restored.archiveSchemaVersion}, and this version of OpenSkyframe supports schema version `
      + `${restored.supported} at most. Restore it with that version of OpenSkyframe or a later one.`
    : restored.reason === "update-in-progress"
      ? updateUnderWay(restored.to)
      : {
        "archive-part-written": `${archive} is a part-written file left by an interrupted backup, not a backup archive.`,
        "archive-missing": `There is no backup archive at ${archive}.`,
        "update-unfinished": `An update is unfinished. End it with ${updateEndingCommands.complete} or ${updateEndingCommands.rollBack} before restoring.`,
        "directory-not-private": "Use a private data directory with permissions 0700.",
        "server-running": "A server is using the data directory. Stop it before restoring.",
        "household-exists": `There is a household database in the data directory. To set it aside and restore in its place, run the restore again with ${replaceHouseholdFlag}.`,
        "no-recovery-key": timedOut ? promptTimedOut("recovery key") : "No recovery key was given. Supply it at the prompt or on standard input.",
        "not-a-recovery-key": "That is not a recovery key. A recovery key begins with AGE-SECRET-KEY-1.",
        "wrong-recovery-key": "The recovery key does not open this backup archive.",
        "archive-damaged": "The backup archive is damaged or incomplete.",
        "not-a-household-archive": "The backup archive does not hold an OpenSkyframe household database.",
        "migration-failed": "The household database in the backup archive could not be brought to this version's schema version.",
      }[restored.reason];
  return { status: 1, output: `${said} Nothing was changed.` };
};

/**
 * Resets a forgotten administrator password with the server stopped: the new one is asked for at the prompt or read
 * from standard input, and stored in place of the old one.
 */
const resetAdministratorPasswordCommand: Command = async (args, options) => {
  const { environment = {}, migrations, credentials, log = noOperationalLog, passwordCost } = options;
  if (args.length !== 0) {
    log({ step: "reset-administrator-password", outcome: "refused", reason: "argument-given" });
    return {
      status: 2,
      output: "This command takes no argument. The new password must not be given as one, where other accounts and the shell's history can see it. "
        + "Supply it at the prompt or on standard input.",
    };
  }
  const { directory } = readServerSettings(environment);
  // Loaded only for the commands that open the household database, so that the others load no database module.
  const { resetAdministratorPassword } = await import("./administrator-password-reset.ts");
  let reset;
  try {
    reset = await resetAdministratorPassword({ directory, askPassword: () => askNewPassword(options), migrations, credentials, log, passwordCost });
  } catch (error) {
    log({ step: "reset-administrator-password", outcome: "refused", reason: "household-database-not-opened" });
    // Named by its code alone: a message from below could repeat what it was given.
    const code = errorCode(error);
    const advice = code === "EACCES" || code === "EPERM" ? " Run the command as the account the server runs as." : "";
    return { status: 1, output: `The household database could not be opened (${code ?? "unexpected failure"}).${advice} Nothing was changed.` };
  }
  if (reset.outcome === "reset") {
    log({ step: "reset-administrator-password", outcome: "reset" });
    return { status: 0, output: "The administrator password was reset. Start the server, then sign in with the new password." };
  }
  log({ step: "reset-administrator-password", outcome: "refused", reason: reset.reason });
  if (reset.reason === "not-stored") return { status: 1, output: "The new administrator password could not be stored. The old one stays in force." };
  const { min, max } = administratorPasswordLength;
  const said = reset.reason === "update-in-progress" ? updateUnderWay(reset.to) : {
    "no-household": "There is no administrator password to reset: the data directory holds no household database.",
    "household-not-claimed": "There is no administrator password to reset: the first administrator is not claimed yet.",
    "server-running": "A server is using the data directory. Stop it before resetting the administrator password.",
    "update-unfinished": `An update is unfinished. End it with ${updateEndingCommands.complete} or ${updateEndingCommands.rollBack} before resetting the administrator password.`,
    "no-password": "No new password was given. Supply it at the prompt or on standard input.",
    "prompt-timed-out": promptTimedOut("new password"),
    "password-length": `The new password must have ${min} to ${max} characters.`,
    "password-not-characters": "The new password holds something that is not a character, such as an arrow key, or is not UTF-8 text.",
    "passwords-differ": "The two passwords differ.",
  }[reset.reason];
  return { status: 1, output: `${said} Nothing was changed.` };
};

/**
 * Prepares an update with the server stopped, run with the version being left: the pre-update backup, the rollback
 * copy and the update hold. On failure the reason the update was not started is recorded for administration too.
 */
const prepareUpdateCommand: Command = async (args, { environment = {}, freeSpace, migrations, log = noOperationalLog }) => {
  if (args.length !== 0) return { status: 2, output: usage };
  const { directory, backupDestination } = readServerSettings(environment);
  // Loaded only for the commands that open the household database, so that the others load no database module.
  const [{ prepareUpdate }, { backupFailureReasons }] = await Promise.all([import("./update-preparation.ts"), import("./backups.ts")]);
  let prepared;
  try {
    prepared = await prepareUpdate({ directory, backupDestination, freeSpace, migrations, log });
  } catch {
    log({ step: "prepare-update", outcome: "refused", reason: "household-database-not-opened" });
    return { status: 1, output: "The update could not be prepared: the household database could not be opened. Nothing was changed." };
  }
  if (prepared.outcome === "prepared") {
    log({ step: "prepare-update", outcome: "prepared", version: prepared.hold.version, schemaVersion: prepared.hold.schemaVersion });
  } else if (prepared.outcome === "not-started") {
    log({ step: "prepare-update", outcome: "not-started", reason: prepared.reason, backupReason: prepared.backupFailureReason });
  } else {
    log({ step: "prepare-update", outcome: "refused", reason: prepared.reason });
  }
  if (prepared.outcome === "refused") {
    const said = {
      "no-household": "There is no household database in the data directory.",
      "server-running": "A server is using the data directory. Stop it before preparing an update.",
      "update-unfinished": `An update is unfinished. End it with ${updateEndingCommands.complete} or ${updateEndingCommands.rollBack} before preparing another.`,
    }[prepared.reason];
    return { status: 1, output: `${said} Nothing was changed.` };
  }
  if (prepared.outcome === "not-started") {
    const backupReason = prepared.backupFailureReason ? ` ${backupFailureReasons[prepared.backupFailureReason]}` : "";
    return { status: 1, output: `The update was not started. ${updateNotStartedReasons[prepared.reason]}${backupReason}` };
  }
  return {
    status: 0,
    output: `The update is prepared: the pre-update backup ${prepared.archive} was written, the rollback copy kept and the update hold placed `
      + `for version ${prepared.hold.version} at schema version ${prepared.hold.schemaVersion}.`,
  };
};

/**
 * Writes an on-demand backup archive to the backup destination with no server running, as "Back up now" in
 * administration does: the same checks, the same record of the run and the same log line.
 */
const backUpNowCommand: Command = async (args, { environment = {}, migrations, credentials = [], log = noOperationalLog }) => {
  if (args.length !== 0) return { status: 2, output: usage };
  const { directory, backupDestination } = readServerSettings(environment);
  // Loaded only for the commands that open the household database, so that the others load no database module.
  const [{ backUpOnDemand }, { backupFailureReasons }] = await Promise.all([import("./on-demand-backup.ts"), import("./backups.ts")]);
  let run;
  try {
    run = await backUpOnDemand({ directory, backupDestination, migrations, credentials, log });
  } catch {
    return { status: 1, output: "The backup was not written: the household database could not be opened." };
  }
  if (run.outcome === "succeeded") return { status: 0, output: `The backup archive ${run.name} was written to the backup destination.` };
  if (run.outcome === "failed") return { status: 1, output: `The backup was not written. ${backupFailureReasons[run.reason]}` };
  const said = {
    "no-household": "There is no household database in the data directory.",
    "server-running": "A server is using the data directory. Use Back up now in the Backups section of administration instead.",
    "update-unfinished": `An update is unfinished. End it with ${updateEndingCommands.complete} or ${updateEndingCommands.rollBack} before backing up.`,
  }[run.reason];
  return { status: 1, output: `${said} Nothing was written.` };
};

/**
 * Generates the benchmark household from a seed, the benchmark seed unless another is given, into the data directory,
 * which holds no household yet and no server is using. The household is claimed with the administrator password read
 * at the prompt or from standard input.
 */
const benchmarkHouseholdCommand: Command = async (args, options) => {
  const [flag, value, ...rest] = args;
  if (rest.length || (flag !== undefined && (flag !== "--seed" || value === undefined || !/^\d{1,9}$/.test(value)))) {
    return { status: 2, output: usage };
  }
  const { benchmarkSeed, loadBenchmarkHousehold } = await import("./benchmark-household.ts");
  const seed = value === undefined ? benchmarkSeed : Number(value);
  const { directory } = readServerSettings(options.environment ?? {});
  let administratorPassword: string;
  try {
    administratorPassword = await readSecretLine("Administrator password: ", options);
  } catch (error) {
    if (error instanceof PromptTimedOut) return { status: 1, output: `${promptTimedOut("administrator password")} Nothing was written.` };
    if (error instanceof Interrupted) return { status: 1, output: "No administrator password was given. Nothing was written." };
    throw error;
  }
  const loaded = await loadBenchmarkHousehold({ directory, seed, administratorPassword });
  if (loaded.status === "loaded") return { status: 0, output: `The benchmark household was generated from seed ${seed} into ${directory}.` };
  const { min, max } = administratorPasswordLength;
  const said = {
    "password-length": `Use an administrator password of ${min} to ${max} characters.`,
    "not-fresh": "The data directory already holds a household. Generate the benchmark household into a fresh data directory.",
    "server-running": "A server is using the data directory. Stop it, or generate the benchmark household into a fresh data directory.",
  }[loaded.reason];
  return { status: 1, output: `${said} Nothing was written.` };
};

const at = ({ version, schemaVersion }: LeftVersion) => `version ${version} at schema version ${schemaVersion}`;

/**
 * Completes an update with the new version, once it has migrated and passed the health command: the outcome is
 * recorded, the rollback copy and the update hold removed, and the running server accepts changes again.
 */
const completeUpdateCommand: Command = async (args, { environment = {}, migrations, version, log = noOperationalLog, interruptUpdateEnding }) => {
  if (args.length !== 0) return { status: 2, output: usage };
  const { directory } = readServerSettings(environment);
  // Loaded only for the commands that open the household database, so that the others load no database module.
  const { completeUpdate } = await import("./update-ending.ts");
  let completed;
  try {
    completed = completeUpdate({ directory, migrations, version, interrupt: interruptUpdateEnding });
  } catch {
    log({ step: "complete-update", outcome: "refused", reason: "household-database-not-opened" });
    return { status: 1, output: "The update could not be completed: the household database could not be opened. Nothing was changed." };
  }
  if (completed.outcome === "completed") {
    log({ step: "complete-update", outcome: "completed", ...completed.to });
  } else {
    log({ step: "complete-update", outcome: "refused", reason: completed.reason });
  }
  if (completed.outcome === "refused" && completed.reason === "schema-version-differs") {
    return {
      status: 1,
      output: `The household database is at schema version ${completed.schemaVersion}, and this version expects schema version ${completed.expected}. `
        + "Nothing was changed: the update is still unfinished.",
    };
  }
  if (completed.outcome === "refused") {
    const said = {
      "no-update": "There is no unfinished update to complete.",
      "hold-unreadable": `The update hold cannot be read, so the version being left is not known. End the update with ${updateEndingCommands.rollBack}.`,
      "no-household": "There is no household database in the data directory.",
      "rolled-back": `This update was already rolled back. Finish it with ${updateEndingCommands.rollBack}, which removes the update hold.`,
    }[completed.reason];
    return { status: 1, output: `${said} Nothing was changed.` };
  }
  return {
    status: 0,
    output: `The update is completed, from ${at(completed.from)} to ${at(completed.to)}. The rollback copy and the update hold are removed, and changes to the household are accepted again.`,
  };
};

function readRollBackArguments(args: readonly string[]) {
  const [flag, reason] = args;
  return args.length === 2 && flag === "--reason" && reason !== undefined && isUpdateRolledBackReason(reason) ? reason : undefined;
}

/**
 * Rolls back an update with the previous version and the server stopped: the rollback copy is put back as the
 * household database, the reason given is recorded, and the update hold removed. It needs no recovery key.
 */
const rollBackUpdateCommand: Command = async (args, { environment = {}, log = noOperationalLog, interruptUpdateEnding }) => {
  const reason = readRollBackArguments(args);
  if (!reason) return { status: 2, output: usage };
  const { directory } = readServerSettings(environment);
  const { rollBackUpdate } = await import("./update-ending.ts");
  let rolledBack;
  try {
    rolledBack = rollBackUpdate({ directory, reason, interrupt: interruptUpdateEnding });
  } catch {
    log({ step: "roll-back-update", outcome: "refused", reason: "rollback-copy-not-put-back" });
    return { status: 1, output: "The update could not be rolled back: the rollback copy could not be put back. The update is still unfinished." };
  }
  if (rolledBack.outcome === "rolled-back") {
    log({ step: "roll-back-update", outcome: "rolled-back", reason, ...rolledBack.to });
  } else {
    log({ step: "roll-back-update", outcome: "refused", reason: rolledBack.reason });
  }
  if (rolledBack.outcome === "refused") {
    const said = {
      "no-update": "There is no unfinished update to roll back.",
      "server-running": "A server is using the data directory. Stop it before rolling back an update.",
      "no-rollback-copy": "There is no rollback copy in the data directory to put back.",
      "rollback-copy-damaged": "The rollback copy failed its integrity check.",
    }[rolledBack.reason];
    return { status: 1, output: `${said} Nothing was changed.` };
  }
  return {
    status: 0,
    output: `The update is rolled back: the household database is back at ${at(rolledBack.to)}, and the update hold is removed. `
      + updateRolledBackReasons[reason],
  };
};

/**
 * Prints the Diagnostics report from the data directory without a running server, for a server that will not start.
 * The household database is read, never changed or migrated. A database newer than this version supports is reported
 * as far as this version can read it, and the command says so and fails.
 */
const diagnosticsCommand: Command = async (args, { environment = {}, migrations, version, diagnosticsSections }) => {
  if (args.length !== 0) return { status: 2, output: usage };
  const { directory, backupDestination, buildIdentity } = readServerSettings(environment);
  // Loaded only for the commands that open the household database, so that the others load no database module.
  const { diagnosticsReport, NoHouseholdDatabase, readDiagnostics } = await import("./diagnostics.ts");
  let diagnostics;
  try {
    diagnostics = readDiagnostics({ directory, migrations, version, backupDestination, buildIdentity, sections: diagnosticsSections });
  } catch (error) {
    if (error instanceof NoHouseholdDatabase) return { status: 1, output: error.message };
    return { status: 1, output: "The household database could not be read." };
  }
  return { status: diagnostics.newerThanSupported ? 1 : 0, output: diagnosticsReport(diagnostics) };
};

function readUpdateArguments(args: readonly string[]) {
  const asked: { to?: string; part?: InstallStepPartName; result?: InstallStepPartResult } = {};
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = [args[index], args[index + 1]];
    if (value === undefined) return undefined;
    if (flag === "--to" && asked.to === undefined && versionPattern.test(value)) asked.to = value;
    else if (flag === "--part" && asked.part === undefined && (installStepParts as readonly string[]).includes(value)) asked.part = value as InstallStepPartName;
    else if (flag === "--result" && asked.result === undefined && (value === "succeeded" || value === "failed")) asked.result = value;
    else return undefined;
  }
  const { to, part, result } = asked;
  if (to === undefined || (part === undefined) !== (result === undefined)) return undefined;
  return { to, told: part && result ? { part, result } : undefined };
}

/**
 * The update command: runs the update sequence to a version end to end. Given an installation path's install step,
 * it calls its parts from Node; otherwise it answers one question of a caller that performs them: told the result
 * of the last part, it runs the steps that follow with the installed version and names the next part, or says that
 * the update is finished. It exits zero only after a completed update, or when it names a part.
 */
const updateCommand: Command = async (args, options) => {
  const asked = readUpdateArguments(args);
  if (!asked || (options.installStep && asked.told)) return { status: 2, output: usage };
  const { askUpdate, finishedPrefix, nextPartLine, stoppedPrefix, updateThrough } = await import("./update-sequence.ts");
  if (options.installStep) return updateThrough(options.installStep, asked.to);
  const { environment = {}, freeSpace, migrations, version = applicationVersion, log = noOperationalLog } = options;
  const { directory } = readServerSettings(environment);
  const { supportedSchemaVersion } = await import("./household-migrations.ts");
  if (asked.told) log({ step: "update-part", outcome: asked.told.result, part: asked.told.part });
  const answer = await askUpdate({
    directory, to: asked.to, told: asked.told, version, schemaVersion: supportedSchemaVersion(migrations),
    run: (steps) => runCommand(steps, { environment, freeSpace, migrations, version, log }),
  });
  if ("next" in answer) return { status: 0, output: [...answer.lines, nextPartLine(answer.next)].join("\n") };
  if ("finished" in answer) {
    log({ step: "update", outcome: answer.status === 0 ? "completed" : "not-completed" });
    return { status: answer.status, output: [...answer.lines, finishedPrefix + answer.finished].join("\n") };
  }
  log({ step: "update", outcome: "stopped-unfinished" });
  return { status: 1, output: [...answer.lines, stoppedPrefix + answer.stopped].join("\n") };
};

/** The command that shows the setup code, as the installation's administrator runs it on the server. */
const setupCodeCommandLine = (environment: Record<string, string | undefined>) => `${readServerSettings(environment).commandLine} setup-code`;

/** The first line of what an unexpected error says, such as "EACCES: permission denied, open '…'". */
function oneLineReason(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0]?.trim() || "no reason was given.";
}

function certificateLocations(environment: Record<string, string | undefined>) {
  const { directory, certPath, keyPath, certificateAuthorityDirectory } = readServerSettings(environment);
  if (!certPath || !keyPath) return undefined;
  return { authorityDirectory: certificateAuthorityDirectory, certPath, keyPath, dataDirectory: directory };
}

const settingsForCertificates = "Set OPENSKYFRAME_TLS_CERT and OPENSKYFRAME_TLS_KEY to where the server reads its certificate and key.";

/** What every certificate command says about the certificate authority file, once there is one. */
function authorityFileLines(locations: CertificateLocations) {
  return [
    `The certificate authority file is ${certificateAuthorityFile(locations)}. Copy it over a trusted channel, such as a USB drive `
      + "you carry, to each device that opens OpenSkyframe, and trust it there to identify websites.",
    `The certificate authority's key stays in ${locations.authorityDirectory}, out of the server's reach.`,
  ];
}

/**
 * Issues the household's private certificate authority and a server certificate for the server's LAN address with
 * OpenSSL. Run again, it changes no key or certificate that exists and says so.
 */
const setUpCertificatesCommand: Command = async (args, { environment = {} }) => {
  const [address] = args;
  if (args.length !== 1 || !address || !isServerAddress(address)) return { status: 2, output: usage };
  const locations = certificateLocations(environment);
  if (!locations) return { status: 1, output: settingsForCertificates };
  let setUp;
  try {
    setUp = setUpCertificates(locations, address, environment, readServerSettings(environment).renewCommandLine);
  } catch (error) {
    return { status: 1, output: error instanceof CertificateSetupRefused ? error.message : `The certificates could not be issued: ${oneLineReason(error)}` };
  }
  const said = setUp.outcome === "unchanged"
    ? `The certificate authority and the server certificate for ${address} exist already. Nothing was changed. `
      + `To issue a new server certificate, run ${readServerSettings(environment).renewCommandLine}.`
    : setUp.authority === "issued"
      ? `The certificate authority and a server certificate for ${address} were issued.`
      : `A server certificate for ${address} was issued from the certificate authority already there.`;
  return {
    status: 0,
    output: [said, `The server certificate is ${locations.certPath} and its key ${locations.keyPath}.`, ...authorityFileLines(locations),
      `Once the server has started, show the one-time setup code with: ${setupCodeCommandLine(environment)}`].join("\n"),
  };
};

/** How long a restarted server has to answer its health check after a renewal, in seconds, once its restart has ended. */
const restartedHealthWait = 30;

/**
 * How long the program that restarts the server after a renewal has to end, in seconds. A restart through the native
 * package's service unit stops the server within systemd's default stop limit, 90 seconds, then starts it within the
 * unit's TimeoutStartSec, 90 seconds, which covers the unit's own health wait. It is apart from the health wait above.
 */
export const restartProgramLimit = 90 + 90;

function readRenewArguments(args: readonly string[]) {
  const restartAt = args.indexOf(restartFlag);
  const own = restartAt === -1 ? args : args.slice(0, restartAt);
  const restart = restartAt === -1 ? undefined : args.slice(restartAt + 1);
  if (restart && restart.length === 0) return undefined;
  if (own.length === 0) return { restart };
  const [flag, address] = own;
  if (own.length !== 2 || flag !== "--address" || !address || !isServerAddress(address)) return undefined;
  return { address, restart };
}

/**
 * Issues a new server certificate from the same certificate authority, so a device that trusts it needs no change;
 * then, given the program that restarts the server through the installation path's service manager, restarts it and
 * checks its health, which accepts exactly the new certificate.
 */
const renewCertificateCommand: Command = async (args, { environment = {} }) => {
  const asked = readRenewArguments(args);
  if (!asked) return { status: 2, output: usage };
  const locations = certificateLocations(environment);
  if (!locations) return { status: 1, output: settingsForCertificates };
  let address;
  try {
    address = renewServerCertificate(locations, asked.address, environment);
  } catch (error) {
    return { status: 1, output: error instanceof CertificateSetupRefused ? error.message : `The server certificate could not be renewed: ${oneLineReason(error)}` };
  }
  const lines = [`A new server certificate for ${address} was issued from the same certificate authority: `
    + "a device that trusts the certificate authority needs no change.", ...authorityFileLines(locations)];
  if (!asked.restart) {
    lines.push("Restart the server through its service manager, then run the health command: the server presents the new certificate once restarted.");
    return { status: 0, output: lines.join("\n") };
  }
  const [program = "", ...programArgs] = asked.restart;
  try {
    execFileSync(program, programArgs, { env: { PATH: process.env.PATH, ...environment }, stdio: "ignore", timeout: restartProgramLimit * 1000 });
  } catch {
    lines.push(`The server could not be restarted with ${program}. Restart it through its service manager: it presents the new certificate once restarted.`);
    return { status: 1, output: lines.join("\n") };
  }
  try {
    lines.push(`The server was restarted. ${await checkHealth({ wait: restartedHealthWait }, environment)}`);
    return { status: 0, output: lines.join("\n") };
  } catch (error) {
    lines.push(`The server was restarted, and its health check failed: ${error instanceof CommandFailure ? error.message : "it could not be asked."}`);
    return { status: 1, output: lines.join("\n") };
  }
};

/** Shows the one-time setup code the server keeps in the data directory, until it is used. */
const setupCodeCommand: Command = async (args, { environment = {} }) => {
  if (args.length !== 0) return { status: 2, output: usage };
  const { directory } = readServerSettings(environment);
  let code;
  try {
    code = keptSetupCode(directory);
  } catch {
    return { status: 1, output: `The setup code could not be read in ${directory}. Run the command as the account the server runs as, or as root.` };
  }
  if (!code) {
    return { status: 1, output: "There is no setup code: the first administrator is claimed already, or the server is not running. Start it and run the command again." };
  }
  return { status: 0, output: code };
};

const commands: Record<string, Command> = {
  health,
  diagnostics: diagnosticsCommand,
  update: updateCommand,
  "open-archive": openArchive,
  restore: restoreCommand,
  "reset-administrator-password": resetAdministratorPasswordCommand,
  "back-up-now": backUpNowCommand,
  "benchmark-household": benchmarkHouseholdCommand,
  "prepare-update": prepareUpdateCommand,
  [updateEndingCommands.complete]: completeUpdateCommand,
  [updateEndingCommands.rollBack]: rollBackUpdateCommand,
  "set-up-certificates": setUpCertificatesCommand,
  "renew-certificate": renewCertificateCommand,
  "setup-code": setupCodeCommand,
};

/** The name of every subcommand the release carries. */
export const commandNames: readonly string[] = Object.keys(commands);

/**
 * Runs one subcommand: its name first among the arguments, then its own arguments. On a Node version outside the
 * supported range it refuses before anything else, whatever was asked.
 */
export async function runCommand(args: readonly string[], options: CommandOptions): Promise<CommandResult> {
  const refusal = nodeVersionRefusal(options.nodeVersion, options.version);
  if (refusal) return { status: 1, output: refusal };
  const [name, ...rest] = args;
  const command = name === undefined ? undefined : Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) return { status: 2, output: usage };
  return command(rest, options);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  reportCrashes("The command");
  const { status, output } = await runCommand(process.argv.slice(2), {
    nodeVersion: process.versions.node, input: process.stdin, prompt: process.stderr, environment: process.env, log: standardOutputLog,
  });
  (status === 0 ? process.stdout : process.stderr).write(output + "\n");
  process.exitCode = status;
}
