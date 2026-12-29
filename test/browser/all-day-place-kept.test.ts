// Where a day view or a week view with all-day events is scrolled to on the next page (#473): at its place after the
// browser loads it again or goes back to it, live and disconnected, also from a page that could not show its calendar, for the dates it was scrolled at; and without
// scripts. What happens while it is on screen is in all-day-place.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { firefox } from "playwright-core";
import { defaultRegions, prepareWallLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { addAllDay, date, day, household, measured, narrow, scrollTo, settled, shown, wide } from "./all-day-view.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

test("the disconnected calendar page fits its day once, in the room that the regions around it leave, and is where it was scrolled to after the browser loads it again", { timeout: 90_000 }, async (t) => {
  const household = await pairedEditingWall(t, { viewport: wide });
  withDatabase(household.dataDirectory, (database) => prepareWallLayout(database).storeRegions({
    ...defaultRegions, top: { on: true, size: "tall", placements: [] }, bottom: { on: true, size: "tall", placements: [] },
  }));
  addAllDay(household.dataDirectory, 1, 15);
  const wall = await replaceWithNewPage(household.wall);
  await wall.addInitScript(() => {
    // How often a day that the page has fitted to stay in place is made to scroll after all.
    const corrected = { times: 0 };
    Object.assign(globalThis, { corrected });
    new MutationObserver((changes) => { corrected.times += changes.filter(({ oldValue }) => oldValue === null).length; })
      .observe(document, { subtree: true, attributeFilter: ["data-all-day-scrolls"], attributeOldValue: true });
  });
  await wall.goto(household.origin + day);
  await wall.waitForFunction(() => (localStorage.getItem("openskyframe.disconnectedCalendar") ?? "").includes("Whole day 15"));
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await household.stopServer();
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  await settled(wall);
  const { scrolls, allDay, shared, corrected } = await wall.evaluate(() => {
    const [region, scroller] = [".all-day-region", ".meals-and-hours"].map((selector) => document.querySelector(selector)!.getBoundingClientRect());
    return { scrolls: document.querySelector("[data-all-day-scrolls]") !== null, allDay: region.height, shared: scroller.height, corrected: (globalThis as unknown as { corrected: { times: number } }).corrected.times };
  });
  t.diagnostic(JSON.stringify({ allDay, shared, corrected }));
  // Without the regions, which leave the day over 300 px less, they would stay in place.
  assert.ok(scrolls && allDay > shared / 2 && allDay < (shared + 300) / 2, `${allDay} of ${shared} px`);
  assert.equal(corrected, 0);

  // Loaded again it is where it was scrolled to, as the live page is, and otherwise opens as before.
  const placeNow = () => wall.evaluate(() => document.querySelector(".meals-and-hours")!.scrollTop);
  const opened = await placeNow();
  assert.ok(opened > 0);
  for (const place of [undefined, 150, 0]) {
    if (place !== undefined) await scrollTo(wall, place);
    await wall.reload();
    await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
    await settled(wall);
    assert.equal(await placeNow(), place ?? opened, place === undefined ? "not scrolled" : `loaded again at ${place}`);
  }
});

test("a day that was scrolled is at its place after the browser loads the page again and after Back, and one that was not opens as any", { timeout: 120_000 }, async (t) => {
  const { wall, dataDirectory, open } = await household(t, narrow);
  addAllDay(dataDirectory, 1, 10);
  await open(day);
  const opened = (await measured(wall)).scrollTop;
  const reload = async () => { await wall.reload(); await shown(wall); return (await measured(wall)).scrollTop; };
  assert.equal(await reload(), opened, "not scrolled");
  for (const place of [300, 0]) {
    await scrollTo(wall, place);
    assert.equal(await reload(), place, `loaded again at ${place}`);
  }
  // A page that says that its calendar is not shown, as its script failed or cannot keep the calendar, leaves the place as it was.
  await wall.addInitScript(() => {
    const fails = localStorage.getItem("test.fails");
    if (fails === "throws") Object.defineProperty(navigator, "serviceWorker", { get() { throw new Error("made to throw"); } });
    if (fails === "no lock") navigator.locks.request = () => Promise.reject(new DOMException("made to refuse", "InvalidStateError"));
  });
  for (const fails of ["throws", "no lock"]) {
    await scrollTo(wall, 300);
    await wall.evaluate((fails) => { localStorage.setItem("test.fails", fails); }, fails);
    // Loaded again twice, so that the page which says so is itself left by that.
    for (let times = 0; times < 2; times++) {
      await wall.reload();
      await wall.getByRole("heading", { name: "Calendar not shown", exact: true }).waitFor();
    }
    await wall.evaluate(() => { localStorage.removeItem("test.fails"); });
    assert.equal(await reload(), 300, `loaded again where the calendar was not shown: ${fails}`);
  }
  // A browser whose storage takes nothing more has no place for it, and not the one of the time before.
  await scrollTo(wall, 300);
  await reload();
  await wall.evaluate(() => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
      if (key === "openskyframe.wall.hoursPlaces") throw new DOMException("It is full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
  });
  await scrollTo(wall, 100);
  assert.equal(await reload(), opened, "loaded again where the place could not be kept");
  for (const [name, elsewhere] of [["the meal plan", /\/wall\/meals/], ["another day", /date=2027-06-24/]] as const) {
    await scrollTo(wall, 320);
    const link = name === "the meal plan" ? wall.locator("nav.navigation-bar a[href*='/wall/meals']") : wall.locator("main header a[href*='date=2027-06-24']");
    await link.first().click();
    await wall.waitForURL(elsewhere);
    await wall.waitForLoadState();
    await wall.goBack();
    await wall.waitForURL((url) => url.search.includes(date));
    await shown(wall);
    assert.equal((await measured(wall)).scrollTop, 320, `back from ${name}`);
  }
});

test("a scrolled place is kept for the dates it was scrolled at: after midnight today's day view opens anew, and today's week view in the next week", { timeout: 150_000 }, async (t) => {
  const { wall, open } = await household(t, wide);
  // The server's clock alone, at 10 AM in America/Chicago.
  const at = (day: string) => Date.parse(`${day}T15:00:00Z`);
  const showsDate = async (day: string) => {
    await wall.waitForFunction((day) => document.querySelector(`main:not([hidden]) h2 time[aria-current][datetime="${day}"]`), day, { timeout: 30_000 });
    await settled(wall);
    return (await measured(wall)).scrollTop;
  };
  t.mock.timers.enable({ apis: ["Date"], now: at(date) });
  try {
    await open("/wall/calendar?view=day");
    await scrollTo(wall, 100);
    t.mock.timers.setTime(at("2027-06-24"));
    assert.equal(await showsDate("2027-06-24"), 0, "the next day");
    await scrollTo(wall, 100);
    await wall.reload();
    assert.equal(await showsDate("2027-06-24"), 100, "the same day, loaded again");

    await open("/wall/calendar?view=week");
    await scrollTo(wall, 100);
    t.mock.timers.setTime(at("2027-06-26"));
    assert.equal(await showsDate("2027-06-26"), 100, "the same week, on its Saturday");
    t.mock.timers.setTime(at("2027-06-27"));
    assert.equal(await showsDate("2027-06-27"), 0, "the next week");
  } finally {
    t.mock.timers.reset();
  }
});

test("without scripts the all-day events scroll away with the hours, so that every hour can be reached", { timeout: 60_000 }, async (t) => {
  const { wall, origin, dataDirectory } = await household(t, narrow);
  addAllDay(dataDirectory, 1, 10);
  const browser = await firefox.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ javaScriptEnabled: false, storageState: await wall.context().storageState(), ignoreHTTPSErrors: true, viewport: narrow });
  const page = await context.newPage();
  for (const view of ["day", "week"]) {
    // How far the last hour clears the bar is not this test's: without scripts nothing measures a bar of several rows.
    await page.goto(`${origin}/wall/calendar?view=${view}&date=${date}`);
    await page.locator(".hours > li").last().evaluate((hour) => { hour.scrollIntoView({ block: "center" }); });
    const { top, bottom, foot, allDayFoot } = await page.evaluate(() => {
      const { top, bottom } = document.querySelector(".hours > li:last-child")!.getBoundingClientRect();
      return { top, bottom, foot: document.querySelector("nav.navigation-bar")!.getBoundingClientRect().top,
        allDayFoot: Math.max(...[...document.querySelectorAll(".all-day-region, .lanes > li")].map((each) => each.getBoundingClientRect().bottom)) };
    });
    assert.ok(top < foot && top >= allDayFoot, `${view}: the last hour, ${top} to ${bottom}, begins under the all-day events' foot at ${allDayFoot} and above the bar at ${foot}`);
  }
});
