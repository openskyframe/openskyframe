// A wall display's night hours (#367) in the idle module with in-memory adapters: what the household sees through a night
// and in the morning, with nobody touching the display. The times are fixed ones of the household's clock in Chicago.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CalendarSnapshot } from "../src/browser/calendar-snapshot.ts";
import type { IdleScreen } from "../src/browser/idle-display.ts";
import { inMemoryInputs, inMemoryLayer, inMemoryPage, inMemoryPlugin, inMemoryScreen, inMemoryScreensaver } from "../src/browser/idle-display-memory.ts";
import { startIdleDisplay } from "../src/browser/idle-display.ts";
import { defaultIdleSettings, idleChoices, type IdleSettings } from "../src/browser/idle-settings.ts";
import { kioskLink } from "../src/browser/kiosk-link.ts";
import { markReplacements } from "../src/browser/last-touch.ts";
import { wallHandoverUrl } from "../src/browser/wall-addresses.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;
const nightHours = { from: "22:00", to: "06:00", timezone: "America/Chicago" };
const evening = Date.parse("2027-06-10T21:00:00-05:00");
const morning = Date.parse("2027-06-11T06:00:00-05:00");

type Display = { clock: ReturnType<typeof inMemoryClock>; storage: ReturnType<typeof inMemoryStorage>; session: ReturnType<typeof inMemoryStorage> };
const newDisplay = (now = evening): Display => ({ clock: inMemoryClock(now), storage: inMemoryStorage(), session: inMemoryStorage() });

/** A page of a display with night hours from 22:00 to 6:00, opened at 21:00 unless the display is given. With `screen` null nothing has power over the screen for it, as for the disconnected calendar page. */
function open({ display = newDisplay(), page = inMemoryPage(), layer = inMemoryLayer(), settings = {}, serverAhead = 0, screensaver = inMemoryScreensaver(), screen: given }: {
  display?: Display; page?: ReturnType<typeof inMemoryPage>; layer?: ReturnType<typeof inMemoryLayer>; settings?: Partial<IdleSettings>; serverAhead?: number; screensaver?: ReturnType<typeof inMemoryScreensaver>; screen?: IdleScreen | null;
} = {}) {
  const [inputs, screen] = [inMemoryInputs(), inMemoryScreen()];
  page.follow(display.clock, serverAhead);
  page.setIdleSettings({ nightHours, ...settings });
  const idleness = startIdleDisplay({ ...display, inputs, page, layer, screensaver, screen: given === null ? undefined : given ?? screen });
  let released = 0;
  idleness.onRelease(() => { if (!idleness.holdsPage()) released++; });
  return {
    ...display, display, page, layer, idleness, inputs, released: () => released,
    /** What the kiosk session was told since this was read last. */
    told: () => screen.told.splice(0),
    sees: () => ({ picture: "screensaver", plugin: "plugin", "still calendar": "still calendar", black: "dark", nothing: "calendar", "clear layer": "calendar" })[layer.over()],
    /** Time passes until this instant by the display's clock. */
    until(instant: number) { display.clock.advance(instant - display.clock.now()); },
    tap() {
      const touch = inputs.press();
      touch.lift();
      display.clock.advance(second);
      return touch.reachedPage();
    },
    /** The administrator saves other settings, which the display is told of. */
    saves(next: Partial<IdleSettings>) { page.setIdleSettings(next); idleness.idleSettingsChanged(); },
    /** A check with the server, whose clock is this far ahead of the display's own. */
    checks(serverAhead: number) { idleness.showCalendar({ title: "June 2027", month: "2027-06", calendarHtml: "[]", refreshedAt: display.clock.now() + serverAhead } as CalendarSnapshot); },
  };
}

for (const [name, given] of [
  ["a screensaver", {}],
  ["a still calendar", { lessMotion: true }],
  ["a screensaver plugin", { plugin: true }],
] as const) {
  test(`a night with nobody at the display: ${name} is dark as the night begins, a touch wakes it for two minutes, and at the end the calendar is there with no touch, for the whole of the screensaver's time`, () => {
    const plugin = "plugin" in given ? inMemoryPlugin() : undefined;
    const page = inMemoryPage();
    if ("lessMotion" in given) page.setLessMotion(true);
    const wall = open({ page, layer: inMemoryLayer({ plugin }) });
    const picture = { "a screensaver": "screensaver", "a still calendar": "still calendar", "a screensaver plugin": "plugin" }[name];
    const answers = () => { if (plugin?.running()) plugin.answers(); };
    wall.clock.advance(10 * minute);
    answers();
    for (; wall.clock.now() < evening + hour - second; wall.clock.advance(second)) answers();
    assert.equal(wall.sees(), picture);
    answers();
    wall.until(evening + hour);
    assert.equal(wall.sees(), "dark");
    assert.equal(wall.layer.isDrawing(), false);

    wall.until(morning - 4 * hour);
    assert.equal(wall.sees(), "dark");
    assert.equal(wall.tap(), false);
    assert.equal(wall.sees(), "calendar");
    wall.until(morning - 4 * hour + 2 * minute - 1);
    assert.equal(wall.sees(), "calendar");
    wall.clock.advance(1);
    assert.equal(wall.sees(), "dark");

    const released = wall.released();
    wall.until(morning - 1);
    assert.equal(wall.sees(), "dark");
    assert.equal(wall.idleness.holdsPage(), true);
    wall.clock.advance(1);
    // Nothing is left over the page, and it is let go: what changed overnight can take its place.
    assert.deepEqual([wall.layer.over(), wall.idleness.holdsPage(), wall.released()], ["nothing", false, released + 1]);
    wall.clock.advance(10 * minute - 1);
    assert.equal(wall.sees(), "calendar");
    wall.clock.advance(1);
    answers();
    assert.equal(wall.sees(), picture);
  });
}

for (const whenIdle of idleChoices) {
  test(`with ${whenIdle}, someone using the display as the night begins is not interrupted, it is dark two minutes after they stop, and the first touch of the morning reaches the page`, () => {
    const wall = open({ settings: { whenIdle } });
    for (let at = evening; at < evening + 90 * minute; at += minute) {
      wall.until(at);
      assert.equal(wall.sees(), "calendar", new Date(at).toISOString());
      assert.equal(wall.tap(), true);
    }
    const stopped = evening + 89 * minute;
    wall.until(stopped + 2 * minute - 1);
    assert.equal(wall.sees(), "calendar");
    // The tap's lift and click count too, and come in the same moment.
    wall.clock.advance(1);
    assert.equal(wall.sees(), "dark");
    wall.until(morning + 5 * second);
    assert.equal(wall.sees(), "calendar");
    assert.equal(wall.tap(), true);
  });
}

test("a field that gave up focus for the night has it again in the morning", () => {
  const page = inMemoryPage();
  page.focusField();
  const wall = open({ page });
  wall.until(morning - 1);
  assert.equal(page.focus(), "nothing");
  wall.until(morning);
  assert.equal(page.focus(), "field");
});

for (const [name, serverAhead] of [["slow", hour], ["fast", -hour]] as const) {
  test(`a display whose own clock is an hour ${name} is dark and awake at the household's times, as its page tells them and as each check with the server does`, () => {
    for (const byCheck of [false, true]) {
      // It is 21:00 for the household.
      const wall = open({ display: newDisplay(evening - serverAhead), serverAhead: byCheck ? 0 : serverAhead });
      if (byCheck) wall.checks(serverAhead);
      wall.until(evening + hour - serverAhead - 1);
      assert.equal(wall.sees(), "screensaver");
      wall.clock.advance(1);
      assert.equal(wall.sees(), "dark");
      wall.until(morning - serverAhead - 1);
      assert.equal(wall.sees(), "dark");
      wall.clock.advance(1);
      assert.equal(wall.sees(), "calendar");
    }
  });
}

test("a display whose clock is set back three hours in the night is told so by the next check, and has its calendar in the morning at the household's time", () => {
  const wall = open();
  wall.until(morning - hour);
  assert.equal(wall.sees(), "dark");
  wall.clock.setBack(3 * hour);
  wall.checks(3 * hour);
  wall.clock.advance(hour - 1);
  assert.equal(wall.sees(), "dark");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "calendar");
});

test("checks whose answers take now more and now less time, so that the server's clock seems to go back and forth by half a second, turn the display dark once and light it once", () => {
  const wall = open();
  const seen: string[] = [];
  for (let step = 0; wall.clock.now() < morning + 9 * minute; step++) {
    wall.checks(step % 2 ? 500 : -500);
    wall.clock.advance(250);
    if (seen.at(-1) !== wall.sees()) seen.push(wall.sees());
    if (wall.clock.now() > evening + hour + minute && wall.clock.now() < morning - minute) wall.until(morning - minute);
  }
  assert.deepEqual(seen, ["calendar", "screensaver", "dark", "calendar"]);
});

test("a computer that slept through the end of the night shows the calendar within a minute of waking", () => {
  const wall = open();
  wall.until(morning - 7 * hour);
  assert.equal(wall.sees(), "dark");
  // No timer ran meanwhile.
  wall.clock.setBack(-(9 * hour));
  wall.clock.advance(minute);
  assert.equal(wall.sees(), "calendar");
});

test("a page that is hidden through the night looks as it ends, keeps that as the time to count from, and shows the calendar when it is shown", () => {
  const wall = open();
  wall.until(evening + hour);
  assert.equal(wall.sees(), "dark");
  // As when the screen loses its power.
  wall.page.hide();
  assert.equal(wall.layer.over(), "nothing");
  const lastTouch = () => Number(wall.storage.entries.get("openskyframe.lastTouch"));
  wall.until(morning - 1);
  assert.equal(lastTouch(), evening);
  wall.clock.advance(1);
  assert.equal(lastTouch(), morning);
  assert.equal(wall.layer.over(), "nothing");
  wall.until(morning + hour);
  wall.page.show();
  assert.equal(wall.sees(), "calendar");
});

test("a page that comes in place of another by itself is dark at once inside the night, and shows the calendar after it, though the last touch was the evening before", () => {
  for (const [at, expected] of [[morning - hour, "dark"], [morning, "calendar"], [morning + 9 * minute, "calendar"], [morning + 10 * minute, "screensaver"]] as const) {
    const display = newDisplay();
    // The evening's page. Its browser is gone, and with it what it waited for.
    open({ display: { ...display, clock: inMemoryClock(evening) } });
    const next: Display = { ...display, clock: inMemoryClock(at) };
    markReplacements({ goTo() {}, reload() {} }, () => false, next).reload();
    assert.equal(open({ display: next }).sees(), expected, new Date(at).toISOString());
  }
});

test("night hours saved during them turn an idle display dark as it is told, and taken away they bring back what is due without them", () => {
  const wall = open({ display: newDisplay(evening + 2 * hour), settings: { nightHours: undefined } });
  wall.clock.advance(15 * minute);
  assert.equal(wall.sees(), "screensaver");
  wall.saves({ nightHours });
  assert.equal(wall.sees(), "dark");
  wall.saves({});
  assert.equal(wall.sees(), "screensaver");
  wall.saves({ whenIdle: "dark", nightHours });
  assert.equal(wall.sees(), "dark");
  const released = wall.released();
  wall.saves({ whenIdle: "dark" });
  assert.deepEqual([wall.sees(), wall.released()], ["calendar", released + 1]);
});

test("night hours saved by day light no display that is dark, and it shows its calendar as the next night ends", () => {
  const wall = open({ display: newDisplay(morning - 10 * hour), settings: { nightHours: undefined, darkAfterMinutes: 20 } });
  wall.until(morning + 8 * hour);
  assert.equal(wall.sees(), "dark");
  let uncovered = 0;
  wall.idleness.onUncover(() => uncovered++);
  wall.saves({ nightHours, darkAfterMinutes: 20 });
  assert.deepEqual([wall.sees(), uncovered], ["dark", 0]);
  wall.until(morning + 24 * hour - 1);
  assert.deepEqual([wall.sees(), uncovered], ["dark", 0]);
  wall.clock.advance(1);
  assert.deepEqual([wall.sees(), uncovered], ["calendar", 1]);
});

test("a display that is not paired any more waits for no night, and a page that pairs one has none", () => {
  const revoked = open();
  revoked.until(evening + hour);
  revoked.idleness.end();
  assert.equal(revoked.clock.waiting(), 0);
  const pairing = open({ page: inMemoryPage({ paired: false }) });
  pairing.until(morning - hour);
  assert.equal(pairing.layer.over(), "nothing");
});

test("a week of nights goes by with one wait at a time, each with its calendar in the morning", () => {
  const wall = open({ settings: { whenIdle: "dark" } });
  for (let night = 0; night < 7; night++) {
    wall.until(morning + night * 24 * hour - 1);
    assert.equal(wall.sees(), "dark");
    assert.equal(wall.clock.waiting(), 1);
    wall.clock.advance(1);
    assert.equal(wall.sees(), "calendar");
    wall.clock.advance(6 * hour);
    assert.equal(wall.sees(), "dark");
  }
});

// The kiosk's screen (#405): its power goes with dark, which hides the page, and nothing but the page's word brings it back.
const offFor = (wall: ReturnType<typeof open>) => { wall.page.hide(); return wall; };
const hiddenPage = () => { const page = inMemoryPage(); page.hide(); return page; };

test("a page whose screen the night powered off says once that it is awake as the night ends, hidden as it is, and not before; shown by that, it has the calendar for the whole of its times", () => {
  const wall = open();
  wall.until(evening + hour);
  assert.deepEqual(wall.told(), ["dark"]);
  offFor(wall);
  wall.until(morning - 1);
  assert.deepEqual(wall.told(), []);
  wall.clock.advance(1);
  assert.deepEqual(wall.told(), ["awake"]);
  wall.page.show();
  wall.clock.advance(10 * minute - 1);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "screensaver");
  assert.deepEqual(wall.told(), []);
});

test("a page that is black on a lit screen as the night ends says that it is awake too, once", () => {
  const wall = open();
  wall.until(morning - minute);
  assert.equal(wall.sees(), "dark");
  wall.told();
  wall.until(morning + minute);
  assert.deepEqual([wall.sees(), wall.told()], ["calendar", ["awake"]]);
});

test("a display that went dark on its idle time before the night has its calendar back as the night ends, and not a moment sooner", () => {
  const wall = open({ settings: { darkAfterMinutes: 30 } });
  wall.until(evening + 30 * minute);
  assert.deepEqual(wall.told(), ["dark"]);
  offFor(wall);
  wall.until(morning - 1);
  assert.deepEqual(wall.told(), []);
  wall.clock.advance(1);
  assert.deepEqual(wall.told(), ["awake"]);
});

test("a hidden page whose screen was never told of dark has it powered off within a minute of when the night has it dark, once, and on again as it ends", () => {
  const wall = offFor(open());
  wall.until(evening + hour - 1);
  assert.deepEqual(wall.told(), []);
  wall.until(evening + hour + minute);
  assert.deepEqual(wall.told(), ["dark"]);
  wall.until(morning - 1);
  assert.deepEqual(wall.told(), []);
  wall.clock.advance(1);
  assert.deepEqual(wall.told(), ["awake"]);
  // By day a hidden page has nothing due.
  wall.until(morning + 12 * hour);
  assert.deepEqual(wall.told(), []);
});

test("a page that is still on a lit screen though it said dark in the night says so again each minute, as when nothing watched for the touch that would wake it; one whose screen is off does not", () => {
  const wall = open();
  wall.until(evening + hour);
  assert.deepEqual(wall.told(), ["dark"]);
  // Every reply of the server has the page look.
  const looks = (time: number) => { for (let passed = 0; passed < time; passed += second) { wall.clock.advance(second); wall.page.stateAppearanceAgain(); } };
  looks(minute - second);
  assert.deepEqual(wall.told(), []);
  looks(second);
  assert.deepEqual(wall.told(), ["dark"]);
  // And with nothing that has it look but the time.
  wall.clock.advance(3 * minute);
  assert.deepEqual(wall.told(), ["dark", "dark", "dark"]);
  offFor(wall);
  wall.clock.advance(hour);
  assert.deepEqual(wall.told(), []);
});

test("a hidden page that another takes the place of in the night leaves the screen off until the night ends, by either, or while the one goes and the other comes", () => {
  for (const serverAhead of [0, hour]) {
    for (const comesAt of [morning - 3 * hour, morning + 5 * second]) {
      const before = offFor(open({ display: newDisplay(evening - serverAhead), serverAhead }));
      before.until(evening + 2 * hour - serverAhead);
      before.told();
      before.until(morning - 4 * hour - serverAhead);
      // Its last look is behind it, and it runs no more.
      const display = { ...newDisplay(comesAt - serverAhead), storage: before.storage, session: before.session };
      const wall = open({ display, page: hiddenPage(), serverAhead });
      assert.deepEqual(wall.told(), comesAt < morning ? [] : ["awake"]);
      wall.until(morning + minute - serverAhead);
      assert.deepEqual(wall.told(), comesAt < morning ? ["awake"] : []);
    }
  }
});

test("a hidden page that comes after the display's clock was set back does not take dark for over: the screen stays off, by day until a touch and by night until the night ends, and other settings are judged by how long nobody had touched the display", () => {
  const replaced = (before: ReturnType<typeof open>, setBack: number, serverAhead: number, settings: Partial<IdleSettings> = {}) => {
    const display = { ...newDisplay(before.clock.now() - setBack), storage: before.storage, session: before.session };
    return open({ display, page: hiddenPage(), serverAhead, settings });
  };
  // By night, with the server's clock right, and with one computer for both, whose clock went back into the evening.
  for (const serverAhead of [3 * hour, 0]) {
    const before = open();
    before.until(evening + 2 * hour);
    offFor(before);
    const wall = replaced(before, 3 * hour, serverAhead);
    assert.deepEqual(wall.told(), []);
    wall.until(morning - serverAhead - 1);
    assert.deepEqual(wall.told().filter((word) => word !== "dark"), []);
    wall.clock.advance(1);
    assert.deepEqual(wall.told(), ["awake"]);
  }
  // By day: dark after 30 minutes, and the clock is set back by an hour.
  const byDay = { darkAfterMinutes: 30, nightHours: undefined };
  const before = open({ settings: byDay });
  before.until(evening + 30 * minute);
  assert.deepEqual(before.told(), ["dark"]);
  offFor(before);
  assert.deepEqual(replaced(before, hour, 0, byDay).told(), []);
  assert.deepEqual(replaced(before, hour, 0, { ...byDay, screensaverAfterMinutes: 5 }).told(), []);
  assert.deepEqual(replaced(before, hour, 0, { ...byDay, darkAfterMinutes: 31 }).told(), ["awake"]);
});

test("a hidden page that comes at the household's 22:30 to a display whose clock is an hour slow leaves the screen off, with the settings that dark was said by and with others", () => {
  for (const others of [{}, { screensaverAfterMinutes: 5 }]) {
    const settings = { whenIdle: "screensaver" } as const;
    const before = open({ display: newDisplay(evening - hour), serverAhead: hour, settings });
    before.until(evening);
    assert.deepEqual(before.told(), ["dark"]);
    offFor(before);
    before.until(evening + hour / 2);
    before.told();
    const wall = open({ display: before.display, page: hiddenPage(), serverAhead: hour, settings: { ...settings, ...others } });
    assert.deepEqual(wall.told(), []);
  }
});

test("a built-in screensaver that failed in the evening starts again the next day with no touch, and so does a plugin that the server had not sent; one that failed stays off", () => {
  const failing = inMemoryScreensaver({ fails: "start" });
  const wall = open({ screensaver: failing });
  wall.until(evening + 30 * minute);
  assert.equal(wall.sees(), "calendar");
  const tried = failing.told.length;
  wall.until(morning + 10 * minute - 1);
  assert.equal(failing.told.length, tried);
  wall.clock.advance(1);
  assert.ok(failing.told.length > tried);

  for (const [status, inItsPlace, nextDay] of [["failed", "still calendar", "still calendar"], ["unavailable", "screensaver", "plugin"]] as const) {
    const plugin = inMemoryPlugin();
    const withPlugin = open({ layer: inMemoryLayer({ plugin }) });
    withPlugin.clock.advance(10 * minute);
    plugin.says({ status });
    assert.equal(withPlugin.sees(), inItsPlace);
    withPlugin.until(morning + 10 * minute - 1);
    assert.equal(withPlugin.sees(), "calendar");
    withPlugin.clock.advance(1);
    if (nextDay === "plugin") plugin.answers();
    assert.equal(withPlugin.sees(), nextDay, status);
  }
});

/** The page that takes the place of a hidden one at an instant, on the same display, itself hidden. */
function nextHidden(before: ReturnType<typeof open>, at: number, given: Parameters<typeof open>[0] = {}) {
  return open({ display: { ...newDisplay(at), storage: before.storage, session: before.session }, page: hiddenPage(), ...given });
}

test("a server that is lost for a few minutes across the end of the night leaves no dark screen: the disconnected page can tell nobody, and the live page that comes back, hidden, says that it is awake", () => {
  const live = offFor(open());
  live.until(evening + 2 * hour);
  assert.deepEqual(live.told(), ["dark"]);
  live.until(morning - 90 * second);
  const disconnected = nextHidden(live, morning - 90 * second, { screen: null });
  disconnected.until(morning + minute);
  assert.deepEqual(nextHidden(disconnected, morning + minute).told(), ["awake"]);
});

test("a night's dark that came on the disconnected page is known to the live page that comes back: in the night it has the screen told of dark, and after it of awake", () => {
  for (const comesAt of [morning - 3 * hour, morning + 2 * second]) {
    const disconnected = open({ screen: null });
    disconnected.until(evening + hour);
    assert.equal(disconnected.sees(), "dark");
    // The backstop powers the screen off, which hides the page.
    offFor(disconnected);
    disconnected.until(comesAt);
    const live = nextHidden(disconnected, comesAt);
    live.until(comesAt + 3 * minute);
    assert.deepEqual(live.told(), comesAt < morning ? ["dark"] : ["awake"]);
    live.until(morning + 5 * minute);
    assert.deepEqual(live.told(), comesAt < morning ? ["awake"] : []);
  }
});

test("a disconnected page that is touched, or shown as its screen is powered up, ends the dark that it or a live page kept: one that comes hidden after the night does not light the screen again", () => {
  for (const wakes of ["touched", "shown"]) {
    const live = open();
    live.until(evening + (wakes === "shown" ? 2 * hour : minute));
    const disconnected = nextHidden(live, live.clock.now(), { screen: null });
    if (wakes === "touched") disconnected.page.show();
    disconnected.until(morning - minute);
    if (wakes === "shown") disconnected.page.show();
    else {
      assert.equal(disconnected.sees(), "dark");
      disconnected.tap();
    }
    disconnected.until(morning + hour);
    assert.deepEqual(nextHidden(disconnected, morning + hour).told(), [], wakes);
  }
});

test("a dark that a hidden disconnected page has kept since the night before lights no room when a live page comes back in the next night; the screen comes on as that night ends", () => {
  const live = offFor(open());
  live.until(evening + 90 * minute);
  // The backstop lights the screen in the morning, but the window stays hidden all day.
  const disconnected = nextHidden(live, evening + 90 * minute, { screen: null });
  const secondNight = morning + 20 * hour;
  disconnected.until(secondNight);
  const back = nextHidden(disconnected, secondNight);
  back.until(morning + 24 * hour - 1);
  assert.deepEqual(back.told().filter((word) => word === "awake"), []);
  back.clock.advance(1);
  assert.deepEqual(back.told(), ["awake"]);
});

test("a night that ended while no live page was there is over also for one that states its idle settings otherwise, as after an update of the server; with a night of theirs still on, once that ends", () => {
  const live = offFor(open());
  live.until(morning - minute);
  assert.deepEqual(nextHidden(live, morning + minute, { settings: { screensaverAfterMinutes: 11 } }).told(), ["awake"]);

  const other = offFor(open());
  other.until(morning - minute);
  const longer = nextHidden(other, morning + minute, { settings: { nightHours: { ...nightHours, to: "07:00" } } });
  longer.until(morning + hour - 1);
  assert.deepEqual(longer.told().filter((word) => word === "awake"), []);
  longer.clock.advance(1);
  assert.deepEqual(longer.told(), ["awake"]);
});

test("a word of awake that the client never took is not said in the next night, by a live page that comes back after a day of the disconnected page, hidden or shown", async () => {
  for (const shown of [false, true]) {
    const display = newDisplay(morning - hour);
    const words: string[] = [];
    let takes = false;
    /** The display's link to the client, on a page of it. */
    const linked = (at: Display) => kioskLink({
      ...at, fragment: new URL(wallHandoverUrl("https://192.168.1.20:8443")).hash, paired: true, idleSettings: () => ({ ...defaultIdleSettings, nightHours }),
      post: async ({ kind }) => { words.push(kind); return takes; },
    });
    const live = offFor(open({ display, screen: linked(display) }));
    live.until(morning + 5 * second);
    assert.ok(words.includes("awake"));

    const disconnected = nextHidden(live, morning + minute, { screen: null });
    if (shown) disconnected.page.show();
    disconnected.until(morning + 17 * hour);
    if (shown) disconnected.page.hide();
    words.length = 0;
    takes = true;
    const later = { ...newDisplay(morning + 17 * hour), storage: live.storage, session: live.session };
    const back = open({ display: later, page: hiddenPage(), screen: linked(later) });
    for (let step = 0; step < 60; step++) {
      back.clock.advance(5 * second);
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(words.filter((word) => word === "awake"), [], shown ? "shown" : "hidden");
    back.until(morning + 24 * hour);
    assert.equal(words.filter((word) => word === "awake").length, 1);
  }
});

test("a word of awake that the client never took in the morning is said by the live page that comes back after the disconnected one", async () => {
  const words: string[] = [];
  const display = newDisplay(morning - hour);
  const linked = (at: Display, takes: boolean) => kioskLink({
    ...at, fragment: new URL(wallHandoverUrl("https://192.168.1.20:8443")).hash, paired: true, idleSettings: () => ({ ...defaultIdleSettings, nightHours }),
    post: async ({ kind }) => { words.push(kind); return takes; },
  });
  const live = offFor(open({ display, screen: linked(display, false) }));
  live.until(morning + second);
  const disconnected = nextHidden(live, morning + 5 * second, { screen: null });
  disconnected.until(morning + 2 * minute);
  words.length = 0;
  const later = { ...newDisplay(morning + 2 * minute), storage: live.storage, session: live.session };
  open({ display: later, page: hiddenPage(), screen: linked(later, true) });
  later.clock.advance(2 * second);
  assert.ok(words.includes("awake"));
});
