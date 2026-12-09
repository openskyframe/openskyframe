// The layout editor in administration, where only a browser can show it: driven by the keyboard alone, and seen
// from a paired wall display at its next check.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

/** The accessible name of the focused control: its aria-label, or the text of the label it is in. */
function focusedName(page: Page) {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) return "";
    const label = "labels" in element ? (element as HTMLSelectElement).labels?.[0]?.firstChild?.textContent : undefined;
    return (element.getAttribute("aria-label") ?? label ?? element.textContent ?? "").trim();
  });
}

/** Presses Tab until the control with the accessible name given has the focus. */
async function tabTo(page: Page, name: string) {
  for (let presses = 0; presses < 60; presses += 1) {
    await page.keyboard.press("Tab");
    if (await focusedName(page) === name) return;
  }
  assert.fail(`Tab never reached “${name}”`);
}

test("a layout is built and saved with the keyboard alone, and a paired wall display shows it within one check on the month it was showing", { timeout: 60_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.clock.install();
  await wall.goto(origin + "/wall/calendar?month=2027-07");
  await wall.locator("[data-paired-calendar]").waitFor();
  assert.equal(await wall.locator('[data-region="left"]').count(), 0);

  await admin.goto(origin + "/admin/layout");
  await tabTo(admin, "Turn on the left region");
  await admin.keyboard.press("Enter");
  await admin.getByRole("button", { name: "Turn off the left region" }).waitFor();
  await tabTo(admin, "Remove Up next from the right region");
  await admin.keyboard.press("Enter");
  await admin.getByRole("button", { name: "Add widget to the left region" }).waitFor();
  // Up next is the one widget the left region offers now, so the choice already holds it.
  await tabTo(admin, "Add widget to the left region");
  await admin.keyboard.press("Enter");
  await admin.getByRole("button", { name: "Remove Up next from the left region" }).waitFor();
  await tabTo(admin, "Navigation bar position");
  await admin.keyboard.type("T");
  assert.equal(await admin.getByLabel("Navigation bar position").inputValue(), "top");
  await tabTo(admin, "Save wall layout");
  await admin.keyboard.press("Enter");
  await admin.getByRole("status").filter({ hasText: "Wall layout saved." }).waitFor();

  await wall.clock.fastForward(15_000);
  await wall.locator('[data-region="left"] [data-widget="upcoming"]').waitFor();
  assert.equal(new URL(wall.url()).searchParams.get("month"), "2027-07");
  assert.equal(await wall.locator('[data-region="right"] [data-widget="upcoming"]').count(), 0);
  const [bar, calendar] = [await wall.getByRole("navigation", { name: "Navigation bar" }).boundingBox(), await wall.locator("[data-paired-calendar]").boundingBox()];
  assert.ok(bar && calendar && bar.y + bar.height <= calendar.y, "Expected the navigation bar above the calendar");
});
