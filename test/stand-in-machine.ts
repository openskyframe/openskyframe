// The end of a test that runs the kiosk session's programs against stand-ins that keep their files in a folder, which
// each of them is given in MACHINE.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";

/** The processes that were started with the folder as their MACHINE and have not ended. */
function programsOf(directory: string) {
  return readdirSync("/proc").filter((entry) => /^\d+$/.test(entry)).map(Number).filter((pid) => {
    try {
      return readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`MACHINE=${directory}`);
    } catch {
      return false; // Ended by now, or another account's.
    }
  });
}

/**
 * Kills every program that runs with the folder as its MACHINE, waits until none is left, and removes the folder. Killing
 * the process group a test started is not enough: `timeout`, with which the session's programs limit what they run, takes
 * a group of its own, so what it runs goes on, and writes into the folder while it is being removed.
 */
export async function removeMachine(directory: string) {
  const deadline = Date.now() + 10_000;
  // Looked for until none is found twice in a row, as a process shows no environment for a moment while it starts a program.
  for (let none = 0; none < 2;) {
    const running = programsOf(directory);
    none = running.length === 0 ? none + 1 : 0;
    assert.ok(Date.now() < deadline, `processes ${running.join(", ")} still run with ${directory} 10 seconds after they were killed`);
    for (const pid of running) try { process.kill(pid, "SIGKILL"); } catch { /* already ended */ }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  rmSync(directory, { recursive: true, force: true });
}
