// How CI's kiosk checks judge that the kiosk session runs after a boot (test/client-package/kiosk-session-start.ts),
// with a stand-in for the container's service manager, which starts the session again 2 s after it ends, as the
// session's unit asks (Restart=always, RestartSec=2). The session itself is booted only on CI's runners.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { kioskSessionStart } from "./client-package/kiosk-session-start.ts";

/** What ended a session's main process, as systemctl show gives it: SIGHUP, or an exit status. */
const hangUp = { code: 2, status: 1 };

/**
 * A service manager whose session is started at 0 s and lives, each time it is started, for the seconds given in turn,
 * the last start for ever; `every` has each start live that long. Before each start after the first, the start is queued
 * for a moment, in which the restart is counted already.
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
      if (time < until + 2400) return says("activating", "auto-restart-queued", restarts + 1, end);
      from = until + 2400;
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

test("a service manager that cannot be asked for a while is asked again, and one that never answers fails the check within 30 seconds, saying why", async () => {
  const failure = Object.assign(new Error("Command failed"), { code: 1, stderr: "Failed to connect to bus\n" });
  const { asRoot, clock } = serviceManager();
  assert.deepEqual(await kioskSessionStart(async (args) => {
    if (clock.now() < 5000) throw failure;
    return asRoot(args);
  }, { clock }), {});
  assert.ok(clock.now() >= 15_000, `Expected 10 s of watching from the first answer, not an end at ${clock.now() / 1000} s`);
  const silent = serviceManager();
  await assert.rejects(kioskSessionStart(async () => { throw failure; }, { clock: silent.clock }),
    /^Error: the kiosk session does not run 30 seconds after the boot: it could not be asked after \(systemctl show failed: exit status 1, Failed to connect to bus\)$/);
  assert.ok(silent.clock.now() < 32_000);
});

const command = join(import.meta.dirname, "client-package", "kiosk-session-start.ts");
/** Loaded before the command, so that its 10 and 30 seconds pass ten times as fast. */
const fasterClock = `data:text/javascript,${encodeURIComponent(`
  const now = Date.now, wait = globalThis.setTimeout, start = now();
  Date.now = () => start + (now() - start) * 10;
  globalThis.setTimeout = (run, milliseconds, ...rest) => wait(run, milliseconds / 10, ...rest);`)}`;
const answers = {
  running: "echo ActiveState=active; echo SubState=running; echo NRestarts=0; echo ExecMainCode=0; echo ExecMainStatus=0",
  ended: "echo ActiveState=activating; echo SubState=auto-restart; echo NRestarts=0; echo ExecMainCode=2; echo ExecMainStatus=1",
  queued: "echo ActiveState=activating; echo SubState=auto-restart-queued; echo NRestarts=1; echo ExecMainCode=2; echo ExecMainStatus=1",
  runningAgain: "echo ActiveState=active; echo SubState=running; echo NRestarts=1; echo ExecMainCode=0; echo ExecMainStatus=0",
  endedAgain: "echo ActiveState=activating; echo SubState=auto-restart; echo NRestarts=1; echo ExecMainCode=2; echo ExecMainStatus=1",
  failing: "echo 'Error response from daemon: container is not running' >&2; exit 1",
};

/** Runs the command as the check does, with a docker on PATH that gives these answers in turn, the last for ever. */
async function runCommand(t: TestContext, ...given: (keyof typeof answers)[]) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-session-start-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const asked = join(directory, "asked");
  writeFileSync(join(directory, "docker"), `#!/bin/sh
echo "$*" >>"${asked}"
case $(wc -l <"${asked}" | tr -d ' ') in
${given.map((answer, index) => `${index === given.length - 1 ? "*" : index + 1}) ${answers[answer]} ;;`).join("\n")}
esac
`);
  chmodSync(join(directory, "docker"), 0o755);
  const result = await new Promise<{ code: unknown; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, ["--import", fasterClock, command, "docker", "exec", "the-kiosk"],
      { env: { ...process.env, PATH: `${directory}:${process.env.PATH}` }, timeout: 30_000, killSignal: "SIGKILL" },
      (error, stdout, stderr) => resolve({ code: error ? error.code ?? error.signal : 0, stdout, stderr }));
  });
  const [first] = readFileSync(asked, "utf8").split("\n");
  assert.match(first ?? "", /^exec the-kiosk systemctl show openskyframe-client-kiosk\.service --property=/);
  return result;
}

test("the command exits 0 when the kiosk session runs, also when docker failed at first", async (t) => {
  const expected = { code: 0, stdout: "The kiosk session runs.\n", stderr: "" };
  assert.deepEqual(await runCommand(t, "running"), expected);
  assert.deepEqual(await runCommand(t, "failing", "failing", "running"), expected);
});

test("the command exits 3 with a warning for CI when the kiosk session ended once and was started again", async (t) => {
  assert.deepEqual(await runCommand(t, "ended", "queued", "runningAgain"), {
    code: 3,
    stdout: "::warning title=The kiosk session ended after the boot::The kiosk session runs, but it ended once after the boot, by SIGHUP, and was started again.\n",
    stderr: "",
  });
});

test("the command exits 1 when the kiosk session keeps ending, and when docker fails throughout", async (t) => {
  assert.deepEqual(await runCommand(t, "ended", "queued", "runningAgain", "endedAgain"), {
    code: 1, stdout: "", stderr: "FAILED: the kiosk session keeps ending: it ended 2 times after the boot, last by SIGHUP\n",
  });
  assert.deepEqual(await runCommand(t, "failing"), {
    code: 1, stdout: "",
    stderr: "FAILED: the kiosk session does not run 30 seconds after the boot: it could not be asked after (systemctl show failed: exit status 1, Error response from daemon: container is not running)\n",
  });
});
