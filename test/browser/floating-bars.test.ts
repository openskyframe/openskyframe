// The header and the navigation bar float over what a wall page scrolls (DESIGN.md §3 and §4), where only a browser can
// show that nothing stays under them: every event can be scrolled clear of both, and what the keyboard gives focus to is.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { wallListUrl } from "../../src/browser/wall-addresses.ts";
import { defaultRegions, prepareWallLayout } from "../../src/wall-layout.ts";
import { registeredWidgetTypes } from "../../src/wall-widgets.ts";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

/**
 * Events that reach every edge of what the views scroll: at the first and the last hour of June 23, 2027 and all day
 * that date (America/Chicago, UTC-5), and on the first and the last date of the month and of an agenda from June 1.
 */
function storeEvents(dataDirectory: string) {
  const database = new DatabaseSync(join(dataDirectory, "household.sqlite3"));
  try {
    const timed = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')`);
    const events: [title: string, startsAt: string, endsAt: string][] = [
      ["Milk round", "2027-06-23T05:15:00.000Z", "2027-06-23T06:00:00.000Z"], ["Swimming", "2027-06-23T17:00:00.000Z", "2027-06-23T18:00:00.000Z"],
      ["Night train", "2027-06-24T03:00:00.000Z", "2027-06-24T06:00:00.000Z"], ["Library", "2027-06-01T15:00:00.000Z", "2027-06-01T16:00:00.000Z"],
      ["Optician", "2027-06-28T15:00:00.000Z", "2027-06-28T16:00:00.000Z"], ["Football", "2027-06-28T20:00:00.000Z", "2027-06-28T21:00:00.000Z"],
      ["Fireworks", "2027-06-26T03:00:00.000Z", "2027-06-26T06:00:00.000Z"], ["Choir", "2027-06-30T15:00:00.000Z", "2027-06-30T16:00:00.000Z"], ["Book circle", "2027-06-30T23:00:00.000Z", "2027-07-01T01:00:00.000Z"],
    ];
    for (const [index, [title, startsAt, endsAt]] of events.entries()) timed.run(`7a8b9c0d-${String(index).padStart(4, "0")}-4f60-8a9b-1c2d3e4f5a6b`, startsAt, endsAt, title);
  } finally {
    database.close();
  }
}

const views = [
  // The month draws an entry or "+N more" on each of the seven dates with an event, and more as its weeks hold (#134).
  { name: "month", query: "month=2027-06", least: 7 },
  { name: "week", query: "view=week&date=2027-06-23", least: 4 },
  { name: "day", query: "view=day&date=2027-06-23", least: 3 },
  // Its hours begin at 7:00 AM, as a day's do that has nothing earlier, and end at midnight.
  { name: "day from the morning on", query: "view=day&date=2027-06-25", least: 1 },
  { name: "agenda", query: "view=agenda&date=2027-06-01", least: 6 },
];

/**
 * Scrolls each event of the view as far down and as far up as the page lets it come to rest whole, and says each whose
 * top then lies under or above the toolbar, or whose foot lies under or below the navigation bar.
 */
async function eventsKeptUnder(page: Page) {
  return page.evaluate(() => {
    const toolbar = document.querySelector("[data-toolbar]")!;
    const bar = document.querySelector("nav.navigation-bar")!;
    // An entry of a date, and not the date itself, which is an item too in the week view and holds its entries, nor
    // one a date of the month has no room to draw (#134).
    const events = Array.from(document.querySelectorAll<HTMLElement>("[data-paired-calendar] li"))
      .filter((event) => event.querySelector("a") && !event.querySelector("li, h2") && event.checkVisibility());
    const findings: string[] = [];
    for (const event of events) {
      const says = (event.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
      event.scrollIntoView({ block: "start", behavior: "instant" });
      const top = event.getBoundingClientRect().top;
      if (top < toolbar.getBoundingClientRect().bottom - 0.5) findings.push(`${says}: its top, ${top}, stays under the toolbar's foot, ${toolbar.getBoundingClientRect().bottom}`);
      event.scrollIntoView({ block: "end", behavior: "instant" });
      const { bottom } = event.getBoundingClientRect();
      const edge = bar.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_PRECEDING ? bar.getBoundingClientRect().top : innerHeight;
      if (bottom > edge + 0.5) findings.push(`${says}: its foot, ${bottom}, stays under the navigation bar's top, ${edge}`);
    }
    document.querySelectorAll("html, main, .week-view, .timed-region").forEach((scroller) => { scroller.scrollTop = 0; });
    return { events: events.length, findings };
  });
}

/**
 * Moves focus through the whole page with `key` and says each control in the centre that a bar covers, wholly or partly, with its outline.
 * One taller than the room between the bars, which no scrolling shows whole, may run on under the navigation bar at the
 * foot, but not under the header: its start is in sight. Those are named in `tall`.
 */
async function focusUnderBars(page: Page, key: "Tab" | "Shift+Tab") {
  const findings: string[] = [];
  const tall: string[] = [];
  let inCentre = 0;
  await page.evaluate(() => { document.querySelectorAll("[data-seen]").forEach((seen) => seen.removeAttribute("data-seen")); });
  for (let step = 0; step < 150; step++) {
    await page.keyboard.press(key);
    const stop = await page.evaluate(async () => {
      // Firefox may carry out a scroll that a move of focus asked for a frame after it.
      for (let frame = 0; frame < 2; frame++) await new Promise(requestAnimationFrame);
      const focused = document.activeElement as HTMLElement;
      if (focused === document.body || focused.hasAttribute("data-seen")) return undefined;
      focused.setAttribute("data-seen", "");
      if (!focused.closest("main") || focused.closest("main header")) return { name: "", findings: [], tall: false };
      const name = `${focused.localName} ${(focused.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40)}`;
      // The week's and the day's hours, which take focus to be scrolled by the keyboard, reach under the bar by design.
      if (focused.querySelector("li")) return { name, findings: [], tall: false };
      const box = focused.getBoundingClientRect();
      const [header, bar] = ["main header", "nav.navigation-bar"].map((selector) => document.querySelector(selector)!.getBoundingClientRect());
      const tall = bar.top > header.bottom && box.height + 12 > bar.top - header.bottom;
      return { name, tall, findings: ["main header", "nav.navigation-bar"].flatMap((selector) => {
        const over = document.querySelector(selector)!.getBoundingClientRect();
        const meets = box.left < over.right && over.left < box.right && box.top - 6 < over.bottom - 0.5 && over.top + 0.5 < box.bottom + 6;
        return meets && !(tall && selector === "nav.navigation-bar") ? [`${name}, ${box.top} to ${box.bottom}, is under ${selector}, ${over.top} to ${over.bottom}`] : [];
      }) };
    });
    if (!stop) break;
    if (stop.name) inCentre++;
    if (stop.tall) tall.push(stop.name);
    findings.push(...stop.findings.map((finding) => `${key}: ${finding}`));
  }
  return { inCentre, findings, tall };
}

for (const textSize of [100, 200]) {
  test(`with text at ${textSize}%, in the month, week, day and agenda views every event can be scrolled clear of the toolbar and the floating navigation bar, and every control that Tab or Shift+Tab gives focus to is clear of both, with widgets beside the calendar and with the calendar alone, and with the navigation bar at the top`, { timeout: 240_000 }, async (t) => {
    const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 }, textSize });
    storeEvents(dataDirectory);
    const failures: string[] = [];
    const rows: string[] = [];
    let wall = paired;
    for (const [frame, navigation, calendarOnly] of [
      ["widgets beside the calendar", "bottom", false], ["the calendar alone", "bottom", true], ["the navigation bar at the top", "top", false],
    ] as const) {
      withDatabase(dataDirectory, (database) => {
        const layouts = prepareWallLayout(database);
        layouts.save({ navigation, regions: defaultRegions }, layouts.read().revision, registeredWidgetTypes);
        layouts.switchCalendarOnly(calendarOnly);
      });
      for (const { name, query, least } of views) {
        wall = await replaceWithNewPage(wall, `${origin}/wall/calendar?${query}`);
        await wall.locator("[data-paired-calendar]").waitFor();
        const { events, findings } = await eventsKeptUnder(wall);
        assert.ok(events >= least, `${frame}, ${name}: ${events} events`);
        const forward = await focusUnderBars(wall, "Tab");
        const back = await focusUnderBars(wall, "Shift+Tab");
        assert.ok(forward.inCentre >= least && back.inCentre >= least, `${frame}, ${name}: focus stopped at ${forward.inCentre} and ${back.inCentre} controls`);
        rows.push(`${frame}, ${name}: ${events} events, focus at ${forward.inCentre} and ${back.inCentre} controls`);
        failures.push(...[...findings, ...forward.findings, ...back.findings].map((finding) => `${frame}, ${name}: ${finding}`));
      }
    }
    t.diagnostic(rows.join("\n"));
    assert.deepEqual(failures, [], "Expected nothing left under the bars that float over the calendar");
  });
}

/** Stores lists, a list's items, chores and meals enough that each of their pages scrolls, for the week of `today`, and gives one list's id. */
function storeHousehold(dataDirectory: string, today: string) {
  return withDatabase(dataDirectory, (database) => {
    const id = (kind: number, index: number) => `7a8b9c0d-${kind}${String(index).padStart(3, "0")}-4f60-8a9b-1c2d3e4f5a6b`;
    const revision = (index: number) => id(9, index);
    for (let index = 0; index < 12; index++) {
      database.prepare("INSERT INTO shared_lists VALUES (?, ?, ?)").run(id(1, index), `List ${index + 1}`, revision(index));
      database.prepare("INSERT INTO shared_list_items VALUES (?, ?, ?, ?, ?)").run(id(2, index), id(1, 0), `Item ${index + 1}`, index, index % 4 === 3 ? 1 : 0);
      database.prepare("INSERT INTO chore_definitions (id, title, notes, first_date, revision) VALUES (?, ?, '', ?, ?)").run(id(3, index), `Chore ${index + 1}`, today, revision(index));
    }
    return id(1, 0);
  });
}

for (const textSize of [100, 200]) {
  test(`with text at ${textSize}%, on the meal plan, the lists, a list and the chores, every control that Tab or Shift+Tab gives focus to is clear of the glass header and the navigation bar, on the wall display's screen and at the calendar's least size`, { timeout: 180_000 }, async (t) => {
    const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 }, textSize });
    const list = storeHousehold(dataDirectory, new Date(Date.now() - 86_400_000).toISOString().slice(0, 10));
    const failures: string[] = [];
    const rows: string[] = [];
    let wall = paired;
    for (const viewport of [{ width: 1920, height: 1080 }, { width: 1168, height: 732 }]) {
      for (const [name, path, least] of [["meals", "/wall/meals", 28], ["lists", "/wall/lists", 13], ["a list", wallListUrl(list), 24], ["chores", "/wall/chores", 12]] as const) {
        wall = await replaceWithNewPage(wall, origin + path);
        await wall.setViewportSize(viewport);
        await wall.locator("main header h1").waitFor();
        const page = `${viewport.width} by ${viewport.height}, ${name}`;
        const forward = await focusUnderBars(wall, "Tab");
        const back = await focusUnderBars(wall, "Shift+Tab");
        assert.ok(forward.inCentre >= least && back.inCentre >= least, `${page}: focus stopped at ${forward.inCentre} and ${back.inCentre} controls`);
        rows.push(`${page}: focus at ${forward.inCentre} and ${back.inCentre} controls`);
        failures.push(...[...forward.findings, ...back.findings].map((finding) => `${page}: ${finding}`));
      }
    }
    t.diagnostic(rows.join("\n"));
    assert.deepEqual(failures, [], "Expected no focused control under the header or the navigation bar");
  });
}

/** Says each event of at most an hour that no scrolling shows whole, with nothing drawn over its top, its middle or its foot. */
function eventsNeverWhole() {
  const events = Array.from(document.querySelectorAll<HTMLElement>("[data-paired-calendar] .blocks > li")).filter((event) => event.querySelector("a"));
  const hour = document.createElement("div");
  hour.style.height = "var(--hour-height)";
  document.body.append(hour);
  const most = hour.getBoundingClientRect().height + 1;
  hour.remove();
  const measured = events.filter((event) => event.getBoundingClientRect().height <= most);
  const whole = (event: HTMLElement) => {
    const box = event.getBoundingClientRect();
    return [box.top + 4, (box.top + box.bottom) / 2, box.bottom - 4].every((y) => event.contains(document.elementFromPoint((box.left + box.right) / 2, y)));
  };
  return {
    measured: measured.length,
    never: measured.filter((event) => !(["start", "center", "end"] as const).some((block) => {
      event.scrollIntoView({ block, behavior: "instant" });
      return whole(event);
    })).map((event) => (event.textContent ?? "").replace(/\s+/g, " ").trim()),
  };
}

test("with text at 200% and regions in the layout, in windows of 1168 by 732 and 1366 by 768 every hour-long event of the week and day views can be scrolled to show whole, and in those and narrower windows the page does not scroll sideways", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: { width: 1366, height: 768 }, textSize: 200 });
  storeEvents(dataDirectory);
  const failures: string[] = [];
  let wall = paired;
  for (const navigation of ["bottom", "top"] as const) {
    withDatabase(dataDirectory, (database) => {
      const layouts = prepareWallLayout(database);
      layouts.save({ navigation, regions: defaultRegions }, layouts.read().revision, registeredWidgetTypes);
    });
    for (const viewport of [{ width: 1168, height: 732 }, { width: 1366, height: 768 }]) {
      for (const query of ["view=week&date=2027-06-23", "view=day&date=2027-06-23"]) {
        wall = await replaceWithNewPage(wall, `${origin}/wall/calendar?${query}`);
        await wall.setViewportSize(viewport);
        await wall.locator("[data-paired-calendar]").waitFor();
        const { measured, never } = await wall.evaluate(eventsNeverWhole);
        assert.ok(measured >= 2, `${query}: ${measured} events of at most an hour`);
        failures.push(...never.map((event) => `the bar at the ${navigation}, ${viewport.width} by ${viewport.height}, ${query}: ${event}`));
      }
    }
  }
  // The calendar is wider than a window as narrow as this, and scrolls in the centre rather than the page.
  for (const viewport of [{ width: 1168, height: 732 }, { width: 640, height: 360 }, { width: 320, height: 256 }]) {
    await wall.setViewportSize(viewport);
    const width = await wall.evaluate(() => document.documentElement.scrollWidth);
    if (width > viewport.width) failures.push(`${viewport.width} by ${viewport.height}: the page is ${width} px wide`);
  }
  assert.deepEqual(failures, [], "Expected every hour-long event to show whole once scrolled to, and no page to scroll sideways");
});

// A long title wraps to more lines in a wider font: at 200% text each of these is taller than a week's share of the
// room, with Liberation Sans and with DejaVu Sans, as on the CI runners. The month draws neither, and counts each in
// its date's "+1 more", so that no entry of the month is ever taller than the room between the bars (#134).
test("with text at 200%, an event in the month view taller than its week's share of the room between the toolbar and the navigation bar is not drawn, and its date's \"+1 more\" is, clear of both when Tab or Shift+Tab gives it focus, with the default fonts and DejaVu Sans", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 }, textSize: 200 });
  const titles = ["Parent and teacher conference about the spring term", "Parent and teacher conference about the spring term and the summer reading"];
  withDatabase(dataDirectory, (database) => {
    for (const [index, title] of titles.entries()) {
      database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES (?, 'timed', ?, ?, ?, 'Bring the reading log', 'Room 12', 'America/Chicago')`)
        .run(`7a8b9c0d-000${index}-4f60-8a9b-1c2d3e4f5a6b`, `2027-06-0${index + 8}T20:30:00.000Z`, `2027-06-0${index + 8}T21:45:00.000Z`, title);
    }
  });
  let wall = paired;
  for (const font of ["", "DejaVu Sans"]) {
    wall = await replaceWithNewPage(wall, `${origin}/wall/calendar?month=2027-06`);
    await wall.locator("[data-paired-calendar]").waitFor();
    await wall.evaluate((family) => { if (family) document.documentElement.style.fontFamily = `"${family}"`; }, font);
    const name = font || "the default fonts";
    for (const [index, date] of ["Tuesday, June 8", "Wednesday, June 9"].entries()) {
      await wall.getByRole("link", { name: `1 more event, ${date}`, exact: true }).waitFor();
      assert.equal(await wall.getByRole("link", { name: new RegExp(`^${titles[index]},`) }).count(), 0, `${name}: ${date}`);
    }
    const { events, findings } = await eventsKeptUnder(wall);
    assert.ok(events >= 2, `${events} entries`);
    const forward = await focusUnderBars(wall, "Tab");
    const back = await focusUnderBars(wall, "Shift+Tab");
    t.diagnostic(`${name}: taller than the room, ${[...new Set(forward.tall)].join("; ") || "nothing"}`);
    assert.deepEqual([...findings, ...forward.findings, ...back.findings], [], `${name}: expected each entry clear of the bars`);
  }
});
