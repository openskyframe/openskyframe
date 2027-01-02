// The idle module with in-memory adapters: what the household sees at a wall display that nobody touches, and what the
// touch that wakes it does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkBrowserScript } from "../src/browser-script.ts";
import { startIdleDisplay } from "../src/browser/idle-display.ts";
import * as inMemoryAdapters from "../src/browser/idle-display-memory.ts";
import { markReplacements } from "../src/browser/last-touch.ts";
import type { CalendarSnapshot } from "../src/browser/calendar-snapshot.ts";
import { defaultIdleSettings } from "../src/browser/idle-settings.ts";
import type { CalendarData, CalendarDay, Screensaver } from "../src/browser/screensaver.ts";
import { stillPlace } from "../src/browser/still-calendar.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";
import { wallScript } from "../src/wall-view.ts";
import { views } from "./view-calendars.ts";

const { inMemoryInputs, inMemoryLayer, inMemoryPage, inMemoryScreen, inMemoryScreensaver } = inMemoryAdapters;
const second = 1000;
const minute = 60 * second;
const noon = Date.UTC(2027, 5, 10, 17);

/** A wall display's clock and storage, and what its browser keeps for its window alone. */
type Display = { clock: ReturnType<typeof inMemoryClock>; storage: ReturnType<typeof inMemoryStorage>; session: ReturnType<typeof inMemoryStorage> };
const newDisplay = (): Display => ({ clock: inMemoryClock(noon), storage: inMemoryStorage(), session: inMemoryStorage() });

/** The page on the display puts another in its place by itself, as it does when the calendar changed. */
function replaceByItself(display: Display, { hidden = false } = {}) {
  let left = "";
  markReplacements({ goTo(url) { left = url; }, reload() { left = "reload"; } }, () => hidden, display).reload();
  assert.equal(left, "reload");
}

/** Opens a page of a wall display, a new display unless it is given one. A person does, or with `byItself` the page before it. */
function open({ display = newDisplay(), page = inMemoryPage(), screensaver = inMemoryScreensaver(), layer = inMemoryLayer(), screen = inMemoryScreen(), byItself = false } = {}) {
  if (byItself) replaceByItself(display);
  const inputs = inMemoryInputs();
  page.follow(display.clock);
  const idleness = startIdleDisplay({ ...display, inputs, page, layer, screensaver, screen });
  let released = 0;
  idleness.onRelease(() => { if (!idleness.holdsPage()) released++; });
  return { ...display, display, inputs, page, layer, idleness, released: () => released, told: screensaver.told, screenTold: screen.told, sees: () => ({ picture: "screensaver", plugin: "screensaver", "still calendar": "still calendar", black: "dark", nothing: "calendar", "clear layer": "calendar" })[layer.over()] };
}

/** A page of a display that has gone dark. */
function dark(options: Parameters<typeof open>[0] = {}) {
  const wall = open(options);
  wall.clock.advance(360 * minute);
  assert.equal(wall.sees(), "dark");
  return wall;
}

/** A page whose screensaver is running. */
function idle(options: Parameters<typeof open>[0] = {}) {
  const wall = open(options);
  wall.clock.advance(10 * minute);
  assert.equal(wall.sees(), "screensaver");
  return wall;
}

/** A page of a display with reduced effects, or whose browser asks for less motion, whose still calendar shows. */
function still(options: Parameters<typeof open>[0] = {}) {
  const page = options.page ?? inMemoryPage();
  page.setLessMotion(true);
  const wall = open({ ...options, page });
  wall.clock.advance(10 * minute);
  assert.equal(wall.sees(), "still calendar");
  return wall;
}

test("a wall display nobody has touched for ten minutes shows its screensaver, and not a millisecond sooner", () => {
  const wall = open();
  wall.clock.advance(10 * minute - 1);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "screensaver");
  assert.deepEqual(wall.told, ["start June 2027 12:10 PM", "frame 0"]);
});

for (const [name, input] of [
  ["a press", { kind: "press", pointer: 1 }], ["a wheel turn", { kind: "wheel" }],
  ["a key", { kind: "key down", key: "KeyA", repeats: false }], ["an input into a field", { kind: "input" }],
  ["a moving mouse", { kind: "move" }],
] as const) {
  test(`${name} starts the ten minutes again while the calendar shows, and reaches the page`, () => {
    const wall = open();
    wall.clock.advance(9 * minute);
    assert.equal(wall.inputs.does(input), true);
    wall.clock.advance(10 * minute - 1);
    assert.equal(wall.sees(), "calendar");
    wall.clock.advance(1);
    assert.equal(wall.sees(), "screensaver");
  });
}

test("a moving mouse neither ends a screensaver nor reaches the page under it", () => {
  const wall = idle();
  assert.equal(wall.inputs.does({ kind: "move" }), false);
  wall.clock.advance(minute);
  assert.equal(wall.inputs.does({ kind: "move" }), false);
  assert.equal(wall.sees(), "screensaver");
});

test("the last touch is kept from page to page as the wall display replaces them by itself: a page that comes with ten minutes already passed shows the screensaver at once, and one that comes sooner waits for the rest", () => {
  const first = open();
  first.clock.advance(3 * minute);
  first.inputs.press().lift();
  first.clock.advance(4 * minute);

  const second = open({ display: first.display, byItself: true });
  second.clock.advance(6 * minute - 1);
  assert.equal(second.sees(), "calendar");
  second.clock.advance(1);
  assert.equal(second.sees(), "screensaver");

  const third = open({ display: first.display, byItself: true });
  assert.equal(third.sees(), "screensaver");
});

test("a page the wall opens by itself does not start the ten minutes again, even when nobody has touched the display yet", () => {
  const first = open();
  first.clock.advance(6 * minute);
  const second = open({ display: first.display, byItself: true });
  second.clock.advance(4 * minute);
  assert.equal(second.sees(), "screensaver");
});

test("a touch on another page of the display counts here too", () => {
  const wall = open();
  const other = open({ display: wall.display, page: inMemoryPage({ calendar: "none" }) });
  wall.clock.advance(8 * minute);
  other.inputs.press().lift();
  wall.clock.advance(9 * minute);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(minute);
  assert.equal(wall.sees(), "screensaver");
  assert.equal(other.sees(), "calendar");
});

test("a clock set back counts the last touch as now, and the ten minutes run from there", () => {
  const wall = open();
  wall.clock.advance(9 * minute);
  wall.inputs.press().lift();
  // The next page finds the clock an hour earlier.
  const reopened = open({ display: { ...wall.display, clock: inMemoryClock(noon - 60 * minute) }, byItself: true });
  reopened.clock.advance(10 * minute - 1);
  assert.equal(reopened.sees(), "calendar");
  reopened.clock.advance(1);
  assert.equal(reopened.sees(), "screensaver");
});

test("a display whose browser refuses storage still shows its screensaver after ten minutes, and wakes", () => {
  const display = newDisplay();
  display.storage.refuse();
  const wall = idle({ display });
  wall.inputs.press().lift();
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(10 * minute);
  assert.equal(wall.sees(), "screensaver");
});

test("a press shows the calendar at once, and nothing of the touch reaches the page until a moment after it is lifted; the next one does", () => {
  const wall = idle();
  const touch = wall.inputs.press();
  assert.equal(wall.sees(), "calendar");
  assert.deepEqual(wall.told.slice(-1), ["stop"]);
  assert.equal(wall.layer.isDrawing(), false);
  wall.clock.advance(second);
  touch.lift();
  assert.equal(touch.reachedPage(), false);
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");

  const next = wall.inputs.press();
  next.lift();
  assert.equal(next.reachedPage(), true);
});

for (const [name, act] of [
  ["a long press, with what it opens and no click", (wall, touch) => { wall.clock.advance(5 * second); touch.heldLong(); wall.clock.advance(5 * second); touch.lift({ clicks: false }); }],
  ["a drag", (wall, touch) => { for (let step = 0; step < 50; step++) { wall.clock.advance(100); touch.drag(); } touch.lift({ clicks: false }); }],
  ["a second finger that stays after the first", (wall, touch) => {
    const other = wall.inputs.press();
    touch.lift({ clicks: false });
    wall.clock.advance(5 * second);
    assert.equal(wall.layer.over(), "clear layer");
    other.lift();
    assert.equal(other.reachedPage(), false);
  }],
] as [string, (wall: ReturnType<typeof idle>, touch: ReturnType<ReturnType<typeof inMemoryInputs>["press"]>) => void][]) {
  test(`${name} that wakes the display reaches nothing, however long it lasts, and the page is free after it`, () => {
    const wall = idle();
    const touch = wall.inputs.press();
    assert.equal(wall.sees(), "calendar");
    act(wall, touch);
    assert.equal(touch.reachedPage(), false);
    assert.equal(wall.layer.over(), "clear layer");
    wall.clock.advance(second);
    assert.equal(wall.layer.over(), "nothing");
    assert.equal(wall.inputs.does({ kind: "press", pointer: 90 }), true);
  });
}

test("a second tap that follows the waking one at once, as when a person taps twice to wake it, reaches nothing either", () => {
  const wall = idle();
  wall.inputs.press().lift();
  wall.clock.advance(150);
  const again = wall.inputs.press();
  wall.clock.advance(second);
  again.lift();
  assert.equal(again.reachedPage(), false);
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");
});

test("a mouse that keeps moving after its waking click does not keep the page covered", () => {
  const wall = idle();
  wall.inputs.press().lift();
  for (let step = 0; step < 20; step++) {
    wall.clock.advance(20);
    wall.inputs.does({ kind: "move" });
  }
  assert.equal(wall.layer.over(), "nothing");
});

test("a contact the panel goes on holding keeps no tap from the page for long: the next tap clears it away, and the one after reaches the page", () => {
  const wall = idle();
  // One contact is never lifted, so that no later one is the first on the glass.
  wall.inputs.press();
  wall.clock.advance(second);
  const tap = wall.inputs.press();
  wall.clock.advance(100);
  tap.lift();
  assert.equal(tap.reachedPage(), false);
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");
  const third = wall.inputs.press();
  third.lift();
  assert.equal(third.reachedPage(), true);

  // The same contact is still held when the display is idle again.
  wall.clock.advance(10 * minute);
  assert.equal(wall.sees(), "screensaver");
  wall.inputs.press().lift();
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");
});

test("with nobody touching it again, a contact that is never lifted covers the page for half a minute and no longer, moving or not", () => {
  const wall = idle();
  const held = wall.inputs.press();
  const pointer = 1;
  for (let time = 0; time < 29; time++) {
    wall.clock.advance(second);
    held.drag();
  }
  assert.equal(wall.layer.over(), "clear layer");
  assert.equal(held.reachedPage(), false);
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");
  // Its lift, and the click a browser makes of that, are still the waking touch's. The next touch is not.
  assert.equal(wall.inputs.does({ kind: "lift", pointer }), false);
  assert.equal(wall.inputs.does({ kind: "click" }), false);
  const next = wall.inputs.press();
  next.lift();
  assert.equal(next.reachedPage(), true);
});

test("a waking touch whose lift the browser never tells of does not keep the page covered after the next one", () => {
  const wall = idle();
  wall.inputs.press();
  wall.clock.advance(minute);
  wall.inputs.press().lift();
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");
});

test("a waking wheel turn scrolls nothing until it has stopped", () => {
  const wall = idle();
  for (let step = 0; step < 10; step++) {
    assert.equal(wall.inputs.does({ kind: "wheel" }), false);
    assert.equal(wall.sees(), "calendar");
    wall.clock.advance(100);
  }
  wall.clock.advance(second);
  assert.equal(wall.inputs.does({ kind: "wheel" }), true);
});

test("a control pressed with no pointer, as a screen reader presses one, wakes the display and is not pressed", () => {
  const wall = idle();
  assert.equal(wall.inputs.does({ kind: "click" }), false);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(second);
  assert.equal(wall.inputs.does({ kind: "click" }), true);
});

test("a key shows the calendar and types nothing until it is released, nor does what is pressed while it is down; the next key does", () => {
  const wall = idle();
  const down = (key: string, repeats = false) => wall.inputs.does({ kind: "key down", key, repeats });
  assert.equal(down("ShiftLeft"), false);
  assert.equal(wall.sees(), "calendar");
  assert.equal(wall.layer.over(), "nothing");
  for (const reached of [
    down("ShiftLeft", true), down("KeyA"), wall.inputs.does({ kind: "key press" }), wall.inputs.does({ kind: "key up", key: "KeyA" }),
    wall.inputs.does({ kind: "key up", key: "ShiftLeft" }),
  ]) assert.equal(reached, false);
  assert.equal(wall.inputs.key("KeyA"), true);
});

test("a waking key whose release the browser never tells of is not swallowed when it is pressed anew, or once the page has lost the keyboard", () => {
  const anew = idle();
  anew.inputs.does({ kind: "key down", key: "AltLeft", repeats: false });
  assert.equal(anew.inputs.does({ kind: "key down", key: "AltLeft", repeats: false }), true);

  const left = idle();
  left.inputs.does({ kind: "key down", key: "AltLeft", repeats: false });
  left.page.leave();
  assert.equal(left.inputs.key("KeyA"), true);
});

test("the ten minutes start again with the waking touch", () => {
  const wall = idle();
  wall.inputs.press().lift();
  wall.clock.advance(10 * minute - 1);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "screensaver");
});

test("a field gives up focus when the screensaver starts and has it again when the display wakes", () => {
  const page = inMemoryPage();
  page.focusField();
  const wall = idle({ page });
  assert.equal(page.focus(), "nothing");
  wall.inputs.key("KeyA");
  assert.equal(page.focus(), "field");
});

test("a hidden page starts nothing; one hidden while its screensaver runs stops drawing, and shows the calendar when it is shown again, for ten minutes more", () => {
  const hidden = open();
  hidden.page.hide();
  hidden.clock.advance(60 * minute);
  assert.equal(hidden.sees(), "calendar");
  hidden.page.show();
  hidden.clock.advance(10 * minute - 1);
  assert.equal(hidden.sees(), "calendar");
  hidden.clock.advance(1);
  assert.equal(hidden.sees(), "screensaver");

  hidden.page.hide();
  assert.equal(hidden.layer.isDrawing(), false);
  hidden.clock.advance(60 * minute);
  hidden.page.show();
  assert.equal(hidden.sees(), "calendar");
});

for (const [name, covered] of [["ends a still calendar", still], ["wakes a dark display", dark]] as const) {
  test(`with less motion, a reply that states the appearance again does not end the touch that ${name}: the page is held and covered until the lift`, () => {
    const page = inMemoryPage();
    page.setLessMotion(true);
    const wall = covered({ page });
    const drawn = wall.layer.stills.length;
    const touch = wall.inputs.press();
    assert.equal(wall.layer.over(), "clear layer");
    page.stateAppearanceAgain();
    assert.deepEqual([wall.layer.over(), wall.idleness.holdsPage(), wall.released()], ["clear layer", true, 0]);
    // Nor does one that brings other effects.
    page.setLessMotion(false);
    page.setLessMotion(true);
    assert.deepEqual([wall.layer.over(), wall.idleness.holdsPage(), wall.released()], ["clear layer", true, 0]);
    touch.lift();
    wall.clock.advance(second);
    assert.deepEqual([wall.layer.over(), wall.idleness.holdsPage(), wall.released()], ["nothing", false, 1]);
    assert.deepEqual([touch.reachedPage(), wall.layer.stills.length, wall.told], [false, drawn, []]);
  });
}

test("a page without a calendar shows no screensaver, and one whose calendar is shown a little after it opens starts it then", () => {
  const month = inMemoryPage().calendar();
  assert.ok(month);
  const page = inMemoryPage({ calendar: "none" });
  const wall = open({ page });
  wall.clock.advance(60 * minute);
  assert.equal(wall.sees(), "calendar");
  page.showCalendar(month);
  assert.equal(wall.sees(), "screensaver");
});

test("a screensaver is told of each frame at most thirty times a second, of each new minute, of a new size and of a new theme, and never started again for them", () => {
  const wall = idle();
  // A screen that draws sixty times a second, for a second, and then stands still for five.
  for (let frame = 0; frame <= 60; frame++) wall.layer.draws(5000 + frame * 1000 / 60);
  const frames = wall.told.filter((each) => each.startsWith("frame"));
  assert.equal(frames.length, 31);
  assert.equal(frames.at(-1), "frame 1000");
  wall.layer.draws(11_000);
  assert.equal(wall.told.at(-1), "frame 1100");

  wall.clock.advance(minute);
  assert.equal(wall.told.at(-1), "clock 12:11 PM");
  wall.clock.advance(minute);
  assert.equal(wall.told.at(-1), "clock 12:12 PM");
  wall.layer.resizeTo({ width: 1280, height: 720, pixelRatio: 1 });
  wall.page.resize();
  assert.equal(wall.told.at(-1), "resize 1280x720");
  wall.page.setTheme({ name: "dark", colours: {} });
  assert.equal(wall.told.at(-1), "theme dark");
  assert.equal(wall.told.filter((each) => each.startsWith("start")).length, 1);

  wall.inputs.press().lift();
  const toldUntilWake = wall.told.length;
  wall.clock.advance(5 * minute);
  wall.page.resize();
  assert.equal(wall.told.length, toldUntilWake);
});

for (const fails of ["start", "frame", "stop"] as const) {
  test(`a screensaver that fails to ${fails === "frame" ? "draw" : fails} leaves the calendar on screen, and is tried again only after the next touch`, () => {
    const wall = open({ screensaver: inMemoryScreensaver({ fails }) });
    wall.clock.advance(10 * minute);
    if (fails === "frame") for (const time of [100, 200]) wall.layer.draws(time);
    if (fails === "stop") wall.inputs.press().lift();
    wall.clock.advance(second);
    assert.equal(wall.layer.over(), "nothing");
    assert.equal(wall.layer.isDrawing(), false);
    const starts = () => wall.told.filter((each) => each.startsWith("start")).length;
    wall.page.resize();
    wall.clock.advance(5 * minute);
    assert.equal(starts(), 1);
    wall.inputs.press().lift();
    wall.clock.advance(10 * minute);
    assert.equal(starts(), 2);
  });
}

/** A date of June with an entry for each title. */
const dayWith = (...titles: string[]): CalendarDay => ({
  date: "2027-06-10", day: 10, heading: "10", weekend: false, today: true, more: 0,
  events: titles.map((title) => ({ id: title, title, time: "All day", allDay: true, from: null, to: null, profiles: [] })),
});
/** A snapshot reply's calendar, as the in-memory page reads it. */
const replyWith = (days: CalendarDay[], title = "June 2027", month = "2027-06"): CalendarSnapshot =>
  ({ version: 1, title, month, calendarHtml: JSON.stringify(days), refreshedAt: noon, expiresAt: noon + 24 * 60 * minute });
const starts = (told: string[]) => told.filter((each) => each.startsWith("start")).length;

const titlesOf = ({ days }: Pick<CalendarData, "days">) => days.flatMap(({ events }) => events.map(({ title }) => title));

test("with reduced effects, or a browser that asks for less motion, ten minutes without a touch bring the still calendar, with the month and the time, and no screensaver is started", () => {
  const month = inMemoryPage().calendar();
  assert.ok(month);
  const page = inMemoryPage({ calendar: { ...month, days: [dayWith("Dentist")] } });
  page.setLessMotion(true);
  const wall = open({ page });
  wall.clock.advance(10 * minute - 1);
  assert.deepEqual([wall.sees(), wall.layer.stills.length], ["calendar", 0]);
  wall.clock.advance(1);
  assert.equal(wall.sees(), "still calendar");
  assert.deepEqual(wall.layer.stills.map(({ data, now }) => [data.title, titlesOf(data), now.time, now.date]), [["June 2027", ["Dentist"], "12:10 PM", "Thursday, June 10"]]);
  wall.clock.advance(300 * minute);
  assert.equal(wall.sees(), "still calendar");
  assert.deepEqual([wall.told, wall.layer.isDrawing()], [[], false]);
});

test("the still calendar is drawn once as it starts and once as each household minute begins, and otherwise only for a new size, theme or calendar, in the place it has", () => {
  const page = inMemoryPage();
  page.setLessMotion(true);
  const wall = open({ page });
  // The display was last touched 20.5 seconds into a minute, so the picture starts within one.
  wall.clock.advance(20_500);
  wall.inputs.press().lift();
  wall.clock.advance(10 * minute);
  const { stills } = wall.layer;
  const times = () => stills.map(({ now }) => now.time);
  assert.deepEqual(times(), ["12:10 PM"]);
  wall.idleness.showCalendar(replyWith([]));
  page.stateAppearanceAgain();
  page.leave();
  wall.inputs.does({ kind: "move" });
  for (let frame = 0; frame < 10; frame++) wall.layer.draws(frame * 1000);
  wall.clock.advance(39_499);
  assert.deepEqual(times(), ["12:10 PM"]);
  wall.clock.advance(1);
  assert.deepEqual(times(), ["12:10 PM", "12:11 PM"]);
  // The display's clock is set back a little as the minute would have begun, so that the wait ends before it does.
  wall.clock.advance(minute - 1);
  wall.clock.setBack(5);
  wall.clock.advance(5);
  assert.deepEqual(times(), ["12:10 PM", "12:11 PM"]);
  wall.clock.advance(1);
  assert.deepEqual(times(), ["12:10 PM", "12:11 PM", "12:12 PM"]);

  const { place } = stills[2];
  wall.layer.resizeTo({ width: 1080, height: 1920, pixelRatio: 1 });
  page.resize();
  assert.deepEqual([stills.length, stills[3].size.width], [4, 1080]);
  page.setTheme({ name: "dark", colours: {} });
  assert.deepEqual([stills.length, stills[4].theme.name], [5, "dark"]);
  wall.idleness.showCalendar(replyWith([dayWith("Dentist")]));
  assert.deepEqual([stills.length, titlesOf(stills[5].data)], [6, ["Dentist"]]);
  // A title that is hidden now is in no picture from here on.
  wall.idleness.showCalendar(replyWith([dayWith("Busy")]));
  assert.deepEqual([stills.length, titlesOf(stills[6].data)], [7, ["Busy"]]);
  for (const drawn of stills.slice(3)) assert.deepEqual([drawn.place, drawn.now.time], [place, "12:12 PM"]);
  for (let check = 0; check < 3; check++) {
    wall.idleness.showCalendar(replyWith([dayWith("Busy")]));
    page.stateAppearanceAgain();
  }
  assert.equal(stills.length, 7);
  wall.clock.advance(minute);
  assert.deepEqual([stills.length, titlesOf(stills[7].data), stills[7].theme.name, stills[7].size.width], [8, ["Busy"], "dark", 1080]);
  assert.notDeepEqual(stills[7].place, place);
});

test("a still calendar whose window gets another size takes the size of the page's text and the calendar's place from the page as it is then", () => {
  const wall = still();
  const [{ data }] = wall.layer.stills;
  const place = { ...data.place, rem: 24 };
  wall.page.showCalendar({ ...data, place });
  wall.page.resize();
  wall.clock.advance(minute);
  // Once as the page has its calendar in another place, once for the size, and once for the minute.
  assert.deepEqual(wall.layer.stills.map((drawn) => drawn.data.place.rem), [18, 24, 24, 24]);
});

test("a reply that the page cannot lay out keeps the place of the calendar before it, and is laid out again at the next check", () => {
  const page = inMemoryPage();
  let [asked, measures] = [0, false];
  const wall = still({ page: { ...page, laidOut: (snapshot) => {
    asked++;
    const read = page.laidOut(snapshot);
    if (!read || measures) return read;
    const { place: _, ...rest } = read;
    return { ...rest, days: read.days.map((day) => ({ ...day, events: [], more: day.events.length })) };
  } } });
  const reply = replyWith([dayWith("Dentist", "Choir")]);
  const drawn = () => wall.layer.stills.map(({ data }) => [titlesOf(data), data.days.map(({ more }) => more), data.place.rem]);
  wall.idleness.showCalendar(reply);
  assert.deepEqual(drawn(), [[[], [], 18], [[], [2], 18]]);
  measures = true;
  wall.idleness.showCalendar(reply);
  assert.deepEqual(drawn().at(-1), [["Dentist", "Choir"], [0], 18]);
  // From then on a check that brings the same has nothing laid out.
  wall.idleness.showCalendar(reply);
  assert.deepEqual([asked, wall.layer.stills.length], [2, 3]);
});

test("a window that gets another size after a reply has the page lay out that reply anew, and not its own older calendar; a page whose calendar is where it was has nothing drawn", () => {
  const page = inMemoryPage();
  const wide = page.calendar();
  assert.ok(wide);
  let holds = 2;
  // The page draws as many entries of a date as it has room for at its size of now.
  const wall = still({ page: { ...page, laidOut: (snapshot) => {
    const read = page.laidOut(snapshot);
    return read && { ...read, days: read.days.map((day) => ({ ...day, events: day.events.slice(0, holds), more: day.events.length - holds })) };
  } } });
  wall.idleness.showCalendar(replyWith([dayWith("Dentist", "Choir", "Bins")]));
  holds = 1;
  wall.page.resize();
  assert.deepEqual(wall.layer.stills.map(({ data }) => titlesOf(data)), [[], ["Dentist", "Choir"], ["Dentist"]]);
  wall.page.showCalendar(wide);
  assert.equal(wall.layer.stills.length, 3);

  // A picture that reduced effects put in place of another has the same reply to lay out.
  wall.page.setLessMotion(false);
  wall.page.setLessMotion(true);
  holds = 3;
  wall.page.resize();
  assert.deepEqual(titlesOf(wall.layer.stills.at(-1)!.data), ["Dentist", "Choir", "Bins"]);
});

test("a display clock that is set back leaves the still calendar in no place for a second minute", () => {
  const wall = still();
  wall.clock.advance(minute);
  // To where the next minute is one whose place is that of the minute on screen.
  wall.clock.setBack(225 * minute);
  wall.clock.advance(minute);
  const [, before, after] = wall.layer.stills;
  assert.deepEqual(stillPlace(Math.floor(after.now.instant / minute)), before.place);
  assert.ok(after.place.x !== before.place.x && after.place.y !== before.place.y);
});

test("a calendar with someone new in it is drawn once, with their colour", () => {
  const page = inMemoryPage();
  const wall = still({ page: { ...page, laidOut: (snapshot) => {
    const read = page.laidOut(snapshot);
    return read && { ...read, profiles: [{ id: "Juno", name: "Juno", colour: "violet" }] };
  } } });
  wall.idleness.showCalendar(replyWith([dayWith("Dentist")]));
  assert.deepEqual(wall.layer.stills.map(({ data, theme }) => [titlesOf(data), theme.colours.violet]), [[[], undefined], [["Dentist"], "the display's violet"]]);
});

test("over a day of minutes the still calendar is never in the same place twice in a row, across or down, and never more than 8 px from its middle place either way; it uses all of that room alike", () => {
  const wall = still();
  // Somebody uses another page of the display now and then, so that it does not go dark.
  const other = open({ display: wall.display, page: inMemoryPage({ calendar: "none" }) });
  for (let hour = 0; hour < 24; hour++) {
    other.inputs.press().lift();
    wall.clock.advance(60 * minute);
  }
  const places = wall.layer.stills.map(({ place }) => place);
  assert.equal(places.length, 24 * 60 + 1);
  assert.equal(new Set(wall.layer.stills.map(({ now }) => now.instant)).size, places.length);
  for (const [index, { x, y }] of places.entries()) {
    assert.ok(Math.abs(x) <= 8 && Math.abs(y) <= 8, `${x}, ${y} in minute ${index}`);
    if (index === 0) continue;
    const before = places[index - 1];
    assert.ok(x !== before.x && y !== before.y, `minutes ${index - 1} and ${index} are both at ${x}, ${y}`);
    assert.ok(Math.hypot(x - before.x, y - before.y) < 6, `minute ${index} is far from the one before it`);
  }
  for (const [along, most] of [["x", 8], ["y", 7]] as const) {
    for (let at = -most; at <= most; at++) {
      const share = places.filter((place) => place[along] === at).length / places.length;
      assert.ok(share > 0 && share < 0.09, `${share} of the day at ${along} ${at}`);
    }
  }
});

test("reduced effects that are set while a screensaver runs put the still calendar in its place at once, with the latest calendar, and full effects start the screensaver again; the page is held throughout", () => {
  const page = inMemoryPage();
  page.focusField();
  const wall = idle({ page });
  wall.idleness.showCalendar(replyWith([dayWith("Dentist")]));
  // The page is out of date, and hidden under the picture.
  page.hideCalendar();
  page.setLessMotion(true);
  assert.deepEqual([wall.sees(), wall.told.at(-1), wall.layer.isDrawing()], ["still calendar", "stop", false]);
  assert.deepEqual(wall.layer.stills.map(({ data }) => titlesOf(data)), [["Dentist"]]);
  assert.equal(starts(wall.told), 1);
  wall.clock.advance(minute);
  assert.equal(wall.layer.stills.length, 2);
  wall.idleness.showCalendar(replyWith([dayWith("Swimming")]));

  page.setLessMotion(false);
  assert.deepEqual([wall.sees(), starts(wall.told), wall.layer.isDrawing()], ["screensaver", 2, true]);
  // It is told so, and does not arrive as over the page.
  assert.deepEqual(wall.told.filter((each) => each.startsWith("start")), ["start June 2027 12:10 PM", "start June 2027 12:11 PM in place of another picture"]);
  const drawn = wall.layer.stills.length;
  wall.clock.advance(minute);
  assert.equal(wall.layer.stills.length, drawn);
  assert.equal(wall.told.at(-1), "clock 12:12 PM");
  assert.deepEqual([wall.idleness.holdsPage(), wall.released(), page.focus(), page.focusedTimes()], [true, 0, "nothing", 0]);
  wall.inputs.key("KeyA");
  assert.deepEqual([wall.sees(), wall.released(), page.focus(), page.focusedTimes()], ["calendar", 1, "field", 1]);
});

for (const [name, wake] of [
  ["a tap", (wall) => { const made = wall.inputs.press(); assert.equal(wall.sees(), "calendar"); made.lift(); return made.reachedPage(); }],
  ["a long press", (wall) => { const made = wall.inputs.press(); wall.clock.advance(5 * second); made.heldLong(); made.lift({ clicks: false }); return made.reachedPage(); }],
  ["a wheel turn", (wall) => wall.inputs.does({ kind: "wheel" })],
  ["a key", (wall) => wall.inputs.key("Enter")],
] as [string, (wall: ReturnType<typeof open>) => boolean][]) {
  test(`${name} ends the still calendar and does nothing else, the next touch reaches the page, and the still calendar comes back ten minutes later`, () => {
    const wall = still();
    assert.equal(wall.idleness.holdsPage(), true);
    assert.equal(wake(wall), false);
    assert.equal(wall.sees(), "calendar");
    wall.clock.advance(second);
    assert.deepEqual([wall.layer.over(), wall.idleness.holdsPage(), wall.released()], ["nothing", false, 1]);
    const drawn = wall.layer.stills.length;
    const next = wall.inputs.press();
    next.lift();
    assert.equal(next.reachedPage(), true);
    wall.clock.advance(10 * minute - 1);
    assert.deepEqual([wall.sees(), wall.layer.stills.length], ["calendar", drawn]);
    wall.clock.advance(1);
    assert.deepEqual([wall.sees(), wall.layer.stills.length], ["still calendar", drawn + 1]);
  });
}

test("a still calendar ends as its page is hidden, and is drawn no more", () => {
  const wall = still();
  wall.page.hide();
  wall.clock.advance(60 * minute);
  assert.deepEqual([wall.layer.over(), wall.layer.stills.length, wall.released()], ["nothing", 1, 1]);
  wall.page.show();
  assert.equal(wall.sees(), "calendar");
});

test("a still calendar that cannot be drawn leaves the calendar on screen until the next touch, and the display goes dark all the same", () => {
  const page = inMemoryPage();
  page.setLessMotion(true);
  page.focusField();
  const wall = open({ page, layer: inMemoryLayer({ fails: true }) });
  wall.clock.advance(359 * minute);
  assert.deepEqual([wall.layer.over(), wall.idleness.holdsPage(), page.focus(), wall.told], ["nothing", false, "field", []]);
  wall.clock.advance(minute);
  assert.equal(wall.sees(), "dark");
});

test("a running screensaver is given a changed calendar, once for each change, and is not started again", () => {
  const wall = idle();
  const before = wall.told.length;
  wall.idleness.showCalendar(replyWith([dayWith("Dentist")]));
  assert.deepEqual(wall.told.slice(before), ["update June 2027: Dentist"]);
  for (let check = 0; check < 5; check++) wall.idleness.showCalendar(replyWith([dayWith("Dentist")]));
  assert.equal(wall.told.length, before + 1);
  wall.idleness.showCalendar(replyWith([dayWith("Dentist", "Swimming")]));
  // The month ends while nobody is there.
  wall.idleness.showCalendar(replyWith([dayWith()], "July 2027", "2027-07"));
  assert.deepEqual(wall.told.slice(before + 1), ["update June 2027: Dentist, Swimming", "update July 2027: "]);
  assert.equal(starts(wall.told), 1);
  assert.equal(wall.sees(), "screensaver");
});

for (const view of ["week", "day", "agenda"] as const) {
  test(`ten minutes without a touch bring the screensaver over the ${view} view too, with that view's calendar; a reply changes it, and one of another view does not`, () => {
    const page = inMemoryPage({ calendar: { ...views[view], days: [dayWith("Choir")] } });
    const wall = idle({ page });
    assert.equal(wall.told[0], `start ${views[view].title} 12:10 PM`);
    const reply = (kind: string, title: string) => ({ ...replyWith([dayWith("Dentist")], title), month: undefined, view: kind, date: "2027-06-10" });
    const before = wall.told.length;
    wall.idleness.showCalendar(reply(view, "The next"));
    wall.idleness.showCalendar(reply(view === "day" ? "week" : "day", "Another view"));
    wall.idleness.showCalendar(replyWith([dayWith("Swimming")]));
    assert.deepEqual(wall.told.slice(before), ["update The next: Dentist"]);
    wall.inputs.press().lift();
    assert.equal(wall.sees(), "calendar");
  });
}

test("a calendar that arrives with no screensaver running starts none and is told to none", () => {
  const wall = open();
  wall.idleness.showCalendar(replyWith([dayWith("Dentist")]));
  assert.deepEqual(wall.told, []);
  wall.clock.advance(10 * minute);
  assert.equal(starts(wall.told), 1);
  wall.inputs.press().lift();
  const before = wall.told.length;
  wall.idleness.showCalendar(replyWith([dayWith("Swimming")]));
  assert.equal(wall.told.length, before);
});

test("a screensaver is told of each household minute as it begins and not before, and once", () => {
  const wall = open();
  // The display was last touched 20.5 seconds into a minute, so the picture starts within one.
  wall.clock.advance(20_500);
  wall.inputs.press().lift();
  wall.clock.advance(10 * minute);
  assert.equal(wall.told[0], "start June 2027 12:10 PM");
  const minutes = () => wall.told.filter((each) => each.startsWith("clock"));
  wall.clock.advance(39_499);
  assert.deepEqual(minutes(), []);
  wall.clock.advance(1);
  assert.deepEqual(minutes(), ["clock 12:11 PM"]);
  wall.clock.advance(minute - 1);
  assert.deepEqual(minutes(), ["clock 12:11 PM"]);
  // The display's clock is set back a little as the minute would have begun, so that the wait ends before it does.
  wall.clock.setBack(5);
  wall.clock.advance(5);
  assert.deepEqual(minutes(), ["clock 12:11 PM"]);
  wall.clock.advance(1);
  assert.deepEqual(minutes(), ["clock 12:11 PM", "clock 12:12 PM"]);
  assert.equal(starts(wall.told), 1);
});

test("a screensaver is told of another theme once, not of a reply that states the same appearance again", () => {
  const wall = idle();
  const before = wall.told.length;
  wall.page.stateAppearanceAgain();
  assert.equal(wall.told.length, before);
  wall.page.setTheme({ name: "dark", colours: {} });
  wall.page.stateAppearanceAgain();
  assert.deepEqual(wall.told.slice(before), ["theme dark"]);
});

test("a calendar with someone new in it brings their colour before it is drawn", () => {
  const months: CalendarData[] = [];
  const colours: Record<string, string>[] = [];
  const screensaver: Screensaver = {
    start: ({ theme }) => {
      colours.push(theme.colours);
      return { frame() {}, stop() {}, theme: (theme) => { colours.push(theme.colours); }, update: (data) => { months.push(data); } };
    },
  };
  const page = inMemoryPage();
  const wall = idle({ page: { ...page, laidOut: (snapshot) => {
    const read = page.laidOut(snapshot);
    return read && { ...read, profiles: read.days[0].events.length ? [{ id: "Juno", name: "Juno", colour: "violet" }] : [] };
  } }, screensaver: { ...screensaver, told: [], given: [] } });
  wall.idleness.showCalendar(replyWith([dayWith("Dentist")]));
  assert.deepEqual(colours.map((each) => each.violet), [undefined, "the display's violet"]);
  // Someone who is gone again, and a calendar that uses fewer colours, is no other theme.
  wall.idleness.showCalendar(replyWith([dayWith()]));
  assert.equal(colours.length, 2);
  assert.deepEqual(months.map(({ profiles }) => profiles.length), [1, 0]);
});

test("a new size reaches a screensaver whose page is hidden under it", () => {
  const wall = idle();
  wall.idleness.showCalendar(replyWith([dayWith("Dentist")]));
  wall.page.hideCalendar();
  wall.layer.resizeTo({ width: 1080, height: 1920, pixelRatio: 1 });
  wall.page.resize();
  assert.equal(wall.told.at(-1), "resize 1080x1920");
});

test("the page is held from the start of the picture until the waking touch is over, and let go then", () => {
  const wall = open();
  assert.equal(wall.idleness.holdsPage(), false);
  wall.clock.advance(10 * minute);
  assert.equal(wall.idleness.holdsPage(), true);
  const touch = wall.inputs.press();
  wall.clock.advance(2 * second);
  assert.equal(wall.sees(), "calendar");
  assert.deepEqual([wall.idleness.holdsPage(), wall.released()], [true, 0]);
  touch.lift();
  assert.deepEqual([wall.idleness.holdsPage(), wall.released()], [true, 0]);
  wall.clock.advance(second);
  assert.deepEqual([wall.idleness.holdsPage(), wall.released(), wall.layer.over()], [false, 1, "nothing"]);
});

test("the page is held until a waking key is released, for half a minute at the most", () => {
  const released = idle();
  released.inputs.does({ kind: "key down", key: "Space", repeats: false });
  released.clock.advance(second);
  released.inputs.does({ kind: "key down", key: "Space", repeats: true });
  assert.deepEqual([released.sees(), released.idleness.holdsPage(), released.released()], ["calendar", true, 0]);
  assert.equal(released.inputs.does({ kind: "key up", key: "Space" }), false);
  assert.deepEqual([released.idleness.holdsPage(), released.released()], [false, 1]);

  const stuck = idle();
  stuck.inputs.does({ kind: "key down", key: "Space", repeats: false });
  stuck.clock.advance(30 * second - 1);
  assert.equal(stuck.idleness.holdsPage(), true);
  stuck.clock.advance(1);
  assert.deepEqual([stuck.idleness.holdsPage(), stuck.released()], [false, 1]);

  const left = idle();
  left.inputs.does({ kind: "key down", key: "AltLeft", repeats: false });
  left.page.leave();
  assert.deepEqual([left.idleness.holdsPage(), left.released()], [false, 1]);
});

for (const [name, end] of [
  ["a page that is hidden", (wall) => wall.page.hide()],
  ["an input into a field", (wall) => wall.inputs.does({ kind: "input" })],
  ["a screensaver that fails to take a changed calendar", (wall) => wall.idleness.showCalendar(replyWith([dayWith("Dentist")]))],
] as [string, (wall: ReturnType<typeof idle>) => void][]) {
  test(`${name} ends the picture without a touch to wait for, and the page is let go at once`, () => {
    const wall = idle({ screensaver: inMemoryScreensaver({ fails: "update" }) });
    end(wall);
    assert.deepEqual([wall.layer.over(), wall.idleness.holdsPage(), wall.released()], ["nothing", false, 1]);
  });
}

test("six hours after the last touch, and not after the screensaver started, the display goes dark: the screensaver is stopped, and nothing is drawn or waited for any more", () => {
  const wall = open();
  wall.clock.advance(3 * minute);
  wall.inputs.press().lift();
  wall.clock.advance(10 * minute);
  assert.equal(wall.sees(), "screensaver");
  // A mouse that is knocked against is no touch.
  wall.clock.advance(100 * minute);
  wall.inputs.does({ kind: "move" });
  wall.clock.advance(250 * minute - 1);
  assert.deepEqual([wall.sees(), wall.layer.isDrawing(), wall.told.includes("stop")], ["screensaver", true, false]);
  wall.clock.advance(1);
  assert.deepEqual([wall.sees(), wall.layer.isDrawing(), wall.told.at(-1)], ["dark", false, "stop"]);
  assert.equal(wall.clock.waiting(), 0);

  const told = wall.told.length;
  wall.layer.draws(1000);
  wall.page.resize();
  wall.page.setTheme({ name: "dark", colours: {} });
  wall.idleness.showCalendar(replyWith([dayWith("Dentist")]));
  wall.inputs.does({ kind: "move" });
  wall.clock.advance(3 * 24 * 60 * minute);
  assert.deepEqual([wall.sees(), wall.told.length, wall.clock.waiting()], ["dark", told, 0]);
});

test("a touch while the display is dark starts both times again", () => {
  const wall = dark();
  wall.inputs.press().lift();
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(10 * minute - 1);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "screensaver");
  wall.clock.advance(350 * minute - 1);
  assert.equal(wall.sees(), "screensaver");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "dark");
});

for (const [name, touch] of [
  ["a tap", (wall) => { const made = wall.inputs.press(); made.lift(); return made.reachedPage(); }],
  ["a long press", (wall) => { const made = wall.inputs.press(); wall.clock.advance(5 * second); made.heldLong(); made.lift({ clicks: false }); return made.reachedPage(); }],
  ["a drag", (wall) => { const made = wall.inputs.press(); made.drag(); wall.clock.advance(5 * second); made.drag(); made.lift({ clicks: false }); return made.reachedPage(); }],
  ["a control pressed with no pointer", (wall) => wall.inputs.does({ kind: "click" })],
  ["a wheel turn", (wall) => wall.inputs.does({ kind: "wheel" })],
  ["a key", (wall) => wall.inputs.key("Enter")],
] as [string, (wall: ReturnType<typeof open>) => boolean][]) {
  test(`${name} on a dark display shows the calendar and does nothing else, and the next touch reaches the page`, () => {
    const wall = dark();
    assert.equal(touch(wall), false);
    assert.equal(wall.sees(), "calendar");
    wall.clock.advance(second);
    assert.equal(wall.layer.over(), "nothing");
    const next = wall.inputs.press();
    next.lift();
    assert.equal(next.reachedPage(), true);
  });
}

test("a page that was hidden while it was dark is awake when it is shown again, without a touch, and both times start then", () => {
  const wall = dark();
  wall.page.hide();
  wall.clock.advance(8 * 60 * minute);
  wall.page.show();
  assert.deepEqual([wall.sees(), wall.layer.over()], ["calendar", "nothing"]);
  wall.clock.advance(10 * minute - 1);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "screensaver");
  wall.clock.advance(350 * minute);
  assert.equal(wall.sees(), "dark");

  // Hidden before the six hours were over, seconds before or hours, and shown after them.
  for (const shortBy of [3 * second, 300 * minute]) {
    const before = open();
    before.clock.advance(360 * minute - shortBy);
    before.page.hide();
    before.clock.advance(shortBy + minute);
    assert.equal(before.layer.over(), "nothing");
    before.page.show();
    assert.equal(before.sees(), "calendar");
    before.clock.advance(10 * minute - 1);
    assert.equal(before.sees(), "calendar");
    // Nobody touches it after that either, and it goes dark by itself.
    before.clock.advance(350 * minute);
    assert.equal(before.sees(), "screensaver");
    before.clock.advance(1);
    assert.equal(before.sees(), "dark");
  }
});

test("with reduced effects, or a browser that asks for less motion, the display goes dark at the same time, and stays so whichever it is set to then", () => {
  const page = inMemoryPage();
  page.setLessMotion(true);
  const wall = open({ page });
  wall.clock.advance(360 * minute - 1);
  assert.equal(wall.sees(), "still calendar");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "dark");
  assert.equal(wall.clock.waiting(), 0);
  for (const less of [false, true]) {
    page.setLessMotion(less);
    // Not even for a moment is it lit, or the page let go.
    assert.deepEqual([wall.sees(), wall.released()], ["dark", 0]);
  }
  assert.deepEqual(wall.told, []);

  // Set to them during the picture: dark still counts from the last touch.
  const during = idle();
  during.clock.advance(50 * minute);
  during.page.setLessMotion(true);
  assert.equal(during.sees(), "still calendar");
  during.clock.advance(300 * minute);
  assert.equal(during.sees(), "dark");
});

test("a touch with reduced effects starts the ten minutes too, for a display that is then set to full effects", () => {
  const page = inMemoryPage();
  page.setLessMotion(true);
  const wall = open({ page });
  wall.clock.advance(15 * minute);
  wall.inputs.press().lift();
  page.setLessMotion(false);
  wall.clock.advance(10 * minute - 1);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "screensaver");
});

test("a page without a calendar goes dark, and one of a display that is not paired never does", () => {
  const form = open({ page: inMemoryPage({ calendar: "none" }) });
  form.clock.advance(360 * minute - 1);
  assert.equal(form.sees(), "calendar");
  form.clock.advance(1);
  assert.equal(form.sees(), "dark");

  const pairing = open({ page: inMemoryPage({ calendar: "none", paired: false }) });
  pairing.clock.advance(24 * 60 * minute);
  assert.deepEqual([pairing.sees(), pairing.clock.waiting()], ["calendar", 0]);
  assert.equal(pairing.inputs.key("KeyA"), true);
});

for (const fails of ["start", "frame", "stop"] as const) {
  test(`a display whose screensaver fails to ${fails === "frame" ? "draw" : fails} goes dark six hours after the last touch all the same`, () => {
    const wall = open({ screensaver: inMemoryScreensaver({ fails }) });
    wall.clock.advance(10 * minute);
    if (fails === "frame") for (const time of [100, 200]) wall.layer.draws(time);
    wall.clock.advance(350 * minute - 1);
    assert.equal(wall.sees(), fails === "stop" ? "screensaver" : "calendar");
    wall.clock.advance(1);
    assert.deepEqual([wall.sees(), wall.layer.isDrawing()], ["dark", false]);
    wall.inputs.press().lift();
    assert.equal(wall.sees(), "calendar");
  });
}

test("a page that the wall display puts in place of another six hours after the last touch is dark at once and starts no screensaver", () => {
  const first = open();
  first.clock.advance(360 * minute);
  const second = open({ display: first.display, byItself: true });
  assert.equal(second.sees(), "dark");
  assert.deepEqual(second.told, []);
});

test("opening a page or starting the display again counts as a touch, however long ago the last one was: the calendar shows, and the ten minutes and the six hours start then", () => {
  for (const idleFor of [20 * minute, 400 * minute, 48 * 60 * minute]) {
    const first = open();
    first.clock.advance(idleFor);
    const second = open({ display: first.display });
    assert.equal(second.sees(), "calendar");
    second.clock.advance(10 * minute - 1);
    assert.equal(second.sees(), "calendar");
    second.clock.advance(1);
    assert.equal(second.sees(), "screensaver");
    second.clock.advance(350 * minute - 1);
    assert.equal(second.sees(), "screensaver");
    second.clock.advance(1);
    assert.equal(second.sees(), "dark");
  }
});

test("only the page that comes next, and within ten seconds, came by itself: any other counts as opened and shows the calendar", () => {
  const nightLater = () => {
    const wall = open();
    wall.clock.advance(400 * minute);
    return wall.display;
  };
  const takenLate = nightLater();
  replaceByItself(takenLate);
  takenLate.clock.advance(10 * second);
  assert.equal(open({ display: takenLate }).sees(), "dark");
  // It was used by that page.
  assert.equal(open({ display: takenLate }).sees(), "calendar");

  // A crash or a power cut before the next page came, and a start after it.
  const old = nightLater();
  replaceByItself(old);
  old.clock.advance(10 * second + 1);
  assert.equal(open({ display: old }).sees(), "calendar");

  // The clock was set back meanwhile, so that how long ago it was cannot be told.
  const setBack = nightLater();
  replaceByItself(setBack);
  setBack.clock.setBack(minute);
  assert.equal(open({ display: setBack }).sees(), "calendar");

  // Another window has a session of its own, and so has a browser that is started again.
  const anotherWindow = nightLater();
  replaceByItself(anotherWindow);
  assert.equal(open({ display: { ...anotherWindow, session: inMemoryStorage() } }).sees(), "calendar");

  const refused = nightLater();
  refused.session.refuse();
  replaceByItself(refused);
  assert.equal(open({ display: refused }).sees(), "calendar");
});

test("a page that comes while the display is hidden, as while its screen has no power, is awake when it is shown, even if it is shown before the page has come", () => {
  const wall = dark();
  wall.page.hide();
  replaceByItself(wall.display, { hidden: true });
  assert.equal(open({ display: wall.display }).sees(), "calendar");
});

test("a screen that gets another size while the display is dark, as when an on-screen keyboard has gone, leaves it dark", () => {
  const page = inMemoryPage({ calendar: "none" });
  page.focusField();
  const wall = dark({ page });
  wall.clock.advance(0.3 * second);
  page.resize();
  wall.clock.advance(60 * minute);
  page.resize();
  assert.deepEqual([wall.sees(), wall.layer.over(), wall.released(), wall.clock.waiting()], ["dark", "black", 0, 0]);
});

test("an on-screen keyboard that comes back as a dark form wakes gives the page another size during the waking touch or after it: the touch reaches nothing, and nothing is left over the page", () => {
  for (const heldFor of [0.1 * second, 5 * second]) {
    const page = inMemoryPage({ calendar: "none" });
    page.focusField();
    const wall = dark({ page });
    const touch = wall.inputs.press();
    assert.deepEqual([page.focus(), wall.layer.over()], ["field", "clear layer"]);
    wall.clock.advance(heldFor);
    page.resize();
    assert.equal(wall.layer.over(), "clear layer");
    touch.lift();
    page.resize();
    wall.clock.advance(0.3 * second);
    page.resize();
    assert.deepEqual([touch.reachedPage(), wall.sees(), wall.layer.over(), page.focus()], [false, "calendar", "nothing", "field"]);
    const next = wall.inputs.press();
    next.lift();
    assert.equal(next.reachedPage(), true);
  }
});

test("a touch on another page of the display puts off dark here, and so does a clock that is set back, with the picture going on", () => {
  const wall = idle();
  const other = open({ display: wall.display, page: inMemoryPage({ calendar: "none" }) });
  wall.clock.advance(100 * minute);
  other.inputs.press().lift();
  wall.clock.advance(360 * minute - 1);
  assert.equal(wall.sees(), "screensaver");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "dark");

  const setBack = idle();
  setBack.clock.setBack(400 * minute);
  // As dark would have come, the last touch is later than the clock, and counts as now.
  setBack.clock.advance(350 * minute);
  assert.equal(setBack.sees(), "screensaver");
  setBack.clock.advance(360 * minute - 1);
  assert.equal(setBack.sees(), "screensaver");
  setBack.clock.advance(1);
  assert.equal(setBack.sees(), "dark");
  assert.equal(starts(setBack.told), 1);
});

test("a field that gave up focus for the screensaver does not have it while the display goes dark, and has it again on wake", () => {
  const page = inMemoryPage();
  page.focusField();
  const wall = idle({ page });
  wall.clock.advance(350 * minute);
  assert.deepEqual([wall.sees(), page.focus(), page.focusedTimes()], ["dark", "nothing", 0]);
  wall.inputs.key("KeyA");
  assert.deepEqual([page.focus(), page.focusedTimes()], ["field", 1]);
});

test("a field gives up focus as a page with no picture goes dark, and has it again on wake; so it has when a picture fails", () => {
  const page = inMemoryPage({ calendar: "none" });
  page.focusField();
  const form = dark({ page });
  assert.deepEqual([page.focus(), page.focusedTimes()], ["nothing", 0]);
  form.inputs.press().lift();
  assert.deepEqual([page.focus(), page.focusedTimes()], ["field", 1]);

  const failing = inMemoryPage();
  failing.focusField();
  const wall = idle({ page: failing, screensaver: inMemoryScreensaver({ fails: "frame" }) });
  assert.equal(failing.focus(), "nothing");
  for (const time of [100, 200]) wall.layer.draws(time);
  assert.deepEqual([wall.layer.over(), failing.focus()], ["nothing", "field"]);
});

test("the page is held through the picture and dark alike, and let go once, when the touch that ends dark is over or as the page is hidden", () => {
  const wall = dark();
  assert.deepEqual([wall.idleness.holdsPage(), wall.released()], [true, 0]);
  const touch = wall.inputs.press();
  assert.deepEqual([wall.sees(), wall.idleness.holdsPage(), wall.released()], ["calendar", true, 0]);
  touch.lift();
  wall.clock.advance(second);
  assert.deepEqual([wall.idleness.holdsPage(), wall.released()], [false, 1]);
  wall.clock.advance(10 * minute);
  assert.deepEqual([wall.sees(), wall.idleness.holdsPage()], ["screensaver", true]);

  const hidden = dark();
  hidden.page.hide();
  assert.deepEqual([hidden.idleness.holdsPage(), hidden.released()], [false, 1]);
});

// #365: the server is lost.

for (const [picture, start] of [["screensaver", idle], ["still calendar", still]] as const) {
  test(`a ${picture} goes on with the calendar it has while the server is lost, under "Connection lost", which goes when the server answers again as the ${picture} gets the calendar of now`, () => {
    const wall = start();
    assert.equal(wall.layer.says(), undefined);
    wall.idleness.loseServer();
    assert.equal(wall.layer.says()?.words, "Connection lost");
    wall.clock.advance(5 * minute);
    // Every check that finds nobody says so again.
    wall.idleness.loseServer();
    assert.deepEqual([wall.sees(), wall.layer.says()?.words], [picture, "Connection lost"]);
    assert.ok(!wall.told.some((told) => told.startsWith("update")));

    wall.idleness.showCalendar(replyWith([dayWith("Swimming")]));
    assert.deepEqual([wall.sees(), wall.layer.says()], [picture, undefined]);
    if (picture === "screensaver") assert.equal(wall.told.at(-1), "update June 2027: Swimming");
    else assert.deepEqual(titlesOf(wall.layer.stills.at(-1)!.data), ["Swimming"]);
  });
}

test("\"Connection lost\" is a few px from where it was in each new minute, across and down, and never far from its middle place", () => {
  const wall = idle();
  wall.idleness.loseServer();
  const places = [wall.layer.says()!.place];
  for (let minutes = 0; minutes < 240; minutes++) {
    wall.clock.advance(minute);
    places.push(wall.layer.says()!.place);
  }
  for (const [index, { x, y }] of places.entries()) {
    assert.ok(Math.abs(x) <= 8 && Math.abs(y) <= 8, `${x} ${y}`);
    if (index === 0) continue;
    const [across, down] = [Math.abs(x - places[index - 1].x), Math.abs(y - places[index - 1].y)];
    assert.ok(across > 0 && across <= 5 && down > 0 && down <= 5, `${across} ${down}`);
  }
});

test("only a picture says that the server is lost: not the calendar before it, nor the calendar a touch shows, nor a dark display", () => {
  const wall = open();
  wall.idleness.loseServer();
  wall.clock.advance(10 * minute - 1);
  assert.equal(wall.layer.says(), undefined);
  // A picture that starts with the server lost says so from the first.
  wall.clock.advance(1);
  assert.deepEqual([wall.sees(), wall.layer.says()?.words], ["screensaver", "Connection lost"]);
  wall.inputs.press().lift();
  assert.deepEqual([wall.sees(), wall.layer.says()], ["calendar", undefined]);
  wall.clock.advance(360 * minute);
  assert.deepEqual([wall.sees(), wall.layer.says()], ["dark", undefined]);
  wall.idleness.loseServer();
  assert.deepEqual([wall.sees(), wall.layer.says()], ["dark", undefined]);
  assert.equal(wall.clock.waiting(), 0);
});

test("\"Connection lost\" does not come and go more than once in two seconds however often the connection does, and says in the end what is so", () => {
  const wall = idle();
  let changes = 0;
  let said = false;
  const look = () => {
    if ((wall.layer.says() !== undefined) !== said) changes++;
    said = wall.layer.says() !== undefined;
  };
  for (let step = 0; step < 100; step++) {
    if (step % 2 === 0) wall.idleness.loseServer();
    else wall.idleness.showCalendar(replyWith([dayWith("Dentist")]));
    look();
    wall.clock.advance(100);
    look();
  }
  assert.ok(changes >= 2 && changes <= 6, String(changes));
  wall.clock.advance(2 * second);
  assert.equal(wall.layer.says(), undefined);
  wall.idleness.loseServer();
  wall.clock.advance(2 * second);
  assert.equal(wall.layer.says()?.words, "Connection lost");
});

for (const [picture, start] of [["screensaver", idle], ["still calendar", still]] as const) {
  test(`a ${picture} whose calendar may not be shown any more ends without a touch and does not start again, and the display is dark six hours after the last touch`, () => {
    const wall = start();
    wall.idleness.loseServer();
    wall.clock.advance(50 * minute);
    wall.idleness.endPicture();
    assert.deepEqual([wall.sees(), wall.layer.over(), wall.layer.says(), wall.released()], ["calendar", "nothing", undefined, 1]);
    wall.page.stateAppearanceAgain();
    wall.clock.advance(300 * minute - 1);
    assert.equal(wall.sees(), "calendar");
    wall.clock.advance(1);
    assert.equal(wall.sees(), "dark");
    // Nor does that light a dark display.
    wall.idleness.endPicture();
    assert.equal(wall.sees(), "dark");
    wall.inputs.press().lift();
    wall.clock.advance(10 * minute);
    assert.equal(wall.sees(), picture);
  });
}

test("a display whose access is gone ends its picture for good, and what is touched then reaches nothing", () => {
  const running = idle();
  running.idleness.end();
  assert.equal(running.told.at(-1), "stop");
  assert.equal(running.layer.isDrawing(), false);
  assert.notEqual(running.sees(), "screensaver");
  const touch = running.inputs.press();
  touch.lift();
  assert.equal(touch.reachedPage(), false);
  running.clock.advance(20 * minute);
  running.page.resize();
  running.page.stateAppearanceAgain();
  assert.equal(starts(running.told), 1);
  assert.equal(running.clock.waiting(), 0);

  // A dark display shows the page it leaves on, and does not go dark on it again.
  const black = dark();
  black.idleness.end();
  assert.equal(black.layer.over(), "clear layer");
  const pressed = black.inputs.press();
  pressed.lift();
  assert.equal(pressed.reachedPage(), false);
  black.clock.advance(400 * minute);
  assert.deepEqual([black.sees(), black.clock.waiting()], ["calendar", 0]);

  // The answer comes while the waking touch is still down.
  const waking = idle();
  const down = waking.inputs.press();
  waking.idleness.end();
  waking.clock.advance(second);
  down.lift();
  assert.equal(down.reachedPage(), false);

  // The answer comes once the waking touch is over, on a page that is about to be replaced.
  const replaced = idle();
  replaced.idleness.keepTouchesFromPage();
  replaced.inputs.press().lift();
  replaced.clock.advance(second);
  replaced.idleness.end();
  const late = replaced.inputs.press();
  late.lift();
  assert.deepEqual([late.reachedPage(), replaced.inputs.key("Enter"), replaced.layer.over()], [false, false, "clear layer"]);

  // A display that somebody is using has no picture to end, and starts none.
  const used = open();
  used.idleness.end();
  assert.equal(used.inputs.key("KeyA"), true);
  used.clock.advance(20 * minute);
  assert.deepEqual(used.told, []);
});

/** The administrator saves other idle settings, and the display is told of them with its next check. */
function administratorSaves(wall: ReturnType<typeof open>, settings: Parameters<typeof wall.page.setIdleSettings>[0]) {
  wall.page.setIdleSettings(settings);
  wall.idleness.idleSettingsChanged();
}

test("a wall display has the idle times it was given: its screensaver after one, and dark after the other", () => {
  const page = inMemoryPage();
  page.setIdleSettings({ screensaverAfterMinutes: 3, darkAfterMinutes: 5 });
  const wall = open({ page });
  wall.clock.advance(3 * minute - 1);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "screensaver");
  wall.clock.advance(2 * minute);
  assert.equal(wall.sees(), "dark");
});

test("a wall display with Screensaver only is never dark, and a touch starts its time again", () => {
  const page = inMemoryPage();
  page.setIdleSettings({ whenIdle: "screensaver" });
  const wall = open({ page });
  for (let days = 0; days < 3; days++) {
    wall.clock.advance(10 * minute);
    assert.equal(wall.sees(), "screensaver");
    wall.clock.advance(24 * 60 * minute);
    assert.equal(wall.sees(), "screensaver");
    wall.inputs.press().lift();
    wall.clock.advance(second);
    assert.equal(wall.sees(), "calendar");
  }
});

test("a wall display with Dark only starts no screensaver, and goes dark from the calendar", () => {
  const page = inMemoryPage();
  page.setIdleSettings({ whenIdle: "dark" });
  const wall = open({ page });
  wall.clock.advance(360 * minute - 1);
  assert.equal(wall.sees(), "calendar");
  assert.deepEqual(wall.told, []);
  wall.clock.advance(1);
  assert.equal(wall.sees(), "dark");
  wall.inputs.press().lift();
  wall.clock.advance(second);
  assert.equal(wall.sees(), "calendar");
});

test("a time shortened to one that has passed takes effect as the display is told, with no touch: the screensaver starts, and then the display goes dark", () => {
  const wall = open();
  wall.clock.advance(4 * minute);
  administratorSaves(wall, { screensaverAfterMinutes: 3 });
  assert.equal(wall.sees(), "screensaver");
  administratorSaves(wall, { screensaverAfterMinutes: 3, darkAfterMinutes: 4 });
  assert.equal(wall.sees(), "dark");
});

test("a time shortened to one still to come is counted from the last touch", () => {
  const wall = open();
  wall.clock.advance(4 * minute);
  administratorSaves(wall, { screensaverAfterMinutes: 6 });
  wall.clock.advance(2 * minute - 1);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "screensaver");
});

for (const [name, starts, settings, expected] of [
  ["a screensaver, with its time made longer", idle, { screensaverAfterMinutes: 30 }, "calendar"],
  ["a screensaver, with Dark only", idle, { whenIdle: "dark" }, "calendar"],
  ["a still calendar, with Dark only", still, { whenIdle: "dark" }, "calendar"],
  ["dark, with its time made longer", dark, { darkAfterMinutes: 1440 }, "screensaver"],
  ["dark, with Screensaver only", dark, { whenIdle: "screensaver" }, "screensaver"],
  ["dark, with Dark only and its time made longer", dark, { whenIdle: "dark", darkAfterMinutes: 1440 }, "calendar"],
] as const) {
  test(`what covers the page and is not due any more goes as the display is told, with no touch: ${name}`, () => {
    const page = inMemoryPage();
    page.focusField();
    const wall = starts({ page });
    assert.equal(page.focus(), "nothing");
    administratorSaves(wall, settings);
    assert.equal(wall.sees(), expected);
    assert.equal(wall.layer.over(), expected === "calendar" ? "nothing" : "picture");
    assert.equal(wall.idleness.holdsPage(), expected !== "calendar");
    assert.equal(wall.released() > 0, expected === "calendar");
    assert.equal(page.focus(), expected === "calendar" ? "field" : "nothing");
    // The page takes the next touch, and a screensaver or dark comes at its time, counted from it.
    const touch = wall.inputs.press();
    touch.lift();
    assert.equal(touch.reachedPage(), expected === "calendar");
    wall.clock.advance(second);
    assert.equal(wall.sees(), "calendar");
    assert.equal(page.focus(), "field");
    const { whenIdle, screensaverAfterMinutes, darkAfterMinutes } = { ...defaultIdleSettings, ...settings };
    wall.clock.advance((whenIdle === "dark" ? darkAfterMinutes : screensaverAfterMinutes) * minute);
    assert.equal(wall.sees(), whenIdle === "dark" ? "dark" : starts === still ? "still calendar" : "screensaver");
    // A picture waits for dark and for the next minute, and nothing is left of what was waited for before.
    assert.ok(wall.clock.waiting() <= 2, `${wall.clock.waiting()} waits`);
  });
}

test("a display that is told the settings it has already goes on as it is: a picture is not started again, and one that is dark stays so though its clock was set back", () => {
  const picture = idle();
  picture.clock.advance(minute);
  const before = picture.told.filter((call) => call.startsWith("start")).length;
  administratorSaves(picture, {});
  assert.equal(picture.sees(), "screensaver");
  assert.equal(picture.told.filter((call) => call.startsWith("start")).length, before);
  picture.clock.advance(349 * minute);
  assert.equal(picture.sees(), "dark");

  const night = dark();
  night.clock.setBack(400 * minute);
  administratorSaves(night, {});
  assert.equal(night.sees(), "dark");
});

test("a picture that is due under other settings too is not started again, and dark comes at its new time", () => {
  const wall = idle();
  administratorSaves(wall, { darkAfterMinutes: 20 });
  assert.equal(wall.sees(), "screensaver");
  assert.equal(wall.told.filter((call) => call.startsWith("start")).length, 1);
  wall.clock.advance(10 * minute - 1);
  assert.equal(wall.sees(), "screensaver");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "dark");
});

test("other settings light no page that is hidden, and leave the end of a waking touch alone", () => {
  const hidden = dark();
  hidden.page.hide();
  administratorSaves(hidden, { whenIdle: "screensaver" });
  assert.equal(hidden.sees(), "calendar");
  hidden.clock.advance(24 * 60 * minute);
  assert.equal(hidden.layer.over(), "nothing");

  const woken = idle();
  const touch = woken.inputs.press();
  administratorSaves(woken, { screensaverAfterMinutes: 1, darkAfterMinutes: 2 });
  assert.equal(woken.layer.over(), "clear layer");
  touch.lift();
  assert.equal(touch.reachedPage(), false);
  woken.clock.advance(second);
  assert.equal(woken.layer.over(), "nothing");
  woken.clock.advance(minute);
  assert.equal(woken.sees(), "screensaver");
});

test("a screensaver that failed is not started by other settings before the next touch", () => {
  const wall = open({ screensaver: inMemoryScreensaver({ fails: "start" }) });
  wall.clock.advance(10 * minute);
  assert.equal(wall.sees(), "calendar");
  administratorSaves(wall, { screensaverAfterMinutes: 5 });
  assert.equal(wall.sees(), "calendar");
  assert.equal(wall.told.filter((call) => call.startsWith("start")).length, 1);
});

test("nights of picture, dark, wake and changed calendars leave no timer behind", () => {
  const wall = open();
  const waiting = wall.clock.waiting();
  for (let night = 0; night < 50; night++) {
    wall.clock.advance(10 * minute);
    for (let check = 0; check < 20; check++) wall.idleness.showCalendar(replyWith([dayWith(`Event ${night} ${check}`)]));
    wall.clock.advance(5 * minute);
    if (night % 3 === 0) {
      wall.clock.advance(400 * minute);
      assert.equal(wall.sees(), "dark");
    }
    if (night % 2) wall.inputs.press().lift();
    else wall.inputs.key("Space");
    wall.clock.advance(second);
    assert.equal(wall.clock.waiting(), waiting);
  }
});

test("the screen behind the page is told once that the page goes dark, and once that a touch or a key ended that, before anything else is done, and nothing of a screensaver", () => {
  for (const wakes of ["a finger", "a key", "a wheel"]) {
    const wall = open();
    wall.clock.advance(360 * minute - 1);
    assert.deepEqual(wall.screenTold, []);
    wall.clock.advance(1);
    assert.deepEqual(wall.screenTold, ["dark"]);
    wall.clock.advance(600 * minute);
    assert.deepEqual(wall.screenTold, ["dark"]);
    if (wakes === "a finger") wall.inputs.press().lift();
    else if (wakes === "a key") wall.inputs.key("Space");
    else wall.inputs.does({ kind: "wheel" });
    assert.deepEqual(wall.screenTold, ["dark", "awake"], wakes);
    wall.clock.advance(10 * minute);
    assert.equal(wall.sees(), "screensaver");
    wall.inputs.press().lift();
    assert.deepEqual(wall.screenTold, ["dark", "awake"], wakes);
  }
});

test("a page whose screen is powered off is hidden, and shown again by a touch it is not told of: it says awake for neither, and is dark again at its time", () => {
  const wall = dark();
  wall.page.hide();
  wall.page.show();
  wall.page.hide();
  wall.clock.advance(8 * 60 * minute);
  wall.page.show();
  assert.equal(wall.sees(), "calendar");
  assert.deepEqual(wall.screenTold, ["dark"]);
  wall.clock.advance(360 * minute);
  assert.deepEqual(wall.screenTold, ["dark", "dark"]);
});

test("a page that comes by itself to a display that has been idle for six hours says dark again, and not awake", () => {
  const first = dark();
  const next = open({ display: first.display, byItself: true });
  assert.equal(next.sees(), "dark");
  assert.deepEqual(next.screenTold, ["dark"]);
});

test("a screensaver or a page that fails, and a screen that fails, keep neither the display from going dark and waking nor the screen from being told", () => {
  for (const fails of ["frame", "stop"] as const) {
    const wall = dark({ screensaver: inMemoryScreensaver({ fails }) });
    wall.inputs.press().lift();
    assert.equal(wall.sees(), "calendar");
    assert.deepEqual(wall.screenTold, ["dark", "awake"], fails);
  }
  const page = inMemoryPage();
  const failing = open({ page: { ...page, releaseField: () => { throw new Error("This page fails"); } }, screen: inMemoryScreen({ fails: true }), screensaver: inMemoryScreensaver() });
  failing.page.hideCalendar();
  assert.throws(() => failing.clock.advance(360 * minute), /This page fails/);
  assert.deepEqual(failing.screenTold, ["dark"]);

  const layer = inMemoryLayer();
  let broken = false;
  const turnClear = () => { if (broken) throw new Error("This layer fails"); layer.turnClear(); };
  const waking = dark({ layer: { ...layer, turnClear } });
  broken = true;
  assert.throws(() => waking.inputs.press(), /This layer fails/);
  assert.deepEqual(waking.screenTold, ["dark", "awake"]);

  const unscreened = dark({ screen: inMemoryScreen({ fails: true }) });
  unscreened.inputs.press().lift();
  assert.equal(unscreened.sees(), "calendar");
  unscreened.idleness.end();
  assert.deepEqual(unscreened.screenTold, ["dark", "awake", "revoked"]);
});

test("a pairing revoked while the page is dark powers the screen up first, and then says that there are no settings; revoked at any other time it says that alone", () => {
  const black = dark();
  black.idleness.end();
  assert.deepEqual(black.screenTold, ["dark", "awake", "revoked"]);
  for (const wall of [open(), idle()]) {
    wall.idleness.end();
    assert.deepEqual(wall.screenTold, ["revoked"]);
  }
  const off = dark();
  off.page.hide();
  off.idleness.end();
  assert.deepEqual(off.screenTold, ["dark", "revoked"], "Expected a screen that is off to stay so");
});

test("the wall script holds the idle module and not its in-memory adapters", () => {
  assert.match(wallScript, /^function startIdleDisplay\(/m);
  const names = Object.keys(inMemoryAdapters);
  assert.deepEqual(names.sort(), ["inMemoryInputs", "inMemoryLayer", "inMemoryPage", "inMemoryPlugin", "inMemoryReckoner", "inMemoryScreen", "inMemoryScreensaver"]);
  assert.deepEqual(names.filter((name) => wallScript.includes(name)), []);
  assert.doesNotThrow(() => linkBrowserScript("idle-display.ts"));
});

test("nothing that is done to a display whose page is to be replaced reaches that page, once the touch or key that woke it is over, however often it is touched", () => {
  for (const covered of [idle, dark]) {
    for (const wakes of ["a finger", "a key"]) {
      const wall = covered();
      wall.idleness.keepTouchesFromPage();
      assert.notEqual(wall.sees(), "calendar");
      if (wakes === "a finger") {
        const touch = wall.inputs.press();
        assert.equal(wall.sees(), "calendar");
        touch.lift();
        assert.equal(touch.reachedPage(), false);
      } else {
        assert.equal(wall.inputs.key("Enter"), false);
      }
      wall.clock.advance(second);
      assert.deepEqual([wall.sees(), wall.layer.over(), wall.released()], ["calendar", "clear layer", 1], wakes);
      for (let time = 0; time < 3; time++) {
        const next = wall.inputs.press();
        next.drag();
        next.lift();
        assert.equal(next.reachedPage(), false);
        assert.equal(wall.inputs.key("Tab"), false);
        for (const kind of ["input", "click", "echo"] as const) assert.equal(wall.inputs.does({ kind }), false, kind);
        wall.clock.advance(second);
        assert.equal(wall.layer.over(), "clear layer");
      }
    }
  }
});

test("a page that was to be replaced and stays after all is touched as any other again, at once or once what covers it is gone", () => {
  for (const covered of [idle, dark]) {
    const wall = covered();
    wall.idleness.keepTouchesFromPage();
    wall.idleness.giveTouchesToPage();
    assert.notEqual(wall.sees(), "calendar");
    wall.inputs.press().lift();
    wall.clock.advance(second);
    assert.equal(wall.layer.over(), "nothing");
    assert.equal(wall.inputs.press().reachedPage(), true);

    wall.idleness.keepTouchesFromPage();
    assert.equal(wall.layer.over(), "clear layer");
    wall.idleness.giveTouchesToPage();
    assert.equal(wall.layer.over(), "nothing");
    assert.equal(wall.inputs.key("Tab"), true);
  }
});

test("a page that is to be replaced while a waking key is held is covered by a clear layer from then on", () => {
  const wall = idle();
  wall.inputs.does({ kind: "key down", key: "Enter", repeats: false });
  assert.equal(wall.layer.over(), "nothing");
  wall.idleness.keepTouchesFromPage();
  assert.equal(wall.layer.over(), "clear layer");
  assert.equal(wall.inputs.press().reachedPage(), false);
});

test("a key that is held as the wall display replaces its page does nothing on the new one until it is pressed anew, and one held as a person opens a page does", () => {
  const held = (key: string) => ({ kind: "key down", key, repeats: true }) as const;
  const replaced = open({ byItself: true });
  assert.equal(replaced.inputs.does(held("Enter")), false);
  assert.equal(replaced.inputs.does({ kind: "key press" }), false);
  assert.equal(replaced.inputs.does({ kind: "key up", key: "Enter" }), false);
  assert.equal(replaced.inputs.key("Enter"), true);
  assert.equal(replaced.inputs.does(held("Enter")), true);

  assert.equal(open().inputs.does(held("Enter")), true);
});

const heard = (wall: ReturnType<typeof open>) => wall.screenTold.splice(0);

test("other idle settings on a page that is awake tell the screen nothing, but dark once that is due by them", () => {
  const wall = open();
  wall.clock.advance(4 * minute);
  administratorSaves(wall, { whenIdle: "screensaver" });
  administratorSaves(wall, { darkAfterMinutes: 30 });
  assert.deepEqual(heard(wall), []);
  administratorSaves(wall, { whenIdle: "dark", darkAfterMinutes: 4 });
  assert.deepEqual(heard(wall), ["dark"]);
});

for (const [name, settings] of [["Screensaver only", { whenIdle: "screensaver" }], ["a longer time", { darkAfterMinutes: 1440 }], ["Dark only and a longer time", { whenIdle: "dark", darkAfterMinutes: 1440 }]] as const) {
  test(`idle settings by which dark is not due any more have the screen told that the page is awake, with no touch, whether the page is shown or hidden: ${name}`, () => {
    const shown = dark();
    heard(shown);
    administratorSaves(shown, settings);
    assert.deepEqual(heard(shown), ["awake"]);
    assert.notEqual(shown.sees(), "dark");

    // The screen's power went with dark, which hid the page.
    const wall = dark();
    wall.page.hide();
    heard(wall);
    wall.clock.advance(60 * minute);
    administratorSaves(wall, { darkAfterMinutes: 30 });
    assert.deepEqual(heard(wall), []);
    administratorSaves(wall, settings);
    administratorSaves(wall, { ...settings, screensaverAfterMinutes: 5 });
    assert.deepEqual(heard(wall), ["awake"]);
    // The screen has its power back, and the page starts its times.
    wall.page.show();
    assert.equal(wall.sees(), "calendar");
    wall.clock.advance(5 * minute - 1);
    assert.equal(wall.sees(), "calendar");
    assert.deepEqual(heard(wall), []);
  });
}

test("a page that a touch has shown again, or that was hidden while it was not dark, tells the screen nothing of other settings as it is hidden", () => {
  const touched = dark();
  touched.page.hide();
  touched.page.show();
  touched.page.hide();
  const neverDark = open();
  neverDark.page.hide();
  neverDark.clock.advance(400 * minute);
  for (const wall of [touched, neverDark]) {
    heard(wall);
    administratorSaves(wall, { whenIdle: "screensaver" });
    assert.deepEqual(heard(wall), []);
  }
});

test("a page that replaces another behind a screen that dark powered off knows of it: settings by which dark is not due any more give the screen its power, whether it is told of them or comes with them", () => {
  for (const comesWithThem of [false, true]) {
    const before = dark();
    before.page.hide();
    before.clock.advance(60 * minute);
    const { display } = before;
    const page = inMemoryPage();
    page.hide();
    // With the server lost, the disconnected calendar page comes between, which has no word with the client.
    startIdleDisplay({ ...display, inputs: inMemoryInputs(), page, layer: inMemoryLayer(), screensaver: inMemoryScreensaver() });
    if (comesWithThem) page.setIdleSettings({ whenIdle: "screensaver" });
    const wall = open({ display, page });
    if (!comesWithThem) {
      assert.deepEqual(heard(wall), []);
      administratorSaves(wall, { whenIdle: "screensaver" });
    }
    assert.deepEqual(heard(wall), ["awake"], String(comesWithThem));
  }
  // One that comes as the display is shown has nothing to tell, nor has it later.
  const before = dark();
  before.page.hide();
  const wall = open({ display: before.display });
  wall.page.hide();
  administratorSaves(wall, { whenIdle: "screensaver" });
  assert.deepEqual(heard(wall), []);
});

test("a page that is not paired knows no settings by which dark could be over: opened hidden behind a dark screen it leaves the screen off, and what it knew of that dark is forgotten", () => {
  const page = inMemoryPage();
  page.setIdleSettings({ screensaverAfterMinutes: 3, darkAfterMinutes: 5 });
  const before = open({ page });
  before.clock.advance(5 * minute);
  assert.equal(before.sees(), "dark");
  before.page.hide();
  const { display } = before;
  for (const paired of [false, true]) {
    const next = inMemoryPage({ paired });
    next.hide();
    assert.ok(!heard(open({ display, page: next })).includes("awake"), paired ? "paired again" : "not paired");
  }
});

test("a pairing that is revoked behind a dark screen ends what is known of that dark: a page paired later has nothing to say of it", () => {
  const before = dark();
  before.page.hide();
  before.idleness.end();
  const page = inMemoryPage();
  page.hide();
  page.setIdleSettings({ whenIdle: "screensaver" });
  assert.deepEqual(heard(open({ display: before.display, page })), []);
});
