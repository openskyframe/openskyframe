// The agenda widget's calendar rules, as tables at its interface: a reading of the clock, a household timezone and a
// set of events in, the entries it renders out, each shown or present and marked not shown, and its last line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { agendaWidget } from "../src/agenda-widget.ts";
import type { WallCalendarEvent } from "../src/native-calendar.ts";
import type { WidgetSize } from "../src/wall-widgets.ts";

const chicago = "America/Chicago";
// Noon on Thursday, June 10, 2027, in Chicago.
const noon = Date.UTC(2027, 5, 10, 17);
const minute = 60_000;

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

const textOf = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().replace(/\s/g, " ");
const isHidden = (attributes: string) => /\shidden(?=[\s>]|$)/.test(` ${attributes}`);

/** The agenda as rendered: each entry as a line, "not shown: " before one marked not shown, and its last line, if shown. */
function agendaOf(events: WallCalendarEvent[], { now = noon, timezone = chicago, size = "medium" }: { now?: number; timezone?: string; size?: WidgetSize } = {}) {
  const input = { now, householdTimezone: timezone, options: {} };
  assert.ok(agendaWidget.period?.(input));
  const { state, content } = agendaWidget.render({
    ...input, region: "right", orientation: "column", size, canEdit: false, returnTo: "/wall/calendar?month=2027-06",
    calendar: { canEdit: false, events },
  });
  const entries = Array.from(content.matchAll(/<li ([^>]*)>([\s\S]*?)<\/li>/g), ([, attributes, entry]) =>
    `${isHidden(attributes) ? "not shown: " : ""}${textOf(entry.replace(/<span[^>]*\shidden[^>]*>[^<]*<\/span>/g, ""))}`);
  const more = content.match(/<a ([^>]*data-entries-more[^>]*)>([^<]*)<\/a>/);
  return { state, entries, more: more && !isHidden(more[1]) ? { text: more[2], link: more[1].match(/href="([^"]*)"/)?.[1] } : null, content };
}

test("the entries are today's that have not ended, all-day first and then by start", () => {
  const { entries, more } = agendaOf([
    timed("Dinner", "2027-06-10T23:00:00.000Z", "2027-06-11T00:00:00.000Z"),
    timed("Standup", "2027-06-10T16:30:00.000Z", "2027-06-10T17:30:00.000Z"),
    timed("School run", "2027-06-10T14:00:00.000Z", "2027-06-10T15:00:00.000Z"),
    allDay("Field day", "2027-06-10", "2027-06-11"),
    timed("Piano", "2027-06-10T21:00:00.000Z", "2027-06-10T22:00:00.000Z"),
  ]);

  assert.deepEqual(entries, ["All day Field day", "Now 11:30 AM – 12:30 PM Standup", "4:00 PM – 5:00 PM Piano", "6:00 PM – 7:00 PM Dinner"]);
  assert.equal(more, null);
});

test("rows at the edges of today: an event that began yesterday and ends today, one that ended a minute ago, and tomorrow's, which are kept, not shown", () => {
  const rows: [string, WallCalendarEvent[], string[]][] = [
    ["began yesterday, ends today", [timed("Night shift", "2027-06-10T03:00:00.000Z", "2027-06-10T19:00:00.000Z")],
      ["Now Jun 9, 10:00 PM – Jun 10, 2:00 PM Night shift"]],
    ["all day from yesterday to today", [allDay("Camping", "2027-06-09", "2027-06-11")], ["All day Camping"]],
    ["ended a minute ago", [timed("Call", "2027-06-10T16:00:00.000Z", new Date(noon - minute).toISOString())], []],
    ["ends this minute", [timed("Call", "2027-06-10T16:00:00.000Z", new Date(noon).toISOString())], []],
    ["ends in a minute", [timed("Call", "2027-06-10T16:00:00.000Z", new Date(noon + minute).toISOString())], ["Now 11:00 AM – 12:01 PM Call"]],
    ["tomorrow", [timed("Dentist", "2027-06-11T14:00:00.000Z", "2027-06-11T15:00:00.000Z"), allDay("Trip", "2027-06-11", "2027-06-12")],
      ["not shown: All day Trip", "not shown: 9:00 AM – 10:00 AM Dentist"]],
  ];
  for (const [about, events, expected] of rows) assert.deepEqual(agendaOf(events).entries, expected, about);
});

test("in a household timezone whose date differs from UTC's, today is the household's date", () => {
  // Noon in Chicago on June 10 is 5:00 AM on Friday, June 11, in Auckland.
  const auckland = "Pacific/Auckland";

  const { entries } = agendaOf([
    allDay("UTC's date", "2027-06-10", "2027-06-11"),
    timed("Breakfast", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z", { timezone: auckland }),
    allDay("Household's date", "2027-06-11", "2027-06-12"),
    timed("Late UTC evening", "2027-06-11T11:00:00.000Z", "2027-06-11T11:30:00.000Z", { timezone: auckland }),
    timed("Saturday breakfast", "2027-06-11T19:00:00.000Z", "2027-06-11T20:00:00.000Z", { timezone: auckland }),
  ], { timezone: auckland });

  assert.deepEqual(entries, [
    "All day Household's date", "7:00 AM – 8:00 AM Breakfast", "11:00 PM – 11:30 PM Late UTC evening", "not shown: 7:00 AM – 8:00 AM Saturday breakfast",
  ]);
});

test("the agenda shows 4 entries at medium and 8 at large, keeps the rest of today's, and its last line says how many more and links to today in the calendar", () => {
  // Every half hour from 1:00 PM to 10:30 PM today: 20 events, and one tomorrow.
  const events = [
    ...Array.from({ length: 20 }, (_, index) => {
      const starts = Date.UTC(2027, 5, 10, 18) + index * 30 * minute;
      return timed(`Event ${index}`, new Date(starts).toISOString(), new Date(starts + 20 * minute).toISOString());
    }),
    timed("Tomorrow", "2027-06-11T14:00:00.000Z", "2027-06-11T15:00:00.000Z"),
  ];

  for (const [size, count] of [["medium", 4], ["large", 8]] as const) {
    const { entries, more } = agendaOf(events, { size });
    assert.deepEqual(entries.filter((entry) => !entry.startsWith("not shown")).map((entry) => entry.replace(/^.* /, "")),
      Array.from({ length: count }, (_, index) => `${index}`), size);
    assert.equal(entries.length, 21, size);
    assert.deepEqual(more, { text: `${20 - count} more today`, link: "/wall/calendar" }, size);
  }
});

test("with nothing more today the agenda is empty and says so", () => {
  const { state, content } = agendaOf([timed("Breakfast", "2027-06-10T13:00:00.000Z", "2027-06-10T14:00:00.000Z")]);

  assert.equal(state, "empty");
  assert.equal(textOf(content.replace(/<li [^>]*hidden[\s\S]*?<\/li>/g, "").replace(/<[a-z]+ [^>]*\shidden[^>]*>[^<]*<\/[a-z]+>/g, "")), "Nothing more today.");
});
