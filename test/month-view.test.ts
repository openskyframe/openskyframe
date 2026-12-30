import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

test("with the meal overlay shown, each date shows its filled meal slots after its events, in the order given, and a date without any shows none", () => {
  const juneView = monthPeriod("2027-06", "America/Chicago");
  const { calendarHtml } = wallMonth(juneView, "2027-06-10", calendar(event("Dentist", "timed", "2027-06-10T14:00:00.000Z", "2027-06-10T15:00:00.000Z")), undefined, [
    { date: "2027-06-10", name: "breakfast", entry: "Pancakes" }, { date: "2027-06-10", name: "dinner", entry: "Tacos" },
    { date: "2027-06-11", name: "snack", entry: "Apples" },
  ]);

  const cell = (date: string) => calendarHtml.match(new RegExp(`datetime="${date}">\\d+</time>((?:(?!</td>)[\\s\\S])*)</td>`))?.[1] ?? "";
  assert.match(cell("2027-06-10"), /^\s*<ul class="events">.*Dentist.*<\/ul><ul class="meals" aria-label="Meals"><li><span class="meal-slot-name">Breakfast<\/span> <span class="meal-entry">Pancakes<\/span><\/li><li><span class="meal-slot-name">Dinner<\/span> <span class="meal-entry">Tacos<\/span><\/li><\/ul>$/s);
  // A date with meals alone has a "+N more" for them, not drawn while it counts none.
  assert.match(cell("2027-06-11"), /^\s*<ul class="events"><li data-more-on-date hidden="">(?:(?!<\/li>).)*\+0 more(?:(?!<\/li>).)*<\/li><\/ul><ul class="meals" aria-label="Meals"><li><span class="meal-slot-name">Snack<\/span> <span class="meal-entry">Apples<\/span><\/li><\/ul>$/);
  assert.match(cell("2027-06-12"), /^\s*$/);
});

test("the calendar revision covers the meals shown and whether the overlay is shown, and with it hidden is the revision of the events alone", () => {
  const juneView = monthPeriod("2027-06", "America/Chicago");
  const revision = (meals?: Parameters<typeof wallMonth>[4]) => wallMonth(juneView, "2027-06-10", calendar(), undefined, meals).calendarRevision;
  const hidden = revision();
  const shownEmpty = revision([]);
  const tacos = revision([{ date: "2027-06-10", name: "dinner", entry: "Tacos" }]);

  assert.notEqual(shownEmpty, hidden);
  assert.notEqual(tacos, shownEmpty);
  assert.notEqual(revision([{ date: "2027-06-10", name: "dinner", entry: "Pizza" }]), tacos);
  assert.equal(revision([{ date: "2027-06-10", name: "dinner", entry: "Tacos" }]), tacos);
  // The revision with the overlay hidden is the one the month view had before meals existed.
  const beforeMeals = createHash("sha256").update(JSON.stringify({
    period: "2027-06", today: "2027-06-10", timezone: "America/Chicago", canEdit: false, events: [],
  })).digest("hex");
  assert.equal(hidden, beforeMeals);
});

test("an entry of the month is one line, its start time and its title, which links to its details; its location, notes, profiles and Details are left to the event view, as the agenda still shows them (#134)", () => {
  const profiles = [{ id: "parent", name: "Parent", colour: "sky" as const }];
  const picnic = {
    ...event("Picnic", "timed", "2027-06-19T14:00:00.000Z", "2027-06-19T16:00:00.000Z"),
    location: "Riverside park", notes: "Bring a blanket", profiles: ["parent"],
  };
  const fair = { ...event("Fair", "all-day", "2027-06-20", "2027-06-21"), location: "Showground", profiles: ["parent"] };
  const { calendarHtml } = wallMonth(monthPeriod("2027-06", "UTC"), "2027-06-10", { canEdit: true, events: [picnic, fair] as WallCalendarEvent[], profiles },
    { kind: "month", date: "2027-06-01" });
  const entry = (date: string) => calendarHtml.match(new RegExp(`datetime="${date}">\\d+</time></a>\\s*<ul class="events">(?:<li data-more-on-date.*?</li>)?(<li>.*?</li>)`, "s"))?.[1] ?? "";
  const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  assert.equal(words(entry("2027-06-19")), "Picnic 2:00 PM");
  assert.match(entry("2027-06-19"), /^<li><strong><a href="[^"]+" aria-label="Picnic, Saturday, June 19, starting 2:00 PM">/);
  assert.equal(words(entry("2027-06-20")), "Fair All day");
  for (const date of ["2027-06-19", "2027-06-20"]) {
    assert.doesNotMatch(entry(date), /Riverside park|Bring a blanket|Showground|profile-label|<details|<p\b/, date);
  }
  assert.doesNotMatch(calendarHtml, /<details|profile-label/);
});
