// The calendar a live view keeps for a disconnection is its own markup with the links unwrapped. Unwrapping a link
// leaves what the snapshot writes, so the kept calendar is the server's snapshot reply for the same view, byte for
// byte, the "N more" entries of a crowded month, week and day included (spec #81 review).
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { hookSelector, wallHooks } from "../../src/browser/wall-markup.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

const storageKey = "openskyframe.disconnectedCalendar";

test("the calendar a live crowded month, week and day view keeps for a disconnection is the server's snapshot reply for the same view", { timeout: 90_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  // On Wednesday June 23, 2027 four all-day events and seven timed events that all overlap (America/Chicago, UTC-5):
  // more than a month cell, the week's all-day lanes and timed columns, and the day's timed columns draw.
  const database = new DatabaseSync(join(household.dataDirectory, "household.sqlite3"));
  try {
    const allDay = [1, 2, 3, 4].map((n) =>
      `('5e6f7a8b-000${n}-4f60-8a9b-1c2d3e4f5a8${n}', 'all-day', '2027-06-23', '2027-06-24', 'Away day ${n}', '', '', NULL)`);
    const timed = [1, 2, 3, 4, 5, 6, 7].map((n) =>
      `('5e6f7a8b-001${n}-4f60-8a9b-1c2d3e4f5a9${n}', 'timed', '2027-06-23T1${n}:00:00.000Z', '2027-06-23T18:00:00.000Z', 'Meeting ${n}', '', '', 'America/Chicago')`);
    database.exec(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES
      ${[...allDay, ...timed].join(",\n      ")}`);
  } finally {
    database.close();
  }

  // Every snapshot the page keeps is recorded as it is written: the live page's own is written before the first
  // snapshot reply, which is kept over it.
  await household.wall.context().addInitScript((key) => {
    const kept: string[] = [];
    Object.assign(window, { keptSnapshots: kept });
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name: string, value: string) {
      if (name === key) kept.push(value);
      return setItem.call(this, name, value);
    };
  }, storageKey);

  let wall = household.wall;
  for (const [address, moreEntries] of [
    ["/wall/calendar?month=2027-06", 1],
    ["/wall/calendar?view=week&date=2027-06-23", 2],
    ["/wall/calendar?view=day&date=2027-06-23", 1],
  ] as const) {
    // The paired page is a live calendar view, so each view opens in a new page (see replaceWithNewPage).
    wall = await replaceWithNewPage(wall, household.origin + address);
    const calendar = wall.locator(hookSelector(wallHooks.refreshedAt));
    const refreshedAt = Number(await calendar.getAttribute(wallHooks.refreshedAt));
    const liveMore = await wall.locator("li.more > a, [data-more-on-date] > a").count();
    assert.equal(liveMore, moreEntries, `${address} draws ${moreEntries} "N more" links`);

    const own = await wall.waitForFunction((refreshedAt) => {
      const kept = (window as unknown as { keptSnapshots: string[] }).keptSnapshots;
      return kept.map((raw) => JSON.parse(raw)).find((snapshot) => snapshot.refreshedAt === refreshedAt);
    }, refreshedAt);
    const { calendarHtml: keptHtml, month, view, date } = await own.jsonValue();
    assert.ok(keptHtml.includes(" more</span>"), `${address} keeps its "N more" entries`);

    const query = new URLSearchParams(Object.entries({ month, view, date }).filter(([, value]) => value !== undefined));
    // The wall display asks as its live page does, so that the reply is the one the page would keep. The reply's
    // markup is compared as the browser writes it back, as the kept markup is: an attribute the server writes without
    // a value, the month's data-more-on-date, comes back with an empty one.
    const { status, replyHtml } = await wall.evaluate(async (url) => {
      const reply = await fetch(url, { cache: "no-store" });
      const written = document.createElement("template");
      written.innerHTML = reply.ok ? (await reply.json()).calendarHtml : "";
      return { status: reply.status, replyHtml: written.innerHTML };
    }, `/wall/snapshot?${query}`);
    assert.equal(status, 200);
    assert.equal(keptHtml, replyHtml, address);
  }
});
