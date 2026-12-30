// The still calendar on a stand-in canvas: what a household sees of its month with reduced effects.
import assert from "node:assert/strict";
import { test } from "node:test";
import { paintWash } from "../src/browser/glass-painting.ts";
import type { CalendarData, ScreensaverNow, ScreenSize } from "../src/browser/screensaver.ts";
import { stillCalendarOn, stillPlace, type StillCalendar } from "../src/browser/still-calendar.ts";
import { entries, june, themeOf } from "./june-calendar.ts";
import { StandInCanvas, withEveryPixel, withWordsAlone } from "./stand-in-canvas.ts";
import { inWindow, otherViews, views } from "./view-calendars.ts";

Object.assign(globalThis, { OffscreenCanvas: StandInCanvas });

const noon: ScreensaverNow = { instant: Date.UTC(2027, 5, 10, 17, 20), time: "12:20 PM", date: "Thursday, June 10" };
const wallScreen: ScreenSize = { width: 1920, height: 1080, pixelRatio: 1 };
const middle = { x: 0, y: 0 };
const titles = Object.values(entries).flat().map(([title]) => title);

/** With `wordsAlone` it has no pixels, which take nearly all of the time, for where the words are. */
function screen(size = wallScreen, { wordsAlone = false } = {}) {
  const kept = <Result>(work: () => Result) => wordsAlone ? withWordsAlone(work) : withEveryPixel(work);
  const canvas = kept(() => new StandInCanvas(size.width * size.pixelRatio, size.height * size.pixelRatio));
  const draw = stillCalendarOn(canvas);
  return {
    canvas,
    draw(still: Partial<StillCalendar> = {}, on = size) { kept(() => draw(on, { data: june, theme: themeOf("light"), now: noon, place: middle, ...still })); },
    words: () => canvas.shown(size.pixelRatio),
  };
}
const same = (one: StandInCanvas, other: StandInCanvas) => Buffer.from(one.pixels.buffer).equals(Buffer.from(other.pixels.buffer));

for (const [name, size] of [
  ["a wall display", wallScreen], ["one that stands upright", { width: 1080, height: 1920, pixelRatio: 1 }], ["a small one", { width: 800, height: 480, pixelRatio: 1.5 }],
] as const) {
  test(`on ${name}, the still calendar has the month's name, its dates and events, the time and the date, each on its own week and all on the screen, wherever it is moved to`, () => {
    const { draw, words } = screen(size, { wordsAlone: true });
    for (const x of [-8, 0, 8]) for (const y of [-8, 0, 8]) {
      draw({ place: { x, y } });
      const shown = words();
      const at = (text: string) => shown.find((each) => each.text === text) ?? assert.fail(`${text} is not on the screen`);
      for (const text of ["June 2027", "12:20 PM", "Thursday, June 10"]) at(text);
      for (let date = 1; date <= 30; date++) at(String(date));
      // Beside its time, a narrow column has room for the first letters of a title.
      for (const title of titles) {
        if (size.width === 1920) at(title);
        else assert.ok(shown.some(({ text }) => text === title || text.endsWith("…") && title.startsWith(text.slice(0, -1))), title);
      }
      for (const { text, x, y } of shown) assert.ok(x > 0 && x < size.width && y > 0 && y < size.height, `${text} is at ${x}, ${y}`);
      assert.ok(at("12:20 PM").y < at("1").y && at("1").y < at("8").y && at("8").y < at("30").y);
      assert.equal(at("8").y, at("12").y);
    }
    // Nothing of the page shows through it.
    const { canvas, draw: drawWhole } = screen(size);
    drawWhole({ place: { x: 8, y: 8 } });
    let clear = 0;
    for (let index = 3; index < canvas.pixels.length; index += 4) if (canvas.pixels[index] < 255) clear++;
    assert.equal(clear, 0);
  });
}

test("the still calendar has the glass look also where the page is drawn without it, as with reduced effects", () => {
  const [one, other] = [screen(), screen()];
  one.draw();
  other.draw({ theme: { ...themeOf("light"), plain: true } });
  assert.ok(same(one.canvas, other.canvas));
});

test("the dates of the still calendar are laid out for its own room, however close the page has a date's number, its count and its lines", () => {
  const [one, other] = [screen(wallScreen, { wordsAlone: true }), screen(wallScreen, { wordsAlone: true })];
  one.draw();
  const row = { x: 4, y: 0, width: 48, height: 46 };
  const close = { number: 0, entries: 46, oneRow: june.days.map(() => ({ number: row, more: { ...row, x: 58, width: 108 } })), smaller: june.days.map(() => true), nothing: { ...row, size: 18 } };
  other.draw({ data: { ...june, place: { ...june.place, calendar: { ...june.place.calendar, ...close } } } });
  assert.deepEqual(other.words(), one.words());
});

test("the weeks of the still calendar share its own room, wherever the page has its weeks", () => {
  const [one, other] = [screen(wallScreen, { wordsAlone: true }), screen(wallScreen, { wordsAlone: true })];
  one.draw();
  const weeks = Array.from({ length: Math.ceil(june.days.length / 7) }, (_, week) => ({ y: 50 + week * 300, height: 300 }));
  other.draw({ data: { ...june, place: { ...june.place, calendar: { ...june.place.calendar, weeks } } } });
  assert.deepEqual(other.words(), one.words());
});

test("no part of the still calendar reaches the edge of the window, at any of its places", () => {
  for (const size of [wallScreen, { width: 1080, height: 1920, pixelRatio: 1 }, { width: 800, height: 480, pixelRatio: 1.5 }]) {
    const { canvas, draw } = screen(size);
    const ground = withEveryPixel(() => new StandInCanvas(canvas.width, canvas.height));
    const brush = ground.getContext();
    brush.scale(size.pixelRatio, size.pixelRatio);
    paintWash(brush, size, themeOf("light"));
    for (const [x, y] of [[-8, -8], [8, 8], [-8, 8], [8, -8]]) {
      draw({ place: { x, y } });
      const { across, down, whole } = canvas;
      const edges = Array.from(whole.keys()).filter((at) => at < across || at >= across * (down - 1) || at % across === 0 || at % across === across - 1);
      // The wash alone.
      assert.equal(edges.filter((at) => whole[at] !== ground.whole[at]).length, 0, `${size.width} by ${size.height}, at ${x}, ${y}`);
      assert.ok(whole.some((pixel, at) => pixel !== ground.whole[at]));
    }
  }
});

test("the still calendar moves as a whole and by as much as it is told", () => {
  const { draw, words } = screen(wallScreen, { wordsAlone: true });
  draw();
  const before = words();
  draw({ place: { x: -5, y: 7 } });
  const after = words();
  assert.equal(after.length, before.length);
  for (const [index, { text, x, y }] of after.entries()) {
    assert.equal(text, before[index].text);
    assert.ok(Math.abs(x - before[index].x + 5) < 0.01 && Math.abs(y - before[index].y - 7) < 0.01, text);
  }
});

test("the same still calendar is the same picture, whatever was drawn before it: nothing of a title that is hidden now, of the minute before or of another theme or size is left", () => {
  const hidden: CalendarData = { ...june, days: june.days.map((day) => ({ ...day, events: day.events.map((entry) => ({ ...entry, id: `${entry.id} busy`, title: "Busy" })) })) };
  const last = { data: hidden, theme: themeOf("dark"), now: { ...noon, time: "12:21 PM" }, place: { x: 3, y: -5 } };
  const fresh = screen();
  fresh.draw(last);
  const used = screen();
  used.draw({ place: { x: 8, y: 7 } });
  used.draw({ place: { x: 8, y: 7 } }, { width: 1280, height: 720, pixelRatio: 1 });
  assert.deepEqual([used.canvas.width, used.canvas.height], [1280, 720]);
  used.draw(last);
  assert.ok(same(fresh.canvas, used.canvas));
  const shown = used.words().map(({ text }) => text);
  assert.ok(shown.includes("Busy") && shown.includes("12:21 PM"));
  assert.deepEqual(shown.filter((text) => titles.includes(text) || text === "12:20 PM"), []);
});

for (const [name, first, last] of [
  ["another theme", { theme: themeOf("light"), size: wallScreen }, { theme: themeOf("dark"), size: wallScreen }],
  ["another size", { theme: themeOf("light"), size: wallScreen }, { theme: themeOf("light"), size: { width: 1280, height: 720, pixelRatio: 1 } }],
] as const) {
  test(`with ${name} and nothing else new, all of the still calendar is drawn anew`, () => {
    const [used, fresh] = [screen(first.size), screen(last.size)];
    used.draw({ theme: first.theme }, first.size);
    used.draw({ theme: last.theme }, last.size);
    fresh.draw({ theme: last.theme }, last.size);
    assert.ok(same(used.canvas, fresh.canvas));
  });
}

test("with no time and no date to tell, the still calendar draws neither, and the month as ever", () => {
  const { draw, words } = screen(wallScreen, { wordsAlone: true });
  draw({ now: { ...noon, time: "", date: "" } });
  const shown = words().map(({ text }) => text);
  assert.ok(shown.includes("June 2027") && shown.includes("Dentist"));
  assert.deepEqual(shown.filter((text) => /12:20|Thursday/.test(text)), []);
});

/** June as a page draws it with six events on every date: the first, and a count of the rest. */
const crowded = (rem: number): CalendarData => ({ ...june, place: { ...june.place, rem }, days: june.days.map((day) => day.date === null ? day : {
  ...day, more: 5, events: [{ id: `${day.date}`, title: `E${day.day}`, time: "9:00 AM", allDay: false, from: null, to: null, profiles: [] }],
}) });

for (const [name, size, rem, least] of [
  ["a wall display", wallScreen, 18, 1], ["one that stands upright", { width: 1080, height: 1920, pixelRatio: 1 }, 18, 1], ["a small one", { width: 1280, height: 720, pixelRatio: 1 }, 16, 0.9],
] as const) {
  test(`on ${name}, a month with events on every date has its words ${least === 1 ? "as large as the page's" : "nearly as large as the page's"}, an event and a count of the rest on each date, and all of it on the screen`, () => {
    const { draw, words } = screen(size, { wordsAlone: true });
    draw({ data: crowded(rem), place: { x: 8, y: 7 } });
    const shown = words();
    assert.equal(shown.filter(({ text }) => /^E\d+$/.test(text)).length, 30);
    assert.equal(shown.filter(({ text }) => text === "+5 more").length, 30);
    for (const { text, x, y } of shown) assert.ok(x > 0 && x < size.width && y > 0 && y < size.height, `${text} is at ${x}, ${y}`);
    // The first line under a date's number is 52 px further down, and its letters stand a little higher in it.
    const [number, line] = ["2", size.width > size.height ? "E2" : "+5 more"].map((text) => shown.find((each) => each.text === text && each.x > size.width * 3 / 7) ?? assert.fail(text));
    const scale = (line.y - number.y) / (52 + 0.355 * 1.0625 * rem - 0.36 * 1.75 * rem);
    assert.ok(scale > least - 0.01 && scale < 1.01, `${scale}`);
  });
}

test("a still calendar with room for fewer events of a date than the page draws those that fit, and counts the others with the rest", () => {
  const { draw, words } = screen(wallScreen, { wordsAlone: true });
  // As a page that stands upright draws them.
  const three = { ...june, days: june.days.map((day) => day.day === 8 ? { ...day, more: 2, events: ["One", "Two", "Three"].map((title) => ({ ...june.days[2].events[0], id: title, title })) } : day) };
  draw({ data: three });
  const shown = words().map(({ text }) => text);
  assert.deepEqual(["One", "Two", "Three", "+3 more", "+2 more"].map((text) => shown.filter((each) => each === text).length), [1, 1, 0, 2, 0]);
});

test("a minute has a place of its own on any clock, one before 1970 too", () => {
  for (const minute of [-1, 0, 1, 29_000_000]) {
    const { x, y } = stillPlace(minute);
    assert.ok(Number.isInteger(x) && Number.isInteger(y) && Math.abs(x) <= 8 && Math.abs(y) <= 8);
    assert.notDeepEqual(stillPlace(minute + 1), { x, y });
  }
});

for (const view of otherViews) {
  test(`the still calendar has the ${view} view too: its name, its dates, its entries and its hours, all on the screen, and the time beside its name`, () => {
    const data = views[view];
    for (const size of [wallScreen, { width: 1080, height: 1920, pixelRatio: 1 }]) {
      const { draw, words } = screen(size, { wordsAlone: true });
      for (const place of [{ x: -8, y: -7 }, { x: 8, y: 7 }]) {
        draw({ data, place });
        const shown = words();
        const at = (text: string) => shown.find((each) => each.text === text) ?? assert.fail(`${text} is not on the screen`);
        const [name, time] = [at(data.title), at(noon.time)];
        assert.ok(name.x < time.x - 100, "The time stands on the view's name");
        for (const { heading, events } of data.days) {
          if (view === "agenda" && !shown.some(({ text }) => text === heading)) continue;
          assert.ok(shown.some(({ text }) => heading.startsWith(text)), heading);
          for (const { title } of events) assert.ok(shown.some(({ text }) => text === title || text.endsWith("…") && title.startsWith(text.slice(0, -1))), title);
        }
        for (const label of data.hours?.labels ?? []) at(label);
        for (const { text, x, y } of shown) assert.ok(x > 0 && x < size.width && y > 0 && y < size.height, `${text} is at ${x}, ${y}`);
      }
    }
    // A theme and an entry's words are all that is told by its colours: nobody it is for fills it.
    const [plain, whole] = [screen(), screen()];
    plain.draw({ data: { ...data, days: data.days.map((day) => ({ ...day, events: day.events.map((event) => ({ ...event, profiles: [] })) })) } });
    whole.draw({ data });
    let differ = 0;
    for (let index = 0; index < whole.canvas.pixels.length; index += 4) if (whole.canvas.pixels[index] !== plain.canvas.pixels[index]) differ++;
    assert.ok(differ > 0 && differ / (wallScreen.width * wallScreen.height) < 0.03, `${differ}`);
  });
}

test("the still calendar of a week goes from one side of the screen to the other, however tall it is and however narrow its page has it", () => {
  for (const size of [wallScreen, { width: 1280, height: 720, pixelRatio: 1 }]) for (const width of [1576, 700]) {
    const { draw, words } = screen(size, { wordsAlone: true });
    const { week } = views;
    draw({ data: inWindow(week, { width: 1920 * width / 1576, height: 1080 }) });
    const sizes = words().filter(({ text }) => /^\d+ [AP]M$/.test(text));
    assert.ok(sizes[0].x < size.width * 0.08, `its hours at ${sizes[0].x} of ${size.width}`);
    // The last of seven columns begins at six sevenths.
    const last = words().filter(({ text }) => week.days[6].heading.startsWith(text)).at(-1);
    assert.ok(last && last.x > size.width * 0.82 && last.x < size.width * 0.9, `its last date at ${last?.x} of ${size.width}`);
  }
});
