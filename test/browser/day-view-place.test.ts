// Where the day view is scrolled to as its first meal comes or its last one goes while the household looks at it (#179):
// its hours scroll on their own without meals, and with meals in an element around both, so what scrolls is another one
// on the page that replaces the first. A display that is awake loads its page anew and leaves the place to the browser;
// one that is dark keeps it itself, in idle-changed-calendar.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

test("a day view that is on screen stays scrolled to where it is as its last meal goes and as its first one comes", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  const change = (sql: string) => withDatabase(dataDirectory, (database) => { database.exec(sql); });
  const addMeal = "INSERT INTO meal_slots (date, slot, entry, revision) VALUES ('2027-06-23', 'dinner', 'Soup', '9a8b7c6d-0001-4e5f-8a9b-0c1d2e3f4a5b')";
  change(`INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1); ${addMeal}`);
  const wall = await replaceWithNewPage(paired, `${origin}/wall/calendar?view=day&date=2027-06-23`);
  const hours = wall.locator(".meals-and-hours, .timed-region:not(.meals-and-hours *)");
  const meal = wall.getByRole("link", { name: /^Dinner, Soup/ });
  await meal.waitFor();
  await hours.evaluate((scroller) => { scroller.scrollTop = 120; });
  const place = () => hours.evaluate(async (scroller) => {
    for (let frame = 0; frame < 5; frame++) await new Promise(requestAnimationFrame);
    return scroller.scrollTop;
  });
  assert.equal(await place(), 120);

  // The next check with the server, every 15 seconds, has the page replaced.
  change("DELETE FROM meal_slots");
  await wall.locator(".day-view:not(:has(.meals))").waitFor({ timeout: 30_000 });
  assert.equal(await place(), 120, "once the last meal is gone");
  change(addMeal);
  await meal.waitFor({ timeout: 30_000 });
  assert.equal(await place(), 120, "once the first meal is there");
});
