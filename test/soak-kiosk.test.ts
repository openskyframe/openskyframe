// The soak test's kiosk adapter (#400), with a stand-in for the kiosk session: its display's power as wlopm reports
// it, its idle path, which blanks the display once the idle time passes with no input and wakes it on the next
// input, and the wall display's page, which records the presses it receives. The adapter against the kiosk session
// itself is run in CI's kiosk soak job (test/client-package/check-kiosk-in-systemd.sh --soak), never on a developer's
// machine.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import type { Page } from "playwright-core";
import { displayPower, recordPressesAcrossPages, windowMinimized } from "./client-package/kiosk-display.ts";
import { blankAndWake, darkTimeKept, kioskDisplay, kioskSampler, kioskShell, rebootingMachine, type KioskDisplay } from "./soak-kiosk.ts";

/** A clock whose pauses pass at once, moving its time on. */
function steppedClock() {
  let time = 0;
  return { now: () => time, async pause(milliseconds: number) { time += milliseconds; } };
}

/**
 * A kiosk session whose wall page has the display powered down `idle` seconds after the last input, and up on the next
 * input, showing its window again once that input is over. `wakes: false` stands for a display that stays dark; a
 * touch that `reaches` the page is recorded there, as one made with a window shown.
 */
function kioskSession(clock: ReturnType<typeof steppedClock>, { idle = 60, goesDark = true, blanks = true, blanksEarly = false, wakes = true, reaches = false, staysShown = false } = {}) {
  let lastInput = clock.now();
  let off = false;
  let hidden = false;
  let held = false;
  const presses: string[] = [];
  const said: string[] = [];
  const settle = () => {
    if (blanks && goesDark && !off && !held && clock.now() - lastInput >= (blanksEarly ? idle / 2 : idle) * 1000) {
      off = true;
      hidden = !staysShown;
    }
  };
  const display: KioskDisplay = {
    async idleSeconds() { return goesDark ? idle : undefined; },
    async power() { settle(); return off ? "off" : "on"; },
    async windowHidden() { settle(); return hidden; },
    async pointAt(control) { said.push(`point at ${control}`); lastInput = clock.now(); if (off && wakes && !held) { off = false; hidden = false; } },
    async recordPresses() { said.push("record presses"); presses.length = 0; return async () => [...presses]; },
    async touch() {
      said.push(`touch with the display ${off ? "off" : "on"}`);
      lastInput = clock.now();
      if (reaches || !hidden) presses.push("pointerdown", "click");
      if (off && wakes && !held) { off = false; hidden = false; }
    },
    async holdIdleWatcher(hold) { said.push(hold ? "hold the idle watcher" : "let the idle watcher go on"); held = hold; },
  };
  return { display, said, isOff: () => off };
}

test("a blank and wake waits for the session's own idle path to power the display down, changes events while it is dark for the time the schedule gives, wakes it with a touch over Add event that reaches no page, and says what wlopm reported", async () => {
  const clock = steppedClock();
  const session = kioskSession(clock);
  const happened: string[] = [];
  const cause = blankAndWake(session.display, { clock });
  const saw = await cause({
    lasts: 7_000,
    async during() { happened.push(`changed with the display ${session.isOff() ? "off" : "on"} at ${clock.now() / 1000} s`); },
  });
  assert.equal(saw, 'wlopm reported the display powered down 60 s after the last input, and powered up by a simulated touch over "Add event" that reached no page');
  assert.deepEqual(happened, ["changed with the display off at 60 s"]);
  assert.deepEqual(session.said, ["point at Add event", "record presses", "touch with the display off"]);
  assert.ok(clock.now() >= 67_000, `Expected the display to be left dark for the 7 s the schedule gives, the touch coming at ${clock.now() / 1000} s`);
});

test("a blank and wake fails, saying why, when the kiosk session cannot blank the display or does not blank it through its idle path", async () => {
  const during = async () => undefined;
  const fails = async (options: Parameters<typeof kioskSession>[1], message: RegExp) => {
    const clock = steppedClock();
    await assert.rejects(blankAndWake(kioskSession(clock, options).display, { clock })({ lasts: 5_000, during }), message);
  };
  await fails({ goesDark: false }, /^Error: the wall display is not set to go dark when idle, or its page has not told the kiosk session, so nothing blanks the display in time$/);
  await fails({ blanksEarly: true }, /^Error: wlopm reported the display powered down 30 s after the last input, before the idle time of 60 s$/);
  await fails({ staysShown: true }, /^Error: the wall display's window is still shown on the blank display$/);
  await fails({ blanks: false }, /^Error: wlopm did not report the display powered down within 120 s of the last input$/);
});

test("a blank and wake fails when the display does not wake on the touch, and when the waking touch reaches the page", async () => {
  const during = async () => undefined;
  let clock = steppedClock();
  await assert.rejects(blankAndWake(kioskSession(clock, { wakes: false }).display, { clock })({ lasts: 5_000, during }),
    /^Error: the display was not reported powered up by wlopm within 15 s of the waking touch$/);
  clock = steppedClock();
  await assert.rejects(blankAndWake(kioskSession(clock, { reaches: true }).display, { clock })({ lasts: 5_000, during }),
    /^Error: the waking touch reached the wall display's page: it received pointerdown, click$/);
});

test("kept from waking, a blank and wake holds the idle watcher before the touch, fails naming the display that did not wake, and lets the idle watcher go on after", async () => {
  const clock = steppedClock();
  const session = kioskSession(clock);
  await assert.rejects(blankAndWake(session.display, { clock, keptFromWaking: true })({ lasts: 5_000, during: async () => undefined }),
    /^Error: the display was not reported powered up by wlopm within 15 s of the waking touch$/);
  assert.deepEqual(session.said, ["point at Add event", "record presses", "hold the idle watcher", "touch with the display off", "let the idle watcher go on"]);
});

test("the idle time a blank and wake waits for is the one the wall page last told the client, and is none when the client was told none or the display shows its screensaver only", async () => {
  const idleSeconds = (remembered: string) => {
    const runner = recordingRunner(() => remembered);
    const page = () => assert.fail("Expected the idle time to be read without the page");
    return kioskDisplay(kioskShell(["ssh", "root@wall-display"], { run: runner.run }), page).idleSeconds();
  };
  assert.equal(await idleSeconds('{"darkAfterMinutes":1,"nightHours":null}\n'), 60);
  assert.equal(await idleSeconds('{"darkAfterMinutes":null,"nightHours":null}\n'), undefined);
  assert.equal(await idleSeconds(""), undefined);
});

test("a run whose wall display kept its pairing goes on when the household has it go dark within 5 minutes, also when its page tells the kiosk session so only a moment later", async () => {
  const goesDark = (darkAfterMinutes: number) => ({ darkAfterMinutes, nightHours: null });
  assert.equal(await darkTimeKept(async () => goesDark(1), { clock: steppedClock() }), 1);
  assert.equal(await darkTimeKept(async () => goesDark(5), { clock: steppedClock() }), 5);
  const clock = steppedClock();
  assert.equal(await darkTimeKept(async () => goesDark(clock.now() < 10_000 ? 360 : 1), { clock }), 1);
});

test("a run whose wall display kept its pairing stops at its start when the household has it go dark late or never, or gives it night hours, saying what to set and where, and that the run changes nothing of it", async () => {
  const toSet = 'The run leaves the household\'s idle settings as they are. In Household administration, under "Wall displays", set "When idle" of this wall display to "Dark only" and "Dark after" to 1 minute, leave "Night starts" and "Night ends" empty, start the run again, and set them back after it';
  const night = { from: "22:00", to: "06:00", timezone: "UTC" };
  for (const [settings, why] of [[{ darkAfterMinutes: 360, nightHours: null }, "it goes dark 360 min after its last touch, and every blank and wake would wait that long"],
    [{ darkAfterMinutes: 6, nightHours: night }, "it goes dark 6 min after its last touch, and every blank and wake would wait that long"],
    [{ darkAfterMinutes: 1, nightHours: night }, "it has night hours from 22:00 to 06:00, in which it goes dark at another time, and as they end it is powered up with no touch"],
    [{ darkAfterMinutes: null, nightHours: night }, "it is not set to go dark, or its page has not told the kiosk session when, and no blank and wake could happen"],
    [undefined, "it is not set to go dark, or its page has not told the kiosk session when, and no blank and wake could happen"]] as const) {
    const clock = steppedClock();
    await assert.rejects(darkTimeKept(async () => settings, { clock }), { message: `the wall display kept its pairing and the household's idle settings: ${why}. ${toSet}` });
    assert.ok(clock.now() <= 60_000, `Expected the run to stop within a minute, not after ${clock.now() / 1000} s`);
  }
});

/** A stand-in for the command that reaches the wall display's machine: it records what it was given, and answers. */
function recordingRunner(answer: (input: string) => string = () => "") {
  const ran: { program: string; args: string[]; input: string }[] = [];
  return {
    ran,
    async run(program: string, args: string[], input: string) {
      ran.push({ program, args, input });
      return answer(input);
    },
  };
}

test("the kiosk adapter runs each command through the command that reaches the wall display's machine, as a script on its standard input, so that a command over ssh keeps each argument whole", async () => {
  const runner = recordingRunner(() => "printed\n");
  const shell = kioskShell(["ssh", "root@wall-display"], { run: runner.run });
  assert.equal(await shell.asRoot(["systemctl", "is-active", "openskyframe-client-kiosk.service"]), "printed\n");
  await shell.inSession(["wlrctl", "toplevel", "close", "title:It's the wall · OpenSkyframe"]);
  assert.deepEqual(runner.ran.map(({ program, args }) => [program, ...args]), [["ssh", "root@wall-display", "sh", "-s"], ["ssh", "root@wall-display", "sh", "-s"]]);
  assert.equal(runner.ran[0].input, "exec 'systemctl' 'is-active' 'openskyframe-client-kiosk.service'\n");
  const session = runner.ran[1].input;
  assert.match(session, /^uid=\$\(id -u 'openskyframe-kiosk'\) \|\| exit 1$/m);
  assert.match(session, /^export XDG_RUNTIME_DIR="\/run\/user\/\$uid"$/m);
  assert.match(session, /^export WAYLAND_DISPLAY$/m);
  assert.match(session, /^exec runuser -u 'openskyframe-kiosk' -- 'wlrctl' 'toplevel' 'close' 'title:It'\\''s the wall · OpenSkyframe'\n$/m);
});

/**
 * The wall display's machine, as the commands that reach it answer: asked to reboot, it goes down 30 s later, comes back
 * after another 60 s as a new boot, and its kiosk session runs 10 s after that. While it is down no command reaches it.
 * A reboot may be `refused`, which leaves it running, or `drops` the command that asked for it as the machine goes
 * down; `bootId` is what it prints for its boot id in every boot, instead of one of its own; `comesBack: false` stands for a machine that stays down, and `sessionRuns: false` for a session that does not.
 */
function wallMachine(clock: ReturnType<typeof steppedClock>, { refused = false, drops = false, comesBack = true, sessionRuns = true, bootReadable = true, bootId }: {
  refused?: boolean; drops?: boolean; comesBack?: boolean; sessionRuns?: boolean; bootReadable?: boolean; bootId?: string;
} = {}) {
  let asked: number | undefined;
  const ran: string[] = [];
  const failed = (said: string) => Object.assign(new Error(`ssh root@wall-display sh -s failed: ${said}`), { code: 1, stderr: `${said}\n` });
  const run = async (_program: string, _args: string[], input: string) => {
    const command = input.trim().replaceAll("'", "").replace(/^exec /, "");
    ran.push(command);
    const since = asked === undefined ? -1 : clock.now() - asked;
    const isUp = since < 30_000 || (comesBack && since >= 90_000);
    if (!isUp) throw failed("Connection refused");
    if (command === "systemctl reboot") {
      if (refused) throw failed("Access denied");
      asked = clock.now();
      if (drops) throw failed("Connection closed by remote host");
      return "";
    }
    if (command === "cat /proc/sys/kernel/random/boot_id") {
      if (!bootReadable) throw failed("Permission denied");
      return since < 30_000 ? bootId ?? "1b4e28ba-2fa1-11d2-883f-0016d3cca427\n" : bootId ?? "6fa459ea-ee8a-4ca4-894e-db77e160355e\n";
    }
    if (command === "systemctl is-active openskyframe-client-kiosk.service") {
      if (since < 30_000 || (sessionRuns && since >= 100_000)) return "active\n";
      throw failed("");
    }
    throw new Error(`unexpected command: ${command}`);
  };
  return { ran, machine: rebootingMachine(kioskShell(["ssh", "root@wall-display"], { run }), { clock }) };
}

test("the client machine restart is over only once the wall display's machine runs another boot, with the kiosk session active: a machine slow to go down, whose session still runs, is waited for", async () => {
  for (const drops of [false, true]) {
    const clock = steppedClock();
    const { machine, ran } = wallMachine(clock, { drops });
    await machine.reboot();
    assert.ok(clock.now() >= 20_000, "Expected the machine to be given time to go down");
    await machine.sessionBack();
    assert.ok(clock.now() >= 100_000, `Expected the wait to last until the new boot's kiosk session runs, 100 s on, not ${clock.now() / 1000} s`);
    assert.equal(ran.filter((command) => command === "systemctl reboot").length, 1);
  }
});

test("the client machine restart fails within 10 minutes, saying why, when the reboot is refused and the machine never went down", async () => {
  const clock = steppedClock();
  const { machine } = wallMachine(clock, { refused: true });
  await machine.reboot();
  await assert.rejects(machine.sessionBack(),
    /^Error: the wall display's machine did not restart within 10 minutes of being asked to: it still runs the boot it ran before \(systemctl reboot failed: exit status 1, Access denied\)$/);
  assert.ok(clock.now() <= 11 * 60_000, `Expected the existing limit to end the wait, not ${clock.now() / 1000} s`);
});

test("the client machine restart fails within 10 minutes when the machine never comes back, and when its kiosk session does not run again", async () => {
  let clock = steppedClock();
  let { machine } = wallMachine(clock, { comesBack: false });
  await machine.reboot();
  await assert.rejects(machine.sessionBack(), /^Error: the wall display's machine could not be reached 10 minutes after it was asked to restart \(.*Connection refused\)$/);
  assert.ok(clock.now() <= 11 * 60_000, `Expected the existing limit to end the wait, not ${clock.now() / 1000} s`);
  clock = steppedClock();
  ({ machine } = wallMachine(clock, { sessionRuns: false }));
  await machine.reboot();
  await assert.rejects(machine.sessionBack(), /^Error: openskyframe-client-kiosk\.service was not active 10 minutes after the wall display's machine was restarted$/);
});

test("the client machine restart is not asked for when the boot the machine runs cannot be read, as nothing could then tell that it restarted", async () => {
  const { machine, ran } = wallMachine(steppedClock(), { bootReadable: false });
  await assert.rejects(machine.reboot(), /Permission denied$/);
  assert.ok(!ran.includes("systemctl reboot"), ran.join(", "));
  for (const bootId of ["\n", "Welcome to the wall display\n"]) {
    const greeting = wallMachine(steppedClock(), { bootId });
    await assert.rejects(greeting.machine.reboot(), /^Error: the wall display's machine gave no boot id: it said "/);
    assert.ok(!greeting.ran.includes("systemctl reboot"), greeting.ran.join(", "));
  }
});

/**
 * The commands README.md gives to prepare the reference wall display for the run and to put it back after it, run by sh
 * on a stand-in for its machine: the kiosk account's home and systemd's units in a temporary directory, with systemctl
 * and chown doing nothing.
 */
function referenceWallDisplay() {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const remote = [...readme.matchAll(/^ssh root@<wall display> '([^']*)'$/gm)].map((match) => match[1]);
  assert.equal(remote.length, 2, "Expected README.md to give one command to prepare the wall display and one to put it back");
  const machine = mkdtempSync(join(tmpdir(), "openskyframe-soak-readme-"));
  const settings = join(machine, "home/.config/openskyframe-client/client.json");
  const backup = join(machine, "home/client.json.before-soak");
  const dropIn = join(machine, "systemd/openskyframe-client-kiosk.service.d/soak.conf");
  mkdirSync(join(settings, ".."), { recursive: true });
  mkdirSync(join(machine, "bin"));
  for (const program of ["systemctl", "chown"]) {
    writeFileSync(join(machine, "bin", program), "#!/bin/sh\n");
    chmodSync(join(machine, "bin", program), 0o755);
  }
  const run = (command: string) => {
    const script = command.replaceAll("~openskyframe-kiosk", `${machine}/home`).replaceAll("/etc/systemd/system", `${machine}/systemd`);
    assert.ok(!/~|\/etc\//.test(script), "Expected every path of the command to be in the stand-in's directory");
    const { status, stderr } = spawnSync("sh", ["-c", script], { encoding: "utf8", timeout: 10_000, env: { PATH: `${machine}/bin:${process.env.PATH}` } });
    return { status, stderr };
  };
  return { settings, backup, dropIn, prepare: () => run(remote[0]), putBack: () => run(remote[1]), remove: () => rmSync(machine, { recursive: true, force: true }) };
}

test("README.md's preparation of the reference wall display keeps the household's settings aside, refuses to run again while they are, and its last step puts them back", () => {
  const display = referenceWallDisplay();
  try {
    const households = '{"serverAddress": "https://192.168.50.20:8443", "idleMinutes": 360}\n';
    writeFileSync(display.settings, households);
    assert.deepEqual(display.prepare(), { status: 0, stderr: "" });
    assert.equal(readFileSync(display.backup, "utf8"), households);
    assert.equal(readFileSync(display.settings, "utf8"), '{"idleMinutes": 1}\n');
    const again = display.prepare();
    assert.equal(readFileSync(display.backup, "utf8"), households, "Expected the settings kept aside to survive a second preparation");
    assert.equal(again.status, 1);
    assert.match(again.stderr, /client\.json\.before-soak already holds the settings/);
    // A preparation cut short before its drop-in was written is put back by the same step.
    rmSync(display.dropIn);
    assert.deepEqual(display.putBack(), { status: 0, stderr: "" });
    assert.equal(readFileSync(display.settings, "utf8"), households);
    assert.ok(!existsSync(display.backup));
    assert.equal(display.prepare().status, 0, "Expected the preparation to run again once the settings are back");
  } finally {
    display.remove();
  }
});

/**
 * A tab of the wall display's Firefox, as Playwright drives it: each page it loads is a new global with the tab's one
 * session storage, in which the scripts added to run in every page run first, unless the page `skipsScripts`.
 */
function wallTab() {
  const stored = new Map<string, string>();
  const added: string[] = [];
  let listeners: Record<string, (() => void)[]>;
  let shown: object;
  let path: string;
  const load = (to: string, { skipsScripts = false } = {}) => {
    path = to;
    const heard: Record<string, (() => void)[]> = listeners = {};
    shown = createContext({
      location: { pathname: to },
      sessionStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } },
      addEventListener: (type: string, listener: () => void) => { (heard[type] ??= []).push(listener); },
    });
    if (!skipsScripts) for (const script of added) runInContext(script, shown);
  };
  load("/wall/calendar");
  const page = {
    async addInitScript(script: string) { added.push(script); },
    async evaluate(script: string) { return runInContext(script, shown); },
    url: () => `https://192.168.50.20:8443${path}`,
  } as unknown as Page;
  return { page, load, touch: () => { for (const type of ["pointerdown", "click"]) for (const listener of listeners[type] ?? []) listener(); } };
}

test("a touch is recorded on the wall display's page and on a page that replaces it, and none is read when none reached them", async () => {
  const tab = wallTab();
  const presses = await recordPressesAcrossPages(tab.page);
  assert.deepEqual(await presses(), []);
  tab.load("/wall");
  assert.deepEqual(await presses(), []);
  tab.touch();
  assert.deepEqual(await presses(), ["pointerdown at /wall", "click at /wall"]);
});

test("that the waking touch reached no page is not read from a page that never installed its recorder, though the record the tab keeps is empty", async () => {
  const tab = wallTab();
  const presses = await recordPressesAcrossPages(tab.page);
  tab.load("/wall", { skipsScripts: true });
  tab.touch();
  await assert.rejects(presses(), /^Error: the wall display's page at \/wall never installed the recorder of the presses it receives, so a touch may have reached it$/);
});

test("the kiosk adapter's sample keeps the wall display's memory when du fails, and its storage when no process of the kiosk account is found, saying what was not read and why", async () => {
  const failed = () => Object.assign(new Error("ssh root@wall-display sh -s failed"), { code: 1, stderr: "du: cannot access 'a file Firefox removed'\n" });
  const sampled = (memory: string, storage: () => string) => kioskSampler({
    async asRoot([program]) {
      if (program === "sh") return `${memory}\n`;
      if (program === "getent") return "openskyframe-kiosk:x:990:990::/var/lib/openskyframe-kiosk:/usr/sbin/nologin\n";
      return storage();
    },
    async inSession() { return ""; },
  }).sample();
  assert.deepEqual(await sampled("300000000", () => "40\t/data\n"), { memory: 300_000_000, storage: 40_960 });
  assert.deepEqual(await sampled("300000000", () => { throw failed(); }),
    { memory: 300_000_000, notRead: { storage: "du failed: exit status 1, du: cannot access 'a file Firefox removed'" } });
  assert.deepEqual(await sampled("0", () => "40\t/data\n"), { storage: 40_960, notRead: { memory: "no process of the kiosk account was found" } });
});

/** A kiosk session in which wlrctl finds the windows given, or cannot ask labwc for them. */
function windowsOf(windows: { minimized: boolean }[], { unreachable = false } = {}) {
  return {
    async asRoot() { return ""; },
    async inSession([program, ...args]: string[]) {
      if (unreachable) throw Object.assign(new Error("runuser failed"), { code: 1, stderr: "the kiosk session has no Wayland display\n" });
      assert.deepEqual([program, ...args.slice(0, 2)], ["wlrctl", "toplevel", "find"]);
      const wanted = { "state:minimized": true, "state:-minimized": false }[args[2]];
      // As wlrctl does, on finding none: exit status 1 and nothing said.
      if (!windows.some(({ minimized }) => minimized === wanted)) throw Object.assign(new Error("wlrctl failed"), { code: 1, stderr: "" });
      return "";
    },
  };
}

test("whether the wall display's window is minimized is answered by labwc, and a query that failed, or found no window at all, is an error and not a window that is shown", async () => {
  assert.equal(await windowMinimized(windowsOf([{ minimized: true }])), true);
  assert.equal(await windowMinimized(windowsOf([{ minimized: false }])), false);
  await assert.rejects(windowMinimized(windowsOf([{ minimized: false }], { unreachable: true })),
    /^Error: whether a window is minimized could not be read: wlrctl toplevel find failed: exit status 1, the kiosk session has no Wayland display$/);
  await assert.rejects(windowMinimized(windowsOf([])), /^Error: whether a window is minimized could not be read: /);
});

test("the display's power is read with the lock that display-power holds while it changes it, so that a reading never makes a change fail (#527)", async (t) => {
  const runtime = mkdtempSync(join(tmpdir(), "openskyframe-display-lock-"));
  t.after(() => rmSync(runtime, { recursive: true, force: true }));
  // In wlopm's place: it notes whether display-power could begin a change now.
  writeFileSync(join(runtime, "wlopm"), `#!/bin/sh
if flock --nonblock "$XDG_RUNTIME_DIR/openskyframe-display-power.lock" true; then echo free; else echo held; fi >"$XDG_RUNTIME_DIR/lock-seen"
echo "HEADLESS-1 off"
`, { mode: 0o755 });
  const power = await displayPower({
    async asRoot() { return ""; },
    async inSession([program, ...args]) {
      const ran = spawnSync(program, args, { encoding: "utf8", timeout: 10_000, env: { PATH: `${runtime}:${process.env.PATH}`, XDG_RUNTIME_DIR: runtime } });
      assert.equal(ran.status, 0, ran.stderr);
      return ran.stdout;
    },
  });
  assert.deepEqual([power, readFileSync(join(runtime, "lock-seen"), "utf8").trim()], ["off", "held"]);
  assert.match(readFileSync(new URL("../packaging/client/display-power", import.meta.url), "utf8"), /^lock=\$\{XDG_RUNTIME_DIR:-\}\/openskyframe-display-power\.lock$/m);
});

test("after the waking touch, a reading of the window that fails is not taken as the window shown again: the blank and wake reads it again, and fails within the same 20 s when it never can", async () => {
  const during = async () => undefined;
  for (const failures of [3, Number.POSITIVE_INFINITY]) {
    const clock = steppedClock();
    const { display, said } = kioskSession(clock);
    const read = display.windowHidden;
    let left = failures;
    let touchedAt = 0;
    display.windowHidden = async () => {
      if (!said.some((line) => line.startsWith("touch")) || left <= 0) return read();
      touchedAt ||= clock.now();
      left -= 1;
      throw new Error("labwc did not answer");
    };
    const run = blankAndWake(display, { clock })({ lasts: 5_000, during });
    if (Number.isFinite(failures)) {
      assert.match(await run as string, /that reached no page$/);
      assert.equal(left, 0);
    } else {
      await assert.rejects(run, /^Error: the wall display's window was not shown again within 20 s of the waking touch \(labwc did not answer\)$/);
      assert.equal(clock.now() - touchedAt, 20_000);
    }
  }
});
