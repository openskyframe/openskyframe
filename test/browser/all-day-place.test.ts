// Where a day view or a week view on screen is scrolled to while its all-day events come, go and change size (#473): one
// that nobody has scrolled opens anew, so that its hours are never left out of sight. The room itself is in
// all-day-room.test.ts, and what is kept from page to page in all-day-place-kept.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addAllDay, date, day, household, measured, narrow, opensAtHalf, removeAllDay, scrollTo, settled, shown, shows, wide } from "./all-day-view.ts";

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

test("Escape on an open event that the dates' foot cut brings it whole into sight, which is no scroll by a person: with many more all-day events the day opens anew", { timeout: 90_000 }, async (t) => {
  const { wall, dataDirectory, open } = await household(t, narrow);
  addAllDay(dataDirectory, 1, 10);
  await open(day);
  const opened = (await shows(wall, 10)).scrollTop;
  const cut = await wall.evaluate(() => {
    const foot = document.querySelector(".day-view h2")!.getBoundingClientRect().bottom;
    const event = [...document.querySelectorAll(".all-day-region li")].map((each) => each.getBoundingClientRect()).find(({ top, bottom }) => top < foot - 5 && bottom > foot + 10);
    return event && { x: event.left + 60, y: (foot + event.bottom) / 2 };
  });
  assert.ok(cut, "no event is cut");
  await wall.mouse.click(cut.x, cut.y);
  await wall.waitForURL(/events\/view/);
  await wall.locator("[role=dialog]").waitFor();
  await wall.keyboard.press("Escape");
  await wall.waitForURL(/\/wall\/calendar/);
  await shown(wall);
  assert.ok((await shows(wall, 10)).scrollTop < opened, "the event is not brought into sight");
  addAllDay(dataDirectory, 11, 20);
  opensAtHalf(await shows(wall, 20), "ten more");
});

test("in a narrow window that is low for its text size a day and a week are scrolled whole: they open with the toolbar in sight, one scroll brings the hours under the dates, they keep that place when loaded again, and open anew in a window that is tall enough", { timeout: 120_000 }, async (t) => {
  const { wall, dataDirectory, open } = await household(t, { width: 600, height: 630 });
  addAllDay(dataDirectory, 1, 10);
  const now = () => wall.evaluate(() => {
    const [toolbar, dates, hour, bar] = ["main header", ".calendar h2", ".hours > li", "nav.navigation-bar"].map((selector) => document.querySelector(selector)!.getBoundingClientRect());
    return { place: document.querySelector("main")!.scrollTop, toolbar: toolbar.top, dates: dates.top, room: bar.top - dates.bottom, hour: hour.top - dates.bottom, scrolls: document.querySelector("[data-all-day-scrolls]") !== null };
  });
  for (const view of ["day", "week"]) {
    await wall.setViewportSize({ width: 600, height: 630 });
    await open(`/wall/calendar?view=${view}&date=${date}`);
    const opened = await now();
    assert.ok(opened.place === 0 && opened.toolbar > 0 && opened.scrolls, `${view}: ${JSON.stringify(opened)}`);
    // Nobody has scrolled it: made tall enough for the hours to scroll alone, it opens as any, and made low again with its toolbar.
    await wall.setViewportSize({ width: 600, height: 900 });
    await settled(wall);
    const tall = await measured(wall);
    if (view === "day") opensAtHalf(tall, "made taller");
    else assert.equal(tall.scrollTop, 0, "the week's three rows stay in place in the taller window");
    await wall.setViewportSize({ width: 600, height: 630 });
    await settled(wall);
    assert.equal((await now()).place, 0, `${view}, made low again`);

    const to = opened.dates + opened.hour;
    await wall.evaluate((to) => { document.querySelector("main")!.scrollTop = to; }, to);
    await settled(wall);
    const scrolled = await now();
    assert.ok(Math.abs(scrolled.dates) <= 1 && scrolled.toolbar < 0 && Math.abs(scrolled.hour) <= 26 && scrolled.room > 200, `${view}: ${JSON.stringify(scrolled)}`);
    await wall.reload();
    await shown(wall);
    assert.equal((await now()).place, scrolled.place, `${view}, loaded again`);
  }
});
