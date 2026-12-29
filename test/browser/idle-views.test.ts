// The picture of an idle week, day and agenda view in Firefox: it begins as the page that it covers, in both themes, with
// the hours scrolled as they are on it, and the touch that ends it shows that view again and follows no link. What its
// pieces do is for test/falling-views.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { dateOf, dayOf } from "../../src/browser/calendar-date.ts";
import { calendarViewUrl } from "../../src/browser/wall-addresses.ts";
import { withDatabase } from "../recorded-household.ts";
import { answered, differences, holdClock, idleWall, jump, minutes, replaced, run } from "./idle-wall.ts";
import { replaceWithNewPage, setWallAppearance } from "./support.ts";

const views = ["week", "day", "agenda"] as const;
const inHousehold = (parts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", ...parts });
/** The moment of a clock time in the household's timezone. */
function instantOf(date: string, hour: number, minute = 0) {
  const clock = inHousehold({ hour: "2-digit", hourCycle: "h23" });
  const [five, six] = [5, 6].map((behind) => new Date(Date.parse(date) + ((hour + behind) * 60 + minute) * minutes));
  return (Number(clock.format(five)) === hour % 24 ? five : six).toISOString();
}

/**
 * A wall display whose clock the test alone moves, on a view of a household with entries of each kind. Nothing is on
 * today: an event that ends as the test runs would have the page opened anew.
 */
async function idleView(t: Parameters<typeof idleWall>[0], view: typeof views[number], theme: "light" | "dark" = "light") {
  const household = await idleWall(t, { hasTouch: true });
  const today = inHousehold({}).format(new Date());
  const sunday = dayOf(today) - new Date(today).getUTCDay();
  const others = Array.from({ length: 7 }, (_, index) => dateOf(sunday + index)).filter((date) => date !== today);
  const next = dateOf(dayOf(today) + 1);
  const dates = view === "week" ? others : view === "day" ? [next, next, next, next, next, next] : [1, 1, 1, 1, 3, 6].map((after) => dateOf(dayOf(today) + after));
  withDatabase(household.dataDirectory, (database) => {
    database.exec("DELETE FROM native_calendar_events");
    for (const [id, name, colour] of [["3b7e2c90-5d14-4f6a-9e21-8c0d4a6f1b57", "Maren", "teal"], ["4c8f3da1-6e25-4a7b-8f32-9d1e5b702c68", "Otis", "rose"]] as const) {
      database.prepare("INSERT INTO household_profiles (id, name, colour, position) VALUES (?, ?, ?, ?)").run(id, name, colour, name === "Maren" ? 1 : 2);
    }
    const timed = database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')");
    for (const [title, on, from, to] of [["Dentist", 0, 10, 11], ["Swimming", 1, 11.5, 13], ["Football", 1, 12, 13.5], ["Clarinet", 2, 14, 14.5], ["Film night", 3, 19, 21.5]] as const) {
      timed.run(title, instantOf(dates[on], Math.floor(from), from % 1 * 60), instantOf(dates[on], Math.floor(to), to % 1 * 60), title);
    }
    const allDay = database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'all-day', ?, ?, ?, '', '', NULL)");
    allDay.run("Recycling", dates[4], dateOf(dayOf(dates[4]) + 1), "Recycling");
    allDay.run("Grandparents", dates[3], dateOf(dayOf(dates[3]) + 2), "Grandparents");
  });
  await setWallAppearance(household.admin, 1, { theme });
  const wall = await replaceWithNewPage(household.wall);
  await wall.clock.install({ time: Date.now() });
  const address = household.origin + calendarViewUrl({ kind: view, date: view === "day" ? next : today });
  await wall.goto(address);
  await wall.getByRole("link", { name: /^Dentist/ }).first().waitFor();
  await holdClock(wall);
  return { ...household, wall, address, day: dates[0] };
}

/** The whole picture is there, and nothing of it moves yet. */
async function coveredBy(wall: Page) {
  await jump(wall, 10 * minutes);
  await wall.locator("canvas").waitFor();
  await run(wall, 1000);
}

for (const view of views) {
  test(`ten minutes without a touch on the ${view} view start the picture; a touch over an entry shows that view again as it was and follows no link, and the next one follows it`, { timeout: 90_000 }, async (t) => {
    const { wall, address, dataDirectory, day } = await idleView(t, view);
    await jump(wall, 10 * minutes - 65_000 - 5000);
    assert.equal(await wall.locator("canvas").count(), 0);
    const event = wall.getByRole("link", { name: /^Dentist/ }).first();
    const box = await event.boundingBox();
    assert.ok(box);
    const [x, y] = [box.x + Math.min(60, box.width / 2), box.y + box.height / 2];
    await coveredBy(wall);
    assert.equal(await wall.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [x, y] as const), "CANVAS");

    // A minute on, with a check that says nothing new and one that brings another event.
    await jump(wall, 20_000);
    await answered(wall);
    withDatabase(dataDirectory, (database) => {
      database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES ('new', 'timed', ?, ?, 'Eye test', '', '', 'America/Chicago')").run(instantOf(day, 15), instantOf(day, 16));
    });
    await jump(wall, 20_000);
    await answered(wall);
    await jump(wall, 20_000);
    await answered(wall);
    await run(wall, 1000);
    assert.equal(await wall.locator("canvas").count(), 1);

    await wall.touchscreen.tap(x, y);
    await run(wall, 1000);
    await wall.locator("canvas").waitFor({ state: "detached" });
    await replaced(wall);
    assert.equal(wall.url(), address);
    await wall.getByRole("link", { name: /^Eye test/ }).first().waitFor();
    await answered(wall);
    await event.tap({ position: { x: 20, y: 10 } });
    await wall.waitForURL((url) => url.href !== address);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`before anything moves, the picture is the ${view} view that it covers, ${theme}, also where its hours are scrolled: its dates, its entries and its hours where they were, in the same colours`, { timeout: 90_000 }, async (t) => {
      const { wall, admin } = await idleView(t, view, theme);
      assert.equal(await wall.evaluate(() => document.documentElement.dataset.theme), theme);
      await wall.evaluate(() => { for (const scroller of document.querySelectorAll(".week-view, .timed-region")) scroller.scrollTop = 100; });
      const page = await wall.screenshot();
      const boxes = await wall.evaluate(() => {
        const boxOf = (element: Element | null) => {
          const { x, y, width, height } = element?.getBoundingClientRect() ?? new DOMRect();
          return { x, y, width, height };
        };
        const calendar = boxOf(document.querySelector(".calendar"));
        const cards = Array.from(document.querySelectorAll(".calendar li:has(.event-title)")).map(boxOf).filter(({ y, height }) => y > calendar.y + 60 && y + height < Math.min(innerHeight - 130, calendar.y + calendar.height));
        return { calendar: { ...calendar, height: Math.min(calendar.height, innerHeight - 120 - calendar.y) }, ...Object.fromEntries(cards.map((card, at) => [`card ${at}`, card])) };
      });
      assert.ok(Object.keys(boxes).length > 3, JSON.stringify(boxes));
      await coveredBy(wall);
      const found = await differences(admin, [page, await wall.screenshot()], boxes);
      t.diagnostic(JSON.stringify(found));
      for (const [name, { differ }] of Object.entries(found)) assert.ok(differ < (name === "calendar" ? 0.02 : 0.12), `${name}: ${differ}`);
    });
  }
}
