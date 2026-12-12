// The navigation bar where only a browser can show it: laid out at the reference frame's size, beside the calendar.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

type Box = { x: number; y: number; width: number; height: number };

function intersect(one: Box, other: Box) {
  return one.x < other.x + other.width && other.x < one.x + one.width && one.y < other.y + other.height && other.y < one.y + one.height;
}

/** The navigation bar's box and the calendar's box, as Firefox laid them out on the month view. */
async function boxes(wall: Page) {
  const bar = await wall.getByRole("navigation", { name: "Navigation bar" }).boundingBox();
  const calendar = await wall.locator("[data-paired-calendar]").boundingBox();
  assert.ok(bar && calendar, "Expected the navigation bar and the calendar on the month view");
  return { bar, calendar };
}

test("at 1920 by 1080 the navigation bar and the calendar do not intersect in either position, and the calendar keeps at least 1,120 by 620", { timeout: 60_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t);
  let wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });

  for (const position of ["Bottom", "Top"] as const) {
    await admin.goto(origin + "/admin/layout");
    await admin.getByLabel("Navigation bar position").selectOption({ label: position });
    await admin.getByRole("button", { name: "Save wall layout" }).click();
    await admin.getByRole("status").filter({ hasText: position === "Bottom" ? "Nothing to save" : "Wall layout saved." }).waitFor();
    wall = await replaceWithNewPage(wall);
    await wall.setViewportSize({ width: 1920, height: 1080 });
    await wall.goto(origin + "/wall/calendar?month=2027-06");
    await wall.locator("[data-paired-calendar]").waitFor();

    const { bar, calendar } = await boxes(wall);
    assert.equal(intersect(bar, calendar), false, `${position}: the navigation bar ${JSON.stringify(bar)} meets the calendar ${JSON.stringify(calendar)}`);
    assert.equal(position === "Top" ? bar.y + bar.height <= calendar.y : calendar.y + calendar.height <= bar.y, true, `${position}: the bar is on the wrong side`);
    assert.ok(calendar.width >= 1120 && calendar.height >= 620, `${position}: the calendar is ${calendar.width} by ${calendar.height}`);
  }
});

/** The calendar view of each kind that the toolbar check opens in a month of 2027, by its query. */
function viewsOfMonth(month: number) {
  const yearMonth = `2027-${String(month).padStart(2, "0")}`;
  const lastDay = new Date(Date.UTC(2027, month, 0)).getUTCDate();
  // The last Wednesday of the month: the longest weekday name with a day of two figures, the day view's longest heading.
  const lastWednesday = lastDay - ((new Date(Date.UTC(2027, month - 1, lastDay)).getUTCDay() - 3 + 7) % 7);
  return [
    { kind: "month", query: `month=${yearMonth}` },
    // The week of the first, which most often runs from the month before, and the agenda from the fifteenth, which
    // runs into the next month: the headings that name two months.
    { kind: "week", query: `view=week&date=${yearMonth}-01` },
    { kind: "day", query: `view=day&date=${yearMonth}-${lastWednesday}` },
    { kind: "agenda", query: `view=agenda&date=${yearMonth}-15` },
  ];
}

/** The height of the calendar's toolbar and of the navigation bar, and what the bar says of wall editing. */
function measureBars() {
  const header = document.querySelector("[data-toolbar]")!;
  const style = getComputedStyle(header);
  const bar = document.querySelector("nav.navigation-bar")!;
  return {
    toolbar: header.getBoundingClientRect().height, bar: bar.getBoundingClientRect().height, barText: (bar as HTMLElement).innerText,
    inside: header.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
    heading: header.querySelector("h1")!.getBoundingClientRect().width, controls: header.querySelector("nav")!.scrollWidth,
    parts: [".view-selector", ".month-steps", ".add-event"].map((selector) => Math.round(header.querySelector(selector)?.getBoundingClientRect().width ?? 0)).join("/"),
  };
}

// The Meals toggle that spec #87 adds after the view selector on the month view is 106 px wide, and the toolbar's
// navigation puts 16 px between its controls: a placeholder of that width proves the room for it now.
function addPlaceholderControl() {
  const placeholder = document.createElement("span");
  placeholder.dataset.placeholder = "meals";
  placeholder.style.cssText = "display: block; flex: none; width: 106px; height: 48px";
  document.querySelector(".view-selector")!.after(placeholder);
  const nav = placeholder.parentElement!;
  return parseFloat(getComputedStyle(nav).columnGap) + placeholder.getBoundingClientRect().width;
}

test("at 1920 by 1080 with the default regions, the calendar toolbar is one row of at most 90.5 px and the navigation bar one of at most 74.5 px holding the wall editing state, in every view of every month of 2027, editing permitted and read-only, and with a 122 px control after the month view's selector", { timeout: 540_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  let wall = paired;
  const heights: string[] = [];
  const tooTall: string[] = [];
  for (const editing of ["Wall editing permitted", "Read-only"]) {
    if (editing === "Read-only") {
      await admin.getByRole("checkbox", { name: "Allow wall editing" }).uncheck();
      await Promise.all([
        admin.waitForResponse((response) => response.request().method() === "POST"),
        admin.getByRole("button", { name: "Save calendar settings" }).click(),
      ]);
      await admin.waitForLoadState();
    }
    for (let month = 1; month <= 12; month++) {
      for (const { kind, query } of viewsOfMonth(month)) {
        wall = await replaceWithNewPage(wall, `${origin}/wall/calendar?${query}`);
        await wall.locator("[data-paired-calendar]").waitFor();
        const measured = await wall.evaluate(measureBars);
        const name = `${editing}, ${kind} ${query}`;
        assert.ok(measured.barText.includes(editing), `${name}: the navigation bar says ${JSON.stringify(measured.barText)}`);
        const widths = (each: typeof measured) => `heading ${Math.round(each.heading)}, controls ${Math.round(each.controls)} (${each.parts}) of ${Math.round(each.inside)} inside`;
        let row = `${name}: toolbar ${measured.toolbar} px (${widths(measured)}), navigation bar ${measured.bar} px`;
        if (measured.toolbar > 90.5 || measured.bar > 74.5) tooTall.push(row);
        if (kind === "month") {
          const added = await wall.evaluate(addPlaceholderControl);
          assert.equal(added, 122, `${name}: the placeholder and its gap take ${added} px`);
          const withPlaceholder = await wall.evaluate(measureBars);
          const extra = `${name} with 122 px added: toolbar ${withPlaceholder.toolbar} px`;
          if (withPlaceholder.toolbar > 90.5) tooTall.push(extra);
          row += `; with 122 px added ${withPlaceholder.toolbar} px (${widths(withPlaceholder)})`;
        }
        heights.push(row);
      }
    }
  }
  t.diagnostic(heights.join("\n"));
  assert.deepEqual(tooTall, [], "Expected the toolbar one row of at most 90.5 px and the navigation bar at most 74.5 px");
});
