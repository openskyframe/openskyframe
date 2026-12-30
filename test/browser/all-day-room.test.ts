// The room the all-day events leave the hours in the day and week views (#473): they stay in place above the hours
// while they take at most half of the height the two share, and scroll away with the hours when they would take more. The
// shared height is what lies between the view's dates, which always stay in place, and the navigation bar.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { withDatabase } from "../recorded-household.ts";
import { householdNow } from "./household-clock.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

const date = "2027-06-23";
const wide = { width: 1920, height: 1080 };
const narrow = { width: 600, height: 1000 };

function addAllDay(dataDirectory: string, from: number, to: number, on = date) {
  const after = new Date(Date.parse(on) + 86_400_000).toISOString().slice(0, 10);
  withDatabase(dataDirectory, (database) => {
    const add = database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'all-day', ?, ?, ?, '', '', NULL)");
    for (let index = from; index <= to; index++) add.run(`8b9c0d1e-00${String(index).padStart(2, "0")}-4f60-8a9b-1c2d3e4f5a6b`, on, after, `Whole day ${index}`);
  });
}

function removeAllDay(dataDirectory: string, from = 1) {
  withDatabase(dataDirectory, (database) => { database.prepare("DELETE FROM native_calendar_events WHERE kind = 'all-day' AND CAST(substr(title, 11) AS INTEGER) >= ?").run(from); });
}

function addTimed(dataDirectory: string, title: string, startsAt: string, endsAt: string) {
  withDatabase(dataDirectory, (database) => {
    database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')")
      .run(`7a8b9c0d-0001-4f60-8a9b-${title.toLowerCase().padEnd(12, "0").replace(/[^0-9a-f]/g, "a").slice(0, 12)}`, startsAt, endsAt, title);
  });
}

/** Every meal slot of the date filled, with the meal overlay shown. */
function addMeals(dataDirectory: string) {
  withDatabase(dataDirectory, (database) => {
    const add = database.prepare("INSERT INTO meal_slots (date, slot, entry, revision) VALUES (?, ?, ?, ?)");
    for (const [index, [slot, entry]] of [["breakfast", "Pancakes and fruit"], ["lunch", "Leftover soup"], ["dinner", "Tacos, rice and salad"], ["snack", "Apples"]].entries()) {
      add.run(date, slot, entry, `9a8b7c6d-000${index}-4e5f-8a9b-0c1d2e3f4a5b`);
    }
    database.exec("INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)");
  });
}

/** Lets the page be laid out and carry out its scrolls. */
const settled = (page: Page) => page.evaluate(async () => { for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame); });

async function openView(page: Page, url: string, viewport: { width: number; height: number }) {
  const opened = await replaceWithNewPage(page);
  await opened.setViewportSize(viewport);
  await opened.goto(url);
  await opened.locator(".day-view, .week-view").waitFor();
  await settled(opened);
  return opened;
}

/** What the view's height goes to, as it stands on the page: all of it measured, nothing read from the page's script. */
const measured = (page: Page) => page.evaluate(() => {
  const box = (element: Element) => element.getBoundingClientRect();
  const view = document.querySelector(".day-view, .week-view")!;
  const hours = view.matches(".week-view") ? view : view.querySelector(".meals-and-hours")!;
  const scroller = getComputedStyle(hours).overflowY === "visible" ? view.closest("main")! : hours;
  const datesFoot = box(view.querySelector("h2")!).bottom;
  const allDay = [...view.querySelectorAll(".all-day-region, .lanes > li")].map(box);
  const bar = document.querySelector("nav.navigation-bar");
  const foot = Math.min(box(scroller).bottom, bar ? box(bar).top : Infinity);
  return {
    scrollTop: scroller.scrollTop, shared: foot - datesFoot, foot, hours: box(view.querySelector(".hours > li")!).top,
    datesTop: box(view.querySelector("h2")!).top,
    allDayTop: allDay.length ? Math.min(...allDay.map(({ top }) => top)) : undefined,
    // Each of a week's entries lies in its row with 2 px about it.
    allDayHeight: allDay.length ? Math.max(...allDay.map(({ bottom }) => bottom)) - Math.min(...allDay.map(({ top }) => top)) + (view.matches(".week-view") ? 4 : 0) : 0,
  };
});

const scrollTo = async (page: Page, top: number | "end") => {
  await page.locator(".day-view, .week-view").evaluate((view, top) => {
    const hours = view.matches(".week-view") ? view : view.querySelector(".meals-and-hours")!;
    const scroller = getComputedStyle(hours).overflowY === "visible" ? view.closest("main")! : hours;
    scroller.scrollTop = top === "end" ? scroller.scrollHeight : top;
  }, top);
  await settled(page);
};

/** Each entry that is not whole once scrolled to: between what stays in place and the navigation bar, with nothing over it. */
const notWhole = (page: Page, selector: string) => page.evaluate((selector) => {
  const view = document.querySelector(".day-view, .week-view")!;
  const bar = document.querySelector("nav.navigation-bar")!.getBoundingClientRect().top;
  // The foot of what stays in place now: of a week's band behind its dates and the all-day events that stay, or of a day's date or its region of them.
  const footOver = () => {
    if (view.matches(".week-view")) return view.querySelector("h2")!.getBoundingClientRect().top + parseFloat(getComputedStyle(view, "::before").height);
    return view.querySelector(view.matches("[data-all-day-scrolls]") ? "h2" : ".all-day-region")!.getBoundingClientRect().bottom;
  };
  const whole = (element: Element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    const points = [[left + 9, top + 9], [right - 9, top + 9], [(left + right) / 2, (top + bottom) / 2], [left + 9, bottom - 9], [right - 9, bottom - 9]];
    return top >= footOver() - 0.5 && bottom <= bar + 0.5 && points.every(([x, y]) => element.contains(document.elementFromPoint(x, y)));
  };
  return [...view.querySelectorAll<HTMLElement>(selector)].flatMap((entry) => {
    entry.scrollIntoView({ block: "nearest" });
    const { top, height } = entry.getBoundingClientRect();
    if (whole(entry)) return [];
    // An entry taller than all the room there is, which no scrolling shows whole: its start and then its foot.
    entry.scrollIntoView({ block: "start" });
    const room = bar - footOver();
    const start = Math.abs(entry.getBoundingClientRect().top - footOver()) < 24;
    entry.scrollIntoView({ block: "end" });
    const end = entry.getBoundingClientRect().bottom <= bar + 0.5;
    return [{ says: entry.innerText.replace(/\s+/g, " ").trim(), tallerThanRoom: height > room && start && end, height: Math.round(height), top: Math.round(top), room: Math.round(room) }];
  });
}, selector);

/** Has every page from now on drawn in this font, which is named first so that the machine's own does not matter. */
async function drawnIn(page: Page, font: string) {
  await page.context().addInitScript((font) => {
    const name = () => { document.documentElement.style.fontFamily = `"${font}"`; };
    if (document.documentElement) name();
    else new MutationObserver((_, observer) => { if (document.documentElement) { name(); observer.disconnect(); } }).observe(document, { childList: true });
  }, font);
}

/** Whether the machine has the font, and the dates are drawn in it: as wide whichever font stands behind it. */
const isDrawnIn = (page: Page, font: string) => page.evaluate((font) => {
  const brush = document.createElement("canvas").getContext("2d")!;
  const width = (family: string) => { brush.font = `600 18px ${family}`; return brush.measureText("Wednesday, September 30").width; };
  return width(`"${font}", monospace`) === width(`"${font}", serif`) && getComputedStyle(document.querySelector(".calendar h2")!).fontFamily.includes(font);
}, font);

// Each font is a test of its own, so that what one of them shows does not hide what the other does.
for (const textSize of [100, 200]) for (const font of ["Liberation Sans", "DejaVu Sans"]) {
  test(`in ${font} with text at ${textSize}%, in the day view with ten all-day events and in the week view with three and with ten on one date, the timed event and each meal that is no taller than its room show whole once scrolled to, and each all-day event is brought whole into sight by the keyboard and opened by a tap`, { timeout: 240_000 }, async (t) => {
    const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: wide, textSize, hasTouch: true });
    addTimed(dataDirectory, "Swimming", "2027-06-23T20:00:00.000Z", "2027-06-23T21:00:00.000Z");
    addMeals(dataDirectory);
    let wall = paired;
    const findings: string[] = [];
    const tallMeals: string[] = [];
    let stored = 0;
    await drawnIn(wall, font);
    // A week draws as many rows for ten as for three, with "N more" in the last: the wider font has it with ten alone.
    for (const [view, count] of [...font === "Liberation Sans" ? [["week", 3]] as const : [], ["week", 10], ["day", 10]] as const) {
      if (count > stored) addAllDay(dataDirectory, stored + 1, count);
      stored = count;
      for (const viewport of [wide, narrow]) {
        const name = `${view} with ${count}, ${viewport.width} by ${viewport.height}`;
        wall = await openView(wall, `${origin}/wall/calendar?view=${view}&date=${date}`, viewport);
        assert.ok(await isDrawnIn(wall, font), `${font} is not the font drawn`);
        const { scrollTop } = await measured(wall);
        // With the toolbar scrolled away where that scrolls too.
        await scrollTo(wall, "end");
        const { shared, allDayHeight } = await measured(wall);
        t.diagnostic(`${name}: ${Math.round(shared)} px shared, ${Math.round(allDayHeight)} px of all-day events, opened at ${Math.round(scrollTop)}`);
        const hour = await wall.locator(".blocks > li").first().evaluate((block) => block.getBoundingClientRect().height);
        assert.ok(shared >= 2 * hour, `${name}: ${shared} px between the dates and the bar, for hours of ${hour} px`);
        for (const missed of await notWhole(wall, ".blocks > li, .meals > li")) {
          const says = `${name}: ${missed.says} is ${missed.height} px tall in ${missed.room} px`;
          if (missed.tallerThanRoom && !missed.says.startsWith("Swimming")) tallMeals.push(says);
          else findings.push(says);
        }

        // Each all-day entry in turn, with the hours scrolled to their end before the keyboard moves on to it.
        const links = wall.locator(".all-day-region a, .lanes > li a");
        const entries = await links.count();
        assert.equal(entries, view === "day" ? 10 : 3, name);
        for (let index = 0; index < entries; index++) {
          const link = links.nth(index);
          // Focus stands on the link before it, or on what comes before the first, and Tab moves it.
          if (index === 0) {
            await link.evaluate((first) => {
              const stops = [...document.querySelectorAll<HTMLElement>("a[href], button, [tabindex='0']")].filter((stop) => stop.checkVisibility());
              stops[stops.indexOf(first as HTMLElement) - 1].focus({ preventScroll: true });
            });
          }
          await scrollTo(wall, "end");
          await wall.keyboard.press("Tab");
          await settled(wall);
          const seen = await link.evaluate((element) => {
            const entry = element.closest("li")!;
            const { left, right, top, bottom } = entry.getBoundingClientRect();
            const points = [[left + 9, top + 9], [right - 9, top + 9], [(left + right) / 2, (top + bottom) / 2], [left + 9, bottom - 9], [right - 9, bottom - 9]];
            return { focused: element === document.activeElement, whole: points.every(([x, y]) => entry.contains(document.elementFromPoint(x, y))) };
          });
          if (!seen.focused || !seen.whole) findings.push(`${name}: all-day entry ${index + 1} by keyboard, ${JSON.stringify(seen)}`);
        }

        // A tap at the middle of the last one, once scrolled to, opens the event, or the day from "N more".
        const last = links.last();
        await last.evaluate((element) => element.closest("li")!.scrollIntoView({ block: "nearest" }));
        await settled(wall);
        const box = await last.boundingBox();
        assert.ok(box);
        await wall.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        const opens = view === "week" && count === 10 ? /view=day&date=2027-06-23/ : /\/wall\/events\/view/;
        await wall.waitForURL(opens, { timeout: 5000 }).catch(() => { findings.push(`${name}: a tap on the last all-day entry opened nothing`); });
      }
    }
    // In a narrow column a meal wraps to more lines than there is room for, with or without all-day events. Each was measured as taller.
    t.diagnostic(tallMeals.join("\n"));
    assert.deepEqual(findings, []);
  });
}

test("at 1920 by 1080 the all-day events stay in place while they take at most half of the height they share with the hours, as they did, and the hours scroll under them", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: wide });
  addAllDay(dataDirectory, 1, 10);
  addTimed(dataDirectory, "Swimming", "2027-06-23T14:00:00.000Z", "2027-06-23T15:00:00.000Z");
  let wall = paired;
  for (const view of ["day", "week"]) {
    wall = await openView(wall, `${origin}/wall/calendar?view=${view}&date=${date}`, wide);
    const opened = await measured(wall);
    assert.ok(opened.allDayHeight <= opened.shared / 2, view);
    assert.equal(opened.scrollTop, 0, `${view}: opens at its first hour`);
    await scrollTo(wall, 100);
    const scrolled = await measured(wall);
    assert.equal(scrolled.datesTop, opened.datesTop, `${view}: the dates stay in place`);
    // A week's entry loses the 2 px above it as it comes to stand still.
    assert.ok(Math.abs(scrolled.allDayTop! - opened.allDayTop!) <= (view === "week" ? 2 : 0), `${view}: the all-day events stay in place: ${JSON.stringify([opened, scrolled])}`);
    assert.equal(scrolled.hours, opened.hours - 100, `${view}: the hours scroll`);
    if (view === "week") continue;
    // The keyboard moves among events that are in sight and stay there: the hours keep their place.
    await wall.locator(".all-day-region a").first().evaluate((link: HTMLElement) => { link.focus({ preventScroll: true }); });
    await wall.keyboard.press("Tab");
    await settled(wall);
    assert.equal(await wall.locator(".all-day-region a").nth(1).evaluate((link) => link === document.activeElement), true);
    assert.equal((await measured(wall)).scrollTop, 100, "the hours stay where they were as focus moves among the all-day events");
  }
});

test("all-day events that would take more than half scroll away with the hours, under the dates, which stay, and the view opens with the hours in half of the height and the current hour in sight", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: wide, textSize: 200, now: householdNow });
  const today = "2027-06-10";
  addAllDay(dataDirectory, 1, 10);
  let wall = paired;
  for (const view of ["day", "week"]) {
    wall = await openView(wall, `${origin}/wall/calendar?view=${view}&date=${date}`, wide);
    const opened = await measured(wall);
    assert.ok(opened.allDayHeight > opened.shared / 2, view);
    assert.ok(Math.abs(opened.foot - opened.hours - opened.shared / 2) <= 4, `${view}: ${JSON.stringify(opened)}`);
    await scrollTo(wall, 0);
    const top = await measured(wall);
    assert.ok(top.allDayTop !== undefined && top.allDayTop >= top.datesTop, view);
    await scrollTo(wall, 60);
    const scrolled = await measured(wall);
    assert.deepEqual([scrolled.allDayTop, scrolled.hours, scrolled.datesTop], [top.allDayTop - 60, top.hours - 60, top.datesTop], view);
  }

  // Today, whose hours begin at midnight for an event then, so that the current hour is mostly far below the first.
  // It is noon by the household's clock (household-clock.ts) and stays noon's hour as this runs.
  addAllDay(dataDirectory, 11, 20, today);
  addTimed(dataDirectory, "Early", "2027-06-10T05:00:00.000Z", "2027-06-10T06:00:00.000Z");
  addTimed(dataDirectory, "Late", "2027-06-11T04:00:00.000Z", "2027-06-11T05:00:00.000Z");
  for (const view of ["day", "week"]) {
    wall = await openView(wall, `${origin}/wall/calendar?view=${view}&date=${today}`, wide);
    const { hours: firstHour, foot, datesTop } = await measured(wall);
    const hour = await wall.evaluate(() => {
      const { top, bottom } = document.querySelector('.hours > [data-start-step="48"]')!.getBoundingClientRect();
      return { top, bottom };
    });
    t.diagnostic(`${view}: ${JSON.stringify({ ...hour, firstHour, foot })}`);
    assert.ok(hour.top > datesTop && hour.bottom <= foot + 1, `${view}: the current hour, ${JSON.stringify(hour)}, is in sight above ${foot}`);
  }
});

test("a view that is on screen keeps the place it was scrolled to as its all-day events come to take more than half and less again, and one that nobody scrolled opens anew", { timeout: 180_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: wide, textSize: 200 });
  const wall = await openView(paired, `${origin}/wall/calendar?view=day&date=${date}`, wide);
  const shows = async (count: number) => {
    await wall.waitForFunction((count) => document.querySelectorAll(".all-day-region li").length === count && document.querySelector("main")?.checkVisibility(), count, { timeout: 30_000 });
    await settled(wall);
    return measured(wall);
  };
  // Nobody has scrolled: the page that replaces it opens as any does.
  assert.equal((await shows(0)).scrollTop, 0);
  addAllDay(dataDirectory, 1, 10);
  const untouched = await shows(10);
  assert.ok(Math.abs(untouched.foot - untouched.hours - untouched.shared / 2) <= 4, JSON.stringify(untouched));

  // Scrolled by hand: the place stays, whichever way the all-day events are drawn.
  await scrollTo(wall, 120);
  removeAllDay(dataDirectory, 2);
  const fewer = await shows(1);
  assert.equal(fewer.scrollTop, 120, "nine of ten all-day events went");
  assert.ok(fewer.allDayHeight <= fewer.shared / 2);
  // Scrolled back to the very top, to read the first of them.
  await scrollTo(wall, 0);
  addAllDay(dataDirectory, 2, 10);
  assert.equal((await shows(10)).scrollTop, 0, "nine all-day events came while the top was in sight");
});

test("where the all-day events take close to half, a window made taller and lower by a pixel at a time changes them over once, without moving the hours, and nothing changes from frame to frame", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: narrow });
  addAllDay(dataDirectory, 1, 4);
  let wall = paired;
  for (const view of ["day", "week"]) {
    const { shared, allDayHeight } = await measured(wall = await openView(wall, `${origin}/wall/calendar?view=${view}&date=${date}`, narrow));
    // The window in which the all-day events take exactly half, less and more by up to three px.
    const half = Math.round(narrow.height - shared + 2 * allDayHeight);
    assert.ok(half >= 640, `${view}: the hours scroll alone in a window ${half} px high`);
    const seen: { height: number; stays: boolean; hours: number }[] = [];
    for (const height of [...Array.from({ length: 7 }, (_, step) => half + 3 - step), ...Array.from({ length: 7 }, (_, step) => half - 3 + step)]) {
      await wall.setViewportSize({ width: narrow.width, height });
      await scrollTo(wall, 40);
      const frames = await wall.evaluate(async () => {
        const seen = new Set<string>();
        const first = document.querySelector(".all-day-region, .lanes > li")!;
        for (let frame = 0; frame < 6; frame++) {
          await new Promise(requestAnimationFrame);
          seen.add(`${first.getBoundingClientRect().top} ${document.querySelector(".hours > li")!.getBoundingClientRect().top}`);
        }
        return [...seen];
      });
      assert.equal(frames.length, 1, `${view}, ${height} px: ${frames.join("; ")}`);
      const now = await measured(wall);
      const { datesTop, allDayTop } = now;
      await scrollTo(wall, 0);
      seen.push({ height, stays: Math.abs((await measured(wall)).allDayTop! - allDayTop!) <= 2, hours: now.hours - datesTop });
    }
    const down = seen.slice(0, 7);
    const up = seen.slice(7).reverse();
    assert.deepEqual(down, up, `${view}: the same at one height, whichever way it was come to`);
    assert.equal(down.filter(({ stays }, index) => index > 0 && stays !== down[index - 1].stays).length, 1, `${view}: ${JSON.stringify(down)}`);
    assert.deepEqual([down[0].stays, down.at(-1)?.stays], [true, false], view);
    assert.equal(new Set(down.map(({ hours }) => hours)).size, 1, `${view}: the hours do not move: ${JSON.stringify(down)}`);
  }
});

test("the disconnected calendar page gives the hours the same room, and opens the same way", { timeout: 90_000 }, async (t) => {
  const household = await pairedEditingWall(t, { viewport: wide, textSize: 200 });
  // The disconnected page has no navigation bar and so more room, which takes more events to fill by half.
  addAllDay(household.dataDirectory, 1, 18);
  addTimed(household.dataDirectory, "Swimming", "2027-06-23T20:00:00.000Z", "2027-06-23T21:00:00.000Z");
  const wall = await openView(household.wall, `${household.origin}/wall/calendar?view=day&date=${date}`, wide);
  await wall.waitForFunction(() => (localStorage.getItem("openskyframe.disconnectedCalendar") ?? "").includes("Whole day 18"));
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await household.stopServer();
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  await settled(wall);
  const opened = await measured(wall);
  t.diagnostic(JSON.stringify(opened));
  assert.ok(opened.allDayHeight > opened.shared / 2);
  assert.ok(Math.abs(opened.foot - opened.hours - opened.shared / 2) <= 4);
  await scrollTo(wall, 0);
  const top = await measured(wall);
  await scrollTo(wall, 60);
  assert.equal((await measured(wall)).allDayTop, top.allDayTop! - 60, "the all-day events scroll away with the hours");
});
