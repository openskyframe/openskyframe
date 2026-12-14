// The layout module's interface: a layout and the registered widget types in, its problems out; a layout and what
// the page was rendered with in, the regions' markup out. Tables, as at the event timing module's interface.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calendarRoom, defaultLayout, layoutPresets, layoutProblems, regionCapacity, regionUnitsUsed, wallRegions, type LayoutDraft, type RegionLayout, type RegionName,
} from "../src/wall-layout.ts";
import { sizes } from "../src/design-tokens.ts";
import { registeredWidgetTypes, type WidgetType } from "../src/wall-widgets.ts";

type DraftRegion = LayoutDraft["regions"][string];

const off = (size: string): DraftRegion => ({ on: false, size, placements: [] });
const on = (size: string, placements: DraftRegion["placements"] = []): DraftRegion => ({ on: true, size, placements });

/** A draft with every region off at its middle size, but for the regions given. */
function draft(regions: Record<string, DraftRegion>): LayoutDraft {
  return { regions: { top: off("medium"), right: off("medium"), bottom: off("medium"), left: off("medium"), ...regions } };
}

const clock = (size = "medium", options: Record<string, string> = {}) => ({ type: "clock", size, options });

// A widget type of another component, standing in for one that is placed once for each list.
const lists: WidgetType = {
  type: "lists", title: "List", fits: { column: { small: 2, medium: 3, large: 4 } }, repeatableBy: "list",
  options: [{ name: "list", label: "Which list", kind: "choice", default: "groceries", values: () => [
    { value: "groceries", label: "Groceries" }, { value: "hardware", label: "Hardware" },
  ] }],
  available: () => true, keptWhileDisconnected: false, examples: [{ state: "ready" }],
  render: ({ options }) => ({ state: "ready", content: `<p>Items on ${options.list}</p>` }),
};
const registry = [...registeredWidgetTypes, lists];

test("a top or bottom region has 12 units, and a side region 8, 7 or fewer for each combination of top and bottom regions and sizes", () => {
  const ends = [undefined, "short", "medium", "tall"] as const;
  // The frame's height less its margins, the navigation bar and its gap is 944 px; each top or bottom region that is
  // on takes its height and a gap. A side region has a unit for each 96 px of what is left plus a 16 px gap.
  const expected: Record<string, number> = {
    "none none": 8, "none short": 7, "none medium": 7, "none tall": 7,
    "short none": 7, "short short": 6, "short medium": 6, "short tall": 6,
    "medium none": 7, "medium short": 6, "medium medium": 6, "medium tall": 5,
    "tall none": 7, "tall short": 6, "tall medium": 5, "tall tall": 5,
  };
  for (const top of ends) {
    for (const bottom of ends) {
      const layout = draft({ top: top ? on(top) : off("tall"), bottom: bottom ? on(bottom) : off("tall") });
      const row = `${top ?? "none"} ${bottom ?? "none"}`;
      for (const side of ["left", "right"] as const) assert.equal(regionCapacity(layout, side), expected[row], `${side} with ${row}`);
      for (const end of ["top", "bottom"] as const) assert.equal(regionCapacity(layout, end), 12, `${end} with ${row}`);
    }
  }
});

test("each refusal is reported with its region and the sentence that says what is wrong", () => {
  const rows: [string, LayoutDraft, { region: string; sentence: string }[]][] = [];

  const overCapacity = draft({
    top: on("tall"), bottom: on("tall"),
    left: on("wide", [clock(), { type: "lists", size: "small", options: {} }, { type: "lists", size: "small", options: { list: "hardware" } }]),
  });
  rows.push(["over capacity", overCapacity, [{
    region: "left",
    sentence: "The left region holds 5 units and its widgets need 6. Removing or shrinking a widget, or turning off a region, will fix it.",
  }]]);
  rows.push(["a type in an orientation it does not declare", draft({ top: on("short", [{ type: "lists", size: "small", options: {} }]) }), [
    { region: "top", sentence: "The List widget cannot be placed in the top region." },
  ]]);
  rows.push(["a type at a size it does not declare there", draft({ top: on("short", [clock("medium")]) }), [
    { region: "top", sentence: "The Clock widget cannot be medium in the top region: it can be small there." },
  ]]);
  rows.push(["a type placed more often than it allows", draft({ right: on("medium", [clock()]), left: on("medium", [clock("small")]) }), [
    { region: "left", sentence: "The Clock widget is placed more than once, the second time in the left region: a layout holds one. Remove one of them." },
  ]]);
  rows.push(["a repeatable type placed twice for one value", draft({
    right: on("medium", [{ type: "lists", size: "small", options: {} }, { type: "lists", size: "small", options: { list: "groceries" } }]),
  }), [
    { region: "right", sentence: "The List widget for “Groceries” is placed more than once, the second time in the right region: a layout holds one for each. Remove one of them." },
  ]]);
  rows.push(["a repeatable type placed twice for one value it does not have", draft({
    right: on("medium", [{ type: "lists", size: "small", options: { list: "packing" } }, { type: "lists", size: "small", options: { list: "packing" } }]),
  }), [
    { region: "right", sentence: "The List widget in the right region cannot have “packing” for Which list: choose groceries or hardware." },
    { region: "right", sentence: "The List widget in the right region cannot have “packing” for Which list: choose groceries or hardware." },
    { region: "right", sentence: "The List widget for “Which list” is placed more than once, the second time in the right region: a layout holds one for each. Remove one of them." },
  ]]);
  rows.push(["an unknown region", { regions: { ...draft({}).regions, middle: on("medium") } }, [
    { region: "middle", sentence: "There is no region named “middle”: the regions are top, right, bottom and left." },
  ]]);
  rows.push(["an unknown region size", draft({ right: on("tall", [clock()]) }), [
    { region: "right", sentence: "The right region has no size named “tall”: choose narrow, medium or wide." },
  ]]);
  rows.push(["an unknown widget size", draft({ right: on("medium", [clock("huge")]) }), [
    { region: "right", sentence: "The Clock widget in the right region has no size named “huge”: choose small, medium or large." },
  ]]);
  rows.push(["an unknown option", draft({ right: on("medium", [clock("medium", { seconds: "on" })]) }), [
    { region: "right", sentence: "The Clock widget in the right region has no option named “seconds”." },
  ]]);
  rows.push(["an unknown option value", draft({ right: on("medium", [clock("medium", { tapReturnsToToday: "maybe" })]) }), [
    { region: "right", sentence: "The Clock widget in the right region cannot have “maybe” for Tap returns to today: choose on or off." },
  ]]);

  for (const [about, layout, problems] of rows) assert.deepEqual(layoutProblems(layout, registry), problems, about);
});

test("a layout that fits has no problems: the default, and every region on at its largest with widgets up to each region's capacity", () => {
  assert.deepEqual(layoutProblems(defaultLayout, registry), []);
  assert.deepEqual(layoutProblems(draft({
    top: on("tall", [clock("small")]), bottom: on("tall"), right: on("wide"),
    left: on("wide", [{ type: "lists", size: "small", options: {} }, { type: "lists", size: "small", options: { list: "hardware" } }]),
  }), registry), []);
});

test("with DESIGN.md §3's values every region on at its largest leaves the calendar 1,200 by 624, and a frame with less room refuses regions that leave the calendar less than its least size", () => {
  const largest = draft({ top: on("tall"), right: on("wide"), bottom: on("tall"), left: on("wide") });
  assert.deepEqual(calendarRoom(largest), { width: 1200, height: 624 });
  assert.deepEqual(layoutProblems(largest, registry), []);

  // A frame of 1,600 by 900, with the same margins, gaps, bar and region sizes, and the same least calendar.
  const smaller = { ...sizes.frame, width: 1600, height: 900 };
  assert.deepEqual(layoutProblems(draft({ right: on("medium") }), registry, smaller), []);
  assert.deepEqual(layoutProblems(draft({ right: on("wide"), left: on("narrow") }), registry, smaller), [{
    region: "calendar", sentence: "The regions that are on leave the calendar 960 by 764 px, less than its least size of 1,120 by 620 px. "
      + "Turning off a region or making one smaller will fix it.",
  }]);
  assert.deepEqual(layoutProblems(draft({ top: on("tall"), bottom: on("short") }), registry, smaller)[0]?.sentence.slice(0, 64),
    "The regions that are on leave the calendar 1,552 by 488 px, less");
});

test("a placement whose type is not registered is no problem and takes no units", () => {
  const layout = draft({ right: on("medium", [{ type: "chores", size: "large", options: { anything: "at all" } }, clock()]) });

  assert.deepEqual(layoutProblems(layout, registeredWidgetTypes), []);
});

const page = { householdTimezone: "America/Chicago", now: Date.UTC(2027, 5, 10, 17), canEdit: false, returnTo: "/wall/calendar?month=2027-06" };

function regionsOf(regions: Partial<Record<RegionName, RegionLayout>>) {
  return { regions: { ...defaultLayout.regions, right: { on: false, size: "medium", placements: [] }, ...regions } as Record<RegionName, RegionLayout> };
}

test("a placement whose type is not registered is rendered as nothing, and the widgets around it are rendered", () => {
  const regions = wallRegions(regionsOf({
    right: { on: true, size: "medium", placements: [{ type: "chores", size: "medium", options: {} }, { type: "clock", size: "small", options: {} }] },
  }), registeredWidgetTypes, page);

  assert.deepEqual(Object.keys(regions), ["right"]);
  assert.deepEqual(Array.from(regions.right?.matchAll(/data-widget="([^"]+)"/g) ?? [], ([, type]) => type), ["clock"]);
});

test("a widget whose rendering throws is shown in its error state with visible text, the widgets beside it are rendered, and the failure is logged with its type only", () => {
  const broken: WidgetType = {
    ...lists, type: "broken", title: "Broken", repeatableBy: undefined, options: [],
    render: () => { throw new Error("Secret household content"); },
  };
  const logged: unknown[] = [];

  const regions = wallRegions(regionsOf({
    left: { on: true, size: "wide", placements: [{ type: "broken", size: "small", options: {} }, { type: "clock", size: "medium", options: {} }] },
  }), [...registeredWidgetTypes, broken], page, (entry) => logged.push(entry));

  const left = regions.left ?? "";
  assert.match(left, /<section class="widget" data-widget="broken"[^>]* data-widget-units="2" data-widget-state="error"[^>]*><p class="widget-title"[^>]*>Broken<\/p><p class="widget-error">Broken could not be shown\.<\/p><\/section>/);
  assert.match(left, /data-widget="clock"[^>]*data-widget-state="ready"/);
  assert.deepEqual(logged, [{ step: "widget", outcome: "failed", type: "broken" }]);
  assert.doesNotMatch(JSON.stringify(logged), /Secret/);
});

test("a region's size and a widget's units are names in the markup, with no style attribute", () => {
  const regions = wallRegions(regionsOf({
    top: { on: true, size: "tall", placements: [{ type: "clock", size: "small", options: {} }] },
  }), registeredWidgetTypes, page);

  assert.match(regions.top ?? "", /^<aside class="region" data-region="top" data-region-size="tall" aria-label="Top region"><section class="widget" data-widget="clock" data-widget-kept data-widget-units="2"/);
  assert.doesNotMatch(regions.top ?? "", /style=/);
});

test("a layout placing the agenda in the top or the bottom region is refused, naming the widget and the region", () => {
  const rows: [string, LayoutDraft, { region: string; sentence: string }[]][] = [];
  for (const region of ["top", "bottom"]) {
    for (const size of ["small", "medium", "large"]) {
      rows.push([`${region} ${size}`, draft({ [region]: on("tall", [{ type: "agenda", size, options: {} }]) }), [
        { region, sentence: `The Today widget cannot be placed in the ${region} region.` },
      ]]);
    }
  }

  for (const [about, layout, problems] of rows) assert.deepEqual(layoutProblems(layout, registeredWidgetTypes), problems, about);
});

test("the default layout, the clock small, Up next medium and the agenda medium in a medium right region, is valid and uses 7 of the region's 8 units", () => {
  assert.deepEqual(defaultLayout.regions.right, {
    on: true, size: "medium", placements: [
      { type: "clock", size: "small", options: {} }, { type: "upcoming", size: "medium", options: {} }, { type: "agenda", size: "medium", options: {} },
    ],
  });
  assert.deepEqual(layoutProblems(defaultLayout, registeredWidgetTypes), []);
  assert.equal(regionUnitsUsed(defaultLayout, "right", registeredWidgetTypes), 7);
  assert.equal(regionCapacity(defaultLayout, "right"), 8);
});

test("each of the three layout presets is a valid layout with the regions, sizes and widgets the spec lists, and “Right rail” is the default's", () => {
  const rows: [string, string, Record<string, { size: string; widgets: string[]; used: number; capacity: number }>][] = [
    ["right-rail", "Right rail", { right: { size: "medium", widgets: ["clock small", "upcoming medium", "agenda medium"], used: 7, capacity: 8 } }],
    ["top-strip", "Top strip", { top: { size: "medium", widgets: ["clock small", "upcoming medium"], used: 6, capacity: 12 } }],
    ["left-agenda", "Left agenda", { left: { size: "wide", widgets: ["clock medium", "agenda large"], used: 7, capacity: 8 } }],
  ];
  assert.deepEqual(layoutPresets.map(({ name, label }) => [name, label]), rows.map(([name, label]) => [name, label]));

  for (const [name, label, expected] of rows) {
    const preset = layoutPresets.find((each) => each.name === name);
    assert.ok(preset, name);
    const layout = { regions: preset.regions };
    const shown = Object.fromEntries((["top", "right", "bottom", "left"] as const).filter((region) => preset.regions[region].on).map((region) => {
      const { size, placements } = preset.regions[region];
      return [region, {
        size, widgets: placements.map(({ type, size: widgetSize }) => `${type} ${widgetSize}`),
        used: regionUnitsUsed(layout, region, registeredWidgetTypes), capacity: regionCapacity(layout, region),
      }];
    }));
    assert.deepEqual(shown, expected, label);
    assert.deepEqual(layoutProblems(layout, registeredWidgetTypes), [], label);
  }
  assert.deepEqual(layoutPresets[0].regions, defaultLayout.regions);
});

test("an option whose values come from a component's data is checked against the values the component has when the layout is checked, as at Save", () => {
  let current = [{ value: "groceries", label: "Groceries" }, { value: "hardware", label: "Hardware" }];
  const changing: WidgetType = { ...lists, options: [{ ...lists.options[0], values: () => current }] };
  const layout = draft({ right: on("medium", [{ type: "lists", size: "small", options: { list: "hardware" } }]) });
  const rows: [string, typeof current, { region: string; sentence: string }[]][] = [
    ["the list is among the component's lists", current, []],
    ["the list was removed since the draft was made", [{ value: "groceries", label: "Groceries" }], [
      { region: "right", sentence: "The List widget in the right region cannot have “hardware” for Which list: choose groceries." },
    ]],
    ["a list was added and the list is back", [{ value: "groceries", label: "Groceries" }, { value: "garden", label: "Garden" }, { value: "hardware", label: "Hardware" }], []],
  ];

  for (const [about, values, problems] of rows) {
    current = values;
    assert.deepEqual(layoutProblems(layout, [...registeredWidgetTypes, changing]), problems, about);
  }
});
