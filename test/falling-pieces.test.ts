// "Falling pieces" on a stand-in canvas: what a household sees of its month at each moment of a round.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { dealtFrom, heapFrom, roundLasts, roundParts } from "../src/browser/falling-motion.ts";
import { fallingPieces, openingLasts, paceOf } from "../src/browser/falling-pieces.ts";
import type { CalendarData, CalendarDay, Screensaver, ScreensaverNow, ScreensaverTheme, ScreenSize } from "../src/browser/screensaver.ts";
import { colour, type Theme } from "../src/design-tokens.ts";
import { onStandInScreen, type StandInCanvas, type Words } from "./stand-in-canvas.ts";

const themeOf = (name: Theme): ScreensaverTheme => ({
  name,
  colours: {
    background: colour("color.background", name), surface: colour("color.surface.calendar", name), text: colour("color.text.primary", name),
    secondary: colour("color.text.secondary", name), border: colour("color.border", name), accent: colour("color.accent", name),
    weekend: colour("fill.weekend", name), fill: colour("fill.accent", name),
    teal: colour("profile.teal", name), rose: colour("profile.rose", name), violet: colour("profile.violet", name),
  },
});

/** Entries by day of June 2027: each a title of its own, whom it is for, and its time unless it lasts all day. */
const entries: Record<number, [title: string, isFor: string[], time?: string][]> = {
  1: [["Clarinet", ["Juno"], "3:30 PM – 4:30 PM"]], 3: [["Compost", []]], 4: [["Film night", ["Maren", "Otis"], "7:00 PM – 9:00 PM"]],
  8: [["Swimming", ["Juno"], "3:30 PM – 4:30 PM"], ["Parents", ["Maren"], "6:30 PM – 8:00 PM"]], 9: [["Wim visits", []]],
  10: [["Bins out", [], "7:00 AM – 7:30 AM"], ["Dentist", ["Otis"], "3:45 PM – 4:30 PM"]],
  12: [["Lake day", ["Maren", "Otis", "Juno"]]], 14: [["Football", ["Otis"], "5:00 PM – 6:00 PM"]], 17: [["Recycling", []]],
  18: [["Last school day", ["Juno", "Otis"]]], 21: [["Camp", ["Juno"]], ["Inspection", ["Maren"], "9:00 AM – 9:30 AM"]],
  24: [["Eye test", [], "2:00 PM – 3:00 PM"]], 26: [["Birthday", ["Otis"], "4:00 PM – 7:00 PM"]], 30: [["Book circle", ["Maren"], "7:30 PM – 9:00 PM"]],
};
const june: CalendarData = {
  view: "month", title: "June 2027", weekdays: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  // June 1, 2027 is a Tuesday.
  days: Array.from({ length: 35 }, (_, index): CalendarDay => {
    const day = index - 1;
    const weekend = index % 7 === 0 || index % 7 === 6;
    if (day < 1 || day > 30) return { date: null, day: null, heading: "", weekend, today: false, events: [], more: 0 };
    const date = `2027-06-${String(day).padStart(2, "0")}`;
    const events = (entries[day] ?? []).map(([title, profiles, time]) =>
      ({ id: `${date} ${title}`, title, time: time ?? "All day", allDay: !time, from: null, to: null, profiles }));
    return { date, day, heading: String(day), weekend, today: day === 10, events, more: day === 10 ? 3 : 0 };
  }),
  profiles: [["Maren", "teal"], ["Otis", "rose"], ["Juno", "violet"]].map(([name, colour]) => ({ id: name, name, colour })),
  place: { rem: 18, calendar: { x: 24, y: 269, width: 1576, bottom: 966 }, title: { x: 57, y: 52 } },
};
const dates = Array.from({ length: 30 }, (_, index) => String(index + 1));
const titles = Object.values(entries).flat().map(([title]) => title);
/** Every piece of the month that has words of its own. */
const pieces = [...dates, ...titles, "+3 more"];

const noon: ScreensaverNow = { instant: Date.UTC(2027, 5, 10, 17, 20), time: "12:20 PM", date: "Thursday, June 10" };
const wallScreen: ScreenSize = { width: 1920, height: 1080, pixelRatio: 1 / 8 };

function start({ size = wallScreen, theme = "light", data = june }: { size?: ScreenSize; theme?: Theme; data?: CalendarData } = {}) {
  const screen = onStandInScreen(fallingPieces, { size, data, now: noon, theme: themeOf(theme) });
  let pace = paceOf(data);
  let second = 0;
  return {
    ...screen,
    /** The second since the start at which a moment is shown: a full month goes slower than its moments say. */
    secondAt: (moment: number) => pace.secondAt(moment),
    /** Draws a second since the start. */
    at(next: number) {
      second = next;
      screen.running.frame(second * 1000);
    },
    /** Draws a moment, in seconds of a month that is not slowed down, and gives the picture's pixels. */
    draw(moment: number) {
      this.at(pace.secondAt(moment));
      return screen.canvas.pixels.slice();
    },
    /** Changes the calendar after what was drawn last. */
    update(changed: CalendarData) {
      pace = paceOf(changed, { pace, second });
      screen.running.update?.(changed);
    },
    placeOf(text: string): Words | undefined {
      return screen.words().find((words) => words.text === text) as Words | undefined;
    },
  };
}
type Screen = ReturnType<typeof start>;

/** Two pictures are the same. `deepEqual` would make a list of all that differs, which takes gigabytes for two pictures. */
function assertSamePicture(one: Float32Array, other: Float32Array, name: string) {
  assert.equal(one.length, other.length, name);
  const differs = one.findIndex((value, index) => Math.abs(value - other[index]) > 1e-6);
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
  // The month view's own places on this page: seven columns of 225 px from the calendar's edge, dates from 318 px.
  const [first, tenth, clarinet] = ["1", "10", "Clarinet"].map((piece) => screen.placeOf(piece));
  assert.ok(first && tenth && clarinet);
  assert.ok(first.x > 24 + 2 * 225 && first.x < 24 + 2 * 225 + 60 && first.y > 318 && first.y < 380, JSON.stringify(first));
  assert.ok(tenth.x > 24 + 4 * 225 && tenth.x < 24 + 4 * 225 + 60, JSON.stringify(tenth));
  assert.ok(Math.abs(clarinet.x - 499) < 2 && Math.abs(clarinet.y - 433) < 4, JSON.stringify(clarinet));
  assert.equal(screen.placeOf("12:20 PM"), undefined);
  // The page ends its calendar above the navigation bar, and so does the picture.
  assert.deepEqual(screen.words().filter(({ y }) => y > 966), []);
});

test("it arrives over the page in less than a second, from nothing", () => {
  const opacity = (seconds: number) => {
    const screen = start();
    screen.at(seconds);
    return screen.canvas.pixels[3];
  };
  assert.equal(opacity(0), 0);
  assert.ok(opacity(0.45) > 0.3 && opacity(0.45) < 0.7);
  assert.equal(opacity(0.9), 1);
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
  const screen = start({ size: { ...wallScreen, pixelRatio: 1 / 60 } });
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
    screen.running.clock?.({ ...noon, time: "12:21 PM" });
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
    screen.running.frame(paceOf(june).secondAt(moment) * 1000);
    assert.deepEqual(screen.words().filter(({ text }) => text === "" || /June \d|^\d+:\d\d [AP]M$/.test(text) && text !== "June 2027"), []);
    assert.ok(screen.words().some(({ text }) => text === "Clarinet"));
  }
});

/** June with an entry more at the head of its fullest week, which pushes others down and makes the month taller. */
const withOneMore: CalendarData = { ...june, days: june.days.map((day) => day.day === 8 ? { ...day, events: [{ ...june.days[2].events[0], id: "new", title: "New event" }, ...day.events] } : day) };
const without = (gone: string): CalendarData => ({ ...june, days: june.days.map((day) => ({ ...day, events: day.events.filter(({ title }) => title !== gone) })) });
const frame = 1 / 15;
/** A moment in each part of the picture, in seconds from its start. */
const phases: Record<string, number> = {
  "the opening": 6, "the end of the opening": openingLasts - 0.5, "the whole month": inRound(0, 1), "coming loose": inRound(0, 14.3), "later, coming loose": inRound(1, 27),
  "the heap": inRound(0, heapUp), "a heap of people": inRound(3, heapUp), "dealing": inRound(0, dealtFrom + 12), "the end of dealing": inRound(1, roundLasts - 6), "the end of a round": inRound(0, roundLasts - 0.5),
};
const small60 = { ...wallScreen, pixelRatio: 1 / 60 };

test("a changed calendar moves no piece that has not changed by more than its ordinary step, in any part of a round, nor in the seconds after", () => {
  for (const [name, moment] of Object.entries(phases)) {
    for (const [change, data] of Object.entries({ "one more": withOneMore, "one fewer": without("Swimming") })) {
      const [changed, undisturbed, begunWithIt] = [start({ size: small60 }), start({ size: small60 }), start({ size: small60, data })];
      const stays = pieces.filter((piece) => change !== "one fewer" || piece !== "Swimming");
      const seen = (screen: Screen, time: number) => {
        screen.draw(time);
        const places = new Map<string, { x: number; y: number }[]>();
        for (const words of screen.words(0)) places.set(words.text, [...places.get(words.text) ?? [], words]);
        return places;
      };
      // The next round is planned for the changed month, so there the ordinary step is that of a picture that began with it.
      const nextRound = inRound(Math.floor((moment - openingLasts) / roundLasts) + 1, 0);
      let before = seen(changed, moment);
      // A piece that hangs elsewhere lands a frame or two sooner or later: its ordinary step is the longest of a few frames.
      const recent = new Map<string, number[]>();
      changed.update(data);
      for (let time = moment + frame; time < moment + 12; time += frame) {
        const as = time < nextRound || moment < openingLasts ? undisturbed : begunWithIt;
        const [ordinary, asEver, now] = [seen(as, time - frame), seen(as, time), seen(changed, time)];
        for (const piece of stays) {
          // On a canvas this coarse, the copy of a piece can hold words of its neighbour, which come and go with it. A piece
          // that jumps has nothing near it, neither before nor after.
          const step = (one: ReturnType<typeof seen>, other: typeof one) => {
            const [from, to] = [one.get(piece) ?? [], other.get(piece) ?? []];
            const furthest = (these: typeof from, those: typeof from) => Math.max(...these.map(({ x, y }) => Math.min(...those.map((that) => Math.hypot(x - that.x, y - that.y)))));
            return from.length && to.length ? Math.min(furthest(from, to), furthest(to, from)) : 0;
          };
          if (time > openingLasts) assert.ok(now.get(piece), `${piece} is gone ${time - moment} s after ${change} in ${name}`);
          recent.set(piece, [...recent.get(piece) ?? [], step(ordinary, asEver)].slice(-5));
          const [taken, usual] = [step(before, now), Math.max(...recent.get(piece) ?? [])];
          assert.ok(taken < usual + 12, `${piece} moved ${taken} px and not ${usual} px, ${time - moment} s after ${change} in ${name}`);
        }
        before = now;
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

test("an added entry fades in where it belongs, a removed one is gone at once, and two rounds on nothing is left of the changes", () => {
  for (const [name, moment] of Object.entries(phases)) {
    const round = Math.max(0, Math.floor((moment - openingLasts) / roundLasts));
    const screen = start();
    const there = (title: string) => Math.max(0, ...screen.words(0).filter(({ text }) => text === title).map(({ y }) => y > 0 && y < 1080 ? 1 : 0));
    const share = (title: string) => Math.max(0, ...screen.canvas.words.filter(({ text }) => text === title).map(({ alpha }) => alpha));
    screen.draw(moment);
    // In seconds, however slow the month goes.
    const second = screen.secondAt(moment);
    screen.update(withOneMore);
    screen.at(second + 1);
    assert.equal(share("New event"), 0, `it is there at once in ${name}`);
    screen.at(second + 3);
    assert.ok(share("New event") > 0.1 && share("New event") < 0.9, `${share("New event")} of it after a while in ${name}`);
    screen.at(second + 7);
    assert.ok(there("New event") && share("New event") > 0.99, `it is not there in ${name}`);
    screen.update(without("Swimming"));
    screen.at(second + 7.05);
    assert.deepEqual([share("New event"), share("Swimming")], [0, 0], name);
    screen.update(withOneMore);
    for (let time = 7.1; time < 40; time += 4) screen.at(second + time);
    const [later, fresh] = [inRound(round + 2, 1), start({ data: withOneMore })];
    assertSamePicture(screen.draw(later), fresh.draw(later), name);
  }
});

test("while one theme gives way to the other, a title that is removed or made private is in neither at the next frame, and nothing else moves", () => {
  const madePrivate = changing(june, (day) => day.events.map((event) => ({ ...event, title: "Busy" })));
  for (const [name, moment] of Object.entries(phases)) {
    for (const [data, gone] of [[without("Swimming"), ["Swimming"]], [madePrivate, titles]] as const) {
      const screen = start();
      const alphas = (title: string) => screen.canvas.words.filter(({ text }) => text === title).map(({ alpha }) => alpha);
      screen.draw(moment);
      const second = screen.secondAt(moment);
      screen.running.theme?.(themeOf("dark"));
      for (const after of [0.05, 6]) screen.at(second + after);
      const before = screen.words(0).filter(({ text }) => text === "12");
      assert.ok(alphas("Swimming").length > 1, `it is not in both themes in ${name}`);
      screen.update(data);
      screen.at(second + 6.001);
      for (const title of gone) assert.deepEqual(alphas(title).filter((alpha) => alpha > 0), [], `${title} in ${name}`);
      const after = screen.words(0).filter(({ text }) => text === "12");
      assert.equal(after.length, before.length, name);
      after.forEach(({ x, y }, index) => assert.ok(Math.hypot(x - before[index].x, y - before[index].y) < 2, `12 jumped in ${name}`));
    }
  }
});

/** Has the engine let go of all that nothing holds any more. */
async function collectGarbage() {
  setFlagsFromString("--expose-gc");
  await nextTurn();
  runInNewContext("gc")();
}

test("a calendar that goes on changing leaves nothing behind of those before, however soon the next one comes", async () => {
  // A pace holds nothing of the one before it, which would hold its own.
  let pace = paceOf(june);
  const first = new WeakRef(pace);
  for (let check = 1; check < 5; check++) pace = paceOf(check % 2 ? withOneMore : june, { pace, second: check });
  await collectGarbage();
  assert.equal(first.deref(), undefined);
  assert.ok(pace.momentAt(60) > 0);

  const screen = start({ size: small60 });
  const heap: number[] = [];
  for (let check = 0; check < 600; check++) {
    screen.update(check % 2 ? june : withOneMore);
    // Pieces are still on the way to their places as the next change comes.
    screen.at(check * 3);
    if (check % 200 === 199) {
      await collectGarbage();
      heap.push(process.memoryUsage().heapUsed / 2 ** 20);
    }
  }
  assert.ok(heap[2] - heap[1] < 1, `${heap.map((size) => size.toFixed(1)).join(", ")} MB`);
});

test("another theme, and another size, start nothing again: every piece is where it was", () => {
  const { place } = june;
  const small: ScreenSize = { width: 1280, height: 800, pixelRatio: 1 / 8 };
  const [before, after] = [inRound(1, heapFrom + 2.5), inRound(1, heapFrom + 11)];
  const [resized, inDark] = [start(), start()];
  for (const screen of [resized, inDark]) screen.draw(before);
  resized.running.resize?.(small, place);
  assertSamePicture(resized.draw(before), start({ size: small }).draw(before), "another size");
  // One theme gives way to the other in eight seconds.
  inDark.running.theme?.(themeOf("dark"));
  const soon = inDark.draw(before);
  assertSamePicture(soon, start().draw(before), "another theme, at once");
  inDark.draw(before + 0.1);
  assertSamePicture(inDark.draw(after), start({ theme: "dark" }).draw(after), "another theme");

  const changed = start();
  changed.draw(inRound(0, 27));
  changed.update(withOneMore);
  changed.draw(inRound(0, heapFrom + 2.5));
  changed.running.theme?.(themeOf("dark"));
  changed.draw(inRound(0, heapFrom + 2.5));
  const unthemed = start();
  unthemed.draw(inRound(0, 27));
  unthemed.update(withOneMore);
  const last = inRound(0, heapFrom + 11);
  for (const screen of [changed, unthemed]) screen.draw(last);
  assert.deepEqual(changed.words(), unthemed.words());
});

test("on any screen and with any month, the heap lies on the screen and the month comes back whole", () => {
  const empty = { ...june, days: june.days.map((day) => ({ ...day, events: [], more: 0 })), profiles: [] };
  const crowded = { ...june, days: june.days.map((day, index) => day.date === null ? day : { ...day, more: 4, events: ["One", "Two", "Three", "Four"].map((title) =>
    ({ id: `${title} ${index}`, title: `${title} ${index}`, time: "9:00 AM – 11:30 PM", allDay: false, from: null, to: null, profiles: ["Maren", "Juno"] })) }) };
  const nothing = { ...june, days: june.days.map((day) => ({ ...day, date: null, events: [], more: 0 })) };
  for (const [size, width] of [[wallScreen, 1576], [{ width: 1080, height: 1920, pixelRatio: 1 / 8 }, 1032], [{ width: 800, height: 480, pixelRatio: 1 / 8 }, 752], [{ width: 360, height: 640, pixelRatio: 1 / 8 }, 330]] as const) {
    for (const [name, data] of Object.entries({ june, empty, crowded, nothing })) {
      const label = `${name} on ${size.width} × ${size.height}`;
      const screen = start({ size, data: { ...data, place: { ...june.place, calendar: { ...june.place.calendar, width } } } });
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

const linear = Array.from({ length: 1025 }, (_, step) => {
  const value = step / 1024;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});
/** The relative luminance of each pixel, as `luminance` in design-tokens.ts has that of a colour. */
function lightOf({ pixels }: StandInCanvas, into: Float32Array) {
  for (let index = 0; index < into.length; index++) {
    const channel = (at: number) => linear[Math.round(Math.min(1, pixels[index * 4 + at]) * 1024)];
    into[index] = 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  }
}

/**
 * As many flashes as there can have been in any second in any part of the screen, as WCAG 2.3.1 has them. A flash is
 * two opposing changes of a tenth or more in relative luminance, the darker below 0.8, of a quarter of a part of the
 * screen, a part being a third of its width by a third of its height (341 by 256 of 1024 by 768). Each flash takes a
 * quarter of the part getting lighter and a quarter getting darker within the second, wherever and whenever in it
 * those are, so there are no more flashes than quarters that did both.
 */
function mostFlashes(screensaver: Screensaver, theme: Theme, lasts: number, { data = june, from = 1, changes: happens = [] }: {
  data?: CalendarData;
  /** The second it starts at. */
  from?: number;
  /** What the screensaver is told meanwhile, each at a second of its time, in order. */
  changes?: readonly (readonly [at: number, tell: (running: Screen["running"]) => void])[];
} = {}) {
  const size = { width: 1920, height: 1080, pixelRatio: 1 / 20 };
  const samplesPerSecond = 15;
  const { canvas, running } = onStandInScreen(screensaver, { size, data, now: noon, theme: themeOf(theme) });
  const { width, height } = canvas;
  const light = new Float32Array(width * height);
  // Of each pixel: the last extreme of its light, and whether it was going up or down.
  const extreme = new Float32Array(width * height);
  const going = new Int8Array(width * height);
  const parts = [0, 1, 2, 3, 4].flatMap((row) => [0, 1, 2, 3, 4].map((column) => ({ left: Math.floor(column * width / 6), top: Math.floor(row * height / 6) })));
  const [across, down] = [Math.floor(width / 3), Math.floor(height / 3)];
  const recent: { lighter: number; darker: number }[][] = [];
  let most = 0;
  let told = 0;
  for (let sample = 0; sample < lasts * samplesPerSecond; sample++) {
    // From when the picture is there alone, without the page under it.
    const second = from + sample / samplesPerSecond;
    for (; told < happens.length && happens[told][0] <= second; told++) happens[told][1](running);
    running.frame(second * 1000);
    lightOf(canvas, light);
    const changes = new Int8Array(width * height);
    for (let index = 0; index < light.length; index++) {
      if (sample === 0) extreme[index] = light[index];
      const change = light[index] - extreme[index];
      if (Math.sign(change) === going[index]) extreme[index] = light[index];
      else if (Math.abs(change) >= 0.1 && Math.min(light[index], extreme[index]) < 0.8) {
        changes[index] = going[index] = Math.sign(change);
        extreme[index] = light[index];
      }
    }
    recent.push(parts.map(({ left, top }) => {
      const share = { lighter: 0, darker: 0 };
      for (let y = top; y < top + down; y++) {
        for (let x = left; x < left + across; x++) {
          const change = changes[y * width + x];
          if (change !== 0) share[change > 0 ? "lighter" : "darker"] += 1 / (across * down);
        }
      }
      return share;
    }));
    if (recent.length > samplesPerSecond) recent.shift();
    parts.forEach((_, part) => {
      const inASecond = (way: "lighter" | "darker") => recent.reduce((sum, shares) => sum + shares[part][way], 0);
      most = Math.max(most, Math.min(inASecond("lighter"), inASecond("darker")) / 0.25);
    });
  }
  return most;
}

test("the measure of flashes finds a strobe, on the whole screen and on a part of it, and none in a slow fade", () => {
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
  assert.ok(mostFlashes(strobe(3, 1), "light", 4) > 2);
  assert.ok(mostFlashes(strobe(3, 1 / 3), "light", 4) > 2);
  assert.ok(mostFlashes(strobe(0.2, 1), "light", 20) < 1);
});

for (const theme of ["light", "dark"] as const) {
  test(`two rounds in the ${theme} theme flash at most twice in any second in any part of the screen`, (t) => {
    // The picture goes slower than its moments say: the seconds are those of its pace.
    const most = mostFlashes(fallingPieces, theme, paceOf(june).secondAt(inRound(2, 0)));
    t.diagnostic(`${most.toFixed(2)} flashes in the worst second`);
    assert.ok(most <= 2, `${most}`);
  });
}

const isFor = [["Maren"], ["Otis"], ["Juno"], ["Juno", "Otis"], []];
/** A month with entries on every date, as a busy household has it, and as many of them as `perDay` says. */
function fullMonth(perDay: number, name = "June"): CalendarData {
  // July 1, 2027 is a Thursday.
  const [first, last] = name === "June" ? [2, 30] : [4, 31];
  return {
    ...june, title: `${name} 2027`,
    days: Array.from({ length: 35 }, (_, index): CalendarDay => {
      const day = index - first + 1;
      const weekend = index % 7 === 0 || index % 7 === 6;
      if (day < 1 || day > last) return { date: null, day: null, heading: "", weekend, today: false, events: [], more: 0 };
      const date = `2027-${name === "June" ? "06" : "07"}-${String(day).padStart(2, "0")}`;
      const events = Array.from({ length: perDay }, (_, which) => {
        const title = `${["Clarinet", "Dentist", "Swimming"][which]} ${day}`;
        return { id: `${date} ${title}`, title, time: (day + which) % 3 ? "3:30 PM – 4:30 PM" : "All day", allDay: (day + which) % 3 === 0, from: null, to: null, profiles: isFor[(day + which) % 5] };
      });
      return { date, day, heading: String(day), weekend, today: day === 10, events, more: day % 9 === 0 ? 2 : 0 };
    }),
  };
}
const changing = (data: CalendarData, change: (day: CalendarDay) => CalendarDay["events"]): CalendarData => ({ ...data, days: data.days.map((day) => ({ ...day, events: change(day) })) });
const added = (day: CalendarDay) => [{ id: `${day.date} new`, title: "New event", time: "All day", allDay: true, from: null, to: null, profiles: ["Otis"] }, ...day.events];
const oneAdded = (data: CalendarData) => changing(data, (day) => day.day === 8 ? added(day) : day.events);
const busy = (data: CalendarData) => changing(data, (day) => day.events.map((event, index) => ({ ...event, id: `${day.date} busy ${index}`, title: "Busy", profiles: [] })));
const tellCalendar = (data: CalendarData) => (running: Screen["running"]) => running.update?.(data);
const tellTheme = (theme: Theme) => (running: Screen["running"]) => running.theme?.(themeOf(theme));
const other = (theme: Theme): Theme => theme === "light" ? "dark" : "light";
/** What can happen to a calendar at a wall: each what the screensaver is told, and after how many seconds. */
const happenings: Record<string, (month: CalendarData, theme: Theme) => [after: number, tell: (running: Screen["running"]) => void][]> = {
  nothing: () => [],
  "one added": (month) => [[0, tellCalendar(oneAdded(month))]],
  "seven added": (month) => [[0, tellCalendar(changing(month, (day) => (day.day ?? 0) % 4 === 1 ? added(day) : day.events))]],
  "many removed": (month) => [[0, tellCalendar(changing(month, (day) => (day.day ?? 0) % 4 === 1 ? day.events : []))]],
  "all removed, and back": (month) => [[0, tellCalendar(changing(month, () => []))], [1.2, tellCalendar(month)]],
  "all busy": (month) => [[0, tellCalendar(busy(month))]],
  "another month": () => [[0, tellCalendar(fullMonth(2, "July"))]],
  "another theme": (_, theme) => [[0, tellTheme(other(theme))]],
  "a change 5 s into another theme": (month, theme) => [[0, tellTheme(other(theme))], [5, tellCalendar(busy(month))]],
  "a change 6.5 s into another theme": (month, theme) => [[0, tellTheme(other(theme))], [6.5, tellCalendar(busy(month))]],
  "a change 8 s into another theme": (month, theme) => [[0, tellTheme(other(theme))], [8, tellCalendar(busy(month))]],
  "changes all through another theme": (month, theme) => [[0, tellTheme(other(theme))], ...[3, 5, 6, 7, 8, 9.5, 11, 13].map((after, turn): [number, (running: Screen["running"]) => void] =>
    [after, tellCalendar(turn % 2 ? month : oneAdded(month))])],
  "all at once": (_, theme) => [[0, tellTheme(other(theme))], [0, tellCalendar(busy(fullMonth(2, "July")))]],
  "many in quick succession": (month, theme) => [
    [0, tellCalendar(busy(month))], [0.3, tellTheme(other(theme))], [0.6, tellCalendar(month)], [0.9, tellTheme(theme)], [1.2, tellCalendar(fullMonth(2, "July"))],
    [1.5, tellTheme(other(theme))], [1.8, tellCalendar(month)], [2.1, tellCalendar(busy(month))],
  ],
};

// A selection of a longer sweep, of every one of these in three months, both themes and 24 moments: those that came
// nearest to the limit, and every part of a round. A month that is slowed down takes longer over the same moments.
const flashCases: [happening: string, entriesPerDay: number, theme: Theme, moment: number][] = [
  ["one added", 3, "light", 1.5], ["one added", 2, "dark", inRound(2, 15)],
  ["seven added", 3, "dark", 1.5], ["seven added", 2, "light", inRound(1, 7)],
  ["many removed", 2, "light", 5], ["many removed", 3, "dark", inRound(0, dealtFrom + 15)],
  ["all removed, and back", 2, "light", openingLasts - 1], ["all removed, and back", 3, "dark", inRound(1, heapUp)],
  ["all busy", 2, "light", inRound(0, 1)], ["all busy", 3, "dark", inRound(1, dealtFrom + 5)],
  ["another month", 3, "dark", inRound(0, 14)], ["another month", 2, "light", inRound(1, heapUp)],
  ["another theme", 2, "dark", inRound(1, 7)], ["another theme", 3, "light", openingLasts - 1],
  ["a change 5 s into another theme", 3, "light", 7], ["a change 5 s into another theme", 3, "light", inRound(0, 10)],
  ["a change 5 s into another theme", 3, "light", inRound(1, dealtFrom + 18)], ["a change 5 s into another theme", 3, "light", inRound(0, roundLasts - 3)],
  ["a change 6.5 s into another theme", 3, "light", openingLasts - 1], ["a change 6.5 s into another theme", 3, "light", inRound(1, 7)],
  ["a change 6.5 s into another theme", 3, "light", inRound(2, dealtFrom + 25)], ["a change 6.5 s into another theme", 3, "light", inRound(1, roundLasts - 1)],
  ["a change 8 s into another theme", 3, "dark", 7], ["a change 8 s into another theme", 3, "light", inRound(1, 7)],
  ["changes all through another theme", 3, "light", 9], ["changes all through another theme", 2, "dark", inRound(1, 14)],
  ["all at once", 2, "dark", inRound(0, 1)], ["all at once", 3, "light", inRound(0, dealtFrom + 5)],
  ["many in quick succession", 3, "light", 5], ["many in quick succession", 2, "dark", inRound(1, heapUp)],
];
for (const happening of Object.keys(happenings).filter((name) => name !== "nothing")) {
  test(`the calendar flashes at most twice in any second after a change, in any part of a round: ${happening}`, (t) => {
    for (const [, entriesPerDay, theme, moment] of flashCases.filter(([name]) => name === happening)) {
      const data = fullMonth(entriesPerDay);
      const at = paceOf(data).secondAt(moment);
      const changes = happenings[happening](data, theme).map(([after, tell]) => [at + after, tell] as const);
      const most = mostFlashes(fallingPieces, theme, 13, { data, from: Math.max(1, at - 1), changes });
      const which = `${entriesPerDay} a day, ${theme}, from ${moment}: ${most.toFixed(2)} flashes in the worst second`;
      t.diagnostic(which);
      assert.ok(most <= 2, which);
    }
  });
}
