// The whitespace of a range of dates or times, which reaches the recorded wall pages byte for byte. The runtime's
// range formatter changes its whitespace between Node versions, so each range is written through `rangeText`, and
// the ranges the wall pages show are pinned here with every space spelled out: a runtime that writes one
// differently fails here on its own, without the recordings having to be rendered on a second Node version.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rangeText, type RangeFormat } from "../src/date-range.ts";
import { eventTimingText, householdPeriod, occurrencesIn, type EventTiming } from "../src/event-timing.ts";

const thin = " ";
const narrow = " ";

/** A range formatter that answers every range with the parts given, as a runtime's formatter would. */
function answering(parts: Intl.DateTimeRangeFormatPart[], alone = "unused"): RangeFormat {
  return { format: () => alone, formatRangeToParts: () => parts };
}

/** The parts of "6:30 – 8:00 PM", with the spaces given around the dash and before PM. */
function eveningParts(aroundTheDash: string, beforePm: string): Intl.DateTimeRangeFormatPart[] {
  return [
    { type: "hour", value: "6", source: "startRange" },
    { type: "literal", value: ":", source: "startRange" },
    { type: "minute", value: "30", source: "startRange" },
    { type: "literal", value: `${aroundTheDash}–${aroundTheDash}`, source: "shared" },
    { type: "hour", value: "8", source: "endRange" },
    { type: "literal", value: ":", source: "endRange" },
    { type: "minute", value: "00", source: "endRange" },
    { type: "literal", value: beforePm, source: "shared" },
    { type: "dayPeriod", value: "PM", source: "shared" },
  ];
}

test("a range is written with the same spaces whatever spaces the runtime's range formatter puts around the dash and before PM", () => {
  // Node 22 and 24 write the first; Node 26 the second; the others are spaces a later runtime might choose.
  const written = [[thin, narrow], [thin, " "], [" ", " "], [" ", " "]]
    .map(([aroundTheDash, beforePm]) => rangeText(answering(eveningParts(aroundTheDash, beforePm)), 0, 1));

  assert.deepEqual(written, Array(written.length).fill(`6:30${thin}–${thin}8:00${narrow}PM`));
});

test("a range whose two ends are written the same is the one time, written as the formatter writes it alone", () => {
  const parts: Intl.DateTimeRangeFormatPart[] = [
    { type: "hour", value: "6", source: "shared" },
    { type: "literal", value: ":", source: "shared" },
    { type: "minute", value: "30", source: "shared" },
    { type: "literal", value: narrow, source: "shared" },
    { type: "dayPeriod", value: "PM", source: "shared" },
  ];

  assert.equal(rangeText(answering(parts, "6:30 PM"), 0, 0), "6:30 PM");
});

const timed = (startsAt: string, endsAt: string): EventTiming => ({ kind: "timed", startsAt, endsAt });
const allDay = (startsAt: string, endsAt: string): EventTiming => ({ kind: "all-day", startsAt, endsAt });

// Each kind of range an event's details show, as this runtime writes it.
const detailsRows = [
  { name: "a timed event within one half of the day", timing: timed("2027-07-08T23:30:00.000Z", "2027-07-09T01:00:00.000Z"),
    text: `Jul 8, 2027, 6:30${thin}–${thin}8:00${narrow}PM (America/Chicago)` },
  { name: "a timed event from the morning into the afternoon", timing: timed("2027-07-08T15:30:00.000Z", "2027-07-08T19:00:00.000Z"),
    text: `Jul 8, 2027, 10:30${narrow}AM${thin}–${thin}2:00${narrow}PM (America/Chicago)` },
  { name: "a timed event over several days", timing: timed("2027-07-08T15:30:00.000Z", "2027-07-10T19:00:00.000Z"),
    text: `Jul 8, 2027, 10:30${narrow}AM${thin}–${thin}Jul 10, 2027, 2:00${narrow}PM (America/Chicago)` },
  { name: "a timed event into the next year", timing: timed("2027-12-31T15:30:00.000Z", "2028-01-02T19:00:00.000Z"),
    text: `Dec 31, 2027, 9:30${narrow}AM${thin}–${thin}Jan 2, 2028, 1:00${narrow}PM (America/Chicago)` },
  { name: "a timed event that ends as it starts", timing: timed("2027-07-08T15:30:00.000Z", "2027-07-08T15:30:00.000Z"),
    text: "Jul 8, 2027, 10:30 AM (America/Chicago)" },
  { name: "an all-day event on one date", timing: allDay("2027-07-08", "2027-07-09"), text: "July 8, 2027 · All day" },
  { name: "an all-day event within one month", timing: allDay("2027-07-08", "2027-07-11"),
    text: `July 8${thin}–${thin}10, 2027 · All day` },
  { name: "an all-day event into the next month", timing: allDay("2027-07-30", "2027-08-03"),
    text: `July 30${thin}–${thin}August 2, 2027 · All day` },
  { name: "an all-day event into the next year", timing: allDay("2027-12-30", "2028-01-03"),
    text: `December 30, 2027${thin}–${thin}January 2, 2028 · All day` },
];

for (const row of detailsRows) {
  test(`the details of ${row.name} write its range with the same spaces on every runtime`, () => {
    assert.equal(eventTimingText(row.timing, "America/Chicago"), row.text);
  });
}

test("the month view writes an occurrence's two ends with the same spaces on every runtime", () => {
  const july = householdPeriod("2027-07-01", "2027-07-31", "America/Chicago");
  const clocks = occurrencesIn([
    timed("2027-07-08T23:30:00.000Z", "2027-07-09T01:00:00.000Z"),
    timed("2027-07-08T15:30:00.000Z", "2027-07-10T19:00:00.000Z"),
  ], july).map(({ clock }) => clock);

  assert.deepEqual(clocks, [
    { start: "6:30 PM", end: "8:00 PM" },
    { start: "Jul 8, 10:30 AM", end: "Jul 10, 2:00 PM" },
  ]);
});
