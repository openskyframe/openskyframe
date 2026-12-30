import assert from "node:assert/strict";
import { test } from "node:test";
import { drawMonthAsWritten, fitClock, fitMonthWeeks, keepBarClear, keepEndRegionsInRoom, keepWeekHeadingsWhole, type MonthDate } from "../src/browser/text-size-fit.ts";
import { fitDateHeadings, type PageElement } from "../src/browser/wall-connection-browser.ts";

// A size change the browser would report, which the test makes happen.
function resizes() {
  const actions: (() => void)[] = [];
  return { whenResized: (action: () => void) => { actions.push(action); }, resize: () => { for (const action of actions) action(); } };
}

test("the page is given the height of a bar that floats over it at once and again each time the bar changes size", () => {
  const toolbar = { height: 158 };
  const properties = new Map<string, string>();
  const { whenResized, resize } = resizes();
  keepBarClear({
    bar: { getBoundingClientRect: () => ({ height: toolbar.height }) },
    page: { style: { setProperty: (name, value) => { properties.set(name, value); } } },
    property: "--toolbar-height",
    whenResized,
  });
  assert.equal(properties.get("--toolbar-height"), "158px");
  toolbar.height = 347.5;
  resize();
  assert.equal(properties.get("--toolbar-height"), "347.5px");
});

test("the top and bottom regions are hidden while the window cannot hold them, the calendar at its least height and the navigation bar as tall as it is drawn, and shown again once it can", () => {
  const attributes = new Map<string, string>();
  // The frame's margins, the calendar's least height and the gap above the bar, and a short top region and its gap:
  // 2 * 24 + 620 + 16 + 100 + 16.
  const sizes = { viewport: 872, bar: 72 };
  const { whenResized, resize } = resizes();
  keepEndRegionsInRoom({
    frame: { setAttribute: (name, value) => { attributes.set(name, value); } },
    bar: { getBoundingClientRect: () => ({ height: sizes.bar }) },
    viewport: () => sizes.viewport, room: () => 800, attribute: "data-end-regions", whenResized,
  });
  assert.equal(attributes.get("data-end-regions"), "shown");

  // The bar wraps onto a second row, 144 px tall, and the window is the same.
  sizes.bar = 144;
  resize();
  assert.equal(attributes.get("data-end-regions"), "hidden");

  sizes.viewport = 943;
  resize();
  assert.equal(attributes.get("data-end-regions"), "hidden");
  sizes.viewport = 944;
  resize();
  assert.equal(attributes.get("data-end-regions"), "shown");
});

test("a page whose top and bottom regions are changed has them fitted again when it says so, and one with neither says nothing of them", () => {
  const attributes = new Map<string, string>();
  let room: number | undefined;
  const { whenResized, resize } = resizes();
  const fit = keepEndRegionsInRoom({
    frame: { setAttribute: (name, value) => { attributes.set(name, value); } },
    bar: { getBoundingClientRect: () => ({ height: 72 }) },
    viewport: () => 872, room: () => room, attribute: "data-end-regions", whenResized,
  });
  resize();
  assert.equal(attributes.size, 0);
  for (const [needed, says] of [[801, "hidden"], [800, "shown"]] as const) {
    room = needed;
    fit();
    assert.equal(attributes.get("data-end-regions"), says);
  }
});

test("a clock shows its time and date while its widget holds both, and its time alone once the widget cannot, until it can again", () => {
  const attributes = new Map<string, string>();
  // The widget's content is the clock's time and date, or its time alone when the clock is marked so.
  const sizes = { height: 192, time: 64, date: 97 };
  const widget = {
    get scrollHeight() { return Math.max(sizes.height, sizes.time + (attributes.get("data-clock-shows") === "time" ? 0 : sizes.date)); },
    get clientHeight() { return sizes.height; },
  };
  const { whenResized, resize } = resizes();
  fitClock({
    clock: { setAttribute: (name, value) => { attributes.set(name, value); } },
    widget, attribute: "data-clock-shows", whenResized,
  });
  assert.equal(attributes.get("data-clock-shows"), "time-and-date");

  sizes.height = 120;
  resize();
  assert.equal(attributes.get("data-clock-shows"), "time");

  sizes.height = 400;
  resize();
  assert.equal(attributes.get("data-clock-shows"), "time-and-date");
});

test("the week view is given the height its tallest date heading needs, with room for a focus outline about it, at once and again each time a heading changes size", () => {
  const headings = [{ height: 72.8 }, { height: 105.2 }, { height: 48 }];
  const properties = new Map<string, string>();
  const { whenResized, resize } = resizes();
  keepWeekHeadingsWhole({
    headings: headings.map((heading) => ({ getBoundingClientRect: () => ({ height: heading.height }) })),
    week: { style: { setProperty: (name, value) => { properties.set(name, value); } } },
    property: "--week-date-heading-needed",
    outline: 6,
    whenResized,
  });
  assert.equal(properties.get("--week-date-heading-needed"), "117.2px");
  headings[1].height = 72.8;
  resize();
  assert.equal(properties.get("--week-date-heading-needed"), "84.8px");
});

test("each drawing of a kept week view watches its date headings with one size observer, and the one before it stops watching", () => {
  // A browser's size observers, each watching until it is disconnected.
  const watching = new Set<object>();
  const browser = {
    ResizeObserver: class {
      constructor(_action: () => void) {}
      observe() { watching.add(this); }
      disconnect() { watching.delete(this); }
    },
  };
  // What holds the kept snapshot: a week view of seven headings, drawn again each time, or no week view at all.
  const drawn = (week: boolean) => ({
    querySelector: (selector: string) => week && selector === ".hours-room:has(> .week-view)" ? {
      style: { setProperty: () => {} },
      querySelectorAll: () => Array.from({ length: 7 }, () => ({ getBoundingClientRect: () => ({ height: 72.8 }) })),
    } : null,
  }) as unknown as PageElement;
  const snapshot = drawn(true);
  for (let drawing = 0; drawing < 3; drawing += 1) fitDateHeadings(browser, snapshot);
  assert.equal(watching.size, 1, "Expected one observer after three drawings of the same week");
  // Another holder keeps its own observer.
  fitDateHeadings(browser, drawn(true));
  assert.equal(watching.size, 2);
  // The same holder drawn with something other than a week view watches nothing.
  const holder = drawn(true);
  fitDateHeadings(browser, holder);
  Object.assign(holder, drawn(false));
  fitDateHeadings(browser, holder);
  assert.equal(watching.size, 2);
});

/**
 * A date of the month laid out as the stylesheet lays it out: its number 48 px tall 8 px under the cell's top, then,
 * 8 px under that, a list of its entries 4 px apart, each of the height given, and its "+N more" 48 px tall, then its
 * meals' list. Every position is worked out from what is hidden when it is asked for.
 */
function laidOutDate(heights: number[], { meals = 0, weekTop = 0 } = {}) {
  const hideable = () => ({ hidden: false, getBoundingClientRect: () => ({ top: 0, bottom: 0 }) });
  const entries = heights.map((height) => ({ ...hideable(), height }));
  const more = { ...hideable(), height: 48 };
  const list = hideable();
  const mealList = { ...hideable(), height: meals };
  const counted: number[] = [];
  function layout() {
    let y = weekTop + 64;
    const placed = new Map<object, { top: number; bottom: number }>();
    if (!list.hidden) {
      const shown = [...entries, more].filter((item) => !item.hidden);
      shown.forEach((item, index) => {
        placed.set(item, { top: y, bottom: y + item.height });
        y += item.height + (index < shown.length - 1 ? 4 : 0);
      });
      placed.set(list, { top: weekTop + 64, bottom: y });
    }
    placed.set(mealList, { top: y, bottom: y + (mealList.hidden ? 0 : meals) });
    return placed;
  }
  for (const item of [...entries, more, list, mealList]) item.getBoundingClientRect = () => layout().get(item) ?? { top: 0, bottom: 0 };
  const date: MonthDate = {
    cell: { getBoundingClientRect: () => ({ top: weekTop, bottom: weekTop }) },
    number: { getBoundingClientRect: () => ({ top: weekTop + 8, bottom: weekTop + 56 }) },
    lists: meals ? [list, mealList] : [list],
    entries, more, count: (hidden) => { counted.push(hidden); },
  };
  return { date, entries, more, counted, drawn: () => entries.filter(({ hidden }) => !hidden).length };
}

test("a month's weeks share the room under its headings, and each date draws as many entries as its week holds and \"+N more\" for the rest", () => {
  const properties = new Map<string, string>();
  const room = { height: 600 };
  // Entries 60 px tall: a week of 120 px holds the number and one entry and no more, or "+N more" alone.
  const one = laidOutDate([60]);
  const two = laidOutDate([60, 60]);
  const six = laidOutDate([60, 60, 60, 60, 60, 60]);
  const { whenResized, resize } = resizes();
  let measuredWithNumbersAlone = true;
  fitMonthWeeks({
    calendar: { style: { setProperty: (name, value) => { properties.set(name, value); } } },
    weeks: 5, dates: [one.date, two.date, six.date], property: "--month-week-height",
    room: () => {
      measuredWithNumbersAlone &&= [one, two, six].every(({ date }) => date.lists.every(({ hidden }) => hidden));
      return room.height;
    },
    whenResized,
  });
  assert.ok(measuredWithNumbersAlone);
  assert.equal(properties.get("--month-week-height"), "120px");
  // 8 + 48 + 8 + 60 + 8 = 132 px for one entry: the week of 120 px holds "+1 more" in its place.
  assert.deepEqual([one.drawn(), two.drawn(), six.drawn()], [0, 0, 0]);
  assert.deepEqual([one.more.hidden, two.more.hidden, six.more.hidden], [false, false, false]);
  assert.deepEqual([one.counted.at(-1), two.counted.at(-1), six.counted.at(-1)], [1, 2, 6]);

  // Weeks of 240 px hold the number and two entries, 196 px, or one entry and "+N more", 184 px, but not two entries
  // and "+N more", 248 px.
  room.height = 1200;
  resize();
  assert.equal(properties.get("--month-week-height"), "240px");
  assert.deepEqual([one.drawn(), two.drawn(), six.drawn()], [1, 2, 1]);
  assert.deepEqual([one.more.hidden, two.more.hidden, six.more.hidden], [true, true, false]);
  assert.deepEqual([one.counted.at(-1), two.counted.at(-1), six.counted.at(-1)], [0, 0, 5]);
});

test("a date's meals take room from its entries", () => {
  const withMeals = laidOutDate([40, 40, 40, 40], { meals: 70 });
  fitMonthWeeks({
    calendar: { style: { setProperty: () => {} } },
    weeks: 6, dates: [withMeals.date], property: "--month-week-height",
    room: () => 6 * 200,
    whenResized: () => {},
  });
  // 64 + 40 + 4 + 48 + 70 + 8 = 234 px is too tall for 200; 64 + 48 + 70 + 8 = 190 px fits.
  assert.equal(withMeals.drawn(), 0);
  assert.equal(withMeals.counted.at(-1), 4);
});

test("a fitted month is drawn again as the server wrote it, as its kept snapshot is: at most three entries, and \"+N more\" for the rest, hidden while it counts none", () => {
  const dates = [laidOutDate([40]), laidOutDate([40, 40, 40]), laidOutDate([40, 40, 40, 40, 40])];
  fitMonthWeeks({
    calendar: { style: { setProperty: () => {} } }, weeks: 1, dates: dates.map(({ date }) => date),
    property: "--month-week-height", room: () => 1000, whenResized: () => {},
  });
  assert.deepEqual(dates.map(({ drawn }) => drawn()), [1, 3, 5]);
  drawMonthAsWritten(dates.map(({ date }) => date));
  assert.deepEqual(dates.map(({ drawn }) => drawn()), [1, 3, 2]);
  assert.deepEqual(dates.map(({ more }) => more.hidden), [true, true, false]);
  assert.deepEqual(dates.map(({ counted }) => counted.at(-1)), [0, 0, 3]);
});

test("where a week's share cannot hold a date's number and its \"+N more\", the month is drawn as the server wrote it, with the weeks' least height", () => {
  const properties = new Map<string, string>([["--month-week-height", "unset"]]);
  const dates = [laidOutDate([60]), laidOutDate([60, 60, 60, 60, 60])];
  // 8 + 48 + 8 + 48 + 8 = 120 px is the least a crowded date needs; the weeks get 100 px each.
  fitMonthWeeks({
    calendar: { style: { setProperty: (name, value) => { properties.set(name, value); } } },
    weeks: 5, dates: dates.map(({ date }) => date), property: "--month-week-height", room: () => 500, whenResized: () => {},
  });
  assert.equal(properties.get("--month-week-height"), "");
  assert.deepEqual(dates.map(({ drawn }) => drawn()), [1, 2]);
  assert.deepEqual(dates.map(({ more }) => more.hidden), [true, false]);
  assert.deepEqual(dates.map(({ counted }) => counted.at(-1)), [0, 3]);
});
