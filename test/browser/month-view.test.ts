// The month view where only a browser can show it: today's day, which a filled figure and a bar mark with colours,
// keeps a boundary on all four sides with colours removed (WCAG 1.4.11), on the live page, where the day's figure
// is inside the link to its day view, and on the disconnected calendar page, where the links are taken out. The walk
// of touch-target-walk.ts opens June 2027, so today is not on its screens.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

/** The style of each side of today's day with colours removed, and whether its figure sits in a link. */
async function todayWithoutColours(page: Page) {
  await page.emulateMedia({ forcedColors: "active" });
  const today = await page.locator("td:has(.day-number[aria-current])").evaluate((day) => {
    const style = getComputedStyle(day);
    return {
      linked: day.querySelector(".day-number")?.parentElement?.localName === "a",
      sides: [style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle, style.borderLeftStyle],
    };
  });
  await page.emulateMedia({ forcedColors: "none" });
  return today;
}

test("today's day in the month view has a border on all four sides with colours removed, on the live page and on the disconnected calendar page", { timeout: 60_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(household.wall);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  // The month view opens on the month of today.
  await wall.goto(household.origin + "/wall/calendar?view=month");
  await wall.locator("td .day-number[aria-current]").waitFor();
  assert.deepEqual(await todayWithoutColours(wall), { linked: true, sides: ["solid", "solid", "solid", "solid"] });

  await wall.waitForFunction(() => (localStorage.getItem("openskyframe.disconnectedCalendar") ?? "").includes("aria-current"));
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await household.stopServer();
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  await wall.locator("td .day-number[aria-current]").waitFor();
  assert.deepEqual(await todayWithoutColours(wall), { linked: false, sides: ["solid", "solid", "solid", "solid"] });
});
