// A meal of the week view that is just as high as the room between the dates and the floating navigation bar: the browser
// brings it whole into sight, whichever side it is scrolled from (#473).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { addAllDay, addMeals, date, drawnIn, household, isDrawnIn, settled } from "./all-day-view.ts";

// So narrow that the meal is higher than the least height of the hours, and the lanes stay in place over it: a week in a
// window of 600 px gives each date a wider column, and the meal fewer lines.
const narrow = { width: 500, height: 1000 };

/** Scrolls what scrolls, the hours or all of the view, to its start or its end. */
const scrolledTo = async (page: Page, to: 0 | "end") => {
  await page.locator(".week-view").evaluate((view, to) => {
    const scroller = getComputedStyle(view).overflowY === "auto" ? view : view.closest("main")!;
    scroller.scrollTop = to === "end" ? scroller.scrollHeight : to;
  }, to);
  await settled(page);
};

/** How high a meal of the week is, how much room there is for it, and how much of it lies under the dates or the bar. */
const seenOf = (page: Page, says: string) => page.evaluate((says) => {
  const view = document.querySelector(".week-view")!;
  const entry = [...view.querySelectorAll<HTMLElement>(".meals > li")].find((meal) => meal.innerText.includes(says))!;
  const over = view.querySelector("h2")!.getBoundingClientRect().top + parseFloat(getComputedStyle(view, "::before").height);
  const bar = document.querySelector("nav.navigation-bar")!.getBoundingClientRect().top;
  const { top, bottom, height } = entry.getBoundingClientRect();
  return { height, room: bar - over, underDates: Math.round(10 * (over - top)) / 10, underBar: Math.round(10 * (bottom - bar)) / 10 };
}, says);

// With a link's focus outline, 3 px and as much between, it takes 12 px more than its height.
for (const font of ["Liberation Sans", "DejaVu Sans"]) {
  test(`in ${font}, a meal that just fits between what stays in place and the navigation bar shows whole once scrolled to or focused, from above and from below, in the week view`, { timeout: 120_000 }, async (t) => {
    const { wall, dataDirectory, open } = await household(t, narrow);
    addMeals(dataDirectory);
    addAllDay(dataDirectory, 1, 3);
    await drawnIn(wall, font);
    const says = "Pancakes and fruit";
    const findings: string[] = [];
    await open(`/wall/calendar?view=week&date=${date}`);
    assert.ok(await isDrawnIn(wall, font), `${font} is not the font drawn`);
    // Where the hours scroll alone, and in a window so low that all of the view scrolls.
    for (const [scrolls, height] of [["the hours", 1000], ["the view", 520]] as const) {
      await wall.setViewportSize({ width: narrow.width, height });
      await settled(wall);
      for (const spare of [2, 12, 20]) {
        // With the toolbar scrolled away where that scrolls too.
        await scrolledTo(wall, "end");
        const { height, room } = await seenOf(wall, says);
        await wall.setViewportSize({ width: narrow.width, height: Math.round(wall.viewportSize()!.height + height + spare - room) });
        await settled(wall);
        assert.equal(await wall.locator(".week-view").evaluate((view) => getComputedStyle(view).overflowY === "auto" ? "the hours" : "the view"), scrolls);
        for (const from of [0, "end"] as const) for (const how of spare < 12 ? ["scrolled to"] : ["scrolled to", "focused"]) {
          await scrolledTo(wall, from);
          await wall.evaluate(({ says, how }) => {
            const entry = [...document.querySelectorAll<HTMLElement>(".meals > li")].find((meal) => meal.innerText.includes(says))!;
            (document.activeElement as HTMLElement | null)?.blur();
            if (how === "focused") entry.querySelector("a")!.focus();
            else entry.scrollIntoView({ block: "nearest" });
          }, { says, how });
          await settled(wall);
          const seen = await seenOf(wall, says);
          assert.ok(Math.abs(seen.room - height - spare) <= 1, `the window leaves ${seen.room} px for a meal of ${height}`);
          const finding = `${scrolls}, ${spare} px to spare, ${how} from ${from === 0 ? "above" : "below"}: ${JSON.stringify(seen)}`;
          t.diagnostic(finding);
          // The window's height is a whole number of px and the meal's is not, which takes up to half a px of the room.
          if (seen.underDates > 0.5 || seen.underBar > 0.5) findings.push(finding);
        }
      }
    }
    assert.deepEqual(findings, []);
  });
}
