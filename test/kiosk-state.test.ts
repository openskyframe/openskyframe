// What the kiosk autostart CI check says of the session when it fails (test/client-package/kiosk-state.ts), against
// stand-ins for the programs it runs there: a missing window is told from a missing on-screen keyboard, and Firefox's
// processes from its crash helper's (#421). The check itself runs only in CI (check-kiosk-in-systemd.sh).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertWindow, describedSession, sessionProcessesScript, windowListed } from "./client-package/kiosk-state.ts";
import type { KioskProgram } from "./client-package/kiosk-session.ts";

const wallWindow = "firefox-esr: Pair this wall display · OpenSkyframe — Mozilla Firefox";
const wallTitle = "title:Pair this wall display · OpenSkyframe — Mozilla Firefox";
const visible = "busctl --user get-property sm.puri.OSK0 /sm/puri/OSK0 sm.puri.OSK0 Visible";

/** A session whose programs print what is given for them; any other program, or an Error given, fails. */
function session(programs: Record<string, string | Error>): KioskProgram {
  return async (args) => {
    const printed = programs[args.join(" ")];
    if (printed === undefined) throw new Error(`Command failed: ${args.join(" ")}`);
    if (printed instanceof Error) throw printed;
    return Buffer.from(printed);
  };
}

test("a kiosk check that fails says which windows labwc lists, which is active or minimized, and whether the on-screen keyboard shows", async () => {
  assert.equal(await describedSession(session({
    "wlrctl toplevel list": `${wallWindow}\n`, [`wlrctl toplevel find ${wallTitle} state:active`]: "", "pgrep --exact squeekboard": "84\n", [visible]: "b false\n",
  })), `labwc lists 1 window(s): ${wallWindow} (active); squeekboard runs and says its keyboard is hidden`);
  assert.equal(await describedSession(session({
    "wlrctl toplevel list": `${wallWindow}\n`, [`wlrctl toplevel find ${wallTitle} state:minimized`]: "", "pgrep --exact squeekboard": "84\n", [visible]: "b true\n",
  })), `labwc lists 1 window(s): ${wallWindow} (not active, minimized); squeekboard runs and says its keyboard is shown`);
  assert.equal(await describedSession(session({ "wlrctl toplevel list": "", "pgrep --exact squeekboard": "84\n" })),
    `labwc lists no window; squeekboard runs; whether its keyboard is shown is not known (Command failed: ${visible})`);
  assert.equal(await describedSession(session({ "wlrctl toplevel list": Object.assign(new Error("Command failed"), { stderr: Buffer.from("no display\n") }) })),
    "labwc's windows could not be listed (no display); squeekboard does not run");
});

test("the on-screen keyboard's check names a missing window as that, and not as a keyboard that does not come up", async () => {
  await assert.rejects(assertWindow(session({ "wlrctl toplevel list": "" }), "before a field is focused"), /has no window before a field is focused.*labwc lists no window \(#421\)/);
  await assert.rejects(assertWindow(session({}), "before a field is focused"), /could not be listed/);
  await assertWindow(session({ "wlrctl toplevel list": `${wallWindow}\n` }), "before a field is focused");
});

test("the wait for a window ends once labwc lists one, and fails saying that labwc listed none", async () => {
  let asked = 0;
  const later: KioskProgram = async () => Buffer.from((asked += 1) < 3 ? "" : `${wallWindow}\n`);
  assert.deepEqual(await windowListed(later, 30, async () => undefined), [wallWindow]);
  await assert.rejects(windowListed(session({ "wlrctl toplevel list": "" }), 0, async () => undefined), /no window for 0 seconds: labwc lists none/);
});

test("a wait for a window tells once, while Firefox still runs without one, what the session shows then, and again when it fails, and says nothing of a window that comes in time", async () => {
  const waits = async (seconds: number, listed: number, tellAfter: number) => {
    let now = 0;
    const told: number[] = [];
    const run: KioskProgram = async () => Buffer.from(now >= listed ? `${wallWindow}\n` : "");
    const failed = await windowListed(run, seconds, async () => { now += 1; }, { after: tellAfter, tell: async () => { told.push(now); } }, () => now * 1_000)
      .then(() => undefined, (error: Error) => error.message);
    return { told, failed };
  };
  assert.deepEqual(await waits(120, 2, 20), { told: [], failed: undefined });
  assert.deepEqual(await waits(120, 65, 20), { told: [20], failed: undefined });
  assert.deepEqual(await waits(120, 500, 20), { told: [20, 120], failed: "the wall display had no window for 120 seconds: labwc lists none" });
});

test("what is told of the session's processes names the window state Firefox saved, as a saved maximized window is suspected of never being shown", (t) => {
  const home = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const profile = join(home, ".local", "share", "openskyframe-client", "profile");
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(home, "getent"), `#!/bin/sh\necho "openskyframe-kiosk:x:100:100::${home}:/bin/sh"\n`);
  chmodSync(join(home, "getent"), 0o755);
  const told = () => spawnSync("sh", ["-c", sessionProcessesScript("openskyframe-kiosk")], { env: { PATH: `${home}:${process.env.PATH}` }, encoding: "utf8", timeout: 30_000 }).stdout;
  assert.match(told(), /^window state saved by Firefox: none$/m);
  writeFileSync(join(profile, "xulstore.json"), `{"main-window":{"sizemode":"maximized"}}`);
  assert.match(told(), /^window state saved by Firefox: \{"main-window":\{"sizemode":"maximized"\}\}$/m);
});

test("the processes named on a failure are Firefox's own children, not those of its crash helper, whose command line names firefox-esr too", (t) => {
  const bin = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-state-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const standIn = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  // Process numbers above any the kernel gives, so that /proc has none of them.
  standIn("id", "echo 999999");
  standIn("ps", `case "$*" in
  *"--ppid 99999914"*) printf 'crashhelper\\nSocket Process\\nWeb Content\\n' ;;
  *"--ppid"*) ;;
  *comm=*) printf '%s\\n' '99999914 firefox-esr firefox-esr --kiosk' '99999919 crashhelper /usr/lib/firefox-esr/crashhelper 99999914 9 /tmp/ 11' '99999931 Web Content /usr/lib/firefox-esr/firefox-esr -contentproc' ;;
  *) echo "PID STAT WCHAN ELAPSED COMMAND" ;;
esac`);
  const run = spawnSync("sh", ["-c", sessionProcessesScript("openskyframe-kiosk")], { env: { PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8", timeout: 30_000 });
  assert.match(run.stdout, /newest firefox-esr, 99999914: no WAYLAND_DISPLAY, 3 child process\(es\), crashhelper, Socket Process, Web Content\n/, run.stdout + run.stderr);
});
