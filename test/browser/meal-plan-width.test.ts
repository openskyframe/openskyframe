// The meal plan at every window width a browser can give it: nothing scrolls sideways, whether its week steps are one
// joined row or three pills apart, at the default text size and at twice it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

// Every width from 320 to 1920 px: 1 px at a time from 440 to 620, where the joined row of the week steps comes to need
// more than the window at the default text size, whichever the font, and the week steps change from three pills to one
// row, and coarser elsewhere.
const widths = [
  ...Array.from({ length: 12 }, (_, at) => 320 + 10 * at),
  ...Array.from({ length: 181 }, (_, at) => 440 + at),
  ...Array.from({ length: 32 }, (_, at) => 640 + 40 * at),
];
widths.push(1920);

/** How far the meal plan scrolls sideways at each width that scrolls: the window, or the wall frame's centre. */
async function sidewaysScrolls(wall: Page) {
  const found: string[] = [];
  for (const width of widths) {
    await wall.setViewportSize({ width, height: 800 });
    const by = await wall.evaluate(() => new Promise<number>((resolve) => requestAnimationFrame(() => {
      // The wall frame's centre is a box that scrolls only when the frame holds regions (wall-frame.ts); otherwise what
      // overflows it is the window's to scroll.
      const centre = document.querySelector(".wall-calendar > main");
      const scrollers = [document.scrollingElement!, ...(centre && /auto|scroll/.test(getComputedStyle(centre).overflowX) ? [centre] : [])];
      resolve(Math.max(...scrollers.map((element) => element.scrollWidth - element.clientWidth)));
    })));
    if (by > 0) found.push(`at ${width} px it scrolls sideways by ${by} px`);
  }
  return found;
}

for (const textSize of [100, 200]) {
  test(`at ${textSize}% text, the meal plan scrolls sideways at no window width from 320 to 1920 px`, { timeout: 120_000 }, async (t) => {
    const { wall: paired, origin } = await pairedEditingWall(t, { viewport: { width: 1920, height: 800 }, textSize });
    const wall = await replaceWithNewPage(paired, origin + "/wall/meals");
    await wall.getByRole("heading", { name: /^Meals, /, level: 1 }).waitFor();
    assert.equal(await wall.getByRole("navigation", { name: "Meal plan navigation" }).getByRole("link").count(), 3, "Expected the three week steps");
    assert.deepEqual(await sidewaysScrolls(wall), [], `Expected the meal plan at ${textSize}% text never to scroll sideways`);
  });
}
