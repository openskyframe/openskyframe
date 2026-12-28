// "Falling pieces" on a stand-in canvas: what a household sees of its month at each moment of a round.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn, setTimeout as wait } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { dealtFrom, heapFrom, roundLasts, roundParts } from "../src/browser/falling-motion.ts";
import { changeLasts, changePrepares, fallingPieces, openingLasts } from "../src/browser/falling-pieces.ts";
import { heightOfDate, monthSizes } from "../src/browser/month-layout.ts";
import type { CalendarData, CalendarDay, RunningScreensaver, Screensaver, ScreensaverNow, ScreenSize } from "../src/browser/screensaver.ts";
import { stillCalendarOn, stillPlace } from "../src/browser/still-calendar.ts";
import type { Theme } from "../src/design-tokens.ts";
import { entries, june, themeOf } from "./june-calendar.ts";
import { onStandInScreen, type StandInCanvas, type Words } from "./stand-in-canvas.ts";

const dates = Array.from({ length: 30 }, (_, index) => String(index + 1));
const titles = Object.values(entries).flat().map(([title]) => title);
const entryTimes = Object.values(entries).flat().map(([, , time]) => time);
/** Every piece of the month that has words of its own. */
const pieces = [...dates, ...titles, "+3 more"];

const noon: ScreensaverNow = { instant: Date.UTC(2027, 5, 10, 17, 20), time: "12:20 PM", date: "Thursday, June 10" };
const wallScreen: ScreenSize = { width: 1920, height: 1080, pixelRatio: 1 / 8 };
/**
 * For where words are, with no pixels. A pixel of this screen is smaller than the space between two pieces. On a coarser
 * one the copy of a piece, which is of whole pixels, takes in words of its neighbour or wipes them out.
 */
const wordsAlone = { size: { ...wallScreen, pixelRatio: 1 / 4 }, every: Infinity };

function start({ size = wallScreen, every, theme = "light", data = june, replaces }: { size?: ScreenSize; every?: number; theme?: Theme; data?: CalendarData; replaces?: boolean } = {}) {
  const screen = onStandInScreen(fallingPieces, { size, every, data, replaces, now: noon, theme: themeOf(theme) });
  const { running } = screen;
  let second = 0;
  /** The second at which each part of the picture that has been on screen began, by its round, the opening being round -1. */
  const began = new Map<number, number>();
  /** Has the part of the picture on screen that a moment is in, going through those before it, and gives the moment in it. */
  function goTo(moment: number) {
    // Nothing is worked out of the opening before its first second.
    if (running.now().round < 0) running.frame(Math.max(1, second) * 1000);
    const round = Math.floor((moment - openingLasts) / roundLasts);
    const wanted = moment < openingLasts ? -1 : round;
    while (running.now().round !== wanted) {
      const { round: at, began: from, ends } = running.now();
      began.set(at, from);
      // A hair after its first second, which is not told to the last decimal.
      running.frame((at < wanted ? ends : began.get(wanted) ?? 1) * 1000 + 0.01);
    }
    return moment < openingLasts ? moment : moment - openingLasts - round * roundLasts;
  }
  return {
    ...screen,
    /** The second since the start at which a moment is shown, and the other way round. The picture goes as slowly at each as what is on it asks for. */
    secondAt(moment: number) {
      const inPart = goTo(moment);
      return running.now().secondAt(inPart);
    },
    momentAt(at: number) {
      running.frame(at * 1000);
      const { round, momentAt } = running.now();
      return momentAt(at) + (round < 0 ? 0 : openingLasts + round * roundLasts);
    },
    /** Draws a second since the start. */
    at(next: number) {
      second = next;
      running.frame(second * 1000);
    },
    /** Draws a moment, in seconds of a month that is not slowed down, and gives the picture's pixels. */
    draw(moment: number) {
      this.at(this.secondAt(moment));
      return screen.canvas.pixels.slice();
    },
    /** The second at which a change that has been told begins, which can have to wait for the next round. */
    changeBegins() {
      for (let waited = 0; waited < 3 * changeLasts; waited += 0.5) {
        const { changesAt } = running.now();
        if (changesAt !== undefined) return changesAt;
        this.at(second + 0.5);
      }
      return assert.fail("no change begins");
    },
    /** Changes the calendar after what was drawn last, and gives the second at which that begins. */
    update(changed: CalendarData) {
      running.update(changed);
      return this.changeBegins();
    },
    placeOf(text: string): Words | undefined {
      return screen.words().find((words) => words.text === text) as Words | undefined;
    },
  };
}
type Screen = ReturnType<typeof start>;

/**
 * What draws thousands of pictures waits for this now and then. All test files share one process, and one that measures
 * real time, as that of a reply kept open by a line every 15 seconds does, needs its timers to go off in between.
 */
const letOthersRun = () => wait(1);

/** Two pictures are the same. `deepEqual` would make a list of all that differs, which takes gigabytes for two pictures. */
function assertSamePicture(one: Uint8ClampedArray, other: Uint8ClampedArray, name: string) {
  assert.equal(one.length, other.length, name);
  const differs = one.findIndex((value, index) => value !== other[index]);
  assert.ok(differs < 0, `${name}: the pictures differ from pixel ${Math.floor(differs / 4)} on`);
}

/** A moment of a round, counted from 0. */
const inRound = (round: number, seconds: number) => openingLasts + round * roundLasts + seconds;
const heapUp = heapFrom + roundParts.heap / 2;

/** How far each piece is from where it is in the month on screen `whole`, which stands elsewhere on the screen. */
function apart(screen: Screen, whole: Map<string, Words>) {
  const places = pieces.map((piece) => [screen.placeOf(piece), whole.get(piece)] as const);
  const [first, itsPlace] = places[0];
  assert.ok(first && itsPlace);
  return places.map(([place, own]) => place && own ? Math.hypot(place.x - own.x - (first.x - itsPlace.x), place.y - own.y - (first.y - itsPlace.y)) : Infinity);
}
function wholeMonth(screen: Screen) {
  screen.draw(inRound(0, 1));
  return new Map(pieces.map((piece) => {
    const place = screen.placeOf(piece);
    assert.ok(place, piece);
    return [piece, place];
  }));
}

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

test("the pieces come loose, lie in a heap at the bottom under the time, and at the end of each round every one is on its own date", () => {
  const screen = start();
  const whole = wholeMonth(screen);
  for (const round of [0, 1, 2, 3]) {
    screen.draw(inRound(round, heapUp));
    const heap = pieces.map((piece) => screen.placeOf(piece));
    assert.ok(heap.every((place) => place && place.x > -20 && place.x < 1940 && place.y > 500 && place.y < 1080), `the heap of round ${round}`);
    const clock = screen.words().find(({ text }) => text === "12:20 PM");
    assert.ok(clock && clock.y > 300 && clock.y < 500);
    assert.equal(screen.placeOf("June 2027"), undefined);

    screen.draw(inRound(round, roundLasts - 0.1));
    assert.ok(Math.max(...apart(screen, whole)) < 0.01, `the end of round ${round}`);
    assert.ok(screen.placeOf("June 2027"));
  }
});

test("a piece dangles from its corner before it falls: its own date is still above it", () => {
  const screen = start();
  const whole = wholeMonth(screen);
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
      // Only the opening, which the page's end cuts off, hides a piece.
      if (time > openingLasts) assert.ok(to, `${piece} at ${time} s`);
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
  const screen = onStandInScreen(fallingPieces, { size: wallScreen, data: june, now: { ...noon, time: "", date: "" }, theme: themeOf("light") });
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
    // The cards of the opening are as large as the page has them, and so are their words.
    assert.ok(changedShare(before, screen.canvas.pixels) < (name.endsWith("opening") ? 0.01 : 0.003), `${changedShare(before, screen.canvas.pixels)} of the screen changes with the words in ${name}`);
    screen.running.update(withOneMore);
    screen.at(second + 0.002);
    assert.equal(share("Swimming", screen), 0, `it is written again at once in ${name}`);

    const later = inRound(Math.floor((screen.momentAt(second) - openingLasts) / roundLasts) + 3, 1);
    for (let time = second + 1; screen.momentAt(time) < later; time += 60);
    const fresh = start({ data: withOneMore });
    assertSamePicture(screen.draw(later), fresh.draw(later), name);
  }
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

test("another theme, and another size, start nothing again: every piece is where it was", async () => {
  await letOthersRun();
  const { place } = june;
  const small: ScreenSize = { width: 1280, height: 800, pixelRatio: 1 / 8 };
  const before = inRound(1, 10);
  const [resized, inDark] = [start(), start()];
  for (const screen of [resized, inDark]) screen.draw(before);
  resized.running.resize(small, place);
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
      const screen = start({ size, every: Infinity, data: { ...data, place: { ...june.place, calendar: { ...june.place.calendar, width } } } });
      for (const round of [0, 1, 3]) {
        screen.draw(inRound(round, heapUp));
        const heap = screen.words().filter(({ text }) => dates.includes(text));
        assert.equal(heap.length, name === "nothing" ? 0 : 30, label);
        for (const { text, x, y } of heap) assert.ok(x > -40 && x < size.width + 40 && y > -20 && y < size.height + 20, `${label}: ${text} at ${x}, ${y}`);
        screen.draw(inRound(round, roundLasts - 0.05));
        const month = screen.words().filter(({ text }) => dates.includes(text));
        assert.equal(month.length, heap.length, label);
        for (const { text, x, y } of month) assert.ok(x > 0 && x < size.width && y > 0 && y < size.height, `${label}: ${text} at ${x}, ${y}`);
      }
    }
  }
});

/** A wall display, 1920 by 1080 px in full detail, of which one pixel in 11 across and down is looked at. */
const inDetail = { size: { width: 1920, height: 1080, pixelRatio: 1 }, every: 11 };
/** The same for the opening, where so many small letters pass at once that one pixel in 11 may tell a sixth too much. */
const inFinerDetail = { ...inDetail, every: 5 };

/** The light of a colour channel of a pixel, by its number from 0 to 255. */
const linear = Float32Array.from({ length: 256 }, (_, number) => {
  const value = number / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});

/**
 * As many flashes as there can have been in any second in any part of the screen, as WCAG 2.3.1 has them. A flash is
 * two opposing changes of a tenth or more in relative luminance, the darker below 0.8, of a quarter of a part of the
 * screen, a part being a third of its width by a third of its height (341 by 256 of 1024 by 768). Each flash takes a
 * quarter of the part getting lighter and a quarter getting darker within the second, wherever and whenever in it
 * those are, so there are no more flashes than quarters that did both.
 *
 * The picture is that of a wall display, 1920 by 1080 px in full detail, as a smaller one has less to flash. One pixel
 * in 11 across and down is looked at, about 700 in each part. The ADR has what Firefox makes of the same moments, and
 * `mostAllowed` what is asked here for it.
 */
async function mostFlashes<Running extends RunningScreensaver>({ canvas, running }: { canvas: StandInCanvas; running: Running }, from: number, lasts: number,
  /** What the screensaver is told before and meanwhile, each at a second of its time, in order. */
  happens: readonly (readonly [at: number, tell: (running: Running) => void])[] = []) {
  const samplesPerSecond = 15;
  const { across, down } = canvas;
  // Of each pixel: the last extreme of its light, and whether it was going up or down.
  const extreme = new Float32Array(across * down);
  const going = new Int8Array(across * down);
  /** Each pixel as it was at the sample before: one that is as it was then tells nothing new. */
  const before = new Uint32Array(across * down);
  // A part of the screen is four twelfths of it across and four down, wherever it begins.
  const cellOf = Uint8Array.from({ length: across * down }, (_, index) => Math.floor(Math.floor(index / across) * 12 / down) * 12 + Math.floor(index % across * 12 / across));
  const pixelsIn = new Float64Array(144);
  for (const cell of cellOf) pixelsIn[cell]++;
  const inPart = (counts: Float64Array, first: number) => {
    let sum = 0;
    for (let cell = 0; cell < 16; cell++) sum += counts[first + (cell >> 2) * 12 + cell % 4];
    return sum;
  };
  const parts = Array.from({ length: 144 }, (_, cell) => cell).filter((cell) => cell % 12 < 9 && cell < 108);
  /** For each sample of the last second, and for the whole of it: how many pixels of each twelfth by a twelfth got lighter, and darker. */
  const recent: [lighter: Float64Array, darker: Float64Array][] = [];
  const second = [new Float64Array(144), new Float64Array(144)];
  let most = 0;
  let told = 0;
  // What is told before the first look is told in its time, and the picture goes on from there.
  for (; told < happens.length && happens[told][0] < from; told++) {
    running.frame(happens[told][0] * 1000);
    happens[told][1](running);
  }
  if (told > 0) for (let time = happens[told - 1][0]; time < from; time += 3) running.frame(time * 1000);
  for (let sample = 0; sample < lasts * samplesPerSecond; sample++) {
    if (sample % 100 === 0) await letOthersRun();
    // From when the picture is there alone, without the page under it.
    const time = from + sample / samplesPerSecond;
    for (; told < happens.length && happens[told][0] <= time; told++) happens[told][1](running);
    running.frame(time * 1000);
    const { pixels, whole } = canvas;
    const [lighter, darker] = [new Float64Array(144), new Float64Array(144)];
    for (let index = 0; index < extreme.length; index++) {
      if (sample > 0 && whole[index] === before[index]) continue;
      before[index] = whole[index];
      // Its relative luminance, as `luminance` in design-tokens.ts has that of a colour.
      const light = 0.2126 * linear[pixels[index * 4]] + 0.7152 * linear[pixels[index * 4 + 1]] + 0.0722 * linear[pixels[index * 4 + 2]];
      if (sample === 0) extreme[index] = light;
      const change = light - extreme[index];
      if (change === 0) continue;
      if (Math.sign(change) === going[index]) extreme[index] = light;
      else if (Math.abs(change) >= 0.1 && Math.min(light, extreme[index]) < 0.8) {
        (change > 0 ? lighter : darker)[cellOf[index]]++;
        going[index] = Math.sign(change);
        extreme[index] = light;
      }
    }
    recent.push([lighter, darker]);
    const over = recent.length > samplesPerSecond ? recent.shift() : undefined;
    second.forEach((counts, way) => counts.forEach((_, cell) => { counts[cell] += recent.at(-1)![way][cell] - (over?.[way][cell] ?? 0); }));
    for (const part of parts) {
      const flashes = Math.min(inPart(second[0], part), inPart(second[1], part)) / inPart(pixelsIn, part) / 0.25;
      if (flashes > most) most = flashes;
    }
  }
  return most;
}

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
 * The most that a stretch may flash here, for it to flash at most twice in any second on a wall. Rounds that came to 2.2
 * in a wall display's Firefox came to 1.6 here, and an opening comes to as much as there (ADR-0025).
 */
const mostAllowed = { round: 1.5, opening: 1.8 };
async function assertFlashesLittle(t: { diagnostic(message: string): void }, screen: Screen, from: number, lasts: number, changes?: Parameters<typeof mostFlashes<Screen["running"]>>[3]) {
  const allowed = screen.running.now().round < 0 ? mostAllowed.opening : mostAllowed.round;
  const most = await mostFlashes(screen, from, lasts, changes);
  t.diagnostic(`${most.toFixed(2)} flashes in the worst second`);
  assert.ok(most <= allowed, `${most}`);
}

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

// The seconds that are worst now, and those that were before the pace of the picture went by what is painted. Then a
// month of one entry a date, for one after another, came to 2.4 in a wall display's Firefox as it fell.
for (const [name, data, theme, from, to] of [
  ["June opens", june, "light", 8.5, 10.5], ["a full month opens", fullMonth(3), "light", 9.5, 10.5], ["a full month opens", fullMonth(3), "dark", 9.5, 10.5],
  ["a crowded month opens", crowdedMonth, "light", 1, 11.9], ["a crowded month opens", crowdedMonth, "dark", 1, 11.9],
  ["a crowded month comes loose and falls", crowdedMonth, "light", inRound(0, 14), inRound(0, 34)], ["a crowded month is dealt", crowdedMonth, "dark", inRound(0, 56), inRound(0, 74)],
  ["a month with eight entries on every date, written in full and for everyone, opens", inFull(8, "everyone"), "light", 9.8, 10.2],
  ["the pieces of a month with eight entries on every date fall into one heap", fullMonth(8), "light", inRound(1, 24), inRound(1, 26)],
  ["a month that is written in full and for everyone opens", inFull(1, "everyone"), "light", 8.5, 10.5],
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
        if (time >= 1000) (running ??= fallingPieces.start(options)).frame(time - 1000);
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

test("no part of the screen flashes more than twice in any second as a month opens on a narrow page, where a name that is wider than its column runs on over what is beside it", async (t) => {
  const data = noMore(inFull(4, "everyone"));
  const screen = start({ size: { width: 360, height: 640, pixelRatio: 1 }, every: 1, theme: "light",
    data: { ...data, place: { ...data.place, calendar: { ...data.place.calendar, width: 312, bottom: 527 } } } });
  const begins = screen.secondAt(9.7);
  const most = await mostFlashes(screen, begins, screen.secondAt(10.5) - begins);
  t.diagnostic(`${most.toFixed(2)} flashes in the worst second`);
  // Every pixel is looked at, so this is what may be counted in an opening, and no more.
  assert.ok(most <= 1.6, `${most}`);
});
