// How CI's kiosk checks judge that the kiosk session runs after a boot (test/client-package/kiosk-session-start.ts),
// with a stand-in for the container's service manager, which starts the session again 2 s after it ends, as the
// session's unit asks (Restart=always, RestartSec=2). The session itself is booted only on CI's runners.
import assert from "node:assert/strict";
import { test } from "node:test";
import { kioskSessionStart } from "./client-package/kiosk-session-start.ts";

/** What ended a session's main process, as systemctl show gives it: SIGHUP, or an exit status. */
const hangUp = { code: 2, status: 1 };

/**
 * A service manager whose session is started at 0 s and lives, each time it is started, for the seconds given in turn,
 * the last start for ever; `every` has each start live that long.
 */
function serviceManager({ lives = [] as number[], every = Number.POSITIVE_INFINITY, end = hangUp, started = true } = {}) {
  let time = 0;
  const clock = { now: () => time, async pause(milliseconds: number) { time += milliseconds; } };
  const asRoot = async (args: string[]) => {
    assert.deepEqual(args.slice(0, 3), ["systemctl", "show", "openskyframe-client-kiosk.service"]);
    time += 100;
    const says = (active: string, sub: string, restarts: number, ended = { code: 0, status: 0 }) =>
      `ActiveState=${active}\nSubState=${sub}\nNRestarts=${restarts}\nExecMainCode=${ended.code}\nExecMainStatus=${ended.status}\n`;
    if (!started) return says("inactive", "dead", 0);
    let from = 0;
    for (let restarts = 0; ; restarts += 1) {
      const until = from + (lives[restarts] ?? every) * 1000;
      if (time < until) return says("active", "running", restarts);
      if (time < until + 2000) return says("activating", "auto-restart", restarts, end);
      from = until + 2000;
    }
  };
  return { asRoot, clock };
}
const judged = (options?: Parameters<typeof serviceManager>[0]) => {
  const { asRoot, clock } = serviceManager(options);
  return { clock, start: kioskSessionStart(asRoot, { clock }) };
};

test("a kiosk session that runs after the boot and goes on for 10 seconds is taken to run, with nothing to report", async () => {
  const { clock, start } = judged();
  assert.deepEqual(await start, {});
  assert.ok(clock.now() >= 10_000 && clock.now() < 12_000, `Expected 10 s of watching, not ${clock.now() / 1000}`);
});

test("a kiosk session that ends as it starts and is started again by the service manager is taken to run, and its end is reported with what ended it", async () => {
  assert.deepEqual(await judged({ lives: [0.05] }).start, { ended: "it ended once after the boot, by SIGHUP, and was started again" });
  assert.deepEqual(await judged({ lives: [0.05], end: { code: 1, status: 0 } }).start, { ended: "it ended once after the boot, with exit status 0, and was started again" });
});

test("a kiosk session that runs when first asked and ends within the 10 seconds is reported too", async () => {
  assert.deepEqual(await judged({ lives: [6] }).start, { ended: "it ended once after the boot, by SIGHUP, and was started again" });
});

test("a kiosk session that keeps ending fails the check at its second end, though it is started again each time", async () => {
  for (const every of [0.05, 4, 9]) {
    await assert.rejects(judged({ every }).start, /^Error: the kiosk session keeps ending: it ended 2 times after the boot, last by SIGHUP$/, `living ${every} s`);
  }
});

test("a kiosk session that is never started fails the check within 30 seconds, saying what the service manager says of it", async () => {
  const { clock, start } = judged({ started: false });
  await assert.rejects(start, /^Error: the kiosk session does not run 30 seconds after the boot: it is inactive \(dead\)$/);
  assert.ok(clock.now() < 32_000);
});
