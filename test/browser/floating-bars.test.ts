// The toolbar and the navigation bar float over what a wall page scrolls (DESIGN.md §3 and §4), where only a browser can
// show that nothing stays under them: every event can be scrolled clear of both, and what the keyboard gives focus to is.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { Page } from "playwright-core";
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
  { name: "month", query: "month=2027-06", least: 9 },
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
    // An entry of a date, and not the date itself, which is an item too in the week view and holds its entries.
    const events = Array.from(document.querySelectorAll<HTMLElement>("[data-paired-calendar] li"))
      .filter((event) => event.querySelector("a") && !event.querySelector("li, h2"));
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

/** Moves focus through the whole page with `key` and says each control in the centre that a bar covers, wholly or partly, with its outline. */
async function focusUnderBars(page: Page, key: "Tab" | "Shift+Tab") {
  const findings: string[] = [];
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
      if (!focused.closest("[data-paired-calendar], .profile-filter")) return { name: "", findings: [] };
      const name = `${focused.localName} ${(focused.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40)}`;
      // The week's and the day's hours, which take focus to be scrolled by the keyboard, reach under the bar by design.
      if (focused.querySelector("li")) return { name, findings: [] };
      const box = focused.getBoundingClientRect();
      return { name, findings: ["[data-toolbar]", "nav.navigation-bar"].flatMap((selector) => {
        const over = document.querySelector(selector)!.getBoundingClientRect();
        const meets = box.left < over.right && over.left < box.right && box.top - 6 < over.bottom - 0.5 && over.top + 0.5 < box.bottom + 6;
        return meets ? [`${name}, ${box.top} to ${box.bottom}, is under ${selector}, ${over.top} to ${over.bottom}`] : [];
      }) };
    });
    if (!stop) break;
    if (stop.name) inCentre++;
    findings.push(...stop.findings.map((finding) => `${key}: ${finding}`));
  }
  return { inCentre, findings };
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
