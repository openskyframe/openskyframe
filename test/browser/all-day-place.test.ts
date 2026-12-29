// Where a day view or a week view is scrolled to while its all-day events come, go and change size (#473): one that
// nobody has scrolled opens anew, so that its hours are never left out of sight, and one that somebody has scrolled
// keeps its place, for the dates it was scrolled at. The room itself is in all-day-room.test.ts.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { firefox, type Page } from "playwright-core";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

const date = "2027-06-23";
const wide = { width: 1920, height: 1080 };
const narrow = { width: 600, height: 1000 };
const day = `/wall/calendar?view=day&date=${date}`;

function addAllDay(dataDirectory: string, from: number, to: number) {
  withDatabase(dataDirectory, (database) => {
    const add = database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'all-day', ?, '2027-06-24', ?, '', '', NULL)");
    for (let index = from; index <= to; index++) add.run(`8b9c0d1e-00${String(index).padStart(2, "0")}-4f60-8a9b-1c2d3e4f5a6b`, date, `Whole day ${index}`);
  });
}

function removeAllDay(dataDirectory: string, from: number) {
  withDatabase(dataDirectory, (database) => { database.prepare("DELETE FROM native_calendar_events WHERE kind = 'all-day' AND CAST(substr(title, 11) AS INTEGER) >= ?").run(from); });
}

const settled = (page: Page) => page.evaluate(async () => { for (let frame = 0; frame < 6; frame++) await new Promise(requestAnimationFrame); });

async function household(t: TestContext, viewport: { width: number; height: number }) {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: wide });
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize(viewport);
  return { wall, origin, dataDirectory, open: async (address: string) => { await wall.goto(origin + address); await shown(wall); } };
}

async function shown(wall: Page) {
  await wall.waitForFunction(() => document.querySelector("main")?.checkVisibility() && document.querySelector(".day-view, .week-view"));
  await settled(wall);
}

/** The view once it has that many all-day events, on a page that replaced the one before or on the same. */
async function shows(wall: Page, count: number) {
  await wall.waitForFunction((count) => document.querySelectorAll(".all-day-region li").length === count && document.querySelector("main")?.checkVisibility(), count, { timeout: 30_000 });
  await settled(wall);
  return measured(wall);
}

const measured = (page: Page) => page.evaluate(() => {
  const view = document.querySelector(".day-view, .week-view")!;
  const scroller = view.matches(".week-view") ? view : view.querySelector(".meals-and-hours")!;
  const datesFoot = view.querySelector("h2")!.getBoundingClientRect().bottom;
  const bar = document.querySelector("nav.navigation-bar")!.getBoundingClientRect().top;
  const foot = Math.min(scroller.getBoundingClientRect().bottom, bar);
  const hours = view.querySelector(".hours > li")!.getBoundingClientRect().top;
  return { scrollTop: scroller.scrollTop, shared: foot - datesFoot, room: foot - hours, hoursUnderDates: Math.round(hours - datesFoot) };
});

const scrollTo = async (page: Page, top: number) => {
  await page.evaluate((top) => { (document.querySelector(".meals-and-hours, .week-view") as HTMLElement).scrollTop = top; }, top);
  await settled(page);
};

/** The hours have half of the height, as in a view that opens with more all-day events than fit in the other half. */
const opensAtHalf = ({ shared, room }: Awaited<ReturnType<typeof measured>>, says: string) =>
  assert.ok(Math.abs(room - shared / 2) <= 4, `${says}: ${Math.round(room)} of ${Math.round(shared)} px for the hours`);

test("a view that nobody has scrolled opens anew as the window, the text or the navigation bar changes size, and one that was scrolled keeps its place", { timeout: 120_000 }, async (t) => {
  const { wall, dataDirectory, open } = await household(t, wide);
  addAllDay(dataDirectory, 1, 10);
  await open(day);
  assert.equal((await measured(wall)).scrollTop, 0);
  const resize = async (size: typeof wide) => { await wall.setViewportSize(size); await settled(wall); return measured(wall); };
  opensAtHalf(await resize(narrow), "day, made narrow");
  opensAtHalf(await resize({ width: 600, height: 900 }), "day, made lower");
  assert.equal((await resize(wide)).scrollTop, 0, "day, made wide again");
  await scrollTo(wall, 100);
  // The all-day events above the hours grow, and what was in sight stays there.
  const { hoursUnderDates } = await measured(wall);
  assert.ok(Math.abs((await resize(narrow)).hoursUnderDates - hoursUnderDates) <= 1, "day, scrolled and made narrow");
  await resize(wide);

  // As the text size of the browser does, for everything on the page.
  const enlarge = async (size: string) => { await wall.evaluate((size) => { document.documentElement.style.fontSize = size; }, size); await settled(wall); return measured(wall); };
  for (const address of [day, `/wall/calendar?view=week&date=${date}`]) {
    await open(address);
    assert.equal((await measured(wall)).scrollTop, 0, address);
    opensAtHalf(await enlarge("200%"), `${address}, larger text`);
    // As much higher as one more row of links makes it.
    await wall.locator("nav.navigation-bar").evaluate((bar) => { bar.style.minHeight = `${bar.getBoundingClientRect().height + 60}px`; });
    await settled(wall);
    opensAtHalf(await measured(wall), `${address}, a higher bar`);
  }
});

test("a view that nobody has scrolled opens anew as its all-day events become many or few, also after an event was opened from it and closed, and while one is open", { timeout: 120_000 }, async (t) => {
  const { wall, dataDirectory, open } = await household(t, narrow);
  addAllDay(dataDirectory, 1, 10);
  await open(day);
  opensAtHalf(await shows(wall, 10), "ten");
  removeAllDay(dataDirectory, 2);
  assert.equal((await shows(wall, 1)).scrollTop, 0, "one of ten left");

  // Without the keyboard, which focus is brought into sight for as the event is closed.
  const openAndClose = async (meanwhile?: () => Promise<unknown>) => {
    await wall.locator(".all-day-region a").first().click();
    await wall.waitForURL(/events\/view/);
    await wall.locator("[role=dialog]").waitFor();
    await meanwhile?.();
    await wall.locator("[role=dialog] a.cancel").click();
    await wall.waitForURL(/\/wall\/calendar/);
    await shown(wall);
  };
  await openAndClose();
  assert.equal((await shows(wall, 1)).scrollTop, 0);
  addAllDay(dataDirectory, 2, 10);
  opensAtHalf(await shows(wall, 10), "nine more after the event was closed");
  removeAllDay(dataDirectory, 2);
  await shows(wall, 1);
  await openAndClose(async () => {
    addAllDay(dataDirectory, 2, 10);
    await wall.waitForFunction(() => document.querySelectorAll("[data-calendar-behind] .all-day-region li").length === 10, undefined, { timeout: 30_000 });
    await settled(wall);
    opensAtHalf(await measured(wall), "behind the open event");
  });
  opensAtHalf(await shows(wall, 10), "nine more while the event was open");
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
