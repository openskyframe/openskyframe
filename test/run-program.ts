// The programs the install check and the soak test run beside themselves, such as ssh, docker and sudo: one at a time,
// for what they print, and never for longer than the time given.
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type RunProgramOptions = {
  /** How long it may take, in milliseconds. It is then killed. */
  timeout: number;
  /** What is written to its standard input. */
  input?: string;
  cwd?: string;
  /**
   * Runs it in a session of its own, so that Ctrl-C at the terminal, which ends every program of the terminal's process
   * group, leaves it to end by itself. It has no terminal to ask for a password then.
   */
  ownGroup?: boolean;
  /**
   * Leaves it to finish when this process ends before it does, as a server that is being restarted would otherwise stay
   * down. Nothing then ends it at its time limit. Any other program is ended with this process.
   */
  outlives?: boolean;
};

/** What a command is run with beside its time limit, by an adapter that knows what the command does. */
export type CommandOptions = Pick<RunProgramOptions, "outlives">;

/** Kills a program, and with a process group of its own what it started too. */
function kill(child: ChildProcess, ownGroup: boolean) {
  try {
    if (ownGroup && child.pid) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch { /* It ended meanwhile. */ }
}

/** What ends each running program that does not outlive this process. */
const endsWithThisProcess = new Set<() => void>();
process.on("exit", () => { for (const end of endsWithThisProcess) end(); });

/** A file with no name, which is gone once nothing has it open: this process and the program that prints to it. */
function namelessFile() {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-command-"));
  try {
    return openSync(join(directory, "printed"), "wx+");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** All that a file holds, from its start, wherever the program that shares it with this process has got to; then closes it. */
function readAndClose(file: number) {
  const held = Buffer.alloc(fstatSync(file).size);
  let read = 0;
  for (let more = -1; more !== 0 && read < held.length; read += more) more = readSync(file, held, read, held.length - read, read);
  closeSync(file);
  return held.toString("utf8", 0, read);
}

/**
 * Runs a program and resolves with what it printed. Rejects when it could not be started, failed or ran out of time,
 * with its command and its last line of standard error as the message, and its `code`, `signal` and `stderr`.
 */
export function runProgram(program: string, args: readonly string[], options: RunProgramOptions): Promise<string> {
  const { timeout, input = "", cwd, ownGroup = false, outlives = false } = options;
  return new Promise((resolve, reject) => {
    // One that outlives this process prints to files: a pipe nobody reads any more would end it as it prints.
    const printed = outlives ? { stdout: namelessFile(), stderr: namelessFile() } : undefined;
    const child = spawn(program, args, { stdio: ["pipe", printed?.stdout ?? "pipe", printed?.stderr ?? "pipe"], cwd, detached: ownGroup });
    const end = () => kill(child, ownGroup);
    if (!outlives) endsWithThisProcess.add(end);
    let stdout = "";
    let stderr = "";
    let late = "";
    // Killed and not asked to end: an ssh whose machine has gone may never answer to being asked.
    const timer = setTimeout(() => {
      late = `it did not end within ${timeout / 1000} s`;
      end();
      // What it started may hold its output open for longer.
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, timeout);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    const over = () => {
      clearTimeout(timer);
      endsWithThisProcess.delete(end);
      if (!printed) return;
      stdout = readAndClose(printed.stdout);
      stderr = readAndClose(printed.stderr);
    };
    let started = true;
    child.on("error", (error) => {
      if (child.pid !== undefined) return;
      started = false;
      over();
      reject(error);
    });
    child.on("close", (code, signal) => {
      if (!started) return;
      over();
      if (code === 0 && !late) return resolve(stdout);
      const said = stderr.trim().split("\n").at(-1) || late;
      reject(Object.assign(new Error(`${[program, ...args].join(" ")} failed${said ? `: ${said}` : ""}`), { code, signal, stderr }));
    });
    child.stdin!.on("error", () => undefined);
    child.stdin!.end(input);
  });
}
