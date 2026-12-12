import assert from "node:assert/strict";
import { test } from "node:test";
import { monthPeriod, wallMonth } from "../src/month-view.ts";
import type { WallCalendar, WallCalendarEvent } from "../src/native-calendar.ts";

function event(id: string, kind: WallCalendarEvent["kind"], startsAt: string, endsAt: string): WallCalendarEvent {
  return { visibility: "public", id, kind, startsAt, endsAt, title: id, notes: "", location: "" };
}

function calendar(...events: WallCalendarEvent[]): WallCalendar {
  return { canEdit: false, events };
}

/** The titles of the cards in each day's cell that has any, by date. */
function cardsByDate(calendarHtml: string) {
  const cells = calendarHtml.matchAll(/<time class="day-number"[^>]* datetime="([^"]+)">\d+<\/time>(?:<\/a>)?\s*<ul class="events">(.*?)<\/ul>/gs);
  return Object.fromEntries(Array.from(cells, ([, date, cards]) =>
    [date, Array.from(cards.matchAll(/<span class="event-title">([^<]+)<\/span>/g), ([, title]) => title)]));
}

test("the month view of December 9999, the last month a wall display can show, carries its timed and all-day events", () => {
  for (const householdTimezone of ["UTC", "America/Chicago", "Australia/Sydney"]) {
    const { heading, calendarHtml } = wallMonth(monthPeriod("9999-12", householdTimezone), "2027-06-10", calendar(
      event("Long weekend", "all-day", "9999-12-28", "9999-12-31"),
      // 10:00 AM UTC is 4:00 AM in America/Chicago and 9:00 PM in Australia/Sydney, all on December 31.
      event("Last appointment", "timed", "9999-12-31T10:00:00.000Z", "9999-12-31T11:00:00.000Z"),
    ));

    assert.equal(heading, "December 9999", householdTimezone);
    assert.deepEqual(cardsByDate(calendarHtml), {
      "9999-12-28": ["Long weekend"], "9999-12-29": ["Long weekend"], "9999-12-30": ["Long weekend"],
      "9999-12-31": ["Last appointment"],
    }, householdTimezone);
  }
});

test("the month view of January 1000, the first month a wall display can show, carries its timed and all-day events", () => {
  for (const householdTimezone of ["UTC", "America/Chicago", "Australia/Sydney"]) {
    const { heading, calendarHtml } = wallMonth(monthPeriod("1000-01", householdTimezone), "2027-06-10", calendar(
      event("New year", "all-day", "0999-12-31", "1000-01-03"),
      // Noon UTC on January 1 is January 1 in all three household timezones.
      event("First appointment", "timed", "1000-01-01T12:00:00.000Z", "1000-01-01T13:00:00.000Z"),
    ));

    assert.equal(heading, "January 1000", householdTimezone);
    assert.deepEqual(cardsByDate(calendarHtml), {
      "1000-01-01": ["New year", "First appointment"], "1000-01-02": ["New year"],
    }, householdTimezone);
  }
});

test("the month view marks the household date it is given as today and never reads the clock", (t) => {
  const may = monthPeriod("2027-05", "America/Chicago");
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 4, 31, 17) });
  const onMay31 = wallMonth(may, "2027-05-31", calendar());
  // The clock passes household midnight, and the request that read May 31 as today is still being answered.
  t.mock.timers.setTime(Date.UTC(2027, 5, 1, 17));
  const afterMidnight = wallMonth(may, "2027-05-31", calendar());

  assert.match(afterMidnight.calendarHtml, /aria-current="date" datetime="2027-05-31"/);
  assert.equal(afterMidnight.calendarRevision, onMay31.calendarRevision);
  assert.notEqual(wallMonth(may, "2027-05-30", calendar()).calendarRevision, onMay31.calendarRevision);
});
