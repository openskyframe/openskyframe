// "Falling pieces" on a stand-in canvas: what a household sees of its month at each moment of a round.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dealtFrom, heapFrom, roundLasts, roundParts } from "../src/browser/falling-motion.ts";
import { fallingPieces, openingLasts } from "../src/browser/falling-pieces.ts";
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
  return {
    ...screen,
    /** Draws a moment, in seconds since the start, and gives the picture's pixels. */
    draw(seconds: number) {
      screen.running.frame(seconds * 1000);
      return screen.canvas.pixels.slice();
    },
    placeOf(text: string): Words | undefined {
      return screen.words().find((words) => words.text === text) as Words | undefined;
    },
  };
}
type Screen = ReturnType<typeof start>;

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
  const opacity = (seconds: number) => start().draw(seconds)[3];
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
    assert.deepEqual(back[index], forward[index], `at ${moment} s, drawn after a later moment`);
    assert.deepEqual(start().draw(moment), forward[index], `at ${moment} s, drawn first`);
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
    screen.running.frame(time * 1000);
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
    screen.running.frame(moment * 1000);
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
      // The next round is planned for the changed month, so there the ordinary step is that of a picture that began with it.
      const nextRound = inRound(Math.floor((moment - openingLasts) / roundLasts) + 1, 0);
      const [changed, undisturbed, begunWithIt] = [start({ size: small60 }), start({ size: small60 }), start({ size: small60, data })];
      const stays = pieces.filter((piece) => change !== "one fewer" || piece !== "Swimming");
      const seen = (screen: Screen, time: number) => {
        screen.running.frame(time * 1000);
        return new Map(screen.words(0).map((words) => [words.text, words]));
      };
      let [before, ordinary] = [seen(changed, moment), seen(undisturbed, moment)];
      changed.running.update?.(data);
      for (let time = moment + frame; time < moment + 6; time += frame) {
        const [now, asEver] = [seen(changed, time), seen(time < nextRound || moment < openingLasts ? undisturbed : begunWithIt, time)];
        if (time >= nextRound && time - frame < nextRound && moment > openingLasts) ordinary = seen(begunWithIt, time - frame);
        for (const piece of stays) {
          const step = (one: Map<string, { x: number; y: number }>, other: typeof one) => {
            const [from, to] = [one.get(piece), other.get(piece)];
            return from && to ? Math.hypot(to.x - from.x, to.y - from.y) : 0;
          };
          if (time > openingLasts) assert.ok(now.get(piece), `${piece} is gone ${time - moment} s after ${change} in ${name}`);
          const [taken, usual] = [step(before, now), step(ordinary, asEver)];
          assert.ok(taken < usual + 12, `${piece} moved ${taken} px and not ${usual} px, ${JSON.stringify([before.get(piece), now.get(piece)])} ${time - moment} s after ${change} in ${name}`);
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
    changed.running.update?.(withOneMore);
    for (const screen of [changed, undisturbed]) screen.draw(inRound(round, dealtFrom - 0.1));
    for (const piece of pieces) {
      const [place, own] = [changed.placeOf(piece), undisturbed.placeOf(piece)];
      assert.ok(place && own && Math.hypot(place.x - own.x, place.y - own.y) < 12, `${piece} after a change at ${moment} s: ${JSON.stringify([place, own])}`);
    }
  }
});

test("an added entry comes from above into whatever the picture is doing, a removed one is gone at once, and at the end of the round the month is whole", () => {
  for (const [name, moment] of Object.entries(phases)) {
    const round = Math.max(0, Math.floor((moment - openingLasts) / roundLasts));
    const screen = start();
    screen.draw(moment);
    screen.running.update?.(withOneMore);
    screen.draw(moment + 0.05);
    assert.ok((screen.placeOf("New event")?.y ?? -1) < 0, `it is there at once in ${name}`);
    screen.draw(moment + 4);
    // The stand-in canvas keeps the words of an earlier frame that lie off the screen.
    const places = screen.words().filter(({ text }) => text === "New event");
    assert.ok(places.some(({ x, y }) => x > 0 && x < 1920 && y > 0 && y < 1080), `${name}: ${JSON.stringify(places)}`);
    screen.running.update?.(without("Swimming"));
    screen.draw(moment + 4.05);
    assert.deepEqual(screen.words().filter(({ text, y }) => ["New event", "Swimming"].includes(text) && y > 0), [], name);
    screen.running.update?.(withOneMore);
    // A round on, nothing is left of the changes: it is the month of a picture that began with it.
    const [later, fresh] = [inRound(round + 2, 1), start({ data: withOneMore })];
    assert.deepEqual(screen.draw(later), fresh.draw(later), name);
  }
});

test("a new theme leaves every piece where a changed calendar put it", () => {
  const screen = start();
  screen.draw(inRound(0, 27));
  screen.running.update?.(withOneMore);
  screen.draw(inRound(0, heapUp));
  const before = screen.words(0);
  screen.running.theme?.(themeOf("dark"));
  screen.draw(inRound(0, heapUp));
  assert.deepEqual(screen.words(0), before);
});

test("a new size and a new theme do not start it again", () => {
  const moment = inRound(1, heapUp);
  const { place } = june;
  const small: ScreenSize = { width: 1280, height: 800, pixelRatio: 1 / 8 };
  for (const [name, change, same] of [
    ["resize", (screen) => screen.running.resize?.(small, place), { size: small }],
    ["theme", (screen) => screen.running.theme?.(themeOf("dark")), { theme: "dark" }],
  ] as [string, (screen: Screen) => void, Parameters<typeof start>[0]][]) {
    const screen = start();
    screen.draw(moment);
    change(screen);
    // The heap of the second round is on screen as before, drawn as one that had it from the start.
    assert.deepEqual(screen.draw(moment), start(same).draw(moment), name);
    assert.ok(screen.placeOf("12:20 PM"), name);
  }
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
function mostFlashes(screensaver: Screensaver, theme: Theme, lasts: number) {
  const size = { width: 1920, height: 1080, pixelRatio: 1 / 20 };
  const samplesPerSecond = 15;
  const { canvas, running } = onStandInScreen(screensaver, { size, data: june, now: noon, theme: themeOf(theme) });
  const { width, height } = canvas;
  const light = new Float32Array(width * height);
  // Of each pixel: the last extreme of its light, and whether it was going up or down.
  const extreme = new Float32Array(width * height);
  const going = new Int8Array(width * height);
  const parts = [0, 1, 2, 3, 4].flatMap((row) => [0, 1, 2, 3, 4].map((column) => ({ left: Math.floor(column * width / 6), top: Math.floor(row * height / 6) })));
  const [across, down] = [Math.floor(width / 3), Math.floor(height / 3)];
  const recent: { lighter: number; darker: number }[][] = [];
  let most = 0;
  for (let sample = 0; sample < lasts * samplesPerSecond; sample++) {
    // From when the picture is there alone, without the page under it.
    running.frame((1 + sample / samplesPerSecond) * 1000);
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
    const most = mostFlashes(fallingPieces, theme, openingLasts + 2 * roundLasts);
    t.diagnostic(`${most.toFixed(2)} flashes in the worst second`);
    assert.ok(most <= 2, `${most}`);
  });
}
