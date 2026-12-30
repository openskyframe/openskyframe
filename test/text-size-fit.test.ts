import assert from "node:assert/strict";
import { test } from "node:test";
import type { MonthText } from "../src/browser/wall-markup.ts";
import { drawMonthAsWritten, fitClock, fitMonthWeeks, fitWeeks, markRowEnds, monthSpacing, keepBarClear, keepEndRegionsInRoom, keepWeekHeadingsWhole, type MonthDate } from "../src/browser/text-size-fit.ts";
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

/** A month's calendar as its fitting writes on it: its properties and its attributes, by name. */
function monthCalendar() {
  const written = new Map<string, string>();
  return {
    written,
    calendar: {
      style: { setProperty(name: string, value: string) { if (value) written.set(name, value); else written.delete(name); } },
      setAttribute(name: string, value: string) { written.set(name, value); },
      removeAttribute(name: string) { written.delete(name); },
    },
  };
}

/**
 * A date of the month laid out as the stylesheet lays it out: its number 48 px tall under the month's spacing, 8 px,
 * then its entries and its meals half of that apart, and its "+N more" 48 px tall over them, or beside the number where
 * the calendar says so. A meal is as tall as given for text of the usual size, small text, and an entry of one line.
 * Every position is worked out from what is hidden when it is asked for.
 */
function laidOutDate(heights: number[], { meals = [], weekTop = 0, written = new Map() }: { meals?: [number, number, number][]; weekTop?: number; written?: Map<string, string> } = {}) {
  let size: MonthText = "usual";
  const line = (height: () => number) => ({ hidden: false, height, getBoundingClientRect: () => ({ top: 0, bottom: 0 }) });
  const entries = heights.map((height) => line(() => height));
  const mealLines = meals.map(([usual, small, oneLine]) => line(() => ({ usual, small, "one-line": oneLine })[size]));
  const more = line(() => 48);
  const [list, mealList] = [line(() => 0), line(() => 0)];
  const counted: [entries: number, meals: number][] = [];
  const space = () => parseFloat(written.get("--month-space") ?? "8");
  const number = () => ({ top: weekTop + space(), bottom: weekTop + space() + parseFloat(written.get("--month-row") ?? "48") });
  function layout() {
    const placed = new Map<object, { top: number; bottom: number }>();
    const beside = ["beside", "close", "numbers"].includes(written.get("data-month-room") ?? "");
    let y = number().bottom;
    if (beside) placed.set(more, number());
    for (const item of [...beside ? [] : [more], ...entries, ...mealLines]) {
      if (item.hidden || (mealLines.includes(item) ? mealList : list).hidden) continue;
      y += space() / 2;
      placed.set(item, { top: y, bottom: y + item.height() });
      y += item.height();
    }
    return placed;
  }
  for (const item of [...entries, ...mealLines, more]) item.getBoundingClientRect = () => layout().get(item) ?? { top: 0, bottom: 0 };
  const date: MonthDate = {
    cell: { getBoundingClientRect: () => ({ top: weekTop, bottom: weekTop }) },
    number: { getBoundingClientRect: number },
    lists: [list, mealList],
    entries, meals: mealLines, more, count: (events, meals) => { counted.push([events, meals]); }, text: (to) => { size = to; },
  };
  const shown = (lines: { hidden: boolean }[]) => lines.filter(({ hidden }) => !hidden).length;
  return { date, more, counted, drawn: () => shown(entries), drawnMeals: () => shown(mealLines), size: () => size };
}

test("a month's weeks share the room under its headings, and each date draws as many entries as its week holds and \"+N more\" for the rest", () => {
  const { calendar, written } = monthCalendar();
  const room = { height: 600 };
  // Entries 60 px tall: a week of 120 px holds the number and "+N more" alone.
  const one = laidOutDate([60]);
  const two = laidOutDate([60, 60]);
  const six = laidOutDate([60, 60, 60, 60, 60, 60]);
  const { whenResized, resize } = resizes();
  let measuredWithNumbersAlone = true;
  fitMonthWeeks({
    calendar, weeks: 5, dates: [one.date, two.date, six.date], property: "--month-week-height", neverScrolls: () => false,
    room: () => {
      measuredWithNumbersAlone &&= [one, two, six].every(({ date }) => date.lists.every(({ hidden }) => hidden));
      return room.height;
    },
    whenResized,
  });
  assert.ok(measuredWithNumbersAlone);
  assert.equal(written.get("--month-week-height"), "120px");
  // 8 + 48 + 4 + 60 + 8 = 128 px for one entry: the week of 120 px holds "+1 more" in its place.
  assert.deepEqual([one.drawn(), two.drawn(), six.drawn()], [0, 0, 0]);
  assert.deepEqual([one.more.hidden, two.more.hidden, six.more.hidden], [false, false, false]);
  assert.deepEqual([one.counted.at(-1), two.counted.at(-1), six.counted.at(-1)], [[1, 0], [2, 0], [6, 0]]);

  // Weeks of 240 px hold the number and two entries, 192 px, or one entry and "+N more", 180 px, but not two entries
  // and "+N more", 244 px.
  room.height = 1200;
  resize();
  assert.equal(written.get("--month-week-height"), "240px");
  assert.deepEqual([one.drawn(), two.drawn(), six.drawn()], [1, 2, 1]);
  assert.deepEqual([one.more.hidden, two.more.hidden, six.more.hidden], [true, true, false]);
  assert.deepEqual([one.counted.at(-1), two.counted.at(-1), six.counted.at(-1)], [[0, 0], [0, 0], [5, 0]]);
});

test("a date with meals has smaller text before it hides a line, then each meal on one line, and hides its meals before any entry, while a date with entries alone keeps its text", () => {
  // A meal of 56 px, 50 with small text, and 48 on one line.
  const meal: [number, number, number] = [56, 50, 48];
  const fitted = (week: number, entries: number, meals: number) => {
    const { calendar, written } = monthCalendar();
    const date = laidOutDate(Array(entries).fill(48), { meals: Array(meals).fill(meal), written });
    fitMonthWeeks({ calendar, weeks: 1, dates: [date.date], room: () => week, neverScrolls: () => true, property: "--month-week-height", whenResized: () => {} });
    assert.equal(written.get("--month-week-height"), `${week}px`);
    return [date.drawn(), date.drawnMeals(), date.size(), date.more.hidden ? null : date.counted.at(-1)];
  };
  // 64 px of number and padding, 52 an entry, and 60, 54 or 52 a meal.
  assert.deepEqual(fitted(288, 2, 2), [2, 2, "usual", null]);
  assert.deepEqual(fitted(287, 2, 2), [2, 2, "small", null]);
  assert.deepEqual(fitted(276, 2, 2), [2, 2, "small", null]);
  assert.deepEqual(fitted(275, 2, 2), [2, 2, "one-line", null]);
  assert.deepEqual(fitted(272, 2, 2), [2, 2, "one-line", null]);
  // "+1 more" takes the row of a line in a narrow calendar, and stands beside the number in weeks too low for that.
  assert.deepEqual(fitted(271, 2, 2), [2, 0, "one-line", [0, 2]]);
  assert.deepEqual(fitted(167, 2, 2), [1, 0, "one-line", [1, 2]]);
  assert.deepEqual(fitted(117, 2, 2), [1, 0, "one-line", [1, 2]]);
  assert.deepEqual(fitted(117, 0, 4), [0, 1, "one-line", [0, 3]]);
  assert.deepEqual(fitted(80, 2, 2), [0, 0, "one-line", [2, 2]]);
  assert.deepEqual(fitted(117, 3, 0), [1, 0, "usual", [2, 0]]);
});

test("on a wall display the dates of a month are laid out as closely as the height of a week asks for, down to a number of 46 px", () => {
  const spacing = (week: number) => {
    const laid = monthSpacing(week);
    return laid && [laid.spacing, laid.space, laid.row];
  };
  // A number, "+N more" and one line each on a row of its own need 168 px, 1 px between the weeks,
  // and 0.05 px for the browser's rounding.
  assert.deepEqual(spacing(169.1), ["roomy", 8, 48]);
  assert.deepEqual(spacing(168.9), ["beside", 8, 48]);
  assert.deepEqual(spacing(117.1), ["beside", 8, 48]);
  assert.deepEqual(spacing(107), ["close", 3.98, 48]);
  assert.deepEqual(spacing(97.06), ["close", 0, 48]);
  assert.deepEqual(spacing(97), ["numbers", 8, 48]);
  assert.deepEqual(spacing(57), ["numbers", 3.97, 48]);
  assert.deepEqual(spacing(49.06), ["numbers", 0, 48]);
  assert.deepEqual(spacing(47.5), ["numbers", 0, 46.45]);
  assert.deepEqual(spacing(47.06), ["numbers", 0, 46.01]);
  assert.equal(spacing(47), undefined);
});

test("the least a number may be is told only to a wall display: elsewhere a month whose weeks are too low scrolls, laid out as the stylesheet has it", () => {
  for (const [neverScrolls, week] of [[true, 80], [false, undefined]] as const) {
    const { calendar, written } = monthCalendar();
    const date = laidOutDate([48, 48, 48, 48], { meals: [[56, 50, 48]], written });
    fitMonthWeeks({ calendar, weeks: 5, dates: [date.date], room: () => 400, neverScrolls: () => neverScrolls, property: "--month-week-height", whenResized: () => {} });
    assert.equal(written.get("--month-week-height"), week && `${week}px`);
    assert.equal(written.get("data-month-room"), neverScrolls ? "numbers" : undefined);
    // As the server wrote it: two of four entries, and every meal.
    assert.deepEqual([date.drawn(), date.drawnMeals(), date.size(), date.counted.at(-1)], neverScrolls ? [0, 0, "one-line", [4, 1]] : [2, 1, "usual", [2, 0]]);
  }
});

test("a fitted month is drawn again as the server wrote it, as its kept snapshot is: at most three entries, and \"+N more\" for the rest, hidden while it counts none", () => {
  const dates = [laidOutDate([40]), laidOutDate([40, 40, 40]), laidOutDate([40, 40, 40, 40, 40])];
  fitMonthWeeks({
    calendar: monthCalendar().calendar, weeks: 1, dates: dates.map(({ date }) => date),
    property: "--month-week-height", room: () => 1000, neverScrolls: () => false, whenResized: () => {},
  });
  assert.deepEqual(dates.map(({ drawn }) => drawn()), [1, 3, 5]);
  drawMonthAsWritten(dates.map(({ date }) => date));
  assert.deepEqual(dates.map(({ drawn }) => drawn()), [1, 3, 2]);
  assert.deepEqual(dates.map(({ more }) => more.hidden), [true, true, false]);
  assert.deepEqual(dates.map(({ counted }) => counted.at(-1)), [[0, 0], [0, 0], [3, 0]]);
});

test("where a week's share cannot hold a date's number and its \"+N more\", the month is drawn as the server wrote it, with the weeks' least height", () => {
  const { calendar, written } = monthCalendar();
  written.set("--month-week-height", "unset");
  const dates = [laidOutDate([60]), laidOutDate([60, 60, 60, 60, 60])];
  // 8 + 48 + 4 + 48 + 8 = 116 px is the least a crowded date needs; the weeks get 100 px each.
  fitMonthWeeks({
    calendar, weeks: 5, dates: dates.map(({ date }) => date), property: "--month-week-height", room: () => 500, neverScrolls: () => false, whenResized: () => {},
  });
  assert.equal(written.get("--month-week-height"), undefined);
  assert.deepEqual(dates.map(({ drawn }) => drawn()), [1, 2]);
  assert.deepEqual(dates.map(({ more }) => more.hidden), [true, false]);
  assert.deepEqual(dates.map(({ counted }) => counted.at(-1)), [[0, 0], [3, 0]]);
});

test("a date is measured by the last line it draws of its entries and of its meals, so that a crowded one takes no more calls a round than another", () => {
  const measured = (entries: number) => {
    const { calendar, written } = monthCalendar();
    const { date } = laidOutDate(Array(entries).fill(48), { meals: [[56, 50, 48]], written });
    let calls = 0;
    let rounds = 0;
    const counted = <Part extends { getBoundingClientRect(): unknown }>(part: Part) => {
      const measure = part.getBoundingClientRect.bind(part);
      part.getBoundingClientRect = () => { calls++; return measure(); };
      return part;
    };
    const cell = date.cell.getBoundingClientRect.bind(date.cell);
    date.cell.getBoundingClientRect = () => { rounds++; return cell(); };
    for (const part of [date.number, ...date.entries, ...date.meals, date.more!]) counted(part);
    fitMonthWeeks({ calendar, weeks: 1, dates: [date], room: () => 288, neverScrolls: () => true, property: "--month-week-height", whenResized: () => {} });
    return { calls, rounds };
  };
  for (const entries of [6, 30]) {
    const { calls, rounds } = measured(entries);
    assert.ok(calls <= 5 * rounds, `${calls} calls in ${rounds} rounds with ${entries} entries`);
  }
});

test("where the month has too little room for its weeks on a wall display, the profile filter is one row, which is found out before any date is measured, and otherwise it stays as it is", () => {
  // Five weeks of 47.06 px take 235.3 px. A second row of the filter takes 68 px.
  for (const [neverScrolls, room, oneRow, week] of [
    [true, 300, false, 60], [true, 230, true, 59.6], [true, 100, false, undefined], [false, 230, false, undefined],
  ] as const) {
    const { calendar, written } = monthCalendar();
    const date = laidOutDate([48, 48], { written });
    let rooms = 0;
    fitMonthWeeks({
      calendar, weeks: 5, dates: [date.date], neverScrolls: () => neverScrolls, property: "--month-week-height", whenResized: () => {},
      room: () => {
        assert.equal(date.counted.length, 0);
        rooms++;
        return room + (written.get("data-filter-row") === "one" ? 68 : 0);
      },
    });
    assert.equal(written.get("data-filter-row"), oneRow ? "one" : undefined, `${room} px`);
    assert.equal(written.get("--month-week-height"), week && `${week}px`);
    assert.equal(rooms, neverScrolls && room < 235 ? 2 : 1);
  }
});

test("a row that scrolls sideways is marked with the ends it goes on past, as it is scrolled and as it changes size", () => {
  const marks = new Map<string, string>();
  const row = {
    scrollLeft: 0, scrollWidth: 900, clientWidth: 400,
    setAttribute: (name: string, value: string) => { marks.set(name, value); }, removeAttribute: (name: string) => { marks.delete(name); },
  };
  let scrolled = () => {};
  const { whenResized, resize } = resizes();
  markRowEnds({ row, whenScrolled: (action) => { scrolled = action; }, whenResized });
  const goesOn = () => marks.get("data-goes-on");
  assert.equal(goesOn(), "after");
  row.scrollLeft = 200;
  scrolled();
  assert.equal(goesOn(), "before after");
  row.scrollLeft = 499.4;
  scrolled();
  assert.equal(goesOn(), "before");
  Object.assign(row, { scrollLeft: 0, clientWidth: 900 });
  resize();
  assert.equal(goesOn(), undefined);
});

test("a date with a hundred and fifty events is measured in a few rounds, and draws what it would if they were taken away one by one", () => {
  const meal: [number, number, number] = [56, 50, 48];
  for (const week of [47.1, 80, 107, 122, 161, 288, 420]) for (const [entries, meals] of [[151, 0], [149, 4], [2, 40], [3, 1], [0, 0]]) {
    const { calendar, written } = monthCalendar();
    const { date, drawn, drawnMeals, counted, more, size } = laidOutDate(Array(entries).fill(48), { meals: Array(meals).fill(meal), written });
    let rounds = 0;
    const cell = date.cell.getBoundingClientRect.bind(date.cell);
    date.cell.getBoundingClientRect = () => { rounds++; return cell(); };
    fitMonthWeeks({ calendar, weeks: 1, dates: [date], room: () => week, neverScrolls: () => true, property: "--month-week-height", whenResized: () => {} });
    const label = `${entries} events and ${meals} meals in ${week} px`;
    assert.ok(rounds <= 10, `${rounds} rounds for ${label}`);
    const found = [drawn(), drawnMeals(), size(), more.hidden, counted.at(-1)];

    // Every number of lines, from all of them down, until one fits: each step as the month takes it.
    const lines = entries + meals;
    if (!lines) continue;
    const top = lines + (meals ? 2 : 0);
    const steps = drawn() + drawnMeals() + (found[3] && meals ? size() === "usual" ? 2 : size() === "small" ? 1 : 0 : 0);
    if (steps < top) {
      // One step more does not fit: it is drawn as the month would draw it, and measured.
      const all = [...date.entries, ...date.meals];
      all.forEach((line, index) => { line.hidden = index >= steps + 1; });
      date.text(!meals || steps + 1 === lines + 2 ? "usual" : steps + 1 === lines + 1 ? "small" : "one-line");
      date.more!.hidden = steps + 1 >= lines;
      const from = date.cell.getBoundingClientRect().top;
      const lowest = Math.max(...[date.number, ...all, date.more!].filter((part) => !("hidden" in part && part.hidden)).map((part) => part.getBoundingClientRect().bottom));
      assert.ok(lowest + date.number.getBoundingClientRect().top - 2 * from > week, `${label}: ${JSON.stringify(found)}, but one more fits`);
    }
  }
});

test("weeks that are fitted from the most that a date can draw are as they are when fitted from all it has", () => {
  const counts = [0, 1, 2, 3, 5, 9, 151];
  for (let room = 40; room < 900; room += 7) for (const line of [48, 52, 61]) {
    const fitted = (most?: (date: number, week: number) => number) => {
      const drawn = [...counts];
      const week = fitWeeks({
        room, weeks: 1, counts, most, draw: (at, entries) => { drawn[at] = entries; },
        needs: (at) => 60 + line * (drawn[at] + Number(drawn[at] < counts[at])),
      });
      return { week, drawn };
    };
    assert.deepEqual(fitted((at, week) => Math.floor(week / 48)), fitted(), `${room} px, lines of ${line} px`);
  }
});
