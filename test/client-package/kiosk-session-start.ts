// Whether the kiosk session runs after a boot, asked by check-kiosk-in-systemd.sh of the container's service manager.
// The session's unit has systemd start it again 2 seconds after it ends, however it ends (Restart=always). A single
// look taken as the machine finished booting fell into those 2 seconds three times in about 100 jobs on CI's AMD64
// runners (runs 51979577333, 52038642607 and 52161837632), so the session is watched until it has run for a while. One
// end after the boot is reported, with what ended it, and a second fails the check: a session that keeps ending is
// never taken to run.
//
//   node test/client-package/kiosk-session-start.ts <command that runs a program as root on the kiosk's machine>
//     Prints that the session runs, and an end of it after the boot, as a warning CI shows on the run. Exits 0 when it
//     runs, 3 when it runs but ended once first, and 1 when it does not run or keeps ending.
import { execFile } from "node:child_process";
import { constants } from "node:os";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { Clock } from "../install-check.ts";
import { commandFailure, kioskSessionUnit, pause, type KioskShell } from "./kiosk-display.ts";

/** How long the session has to be started after the boot, and how long it is then watched running. */
const runsWithin = 30_000;
const watchedFor = 10_000;
/** How often the service manager is asked: often enough to see how a session ended before it is started again. */
const askedEvery = 250;
const properties = ["ActiveState", "SubState", "NRestarts", "ExecMainCode", "ExecMainStatus"];

/** What ended the session's main process, from its wait status as systemd gives it: 1 for an exit, 2 and 3 for a signal. */
function endedBy(code: string, status: string) {
  if (code === "1") return `with exit status ${status}`;
  const signal = Object.entries(constants.signals).find(([, number]) => number === Number(status))?.[0];
  return `by ${signal ?? `signal ${status}`}`;
}

/**
 * Resolves once the kiosk session has run for 10 seconds without ending, with what is to be reported when it ended once
 * before that and was started again. Fails when it ends a second time, and when it is not running, or cannot be asked
 * after, 30 seconds after the boot.
 */
export async function kioskSessionStart(asRoot: KioskShell["asRoot"], { clock = { now: () => Date.now(), pause } }: { clock?: Clock } = {}): Promise<{ ended?: string }> {
  const deadline = clock.now() + runsWithin;
  let runningSince: number | undefined;
  let endsBefore = 0;
  let how = "in a way that was not seen";
  for (;;) {
    let now = "it could not be asked after";
    try {
      const said = await asRoot(["systemctl", "show", kioskSessionUnit, `--property=${properties.join(",")}`]);
      const [active, sub, restarts, code, status] = properties.map((name) => new RegExp(`^${name}=(.*)$`, "m").exec(said)?.[1] ?? "");
      now = `it is ${active} (${sub})`;
      // systemd counts a restart as it queues the new start (auto-restart-queued), so an end is not in the count yet only
      // while the 2 seconds before that pass (auto-restart).
      const ends = Number(restarts) + (sub === "auto-restart" ? 1 : 0);
      if (sub === "auto-restart" || sub === "auto-restart-queued") how = endedBy(code, status);
      if (ends >= 2) throw Object.assign(new Error(`the kiosk session keeps ending: it ended ${ends} times after the boot, last ${how}`), { final: true });
      if (active !== "active" || ends !== endsBefore) runningSince = undefined;
      endsBefore = ends;
      if (active === "active") {
        runningSince ??= clock.now();
        if (clock.now() - runningSince >= watchedFor) return ends ? { ended: `it ended once after the boot, ${how}, and was started again` } : {};
      }
    } catch (error) {
      if (error instanceof Error && "final" in error) throw error;
      runningSince = undefined;
      now = `it could not be asked after (${commandFailure("systemctl show", error)})`;
    }
    if (runningSince === undefined && clock.now() >= deadline) throw new Error(`the kiosk session does not run ${runsWithin / 1000} seconds after the boot: ${now}`);
    await clock.pause(askedEvery);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [program, ...rest] = process.argv.slice(2);
  if (!program) {
    console.error("Usage: node test/client-package/kiosk-session-start.ts <command that runs a program as root on the kiosk's machine>");
    process.exit(2);
  }
  const run = promisify(execFile);
  try {
    const { ended } = await kioskSessionStart(async (args) => (await run(program, [...rest, ...args], { timeout: 10_000, killSignal: "SIGKILL" })).stdout);
    console.log(ended ? `::warning title=The kiosk session ended after the boot::The kiosk session runs, but ${ended}.` : "The kiosk session runs.");
    process.exitCode = ended ? 3 : 0;
  } catch (error) {
    console.error(`FAILED: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
