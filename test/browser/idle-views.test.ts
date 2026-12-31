// The picture of an idle week, day and agenda view in Firefox: it begins as the page that it covers, in both themes, with
// the hours scrolled as they are on it, and the touch that ends it shows that view again and follows no link. What its
// pieces do is for test/falling-views.test.ts.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright-core";
import { dateOf, dayOf } from "../../src/browser/calendar-date.ts";
import type { PluginCall } from "../../src/browser/screensaver-plugin.ts";
import { calendarViewUrl, wallScreensaverFramePath } from "../../src/browser/wall-addresses.ts";
import { withDatabase } from "../recorded-household.ts";
import { householdNow } from "./household-clock.ts";
import { answered, differences, holdClock, idleWall, jump, minutes, replaced, run, throughOpening, written } from "./idle-wall.ts";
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
async function idleView(t: Parameters<typeof idleWall>[0], view: typeof views[number], theme: "light" | "dark" = "light", { meals = false, allDayEvents = 0, textSize = 100, screensaverPlugin }: { meals?: boolean; allDayEvents?: number; textSize?: 100 | 150 | 200; screensaverPlugin?: string } = {}) {
  const household = await idleWall(t, { hasTouch: true, textSize, ...screensaverPlugin !== undefined && { screensaverPlugin } });
  const today = inHousehold({}).format(householdNow());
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
    for (let index = 0; index < allDayEvents; index++) allDay.run(`Trip ${index}`, dates[0], dateOf(dayOf(dates[0]) + 1), `Trip ${index}`);
    if (meals) {
      database.exec("INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)");
      const meal = database.prepare("INSERT INTO meal_slots (date, slot, entry, revision) VALUES (?, ?, ?, ?)");
      for (const [index, date] of [...new Set(dates)].entries()) for (const [at, slot] of ["breakfast", "lunch", "dinner"].entries()) {
        meal.run(date, slot, `Soup ${index} ${at}`, `9a8b7c6d-000${index}-4e5f-8a9b-0c1d2e3f4a5${at}`);
      }
    }
    allDay.run("Grandparents", dates[3], dateOf(dayOf(dates[3]) + 2), "Grandparents");
  });
  await setWallAppearance(household.admin, 1, { theme });
  const wall = await replaceWithNewPage(household.wall);
  await wall.clock.install({ time: householdNow() });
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

/** Has the picture start over a view as it is, and compares the two: the calendar, and each entry on it that is whole in sight. */
async function pictureIsThePage(t: TestContext, wall: Page, admin: Page, { cards = 3, limit = 0.02, wrapsAlike = true } = {}) {
  const page = await wall.screenshot();
  const { boxes, foot, tall, barAcross, entries } = await wall.evaluate(() => {
    const boxOf = (element: Element | null) => {
      const { x, y, width, height } = element?.getBoundingClientRect() ?? new DOMRect();
      return { x, y, width, height };
    };
    const box = boxOf(document.querySelector(".calendar"));
    // A view that the page's centre scrolls whole reaches out of the calendar's box.
    const ends = [...document.querySelectorAll(".hours-room > *")].map((part) => part.getBoundingClientRect().bottom + 1 - box.y);
    const whole = { ...box, height: Math.max(box.height, ...ends) };
    // Its head can be scrolled out of the window.
    const calendar = { ...whole, y: Math.max(0, whole.y), height: whole.height + Math.min(0, whole.y) };
    // The navigation bar floats over the calendar's foot, and is higher at large text.
    const barFrom = Math.min(innerHeight - 120, document.querySelector("nav.navigation-bar")!.getBoundingClientRect().top - 2);
    const cards = Array.from(document.querySelectorAll(".calendar li:has(.event-title)")).map(boxOf).filter(({ y, height }) => y > calendar.y + 60 && y + height < Math.min(barFrom - 10, calendar.y + calendar.height));
    const boxes = { calendar: { ...calendar, height: Math.min(calendar.height, barFrom - calendar.y) }, ...Object.fromEntries(cards.map((card, at) => [`card ${at}`, card])) };
    return { boxes, foot: whole.y + whole.height, tall: innerHeight, barAcross: boxOf(document.querySelector("nav.navigation-bar")), entries: Array.from(document.querySelectorAll(".calendar li:has(.event-title)")).map(boxOf) };
  });
  assert.ok(Object.keys(boxes).length > cards, JSON.stringify(boxes));
  await coveredBy(wall);
  const pictures: [Buffer, Buffer] = [page, await wall.screenshot()];
  const found = await differences(admin, pictures, boxes);
  t.diagnostic(JSON.stringify(found));
  const { x, width } = boxes.calendar;
  // The calendar's lower corners are round, on the page and in the picture. An agenda can go on below the window, and has none in sight then.
  // Nor are they where the navigation bar is as wide as the calendar, as at large text: it lies over them on the page, and no picture has it.
  if (foot <= tall && barAcross.x > x + 28) {
    const corners = await differences(admin, pictures, Object.fromEntries([x, x + width - 28].map((left, at) => [`corner ${at}`, { x: left, y: foot - 28, width: 28, height: 28 }])));
    t.diagnostic(`${foot} of ${tall}: ${JSON.stringify(corners)}`);
    for (const [name, { differ }] of Object.entries(corners)) assert.ok(differ < 0.06, `${name}: ${differ}`);
  }
  for (const [name, { differ }] of Object.entries(found)) assert.ok(differ < (name === "calendar" ? limit : 0.12), `${name}: ${differ}`);
  // A card without its words, or none, can differ by less: a card's colour is near the calendar's.
  // A card can end on a part of a px, which the page and the picture round each in its own way: its outermost px is no word.
  const inside = Object.fromEntries(Object.entries(boxes).map(([name, { x, y, width, height }]) => [name, { x: x + 1, y: y + 1, width: width - 2, height: height - 2 }]));
  const words = await written(admin, pictures, inside);
  t.diagnostic(JSON.stringify(words));
  for (const [name, [onPage, onPicture]] of Object.entries(words)) assert.ok(onPage > 0.005 && onPicture > 0.8 * onPage && onPicture < 1.25 * onPage, `${name}: ${onPage} of it is written on the page, and ${onPicture} in the picture`);
  // The calendar neither moves nor gets another size as the picture opens: only its entries take on other colours.
  // Where the picture wraps a date otherwise than the page, as a week's at large text, it is held against the picture as it started.
  await throughOpening(wall);
  const { calendar: { differ } } = await differences(admin, [wrapsAlike ? page : pictures[1], await wall.screenshot()], { calendar: boxes.calendar }, entries);
  t.diagnostic(`${differ} of the calendar differs after the opening`);
  assert.ok(differ < 0.01, `after the opening: ${differ}`);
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

    // Each calendar of a reply that the page lays out for the picture, which it never shows: whether its all-day events scroll.
    await wall.evaluate(() => {
      const laidOut: boolean[] = [];
      Object.assign(globalThis, { laidOut });
      new MutationObserver((changes) => {
        for (const { addedNodes } of changes) for (const node of addedNodes) if (node instanceof Element && node.matches(".calendar")) laidOut.push(node.querySelector("[data-all-day-scrolls]") !== null);
      }).observe(document.documentElement, { childList: true, subtree: true });
    });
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
    // The few there are stay in place, though every reply is written with them scrolling.
    const laidOut = await wall.evaluate(() => (globalThis as unknown as { laidOut: boolean[] }).laidOut);
    assert.ok(laidOut.length > 0);
    assert.ok(!laidOut.includes(true), "a reply is laid out as the server writes it and not as the page fits it");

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
      // An agenda has no hours to scroll.
      const scrolled = await wall.evaluate(() => Array.from(document.querySelectorAll(".week-view, .meals-and-hours"), (scroller) => { scroller.scrollTop = 100; return scroller.scrollTop; }));
      assert.deepEqual(scrolled, view === "agenda" ? [] : [100]);
      await pictureIsThePage(t, wall, admin);
    });
  }
}

for (const [view, theme] of [["week", "light"], ["day", "dark"]] as const) {
  test(`with planned meals over the hours of the ${view} view, scrolled out of sight with some of the hours, the picture begins as the page, with the entries that stand right under what stays`, { timeout: 90_000 }, async (t) => {
    const { wall, admin } = await idleView(t, view, theme, { meals: true });
    // The meals begin where what stays ends, and the first entry is brought to there.
    const { meals, scrolled } = await wall.evaluate(() => {
      const meals = document.querySelector(".meals")!.getBoundingClientRect();
      const entry = [...document.querySelectorAll(".blocks li")].find((block) => block.textContent.includes("Dentist"))!.getBoundingClientRect();
      const scroller = document.querySelector(".meals-and-hours") ?? document.querySelector(".week-view")!;
      scroller.scrollTop = entry.y - meals.y - 8;
      return { meals: meals.height, scrolled: scroller.scrollTop };
    });
    assert.ok(meals > 40 && scrolled > meals, `${meals} px of meals, scrolled by ${scrolled}`);
    await pictureIsThePage(t, wall, admin);
  });
}

// A day of more all-day events than fit in half of the height, and a week at text so large that its three rows of them do not.
for (const [view, theme, meals, options] of [
  ["day", "light", false, { allDayEvents: 26 }], ["day", "dark", true, { allDayEvents: 26 }],
  ["week", "dark", false, { allDayEvents: 3, textSize: 200 }], ["week", "light", true, { allDayEvents: 3, textSize: 200 }],
] as const) {
  test(`the picture of a ${view} view whose all-day events scroll away with its hours${meals ? " and its planned meals" : ""} begins as the page, ${theme}: as it opened, which nobody has touched, and scrolled to where some of those events are gone and some are not`, { timeout: 120_000 }, async (t) => {
    const { wall, admin } = await idleView(t, view, theme, { meals, ...options });
    // A week shows today and opens at its hour of now, past those events.
    const at = (place?: number) => wall.evaluate((place) => {
      const scroller = document.querySelector(".meals-and-hours, .week-view")!;
      if (place !== undefined) scroller.scrollTop = place;
      const events = [...document.querySelectorAll(".all-day-region li, .lanes > li")].map((each) => each.getBoundingClientRect().top);
      const under = document.querySelector(".calendar h2")!.getBoundingClientRect().bottom;
      return { scrolls: document.querySelector("[data-all-day-scrolls]") !== null, scrolled: scroller.scrollTop, gone: events.filter((top) => top < under).length, left: events.filter((top) => top >= under).length };
    }, place);
    const opened = await at();
    t.diagnostic(JSON.stringify(opened));
    assert.ok(opened.scrolls && opened.scrolled > 0, JSON.stringify(opened));
    await pictureIsThePage(t, wall, admin, { cards: 1, wrapsAlike: view === "day" });
    await wall.touchscreen.tap(960, 500);
    await run(wall, 1000);
    await wall.locator("canvas").waitFor({ state: "detached" });
    await holdClock(wall);
    const on = await at(view === "week" ? 130 : opened.scrolled - 90);
    t.diagnostic(JSON.stringify(on));
    assert.ok(on.gone > 0 && on.left > 0, JSON.stringify(on));
    // No picture has the planned meals: it keeps their room empty.
    await wall.evaluate(() => { for (const meal of document.querySelectorAll<HTMLElement>(".meals > *")) meal.style.visibility = "hidden"; });
    await pictureIsThePage(t, wall, admin, { cards: 2, wrapsAlike: view === "day" });
  });
}

test("the picture of a day view that a window with too little height for the hours scrolls whole begins as the page, with the toolbar and some all-day events gone under the date", { timeout: 90_000 }, async (t) => {
  const { wall, admin } = await idleView(t, "day", "light", { allDayEvents: 10, textSize: 200 });
  await wall.setViewportSize({ width: 600, height: 1000 });
  await run(wall, 1000);
  const scrolled = await wall.evaluate(() => {
    const [toolbar, date] = ["main header", ".calendar h2"].map((selector) => document.querySelector(selector)!);
    document.querySelector("main")!.scrollTop = date.getBoundingClientRect().top + 150;
    return { toolbar: toolbar.getBoundingClientRect().bottom, date: date.getBoundingClientRect().top };
  });
  assert.ok(scrolled.toolbar < 0 && Math.abs(scrolled.date) <= 1, JSON.stringify(scrolled));
  // Its letters are twice as large, in half as wide a calendar: more of it is the edge of one. And the page is scrolled to a
  // part of a px here, which it rounds otherwise than the picture: its words stand a px apart.
  await pictureIsThePage(t, wall, admin, { cards: 1, limit: 0.04 });
});

// The pictures above differ from the page by less than their limit without it: only the shading and the lines between dates depend on it.
for (const [view, options] of [["day", { allDayEvents: 26 }], ["week", { allDayEvents: 3, textSize: 200 }]] as const) {
  test(`a screensaver is told how much of what scrolls with the hours of the ${view} view its all-day events are, and nothing of them once they stay in place`, { timeout: 90_000 }, async (t) => {
    const { wall, display, dataDirectory } = await idleView(t, view, "light", { ...options, screensaverPlugin: "export function start() { return { frame() {}, update() {}, stop() {} }; }" });
    // What the wall page sends the plugin's frame, as the frame's window is told it.
    await display.addInitScript(() => {
      if (parent === window) return;
      const sent: unknown[] = [];
      Object.assign(globalThis, { sent });
      addEventListener("message", ({ data }) => { sent.push(data); });
    });
    const onPage = await wall.evaluate(() => {
      const top = Math.min(...[...document.querySelectorAll(".all-day-region, .lanes > li")].map((each) => each.getBoundingClientRect().top));
      return { scrolls: document.querySelector("[data-all-day-scrolls]") !== null, allDay: document.querySelector(".hours > li")!.getBoundingClientRect().top - top };
    });
    assert.ok(onPage.scrolls && onPage.allDay > 100, JSON.stringify(onPage));
    await jump(wall, 10 * minutes);
    /** The hours in the latest call of this name, once there is one. */
    const hoursIn = async (call: "start" | "update") => {
      for (let waits = 0; waits < 200; waits++) {
        const hours = await wall.frames().find((opened) => opened.url().endsWith(wallScreensaverFramePath))?.evaluate((call) => {
          const last = (globalThis as unknown as { sent: PluginCall[] }).sent.filter((message) => message.call === call).at(-1);
          return (last?.call === "start" ? last.options.data : last?.call === "update" ? last.data : undefined)?.place?.calendar.hours;
        }, call);
        if (hours) return hours;
        await run(wall, 40);
        await wall.waitForTimeout(20);
      }
      assert.fail(`The plugin was sent no hours in "${call}"`);
    };
    const scrolling = await hoursIn("start");
    t.diagnostic(JSON.stringify({ onPage, scrolling }));
    assert.ok(Math.abs((scrolling.allDay ?? 0) - onPage.allDay) < 1, `${scrolling.allDay} px, and ${onPage.allDay} on the page`);
    assert.equal(scrolling.above, scrolling.allDay);

    // The next reply has few enough of them.
    await answered(wall);
    withDatabase(dataDirectory, (database) => { database.exec("DELETE FROM native_calendar_events WHERE title LIKE 'Trip %'"); });
    await jump(wall, 20_000);
    await answered(wall);
    const inPlace = await hoursIn("update");
    t.diagnostic(JSON.stringify(inPlace));
    assert.deepEqual([Object.hasOwn(inPlace, "allDay"), inPlace.above], [false, 0]);
  });
}
