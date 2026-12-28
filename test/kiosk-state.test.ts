// What the kiosk autostart CI check says of the session when it fails (test/client-package/kiosk-state.ts), against
// stand-ins for the programs it runs there: a missing window is told from a missing on-screen keyboard, and Firefox's
// processes from its crash helper's (#421). The check itself runs only in CI (check-kiosk-in-systemd.sh).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertWindow, describedSession, sessionProcessesScript, windowListed } from "./client-package/kiosk-state.ts";
import { reachedByTouch, toldRecord, type PageRecord } from "./client-package/page-record.ts";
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

test("the blanking part that is ended by its time limit prints each reading of the session as it arrives, so that one that hangs loses none of the others", async (t) => {
  const bin = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-state-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  // In docker's place: the check's first reading of the journal does not end, and once it is ended nor does wlopm.
  writeFileSync(join(bin, "docker"), `#!/bin/sh
case "$*" in
  *"--since @0"*) echo >"${bin}/checking"; exec sleep 1000 ;;
  *"id -u openskyframe-kiosk") echo 990 ;;
  *"ls wayland"*) echo wayland-0 ;;
  *" wlopm") exec sleep 1000 ;;
  *"toplevel list") echo "firefox-esr: a wall page" ;;
  *journalctl*) echo "kiosk-idle: a line of the backstop" ;;
  *idle-settings.json*) echo "the kept settings" ;;
  *idle-link.json*) echo "the noted times" ;;
esac
`);
  chmodSync(join(bin, "docker"), 0o755);
  const part = spawn(process.execPath, [new URL("./client-package/kiosk-blanking.ts", import.meta.url).pathname, "9222", "/bin/false", "https://192.168.1.20:8443", "/dev/null", "none"], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: ["ignore", "ignore", "pipe"], detached: true,
  });
  t.after(() => { try { process.kill(-part.pid!, "SIGKILL"); } catch { /* already ended */ } });
  let printed = "";
  let settingsAfter = Infinity;
  let endedAt = 0;
  part.stderr.on("data", (written) => {
    printed += String(written);
    if (printed.includes("the kept settings")) settingsAfter = Math.min(settingsAfter, Date.now() - endedAt);
  });
  const exited = new Promise((resolve) => { part.on("exit", resolve); });
  for (let tries = 0; !existsSync(join(bin, "checking")); tries++) {
    assert.ok(tries < 400, `the part did not start: ${printed}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  endedAt = Date.now();
  part.kill("SIGTERM");
  assert.equal(await exited, 143);
  assert.ok(Date.now() - endedAt < 10_000, "the part's time limit kills it after 10 seconds");
  for (const read of ["a wall page", "the kept settings", "the noted times", "a line of the backstop"]) assert.ok(printed.includes(read), `${read} is not in: ${printed}`);
  assert.match(printed, /power.*did not finish within 8 seconds/);
  assert.ok(settingsAfter < 6_000, `the kept settings were printed only after ${settingsAfter} ms`);
});

const month = "https://10.1.0.86:8443/wall/calendar/month";
const blanked: PageRecord = { at: 1_000, happened: "recording", address: month, visibility: "hidden" };

test("a page that loads itself again under a blank display is not taken for one that a touch reached, as in CI run 52386518722; a press is, whatever came of it, and so is any other way to another page", () => {
  const reloaded: PageRecord = { at: 1_400, happened: "document", address: month, came: "reload", visibility: "hidden" };
  assert.equal(reachedByTouch([blanked]), undefined);
  assert.equal(reachedByTouch([blanked, { at: 1_200, happened: "left", address: month, visibility: "hidden" }, reloaded, { at: 2_000, happened: "visibility", visibility: "visible" }, reloaded]), undefined);
  assert.match(reachedByTouch([blanked, { at: 1_100, happened: "pointerdown", on: 'a "Add event"', visibility: "visible" }, reloaded])!, /received pointerdown on a "Add event"/);
  assert.match(reachedByTouch([blanked, reloaded, { at: 1_500, happened: "click", on: "main", visibility: "visible" }])!, /received click on main/);
  assert.match(reachedByTouch([blanked, { ...reloaded, address: `${month}#add`, came: "navigate" }])!, /went to .*#add \(navigate\)/);
  assert.match(reachedByTouch([blanked, { ...reloaded, came: "navigate" }])!, /went to .*month \(navigate\)/);
  // A record that does not go back to the blank proves nothing.
  assert.match(reachedByTouch([reloaded])!, /no record/);
  assert.match(reachedByTouch([])!, /no record/);
  assert.equal(toldRecord([blanked, reloaded]), `0 ms recording ${month}, hidden; 400 ms document ${month}, reload, hidden`);
});
