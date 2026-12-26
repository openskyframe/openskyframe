import assert from "node:assert/strict";
import { test } from "node:test";
import { fitClock, keepBarClear, keepEndRegionsInRoom, keepWeekHeadingsWhole } from "../src/browser/text-size-fit.ts";
import { fitWeekHeadings, type PageElement } from "../src/browser/wall-connection-browser.ts";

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
    querySelector: (selector: string) => week && selector === ".week-view" ? {
      style: { setProperty: () => {} },
      querySelectorAll: () => Array.from({ length: 7 }, () => ({ getBoundingClientRect: () => ({ height: 72.8 }) })),
    } : null,
  }) as unknown as PageElement;
  const snapshot = drawn(true);
  for (let drawing = 0; drawing < 3; drawing += 1) fitWeekHeadings(browser, snapshot);
  assert.equal(watching.size, 1, "Expected one observer after three drawings of the same week");
  // Another holder keeps its own observer.
  fitWeekHeadings(browser, drawn(true));
  assert.equal(watching.size, 2);
  // The same holder drawn with something other than a week view watches nothing.
  const holder = drawn(true);
  fitWeekHeadings(browser, holder);
  Object.assign(holder, drawn(false));
  fitWeekHeadings(browser, holder);
  assert.equal(watching.size, 2);
});
