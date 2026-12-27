// The programs the install check and the soak test run beside themselves, such as ssh, docker and sudo: one at a time,
// for what they print, and never for longer than the time given.
import { spawn } from "node:child_process";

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
};

/**
 * Runs a program and resolves with what it printed. Rejects when it could not be started, failed or ran out of time,
 * with its command and its last line of standard error as the message, and its `code`, `signal` and `stderr`.
 */
export function runProgram(program: string, args: readonly string[], { timeout, input = "", cwd, ownGroup = false }: RunProgramOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"], cwd, detached: ownGroup });
    let stdout = "";
    let stderr = "";
    let late = "";
    // Killed and not asked to end: an ssh whose machine has gone may never answer to being asked.
    const timer = setTimeout(() => {
      late = `it did not end within ${timeout / 1000} s`;
      try {
        if (ownGroup && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch { /* It ended as its time ran out. */ }
      // What it started may hold its output open for longer.
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeout);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0 && !late) return resolve(stdout);
      const said = stderr.trim().split("\n").at(-1) || late;
      reject(Object.assign(new Error(`${[program, ...args].join(" ")} failed${said ? `: ${said}` : ""}`), { code, signal, stderr }));
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}
