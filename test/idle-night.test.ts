// A wall display's night hours (#367) in the idle module with in-memory adapters: what the household sees through a night
// and in the morning, with nobody touching the display. The times are fixed ones of the household's clock in Chicago.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CalendarSnapshot } from "../src/browser/calendar-snapshot.ts";
import { inMemoryInputs, inMemoryLayer, inMemoryPage, inMemoryPlugin, inMemoryScreensaver } from "../src/browser/idle-display-memory.ts";
import { startIdleDisplay } from "../src/browser/idle-display.ts";
import { idleChoices, type IdleSettings } from "../src/browser/idle-settings.ts";
import { markReplacements } from "../src/browser/last-touch.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const second = 1000;
const minute = 60 * second;
const hour = 60 * minute;
const nightHours = { from: "22:00", to: "06:00", timezone: "America/Chicago" };
const evening = Date.parse("2027-06-10T21:00:00-05:00");
const morning = Date.parse("2027-06-11T06:00:00-05:00");

type Display = { clock: ReturnType<typeof inMemoryClock>; storage: ReturnType<typeof inMemoryStorage>; session: ReturnType<typeof inMemoryStorage> };
const newDisplay = (now = evening): Display => ({ clock: inMemoryClock(now), storage: inMemoryStorage(), session: inMemoryStorage() });

/** A page of a display with night hours from 22:00 to 6:00, opened at 21:00 unless the display is given. */
function open({ display = newDisplay(), page = inMemoryPage(), layer = inMemoryLayer(), settings = {}, serverAhead = 0 }: {
  display?: Display; page?: ReturnType<typeof inMemoryPage>; layer?: ReturnType<typeof inMemoryLayer>; settings?: Partial<IdleSettings>; serverAhead?: number;
} = {}) {
  const [inputs, screensaver] = [inMemoryInputs(), inMemoryScreensaver()];
  page.follow(display.clock, serverAhead);
  page.setIdleSettings({ nightHours, ...settings });
  const idleness = startIdleDisplay({ ...display, inputs, page, layer, screensaver });
  let released = 0;
  idleness.onRelease(() => { if (!idleness.holdsPage()) released++; });
  return {
    ...display, display, page, layer, idleness, inputs, released: () => released,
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
