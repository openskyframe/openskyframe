// The command-line entry point: `node src/command.ts <subcommand> ...`. Each subcommand exits zero on success and
// non-zero with a one-line reason on failure, so that a deployment wrapper branches on the exit status alone.
import type { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { DamagedBackupArchive, MalformedKey, openBackupArchive, WrongRecoveryKey } from "./backup-archive.ts";

export interface CommandOptions {
  /** Where a command reads what must not be an argument, such as the recovery key: standard input when run from a shell. */
  input: Readable;
  /** Where a prompt is written when the input is a terminal: standard error when run from a shell. */
  prompt?: Writable;
}

export interface CommandResult {
  /** The exit status: zero when the command did what was asked, 2 when it was not asked properly, 1 otherwise. */
  status: number;
  /** What the command says: on failure, the reason in one line. */
  output: string;
}

type Command = (args: readonly string[], options: CommandOptions) => Promise<CommandResult>;

/** A terminal that can stop showing what is typed into it. */
interface Terminal extends Readable {
  isTTY: true;
  setRawMode(raw: boolean): unknown;
}

function isTerminal(input: Readable): input is Terminal {
  return "isTTY" in input && input.isTTY === true && "setRawMode" in input && typeof input.setRawMode === "function";
}

class Interrupted extends Error {}

/**
 * The first line of the input. At a terminal it is asked for at a prompt and is not shown as it is typed, so that a
 * recovery key is left neither on the screen nor in the shell's history.
 */
async function readSecretLine(label: string, { input, prompt }: CommandOptions) {
  const terminal = isTerminal(input) ? input : undefined;
  if (terminal) {
    prompt?.write(label);
    terminal.setRawMode(true);
  }
  try {
    return await new Promise<string>((resolve, reject) => {
      let line = "";
      function finish(result: string | Error) {
        input.off("data", read).off("end", end).off("error", finish);
        input.pause();
        if (typeof result === "string") resolve(result);
        else reject(result);
      }
      function end() { finish(line); }
      function read(bytes: Buffer | string) {
        for (const character of bytes.toString()) {
          if (character === "\n" || character === "\r") return finish(line);
          if (terminal && (character === "\x03" || character === "\x04")) return finish(new Interrupted());
          if (terminal && (character === "\x7f" || character === "\b")) line = line.slice(0, -1);
          else line += character;
        }
      }
      input.on("data", read).on("end", end).on("error", finish);
    });
  } finally {
    if (terminal) {
      terminal.setRawMode(false);
      prompt?.write("\n");
    }
  }
}

function errorCode(error: unknown) {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

const openArchiveUsage = "Usage: open-archive <backup archive> <output file>. The recovery key is asked for at the prompt, or read from standard input.";

/** Opens a backup archive with the recovery key and writes the database it holds to a new file. */
const openArchive: Command = async (args, options) => {
  if (args.some((argument) => /age-secret-key-/i.test(argument))) {
    return {
      status: 2,
      output: "The recovery key must not be given as an argument, where other accounts and the shell's history can see it. Supply it at the prompt or on standard input.",
    };
  }
  const [archive, to] = args;
  if (args.length !== 2 || !archive || !to) return { status: 2, output: openArchiveUsage };
  let recoveryKey: string;
  try {
    recoveryKey = (await readSecretLine("Recovery key: ", options)).trim();
  } catch (error) {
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

const commands: Record<string, Command> = {
  "open-archive": openArchive,
};

/** Runs one subcommand: its name first among the arguments, then its own arguments. */
export async function runCommand(args: readonly string[], options: CommandOptions): Promise<CommandResult> {
  const [name, ...rest] = args;
  const command = name === undefined ? undefined : Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) return { status: 2, output: `Usage: node src/command.ts <subcommand>. Subcommands: ${Object.keys(commands).join(", ")}.` };
  return command(rest, options);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { status, output } = await runCommand(process.argv.slice(2), { input: process.stdin, prompt: process.stderr });
  (status === 0 ? process.stdout : process.stderr).write(output + "\n");
  process.exitCode = status;
}
