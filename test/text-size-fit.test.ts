import assert from "node:assert/strict";
import { test } from "node:test";
import { fitClock, keepToolbarClear, keepWeekHeadingsWhole } from "../src/browser/text-size-fit.ts";

// A size change the browser would report, which the test makes happen.
function resizes() {
  const actions: (() => void)[] = [];
  return { whenResized: (action: () => void) => { actions.push(action); }, resize: () => { for (const action of actions) action(); } };
}

test("the centre is given its toolbar's height at once and again each time the toolbar changes size", () => {
  const toolbar = { height: 158 };
  const properties = new Map<string, string>();
  const { whenResized, resize } = resizes();
  keepToolbarClear({
    toolbar: { getBoundingClientRect: () => ({ height: toolbar.height }) },
    centre: { style: { setProperty: (name, value) => { properties.set(name, value); } } },
    property: "--toolbar-height",
    whenResized,
  });
  assert.equal(properties.get("--toolbar-height"), "158px");
  toolbar.height = 347.5;
  resize();
  assert.equal(properties.get("--toolbar-height"), "347.5px");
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
