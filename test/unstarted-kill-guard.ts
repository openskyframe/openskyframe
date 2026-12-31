// Loaded with --import before a program under test: a stop signal for a child process that never started is written to
// the error stream and never sent. Such a child has no process ID, and some versions of Node, 22.23.5 among them, then signal an
// arbitrary process ID, or 0, which is the program's whole process group: a test without this could end its own runner.
import { ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

/** The options for Node that load this file into a program. */
export const unstartedKillGuard = ["--import", fileURLToPath(import.meta.url)];
/** Written once the guard is in place. */
export const guardInPlace = "unstarted-kill-guard: in place";
/** Written, with the signal, in place of sending it. */
export const killedUnstarted = "unstarted-kill-guard: a program that never started was to be sent";

if (process.execArgv.includes(unstartedKillGuard[1]!)) {
  const kill = ChildProcess.prototype.kill;
  ChildProcess.prototype.kill = function (signal) {
    if (this.pid !== undefined) return kill.call(this, signal);
    console.error(`${killedUnstarted} ${signal ?? "SIGTERM"}`);
    return false;
  };
  console.error(guardInPlace);
}
