// "Falling pieces" on a stand-in canvas: what a household sees of its month at each moment of a round.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { dealtFrom, heapFrom, roundLasts, roundParts } from "../src/browser/falling-motion.ts";
import { changeLasts, changePrepares, openingLasts } from "../src/browser/falling-pieces.ts";
import { heightOfDate, monthSizes } from "../src/browser/month-layout.ts";
import type { CalendarData, CalendarDay, RunningScreensaver, Screensaver, ScreenSize } from "../src/browser/screensaver.ts";
import { stillCalendarOn, stillPlace } from "../src/browser/still-calendar.ts";
import type { Theme } from "../src/design-tokens.ts";
import { assertFlashesLittle, assertFlashesLittleClosely, assertTimeInSight, fallingAtOnce, heapUp, inDetail, inFinerDetail, inRound, letOthersRun, linear, mostAllowed, mostFlashes, noon, start, wallScreen, wordsAlone, type Screen } from "./falling-screen.ts";
import { entries, june, themeOf } from "./june-calendar.ts";
import { onStandInScreen, type Words } from "./stand-in-canvas.ts";
import { inWindow } from "./view-calendars.ts";

const dates = Array.from({ length: 30 }, (_, index) => String(index + 1));
const titles = Object.values(entries).flat().map(([title]) => title);
const entryTimes = Object.values(entries).flat().map(([, , time]) => time);
/** Every piece of the month that has words of its own. */
const pieces = [...dates, ...titles, "+3 more"];

/** Two pictures are the same. `deepEqual` would make a list of all that differs, which takes gigabytes for two pictures. */
function assertSamePicture(one: Uint8ClampedArray, other: Uint8ClampedArray, name: string) {
  assert.equal(one.length, other.length, name);
  const differs = one.findIndex((value, index) => value !== other[index]);
  assert.ok(differs < 0, `${name}: the pictures differ from pixel ${Math.floor(differs / 4)} on`);
}

/** What is written on the screen and where, but for the time. */
const writtenOn = (screen: Screen) => (screen.words() as Words[]).filter(({ text }) => text !== noon.time && text !== noon.date).sort((one, other) => one.y - other.y || one.x - other.x || one.text.localeCompare(other.text));

test("it begins as the page: each date and entry where the month view has it, and nothing yet of the time", () => {
  const screen = start();
  screen.draw(1.2);
  // The month view's own places on this page: seven columns of 225 px from the calendar's edge, dates from 162 px.
  const [first, tenth, clarinet] = ["1", "10", "Clarinet"].map((piece) => screen.placeOf(piece));
  assert.ok(first && tenth && clarinet);
  assert.ok(first.x > 24 + 2 * 225 && first.x < 24 + 2 * 225 + 60 && first.y > 162 && first.y < 224, JSON.stringify(first));
  assert.ok(tenth.x > 24 + 4 * 225 && tenth.x < 24 + 4 * 225 + 60, JSON.stringify(tenth));
  // An entry is one line, 48 px tall, 4 px under its date's number: the time it starts, and beside that its title.
  const time = screen.words().find(({ text, y }) => text === "3:30 PM" && Math.abs(y - 247) < 10);
  assert.ok(time && Math.abs(time.x - 499) < 2 && Math.abs(clarinet.y - 247) < 10, JSON.stringify([time, clarinet]));
  assert.ok(clarinet.x > time.x + 30 && clarinet.x < 483 + 104 + 9, JSON.stringify(clarinet));
  assert.equal(screen.placeOf("12:20 PM"), undefined);
  assert.ok(Math.abs((screen.placeOf("June 2027")?.x ?? NaN) - june.place.title.x) < 1, "The month's name starts where the page has it");
  // The page ends its calendar above the navigation bar, and so does the picture.
  assert.deepEqual(screen.words().filter(({ y }) => y > 967), []);
});

test("where the page has laid the month out, each date, its number and its lines are where the page has them, whatever is reckoned, and all that it draws is drawn", () => {
  // As with a large text size and with meals: weeks of different heights, the number lower in its row, and "+N more" on two lines.
  const heights = [120, 290, 130, 150, 160];
  const weeks = heights.map((height, week) => ({ y: 70 + heights.slice(0, week).reduce((sum, each) => sum + each, 0), height }));
  const event = june.days[2].events[0];
  const days = june.days.map((day) => day.day === 8 ? { ...day, more: 4, events: ["First", "Second"].map((title) => ({ ...event, id: title, title })) } : day);
  const place = { ...june.place, calendar: { ...june.place.calendar, width: 1400, weeks, number: 12, entries: 70, more: days.map(({ day }) => day === 8 ? 96 : 0) } };
  const screen = start({ ...wordsAlone, data: { ...june, days, place } });
  screen.draw(1.2);
  const numbers = ["1", "8", "15", "22", "29"].map((date) => screen.placeOf(date)?.y ?? NaN);
  for (const [week, { y }] of weeks.entries()) assert.ok(Math.abs(numbers[week] - (113 + y + 12 + 24 + 0.36 * 1.75 * 18)) < 1, `${numbers}`);
  const top = 113 + weeks[1].y + 70;
  const [counted, first, second] = ["+4 more", "First", "Second"].map((text) => screen.placeOf(text)?.y ?? NaN);
  assert.ok(Math.abs(counted - (top + 48)) < 8 && Math.abs(first - (top + 96 + 4 + 24)) < 8 && Math.abs(second - first - 52) < 1, `${[counted, first, second]} from ${top}`);

  // In narrower dates "+4 more" goes on to a second line, as it does on the page.
  const narrow = start({ ...wordsAlone, data: { ...june, days, place: { ...place, calendar: { ...place.calendar, width: 700 } } } });
  narrow.draw(1.2);
  const [count, rest] = ["+4", "more"].map((text) => narrow.placeOf(text)?.y ?? NaN);
  assert.ok(narrow.placeOf("+4 more") === undefined && rest > count + 10 && count > top && rest < top + 96, `${[count, rest]} from ${top}`);
});

/** June as a page in weeks this low has it: each number and "+N more" on one row of so much height, from so far down. */
function onOneRow(week: number, space: number, row: number, data: CalendarData = june): CalendarData {
  const weeks = Array.from({ length: 5 }, (_, index) => ({ y: 50 + index * week, height: week }));
  const oneRow = data.days.map(({ more }) => ({ number: { x: 4, y: space, width: 48, height: row }, ...more > 0 && { more: { x: 58, y: space, width: 108, height: row } } }));
  return { ...data, place: { ...data.place, calendar: { ...data.place.calendar, width: 1200, bottom: 113 + 50 + 5 * week, weeks, number: space, entries: space * 1.5 + row, more: data.days.map(({ more }) => more > 0 ? row : 0), oneRow } } };
}

test("on a page too low for \"+N more\" to have a row of its own, a date's number and its count stand on one row where the page has them, over the one line or alone", () => {
  for (const [week, space, row, held] of [[107, 4, 48, 1], [57, 4, 48, 0], [47.1, 0, 46, 0]] as const) {
    const days = june.days.map((day) => day.day === 10 ? { ...day, events: day.events.slice(0, held), more: 14 } : { ...day, events: [] });
    const screen = start({ ...wordsAlone, data: onOneRow(week, space, row, { ...june, days }) });
    screen.draw(1.2);
    const [number, more] = ["10", "+14 more"].map((text) => screen.placeOf(text));
    // A date this narrow cuts the title short.
    const entry = screen.words().find(({ text }) => text.startsWith("Bin"));
    assert.ok(number && more, `weeks of ${week} px`);
    // The tenth is the fifth date of the second week, in columns of 171 px. The number is in the middle of its 48 px.
    const [left, top] = [24 + 1 + 4 * 1198 / 7, 113 + 50 + week + space];
    assert.ok(number.x > left + 4 && number.x < left + 28 && Math.abs(number.y - (top + row / 2 + 0.36 * 1.75 * 18)) < 1, JSON.stringify([week, number, left, top]));
    assert.ok(more.x > left + 58 && more.x < left + 58 + 108 && Math.abs(more.y - (top + row / 2)) < 8, JSON.stringify([week, more, left, top]));
    if (held) assert.ok(entry && Math.abs(entry.y - (top + row + 2 + 24)) < 8, JSON.stringify([week, entry, top]));
    else assert.equal(entry, undefined);
  }
});

test("a date that the page draws with smaller text has its entries' titles in that size, and any other in the usual one", () => {
  const place = onOneRow(107, 4, 48).place;
  const smaller = june.days.map(({ day }) => day === 8);
  const screen = start({ ...wordsAlone, data: { ...june, place: { ...place, calendar: { ...place.calendar, width: 1576, smaller } } } });
  screen.draw(1.2);
  // The middle of a line is the same at either size, so its baseline is as much higher as the letters are smaller.
  const [eighth, ninth] = ["Swimming", "Wim visits"].map((title) => screen.placeOf(title)?.y ?? NaN);
  assert.ok(Math.abs(ninth - eighth - 0.355 * (19.125 - 16.875)) < 0.3, `${[eighth, ninth]}`);
});

test("a month with nothing in it says so where the page does, as large as there, over no number", () => {
  const days = june.days.map((day) => ({ ...day, events: [], more: 0 }));
  const { place, ...data } = onOneRow(57, 4, 48, { ...june, days, empty: "No events this month." });
  const nothing = { x: 857, y: 50 + 4 * 57, width: 342, height: 57, size: 18 };
  const screen = start({ ...wordsAlone, data: { ...data, place: { ...place, calendar: { ...place.calendar, nothing } } } });
  screen.draw(1.2);
  const words = screen.placeOf("No events this month.");
  assert.ok(words && words.x > 24 + 857 && words.x < 24 + 857 + 342 && Math.abs(words.y - (113 + nothing.y + 57 / 2)) < 8, JSON.stringify(words));
});

test("the large time and the date under it are in the primary text colour, which can be read on the ground they stand on", () => {
  for (const theme of ["light", "dark"] as const) {
    const screen = start({ ...wordsAlone, theme });
    screen.draw(inRound(0, heapUp));
    for (const text of [noon.time, noon.date]) assert.equal(screen.canvas.words.find((words) => words.text === text)?.colour, themeOf(theme).colours.text, text);
  }
});

test("the weeks share the room on the page, and a date draws as many entries as its week holds, then a count of the rest beside its number", () => {
  const crowded = { ...june, days: june.days.map((day) => day.day === 8 ? { ...day, more: 1, events: ["First", "Second", "Third"].map((title) => ({ ...june.days[2].events[0], id: title, title })) } : day) };
  const screen = start({ ...wordsAlone, data: crowded });
  screen.draw(1.2);
  const [eighth, first, more] = ["8", "First", "+3 more"].map((text) => screen.words().find((words) => words.text === text && words.x > 474 && words.x < 699));
  assert.ok(eighth && first && more, "8, its first entry and its count");
  for (const title of ["Second", "Third"]) assert.equal(screen.placeOf(title), undefined);
  assert.ok(more.x > eighth.x + 60 && Math.abs(more.y - eighth.y) < 6 && first.y > eighth.y + 40, JSON.stringify([eighth, first, more]));
  // Five weeks of the same height: 854 px less the border and the headings.
  const rows = ["1", "8", "15", "22", "29"].map((date) => screen.placeOf(date)?.y ?? NaN);
  for (let week = 1; week < 5; week++) assert.ok(Math.abs(rows[week] - rows[week - 1] - (854 - 2 - 49) / 5) < 0.5, `${rows}`);
});

test("a month with nothing in it says so at the foot of its last week, as the page does", () => {
  const screen = start({ ...wordsAlone, data: { ...without(...titles), empty: "No events this month." } });
  screen.draw(1.2);
  const [says, last] = [screen.placeOf("No events this month."), screen.placeOf("29")];
  assert.ok(says && last && says.y > last.y + 40 && says.y < 967 - 8, JSON.stringify([says, last]));
  assert.equal(start({ ...wordsAlone }).placeOf("No events this month."), undefined);
});

test("it arrives over the page in less than a second, from nothing", () => {
  const opacity = (seconds: number) => {
    const screen = start();
    screen.at(seconds);
    return screen.canvas.pixels[3] / 255;
  };
  assert.equal(opacity(0), 0);
  assert.ok(opacity(0.45) > 0.3 && opacity(0.45) < 0.7);
  assert.equal(opacity(0.9), 1);
});

test("in place of another picture it covers the whole screen from its first frame, and is then the same as over the page", () => {
  const [replacing, arriving] = [start({ replaces: true }), start()];
  for (const seconds of [0, 0.45, 0.9]) {
    replacing.at(seconds);
    let clear = 0;
    for (let index = 3; index < replacing.canvas.pixels.length; index += 4) if (replacing.canvas.pixels[index] < 255) clear++;
    assert.equal(clear, 0, `at ${seconds} s`);
  }
  for (const seconds of [1.2, 8]) {
    replacing.at(seconds);
    arriving.at(seconds);
    assertSamePicture(replacing.canvas.pixels, arriving.canvas.pixels, `at ${seconds} s`);
  }
});

test("the same time draws the same picture, whatever was drawn before it", () => {
  const moments = [6, inRound(0, 14.3), inRound(0, 27), inRound(0, heapUp), inRound(0, dealtFrom + 15), inRound(1, 20.1)];
  const screen = start();
  const forward = moments.map((moment) => screen.draw(moment));
  const back = moments.toReversed().map((moment) => screen.draw(moment)).toReversed();
  moments.forEach((moment, index) => {
    assertSamePicture(back[index], forward[index], `at ${moment} s, drawn after a later moment`);
    assertSamePicture(start().draw(moment), forward[index], `at ${moment} s, drawn first`);
  });
});

test("the ground sinks in the dark theme as the page's calendar becomes the picture, and in the light one stays as it is", () => {
  for (const theme of ["dark", "light"] as const) {
    const screen = start({ theme });
    // The upper left corner, which nothing but the ground is in.
    const light = (moment: number) => { const [red, green, blue] = screen.draw(moment); return red + green + blue; };
    const [atFirst, later] = [light(1.2), light(inRound(0, heapUp))];
    if (theme === "light") assert.equal(later, atFirst);
    else assert.ok(later < 0.8 * atFirst && later > 0, `${atFirst}, then ${later}`);
  }
});

test("what an entry was on the page goes as its capsule comes: never do both show whole", () => {
  const screen = start(wordsAlone);
  let both = 0;
  for (let moment = inRound(0, 0); moment < inRound(0, heapUp); moment += 0.1) {
    screen.draw(moment);
    const shares = new Map<string, number[]>();
    for (const { text, alpha } of screen.canvas.words) if (titles.includes(text)) shares.set(text, [...shares.get(text) ?? [], alpha]);
    for (const [title, [one, other = 0]] of shares) {
      const less = Math.min(one, other);
      assert.ok(less < 0.75, `${title} at ${moment.toFixed(1)}: ${one} and ${other}`);
      both = Math.max(both, less);
    }
  }
  assert.ok(both > 0.2, "No entry is seen on its way from one to the other");
});

for (const window of [{ width: 1920, height: 1080 }, { width: 1280, height: 800 }, { width: 1080, height: 1920 }]) {
  test(`the month keeps the page's size and place in a window of ${window.width} by ${window.height} px: all that is written on it is where it was in the first frame, in the opening and at the end of each round, and in between it lies in a heap at the bottom under the time`, () => {
    const screen = start({ size: { ...window, pixelRatio: 1 }, every: Infinity, data: inWindow(june, window) });
    screen.draw(0.9);
    const first = writtenOn(screen);
    const datesInSight = first.map(({ text }) => text).filter((text) => dates.includes(text));
    // The weeks of a page as low as the second are cut off at its end.
    assert.ok(datesInSight.length === (window.height === 800 ? 26 : 30) && first.length > 60);
    const assertSame = (moment: number) => {
      screen.draw(moment);
      const now = writtenOn(screen);
      assert.deepEqual(now.map(({ text }) => text), first.map(({ text }) => text), `at ${moment}`);
      now.forEach(({ text, x, y }, at) => assert.ok(Math.hypot(x - first[at].x, y - first[at].y) < 0.01, `${text} at ${moment}: ${JSON.stringify([first[at], { x, y }])}`));
    };
    for (const moment of [3, 6, openingLasts - 0.05]) assertSame(moment);
    for (const round of [0, 1, 2, 3]) {
      assertSame(inRound(round, 3.9));
      screen.draw(inRound(round, heapUp));
      for (const date of datesInSight) {
        const place = screen.placeOf(date);
        assert.ok(place && place.x > -20 && place.x < window.width + 20 && place.y > 0.45 * window.height && place.y < window.height, `${date} in the heap of round ${round}: ${JSON.stringify(place)}`);
      }
      const clock = screen.words().find(({ text }) => text === "12:20 PM");
      assert.ok(clock && clock.y > 0.25 * window.height && clock.y < 0.5 * window.height);
      assert.equal(screen.placeOf("June 2027"), undefined);
      assertSame(inRound(round, roundLasts - 0.05));
    }
  });
}

test("the last week, which has little room under it, dangles down too, as far as the screen's edge lets it be seen, and falls", () => {
  const screen = start({ ...wordsAlone });
  screen.draw(0.9);
  const own = screen.placeOf("Book club")!;
  assert.ok(own.y > 850, JSON.stringify(own));
  for (const round of [0, 1, 3]) {
    let lowest = 0;
    for (let time = roundParts.whole; time < heapFrom; time += 1 / 15) {
      screen.draw(inRound(round, time));
      const place = (screen.words(0) as Words[]).find(({ text }) => text === "Book club");
      assert.ok(place && place.y > own.y - 12, `it goes up to ${JSON.stringify(place)} in round ${round} at ${time}`);
      lowest = Math.max(lowest, place.y);
    }
    assert.ok(lowest > own.y + 40, `it hangs down by ${lowest - own.y} px in round ${round}`);
  }
});

test("a piece dangles from its corner before it falls: its own date is still above it", () => {
  const screen = start();
  screen.draw(0.9);
  const whole = new Map(pieces.map((piece) => [piece, screen.placeOf(piece)]));
  let dangled = 0;
  for (let time = roundParts.whole; time < heapFrom; time += 0.5) {
    screen.draw(inRound(0, time));
    for (const title of titles) {
      const [place, own] = [screen.placeOf(title), whole.get(title)];
      // Its first letters have swung down from where they were, and it has not dropped further than its own length.
      if (place && own && place.y - own.y > 60 && place.y - own.y < 170 && Math.abs(place.x - own.x) < 170) dangled++;
    }
  }
  assert.ok(dangled > 2 * titles.length, `${dangled} sightings`);
});

test("a piece never jumps: from one frame to the next it moves no further than a fall can take it", () => {
  const screen = start({ ...wordsAlone });
  let before: Map<string, Words> | undefined;
  for (let time = 1; time < inRound(2, 0); time += 1 / 15) {
    screen.draw(time);
    const now = new Map((screen.words(0) as Words[]).filter(({ text }) => pieces.includes(text)).map((words) => [words.text, words]));
    for (const piece of pieces) {
      const [from, to] = [before?.get(piece), now.get(piece)];
      assert.ok(to, `${piece} at ${time} s`);
      if (from && to) assert.ok(Math.hypot(to.x - from.x, to.y - from.y) < 90, `${piece} at ${time} s: ${JSON.stringify([from, to])}`);
    }
    before = now;
  }
});

test("the month is dealt out in date order", () => {
  const screen = start();
  screen.draw(inRound(1, 1));
  const home = new Map(pieces.map((piece) => [piece, screen.placeOf(piece)]));
  const arrived: string[] = [];
  for (let time = dealtFrom; time < roundLasts; time += 0.25) {
    screen.draw(inRound(0, time));
    for (const piece of dates) {
      const [place, own] = [screen.placeOf(piece), home.get(piece)];
      if (!arrived.includes(piece) && place && own && Math.hypot(place.x - own.x, place.y - own.y) < 1) arrived.push(piece);
    }
  }
  assert.equal(arrived.length, 30);
  // One that flies faster may overtake its neighbour, and no more than that.
  arrived.forEach((date, index) => assert.ok(Math.abs(Number(date) - 1 - index) <= 2, arrived.join(" ")));
});

test("a new minute changes the time and nothing else", () => {
  for (const moment of [inRound(0, 2), inRound(0, heapUp), inRound(1, 25)]) {
    const screen = start();
    screen.draw(moment);
    const before = screen.words(0);
    screen.running.clock({ ...noon, time: "12:21 PM" });
    screen.draw(moment);
    const after = screen.words(0);
    assert.ok(after.some(({ text }) => text === "12:21 PM"));
    const others = (all: typeof before) => all.filter(({ text }) => !text.endsWith("PM") || text.includes("–"));
    assert.deepEqual(others(after), others(before));
    assert.deepEqual(after.filter(({ text }) => text === "12:20 PM"), []);
  }
});

test("with no time and no date to tell, it draws neither, and the month as ever", () => {
  const screen = onStandInScreen(fallingAtOnce(), { size: wallScreen, data: june, now: { ...noon, time: "", date: "" }, theme: themeOf("light") });
  for (const moment of [inRound(0, 1), inRound(0, heapUp)]) {
    while (screen.running.now().round < 0) screen.running.frame(screen.running.now().ends * 1000 + 1);
    screen.running.frame(screen.running.now().secondAt(moment - openingLasts) * 1000);
    assert.deepEqual(screen.words().filter(({ text }) => text === "" || /June \d/.test(text) && text !== "June 2027" || /^\d+:\d\d [AP]M$/.test(text) && !entryTimes.includes(text)), []);
    assert.ok(screen.words().some(({ text }) => text === "Clarinet"));
  }
});

/** June with an entry more, on a date that had none. */
const withOneMore: CalendarData = { ...june, days: june.days.map((day) => day.day === 7 ? { ...day, events: [{ ...june.days[2].events[0], id: "new", title: "New event" }] } : day) };
const without = (...gone: string[]): CalendarData => ({ ...june, days: june.days.map((day) => ({ ...day, events: day.events.filter(({ title }) => !gone.includes(title)) })) });
const frame = 1 / 15;
/** A moment in each part of the picture, in seconds from its start. */
const phases: Record<string, number> = {
  "the opening": 6, "the end of the opening": openingLasts - 0.5, "the whole month": inRound(0, 1), "coming loose": inRound(0, 14.3), "later, coming loose": inRound(1, 27),
  "the heap": inRound(0, heapUp), "a heap of people": inRound(3, heapUp), "dealing": inRound(0, dealtFrom + 12), "the end of dealing": inRound(1, roundLasts - 6), "the end of a round": inRound(0, roundLasts - 0.5),
};

/** As the picture is drawn: the furthest that a piece is from where the frame before had it. */
function stepOf(piece: string, one: ReturnType<typeof placesOn>, other: typeof one) {
  // As a change passes over it a piece is in two places. One that jumps has nothing near it, neither before nor after.
  const [from, to] = [one.get(piece) ?? [], other.get(piece) ?? []];
  const furthest = (these: typeof from, those: typeof from) => Math.max(...these.map(({ x, y }) => Math.min(...those.map((that) => Math.hypot(x - that.x, y - that.y)))));
  return from.length && to.length ? Math.min(furthest(from, to), furthest(to, from)) : 0;
}

function placesOn(screen: Screen) {
  const places = new Map<string, { x: number; y: number }[]>();
  for (const words of screen.words(0)) places.set(words.text, [...places.get(words.text) ?? [], words]);
  return places;
}

test("a changed calendar moves no piece that has not changed by more than its ordinary step, in any part of a round, until the change is over", async () => {
  // Every step is compared with the one before it, so a jump between two frames is a jump here too.
  const step = 2 * frame;
  for (const [name, moment] of Object.entries(phases)) {
    for (const [change, data] of Object.entries({ "one more": withOneMore, "one fewer": without("Swimming") })) {
      await letOthersRun();
      const [changed, undisturbed] = [start({ ...wordsAlone }), start({ ...wordsAlone })];
      const stays = pieces.filter((piece) => change !== "one fewer" || piece !== "Swimming");
      changed.draw(moment);
      const begins = changed.update(data);
      changed.at(begins - step);
      let before = placesOn(changed);
      undisturbed.draw(changed.momentAt(begins - step));
      let ordinary = placesOn(undisturbed);
      // A piece that hangs elsewhere lands a frame or two sooner or later: its ordinary step is the longest of a few frames.
      const recent = new Map<string, number[]>();
      for (let time = begins; time < begins + changeLasts + 1; time += step) {
        changed.at(time);
        undisturbed.draw(changed.momentAt(time));
        const [now, asEver] = [placesOn(changed), placesOn(undisturbed)];
        for (const piece of stays) {
          assert.ok(now.has(piece), `${piece} is gone ${time - begins} s into ${change} in ${name}`);
          recent.set(piece, [...recent.get(piece) ?? [], stepOf(piece, ordinary, asEver)].slice(-5));
          const [taken, usual] = [stepOf(piece, before, now), Math.max(...recent.get(piece) ?? [])];
          assert.ok(taken < usual + 12, `${piece} moved ${taken} px and not ${usual} px, ${time - begins} s into ${change} in ${name}`);
        }
        [before, ordinary] = [now, asEver];
      }
    }
  }
});

test("a piece that has not changed keeps its path: it lies in the heap where it would have lain", () => {
  for (const moment of [inRound(0, 1), inRound(0, 14.3), inRound(1, 27), inRound(1, heapUp)]) {
    const [changed, undisturbed] = [start(), start()];
    const round = moment < inRound(1, 0) ? 0 : 1;
    for (const screen of [changed, undisturbed]) screen.draw(moment);
    changed.update(withOneMore);
    for (const screen of [changed, undisturbed]) screen.draw(inRound(round, dealtFrom - 0.1));
    for (const piece of pieces) {
      const [place, own] = [changed.placeOf(piece), undisturbed.placeOf(piece)];
      assert.ok(place && own && Math.hypot(place.x - own.x, place.y - own.y) < 12, `${piece} after a change at ${moment} s: ${JSON.stringify([place, own])}`);
    }
  }
});

const alphasOf = (screen: Screen, title: string) => screen.canvas.words.filter(({ text }) => text === title).map(({ alpha }) => alpha);
/** How much of the screen got lighter or darker by as much as a flash takes, between two pictures. */
function changedShare(one: Uint8ClampedArray, other: Uint8ClampedArray) {
  const light = (pixels: Uint8ClampedArray, index: number) => 0.2126 * linear[pixels[index]] + 0.7152 * linear[pixels[index + 1]] + 0.0722 * linear[pixels[index + 2]];
  let changed = 0;
  for (let index = 0; index < one.length; index += 4) if (Math.abs(light(one, index) - light(other, index)) >= 0.1) changed++;
  return changed / (one.length / 4);
}

/** Whether the front of a change is over a place, or soon will be: only then does what is there come or go. */
const passes = (place: { y: number } | undefined, after: number) => !place || Math.abs(after - 3 - place.y / wallScreen.height * (changeLasts - 6)) < 7;

test("an added entry comes slowly in its turn; a removed one has no words from the next frame on, its card goes in its turn, and two rounds on nothing is left of the changes", async () => {
  for (const [name, moment] of Object.entries(phases)) {
    await letOthersRun();
    const share = (title: string, on: Screen) => Math.max(0, ...alphasOf(on, title));
    // Every word is followed as the change passes over, and the picture is looked at when it has.
    const coming = start(wordsAlone);
    coming.draw(moment);
    const begins = coming.update(withOneMore);
    coming.at(begins);
    let [last, came, at] = [share("New event", coming), 0, coming.placeOf("New event")];
    assert.equal(last, 0, `it is there at once in ${name}`);
    for (let after = 0.5; after < changeLasts + 0.5; after += passes(at, after) ? 0.5 : 2) {
      coming.at(begins + after);
      const now = share("New event", coming);
      const place = coming.placeOf("New event");
      // One that is on its way to its date can fly into the part of the screen that has changed.
      const flies = !place || !at || Math.hypot(place.x - at.x, place.y - at.y) > 1;
      assert.ok(flies || now - last < 0.25, `it comes from ${last} to ${now} in ${name}`);
      [last, came, at] = [now, came + Number(now > 0 && now < 1), place];
    }
    // Not as the change ends: a piece that comes loose just then is on its way from a card to a capsule.
    coming.at(begins + changeLasts + 2);
    last = share("New event", coming);
    assert.ok(last > 0.99 && (came > 3 || name === "the heap" || name === "a heap of people"), `${last} of it is there after the change in ${name}`);

    const screen = start();
    screen.draw(moment);
    screen.at(screen.update(withOneMore));
    const second = begins + changeLasts + 1;
    screen.at(second);
    const before = screen.canvas.pixels.slice();
    screen.running.update(without("Swimming"));
    screen.at(second + 0.001);
    for (const title of ["New event", "Swimming"]) assert.equal(share(title, screen), 0, `${title} in ${name}`);
    assert.ok(changedShare(before, screen.canvas.pixels) < 0.004, `${changedShare(before, screen.canvas.pixels)} of the screen changes with the words in ${name}`);
    screen.running.update(withOneMore);
    screen.at(second + 0.002);
    assert.equal(share("Swimming", screen), 0, `it is written again at once in ${name}`);

    const later = inRound(Math.floor((screen.momentAt(second) - openingLasts) / roundLasts) + 3, 1);
    for (let time = second + 1; screen.momentAt(time) < later; time += 60);
    const fresh = start({ data: withOneMore });
    assertSamePicture(screen.draw(later), fresh.draw(later), name);
  }
});

test("an entry in a month's last week that the page cuts off low falls and lies in the heap as tall as the others", () => {
  const { calendar } = june.place;
  // Its week is cut 12 px below the upper edge of the entry's line.
  const weeks = Array.from({ length: 5 }, (_, week) => ({ y: 50 + week * 160, height: 160 }));
  const place = { ...june.place, calendar: { ...calendar, weeks, bottom: calendar.y + weeks[4].y + 60 + 12 } };
  const heightOf = (day: number) => {
    const pictures = ["Maren", "Otis"].map((profile) => {
      const events = [{ id: "one", title: "One", time: "All day", allDay: true, from: null, to: null, profiles: [profile] }];
      const screen = start({ size: { ...wallScreen, pixelRatio: 1 }, every: 2, data: { ...june, place, days: june.days.map((date) => ({ ...date, more: 0, events: date.day === day ? events : [] })) } });
      screen.draw(inRound(0, heapUp));
      return screen.canvas;
    });
    // Only the colour of the entry's card tells the two pictures apart.
    const rows = Array.from(pictures[0].whole.keys()).filter((at) => pictures[0].whole[at] !== pictures[1].whole[at]).map((at) => 2 * Math.floor(at / pictures[0].across));
    return rows.reduce((most, row) => Math.max(most, row), 0) - rows.reduce((least, row) => Math.min(least, row), Infinity) + 2;
  };
  const [whole, cut] = [heightOf(7), heightOf(29)];
  assert.ok(whole >= 40 && cut >= 40, `${whole} px whole, and ${cut} px of the one that is cut`);
});

/** The fullest month that all five weeks are in sight of, with three entries on every date and a count of more, also where a page would have some of them below its foot. */
function fullestMonth(window: { width: number; height: number }): CalendarData {
  const month = fullMonth(3);
  // Titles that fill their lines, as a wide piece takes the most room in the heap.
  const days = month.days.map((day) => day.date === null ? day : { ...day, more: 2, events: day.events.map((event) => ({ ...event, title: `Quarterly planning with ${event.title}`, time: event.allDay ? "All day" : "3:30 PM" })) });
  const height = Math.round((window.height - 230) / 5);
  const weeks = Array.from({ length: 5 }, (_, week) => ({ y: 50 + week * height, height }));
  const calendar = { ...june.place.calendar, width: Math.round(0.82 * window.width), bottom: 163 + 5 * height, weeks };
  return { ...month, days, place: { ...june.place, calendar } };
}
for (const window of [{ width: 1920, height: 1080 }, { width: 2560, height: 1440 }, { width: 1080, height: 1920 }]) {
  test(`the large time stands in sight over the heap of a month with three entries on every date and a count of more, in a window of ${window.width} by ${window.height} px`, (t) => {
    assertTimeInSight(t, fullestMonth(window), window);
  });
}
test("no part of the screen flashes more than twice in any second as a month with three entries on every date and a count of more is dealt, looked at 30 times a second", async (t) => {
  const screen = start({ ...inDetail, every: 5, theme: "dark", data: fullestMonth(wallScreen) });
  const from = screen.secondAt(inRound(0, 78));
  await assertFlashesLittleClosely(t, screen, from, screen.secondAt(inRound(0, 87)) - from);
});

test("while one theme gives way to the other, a title that is removed or made private is in neither from the next frame on, and nothing moves", async () => {
  const madePrivate = changing(june, (day) => day.events.map((event) => ({ ...event, title: "Busy" })));
  for (const [name, moment] of Object.entries(phases)) {
    await letOthersRun();
    for (const [data, gone] of [[without("Swimming"), ["Swimming"]], [madePrivate, titles]] as const) {
      const screen = start();
      screen.draw(moment);
      screen.running.theme(themeOf("dark"));
      const begins = screen.changeBegins();
      for (const after of [0, 20]) screen.at(begins + after);
      const twelve = () => screen.words(0).filter(({ text }) => text === "12");
      const before = twelve();
      assert.ok(alphasOf(screen, "Swimming").length > 0, name);
      screen.running.update(data);
      screen.at(begins + 20.001);
      for (const title of gone) assert.deepEqual(alphasOf(screen, title).filter((alpha) => alpha > 0), [], `${title} in ${name}`);
      const after = twelve();
      assert.equal(after.length, before.length, name);
      after.forEach(({ x, y }, index) => assert.ok(Math.hypot(x - before[index].x, y - before[index].y) < 2, `12 jumped in ${name}`));
      // What was told meanwhile has its turn after the theme.
      screen.at(begins + changeLasts - 0.1);
      assert.deepEqual(alphasOf(screen, "Busy"), [], name);
    }
  }
});

test("an entry that is removed again while the change that adds it is prepared never shows its title", () => {
  const events = june.days.find(({ day }) => day === 7)!.events;
  const adding = (...titles: string[]) => ({ ...june, days: june.days.map((day) => day.day === 7 ? { ...day, events: [...events, ...titles.map((title) => ({ ...june.days[2].events[0], id: title, title }))] } : day) });
  const screen = start({ ...wordsAlone });
  screen.draw(inRound(0, 1));
  const begins = screen.update(adding("Removed"));
  // Another is added in the same moment, so that there still is something to change.
  screen.running.update(adding("Added"));
  for (let after = 0; after < changeLasts; after += 1) {
    screen.at(begins + after);
    assert.deepEqual(alphasOf(screen, "Removed").filter((alpha) => alpha > 0), [], `${after} s after the change begins`);
  }
});

test("under a calendar that changes every other second, an added entry is there within three minutes, whatever month it is and even in the opening: the change under way, less than another's length to the next round, and its own", async (t) => {
  const everyone = inFull(3, "everyone");
  const wanted = (data: CalendarData) => changing(data, (day) => day.day === 28 ? [{ ...added(day)[0], id: "wanted", title: "Wanted" }, ...day.events] : day.events);
  const waits: number[] = [];
  // Added so many seconds of June's first round before its end, it waits the longest: the change under way leaves a little too little for another.
  for (const [month, moment, before] of [
    [june, 1.2, 0], [june, openingLasts - 2, 0], [june, inRound(0, 40), 0], [june, inRound(0, roundLasts) - 1e-6, 108],
    [everyone, 1.2, 0], [everyone, 4, 0], [everyone, openingLasts - 2, 0], [everyone, inRound(0, 40), 0],
  ] as const) {
    await letOthersRun();
    // In full detail, as it is what is written that a month's pace goes by, and hardly any of the screen is looked at.
    const screen = start({ size: { width: 1920, height: 1080, pixelRatio: 1 }, every: 97, data: month });
    const from = screen.secondAt(moment) - before;
    // A first change is under way as it is added.
    screen.at(Math.max(0, from - 3));
    screen.running.update(oneAdded(month));
    for (let sooner = 2.5; sooner > 0; sooner -= 0.5) screen.at(Math.max(0, from - sooner));
    const underWay = screen.running.now().changesAt;
    let comes = Infinity;
    for (let after = 0; after < 300 && comes === Infinity; after += 2) {
      screen.running.update(wanted(after % 4 ? month : oneAdded(month)));
      screen.at(from + after);
      const { changesAt } = screen.running.now();
      // One that was on its way already has not got it.
      if (changesAt !== undefined && changesAt !== underWay) comes = changesAt + changeLasts - from;
    }
    waits.push(comes);
  }
  t.diagnostic(`${waits.map((wait) => wait.toFixed(0))} s`);
  assert.ok(Math.max(...waits) > 2.9 * changeLasts && Math.max(...waits) <= 3 * changeLasts + 4 * changePrepares, `${waits}`);
});

/** Has the engine let go of all that nothing holds any more. */
async function collectGarbage() {
  setFlagsFromString("--expose-gc");
  await nextTurn();
  runInNewContext("gc")();
}

test("a calendar that goes on changing leaves nothing behind of those before, however soon the next one comes", async () => {
  const screen = start({ ...wordsAlone });
  const heap: number[] = [];
  for (let check = 0; check < 600; check++) {
    screen.running.update(check % 2 ? june : withOneMore);
    // Pieces are still on the way to their places as the next change comes.
    screen.at(check * 3);
    if (check % 200 === 199) {
      await collectGarbage();
      heap.push(process.memoryUsage().heapUsed / 2 ** 20);
    }
  }
  assert.ok(heap[2] - heap[1] < 1, `${heap.map((size) => size.toFixed(1)).join(", ")} MB`);
});

test("another theme starts nothing again: every piece is where it was. In another size the round begins again", async () => {
  await letOthersRun();
  const { place } = june;
  const small: ScreenSize = { width: 1280, height: 800, pixelRatio: 1 / 8 };
  const before = inRound(1, 10);
  const [resized, inDark] = [start(), start()];
  for (const screen of [resized, inDark]) screen.draw(before);
  const at = resized.secondAt(before);
  resized.running.resize(small, place);
  // As soon as its pieces have been looked at in that size.
  resized.at(at + 10);
  assert.equal(resized.momentAt(at + 10), inRound(1, 0));
  assertSamePicture(resized.draw(before), start({ size: small }).draw(before), "another size");
  inDark.running.theme(themeOf("dark"));
  const soon = inDark.draw(before);
  assertSamePicture(soon, start().draw(before), "another theme, at once");
  const after = inDark.momentAt(inDark.changeBegins() + changeLasts);
  assertSamePicture(inDark.draw(after), start({ theme: "dark" }).draw(after), "another theme");
});

test("on any screen and with any month, the heap lies on the screen and the month comes back whole", () => {
  const empty = { ...june, days: june.days.map((day) => ({ ...day, events: [], more: 0 })), profiles: [] };
  const crowded = { ...june, days: june.days.map((day, index) => day.date === null ? day : { ...day, more: 4, events: ["One", "Two", "Three", "Four"].map((title) =>
    ({ id: `${title} ${index}`, title: `${title} ${index}`, time: "9:00 AM – 11:30 PM", allDay: false, from: null, to: null, profiles: ["Maren", "Juno"] })) }) };
  const nothing = { ...june, days: june.days.map((day) => ({ ...day, date: null, events: [], more: 0 })) };
  for (const [size, width] of [[wordsAlone.size, 1576], [{ width: 1080, height: 1920, pixelRatio: 1 / 4 }, 1032], [{ width: 800, height: 480, pixelRatio: 1 / 4 }, 752], [{ width: 360, height: 640, pixelRatio: 1 / 4 }, 330]] as const) {
    for (const [name, data] of Object.entries({ june, empty, crowded, nothing })) {
      const label = `${name} on ${size.width} × ${size.height}`;
      const screen = start({ size, every: Infinity, data: { ...data, place: { ...june.place, calendar: { ...june.place.calendar, width, bottom: size.height - 113 } } } });
      screen.draw(0.9);
      // In a low window the last weeks are below the end of the calendar.
      const onPage = screen.words().filter(({ text }) => dates.includes(text));
      if (name === "nothing") assert.equal(onPage.length, 0);
      else assert.ok(onPage.length >= 5 && (size.height < 1000 || onPage.length === 30), `${label}: ${onPage.length}`);
      for (const round of [0, 1, 3]) {
        screen.draw(inRound(round, heapUp));
        const heap = screen.words().filter(({ text }) => dates.includes(text));
        // Those of a week that the page cuts off fall with the others, though their numbers may not show there.
        assert.ok(onPage.every(({ text }) => heap.some((date) => date.text === text)) && heap.length <= onPage.length + 7, `${label}: ${heap.length} of ${onPage.length}`);
        for (const { text, x, y } of heap) assert.ok(x > -40 && x < size.width + 40 && y > -20 && y < size.height + 20, `${label}: ${text} at ${x}, ${y}`);
        screen.draw(inRound(round, roundLasts - 0.05));
        const month = screen.words().filter(({ text }) => dates.includes(text));
        assert.deepEqual(month.map(({ text, x, y }) => `${text} ${x.toFixed(1)} ${y.toFixed(1)}`).sort(), onPage.map(({ text, x, y }) => `${text} ${x.toFixed(1)} ${y.toFixed(1)}`).sort(), label);
      }
    }
  }
});

test("the measure of flashes finds a strobe, on the whole screen and on a part of it, and none in a slow fade", async () => {
  const strobe = (rate: number, share: number): Screensaver => ({
    start: ({ canvas, theme }) => ({
      frame(time) {
        const brush = canvas.getContext("2d");
        assert.ok(brush);
        brush.fillStyle = theme.colours.text;
        brush.fillRect(0, 0, canvas.width, canvas.height);
        brush.fillStyle = theme.colours.background;
        brush.globalAlpha = 0.5 + 0.5 * Math.cos(time / 1000 * rate * Math.PI * 2);
        brush.fillRect(0, 0, canvas.width * share, canvas.height * share);
        brush.globalAlpha = 1;
      },
      stop() {},
    }),
  });
  const most = (screensaver: Screensaver, lasts: number) => mostFlashes(onStandInScreen(screensaver, { ...inDetail, data: june, now: noon, theme: themeOf("light") }), 1, lasts);
  assert.ok(await most(strobe(3, 1), 4) > 2);
  assert.ok(await most(strobe(3, 1 / 3), 4) > 2);
  assert.ok(await most(strobe(0.2, 1), 20) < 1);
});

const isFor = [["Maren"], ["Otis"], ["Juno"], ["Juno", "Otis"], []];
/** As a page too low for its month lays it out: each week as tall as its entries need, and all that are given are drawn. */
function asWritten(days: CalendarDay[]) {
  let y = 50;
  const weeks = Array.from({ length: days.length / 7 }, (_, week) => {
    const height = Math.max(monthSizes.leastWeek, ...days.slice(week * 7, week * 7 + 7).map(({ events, more }) => heightOfDate({ entries: events.length, more }, { width: june.place.calendar.width, rem: june.place.rem })));
    y += height;
    return { y: y - height, height };
  });
  return { ...june.place, calendar: { ...june.place.calendar, weeks } };
}
/** A month with entries on every date, as a busy household has it, and as many of them as `perDay` says, all of them drawn. */
function fullMonth(perDay: number, name = "June"): CalendarData {
  // July 1, 2027 is a Thursday.
  const [first, last] = name === "June" ? [2, 30] : [4, 31];
  const days = Array.from({ length: 35 }, (_, index): CalendarDay => {
    const day = index - first + 1;
    const weekend = index % 7 === 0 || index % 7 === 6;
    if (day < 1 || day > last) return { date: null, day: null, heading: "", weekend, today: false, events: [], more: 0 };
    const date = `2027-${name === "June" ? "06" : "07"}-${String(day).padStart(2, "0")}`;
    const events = Array.from({ length: perDay }, (_, which) => {
      const title = `${["Clarinet", "Dentist", "Swimming"][which % 3]} ${day}${which < 3 ? "" : ` ${which}`}`;
      return { id: `${date} ${title}`, title, time: (day + which) % 3 ? "3:30 PM – 4:30 PM" : "All day", allDay: (day + which) % 3 === 0, from: null, to: null, profiles: isFor[(day + which) % 5] };
    });
    return { date, day, heading: String(day), weekend, today: day === 10, events, more: day % 9 === 0 ? 2 : 0 };
  });
  return { ...june, title: `${name} 2027`, days, place: asWritten(days) };
}
/** The same month as a wall display draws it: one entry on each date, and a count of the others. */
const crowdedMonth: CalendarData = { ...fullMonth(6), place: june.place };
function changing(data: CalendarData, change: (day: CalendarDay) => CalendarDay["events"]): CalendarData {
  const days = data.days.map((day) => ({ ...day, events: change(day) }));
  return { ...data, days, place: data.place.calendar.weeks ? asWritten(days) : data.place };
}
const added = (day: CalendarDay) => day.date === null ? [] : [{ id: `${day.date} new`, title: "New event", time: "All day", allDay: true, from: null, to: null, profiles: ["Otis"] }, ...day.events];
const oneAdded = (data: CalendarData) => changing(data, (day) => day.day === 8 ? added(day) : day.events);
const busy = (data: CalendarData) => changing(data, (day) => day.events.map((event, index) => ({ ...event, id: `${day.date} busy ${index}`, title: "Busy", profiles: [] })));
const tellCalendar = (data: CalendarData) => (running: Screen["running"]) => running.update(data);
const tellTheme = (theme: Theme) => (running: Screen["running"]) => running.theme(themeOf(theme));
const other = (theme: Theme): Theme => theme === "light" ? "dark" : "light";
/** Numbers from 0 to 1 that are the same for the same seed. */
function drawnFrom(seed: number) {
  let state = seed * 2_654_435_761 % 4_294_967_296;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

/** A month and what happens to it at a wall, all of it drawn by lot: what, how much of it, in which part of a round and how soon one after another. */
function byLot(seed: number, detail = inDetail) {
  const next = drawnFrom(seed);
  for (let turn = 0; turn < 5; turn++) next();
  const below = (count: number) => Math.floor(next() * count);
  let made = 0;
  const entry = (day: CalendarDay): CalendarDay["events"][number] => {
    const [allDay, title] = [next() < 0.4, `${["Clarinet", "Dentist", "Swimming", "Choir", "Bins out"][below(5)]} ${++made}`];
    return { id: `${day.date} ${title}`, title, time: allDay ? "All day" : "3:30 PM – 4:30 PM", allDay, from: null, to: null, profiles: isFor[below(5)] };
  };
  const month = (most: number, name: string) => changing(fullMonth(0, name), (day) => day.date === null ? [] : Array.from({ length: Math.round(most * (0.5 + next() / 2)) }, () => entry(day)));
  const theme: Theme = next() < 0.5 ? "light" : "dark";
  const data = month(below(6), "June");
  const moment = next() < 0.35 ? 1 + next() * (openingLasts + 1) : inRound(below(4), next() * roundLasts);
  let [now, shownTheme, after] = [data, theme, 0];
  const told: string[] = [];
  const happens = Array.from({ length: 1 + below(5) }, (): [number, (running: Screen["running"]) => void] => {
    const [kind, share, each] = [next(), next(), 1 + below(3)];
    const at = after;
    after += next() < 0.3 ? next() * 2 : next() * 20;
    if (kind < 0.25) {
      shownTheme = other(shownTheme);
      told.push(`${at.toFixed(1)} s theme`);
      return [at, tellTheme(shownTheme)];
    }
    const [what, changed] = kind < 0.5 ? ["added", changing(now, (day) => day.date !== null && next() < share + 0.2 ? [...Array.from({ length: each }, () => entry(day)), ...day.events] : day.events)] as const
      : kind < 0.65 ? ["removed", changing(now, (day) => day.events.filter(() => next() > share + 0.2))] as const
      : kind < 0.75 ? ["busy", busy(now)] as const
      : kind < 0.85 ? ["another", month(below(6), next() < 0.5 ? "June" : "July")] as const
      : ["as at first", data] as const;
    now = changed;
    told.push(`${at.toFixed(1)} s ${what}`);
    return [at, tellCalendar(changed)];
  });
  // Until the last change is over.
  const lasts = after + 2 * changeLasts;
  const entries = data.days.reduce((sum, { events }) => sum + events.length, 0);
  return {
    name: `seed ${seed}: ${entries} entries, ${theme}, from ${moment.toFixed(1)}: ${told.join(", ")}`,
    /** In so many seconds from so long after the first change. */
    most(seconds = lasts, after = -1) {
      const screen = start({ ...detail, theme, data });
      const begins = Math.max(2, screen.secondAt(moment));
      return mostFlashes(screen, begins + after, seconds, happens.map(([at, tell]) => [begins + at, tell] as const));
    },
  };
}

const onEveryDate = (data: CalendarData, each: number) => changing(data, (day) => [...Array.from({ length: each }, (_, which) => added(day).map((event) => ({ ...event, id: `${event.id} ${which}` }))).flat(), ...day.events]);

/**
 * A month whose cards are written on in full: titles longer than any card is wide, times that take two lines, and the
 * profiles that `isFor` names, or all three, or one after another.
 */
const inFull = (perDay: number, all?: "everyone" | "in turn") => changing(fullMonth(perDay), (day) => day.events.map((event, which) => ({
  ...event, title: `Quarterly planning meeting with the whole neighbourhood committee ${event.title}`, time: "June 3, 3:30 PM – June 4, 4:30 PM", allDay: false,
  profiles: all === "everyone" ? ["Maren", "Otis", "Juno"] : all ? [["Maren", "Otis", "Juno"][((day.day ?? 0) + which) % 3]] : event.profiles,
})));

const noMore = (data: CalendarData): CalendarData => ({ ...data, days: data.days.map((day) => ({ ...day, more: 0 })) });
/** One entry a date, each for one person in turn. */
const inTurn = noMore(inFull(1, "in turn"));

// The openings whole, then the seconds that are worst now, and those that were before the pace of the picture went by what is painted. Then a
// month of one entry a date, for one after another, came to 2.4 in a wall display's Firefox as it fell.
for (const [name, data, theme, from, to] of [
  ["June opens", june, "light", 1, 11.9], ["a full month opens", fullMonth(3), "light", 1, 11.9], ["a full month opens", fullMonth(3), "dark", 1, 11.9],
  ["a crowded month opens", crowdedMonth, "light", 1, 11.9], ["a crowded month opens", crowdedMonth, "dark", 1, 11.9],
  ["a crowded month comes loose and falls", crowdedMonth, "light", inRound(0, 14), inRound(0, 34)], ["a crowded month is dealt", crowdedMonth, "dark", inRound(0, 56), inRound(0, 74)],
  ["the pieces of a month with eight entries on every date fall into one heap", fullMonth(8), "light", inRound(1, 24), inRound(1, 26)],
  ["a month that is written in full and for everyone opens", inFull(1, "everyone"), "light", 1, 11.9],
  ["the pieces of a month for one after another fall into a heap for each", inTurn, "light", inRound(3, 18), inRound(3, 23)],
  ["the pieces of a month for one after another fall into a heap for each", inTurn, "dark", inRound(3, 30), inRound(3, 33)],
  ["the pieces of a month that is written in full fall into a heap for each profile", inFull(1), "light", inRound(3, 19), inRound(3, 23)],
  ["the pieces of a month that is written in full and for everyone fall into one heap", inFull(1, "everyone"), "light", inRound(3, 21), inRound(3, 25)],
  ["a month that is written in full and for everyone is dealt", inFull(1, "everyone"), "light", inRound(3, 58), inRound(3, 61)],
  ["a full month is dealt", fullMonth(2), "light", inRound(0, 62), inRound(0, 64)],
] as const) {
  test(`no part of the screen flashes more than twice in any second as ${name}, ${theme}, from ${from} to ${to}`, async (t) => {
    const screen = start({ ...from < openingLasts ? inFinerDetail : inDetail, theme, data });
    const begins = screen.secondAt(from);
    await assertFlashesLittle(t, screen, begins, screen.secondAt(to) - begins);
  });
}

// Both pictures move while the change crosses the screen, and the cards of the second month are larger. It came to 2.3.
test("no part of the screen flashes more than twice in any second when a month of three entries a date gives way to one of a single entry, whose cards are larger, as its pieces fall", async (t) => {
  const screen = start({ ...inDetail, data: noMore(inFull(3, "everyone")) });
  const at = screen.secondAt(inRound(0, 30));
  await assertFlashesLittle(t, screen, at + 14, 22, [[at, tellCalendar(inTurn)]]);
});

for (const [name, happens] of Object.entries<[after: number, tell: (running: Screen["running"]) => void][]>({
  "two entries are added on every date": [[0, tellCalendar(onEveryDate(fullMonth(3), 2))]],
  "three entries are added on every date as one theme gives way to the other": [[0, tellTheme("dark")], [0, tellCalendar(onEveryDate(fullMonth(3), 3))]],
  "all is removed as one theme gives way to the other": [[0, tellTheme("dark")], [0, tellCalendar(changing(fullMonth(3), () => []))]],
})) {
  test(`no part of the screen flashes more than twice in any second when ${name}, in the opening`, async (t) => {
    const screen = start({ ...inDetail, data: fullMonth(3) });
    const at = screen.secondAt(5);
    await assertFlashesLittle(t, screen, at + 24, 8, happens.map(([after, tell]) => [at + after, tell] as const));
  });
}

test("no part of the screen flashes more than twice in any second when two entries are added on every date and one theme gives way to the other, while pieces fall into a heap for each profile", async (t) => {
  const screen = start({ ...inDetail, data: fullMonth(1) });
  const at = screen.secondAt(inRound(3, 12));
  await assertFlashesLittle(t, screen, at + 22, 10, [[at, tellTheme("dark")], [at, tellCalendar(onEveryDate(fullMonth(1), 2))]]);
});

/** The still calendar for a second, with a new minute near its end, and then the screensaver in its place. */
const afterStillCalendar = (from: Theme): Screensaver => ({
  start(options) {
    const draw = stillCalendarOn(options.canvas);
    const still = (minute: number) => draw(options.size, { data: options.data, now: options.now, theme: themeOf(from), place: stillPlace(minute) });
    let drawn = 0;
    let running: RunningScreensaver | undefined;
    return {
      frame(time) {
        if (time >= 1000) (running ??= fallingAtOnce().start(options)).frame(time - 1000);
        else if (drawn < (time < 700 ? 1 : 2)) still(drawn++);
      },
      stop() {},
    };
  },
});

for (const [name, data, from, to] of [
  ["an ordinary month, light", june, "light", "light"], ["an ordinary month, dark", june, "dark", "dark"],
  ["a crowded month, light", crowdedMonth, "light", "light"], ["a full month, light", fullMonth(3), "light", "light"], ["a full month, dark", fullMonth(3), "dark", "dark"], ["a full month whose theme changes too", fullMonth(3), "light", "dark"],
] as const) {
  test(`no part of the screen flashes more than twice in any second as Falling pieces takes the place of a still calendar: ${name}`, async (t) => {
    const most = await mostFlashes(onStandInScreen(afterStillCalendar(from), { ...inDetail, data, now: noon, theme: themeOf(to), replaces: true }), 0, 5);
    t.diagnostic(`${most.toFixed(2)} flashes in the worst second`);
    assert.ok(most <= mostAllowed.opening, `${most}`);
  });
}

// Drawn by lot, and kept because each came to 1.9 flashes or more in one of the earlier ways to draw a change. ADR-0025
// has how many more were tried, how, and what came of it.
// The first two are still in the opening then.
for (const [seed, from, lasts, detail] of [[73, 24, 6, inFinerDetail], [100, 4, 8, inFinerDetail], [1571, 94, 4, inDetail], [1050, 135, 4, inDetail], [1064, 57, 4, inDetail]] as const) {
  const { name, most } = byLot(seed, detail);
  test(`no part of the screen flashes more than twice in any second, whatever changes and however soon: ${name}, from ${from} s on`, async (t) => {
    const worst = await most(lasts, from);
    t.diagnostic(`${worst.toFixed(2)} flashes in the worst second`);
    assert.ok(worst <= (detail === inDetail ? mostAllowed.round : mostAllowed.opening), `${worst}`);
  });
}
