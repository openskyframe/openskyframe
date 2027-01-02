// The kiosk session's backstop as it runs (#405): what it makes of input, of what the client's page server was told, and
// of the time, with in-memory adapters. When it acts is a table of its own, display-backstop.test.ts. The program with
// swayidle and the compositor is in kiosk-autostart.test.ts, and in the real session in CI (check-kiosk-in-systemd.sh).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultIdleSettings } from "../src/browser/idle-settings.ts";
import { kioskIdleSettings, type KioskIdleSettings } from "../src/browser/kiosk-link.ts";
import { idleLink } from "../src/client/idle-link.ts";
import { idleLinkOf, linkState, rememberedSettings, watchNote, type LinkState } from "../src/client/idle-session.ts";
import { kioskBackstop } from "../src/client/kiosk-idle.ts";
import { guardInPlace, killedUnstarted, unstartedKillGuard } from "./unstarted-kill-guard.ts";

const minutes = 60_000;
const overnight = { from: "22:00", to: "06:30", timezone: "America/Chicago" };

/** A kiosk session that has just started, at the time of day given, with nobody touching it. */
function session({ settings, savedIdleMinutes = 360, time = "12:00" }: { settings?: KioskIdleSettings; savedIdleMinutes?: number; time?: string } = {}) {
  let now = 5 * 24 * 60 * minutes;
  /** What the machine's clock shows is this much more than the time since it started. */
  const clockAt = (time: string) => Date.parse(`2027-06-10T${time}:00-05:00`) - now;
  let clock = clockAt(time);
  const said: LinkState = {};
  const done: string[] = [];
  let watchers = 0;
  let tell: (happened: "input" | "idle" | "gone") => void = () => assert.fail("nothing watches the input");
  let power = "on";
  let noted = false;
  let notedWoken: number | undefined;
  /** What the client waits for. */
  let waits: { until: number; done: () => void }[] = [];
  let offFails = false;
  let windowShown = true;
  let duringPower = () => {};
  const held = new Map<string, () => Promise<void>>();
  let powerFails = false;
  const lines: string[] = [];
  /** A watcher has just started: with no input, it says within a second that nobody touches the display. */
  let fresh = false;
  const kiosk = {
    settings, said, done,
    power: () => power,
    /** What the page server is told: that a touch would be seen now. */
    noted: () => noted,
    /** How long ago the display was last woken, as the page server is told. */
    notedWoken: () => notedWoken === undefined ? undefined : now - notedWoken,
    windowShown: () => windowShown,
    /** Whether powering the screen off fails from here on, with the window hidden before it. */
    offFails(now: boolean) { offFails = now; },
    /** The wall page posts to the client's own page server, which shares the screen and the session with the backstop. */
    async pagePosts(kind: "dark" | "awake" | "alive") {
      const posted = Object.assign(Readable.from([Buffer.from(JSON.stringify({ kind, ...kind === "alive" && { page: "p1" } }))]), { method: "POST", headers: { origin: "https://192.168.1.20:8443" } });
      await client.answer(posted as unknown as IncomingMessage, { writeHead() {}, end() {} } as unknown as ServerResponse, "https://192.168.1.20:8443");
    },
    /** The client starts again after it ended a Firefox that hung. */
    startsAfterHang: () => client.clientStarted({ afterHang: true }),
    /** Happens once, while the next change of the screen's power is under way. */
    duringPower(happens: () => void) { duringPower = happens; },
    /** The next change of the kind given is made only once `until` is over. */
    holdPower(command: "off" | "on" | "show", until: () => Promise<void>) { held.set(command, until); },
    lines,
    /** Whether display-power fails from here on. */
    powerFails(now: boolean) { powerFails = now; },
    /** The machine's clock is set to the time given. */
    setClock(to: string) {
      clock = clockAt(to);
    },
    /** swayidle ends, and does not start again. */
    watcherEnds() { fresh = false; tell("gone"); },
    /** It is there again, and nobody touches the display. */
    watcherReturns() { tell("idle"); },
    /** How many times the watching of the input has been started. */
    watchers: () => watchers,
    wallPage: {
      heard: () => { said.heardAt = now; },
      dark: () => { said.heardAt = said.darkAt = now; power = "off"; },
      awake: () => { said.heardAt = said.awakeAt = now; power = "on"; },
    },
    input() { fresh = false; tell("input"); power = "on"; },
    inputEnds() { tell("idle"); },
    touch() { this.input(); now += 1_000; this.inputEnds(); },
    /** Time passes, with the backstop looking every 5 seconds. With `heard`, the page says each minute that it is alive. */
    async pass(time: number, { heard = false } = {}) {
      for (const end = now + time; now < end;) {
        if (fresh) {
          fresh = false;
          now += 1_000;
          tell("idle");
          now += 4_000;
        } else now += 5_000;
        if (heard && now % minutes === 0) kiosk.wallPage.heard();
        for (let due; (due = waits.find((one) => one.until <= now));) {
          waits = waits.filter((one) => one !== due);
          due.done();
          await new Promise(setImmediate);
        }
        await backstop.look();
      }
    },
  };
  async function displayPower(command: "off" | "on" | "show" | "is-off") {
    if (command === "is-off") {
      if (power !== "off") throw new Error("exit status 1");
      return;
    }
    done.push(command);
    const happens = duringPower;
    duringPower = () => {};
    happens();
    const until = held.get(command);
    held.delete(command);
    await until?.();
    if (command === "off") windowShown = false;
    if (powerFails || offFails && command === "off") throw Object.assign(new Error("wlopm has no display"), { code: 1, signal: null });
    if (command !== "show") power = command;
    else if (power === "on") windowShown = true;
  }
  const client = idleLink({
    remembered: { read: () => kiosk.settings, save() {}, forget() {} }, displayPower,
    backstop: {
      heard() { said.heardAt = now; }, dark() { said.darkAt = now; }, restart() { said.awakeAt = now; }, darkStart() { said.darkStartAt = now; },
      watched: () => noted, wokenSince: (at) => notedWoken !== undefined && notedWoken >= at,
    },
    clock: {
      now: () => now,
      wait: (time, ended) => new Promise((done) => {
        const one = { until: now + time, done };
        waits.push(one);
        ended?.addEventListener("abort", () => { waits = waits.filter((other) => other !== one); done(); });
      }),
    },
  });
  const backstop = kioskBackstop({
    savedIdleMinutes, remembered: () => kiosk.settings, link: () => said, report: (line) => { lines.push(line); }, noteWatched: (watched, wokenAt) => { noted = watched; notedWoken = wokenAt; },
    clock: { now: () => now, time: () => now + clock },
    displayPower,
    watchInput(listener) {
      watchers++;
      fresh = true;
      tell = listener;
      return () => { tell = () => assert.fail("an ended watcher was told of input"); };
    },
  });
  return kiosk;
}

test("with the page silent from the start, the screen is powered off by the remembered dark time and the margin after the last input, once, and the next input starts the time again", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: 5, nightHours: null } });
  await kiosk.pass(3 * minutes);
  kiosk.touch();
  await kiosk.pass(7 * minutes - 10_000);
  assert.equal(kiosk.power(), "on");
  await kiosk.pass(20_000);
  assert.deepEqual([kiosk.power(), kiosk.done], ["off", ["off"]]);
  await kiosk.pass(60 * minutes);
  assert.deepEqual(kiosk.done, ["off"]);
  kiosk.touch();
  await kiosk.pass(7 * minutes - 10_000);
  assert.equal(kiosk.power(), "on");
  await kiosk.pass(20_000);
  assert.equal(kiosk.power(), "off");
});

test("someone who goes on touching the display, or a page that holds a wake lock, for longer than the dark time keeps the screen on", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: 1, nightHours: null } });
  kiosk.input();
  await kiosk.pass(20 * minutes);
  assert.deepEqual(kiosk.done, []);
});

test("a screen the page powered off on its idle time is left alone while the server is lost, long after the backstop's own time, for as long as no night hours have passed", async () => {
  for (const nightHours of [null, overnight]) {
    const kiosk = session({ settings: { darkAfterMinutes: 1, nightHours }, time: "07:00" });
    await kiosk.pass(1 * minutes, { heard: true });
    kiosk.wallPage.dark();
    await kiosk.pass((nightHours ? 23 : 72) * 60 * minutes);
    assert.deepEqual(kiosk.done, []);
  }
});

for (const [name, time, dark] of [["in the night hours", "22:00", 2], ["on its idle time an hour before them", "20:00", 60]] as const) {
  test(`a screen the page powered off ${name}, and says nothing of any more, has power again as they end, with no input, once, and its idle time counts from then`, async () => {
    const kiosk = session({ settings: { darkAfterMinutes: 60, nightHours: overnight }, time });
    await kiosk.pass(dark * minutes, { heard: true });
    kiosk.wallPage.dark();
    // Firefox hangs an hour later.
    await kiosk.pass(60 * minutes, { heard: true });
    const untilMorning = (time === "22:00" ? 8 * 60 + 30 : 10 * 60 + 30) - dark - 60;
    await kiosk.pass(untilMorning * minutes - 5_000);
    assert.deepEqual([kiosk.power(), kiosk.done], ["off", []]);
    await kiosk.pass(10_000);
    assert.deepEqual([kiosk.power(), kiosk.done], ["on", ["on", "show"]]);
    assert.match(kiosk.lines.at(-1)!, /night hours are over.*wall page.*last heard \d+ seconds ago/);
    await kiosk.pass(62 * minutes - 20_000);
    assert.equal(kiosk.power(), "on");
    await kiosk.pass(30_000);
    assert.deepEqual([kiosk.power(), kiosk.done], ["off", ["on", "show", "off"]]);
  });
}

for (const dark of ["by the page", "by the backstop"] as const) {
  test(`a Firefox that hung and is started again behind a screen powered off ${dark} lights no room in the night, and the calendar has the lit screen as the night ends, with no touch, though the page came too late to go dark itself (#512)`, async () => {
    const kiosk = session({ settings: { darkAfterMinutes: 360, nightHours: overnight }, time: "23:00" });
    if (dark === "by the page") {
      await kiosk.pass(2 * minutes, { heard: true });
      await kiosk.pagePosts("dark");
    } else await kiosk.pass(5 * minutes);
    await kiosk.pass(5_000);
    assert.equal(kiosk.power(), "off");
    // The night ends at 06:30. The page that comes at about 06:28 is heard from then on, and has not said that it is dark.
    await kiosk.pass((7 * 60 + 23) * minutes);
    await kiosk.startsAfterHang();
    await kiosk.pass(5_000);
    await kiosk.pagePosts("alive");
    await kiosk.pass(5_000);
    assert.deepEqual([kiosk.power(), kiosk.windowShown(), kiosk.done.includes("on")], ["off", false, false]);
    await kiosk.pass(10 * minutes, { heard: true });
    assert.deepEqual([kiosk.power(), kiosk.windowShown(), kiosk.done.filter((command) => command === "on").length], ["on", true, 1]);
  });
}

test("a Firefox that is started again by day behind a screen that went dark on its idle time leaves it off until a touch (#512)", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: 5, nightHours: null }, time: "10:00" });
  await kiosk.pass(5 * minutes, { heard: true });
  await kiosk.pagePosts("dark");
  await kiosk.pass(5 * minutes);
  await kiosk.startsAfterHang();
  await kiosk.pagePosts("alive");
  await kiosk.pass(24 * 60 * minutes, { heard: true });
  assert.deepEqual([kiosk.power(), kiosk.done.includes("on")], ["off", false]);
  kiosk.touch();
  assert.equal(kiosk.power(), "on");
});

test("a page that is heard to the end of the night hours and no more has its screen powered up a few minutes after them; one that is heard says so itself", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: 360, nightHours: overnight }, time: "22:00" });
  await kiosk.pass(2 * minutes, { heard: true });
  kiosk.wallPage.dark();
  await kiosk.pass(8 * 60 * minutes + 28 * minutes, { heard: true });
  assert.deepEqual(kiosk.done, []);
  await kiosk.pass(1 * minutes);
  assert.deepEqual(kiosk.done, []);
  await kiosk.pass(3 * minutes);
  assert.deepEqual(kiosk.done, ["on", "show"]);
});

test("a power-up that fails as the night hours end is tried again at the next look", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: 360, nightHours: overnight }, time: "23:00" });
  await kiosk.pass(1 * minutes);
  kiosk.wallPage.dark();
  await kiosk.pass(7 * 60 * minutes);
  kiosk.powerFails(true);
  await kiosk.pass(29 * minutes + 20_000).catch(() => undefined);
  await kiosk.pass(20_000).catch(() => undefined);
  assert.deepEqual([kiosk.power(), kiosk.done.slice(-2)], ["off", ["on", "show"]]);
  kiosk.powerFails(false);
  await kiosk.pass(1 * minutes);
  assert.equal(kiosk.power(), "on");
});

test("the machine's clock set back or forward while the page is silent moves the end of the night hours with it, and lights the screen once", async () => {
  for (const [to, off] of [["01:00", 5 * 60 + 25], ["09:00", 0]] as const) {
    const kiosk = session({ settings: { darkAfterMinutes: 360, nightHours: overnight }, time: "23:00" });
    await kiosk.pass(1 * minutes);
    kiosk.wallPage.dark();
    await kiosk.pass(4 * 60 * minutes);
    kiosk.setClock(to);
    await kiosk.pass(off * minutes);
    assert.deepEqual(kiosk.done, []);
    await kiosk.pass(10 * minutes);
    assert.deepEqual(kiosk.done, ["on", "show"]);
  }
});

test("after the page says it is awake, with no input, the watching of the input starts again, and with still no input the backstop powers the screen off by its time counted from then", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: 5, nightHours: null } });
  await kiosk.pass(5 * minutes, { heard: true });
  kiosk.wallPage.dark();
  await kiosk.pass(60 * minutes, { heard: true });
  kiosk.wallPage.awake();
  assert.equal(kiosk.watchers(), 1);
  await kiosk.pass(5_000);
  assert.equal(kiosk.watchers(), 2);
  await kiosk.pass(7 * minutes - 10_000, { heard: true });
  assert.deepEqual([kiosk.power(), kiosk.watchers()], ["on", 2]);
  await kiosk.pass(10_000, { heard: true });
  assert.deepEqual(kiosk.done, ["off"]);
});

test("a session that starts in the night hours is not powered off at once on remembered settings, nor is one whose client has just started again", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: 360, nightHours: overnight }, time: "23:00" });
  await kiosk.pass(4 * minutes - 10_000);
  assert.equal(kiosk.power(), "on");
  // The client that starts again says so as a page does that is awake (idle-link.ts).
  kiosk.wallPage.awake();
  await kiosk.pass(4 * minutes - 5_000);
  assert.equal(kiosk.power(), "on");
  await kiosk.pass(10_000);
  assert.equal(kiosk.power(), "off");
});

test("a screen the backstop powered off is powered up and shown as the night hours end, with no input, and its idle time counts from that moment", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: 5, nightHours: overnight }, time: "23:00" });
  await kiosk.pass(7 * 60 * minutes + 30 * minutes - 5_000);
  assert.deepEqual(kiosk.done, ["off"]);
  await kiosk.pass(5_000);
  assert.deepEqual([kiosk.done, kiosk.watchers()], [["off", "on", "show"], 2]);
  await kiosk.pass(7 * minutes - 5_000);
  assert.equal(kiosk.power(), "on");
  await kiosk.pass(5_000);
  assert.equal(kiosk.power(), "off");
});

test("with the server lost, the disconnected calendar page says nothing: its picture has the screen until the dark time, and a touch powers the screen up with no word from the page", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: 360, nightHours: null } });
  await kiosk.pass(10 * minutes, { heard: true });
  kiosk.touch();
  await kiosk.pass(361 * minutes);
  assert.deepEqual([kiosk.power(), kiosk.done], ["on", []]);
  await kiosk.pass(2 * minutes);
  assert.equal(kiosk.power(), "off");
  kiosk.touch();
  await kiosk.pass(361 * minutes);
  assert.deepEqual([kiosk.power(), kiosk.done], ["on", ["off"]]);
});

test("a display approved after its screen was powered off is lit and shown with no touch, and its own dark time counts from then, not from before (#513)", async () => {
  const kiosk = session({ savedIdleMinutes: 1 });
  await kiosk.pass(10 * 60 * minutes);
  assert.deepEqual([kiosk.power(), kiosk.windowShown(), kiosk.done], ["off", false, ["off"]]);
  // The calendar page says its settings as it opens, and that it is awake 2 seconds later.
  kiosk.settings = { darkAfterMinutes: 5, nightHours: null };
  kiosk.wallPage.heard();
  await kiosk.pass(5_000);
  await kiosk.pagePosts("awake");
  await kiosk.pass(10_000);
  assert.deepEqual([kiosk.power(), kiosk.windowShown(), kiosk.done], ["on", true, ["off", "on", "show"]]);
  await kiosk.pass(6.5 * minutes);
  assert.equal(kiosk.power(), "on");
  await kiosk.pass(60_000);
  assert.equal(kiosk.power(), "off");
});

test("a lit display that waited for approval longer than its own dark time is not powered off as it is approved, before its page says that it is awake (#513)", async () => {
  const kiosk = session({ savedIdleMinutes: 0 });
  await kiosk.pass(24 * 60 * minutes);
  kiosk.settings = { darkAfterMinutes: 360, nightHours: null };
  kiosk.wallPage.heard();
  await kiosk.pass(10_000);
  assert.deepEqual(kiosk.done, []);
  // Were that word lost, the display's own time would still count from the approval.
  await kiosk.pass(362 * minutes - 20_000);
  assert.deepEqual(kiosk.done, []);
  await kiosk.pass(20_000);
  assert.deepEqual(kiosk.done, ["off"]);
});

test("a display that was revoked, waits lit and is approved again counts that approval as a touch too (#513)", async () => {
  const settings = { darkAfterMinutes: 360, nightHours: null };
  const kiosk = session({ savedIdleMinutes: 0, settings });
  await kiosk.pass(10 * minutes, { heard: true });
  kiosk.settings = undefined;
  await kiosk.pass(24 * 60 * minutes);
  assert.deepEqual(kiosk.done, []);
  kiosk.settings = settings;
  kiosk.wallPage.heard();
  await kiosk.pass(10_000);
  assert.deepEqual(kiosk.done, []);
});

test("what the page sends is followed from the next look on, and once forgotten the setup screen's saved time holds again", async () => {
  const kiosk = session({ savedIdleMinutes: 0 });
  await kiosk.pass(24 * 60 * minutes);
  assert.deepEqual(kiosk.done, []);
  kiosk.touch();
  kiosk.settings = { darkAfterMinutes: 1, nightHours: null };
  await kiosk.pass(4 * minutes);
  assert.deepEqual(kiosk.done, ["off"]);
  kiosk.touch();
  kiosk.settings = undefined;
  await kiosk.pass(24 * 60 * minutes);
  assert.deepEqual(kiosk.done, ["off"]);
});

test("the machine's clock set forward over the end of the night hours does not leave a screen off that the backstop powered off in them", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: 360, nightHours: overnight }, time: "23:00" });
  await kiosk.pass(10 * minutes);
  assert.equal(kiosk.power(), "off");
  kiosk.setClock("09:00");
  await kiosk.pass(5_000);
  assert.deepEqual(kiosk.done, ["off", "on", "show"]);
});

test("with the watching of the input gone, the screen is not powered off, and one that is off is powered up, since no touch would wake it", async () => {
  const lit = session({ settings: { darkAfterMinutes: 5, nightHours: null } });
  await lit.pass(3 * minutes);
  assert.equal(lit.noted(), true);
  lit.watcherEnds();
  assert.equal(lit.noted(), false);
  await lit.pass(60 * minutes);
  assert.ok(!lit.done.includes("off"));
  lit.watcherReturns();
  await lit.pass(8 * minutes);
  assert.deepEqual([lit.power(), lit.noted()], ["off", true]);
  // A short absence, as when swayidle is started again, changes nothing.
  lit.watcherEnds();
  await lit.pass(10_000);
  assert.equal(lit.power(), "off");
  await lit.pass(30_000);
  assert.equal(lit.power(), "on");
});

test("with the watching gone and the power-up failing, it is tried again every 30 seconds until it succeeds, and then no more, with a line for the first failure alone", async () => {
  const kiosk = session();
  await kiosk.pass(1 * minutes);
  kiosk.watcherEnds();
  kiosk.powerFails(true);
  const before = kiosk.lines.length;
  await kiosk.pass(5 * minutes);
  const tries = kiosk.done.filter((command) => command === "on").length;
  assert.ok(tries >= 8 && tries <= 10, `${tries} tries in 5 minutes`);
  assert.equal(kiosk.lines.filter((line) => line.endsWith("every 30 seconds: exit-status-1")).length, 1);
  assert.ok(kiosk.lines.length - before <= 2, kiosk.lines.join("\n"));
  kiosk.powerFails(false);
  await kiosk.pass(1 * minutes);
  const succeeded = kiosk.done.length;
  assert.deepEqual(kiosk.done.slice(-2), ["on", "show"]);
  await kiosk.pass(10 * minutes);
  assert.equal(kiosk.done.length, succeeded);
});

test("a power-off of the backstop's own that fails is tried again each minute until the screen is off, with a line for the first failure alone; a touch ends the tries", async () => {
  for (const touched of [false, true]) {
    const kiosk = session({ settings: { darkAfterMinutes: 5, nightHours: null } });
    kiosk.powerFails(true);
    await kiosk.pass(7 * minutes + 10_000);
    assert.deepEqual([kiosk.done, kiosk.lines.length], [["off"], 2]);
    await kiosk.pass(3 * minutes);
    assert.deepEqual([kiosk.done, kiosk.lines.length], [["off", "off", "off", "off"], 2]);
    kiosk.powerFails(false);
    if (touched) kiosk.touch();
    await kiosk.pass(5 * minutes);
    assert.deepEqual([kiosk.power(), kiosk.done.length], touched ? ["on", 4] : ["off", 5]);
  }
});

test("a touch during a power-off of the backstop's own, or during a later try of one, leaves the screen on", async () => {
  for (const fails of [false, true]) {
    const kiosk = session({ settings: { darkAfterMinutes: 5, nightHours: null } });
    kiosk.powerFails(fails);
    if (fails) {
      await kiosk.pass(7 * minutes + 10_000);
      kiosk.powerFails(false);
      kiosk.done.length = 0;
    }
    kiosk.duringPower(() => kiosk.input());
    await kiosk.pass(fails ? 1 * minutes : 7 * minutes + 10_000);
    assert.deepEqual([kiosk.done, kiosk.power()], [["off", "on", "show"], "on"]);
  }
});

test("a power-up at the end of the night that fails is tried again until the screen has power, with a line for the first failure alone", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: null, nightHours: overnight }, time: "06:00" });
  await kiosk.pass(10 * minutes);
  assert.equal(kiosk.power(), "off");
  kiosk.powerFails(true);
  const before = kiosk.lines.length;
  await kiosk.pass(20 * minutes);
  kiosk.done.length = 0;
  await kiosk.pass(10 * minutes);
  // Five looks, and then each minute.
  const tries = kiosk.done.filter((command) => command === "on").length;
  assert.ok(tries >= 13 && tries <= 15, `${tries} tries in 10 minutes`);
  assert.equal(kiosk.power(), "off");
  assert.equal(kiosk.lines.length - before, 2, kiosk.lines.join("\n"));
  kiosk.powerFails(false);
  await kiosk.pass(1 * minutes);
  assert.deepEqual([kiosk.power(), kiosk.done.slice(-2)], ["on", ["on", "show"]]);
});

test("a power-off that failed all night leaves the screen to be lit, and its hidden window shown, as the night ends", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: null, nightHours: overnight }, time: "06:00" });
  kiosk.powerFails(true);
  await kiosk.pass(29 * minutes);
  assert.ok(kiosk.done.length > 1);
  kiosk.powerFails(false);
  kiosk.done.length = 0;
  kiosk.setClock("06:31");
  await kiosk.pass(5_000);
  assert.deepEqual(kiosk.done, ["on", "show"]);
});

test("a power-off that the client still tries again as the backstop ends the night is tried no more, whether it works again just then or never does: the wall stays lit with its window shown", async () => {
  for (const worksAgain of [true, false]) {
    for (const seconds of [0, 15, 30, 45]) {
      const kiosk = session({ settings: { darkAfterMinutes: null, nightHours: overnight }, time: "06:10" });
      kiosk.offFails(true);
      await kiosk.pass(1 * minutes + seconds * 1_000);
      // The page says nothing any more after that, as with the server lost or Firefox hung.
      await kiosk.pagePosts("dark");
      await kiosk.pass(19 * minutes - seconds * 1_000 - 5_000);
      assert.ok(kiosk.done.filter((command) => command === "off").length > 15);
      assert.equal(kiosk.windowShown(), false);
      if (worksAgain) kiosk.duringPower(() => kiosk.offFails(false));
      await kiosk.pass(5 * minutes);
      assert.deepEqual([kiosk.power(), kiosk.windowShown()], ["on", true], `at ${seconds} seconds`);
      assert.ok(!kiosk.done.slice(kiosk.done.indexOf("on")).includes("off"));
    }
  }
});

test("a try of the client's that is under way as the backstop ends the night, and powers the screen off just after the backstop's power-up, is put right", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: null, nightHours: overnight }, time: "06:10" });
  await kiosk.pass(1 * minutes);
  kiosk.offFails(true);
  await kiosk.pagePosts("dark");
  await kiosk.pass(18 * minutes);
  kiosk.offFails(false);
  let powersOff: (() => void) | undefined;
  kiosk.holdPower("off", () => new Promise((resolve) => { powersOff = resolve; }));
  // The backstop's power-up finds the screen on. The client's try ends before the backstop has shown the window.
  let between = false;
  kiosk.holdPower("show", async () => {
    between = powersOff !== undefined;
    powersOff?.();
    for (let turns = 0; turns < 5; turns++) await new Promise(setImmediate);
  });
  await kiosk.pass(5 * minutes);
  assert.ok(between, "no try was under way");
  assert.deepEqual([kiosk.power(), kiosk.windowShown()], ["on", true]);
});

test("a power-off that the client tries again is tried no more once the backstop has lit the wall because nothing watched for a touch", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: null, nightHours: null } });
  await kiosk.pass(1 * minutes);
  kiosk.offFails(true);
  await kiosk.pagePosts("dark");
  await kiosk.pass(1 * minutes);
  kiosk.watcherEnds();
  await kiosk.pass(40_000);
  kiosk.offFails(false);
  kiosk.watcherReturns();
  await kiosk.pass(10 * minutes);
  assert.deepEqual([kiosk.power(), kiosk.windowShown()], ["on", true]);
});

test("a window that a failed power-off hid is shown at the end of the night though the power-up fails, as when the display is lit and cannot be read", async () => {
  const kiosk = session({ settings: { darkAfterMinutes: null, nightHours: overnight }, time: "06:10" });
  kiosk.powerFails(true);
  await kiosk.pass(19 * minutes);
  assert.ok(!kiosk.done.includes("show"));
  await kiosk.pass(1 * minutes + 10_000);
  assert.deepEqual(kiosk.done.slice(-2), ["on", "show"]);
});

test("the page server is told of a touch as it begins, and when the display was last woken, of which the backstop's own start and power-ups are some, and not of a watching that only starts again", async () => {
  const kiosk = session();
  await kiosk.pass(1 * minutes);
  // Its start script lights the display before it starts it again.
  assert.deepEqual([kiosk.noted(), kiosk.notedWoken()], [true, 1 * minutes]);
  kiosk.input();
  assert.deepEqual([kiosk.noted(), kiosk.notedWoken()], [false, 0]);
  kiosk.inputEnds();
  await kiosk.pass(1 * minutes);
  assert.deepEqual([kiosk.noted(), kiosk.notedWoken()], [true, 1 * minutes]);
  kiosk.watcherEnds();
  kiosk.watcherReturns();
  kiosk.wallPage.awake();
  await kiosk.pass(1 * minutes);
  assert.deepEqual([kiosk.noted(), kiosk.notedWoken()], [true, 2 * minutes]);
});

test("someone touching the display, or a watcher that has only just started, is not yet one that would tell of the next touch", async () => {
  const kiosk = session();
  assert.equal(kiosk.noted(), false);
  await kiosk.pass(5_000);
  assert.equal(kiosk.noted(), true);
  kiosk.input();
  assert.equal(kiosk.noted(), false);
  kiosk.inputEnds();
  assert.equal(kiosk.noted(), true);
});

function folder(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-idle-session-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("a session that ends while swayidle could not be started sends no stop signal, as there is no process to take it", (t) => {
  const home = folder(t);
  // With no PATH there is no swayidle, and no process has this ID, so the session is over at once.
  const { status, stdout, stderr } = spawnSync(process.execPath, [...unstartedKillGuard, fileURLToPath(new URL("../src/client/kiosk-idle.ts", import.meta.url))], {
    env: { PATH: "/nowhere", HOME: home, XDG_RUNTIME_DIR: home, LABWC_PID: "999999999" }, encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL",
  });
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^kiosk-idle: until a wall page has sent its idle settings/m);
  assert.ok(stderr.includes(guardInPlace), stderr);
  assert.ok(!stderr.includes(killedUnstarted), stderr);
});

test("the settings the page sent are kept in the client's configuration directory from one session to the next, until they are forgotten; what is no idle settings is taken for nothing remembered", (t) => {
  const directory = join(folder(t), "configuration");
  const settings = { darkAfterMinutes: 45, nightHours: overnight };
  assert.equal(rememberedSettings(directory).read(), undefined);
  const nightOnly = { darkAfterMinutes: null, nightHours: overnight };
  rememberedSettings(directory).save(nightOnly);
  assert.deepEqual(rememberedSettings(directory).read(), nightOnly);
  rememberedSettings(directory).forget();
  rememberedSettings(directory).save(settings);
  assert.deepEqual(rememberedSettings(directory).read(), settings);
  rememberedSettings(directory).forget();
  assert.equal(rememberedSettings(directory).read(), undefined);
  for (const damaged of ['{"darkAfterMin', '{"darkAfterMinutes": 0, "nightHours": null}', "null"]) {
    writeFileSync(join(directory, "idle-settings.json"), damaged);
    assert.equal(rememberedSettings(directory).read(), undefined, damaged);
  }
});

test("what the page server was told reaches the backstop through the session's runtime directory, and a client that starts again keeps what is there", (t) => {
  const runtime = folder(t);
  let now = 100;
  assert.deepEqual(linkState(runtime, () => now).read(), {});
  const first = linkState(runtime, () => now);
  first.heard();
  now = 200;
  first.dark();
  assert.deepEqual(linkState(runtime, () => now).read(), { heardAt: 100, darkAt: 200 });
  now = 300;
  linkState(runtime, () => now).restart();
  assert.deepEqual(linkState(runtime, () => now).read(), { heardAt: 100, darkAt: 200, awakeAt: 300 });
  mkdirSync(join(runtime, "elsewhere"));
  assert.deepEqual(linkState(join(runtime, "elsewhere"), () => now).read(), {});
});

test("a client that starts in the kiosk session powers the screen up and starts the backstop's time again; one in a desktop session touches no screen", async (t) => {
  const home = folder(t);
  const runtime = folder(t);
  const powered: string[] = [];
  const power = async (command: string) => { powered.push(command); };
  t.mock.method(console, "log", () => undefined);
  await idleLink(idleLinkOf({ HOME: home, XDG_RUNTIME_DIR: runtime }, power)).clientStarted();
  assert.deepEqual([powered, linkState(runtime, () => 0).read()], [[], {}]);
  await idleLink(idleLinkOf({ HOME: home, XDG_RUNTIME_DIR: runtime, OPENSKYFRAME_CLIENT_KIOSK_SESSION: "1" }, power)).clientStarted();
  assert.deepEqual([powered, Object.keys(linkState(runtime, () => 0).read())], [["on", "show"], ["awakeAt"]]);
});

test("the note that the input is watched counts while it is fresh and the program that wrote it runs, and not once it is taken back", (t) => {
  const runtime = folder(t);
  let now = 1_000;
  const page = watchNote(runtime, () => now);
  assert.equal(page.watched(), false);
  page.note(true);
  assert.equal(page.watched(), true);
  now += 14_000;
  assert.equal(page.watched(), true);
  now += 2_000;
  assert.equal(page.watched(), false);
  page.note(true);
  page.note(false);
  assert.equal(page.watched(), false);
  assert.equal(page.wokenSince(0), false);
  // A touch is known from its beginning, while the next one would not be told of.
  for (const watched of [false, true]) {
    page.note(watched, now - 1_000);
    assert.deepEqual([page.watched(), page.wokenSince(now - 2_000), page.wokenSince(now - 1_000), page.wokenSince(now)], [watched, true, true, false]);
  }
  page.note(false);
  // A program that was killed took nothing back.
  const { pid } = spawnSync("true");
  watchNote(runtime, () => now, pid).note(true);
  assert.equal(page.watched(), false);
});

test("with Screensaver only the backstop never powers the display off, with the page alive or silent, for a week and whatever the setup screen has; nor does it once the display is changed to that while the page is dark", async () => {
  const screensaverOnly = kioskIdleSettings({ ...defaultIdleSettings, whenIdle: "screensaver", darkAfterMinutes: 1 });
  for (const heard of [true, false]) {
    const kiosk = session({ settings: screensaverOnly, savedIdleMinutes: 1 });
    kiosk.touch();
    await kiosk.pass(7 * 24 * 60 * minutes, { heard });
    assert.deepEqual([kiosk.power(), kiosk.done], ["on", []]);
  }
  const changed = session({ settings: kioskIdleSettings({ ...defaultIdleSettings, darkAfterMinutes: 1 }) });
  await changed.pass(1 * minutes, { heard: true });
  changed.wallPage.dark();
  await changed.pass(10 * minutes, { heard: true });
  // The page's word on its settings comes up to a minute after its word that it is awake.
  changed.wallPage.awake();
  await changed.pass(1 * minutes, { heard: true });
  changed.settings = screensaverOnly;
  await changed.pass(24 * 60 * minutes, { heard: true });
  assert.deepEqual([changed.power(), changed.done], ["on", []]);
});

test("settings that change while the client cannot hear of them leave the backstop with the ones it has, until the page is heard again", async () => {
  const kiosk = session({ settings: kioskIdleSettings({ ...defaultIdleSettings, darkAfterMinutes: 5 }) });
  await kiosk.pass(7 * minutes - 5_000);
  assert.equal(kiosk.power(), "on");
  await kiosk.pass(5_000);
  assert.equal(kiosk.power(), "off");
  kiosk.touch();
  kiosk.settings = kioskIdleSettings({ ...defaultIdleSettings, whenIdle: "screensaver" });
  await kiosk.pass(24 * 60 * minutes);
  assert.equal(kiosk.power(), "on");
});
