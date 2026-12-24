// The upcoming events widget's calendar rules, as tables at its interface: a reading of the clock, a household
// timezone and a set of events in, the entries it renders out, each shown or present and marked not shown.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { WallCalendarEvent } from "../src/native-calendar.ts";
import { upcomingWidget } from "../src/upcoming-widget.ts";
import type { WidgetSize } from "../src/wall-widgets.ts";

const chicago = "America/Chicago";
// Noon on Thursday, June 10, 2027, in Chicago.
const noon = Date.UTC(2027, 5, 10, 17);

let next = 0;
function timed(title: string, startsAt: string, endsAt: string, more: Record<string, unknown> = {}): WallCalendarEvent {
  next += 1;
  return {
    visibility: "public", id: `event-${next}`, title, notes: "", location: "", kind: "timed", startsAt, endsAt, timezone: chicago, ...more,
  } as WallCalendarEvent;
}
function allDay(title: string, startsAt: string, endsAt: string): WallCalendarEvent {
  next += 1;
  return { visibility: "public", id: `event-${next}`, title, notes: "", location: "", kind: "all-day", startsAt, endsAt, timezone: null };
}

const textOf = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

/** Each entry the widget renders, as a line: "not shown: " for one marked not shown, its day, "Now", its time, its title. */
function entriesOf(events: WallCalendarEvent[], { now = noon, timezone = chicago, lookAhead = "7-days", size = "large" }: { now?: number; timezone?: string; lookAhead?: string; size?: WidgetSize } = {}) {
  const input = { now, householdTimezone: timezone, options: { lookAhead } };
  const period = upcomingWidget.period?.(input);
  assert.ok(period);
  const { content } = upcomingWidget.render({
    ...input, region: "right", orientation: "column", size, canEdit: false, returnTo: "/wall/calendar?month=2027-06",
    calendar: { canEdit: false, events },
  });
  return Array.from(content.matchAll(/<li ([^>]*)>([\s\S]*?)<\/li>/g), ([, attributes, entry]) => {
    const shown = !/\shidden(?=[\s>]|$)/.test(` ${attributes}`);
    const visible = entry.replace(/<span[^>]*\shidden[^>]*>[^<]*<\/span>/g, "").replace(/<span role="img" aria-label="Repeats">↻<\/span>/, "↻");
    return `${shown ? "" : "not shown: "}${textOf(visible)}`.replace(/\s/g, " ");
  });
}

test("the entries are those that have not ended, earliest start first, with one in progress marked Now and an all-day one marked All day", () => {
  assert.deepEqual(entriesOf([
    timed("Standup", "2027-06-10T16:30:00.000Z", "2027-06-10T17:30:00.000Z"),
    timed("School run", "2027-06-10T14:00:00.000Z", "2027-06-10T15:00:00.000Z"),
    timed("Dentist", "2027-06-11T14:00:00.000Z", "2027-06-11T15:00:00.000Z"),
    allDay("Field day", "2027-06-10", "2027-06-11"),
    allDay("Last week's trip", "2027-06-03", "2027-06-10"),
  ]), [
    "Today All day Field day",
    "Today Now 11:30 AM – 12:30 PM Standup",
    "Tomorrow 9:00 AM – 10:00 AM Dentist",
  ]);
});

test("an event that crosses midnight is written with its dates, as the month view writes it, and is today's while it lasts", () => {
  const nightShift = timed("Night shift", "2027-06-11T04:00:00.000Z", "2027-06-11T06:00:00.000Z");

  assert.deepEqual(entriesOf([nightShift]), ["Today Jun 10, 11:00 PM – Jun 11, 1:00 AM Night shift"]);
  // At 12:30 AM on June 11 it is in progress, and today is June 11.
  assert.deepEqual(entriesOf([nightShift], { now: Date.parse("2027-06-11T05:30:00.000Z") }), ["Today Now Jun 10, 11:00 PM – Jun 11, 1:00 AM Night shift"]);
});

test("a series with one changed and one cancelled occurrence lists its occurrences as the month view does, each with the repeat marker", () => {
  const piano = timed("Piano", "2027-06-09T21:00:00.000Z", "2027-06-09T22:00:00.000Z", {
    recurrence: { frequency: "daily", weekdays: [], endDate: null, count: null },
    exceptions: [
      { occurrenceDate: "2027-06-11" },
      { occurrenceDate: "2027-06-12", replacement: { startsAt: "2027-06-12T23:00:00.000Z", endsAt: "2027-06-13T00:00:00.000Z", title: "Piano, moved", notes: "", location: "" } },
    ],
  });

  assert.deepEqual(entriesOf([piano]), [
    "Today 4:00 PM – 5:00 PM Piano ↻",
    "Saturday, June 12 6:00 PM – 7:00 PM Piano, moved ↻",
    "Sunday, June 13 4:00 PM – 5:00 PM Piano ↻",
    "Monday, June 14 4:00 PM – 5:00 PM Piano ↻",
    "Tuesday, June 15 4:00 PM – 5:00 PM Piano ↻",
    "Wednesday, June 16 4:00 PM – 5:00 PM Piano ↻",
  ]);
});

test("each look-ahead ends with its last date: today only, 7 days and 30 days", () => {
  // At 11:00 PM on the last date of the look-ahead, and at 12:00 AM on the date after it.
  const rows = [
    { lookAhead: "today", last: "2027-06-11T04:00:00.000Z", after: "2027-06-11T05:00:00.000Z", lastDay: "Today", afterDay: "Tomorrow" },
    { lookAhead: "7-days", last: "2027-06-17T04:00:00.000Z", after: "2027-06-17T05:00:00.000Z", lastDay: "Wednesday, June 16" },
    { lookAhead: "30-days", last: "2027-07-10T04:00:00.000Z", after: "2027-07-10T05:00:00.000Z", lastDay: "Friday, July 9" },
  ];
  for (const { lookAhead, last, after, lastDay, afterDay } of rows) {
    const events = [
      timed("Last of the look-ahead", last, new Date(Date.parse(last) + 30 * 60_000).toISOString()),
      timed("After the look-ahead", after, new Date(Date.parse(after) + 30 * 60_000).toISOString()),
    ];
    // The date after "today only" is tomorrow, whose entries are kept, not shown, for when the clock reaches it.
    assert.deepEqual(entriesOf(events, { lookAhead }), [
      `${lastDay} 11:00 PM – 11:30 PM Last of the look-ahead`,
      ...afterDay ? [`not shown: ${afterDay} 12:00 AM – 12:30 AM After the look-ahead`] : [],
    ], lookAhead);
  }
});

test("in a household timezone whose date differs from UTC's, today and tomorrow are the household's dates", () => {
  // Noon in Chicago on June 10 is 5:00 AM on Friday, June 11, in Auckland.
  const auckland = "Pacific/Auckland";

  assert.deepEqual(entriesOf([
    allDay("UTC's date", "2027-06-10", "2027-06-11"),
    allDay("Household's date", "2027-06-11", "2027-06-12"),
    timed("Breakfast", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z", { timezone: auckland }),
    timed("Saturday breakfast", "2027-06-11T19:00:00.000Z", "2027-06-11T20:00:00.000Z", { timezone: auckland }),
  ], { timezone: auckland }), [
    "Today All day Household's date",
    "Today 7:00 AM – 8:00 AM Breakfast",
    "Tomorrow 7:00 AM – 8:00 AM Saturday breakfast",
  ]);
});

test("an entry from a busy-only calendar says Busy with its time, and nothing more", () => {
  const busy: WallCalendarEvent = { visibility: "busy-only", kind: "timed", startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z" };

  assert.deepEqual(entriesOf([busy]), ["Today 2:00 PM – 3:00 PM Busy"]);
});

test("the widget shows as many entries as its size holds, and keeps at most 20 more to the end of the next household date, marked not shown", () => {
  const hourly = (date: string, count: number) => Array.from({ length: count }, (_, index) => {
    const starts = Date.parse(`${date}T13:00:00.000Z`) + index * 30 * 60_000;
    return timed(`${date} at ${index}`, new Date(starts).toISOString(), new Date(starts + 20 * 60_000).toISOString());
  });
  const events = [...hourly("2027-06-11", 30), ...hourly("2027-06-12", 2)];

  for (const [size, count] of [["small", 2], ["medium", 4], ["large", 6]] as const) {
    const entries = entriesOf(events, { size });
    assert.equal(entries.filter((entry) => !entry.startsWith("not shown")).length, count, size);
    assert.equal(entries.length, count + 20, size);
    assert.ok(entries.every((entry) => !entry.includes("2027-06-12")), size);
  }
});

test("with nothing coming up the widget is empty and says so", () => {
  const { state, content } = upcomingWidget.render({
    now: noon, householdTimezone: chicago, options: { lookAhead: "7-days" }, region: "right", orientation: "column", size: "medium",
    canEdit: false, returnTo: "/wall/calendar?month=2027-06", calendar: { canEdit: false, events: [] },
  });

  assert.equal(state, "empty");
  assert.equal(textOf(content), "Nothing coming up.");
});

test("on a calendar address that names no date, an entry's details lead back to that kind of view of the household's current date (owner's ruling: follow today)", () => {
  const dentist = timed("Dentist", "2027-06-14T14:00:00.000Z", "2027-06-14T15:00:00.000Z");
  const id = "id" in dentist ? dentist.id : "";
  const linkOn = (returnTo: string) => {
    const { content } = upcomingWidget.render({
      now: noon, householdTimezone: chicago, options: { lookAhead: "7-days" }, region: "right", orientation: "column", size: "medium",
      canEdit: false, returnTo, calendar: { canEdit: false, events: [dentist] },
    });
    return content.match(/<a class="entry" href="([^"]*)"/)?.[1]?.replaceAll("&amp;", "&");
  };

  assert.equal(linkOn("/wall/calendar?view=week"), `/wall/events/view?event=${id}&month=2027-06&view=week&date=2027-06-10`);
  assert.equal(linkOn("/wall/calendar?view=agenda"), `/wall/events/view?event=${id}&month=2027-06&view=agenda&date=2027-06-10`);
  assert.equal(linkOn("/wall/calendar"), `/wall/events/view?event=${id}&month=2027-06`);
  // A view with its date leads back to that view, as before.
  assert.equal(linkOn("/wall/calendar?view=day&date=2027-06-14"), `/wall/events/view?event=${id}&month=2027-06&view=day&date=2027-06-14`);
});
