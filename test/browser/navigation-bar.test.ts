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
