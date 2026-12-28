// The conformance check of the widget contract: every registered widget type, in every orientation and size it
// declares, in every state its examples bring out and in the frame's error state, rendered on the calendar page. A
// component's widget passes through it by being registered (`registeredWidgetTypes`, src/wall-widgets.ts), or, when
// it reads its component's data, by an instance here that reads data of its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { calendarViewPage } from "../src/calendar-view.ts";
import { mealSlotNames } from "../src/meal-plan.ts";
import { mealsWidget } from "../src/meals-widget.ts";
import { monthPeriod } from "../src/month-view.ts";
import { calendarDestination, navigationBar } from "../src/navigation-bar.ts";
import { defaultLayout, wallRegions, type RegionLayout, type RegionName } from "../src/wall-layout.ts";
import { listsWidget, type ListsWidgetSource } from "../src/lists-widget.ts";
import { choresWidget } from "../src/chores-widget.ts";
import type { ChoreOccurrence } from "../src/chores.ts";
import { registeredWidgetTypes, widgetSizes, type Orientation, type WidgetExample, type WidgetSize, type WidgetType } from "../src/wall-widgets.ts";

const timezone = "America/Chicago";
const now = Date.UTC(2027, 5, 10, 17);
const regionFor: Record<Orientation, RegionName> = { column: "right", row: "top" };

/** The calendar page of an empty month with one region on, holding one widget of the type at the size given. */
function pageWith(type: WidgetType, orientation: Orientation, size: WidgetSize, options: Readonly<Record<string, string>>, calendar?: WidgetExample["calendar"]) {
  const region = regionFor[orientation];
  const regions: Record<RegionName, RegionLayout> = { ...defaultLayout.regions, right: { on: false, size: "medium", placements: [] } };
  regions[region] = { on: true, size: orientation === "column" ? "wide" : "tall", placements: [{ type: type.type, size, options }] };
  const layout = { ...defaultLayout, regions };
  const rendered = wallRegions(layout, [type], { householdTimezone: timezone, now, canEdit: false, returnTo: "/wall/calendar?month=2027-06",
    calendarOf: () => calendar?.(now) ?? { canEdit: false, events: [] },
  });
  const page = calendarViewPage({ kind: "month", date: "2027-06-01" }, monthPeriod("2027-06", timezone), "2027-06-10", { canEdit: false, events: [] }, { now, householdTimezone: timezone }, undefined, {
    layout, regions: rendered, navigation: navigationBar([], calendarDestination.name, layout.navigation, undefined, { canEdit: false }),
  });
  return { page, region: rendered[region] ?? "" };
}

const textOf = (markup: string) => markup.replace(/<[^>]*\shidden[^>]*><\/[a-z]+>/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

/**
 * The accessible names of the page's landmarks and of its links and buttons, by kind. An entry marked not shown is
 * hidden, and so has none: the agenda keeps tomorrow's occurrence of a daily series, named as today's is, for the
 * clock to show once today's has ended.
 */
function accessibleNames(markup: string) {
  const page = markup.replace(/<li [^>]*\shidden[^>]*>[\s\S]*?<\/li>/g, "");
  const headings = new Map(Array.from(page.matchAll(/<(?:h\d|p class="widget-title") id="([^"]+)">([\s\S]*?)<\/(?:h\d|p)>/g), ([, id, text]) => [id, textOf(text)]));
  const landmarks = Array.from(page.matchAll(/<(aside|nav|section)\b([^>]*)>/g), ([, , attributes]) =>
    attributes.match(/aria-label="([^"]*)"/)?.[1] ?? headings.get(attributes.match(/aria-labelledby="([^"]*)"/)?.[1] ?? "") ?? "").filter(Boolean);
  const controls = Array.from(page.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/g), ([, , attributes, content]) =>
    attributes.match(/aria-label="([^"]*)"/)?.[1] ?? textOf(content));
  return { landmarks, controls };
}

/** The meals widget, reading meals of its own: every slot of the date filled, and none. */
const everySlot = mealsWidget({ filledSlots: (date) => mealSlotNames.map((name) => ({ date, name, entry: `A meal for ${name}` })) }, [{ state: "ready" }]);
const noSlot = mealsWidget({ filledSlots: () => [] }, [{ state: "empty" }]);

/** The lists widget, reading lists of its own: one with more unchecked items than any size shows, one with none, one with every item checked. */
const listsFixture: ListsWidgetSource = (() => {
  const items = (texts: string[], checkedAt?: number) => texts.map((text, index) => ({ id: `item-${text}-${index}`, text, ...(checkedAt ? { checkedAt } : {}) }));
  const lists = [
    { id: "groceries", name: "Groceries", revision: "1", unchecked: items(["Milk", "Bread", "Eggs", "Apples", "Rice", "Tea", "Oats", "Pears", "Jam"]), checked: [] },
    { id: "packing", name: "Packing", revision: "1", unchecked: [], checked: [] },
    { id: "done", name: "Done", revision: "1", unchecked: [], checked: items(["Milk"], now) },
  ];
  return {
    lists: () => lists.map(({ id, name, unchecked }) => ({ id, name, uncheckedCount: unchecked.length })),
    find: (id) => lists.find((list) => list.id === id),
  };
})();

/**
 * The chores widget, reading chores of its own on June 10, 2027: more open occurrences of one profile and of the
 * household than any size lists, one of them overdue and one completed, two of the same title for two profiles; and
 * none at all.
 */
const choreProfiles = [{ id: "teen", name: "Teen" }, { id: "parent", name: "Parent" }];
const choreOccurrences: readonly ChoreOccurrence[] = [
  ...["Feed the cat", "Take the bins out", "Sweep the porch", "Water the plants", "Dust", "Fold laundry", "Wash up"].map((title, index) => ({
    definition: `chore-${index}`, title, notes: "", date: "2027-06-10", assignee: { kind: "household" } as const,
  })),
  { definition: "bed-teen", title: "Make the bed", notes: "", date: "2027-06-10", assignee: { kind: "profile", id: "teen", name: "Teen" } },
  { definition: "bed-parent", title: "Make the bed", notes: "", date: "2027-06-10", assignee: { kind: "profile", id: "parent", name: "Parent" }, completedAt: now },
  { definition: "bed-teen", title: "Make the bed", notes: "", date: "2027-06-08", assignee: { kind: "profile", id: "teen", name: "Teen" } },
];
const everyChore = choresWidget({ profiles: () => choreProfiles, shown: () => choreOccurrences }, [
  { state: "ready" }, { state: "ready", options: { shows: "household" } }, { state: "ready", options: { shows: "teen" } },
  { state: "ready", options: { shows: "parent" } }, { state: "empty", options: { shows: "deleted" } },
]);
const noChore = choresWidget({ profiles: () => [], shown: () => [] }, [{ state: "empty" }]);

const conformed: readonly (readonly [string, WidgetType])[] = [
  ...registeredWidgetTypes.map((type) => [type.title, type] as const),
  ["Meals today", everySlot], ["Meals today with nothing planned", noSlot],
  ["Shared list", listsWidget(listsFixture, [
    { state: "ready", options: { list: "groceries" } },
    { state: "empty", options: { list: "packing" } },
    { state: "empty", options: { list: "done" } },
    { state: "empty", options: { list: "deleted" } },
  ])],
  ["Chores", everyChore], ["Chores with no chores today", noChore],
];

for (const [subject, type] of conformed) {
  test(`the ${subject} widget has its title, visible text and accessible names unique on the page, in every orientation, size and state`, () => {
    let checked = 0;
    for (const orientation of ["column", "row"] as const) {
      for (const size of widgetSizes) {
        if (type.fits[orientation]?.[size] === undefined) continue;
        const thrown: WidgetType = { ...type, render: () => { throw new Error("rendering failed"); } };
        for (const [example, subject] of [...type.examples.map((example) => [example, type] as const), [{ state: "error" as const }, thrown] as const]) {
          const about = `${orientation} ${size} ${example.state} ${JSON.stringify(example.options ?? {})}`;
          const { page, region } = pageWith(subject, orientation, size, example.options ?? {}, "calendar" in example ? example.calendar : undefined);
          const widget = region.match(/<section class="widget"[^>]*>([\s\S]*)<\/section>/);
          assert.ok(widget, about);
          assert.match(widget[0], new RegExp(`data-widget-state="${example.state}"`), about);
          // The heading is the type's title, or a link whose text is the title.
          assert.match(widget[1], new RegExp(`^<p class="widget-title" id="[^"]+">(<a href="/wall/[^"]*"[^>]*>)?${type.title}`), about);
          assert.notEqual(textOf(widget[1].replace(/^<p class="widget-title"[\s\S]*?<\/p>/, "")), "", `${about}: no visible text beside the title`);
          assert.doesNotMatch(widget[0], /\sstyle=/, about);
          const { landmarks, controls } = accessibleNames(page);
          assert.deepEqual(landmarks.filter((name, index) => landmarks.indexOf(name) !== index), [], `${about}: landmarks ${landmarks}`);
          assert.deepEqual(controls.filter((name, index) => controls.indexOf(name) !== index), [], `${about}: controls ${controls}`);
          assert.ok(controls.every((name) => name !== ""), `${about}: a control without a name`);
          checked += 1;
        }
      }
    }
    assert.ok(checked > 0, `The ${type.title} widget declares no size it can be placed at`);
  });
}
