// The week, day and agenda views as the design system's tokens size and mark them, where only a browser can show it: at
// the calendar's least size, with colours removed, and on the disconnected calendar page (#134). The walk of
// touch-target-walk.ts covers the same views in each theme and in reduced-effects mode.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { sizes, toolbarHeight } from "../../src/design-tokens.ts";
import { defaultRegions, prepareWallLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";
import { widgetFonts } from "./widget-layout.ts";

const minimumTarget = 48;

/** Stores timed events, each a title and its start and end instants, straight into the household. */
function storeTimedEvents(dataDirectory: string, events: [title: string, startsAt: string, endsAt: string][]) {
  const database = new DatabaseSync(join(dataDirectory, "household.sqlite3"));
  try {
    const insert = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')`);
    for (const [index, [title, startsAt, endsAt]] of events.entries()) insert.run(`7a8b9c0d-000${index}-4f60-8a9b-1c2d3e4f5a6b`, startsAt, endsAt, title);
  } finally {
    database.close();
  }
}

/** The width and height of each block, and of each block's link, by what it says. */
function blockSizes(page: Page, selector: string) {
  return page.locator(selector).evaluateAll((items) => items.flatMap((item) => [item, ...item.querySelectorAll("a")].map((element) => {
    const { width, height } = element.getBoundingClientRect();
    return { says: `${element.localName} ${item.querySelector(".event-title")?.textContent ?? item.textContent}`, width, height };
  })));
}

test("at the calendar's least size, 1,120 by 620, two columns in a day of the week view and six columns in the day view are each a touch target wide", { timeout: 60_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  // On Wednesday June 23, 2027 two events overlap in the morning and six in the afternoon (America/Chicago, UTC-5).
  storeTimedEvents(household.dataDirectory, [
    ["Swimming", "2027-06-23T14:00:00.000Z", "2027-06-23T16:00:00.000Z"], ["Optician", "2027-06-23T14:30:00.000Z", "2027-06-23T16:30:00.000Z"],
    ...Array.from({ length: 6 }, (_, index): [string, string, string] => [`Lesson ${index + 1}`, "2027-06-23T20:00:00.000Z", "2027-06-23T21:00:00.000Z"]),
  ]);
  const wall = await replaceWithNewPage(household.wall);
  // The centre's least size beside the frame's margins, clear of the navigation bar as tall as the frame counts it, and
  // the gap above it; no region fits.
  await wall.setViewportSize({ width: 1120 + 2 * 24, height: 620 + 2 * 24 + sizes.frame.navigationBar + 16 });
  const drawnAtLeastSize = async () => {
    const [toolbar, calendar, bar] = await Promise.all(["[data-toolbar]", "[data-paired-calendar]", "nav.navigation-bar"].map((part) => wall.locator(part).boundingBox()));
    assert.ok(toolbar && calendar && bar);
    assert.deepEqual([calendar.width, bar.y - 16 - toolbar.y], [1120, 620]);
  };

  await wall.goto(household.origin + "/wall/calendar?view=week&date=2027-06-23");
  await wall.getByRole("heading", { name: "June 20 – 26, 2027" }).waitFor();
  await drawnAtLeastSize();
  const inWeek = await blockSizes(wall, ".blocks > li[data-columns='2']");
  assert.deepEqual(inWeek.filter(({ says }) => says.startsWith("li")).map(({ says }) => says), ["li Swimming", "li Optician", "li Lesson 1", "li 5 more"]);
  assert.deepEqual(inWeek.filter(({ width, height }) => width < minimumTarget || height < minimumTarget), []);

  await wall.getByRole("link", { name: "Wednesday, June 23, 2027", exact: true }).click();
  await wall.getByRole("heading", { name: "Wednesday, June 23, 2027" }).waitFor();
  await drawnAtLeastSize();
  const inDay = await blockSizes(wall, ".blocks > li[data-columns='6']");
  assert.equal(inDay.filter(({ says }) => says.startsWith("li Lesson")).length, 6);
  assert.deepEqual(inDay.filter(({ width, height }) => width < minimumTarget || height < minimumTarget), []);
});

/** The navigation bar as Firefox laid it out in a font: what it says, how tall it is, its rows, and what in it is out of its room or too small to press. */
function measureNavigationBar(font: string) {
  document.documentElement.style.fontFamily = `"${font}"`;
  // The font is there when its text is as wide whichever font stands behind it.
  const context = document.createElement("canvas").getContext("2d")!;
  const [overMonospace, overSerif] = ["monospace", "serif"].map((behind) => {
    context.font = `600 18px "${font}", ${behind}`;
    return context.measureText("Calendar editing permitted").width;
  });
  const bar = document.querySelector<HTMLElement>("nav.navigation-bar")!;
  const box = bar.getBoundingClientRect();
  const items = Array.from(bar.children, (item) => ({ says: item.textContent!.trim(), box: item.getBoundingClientRect() }));
  const controls = Array.from(bar.querySelectorAll("a, button"), (control) => ({ says: control.textContent!.trim(), box: control.getBoundingClientRect() }));
  return {
    fontThere: overMonospace === overSerif, height: box.height, says: items.map(({ says }) => says),
    rows: new Set(items.map(({ box }) => Math.round((box.top + box.bottom) / 2))).size,
    outside: items.filter((item) => item.box.left < box.left || item.box.right > box.right).map(({ says }) => says),
    controls: controls.map(({ says, box: { width, height } }) => ({ says, width, height })),
    // What the bar's one row would have left of the room the centre gives it.
    spare: Math.round(bar.parentElement!.querySelector("main [data-paired-calendar]")!.getBoundingClientRect().width - box.width),
  };
}

// #415: the bar is widest while a wall PIN is set, which adds "Edit layout", the calendar is shown alone, which names
// the switch "Show widgets", and wall editing is permitted. Its room is the centre's width, which is the calendar's least
// at 1,168 px wide, and again in the narrowest window with room for the right region beside the calendar.
test("at the calendar's least size the navigation bar is one row, each control a touch target, with and without a wall PIN, with the default fonts and DejaVu Sans", { timeout: 60_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t);
  let wall = paired;
  const height = 620 + 2 * 24 + sizes.frame.navigationBar + 16;
  // The default layout's right region, of medium width, and the gap beside it.
  const beside = sizes.frame.gap + sizes.frame.sideRegion.medium;
  const expectOneRow = async (state: string, says: string[], windows: [width: number, regions: number][]) => {
    wall = await replaceWithNewPage(wall, origin + "/wall/calendar?month=2027-06");
    for (const [width, regions] of windows) {
      await wall.setViewportSize({ width, height });
      assert.equal(await wall.locator("[data-region]").filter({ visible: true }).count(), regions, `${state}, ${width} px: regions shown`);
      assert.equal((await wall.locator("[data-paired-calendar]").boundingBox())?.width, 1120, `${state}, ${width} px: the calendar's width`);
      for (const font of widgetFonts) {
        const bar = await wall.evaluate(measureNavigationBar, font);
        const name = `${state}, ${width} px wide, ${font}`;
        t.diagnostic(`${name}: ${bar.rows} row(s), ${bar.height} px tall, ${bar.spare} px spare`);
        assert.ok(bar.fontThere, `${font} is not installed`);
        assert.deepEqual(bar.says, says, name);
        assert.deepEqual([bar.rows, bar.height, bar.outside], [1, sizes.frame.navigationBar, []], `${name}: rows, height and what is outside the bar`);
        assert.deepEqual(bar.controls.filter((control) => control.width < minimumTarget || control.height < minimumTarget), [], name);
      }
    }
  };
  const destinations = ["Calendar", "Chores", "Lists", "Meals"];
  const least = 1120 + 2 * 24;

  await expectOneRow("no wall PIN", [...destinations, "About", "Hide widgets", "Calendar editing permitted"], [[least, 0], [least + beside, 1]]);
  await admin.goto(origin + "/admin");
  await admin.getByLabel("Wall PIN", { exact: true }).fill("2468");
  await admin.getByRole("button", { name: "Set wall PIN" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall PIN saved." }).waitFor();
  await expectOneRow("a wall PIN", [...destinations, "Edit layout", "About", "Hide widgets", "Calendar editing permitted"], [[least, 0], [least + beside, 1]]);
  await wall.getByRole("button", { name: "Hide widgets" }).click();
  await wall.getByRole("button", { name: "Show widgets" }).waitFor();
  await expectOneRow("a wall PIN, the calendar alone", [...destinations, "Edit layout", "About", "Show widgets", "Calendar editing permitted"], [[least, 0]]);
});

test("a busy-only block differs from a full-detail one in its text, and the current date and the selected view each carry a mark that is there with colours removed, in the week, day and agenda views", { timeout: 60_000 }, async (t) => {
  const { admin, wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  // One event in the next day or so, which gives the agenda a date besides today.
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  storeTimedEvents(dataDirectory, [["Optician", tomorrow, new Date(Date.parse(tomorrow) + 60 * 60 * 1000).toISOString()],
    ["Swimming", "2027-06-23T14:00:00.000Z", "2027-06-23T16:00:00.000Z"]]);
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });

  // Whether a date carries the bar of the current date, read from its shadow's geometry, which stays when its colour does not,
  // and the border it has in its place with colours removed.
  const marks = async (date: string, holder: string) => {
    const bar = await wall.locator(holder).first().evaluate((element) => getComputedStyle(element).boxShadow.replace(/rgba?\([^)]*\)/g, "").trim());
    await wall.emulateMedia({ forcedColors: "active" });
    const border = await wall.locator(date).first().evaluate((element) => getComputedStyle(element).borderTopStyle);
    await wall.emulateMedia({ forcedColors: "none" });
    return { bar, border };
  };
  const marked = (bar: string) => ({ bar, border: "solid" });
  const unmarked = { bar: "none", border: "none" };

  await wall.goto(origin + "/wall/calendar?view=week");
  await wall.locator(".week h2 time[aria-current]").waitFor();
  assert.deepEqual(await marks(".week h2 time[aria-current]", ".week h2:has(time[aria-current])"), marked("0px 4px 0px 0px inset"));
  assert.deepEqual(await marks(".week h2 time:not([aria-current])", ".week h2:not(:has(time[aria-current]))"), unmarked);
  await wall.goto(origin + "/wall/calendar?view=agenda");
  await wall.locator(".agenda time[aria-current]").waitFor();
  assert.deepEqual(await marks(".agenda h2 time[aria-current]", ".agenda > li:has(time[aria-current])"), marked("4px 0px 0px 0px inset"));
  assert.deepEqual(await marks(".agenda h2 time:not([aria-current])", ".agenda > li:not(:has(time[aria-current]))"), unmarked);
  await wall.goto(origin + "/wall/calendar?view=day");
  await wall.locator(".day-view h2 time[aria-current]").waitFor();
  assert.deepEqual(await marks(".day-view h2 time", ".day-view h2"), marked("4px 0px 0px 0px inset"));
  await wall.goto(origin + "/wall/calendar?view=day&date=2027-06-23");
  await wall.getByRole("heading", { name: "Wednesday, June 23, 2027" }).waitFor();
  assert.deepEqual(await marks(".day-view h2 time", ".day-view h2"), unmarked);

  // The selected view is underlined, with colours or without, and no other view is.
  for (const view of ["Week", "Day", "Agenda"]) {
    await wall.getByRole("link", { name: view, exact: true }).click();
    await wall.locator(`.view-selector a[aria-current]`, { hasText: view }).waitFor();
    for (const forcedColors of ["none", "active"] as const) {
      await wall.emulateMedia({ forcedColors });
      const lines = await wall.locator(".view-selector a").evaluateAll((links) => links.map((link) => [link.textContent, getComputedStyle(link).textDecorationLine]));
      assert.deepEqual(lines, ["Month", "Week", "Day", "Agenda"].map((name) => [name, name === view ? "underline" : "none"]), `${view}, forced colours ${forcedColors}`);
    }
    await wall.emulateMedia({ forcedColors: "none" });
  }

  // The same event's block with its details, and then on a busy-only calendar.
  const said = async () => {
    const page = await replaceWithNewPage(opened, origin + "/wall/calendar?view=day&date=2027-06-23");
    opened = page;
    const block = page.locator(".blocks > li");
    await block.waitFor();
    return (await block.innerText()).replace(/\s+/g, " ").trim();
  };
  let opened = wall;
  assert.equal(await said(), "Swimming 9:00 AM – 11:00 AM");
  await admin.getByLabel("Calendar visibility").selectOption({ label: "Busy only" });
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  assert.equal(await said(), "Busy 9:00 AM – 11:00 AM");
});

test("the disconnected calendar page draws each block and bar of a week view's snapshot at the size the live page draws it", { timeout: 60_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  storeTimedEvents(household.dataDirectory, [
    ["Swimming", "2027-06-23T14:00:00.000Z", "2027-06-23T16:00:00.000Z"], ["Optician", "2027-06-23T14:30:00.000Z", "2027-06-23T16:30:00.000Z"],
    ["Parcel", "2027-06-24T14:00:00.000Z", "2027-06-24T14:10:00.000Z"], ["Camp", "2027-06-21T14:00:00.000Z", "2027-06-23T14:00:00.000Z"],
  ]);
  // The disconnected page has no regions, so the live one is drawn without them: the calendar is as wide on both.
  withDatabase(household.dataDirectory, (database) => prepareWallLayout(database).storeRegions({
    ...defaultRegions, right: { ...defaultRegions.right, on: false },
  }));
  const wall = await replaceWithNewPage(household.wall);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(household.origin + "/wall/calendar?view=week&date=2027-06-23");
  await wall.getByRole("heading", { name: "June 20 – 26, 2027" }).waitFor();
  assert.equal(await wall.locator("[data-region]").count(), 0);
  const drawn = () => wall.locator(".blocks > li, .lanes > li").evaluateAll((items) => items.map((item) => {
    const { width, height } = item.getBoundingClientRect();
    const { fontSize, padding, margin } = getComputedStyle(item);
    const round = (length: number) => Math.round(length * 100) / 100;
    return { title: item.querySelector(".event-title")?.textContent, width: round(width), height: round(height), fontSize, padding, margin };
  }));
  const live = await drawn();
  assert.deepEqual(live.map(({ title }) => title), ["Camp", "Swimming", "Optician", "Parcel"]);

  await wall.waitForFunction(() => (localStorage.getItem("openskyframe.disconnectedCalendar") ?? "").includes("Parcel"));
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  await household.stopServer();
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  await wall.getByText("Parcel", { exact: true }).waitFor();
  assert.deepEqual(await drawn(), live);
});

// F12 of the accessibility record: a week view's date headings show the weekday and date in full, as their links'
// names hold them, where their column has room, at the reference screen on two lines; in a narrower column, at the
// calendar's least size, they show the short form. Either way each heading, and its link's focus outline, is whole.
test("a week view's date headings show their full date at 1920 by 1080 and their short form at the calendar's least size, whole, in a crowded week with six columns in a day", { timeout: 60_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  // On Wednesday June 23, 2027 two events overlap in the morning and six in the afternoon (America/Chicago, UTC-5).
  storeTimedEvents(household.dataDirectory, [
    ["Swimming", "2027-06-23T14:00:00.000Z", "2027-06-23T16:00:00.000Z"], ["Optician", "2027-06-23T14:30:00.000Z", "2027-06-23T16:30:00.000Z"],
    ...Array.from({ length: 6 }, (_, index): [string, string, string] => [`Lesson ${index + 1}`, "2027-06-23T20:00:00.000Z", "2027-06-23T21:00:00.000Z"]),
  ]);
  const wall = await replaceWithNewPage(household.wall);
  const headings = () => wall.locator(".week h2").evaluateAll((items) => items.map((heading) => {
    const shown = [...heading.querySelectorAll<HTMLElement>("time > span")].find((form) => form.checkVisibility());
    const link = heading.querySelector("a");
    const box = heading.getBoundingClientRect();
    const range = document.createRange();
    if (shown) range.selectNodeContents(shown);
    const text = range.getBoundingClientRect();
    // The focus outline: 3 px wide, 3 px outside the link.
    const ring = link?.getBoundingClientRect();
    const inside = (inner: { left: number; right: number; top: number; bottom: number }, grow: number) => inner.left - grow >= box.left - 0.5
      && inner.right + grow <= box.right + 0.5 && inner.top - grow >= box.top - 0.5 && inner.bottom + grow <= box.bottom + 0.5;
    return {
      says: shown?.textContent ?? "", width: Math.round(box.width), height: Math.round(box.height), linkHeight: Math.round(ring?.height ?? 0),
      lines: new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size,
      whole: !!shown && inside(text, 0) && !!ring && inside(ring, 6),
    };
  }));

  for (const [screen, viewport, expected] of [
    ["1920 by 1080", { width: 1920, height: 1080 }, ["Sunday, June 20", "Monday, June 21", "Tuesday, June 22", "Wednesday, June 23", "Thursday, June 24", "Friday, June 25", "Saturday, June 26"]],
    ["the calendar's least size", { width: 1120 + 2 * 24, height: 620 + 2 * 24 + sizes.frame.navigationBar + 16 }, ["Sun 20", "Mon 21", "Tue 22", "Wed 23", "Thu 24", "Fri 25", "Sat 26"]],
  ] as const) {
    await wall.setViewportSize(viewport);
    await wall.goto(household.origin + "/wall/calendar?view=week&date=2027-06-23");
    await wall.getByRole("heading", { name: "June 20 – 26, 2027" }).waitFor();
    const shown = await headings();
    t.diagnostic(`${screen}: ${shown.map(({ says, width, height, linkHeight, lines }) => `${says} ${width} x ${height} px, link ${linkHeight} px, ${lines} line${lines === 1 ? "" : "s"}`).join("; ")}`);
    assert.deepEqual(shown.map(({ says }) => says), expected, screen);
    assert.deepEqual(shown.filter(({ whole }) => !whole).map(({ says }) => says), [], `${screen}: expected every date heading and its focus outline whole`);
  }
});

// The owner's decision on today's week date heading: at 1920 x 1080 with the default regions, today's date is filled
// and in heavier type, and its side padding made a long date, such as "September 30", wrap to three lines in the
// heading's 88 px. Today's mark is slim at its sides in the week view alone, so the full date takes two lines with the
// usual fonts. Where it still takes three, as with wider fonts (DejaVu), the row of the week's headings grows to hold
// them and the focus outline, and the lanes, the timed regions and the sticky band under the headings move down with it.
// The server marks today by its own clock, so each date is marked as today here as the server marks it (`aria-current`
// on the heading's time): the stylesheet and the page's script alone decide how the heading is drawn. 2026 is the year
// of the widest case, as September 30 is a Wednesday, the longest weekday; an all-day event on it gives its week a lane.
test("today's week date heading shows its full date, with its link and focus outline inside it, at 1920 by 1080 on every date of the year, and the week's grid follows the headings' height", { timeout: 180_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  withDatabase(household.dataDirectory, (database) => database.exec(`
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
    VALUES ('7d8e9f00-0001-4f60-8a9b-1c2d3e4f5a90', 'all-day', '2026-09-30', '2026-10-01', 'Away day', '', '', NULL)`));
  const wall = await replaceWithNewPage(household.wall);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  // Opens the week of a date with each of its dates marked as today, and measures each heading and the grid under them.
  const weekAsToday = async (date: string) => {
    await wall.goto(`${household.origin}/wall/calendar?view=week&date=${date}`);
    await wall.locator(".week h2").first().waitFor();
    await wall.locator(".week h2 time").evaluateAll((times) => { for (const time of times) time.setAttribute("aria-current", "date"); });
    // The page's script measures the headings again once they change size, before the next frame is drawn.
    await wall.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    return wall.locator(".week-view").evaluate((week) => {
      const pixels = (value: string) => {
        const probe = week.appendChild(document.createElement("div"));
        probe.style.height = value;
        const height = probe.getBoundingClientRect().height;
        probe.remove();
        return height;
      };
      const least = pixels("var(--week-date-heading)");
      const needed = pixels("var(--week-date-heading-needed)");
      const lane = pixels("var(--week-lane)");
      const lanes = Number(week.getAttribute("data-lanes"));
      const band = parseFloat(getComputedStyle(week, "::before").height);
      const headings = [...week.querySelectorAll<HTMLElement>(".week h2")].map((heading) => {
        const time = heading.querySelector("time")!;
        const full = heading.querySelector<HTMLElement>(".full-date")!;
        const link = heading.querySelector("a")!;
        const box = heading.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(full);
        const text = range.getBoundingClientRect();
        const ring = link.getBoundingClientRect();
        // The focus outline: 3 px wide, 3 px outside the link.
        const inside = (inner: DOMRect, grow: number) => inner.left - grow >= box.left - 0.5 && inner.right + grow <= box.right + 0.5
          && inner.top - grow >= box.top - 0.5 && inner.bottom + grow <= box.bottom + 0.5;
        const style = getComputedStyle(time);
        const blocks = heading.parentElement!.querySelector(".blocks")!.getBoundingClientRect();
        const firstLane = heading.parentElement!.querySelector(".lanes > li")?.getBoundingClientRect();
        return {
          date: time.dateTime, says: full.checkVisibility() ? full.textContent ?? "" : "",
          lines: new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size,
          height: box.height,
          whole: inside(text, 0) && inside(ring, 6),
          // Today is told by more than its colour: a fill and heavier type.
          marked: style.fontWeight === "700" && style.backgroundColor !== "rgba(0, 0, 0, 0)",
          // The timed region starts under the headings and the lanes, and the first lane's bar lies in its row under the headings.
          aligned: Math.abs(blocks.top - (box.bottom + lanes * lane)) <= 1
            && (!firstLane || (firstLane.top >= box.bottom - 0.5 && firstLane.bottom <= box.bottom + lane + 0.5)),
        };
      });
      return { least, needed, band, lane, lanes, headings };
    });
  };
  // The default fonts: any but DejaVu Sans, with which "Wednesday, September 30" takes a third line (F12 of the
  // accessibility record), as on the CI runners. Told by the width the heading's font gives a date against the width
  // DejaVu Sans gives it; where DejaVu Sans is missing, the heading's font is named in its place, and this is not checked.
  await wall.goto(`${household.origin}/wall/calendar?view=week&date=2026-09-30`);
  const defaultFonts = await wall.locator(".week h2").first().evaluate((heading) => {
    const context = document.createElement("canvas").getContext("2d")!;
    const width = (family: string) => {
      context.font = `700 20px ${family}`;
      return context.measureText("Wednesday, September 30").width;
    };
    return width(getComputedStyle(heading).fontFamily) !== width('"DejaVu Sans"');
  });
  t.diagnostic(defaultFonts ? "The default fonts: every date's heading is held to two lines in the least row" : "DejaVu Sans: a heading may take a third line");
  let tallest = 0;
  const assertWhole = (week: Awaited<ReturnType<typeof weekAsToday>>, dates: (date: string) => boolean) => {
    const { least, needed, band, lane, lanes, headings } = week;
    const shown = headings.filter(({ date }) => dates(date));
    // With the default fonts, every date as today takes at most two lines, and it and its link's focus outline lie in
    // the row at its least height, 88 px, which the script did not need to grow: what the page draws without its
    // script (F12, the owner's choice).
    if (defaultFonts) {
      assert.deepEqual(shown.filter(({ lines, height, whole }) => lines > 2 || Math.abs(height - least) > 0.5 || !whole)
        .map(({ date, lines, height }) => `${date}: ${lines} lines, ${height} px`), [], `Expected every date in two lines in ${least} px`);
      assert.ok(needed <= least + 0.5, `Expected the headings to need no more than ${least} px, got ${needed}`);
    }
    assert.deepEqual(shown.filter(({ says, whole, marked, aligned }) => !says || !whole || !marked || !aligned), [],
      "Expected each date marked as today in full, whole with its focus outline, filled in heavier type, with the grid aligned under it");
    const heights = headings.map(({ height }) => height);
    assert.ok(Math.max(...heights) - Math.min(...heights) <= 0.5, `Expected the week's headings one height, got ${heights.join(", ")}`);
    assert.ok(Math.abs(band - (heights[0] + lanes * lane)) <= 1, `Expected the band under the headings ${heights[0]} + ${lanes} lanes tall, got ${band}`);
    // The row is its least height while every heading holds its date in two lines, and grows only when one takes three.
    if (headings.every(({ lines }) => lines <= 2)) assert.ok(Math.abs(heights[0] - least) <= 0.5, `Expected ${least} px, got ${heights[0]}`);
    else assert.ok(heights[0] > least);
    tallest = Math.max(tallest, heights[0]);
  };

  const september = await weekAsToday("2026-09-30");
  const thirtieth = september.headings.find(({ date }) => date === "2026-09-30");
  assert.ok(thirtieth);
  t.diagnostic(`September 30: "${thirtieth.says}", ${thirtieth.lines} lines, heading ${thirtieth.height} px, ${september.lanes} lane`);
  assert.equal(thirtieth.says, "Wednesday, September 30");
  assert.equal(september.lanes, 1);
  assertWhole(september, (date) => date === "2026-09-30");

  // Every week of 2026, from the week of January 1 to the week of December 31: every date of every month as today.
  for (let first = Date.UTC(2025, 11, 28); first <= Date.UTC(2026, 11, 27); first += 7 * 86_400_000) {
    assertWhole(await weekAsToday(new Date(first).toISOString().slice(0, 10)), (date) => date.startsWith("2026"));
  }
  t.diagnostic(`The tallest row of week date headings: ${tallest} px`);
});

// The meal overlay on a crowded date of a six-week month at the reference screen (owner's ruling on the spec #86
// flow-down): a date's meal lines sit outside its entries, so that they count neither toward the entries it draws nor
// in its "+N more", and every one of them is shown, a touch target each. They take room from the entries its week
// holds (#134), and where they need more than the week's share, its row is taller for them and the centre scrolls.
test("on a crowded date of a six-week month at 1920 by 1080, the meal overlay shows every meal, each a touch target, outside the date's entries, whose \"+N more\" counts its events alone", { timeout: 60_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  // October 2027 starts on a Friday and has 31 days: six weeks. Wednesday October 20 holds seven events from 8:00 AM
  // in America/Chicago (UTC-5) and all four meal slots, with the overlay shown.
  storeTimedEvents(household.dataDirectory, Array.from({ length: 7 }, (_, index): [string, string, string] =>
    [`Errand ${index + 1}`, `2027-10-20T${13 + index}:00:00.000Z`, `2027-10-20T${13 + index}:30:00.000Z`]));
  const meals = [["breakfast", "Pancakes and fruit"], ["lunch", "Leftover soup"], ["dinner", "Tacos, rice and salad"], ["snack", "Apples and peanut butter"]];
  withDatabase(household.dataDirectory, (database) => {
    const insert = database.prepare("INSERT INTO meal_slots (date, slot, entry, revision) VALUES (?, ?, ?, ?)");
    for (const [index, [slot, entry]] of meals.entries()) insert.run("2027-10-20", slot, entry, `9a8b7c6d-000${index}-4e5f-8a9b-0c1d2e3f4a5b`);
    database.prepare("INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)").run();
  });
  const wall = await replaceWithNewPage(household.wall);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(household.origin + "/wall/calendar?month=2027-10");
  await wall.getByRole("heading", { name: "October 2027" }).waitFor();
  assert.equal(await wall.locator("tbody tr").count(), 6);

  const cell = wall.getByRole("cell").filter({ has: wall.locator('time.day-number[datetime="2027-10-20"]') });
  const drawn = await cell.getByRole("link", { name: /^Errand \d,/ }).count();
  assert.ok(drawn < 7, `Expected October 20 to hide some of its seven events, it draws ${drawn}`);
  assert.equal(await cell.getByRole("link", { name: `${7 - drawn} more events, Wednesday, October 20`, exact: true }).innerText(), `+${7 - drawn} more`);
  const shown = cell.getByRole("list", { name: "Meals" }).getByRole("link");
  assert.deepEqual(await shown.allInnerTexts().then((texts) => texts.map((text) => text.replace(/\s+/g, " "))),
    ["Breakfast Pancakes and fruit", "Lunch Leftover soup", "Dinner Tacos, rice and salad", "Snack Apples and peanut butter"]);
  for (const meal of await shown.all()) {
    await meal.scrollIntoViewIfNeeded();
    const box = await meal.boundingBox();
    assert.ok(box && box.width >= minimumTarget && box.height >= minimumTarget, `${await meal.innerText()} is ${box?.width} x ${box?.height}`);
  }
  // Nothing scrolls sideways; the centre scrolls down to the rows below the crowded date's.
  assert.equal(await wall.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  const row = await wall.getByRole("row").filter({ has: wall.locator('time.day-number[datetime="2027-10-20"]') }).boundingBox();
  t.diagnostic(`the crowded date's week row is ${row?.height} px high with four meals shown`);
});

/** Stores all-day events of one date each, and meal entries, straight into the household, and shows the meal overlay. */
function storeAllDayEventsAndMeals(dataDirectory: string, allDay: [title: string, date: string, dateAfter: string][], meals: [date: string, slot: string, entry: string][]) {
  withDatabase(dataDirectory, (database) => {
    const event = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES (?, 'all-day', ?, ?, ?, '', '', NULL)`);
    for (const [index, [title, date, dateAfter]] of allDay.entries()) event.run(`8b9c0d1e-000${index}-4f60-8a9b-1c2d3e4f5a6b`, date, dateAfter, title);
    const meal = database.prepare("INSERT INTO meal_slots (date, slot, entry, revision) VALUES (?, ?, ?, ?)");
    for (const [index, [date, slot, entry]] of meals.entries()) meal.run(date, slot, entry, `9a8b7c6d-${String(index).padStart(4, "0")}-4e5f-8a9b-0c1d2e3f4a5b`);
    database.prepare("INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)").run();
  });
}

/** Fills Wednesday, June 23, 2027: four all-day events, timed events from 8:00 AM in America/Chicago (UTC-5) to 9:00 PM and every meal slot. */
function storeFullDate(dataDirectory: string) {
  storeTimedEvents(dataDirectory, Array.from({ length: 7 }, (_, index): [string, string, string] =>
    [`Errand ${index + 1}`, new Date(Date.UTC(2027, 5, 23, 13 + 2 * index)).toISOString(), new Date(Date.UTC(2027, 5, 23, 14 + 2 * index)).toISOString()]));
  storeAllDayEventsAndMeals(dataDirectory, ["School fair", "Bin day", "Car service", "Library books"].map((title) => [title, "2027-06-23", "2027-06-24"]), [
    ["2027-06-23", "breakfast", "Pancakes and fruit"], ["2027-06-23", "lunch", "Leftover soup"], ["2027-06-23", "dinner", "Tacos, rice and salad"],
    ["2027-06-23", "snack", "Apples and peanut butter"], ["2027-06-20", "dinner", "Roast chicken, potatoes and green beans"], ["2027-06-26", "dinner", "Pizza"],
  ]);
}

// The meal overlay in the other views at the reference screen (#179): each meal is a touch target in its date's place,
// after the date's events and clear of them. Meals have no limit, so the diagnostics say what room a date with every
// slot filled leaves the events under it.
test("at 1920 by 1080, with four all-day events, seven timed events and four meals on one date, the week, day and agenda views draw every meal whole as a touch target after the date's all-day events, over no other entry, and every timed event can be scrolled to", { timeout: 90_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  storeFullDate(household.dataDirectory);
  let wall = household.wall;
  for (const view of ["week", "day", "agenda"]) {
    wall = await replaceWithNewPage(wall, `${household.origin}/wall/calendar?view=${view}&date=2027-06-23`);
    await wall.setViewportSize({ width: 1920, height: 1080 });
    await wall.getByRole("list", { name: "Meals" }).first().waitFor();
    const drawn = await wall.evaluate(async () => {
      for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      const box = (element: Element) => element.getBoundingClientRect();
      const meals = [...document.querySelectorAll<HTMLElement>(".meals a")].map((link) => ({
        says: link.innerText.replace(/\s+/g, " "), list: link.closest("li:has(> h2), .day-view")!, box: box(link), cut: link.scrollWidth > link.clientWidth || link.scrollHeight > link.clientHeight,
      }));
      const problems: string[] = [];
      for (const [index, { says, list, box: meal, cut }] of meals.entries()) {
        if (meal.width < 48 || meal.height < 48) problems.push(`${says} is ${meal.width} by ${meal.height}`);
        if (cut) problems.push(`${says} is cut off`);
        // An agenda date's heading stands beside what is under it.
        const above = [...list.querySelectorAll(":scope:not(.agenda > li) > h2, .lanes > li, .events > li")];
        for (const element of above) if (box(element).bottom > meal.top + 0.5) problems.push(`${says} is not under "${element.textContent?.trim().slice(0, 20)}"`);
        for (const { says: other, box: another } of meals.slice(index + 1)) {
          if (meal.left < another.right && another.left < meal.right && meal.top < another.bottom && another.top < meal.bottom) problems.push(`${says} lies over ${other}`);
        }
        // In the column of its date, or of its date's other entries.
        const column = list.querySelector(document.querySelector(".week") ? ":scope > h2" : ".events");
        if (column && (meal.left < box(column).left - 0.5 || meal.right > box(column).right + 0.5)) problems.push(`${says} lies outside its column`);
        const hours = document.querySelector(".hours");
        if (hours && meal.bottom > box(hours.querySelector("li")!).top + 0.5) problems.push(`${says} reaches into the timed region`);
      }
      const scrolls = document.querySelector(".week-view, .meals-and-hours") ?? document.querySelector("main")!;
      const foot = Math.min(box(document.querySelector("nav.navigation-bar")!).top, box(scrolls).bottom);
      const hours = [...document.querySelectorAll(".hours > li")].filter((hour) => box(hour).bottom <= foot).length;
      const blocksIn = [...document.querySelectorAll(".blocks > li")].filter((block) => box(block).bottom <= foot).length;
      const lastBlock = [...document.querySelectorAll(".blocks > li")].at(-1);
      lastBlock?.scrollIntoView({ block: "nearest" });
      const last = lastBlock && box(lastBlock);
      if (last && (last.bottom > foot + 0.5 || last.top < box(scrolls).top)) problems.push("the last timed event cannot be scrolled to");
      scrolls.scrollTop = 0;
      return { says: meals.map(({ says }) => says), problems, hours, blocksIn, timedRegion: document.querySelector(".timed-region") && Math.round(foot - box(scrolls).top) };
    });
    assert.deepEqual(drawn.problems, [], view);
    const wednesday = ["Breakfast Pancakes and fruit", "Lunch Leftover soup", "Dinner Tacos, rice and salad", "Snack Apples and peanut butter"];
    assert.deepEqual(drawn.says, { week: ["Dinner Roast chicken, potatoes and green beans", ...wednesday, "Dinner Pizza"], day: wednesday, agenda: [...wednesday, "Dinner Pizza"] }[view]);
    t.diagnostic(`${view}: ${drawn.hours} whole hours and ${drawn.blocksIn} of 7 timed events in sight as it opens${drawn.timedRegion ? `, the timed region ${drawn.timedRegion} px clear of the navigation bar` : ""}`);
  }
});

// A date's meals have no limit, so in the day view they scroll away with the hours, as in the week view, and never keep
// the hours under the navigation bar (#179, the owner's ruling).
test("at 1920 by 1080 with text at 200%, the day view of a date with four all-day events, seven timed events and four meals scrolls to each meal and each timed event, whole and clear of the navigation bar, and opens at its first meal", { timeout: 60_000 }, async (t) => {
  const household = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 }, textSize: 200 });
  storeFullDate(household.dataDirectory);
  const wall = await replaceWithNewPage(household.wall, `${household.origin}/wall/calendar?view=day&date=2027-06-23`);
  await wall.getByRole("list", { name: "Meals" }).waitFor();
  const entries = await wall.evaluate(async () => {
    for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
    // Whole: nothing lies over it at its corners or its middle.
    const whole = (element: Element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      const points = [[left + 9, top + 9], [right - 9, top + 9], [(left + right) / 2, (top + bottom) / 2], [left + 9, bottom - 9], [right - 9, bottom - 9]];
      return points.every(([x, y]) => element.contains(document.elementFromPoint(x, y)));
    };
    const opensAt = [...document.querySelectorAll(".meals a")].slice(0, 1).map((meal) => meal.getBoundingClientRect().top < document.querySelector("nav.navigation-bar")!.getBoundingClientRect().top);
    return { opensAt, reached: [...document.querySelectorAll<HTMLElement>(".meals a, .blocks > li")].map((entry) => {
      entry.scrollIntoView({ block: "nearest" });
      return `${entry.innerText.trim().split(/\s+/).slice(0, 2).join(" ")}: ${whole(entry) ? "whole" : "covered"}`;
    }) };
  });
  assert.deepEqual(entries, { opensAt: [true], reached: ["Breakfast Pancakes", "Lunch Leftover", "Dinner Tacos,", "Snack Apples",
    ...Array.from({ length: 7 }, (_, index) => `Errand ${index + 1}`)].map((entry) => `${entry}: whole`) });
});

// The meal overlay's toggle sits after the view selector in the toolbar's row of controls, and the month view's toolbar
// keeps its one fixed height, one row, 72 px, at the reference screen with it, pressed or not (owner's decision on
// the spec #86 flow-down: "Show meals" and "Hide meals" were too long for the row). navigation-bar.test.ts measures it
// in every month of 2027, editing permitted and read-only; this presses it.
test("at 1920 by 1080 the month view's toolbar is its one row of 72 px with the Meals toggle button after the view selector, pressed and not, whose pressed state shows by more than colour", { timeout: 60_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  const wall = await replaceWithNewPage(household.wall);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(household.origin + "/wall/calendar?month=2027-10");
  await wall.getByRole("heading", { name: "October 2027" }).waitFor();
  const toolbar = wall.getByRole("navigation", { name: "Calendar navigation" });
  const looks = (button: ReturnType<typeof wall.locator>) => button.evaluate((element) => {
    const style = getComputedStyle(element);
    return { weight: style.fontWeight, line: style.textDecorationLine };
  });
  const looked: Record<string, unknown> = {};
  for (const pressed of [false, true]) {
    const toggle = toolbar.getByRole("button", { name: "Meals on the calendar", exact: true, pressed });
    await toggle.waitFor();
    const header = await wall.locator("header[data-toolbar]").boundingBox();
    assert.ok(header && Math.abs(header.height - toolbarHeight()) <= 0.05, `Expected the toolbar ${toolbarHeight()} px: ${header?.height} px, pressed ${pressed}`);
    const [heading, selector, steps, box] = await Promise.all([
      wall.locator("header[data-toolbar] h1").boundingBox(), toolbar.getByRole("group", { name: "Calendar view" }).boundingBox(),
      toolbar.locator(".month-steps").boundingBox(), toggle.boundingBox(),
    ]);
    // In the one row with the heading, after the selector and before the month steps, a gap apart.
    assert.ok(heading && selector && steps && box && Math.abs(heading.y + heading.height / 2 - (box.y + box.height / 2)) < 1 && box.x > heading.x + heading.width && Math.abs(selector.y - box.y) < 1 && Math.abs(steps.y - box.y) < 1
      && box.x > selector.x + selector.width && box.x - (selector.x + selector.width) <= 16.5 && steps.x > box.x + box.width,
      `Expected the toggle after the view selector in the toolbar's one row: ${JSON.stringify({ heading, selector, box, steps })}`);
    // Every control of the row, Add event the last, on the one row.
    const rows = await toolbar.evaluate((nav) => new Set(Array.from(nav.children, (control) => {
      const { top, bottom } = control.getBoundingClientRect();
      return Math.round((top + bottom) / 2);
    })).size);
    assert.equal(rows, 1, `Expected the controls on one row, pressed ${pressed}`);
    assert.ok(box.width >= 48 && box.height >= 48, JSON.stringify(box));
    t.diagnostic(`pressed ${pressed}: the toolbar is ${header.height} px and the toggle ${box.width} by ${box.height} px`);
    looked[String(pressed)] = await looks(toggle);
    if (!pressed) await toggle.click();
  }
  // Pressed, it is filled, bolder and underlined, as the open view's segment of the selector is.
  assert.deepEqual(looked, { false: { weight: "600", line: "none" }, true: { weight: "700", line: "underline" } });
});

// The text of a date is taken as its lines' boxes, whose corners a rounded corner cuts first. Each date is marked as
// today as the server marks it, as in the test above.
for (const textSize of [100, 200]) {
  test(`with text at ${textSize}%, today's week date heading lies inside its fill's rounded shape with even room about it, with the default fonts and DejaVu Sans, in a row no taller than its dates need`, { timeout: 90_000 }, async (t) => {
    const household = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 }, textSize });
    let wall = household.wall;
    const failures: string[] = [];
    const rows: string[] = [];
    for (const font of ["", "DejaVu Sans"]) {
      // Thursday, June 10; the widest dates, in September; and the widest weekday with a short month.
      for (const date of ["2027-06-10", "2026-09-30", "2027-05-05"]) {
        wall = await replaceWithNewPage(wall, `${household.origin}/wall/calendar?view=week&date=${date}`);
        await wall.locator(".week h2").first().waitFor();
        await wall.evaluate(async (family) => {
          if (family) document.documentElement.style.fontFamily = `"${family}"`;
          for (const time of document.querySelectorAll(".week h2 time")) time.setAttribute("aria-current", "date");
          for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
        }, font);
        const { row, least, headings } = await wall.locator(".week-view").evaluate((week) => {
          const probe = week.appendChild(document.createElement("div"));
          probe.style.height = "var(--week-date-heading)";
          const least = probe.getBoundingClientRect().height;
          probe.remove();
          const headings = [...week.querySelectorAll<HTMLElement>(".week h2")].map((heading) => {
            const time = heading.querySelector("time")!;
            const shown = [...time.querySelectorAll<HTMLElement>("span")].find((form) => form.checkVisibility())!;
            const range = document.createRange();
            range.selectNodeContents(shown);
            const lines = [...range.getClientRects()].filter(({ width }) => width > 1);
            const pill = time.getBoundingClientRect();
            const lineHeight = parseFloat(getComputedStyle(time).lineHeight);
            const tops = [...new Set(lines.map(({ top }) => Math.round(top)))];
            const radius = Math.min(parseFloat(getComputedStyle(time).borderTopLeftRadius), pill.width / 2, pill.height / 2);
            const cutOff = lines.flatMap(({ left, right, top, bottom }) => [[left, top], [right, top], [left, bottom], [right, bottom]]).filter(([x, y]) => {
              const [across, down] = [Math.max(pill.left + radius - x, x - (pill.right - radius), 0), Math.max(pill.top + radius - y, y - (pill.bottom - radius), 0)];
              return x < pill.left || x > pill.right || y < pill.top || y > pill.bottom || Math.hypot(across, down) > radius + 0.25;
            }).length;
            const text = { left: Math.min(...lines.map(({ left }) => left)), right: Math.max(...lines.map(({ right }) => right)), top: Math.min(...lines.map(({ top }) => top)), bottom: Math.max(...lines.map(({ bottom }) => bottom)) };
            return {
              says: shown.textContent, cutOff, lines: tops.length, link: heading.querySelector("a")!.getBoundingClientRect().height, spare: pill.height - tops.length * lineHeight,
              room: [text.left - pill.left, pill.right - text.right, text.top - pill.top, pill.bottom - text.bottom].map((side) => Math.round(side * 10) / 10),
            };
          });
          return { row: week.querySelector(".week h2")!.getBoundingClientRect().height, least, headings };
        });
        const name = `${font || "the default fonts"}, the week of ${date}`;
        rows.push(`${name}: a row of ${row} px; ${headings.map(({ says, lines, room }) => `${says} ${lines} lines, room ${room.join(" ")}`).join("; ")}`);
        for (const { says, cutOff, room: [left, right, top, bottom], spare } of headings) {
          if (cutOff) failures.push(`${name}: ${cutOff} corners of ${says}'s lines lie outside its fill`);
          if (Math.abs(left - right) > 1.5 || Math.abs(top - bottom) > 1.5) failures.push(`${name}: ${says} has ${left} and ${right} px beside it, ${top} and ${bottom} px above and below`);
          if (spare > 8.5) failures.push(`${name}: ${says}'s fill is ${spare} px taller than its lines`);
        }
        // The row's least height, or what its tallest date needs with a focus outline of 6 px about it.
        const needed = Math.max(least, Math.max(...headings.map(({ link }) => link)) + 12);
        if (Math.abs(row - needed) > 0.5) failures.push(`${name}: the row is ${row} px and needs ${needed}`);
      }
    }
    t.diagnostic(rows.join("\n"));
    assert.deepEqual(failures, [], "Expected today's date inside its fill, with even room about it");
  });
}
