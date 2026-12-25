import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  clockParts, eventTimingFields, eventTimingFromFields, eventTimingText, hourLabels, householdPeriod, occurrenceDatesIn, occurrenceOn, occurrencesIn, recurrenceRuleText,
  seriesEndsBefore, unmatchedExceptions,
  type EventTiming, type RecurrenceRule,
} from "../src/event-timing.ts";

const householdTimezones = ["America/Chicago", "Australia/Sydney", "Australia/Lord_Howe", "Asia/Kolkata", "UTC"];

// Intl separates a clock time from "PM" with a narrow no-break space on some runtimes and a plain space on others.
function plainSpaces(text: string | undefined) {
  return text?.replace(/\s/g, " ");
}

function timed(startsAt: string, endsAt: string): EventTiming {
  return { kind: "timed", startsAt, endsAt };
}

function allDay(startsAt: string, endsAt: string): EventTiming {
  return { kind: "all-day", startsAt, endsAt };
}

interface OccurrenceRow {
  name: string;
  event: EventTiming;
  householdTimezone: string;
  period: [firstDate: string, lastDate: string];
  // What the household reads on the occurrence's card, and nothing for an all-day event.
  occurrences: { startsAt: string; endsAt: string; dates: string[]; clock?: [start: string, end: string] }[];
}

const june: OccurrenceRow["period"] = ["2027-06-01", "2027-06-30"];
const may: OccurrenceRow["period"] = ["2027-05-01", "2027-05-31"];
const firstMonth: OccurrenceRow["period"] = ["1000-01-01", "1000-01-31"];
const lastMonth: OccurrenceRow["period"] = ["9999-12-01", "9999-12-31"];

// Saved in the event timezone America/Chicago from 2:00 PM to 3:00 PM on June 10, 2027 (UTC-5).
const dentist = timed("2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z");
// 11:00 PM on May 14 to 1:00 AM on May 16 in America/Chicago.
const nightShifts = timed("2027-05-15T04:00:00.000Z", "2027-05-16T06:00:00.000Z");
const schoolHoliday = allDay("2027-06-21", "2027-06-22");
// Stored with an exclusive end: the event occupies May 14, 15 and 16.
const campingTrip = allDay("2027-05-14", "2027-05-17");

const occurrenceRows: OccurrenceRow[] = [
  {
    name: "a timed event in America/Chicago, the timezone it was saved in",
    event: dentist, householdTimezone: "America/Chicago", period: june,
    occurrences: [{
      startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z",
      dates: ["2027-06-10"], clock: ["2:00 PM", "3:00 PM"],
    }],
  },
  {
    name: "the same timed event lands on the next household date in Australia/Sydney (UTC+10)",
    event: dentist, householdTimezone: "Australia/Sydney", period: june,
    occurrences: [{
      startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z",
      dates: ["2027-06-11"], clock: ["5:00 AM", "6:00 AM"],
    }],
  },
  {
    name: "the same timed event in Australia/Lord_Howe (UTC+10:30)",
    event: dentist, householdTimezone: "Australia/Lord_Howe", period: june,
    occurrences: [{
      startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z",
      dates: ["2027-06-11"], clock: ["5:30 AM", "6:30 AM"],
    }],
  },
  {
    name: "the same timed event in Asia/Kolkata (UTC+5:30)",
    event: dentist, householdTimezone: "Asia/Kolkata", period: june,
    occurrences: [{
      startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z",
      dates: ["2027-06-11"], clock: ["12:30 AM", "1:30 AM"],
    }],
  },
  {
    name: "the same timed event in UTC",
    event: dentist, householdTimezone: "UTC", period: june,
    occurrences: [{
      startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z",
      dates: ["2027-06-10"], clock: ["7:00 PM", "8:00 PM"],
    }],
  },
  {
    name: "a timed event saved in America/New_York is read at the household's clock time in America/Chicago",
    // 4:00 PM to 5:00 PM on June 3 at UTC-4.
    event: timed("2027-06-03T20:00:00.000Z", "2027-06-03T21:00:00.000Z"), householdTimezone: "America/Chicago", period: june,
    occurrences: [{
      startsAt: "2027-06-03T20:00:00.000Z", endsAt: "2027-06-03T21:00:00.000Z",
      dates: ["2027-06-03"], clock: ["3:00 PM", "4:00 PM"],
    }],
  },
  {
    name: "a timed event crossing midnight in the household timezone is one occurrence shown on each date, with dated clock times",
    event: nightShifts, householdTimezone: "America/Chicago", period: may,
    occurrences: [{
      startsAt: "2027-05-15T04:00:00.000Z", endsAt: "2027-05-16T06:00:00.000Z",
      dates: ["2027-05-14", "2027-05-15", "2027-05-16"], clock: ["May 14, 11:00 PM", "May 16, 1:00 AM"],
    }],
  },
  {
    name: "a timed event crossing midnight in Australia/Lord_Howe is one occurrence shown on both dates",
    // 10:00 PM on May 20 to 2:00 AM on May 21 at UTC+10:30.
    event: timed("2027-05-20T11:30:00.000Z", "2027-05-20T15:30:00.000Z"),
    householdTimezone: "Australia/Lord_Howe", period: may,
    occurrences: [{
      startsAt: "2027-05-20T11:30:00.000Z", endsAt: "2027-05-20T15:30:00.000Z",
      dates: ["2027-05-20", "2027-05-21"], clock: ["May 20, 10:00 PM", "May 21, 2:00 AM"],
    }],
  },
  {
    name: "a timed event that does not cross midnight in UTC crosses it in Asia/Kolkata",
    // 6:00 PM to 7:00 PM UTC is 11:30 PM to 12:30 AM at UTC+5:30.
    event: timed("2027-05-20T18:00:00.000Z", "2027-05-20T19:00:00.000Z"),
    householdTimezone: "Asia/Kolkata", period: may,
    occurrences: [{
      startsAt: "2027-05-20T18:00:00.000Z", endsAt: "2027-05-20T19:00:00.000Z",
      dates: ["2027-05-20", "2027-05-21"], clock: ["May 20, 11:30 PM", "May 21, 12:30 AM"],
    }],
  },
  {
    name: "a timed event ending exactly at midnight is not shown on the following date",
    // 10:00 PM on May 20 to midnight in America/Chicago. Its end is written with the date, as the month view does today.
    event: timed("2027-05-21T03:00:00.000Z", "2027-05-21T05:00:00.000Z"),
    householdTimezone: "America/Chicago", period: may,
    occurrences: [{
      startsAt: "2027-05-21T03:00:00.000Z", endsAt: "2027-05-21T05:00:00.000Z",
      dates: ["2027-05-20"], clock: ["May 20, 10:00 PM", "May 21, 12:00 AM"],
    }],
  },
  {
    name: "a timed event ending exactly at midnight in Australia/Sydney is not shown on the following date",
    // 9:00 PM on May 20 to midnight at UTC+10.
    event: timed("2027-05-20T11:00:00.000Z", "2027-05-20T14:00:00.000Z"),
    householdTimezone: "Australia/Sydney", period: may,
    occurrences: [{
      startsAt: "2027-05-20T11:00:00.000Z", endsAt: "2027-05-20T14:00:00.000Z",
      dates: ["2027-05-20"], clock: ["May 20, 9:00 PM", "May 21, 12:00 AM"],
    }],
  },
  ...householdTimezones.map((householdTimezone): OccurrenceRow => ({
    name: `an all-day event is shown on its own date in ${householdTimezone}`,
    event: schoolHoliday, householdTimezone, period: june,
    occurrences: [{ startsAt: "2027-06-21", endsAt: "2027-06-22", dates: ["2027-06-21"] }],
  })),
  ...householdTimezones.map((householdTimezone): OccurrenceRow => ({
    name: `a stored multi-day all-day event is one occurrence shown on each of its dates in ${householdTimezone}`,
    event: campingTrip, householdTimezone, period: may,
    occurrences: [{ startsAt: "2027-05-14", endsAt: "2027-05-17", dates: ["2027-05-14", "2027-05-15", "2027-05-16"] }],
  })),
  {
    name: "a timed event that ends at the instant the period begins is not in it",
    // June 1 begins in America/Chicago at 05:00 UTC.
    event: timed("2027-06-01T03:00:00.000Z", "2027-06-01T05:00:00.000Z"),
    householdTimezone: "America/Chicago", period: june,
    occurrences: [],
  },
  {
    name: "a timed event that ends a millisecond after the period begins is in it, on the period's first date",
    event: timed("2027-06-01T03:00:00.000Z", "2027-06-01T05:00:00.001Z"),
    householdTimezone: "America/Chicago", period: june,
    occurrences: [{
      startsAt: "2027-06-01T03:00:00.000Z", endsAt: "2027-06-01T05:00:00.001Z",
      dates: ["2027-06-01"], clock: ["May 31, 10:00 PM", "Jun 1, 12:00 AM"],
    }],
  },
  {
    name: "a timed event that starts on the period's last date is in it, on that date only",
    // 11:30 PM on June 30 to 1:00 AM on July 1 in America/Chicago.
    event: timed("2027-07-01T04:30:00.000Z", "2027-07-01T06:00:00.000Z"),
    householdTimezone: "America/Chicago", period: june,
    occurrences: [{
      startsAt: "2027-07-01T04:30:00.000Z", endsAt: "2027-07-01T06:00:00.000Z",
      dates: ["2027-06-30"], clock: ["Jun 30, 11:30 PM", "Jul 1, 1:00 AM"],
    }],
  },
  {
    name: "a timed event that starts at the instant the period ends is not in it",
    event: timed("2027-07-01T05:00:00.000Z", "2027-07-01T06:00:00.000Z"),
    householdTimezone: "America/Chicago", period: june,
    occurrences: [],
  },
  {
    name: "a timed event on the period's last date in Australia/Sydney is in it although its UTC date is the day before",
    // 8:00 AM to 9:00 AM on June 1 at UTC+10 is still May 31 in UTC.
    event: timed("2027-05-31T22:00:00.000Z", "2027-05-31T23:00:00.000Z"),
    householdTimezone: "Australia/Sydney", period: ["2027-06-01", "2027-06-01"],
    occurrences: [{
      startsAt: "2027-05-31T22:00:00.000Z", endsAt: "2027-05-31T23:00:00.000Z",
      dates: ["2027-06-01"], clock: ["8:00 AM", "9:00 AM"],
    }],
  },
  {
    name: "an all-day event whose last date is the day before the period is not in it",
    event: allDay("2027-05-31", "2027-06-01"), householdTimezone: "Australia/Sydney", period: june,
    occurrences: [],
  },
  {
    name: "an all-day event that starts on the period's last date is in it",
    event: allDay("2027-06-30", "2027-07-01"), householdTimezone: "America/Chicago", period: june,
    occurrences: [{ startsAt: "2027-06-30", endsAt: "2027-07-01", dates: ["2027-06-30"] }],
  },
  {
    name: "an all-day event that starts the day after the period is not in it",
    event: allDay("2027-07-01", "2027-07-02"), householdTimezone: "America/Chicago", period: june,
    occurrences: [],
  },
  {
    name: "an all-day event running past both ends of the period is shown on the period's dates only",
    event: allDay("2027-05-30", "2027-07-04"), householdTimezone: "UTC", period: ["2027-06-01", "2027-06-03"],
    occurrences: [{ startsAt: "2027-05-30", endsAt: "2027-07-04", dates: ["2027-06-01", "2027-06-02", "2027-06-03"] }],
  },
  // The last month and the first month a wall display can show: the years 9999 and 1000.
  {
    name: "a timed event on the last date of the year 9999 is shown on it",
    event: timed("9999-12-31T10:00:00.000Z", "9999-12-31T11:00:00.000Z"), householdTimezone: "UTC", period: lastMonth,
    occurrences: [{
      startsAt: "9999-12-31T10:00:00.000Z", endsAt: "9999-12-31T11:00:00.000Z",
      dates: ["9999-12-31"], clock: ["10:00 AM", "11:00 AM"],
    }],
  },
  {
    name: "a timed event that ends in the last millisecond of the year 9999 is shown through the last date",
    event: timed("9999-12-30T22:00:00.000Z", "9999-12-31T23:59:59.999Z"), householdTimezone: "UTC", period: lastMonth,
    occurrences: [{
      startsAt: "9999-12-30T22:00:00.000Z", endsAt: "9999-12-31T23:59:59.999Z",
      dates: ["9999-12-30", "9999-12-31"], clock: ["Dec 30, 10:00 PM", "Dec 31, 11:59 PM"],
    }],
  },
  {
    name: "a timed event late in the year 9999 is shown on the household date in Australia/Sydney, which is still in that year",
    // 3:00 AM to 4:00 AM UTC on December 31 is 2:00 PM to 3:00 PM at UTC+11.
    event: timed("9999-12-31T03:00:00.000Z", "9999-12-31T04:00:00.000Z"), householdTimezone: "Australia/Sydney", period: lastMonth,
    occurrences: [{
      startsAt: "9999-12-31T03:00:00.000Z", endsAt: "9999-12-31T04:00:00.000Z",
      dates: ["9999-12-31"], clock: ["2:00 PM", "3:00 PM"],
    }],
  },
  {
    name: "a timed event whose household date in Australia/Sydney is in the year 10000 is not in the last month",
    // 6:00 PM UTC on December 31 is 5:00 AM on January 1 at UTC+11.
    event: timed("9999-12-31T18:00:00.000Z", "9999-12-31T19:00:00.000Z"), householdTimezone: "Australia/Sydney", period: lastMonth,
    occurrences: [],
  },
  {
    name: "an all-day event on the last date that can be stored, December 30 of the year 9999, is shown on it",
    event: allDay("9999-12-30", "9999-12-31"), householdTimezone: "America/Chicago", period: lastMonth,
    occurrences: [{ startsAt: "9999-12-30", endsAt: "9999-12-31", dates: ["9999-12-30"] }],
  },
  {
    name: "an all-day event running from November to the end of the year 9999 is shown on each date of December but the last",
    event: allDay("9999-11-29", "9999-12-31"), householdTimezone: "UTC", period: ["9999-12-28", "9999-12-31"],
    occurrences: [{ startsAt: "9999-11-29", endsAt: "9999-12-31", dates: ["9999-12-28", "9999-12-29", "9999-12-30"] }],
  },
  {
    name: "a timed event on the first date of the year 1000 is shown on it",
    event: timed("1000-01-01T10:00:00.000Z", "1000-01-01T11:00:00.000Z"), householdTimezone: "UTC", period: firstMonth,
    occurrences: [{
      startsAt: "1000-01-01T10:00:00.000Z", endsAt: "1000-01-01T11:00:00.000Z",
      dates: ["1000-01-01"], clock: ["10:00 AM", "11:00 AM"],
    }],
  },
  {
    name: "a timed event that begins in the year 999 and ends in the year 1000 is shown from the first date",
    event: timed("0999-12-31T22:00:00.000Z", "1000-01-02T01:00:00.000Z"), householdTimezone: "UTC", period: firstMonth,
    occurrences: [{
      startsAt: "0999-12-31T22:00:00.000Z", endsAt: "1000-01-02T01:00:00.000Z",
      dates: ["1000-01-01", "1000-01-02"], clock: ["Dec 31, 10:00 PM", "Jan 2, 1:00 AM"],
    }],
  },
  {
    name: "a timed occurrence of 24 hours within the 25-hour date the clocks go back in America/New_York, shown in the all-day region, is written with its dated start and end",
    // 12:00 AM EDT to 11:00 PM EST on November 7, 2027: 24 hours on one household date.
    event: timed("2027-11-07T04:00:00.000Z", "2027-11-08T04:00:00.000Z"), householdTimezone: "America/New_York", period: ["2027-11-01", "2027-11-30"],
    occurrences: [{
      startsAt: "2027-11-07T04:00:00.000Z", endsAt: "2027-11-08T04:00:00.000Z", dates: ["2027-11-07"], clock: ["Nov 7, 12:00 AM", "Nov 7, 11:00 PM"],
    }],
  },
  {
    name: "a timed occurrence of 23 hours within the date the clocks go back in America/New_York is written with its clock times alone",
    // 12:00 AM EDT to 10:00 PM EST on November 7, 2027.
    event: timed("2027-11-07T04:00:00.000Z", "2027-11-08T03:00:00.000Z"), householdTimezone: "America/New_York", period: ["2027-11-01", "2027-11-30"],
    occurrences: [{ startsAt: "2027-11-07T04:00:00.000Z", endsAt: "2027-11-08T03:00:00.000Z", dates: ["2027-11-07"], clock: ["12:00 AM", "10:00 PM"] }],
  },
  {
    name: "a timed event whose household date in America/Chicago is in the year 999 is not in the first month",
    // America/Chicago is behind UTC, so 3:00 AM UTC on January 1 is still December 31 there.
    event: timed("1000-01-01T03:00:00.000Z", "1000-01-01T04:00:00.000Z"), householdTimezone: "America/Chicago", period: firstMonth,
    occurrences: [],
  },
  {
    name: "an all-day event on the first date of the year 1000 is shown on it",
    event: allDay("1000-01-01", "1000-01-02"), householdTimezone: "Asia/Kolkata", period: firstMonth,
    occurrences: [{ startsAt: "1000-01-01", endsAt: "1000-01-02", dates: ["1000-01-01"] }],
  },
  {
    name: "an all-day event that begins in the year 999 is shown from the first date of the year 1000",
    event: allDay("0999-12-30", "1000-01-03"), householdTimezone: "UTC", period: firstMonth,
    occurrences: [{ startsAt: "0999-12-30", endsAt: "1000-01-03", dates: ["1000-01-01", "1000-01-02"] }],
  },
  {
    name: "an all-day event whose last date is the last of the year 999 is not in the first month",
    event: allDay("0999-12-31", "1000-01-01"), householdTimezone: "UTC", period: firstMonth,
    occurrences: [],
  },
];

for (const row of occurrenceRows) {
  test(`occurrences for a period: ${row.name}`, () => {
    const period = householdPeriod(...row.period, row.householdTimezone);

    const occurrences = occurrencesIn([row.event], period);

    assert.deepEqual(occurrences.map(({ startsAt, endsAt, dates, clock }) => ({
      startsAt, endsAt, dates,
      ...(clock ? { clock: [plainSpaces(clock.start), plainSpaces(clock.end)] } : {}),
    })), row.occurrences);
    for (const occurrence of occurrences) assert.equal(occurrence.event, row.event);
  });
}

test("occurrences for a period keep the order of the events they were given and leave out the events outside it", () => {
  const before = timed("2027-05-10T19:00:00.000Z", "2027-05-10T20:00:00.000Z");
  const after = allDay("2027-07-04", "2027-07-05");

  const occurrences = occurrencesIn([before, schoolHoliday, dentist, after], householdPeriod(...june, "America/Chicago"));

  assert.deepEqual(occurrences.map(({ event }) => event), [schoolHoliday, dentist]);
});

// #131: where a timed occurrence sits on each household date it is shown on, as the household's clock reads it, in
// minutes from that date's midnight; and the labels of a date's hours in the same clock.

interface PartRow {
  name: string;
  event: EventTiming;
  householdTimezone: string;
  period: [firstDate: string, lastDate: string];
  parts: { date: string; start: number; end: number }[];
}

const partRows: PartRow[] = [
  ...([
    ["America/Chicago", "2027-06-10", 14 * 60, 15 * 60],
    ["Australia/Sydney", "2027-06-11", 5 * 60, 6 * 60],
    ["Australia/Lord_Howe", "2027-06-11", 5 * 60 + 30, 6 * 60 + 30],
    ["Asia/Kolkata", "2027-06-11", 30, 90],
    ["UTC", "2027-06-10", 19 * 60, 20 * 60],
  ] as const).map(([householdTimezone, date, start, end]): PartRow => ({
    name: `a timed event within one date in ${householdTimezone} starts and ends on that date at the household's clock times`,
    event: dentist, householdTimezone, period: june, parts: [{ date, start, end }],
  })),
  {
    name: "an occurrence crossing midnight has a part on each of its two dates, the first ending at midnight and the second starting at it",
    // 10:00 PM on May 20 to 2:00 AM on May 21 at UTC+10:30.
    event: timed("2027-05-20T11:30:00.000Z", "2027-05-20T15:30:00.000Z"), householdTimezone: "Australia/Lord_Howe", period: may,
    parts: [{ date: "2027-05-20", start: 22 * 60, end: 24 * 60 }, { date: "2027-05-21", start: 0, end: 2 * 60 }],
  },
  {
    name: "an occurrence ending exactly at midnight has no part on the date that begins then",
    // 10:00 PM on May 20 to midnight in America/Chicago.
    event: timed("2027-05-21T03:00:00.000Z", "2027-05-21T05:00:00.000Z"), householdTimezone: "America/Chicago", period: may,
    parts: [{ date: "2027-05-20", start: 22 * 60, end: 24 * 60 }],
  },
  {
    name: "an occurrence over a whole date and into the next has a part from midnight to midnight on the date between",
    event: nightShifts, householdTimezone: "America/Chicago", period: may,
    parts: [
      { date: "2027-05-14", start: 23 * 60, end: 24 * 60 }, { date: "2027-05-15", start: 0, end: 24 * 60 }, { date: "2027-05-16", start: 0, end: 60 },
    ],
  },
  {
    name: "a part is cut at the period's first date, from midnight, and its minutes are exact",
    // 11:50 PM on May 31 to 12:10 AM on June 1 in America/Chicago, read for June.
    event: timed("2027-06-01T04:50:00.000Z", "2027-06-01T05:10:00.000Z"), householdTimezone: "America/Chicago", period: june,
    parts: [{ date: "2027-06-01", start: 0, end: 10 }],
  },
  {
    name: "an occurrence over the hour the clocks skip in America/Chicago spans it, from 1:30 to 3:30 on the clock",
    // 1:30 AM CST to 3:30 AM CDT on March 14, 2027: one hour long.
    event: timed("2027-03-14T07:30:00.000Z", "2027-03-14T08:30:00.000Z"), householdTimezone: "America/Chicago", period: ["2027-03-14", "2027-03-14"],
    parts: [{ date: "2027-03-14", start: 90, end: 210 }],
  },
  {
    name: "an occurrence from the first to the second pass of 1:30 in America/Chicago starts and ends at the same clock time",
    // 1:30 AM CDT to 1:30 AM CST on November 7, 2027: one hour long.
    event: timed("2027-11-07T06:30:00.000Z", "2027-11-07T07:30:00.000Z"), householdTimezone: "America/Chicago", period: ["2027-11-07", "2027-11-07"],
    parts: [{ date: "2027-11-07", start: 90, end: 90 }],
  },
  {
    name: "an occurrence over the half hour the clocks skip in Australia/Lord_Howe spans it, from 1:45 to 2:45 on the clock",
    // 1:45 AM at UTC+10:30 to 2:45 AM at UTC+11 on October 3, 2027: half an hour long.
    event: timed("2027-10-02T15:15:00.000Z", "2027-10-02T15:45:00.000Z"), householdTimezone: "Australia/Lord_Howe", period: ["2027-10-03", "2027-10-03"],
    parts: [{ date: "2027-10-03", start: 105, end: 165 }],
  },
];

for (const row of partRows) {
  test(`the parts of a timed occurrence on its dates: ${row.name}`, () => {
    const [occurrence] = occurrencesIn([row.event], householdPeriod(...row.period, row.householdTimezone));

    assert.deepEqual(clockParts(occurrence, row.householdTimezone), row.parts);
  });
}

const clockHours = ["12 AM", ...Array.from({ length: 11 }, (_, hour) => `${hour + 1} AM`), "12 PM", ...Array.from({ length: 11 }, (_, hour) => `${hour + 1} PM`)];

const hourLabelRows: { name: string; date: string; householdTimezone: string; labels: (string | undefined)[] }[] = [
  { name: "a date with no clock change has every hour", date: "2027-06-10", householdTimezone: "America/Chicago", labels: clockHours },
  {
    name: "on the date the clocks go forward in America/Chicago, 2 AM is skipped",
    date: "2027-03-14", householdTimezone: "America/Chicago", labels: clockHours.map((label, hour) => hour === 2 ? undefined : label),
  },
  { name: "on the date the clocks go back in America/Chicago, 1 AM is labelled once", date: "2027-11-07", householdTimezone: "America/Chicago", labels: clockHours },
  {
    name: "on the date the clocks go forward half an hour in Australia/Lord_Howe, 2 AM is skipped",
    date: "2027-10-03", householdTimezone: "Australia/Lord_Howe", labels: clockHours.map((label, hour) => hour === 2 ? undefined : label),
  },
  { name: "in Asia/Kolkata", date: "2027-06-11", householdTimezone: "Asia/Kolkata", labels: clockHours },
];

for (const row of hourLabelRows) {
  test(`the hour labels of a household date: ${row.name}`, () => {
    assert.deepEqual(hourLabels(row.date, row.householdTimezone).map(plainSpaces), row.labels);
  });
}

// Series. Each row gives a stored series, a household timezone and a period, and the start of every occurrence in
// the period. RFC 5545's examples (section 3.8.5.3) all start at 9:00 AM on September 2, 1997 in America/New_York;
// a row transcribed from one names it. The RFC writes an end as the instant UNTIL=19971224T000000Z, which is the end
// date December 23 here: the last occurrence it allows is the one on December 23.
type RuleEnd = { endDate: string } | { count: number } | undefined;

function rule(frequency: RecurrenceRule["frequency"], end?: RuleEnd, weekdays: RecurrenceRule["weekdays"] = []): RecurrenceRule {
  return { frequency, weekdays, endDate: null, count: null, ...end };
}

function timedSeries(startsAt: string, endsAt: string, timezone: string, recurrence: RecurrenceRule): EventTiming {
  return { kind: "timed", startsAt, endsAt, timezone, recurrence };
}

function allDaySeries(date: string, endsAt: string, recurrence: RecurrenceRule): EventTiming {
  return { kind: "all-day", startsAt: date, endsAt, timezone: null, recurrence };
}

/** The instants at one UTC clock time on each of the days given of one month. */
function on(month: string, days: number[], utcTime: string) {
  return days.map((dayOfMonth) => `${month}-${String(dayOfMonth).padStart(2, "0")}T${utcTime}:00.000Z`);
}

function daysFrom(first: number, last: number) {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

interface SeriesRow {
  name: string;
  event: EventTiming;
  householdTimezone: string;
  period: [firstDate: string, lastDate: string];
  /** The start of each occurrence in the period, in order: an instant, or the date of an all-day occurrence. */
  starts: string[];
  /** The household dates each occurrence is shown on, when the row is about them. */
  shownOn?: string[][];
  clock?: [start: string, end: string][];
}

const rfcSeries = (recurrence: RecurrenceRule) =>
  timedSeries("1997-09-02T13:00:00.000Z", "1997-09-02T14:00:00.000Z", "America/New_York", recurrence);
const autumn1997: SeriesRow["period"] = ["1997-09-01", "1997-12-31"];
// 2:30 AM does not exist in America/Chicago on March 14, 2027, when clocks go from 2:00 AM to 3:00 AM.
const chicagoNight = (recurrence: RecurrenceRule) =>
  timedSeries("2027-03-12T08:30:00.000Z", "2027-03-12T09:00:00.000Z", "America/Chicago", recurrence);
const march: SeriesRow["period"] = ["2027-03-01", "2027-03-31"];
// Thursdays at 2:00 PM in America/Chicago, from June 10, 2027.
const lesson = timedSeries("2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z", "America/Chicago", rule("weekly"));
// 9:00 AM UTC every day from January 1, 2027.
const dailyUtc = (end?: RuleEnd) => timedSeries("2027-01-01T09:00:00.000Z", "2027-01-01T10:00:00.000Z", "UTC", rule("daily", end));
// 7:00 AM in Asia/Kolkata (UTC+5:30) on the 15th of each month, from January 15, 2027.
const rent = (end?: RuleEnd) => timedSeries("2027-01-15T01:30:00.000Z", "2027-01-15T02:30:00.000Z", "Asia/Kolkata", rule("monthly", end));
// 10:00 AM in Australia/Lord_Howe (UTC+10:30 in August) on August 20 of each year, from 2027.
const regatta = (end?: RuleEnd) =>
  timedSeries("2027-08-19T23:30:00.000Z", "2027-08-20T01:30:00.000Z", "Australia/Lord_Howe", rule("yearly", end));
// 6:00 PM in Australia/Sydney (UTC+10 in June) on Mondays and Wednesdays, from Monday June 7, 2027.
const training = (end?: RuleEnd) =>
  timedSeries("2027-06-07T08:00:00.000Z", "2027-06-07T09:00:00.000Z", "Australia/Sydney", rule("weekly", end, ["monday", "wednesday"]));
const leapDay = (end?: RuleEnd) => allDaySeries("2028-02-29", "2028-03-01", rule("yearly", end));

const seriesRows: SeriesRow[] = [
  {
    name: "daily for 10 occurrences (RFC 5545, \"Daily for 10 occurrences\")",
    event: rfcSeries(rule("daily", { count: 10 })), householdTimezone: "America/New_York", period: autumn1997,
    starts: on("1997-09", daysFrom(2, 11), "13:00"),
  },
  {
    name: "daily until December 23, 1997, across the end of daylight time (RFC 5545, \"Daily until December 24, 1997\")",
    event: rfcSeries(rule("daily", { endDate: "1997-12-23" })), householdTimezone: "America/New_York", period: autumn1997,
    starts: [
      ...on("1997-09", daysFrom(2, 30), "13:00"), ...on("1997-10", daysFrom(1, 25), "13:00"),
      ...on("1997-10", daysFrom(26, 31), "14:00"), ...on("1997-11", daysFrom(1, 30), "14:00"), ...on("1997-12", daysFrom(1, 23), "14:00"),
    ],
  },
  {
    name: "weekly for 10 occurrences (RFC 5545, \"Weekly for 10 occurrences\")",
    event: rfcSeries(rule("weekly", { count: 10 })), householdTimezone: "America/New_York", period: autumn1997,
    starts: [
      ...on("1997-09", [2, 9, 16, 23, 30], "13:00"), ...on("1997-10", [7, 14, 21], "13:00"),
      ...on("1997-10", [28], "14:00"), ...on("1997-11", [4], "14:00"),
    ],
  },
  {
    name: "weekly until December 23, 1997 (RFC 5545, \"Weekly until December 24, 1997\")",
    event: rfcSeries(rule("weekly", { endDate: "1997-12-23" })), householdTimezone: "America/New_York", period: autumn1997,
    starts: [
      ...on("1997-09", [2, 9, 16, 23, 30], "13:00"), ...on("1997-10", [7, 14, 21], "13:00"),
      ...on("1997-10", [28], "14:00"), ...on("1997-11", [4, 11, 18, 25], "14:00"), ...on("1997-12", [2, 9, 16, 23], "14:00"),
    ],
  },
  {
    name: "weekly on Tuesday and Thursday until October 6, 1997 (RFC 5545, \"Weekly on Tuesday and Thursday for five weeks\", UNTIL form)",
    event: rfcSeries(rule("weekly", { endDate: "1997-10-06" }, ["tuesday", "thursday"])),
    householdTimezone: "America/New_York", period: autumn1997,
    starts: [...on("1997-09", [2, 4, 9, 11, 16, 18, 23, 25, 30], "13:00"), ...on("1997-10", [2], "13:00")],
  },
  {
    name: "weekly on Tuesday and Thursday for 10 occurrences (RFC 5545, \"Weekly on Tuesday and Thursday for five weeks\", COUNT form)",
    event: rfcSeries(rule("weekly", { count: 10 }, ["tuesday", "thursday"])),
    householdTimezone: "America/New_York", period: autumn1997,
    starts: [...on("1997-09", [2, 4, 9, 11, 16, 18, 23, 25, 30], "13:00"), ...on("1997-10", [2], "13:00")],
  },
  {
    name: "a series has no occurrence in a period before its first",
    event: rfcSeries(rule("daily")), householdTimezone: "America/New_York", period: ["1997-08-01", "1997-09-01"], starts: [],
  },
  // RFC 5545 has no example of these rules on their own: every monthly and yearly example adds a BY part.
  {
    name: "daily with no end in UTC, in a later month",
    event: dailyUtc(), householdTimezone: "UTC", period: june, starts: on("2027-06", daysFrom(1, 30), "09:00"),
  },
  {
    name: "daily with an end date in UTC has an occurrence on the end date and none on the day after",
    event: dailyUtc({ endDate: "2027-06-10" }), householdTimezone: "UTC", period: june, starts: on("2027-06", daysFrom(1, 10), "09:00"),
  },
  {
    name: "daily with a count in UTC ends with the occurrence of that number",
    // January has 31 occurrences, so the 40th is on February 9.
    event: dailyUtc({ count: 40 }), householdTimezone: "UTC", period: ["2027-02-01", "2027-02-28"],
    starts: on("2027-02", daysFrom(1, 9), "09:00"),
  },
  {
    name: "weekly on Monday and Wednesday with no end in Australia/Sydney",
    event: training(), householdTimezone: "Australia/Sydney", period: june,
    starts: on("2027-06", [7, 9, 14, 16, 21, 23, 28, 30], "08:00"),
  },
  {
    name: "weekly on Monday and Wednesday with an end date in Australia/Sydney",
    event: training({ endDate: "2027-06-21" }), householdTimezone: "Australia/Sydney", period: june,
    starts: on("2027-06", [7, 9, 14, 16, 21], "08:00"),
  },
  {
    name: "weekly on Monday and Wednesday with a count in Australia/Sydney",
    event: training({ count: 3 }), householdTimezone: "Australia/Sydney", period: june,
    starts: on("2027-06", [7, 9, 14], "08:00"),
  },
  {
    name: "weekly on a weekday other than the first occurrence's still has its first occurrence",
    // The series starts on Monday June 7 and its rule names only Wednesday.
    event: timedSeries("2027-06-07T08:00:00.000Z", "2027-06-07T09:00:00.000Z", "Australia/Sydney", rule("weekly", undefined, ["wednesday"])),
    householdTimezone: "Australia/Sydney", period: ["2027-06-01", "2027-06-13"],
    starts: on("2027-06", [7, 9], "08:00"),
  },
  {
    name: "monthly with no end in Asia/Kolkata",
    event: rent(), householdTimezone: "Asia/Kolkata", period: ["2027-03-01", "2027-05-31"],
    starts: ["2027-03-15T01:30:00.000Z", "2027-04-15T01:30:00.000Z", "2027-05-15T01:30:00.000Z"],
  },
  {
    name: "monthly with an end date in Asia/Kolkata",
    event: rent({ endDate: "2027-04-15" }), householdTimezone: "Asia/Kolkata", period: ["2027-03-01", "2027-05-31"],
    starts: ["2027-03-15T01:30:00.000Z", "2027-04-15T01:30:00.000Z"],
  },
  {
    name: "monthly with a count in Asia/Kolkata",
    event: rent({ count: 3 }), householdTimezone: "Asia/Kolkata", period: ["2027-03-01", "2027-05-31"],
    starts: ["2027-03-15T01:30:00.000Z"],
  },
  {
    name: "yearly with no end in Australia/Lord_Howe",
    event: regatta(), householdTimezone: "Australia/Lord_Howe", period: ["2029-08-01", "2029-08-31"],
    starts: ["2029-08-19T23:30:00.000Z"], shownOn: [["2029-08-20"]], clock: [["10:00 AM", "12:00 PM"]],
  },
  {
    name: "yearly with an end date in Australia/Lord_Howe has its last occurrence on the end date",
    event: regatta({ endDate: "2028-08-20" }), householdTimezone: "Australia/Lord_Howe", period: ["2028-01-01", "2029-12-31"],
    starts: ["2028-08-19T23:30:00.000Z"],
  },
  {
    name: "yearly with a count in Australia/Lord_Howe",
    event: regatta({ count: 2 }), householdTimezone: "Australia/Lord_Howe", period: ["2028-01-01", "2029-12-31"],
    starts: ["2028-08-19T23:30:00.000Z"],
  },
  // Clock changes.
  {
    name: "a timed series in America/Chicago has no occurrence on the date its clock time falls in the spring-forward gap, and is at the same clock time before and after",
    event: chicagoNight(rule("daily")), householdTimezone: "America/Chicago", period: ["2027-03-12", "2027-03-16"],
    // 2:30 AM is 08:30 UTC before the change and 07:30 UTC after it.
    starts: ["2027-03-12T08:30:00.000Z", "2027-03-13T08:30:00.000Z", "2027-03-15T07:30:00.000Z", "2027-03-16T07:30:00.000Z"],
    shownOn: [["2027-03-12"], ["2027-03-13"], ["2027-03-15"], ["2027-03-16"]],
    clock: [["2:30 AM", "3:00 AM"], ["2:30 AM", "3:00 AM"], ["2:30 AM", "3:00 AM"], ["2:30 AM", "3:00 AM"]],
  },
  {
    name: "a timed series in Australia/Lord_Howe has no occurrence on the date its clock time falls in the half-hour gap",
    // Clocks go from 2:00 AM to 2:30 AM on October 3, 2027: 2:15 AM is at UTC+10:30 before and UTC+11 after.
    event: timedSeries("2027-10-01T15:45:00.000Z", "2027-10-01T16:00:00.000Z", "Australia/Lord_Howe", rule("daily")),
    householdTimezone: "Australia/Lord_Howe", period: ["2027-10-02", "2027-10-04"],
    starts: ["2027-10-01T15:45:00.000Z", "2027-10-03T15:15:00.000Z"],
    shownOn: [["2027-10-02"], ["2027-10-04"]], clock: [["2:15 AM", "2:30 AM"], ["2:15 AM", "2:30 AM"]],
  },
  {
    name: "a timed series in Australia/Sydney has no occurrence on the date its clock time falls in the spring-forward gap",
    // Clocks go from 2:00 AM to 3:00 AM on October 3, 2027: 2:30 AM is at UTC+10 before and UTC+11 after.
    event: timedSeries("2027-10-01T16:30:00.000Z", "2027-10-01T17:00:00.000Z", "Australia/Sydney", rule("daily")),
    householdTimezone: "Australia/Sydney", period: ["2027-10-02", "2027-10-04"],
    starts: ["2027-10-01T16:30:00.000Z", "2027-10-03T15:30:00.000Z"],
  },
  {
    name: "a timed series in America/Chicago whose clock time happens twice at fall-back starts at the first of the two instants",
    // Clocks go from 2:00 AM back to 1:00 AM on November 7, 2027: 1:30 AM is first at UTC-5, then at UTC-6.
    event: timedSeries("2027-11-06T06:30:00.000Z", "2027-11-06T07:00:00.000Z", "America/Chicago", rule("daily")),
    householdTimezone: "America/Chicago", period: ["2027-11-06", "2027-11-08"],
    starts: ["2027-11-06T06:30:00.000Z", "2027-11-07T06:30:00.000Z", "2027-11-08T07:30:00.000Z"],
  },
  {
    name: "a timed series in Australia/Lord_Howe whose clock time happens twice at fall-back starts at the first of the two instants",
    // Clocks go from 2:00 AM back to 1:30 AM on April 4, 2027: 1:45 AM is first at UTC+11, then at UTC+10:30.
    event: timedSeries("2027-04-02T14:45:00.000Z", "2027-04-02T15:00:00.000Z", "Australia/Lord_Howe", rule("daily")),
    householdTimezone: "Australia/Lord_Howe", period: ["2027-04-03", "2027-04-05"],
    starts: ["2027-04-02T14:45:00.000Z", "2027-04-03T14:45:00.000Z", "2027-04-04T15:15:00.000Z"],
  },
  {
    name: "a count of 5 whose clock time meets the spring-forward gap still has 5 occurrences, with none on the gap's date",
    event: chicagoNight(rule("daily", { count: 5 })), householdTimezone: "America/Chicago", period: march,
    starts: [
      "2027-03-12T08:30:00.000Z", "2027-03-13T08:30:00.000Z", "2027-03-15T07:30:00.000Z", "2027-03-16T07:30:00.000Z",
      "2027-03-17T07:30:00.000Z",
    ],
  },
  // Dates that some months and years do not have (RFC 5545 section 3.3.10: such an instance is ignored and not counted).
  {
    name: "monthly on the 31st has no occurrence in a month without a 31st",
    event: timedSeries("2027-01-31T10:00:00.000Z", "2027-01-31T11:00:00.000Z", "UTC", rule("monthly")),
    householdTimezone: "UTC", period: ["2027-01-01", "2027-12-31"],
    starts: ["01", "03", "05", "07", "08", "10", "12"].map((month) => `2027-${month}-31T10:00:00.000Z`),
  },
  {
    name: "monthly on the 31st has no occurrence in February, and none moved to a nearby date",
    event: timedSeries("2027-01-31T10:00:00.000Z", "2027-01-31T11:00:00.000Z", "UTC", rule("monthly")),
    householdTimezone: "UTC", period: ["2027-02-01", "2027-03-30"], starts: [],
  },
  {
    name: "an all-day monthly series on the 30th has no occurrence in February",
    event: allDaySeries("2027-01-30", "2027-01-31", rule("monthly")), householdTimezone: "Asia/Kolkata",
    period: ["2027-01-01", "2027-04-30"], starts: ["2027-01-30", "2027-03-30", "2027-04-30"],
  },
  {
    name: "monthly on the 31st with a count does not count the months without a 31st",
    event: timedSeries("2027-01-31T10:00:00.000Z", "2027-01-31T11:00:00.000Z", "UTC", rule("monthly", { count: 3 })),
    householdTimezone: "UTC", period: ["2027-01-01", "2027-12-31"],
    starts: ["2027-01-31T10:00:00.000Z", "2027-03-31T10:00:00.000Z", "2027-05-31T10:00:00.000Z"],
  },
  {
    name: "yearly on February 29 has no occurrence in a year that is not a leap year",
    event: leapDay(), householdTimezone: "America/Chicago", period: ["2028-03-01", "2031-12-31"], starts: [],
  },
  {
    name: "yearly on February 29 has an occurrence in each leap year",
    event: leapDay(), householdTimezone: "America/Chicago", period: ["2028-01-01", "2036-12-31"],
    starts: ["2028-02-29", "2032-02-29", "2036-02-29"],
  },
  {
    name: "yearly on February 29 has no occurrence in 2100, which is not a leap year",
    event: leapDay(), householdTimezone: "UTC", period: ["2097-01-01", "2104-12-31"], starts: ["2104-02-29"],
  },
  {
    name: "a timed yearly series on February 29 in Australia/Sydney with a count of 2 has its second occurrence four years on",
    // 9:00 AM at UTC+11.
    event: timedSeries("2028-02-28T22:00:00.000Z", "2028-02-28T23:00:00.000Z", "Australia/Sydney", rule("yearly", { count: 2 })),
    householdTimezone: "Australia/Sydney", period: ["2028-01-01", "2040-12-31"],
    starts: ["2028-02-28T22:00:00.000Z", "2032-02-28T22:00:00.000Z"],
  },
  // The end date is read in the event timezone.
  {
    name: "an end date is read in the event timezone Australia/Sydney, so the last occurrence is on the household date before it in America/Chicago",
    // 8:00 AM in Sydney on June 1 to 5 is 5:00 PM in Chicago on May 31 to June 4.
    event: timedSeries("2027-05-31T22:00:00.000Z", "2027-05-31T23:00:00.000Z", "Australia/Sydney", rule("daily", { endDate: "2027-06-05" })),
    householdTimezone: "America/Chicago", period: june,
    starts: on("2027-06", [1, 2, 3, 4], "22:00"),
    shownOn: [["2027-06-01"], ["2027-06-02"], ["2027-06-03"], ["2027-06-04"]],
  },
  {
    name: "an end date is read in the event timezone America/Chicago, so the last occurrence is on the household date after it in Australia/Sydney",
    // 8:00 PM in Chicago on June 1 to 3 is 11:00 AM in Sydney on June 2 to 4.
    event: timedSeries("2027-06-02T01:00:00.000Z", "2027-06-02T02:00:00.000Z", "America/Chicago", rule("daily", { endDate: "2027-06-03" })),
    householdTimezone: "Australia/Sydney", period: june,
    starts: on("2027-06", [2, 3, 4], "01:00"),
    shownOn: [["2027-06-02"], ["2027-06-03"], ["2027-06-04"]],
  },
  ...householdTimezones.map((householdTimezone): SeriesRow => ({
    name: `an all-day series with an end date has its last occurrence on that date in ${householdTimezone}: the end date is a plain date`,
    event: allDaySeries("2027-06-01", "2027-06-02", rule("daily", { endDate: "2027-06-05" })), householdTimezone, period: june,
    starts: ["2027-06-01", "2027-06-02", "2027-06-03", "2027-06-04", "2027-06-05"],
    shownOn: [["2027-06-01"], ["2027-06-02"], ["2027-06-03"], ["2027-06-04"], ["2027-06-05"]],
  })),
  // The same stored series in two household timezones.
  {
    name: "a timed series saved in America/Chicago is shown there on its own dates",
    event: lesson, householdTimezone: "America/Chicago", period: june,
    starts: on("2027-06", [10, 17, 24], "19:00"), shownOn: [["2027-06-10"], ["2027-06-17"], ["2027-06-24"]],
    clock: [["2:00 PM", "3:00 PM"], ["2:00 PM", "3:00 PM"], ["2:00 PM", "3:00 PM"]],
  },
  {
    name: "the same timed series has the same instants in Australia/Sydney, each shown on the next household date",
    event: lesson, householdTimezone: "Australia/Sydney", period: june,
    starts: on("2027-06", [10, 17, 24], "19:00"), shownOn: [["2027-06-11"], ["2027-06-18"], ["2027-06-25"]],
    clock: [["5:00 AM", "6:00 AM"], ["5:00 AM", "6:00 AM"], ["5:00 AM", "6:00 AM"]],
  },
  ...["America/Chicago", "Australia/Sydney"].map((householdTimezone): SeriesRow => ({
    name: `an all-day series has the same dates in ${householdTimezone}`,
    event: allDaySeries("2027-06-10", "2027-06-11", rule("weekly")), householdTimezone, period: june,
    starts: ["2027-06-10", "2027-06-17", "2027-06-24"], shownOn: [["2027-06-10"], ["2027-06-17"], ["2027-06-24"]],
  })),
  {
    name: "a timed occurrence crossing midnight is one occurrence shown on both dates",
    // Fridays from 11:00 PM to 1:00 AM in America/Chicago, from May 14, 2027.
    event: timedSeries("2027-05-15T04:00:00.000Z", "2027-05-15T06:00:00.000Z", "America/Chicago", rule("weekly")),
    householdTimezone: "America/Chicago", period: ["2027-05-17", "2027-05-31"],
    starts: ["2027-05-22T04:00:00.000Z", "2027-05-29T04:00:00.000Z"],
    shownOn: [["2027-05-21", "2027-05-22"], ["2027-05-28", "2027-05-29"]],
    clock: [["May 21, 11:00 PM", "May 22, 1:00 AM"], ["May 28, 11:00 PM", "May 29, 1:00 AM"]],
  },
  {
    name: "an occurrence that began before the period and ends in it is shown on the period's dates",
    event: timedSeries("2027-05-15T04:00:00.000Z", "2027-05-15T06:00:00.000Z", "America/Chicago", rule("weekly")),
    householdTimezone: "America/Chicago", period: ["2027-05-22", "2027-05-23"],
    starts: ["2027-05-22T04:00:00.000Z"], shownOn: [["2027-05-22"]],
  },
  // A period far from the series' first occurrence. Each of these is answered from the period, not by stepping
  // through the occurrences since the first. The test after the table asks it of enough series to show the difference.
  {
    name: "a daily series is answered for a month 500 years after it began",
    event: dailyUtc(), householdTimezone: "UTC", period: ["2527-03-01", "2527-03-31"], starts: on("2527-03", daysFrom(1, 31), "09:00"),
  },
  {
    name: "a daily series that began in the year 1000 is answered for December 9999, the last month a wall display can show",
    event: timedSeries("1000-01-01T10:00:00.000Z", "1000-01-01T11:00:00.000Z", "UTC", rule("daily")),
    householdTimezone: "UTC", period: lastMonth, starts: on("9999-12", daysFrom(1, 31), "10:00"),
  },
  {
    name: "a daily series is answered for December 9999 in Australia/Sydney, where its last occurrence of the year is on December 31",
    event: timedSeries("1000-01-01T10:00:00.000Z", "1000-01-01T11:00:00.000Z", "UTC", rule("daily")),
    householdTimezone: "Australia/Sydney", period: lastMonth, starts: on("9999-12", daysFrom(1, 31), "10:00"),
  },
  {
    name: "a daily series has no occurrence that would end after the last instant that can be stored",
    // 11:30 PM to 12:30 AM UTC: the occurrence of December 31, 9999 would end in the year 10000.
    event: timedSeries("2027-01-01T23:30:00.000Z", "2027-01-02T00:30:00.000Z", "UTC", rule("daily")),
    householdTimezone: "UTC", period: lastMonth, starts: ["9999-11-30T23:30:00.000Z", ...on("9999-12", daysFrom(1, 30), "23:30")],
  },
  {
    name: "an all-day daily series is answered for December 9999 up to the last date that can be stored, December 30",
    event: allDaySeries("1000-01-01", "1000-01-02", rule("daily")), householdTimezone: "America/Chicago", period: lastMonth,
    starts: daysFrom(1, 30).map((dayOfMonth) => `9999-12-${String(dayOfMonth).padStart(2, "0")}`),
  },
  {
    name: "a weekly series is answered for December 9999",
    // January 1, 1000 and December 1, 9999 are both Wednesdays.
    event: timedSeries("1000-01-01T10:00:00.000Z", "1000-01-01T11:00:00.000Z", "UTC", rule("weekly")),
    householdTimezone: "UTC", period: lastMonth, starts: on("9999-12", [1, 8, 15, 22, 29], "10:00"),
  },
  {
    name: "a monthly series on the 31st is answered for December 9999 and has no occurrence in November 9999",
    event: timedSeries("1000-01-31T10:00:00.000Z", "1000-01-31T11:00:00.000Z", "UTC", rule("monthly")),
    householdTimezone: "UTC", period: ["9999-11-01", "9999-12-31"], starts: ["9999-12-31T10:00:00.000Z"],
  },
  {
    name: "a yearly series on February 29 that never occurs in the period is answered with nothing",
    event: allDaySeries("1004-02-29", "1004-03-01", rule("yearly")), householdTimezone: "UTC", period: lastMonth, starts: [],
  },
  {
    name: "a daily series with a count of 999 has no occurrence 500 years after it ended",
    event: dailyUtc({ count: 999 }), householdTimezone: "UTC", period: ["2527-03-01", "2527-03-31"], starts: [],
  },
  {
    name: "a yearly series on February 29 with a count of 999 would run past the year 9999 and still has occurrences in it",
    event: allDaySeries("8000-02-29", "8000-03-01", rule("yearly", { count: 999 })), householdTimezone: "UTC",
    period: ["9996-01-01", "9996-12-31"], starts: ["9996-02-29"],
  },
];

for (const row of seriesRows) {
  test(`occurrences of a series for a period: ${row.name}`, () => {
    const period = householdPeriod(...row.period, row.householdTimezone);

    const occurrences = occurrencesIn([row.event], period);

    assert.deepEqual(occurrences.map(({ startsAt }) => startsAt), row.starts);
    if (row.shownOn) assert.deepEqual(occurrences.map(({ dates }) => dates), row.shownOn);
    if (row.clock) {
      assert.deepEqual(occurrences.map(({ clock }) => [plainSpaces(clock?.start), plainSpaces(clock?.end)]), row.clock);
    }
    // Every occurrence lasts as long as the first, which the stored timing describes.
    const length = Date.parse(row.event.endsAt) - Date.parse(row.event.startsAt);
    for (const occurrence of occurrences) {
      assert.equal(occurrence.event, row.event);
      assert.equal(Date.parse(occurrence.endsAt) - Date.parse(occurrence.startsAt), length, occurrence.startsAt);
    }
  });
}

// Stepping from each series' first occurrence would take some three million steps for each of these series, and
// several billion in all: the test would not finish within the limit the suite is run under.
test("occurrences for the last month a wall display can show are worked out from that month, however long the series have run", () => {
  const sinceTheYear1000 = [
    ...Array.from({ length: 2000 }, () => allDaySeries("1000-01-01", "1000-01-02", rule("daily"))),
    ...Array.from({ length: 2000 }, () => allDaySeries("1000-01-01", "1000-01-02", rule("weekly", undefined, ["saturday"]))),
    ...Array.from({ length: 2000 }, () => allDaySeries("1000-01-31", "1000-02-01", rule("monthly"))),
    ...Array.from({ length: 2000 }, () => allDaySeries("1004-02-29", "1004-03-01", rule("yearly"))),
    ...Array.from({ length: 100 }, () => timedSeries("1000-01-01T10:00:00.000Z", "1000-01-01T11:00:00.000Z", "America/Chicago", rule("daily"))),
    ...Array.from({ length: 100 }, () => timedSeries("1000-01-01T10:00:00.000Z", "1000-01-01T11:00:00.000Z", "Australia/Lord_Howe", rule("daily", { count: 999 }))),
  ];

  const occurrences = occurrencesIn(sinceTheYear1000, householdPeriod(...lastMonth, "UTC"));

  // Daily on December 1 to 30, weekly on five Wednesdays and four Saturdays, and nothing on the 31st or on
  // February 29, for the all-day series; daily on 31 dates for the timed series with no end, and none for those that ended.
  assert.equal(occurrences.length, 2000 * 30 + 2000 * 9 + 100 * 31);
  assert.equal(occurrences.at(-1)?.occurrenceDate, "9999-12-31");
});

// Two loads that cost seconds a call when each occurrence, or each step of a count, is read from the clock or
// walked again. They assert what is returned and set no time limit: the limit the suite is run under is the guard.
test("2,000 daily timed series are answered for a month in which the clocks change, each with its own occurrences", () => {
  // In America/Chicago from January 4, 2027: half at 9:00 AM, and half at 2:30 AM, which March 14 does not have.
  const morning = () => timedSeries("2027-01-04T15:00:00.000Z", "2027-01-04T16:00:00.000Z", "America/Chicago", rule("daily"));
  const night = () => timedSeries("2027-01-04T08:30:00.000Z", "2027-01-04T09:00:00.000Z", "America/Chicago", rule("daily"));
  const series = Array.from({ length: 2000 }, (_, index) => index % 2 ? night() : morning());

  const occurrences = occurrencesIn(series, householdPeriod(...march, "America/Chicago"));

  const expected = {
    morning: [...on("2027-03", daysFrom(1, 13), "15:00"), ...on("2027-03", daysFrom(14, 31), "14:00")],
    night: [...on("2027-03", daysFrom(1, 13), "08:30"), ...on("2027-03", daysFrom(15, 31), "07:30")],
  };
  assert.equal(occurrences.length, 1000 * 31 + 1000 * 30);
  for (const [index, event] of series.entries()) {
    const own = occurrences.slice(Math.floor(index / 2) * 61 + (index % 2) * 31, Math.floor(index / 2) * 61 + 31 + (index % 2) * 30);
    assert.ok(own.every((occurrence) => occurrence.event === event), `series ${index}`);
    assert.deepEqual(own.map(({ startsAt }) => startsAt), index % 2 ? expected.night : expected.morning, `series ${index}`);
    assert.deepEqual([...new Set(own.map(({ clock }) => plainSpaces(clock?.start)))], [index % 2 ? "2:30 AM" : "9:00 AM"], `series ${index}`);
    assert.deepEqual(own.map(({ dates }) => dates[0].slice(8)), own.map(({ occurrenceDate }) => occurrenceDate?.slice(8)), `series ${index}`);
  }
});

test("2,000 all-day series with a count of 999 are answered for the month of their last occurrence and for a month after it", () => {
  // Monthly on the 15th from January 2000: the 999th occurrence is 998 months on, on March 15, 2083.
  // Yearly on June 10 from 2000: the 999th is on June 10, 2998.
  const series = Array.from({ length: 2000 }, (_, index) => index % 2
    ? allDaySeries("2000-06-10", "2000-06-11", rule("yearly", { count: 999 }))
    : allDaySeries("2000-01-15", "2000-01-16", rule("monthly", { count: 999 })));
  const starts = (firstDate: string, lastDate: string) =>
    occurrencesIn(series, householdPeriod(firstDate, lastDate, "Australia/Sydney")).map(({ startsAt }) => startsAt);
  const ended = (firstDate: string) => {
    const period = householdPeriod(firstDate, firstDate, "Australia/Sydney");
    return series.map((each) => seriesEndsBefore(each, period));
  };

  assert.deepEqual(starts("2083-03-01", "2083-03-31"), series.flatMap((_, index) => index % 2 ? ["2083-06-10"] : ["2083-03-15"]).filter((date) => date.startsWith("2083-03")));
  assert.deepEqual(starts("2083-04-01", "2083-06-30"), Array.from({ length: 1000 }, () => "2083-06-10"));
  assert.deepEqual(starts("2998-06-01", "2998-06-30"), Array.from({ length: 1000 }, () => "2998-06-10"));
  assert.deepEqual(starts("2999-06-01", "2999-06-30"), []);
  assert.deepEqual(ended("2083-03-15"), series.map(() => false));
  assert.deepEqual(ended("2083-03-16"), series.map((_, index) => index % 2 === 0));
  assert.deepEqual(ended("2998-06-10"), series.map((_, index) => index % 2 === 0));
  assert.deepEqual(ended("2998-06-11"), series.map(() => true));
});

test("the same stored timed series read with two household timezones has the same instants, and an occurrence on a different household date", () => {
  const inChicago = occurrencesIn([lesson], householdPeriod(...june, "America/Chicago"));
  const inSydney = occurrencesIn([lesson], householdPeriod(...june, "Australia/Sydney"));

  assert.deepEqual(inSydney.map(({ startsAt, endsAt }) => [startsAt, endsAt]), inChicago.map(({ startsAt, endsAt }) => [startsAt, endsAt]));
  assert.deepEqual(inChicago[0].dates, ["2027-06-10"]);
  assert.deepEqual(inSydney[0].dates, ["2027-06-11"]);
});

test("each occurrence of a series is identified by its start date in the event timezone, whatever the household timezone, and a single event's occurrence by nothing", () => {
  const allDay = allDaySeries("2027-06-10", "2027-06-11", rule("weekly"));
  for (const householdTimezone of householdTimezones) {
    const occurrences = occurrencesIn([lesson, allDay, dentist], householdPeriod("2027-06-01", "2027-06-18", householdTimezone));

    assert.deepEqual(occurrences.map(({ occurrenceDate }) => occurrenceDate),
      ["2027-06-10", "2027-06-17", "2027-06-10", "2027-06-17", undefined], householdTimezone);
  }
});

const occurrenceOnRows: { name: string; series: EventTiming; date: string; occurrence: { startsAt: string; endsAt: string } | undefined }[] = [
  {
    name: "the first occurrence", series: lesson, date: "2027-06-10",
    occurrence: { startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z" },
  },
  {
    name: "a later occurrence, across the end of daylight time", series: lesson, date: "2027-11-11",
    occurrence: { startsAt: "2027-11-11T20:00:00.000Z", endsAt: "2027-11-11T21:00:00.000Z" },
  },
  { name: "a date the rule does not fall on", series: lesson, date: "2027-06-11", occurrence: undefined },
  { name: "a date before the first occurrence", series: lesson, date: "2027-06-03", occurrence: undefined },
  { name: "a date in the spring-forward gap", series: chicagoNight(rule("daily")), date: "2027-03-14", occurrence: undefined },
  {
    name: "the date after the gap", series: chicagoNight(rule("daily")), date: "2027-03-15",
    occurrence: { startsAt: "2027-03-15T07:30:00.000Z", endsAt: "2027-03-15T08:00:00.000Z" },
  },
  {
    name: "the last occurrence of a count that met the gap", series: chicagoNight(rule("daily", { count: 5 })), date: "2027-03-17",
    occurrence: { startsAt: "2027-03-17T07:30:00.000Z", endsAt: "2027-03-17T08:00:00.000Z" },
  },
  { name: "the date after a count is used up", series: chicagoNight(rule("daily", { count: 5 })), date: "2027-03-18", occurrence: undefined },
  {
    name: "the end date", series: dailyUtc({ endDate: "2027-06-10" }), date: "2027-06-10",
    occurrence: { startsAt: "2027-06-10T09:00:00.000Z", endsAt: "2027-06-10T10:00:00.000Z" },
  },
  { name: "the day after the end date", series: dailyUtc({ endDate: "2027-06-10" }), date: "2027-06-11", occurrence: undefined },
  {
    name: "the date in the event timezone, not the UTC date",
    // 8:00 AM on June 2 in Australia/Sydney is still June 1 in UTC.
    series: timedSeries("2027-05-31T22:00:00.000Z", "2027-05-31T23:00:00.000Z", "Australia/Sydney", rule("daily")), date: "2027-06-02",
    occurrence: { startsAt: "2027-06-01T22:00:00.000Z", endsAt: "2027-06-01T23:00:00.000Z" },
  },
  {
    name: "an all-day series' plain date", series: leapDay(), date: "2032-02-29",
    occurrence: { startsAt: "2032-02-29", endsAt: "2032-03-01" },
  },
  { name: "February 28 of a series on February 29", series: leapDay(), date: "2029-02-28", occurrence: undefined },
  { name: "a date that is not on the calendar", series: leapDay(), date: "2029-02-29", occurrence: undefined },
  { name: "text that is not a date", series: lesson, date: "next Thursday", occurrence: undefined },
  { name: "a single event, which has no occurrence to name", series: dentist, date: "2027-06-10", occurrence: undefined },
  {
    name: "a date 500 years on", series: dailyUtc(), date: "2527-03-09",
    occurrence: { startsAt: "2527-03-09T09:00:00.000Z", endsAt: "2527-03-09T10:00:00.000Z" },
  },
];

for (const row of occurrenceOnRows) {
  test(`the occurrence of a series on a date: ${row.name}`, () => {
    assert.deepEqual(occurrenceOn(row.series, row.date), row.occurrence);
  });
}

// Recurrence exceptions. Each row gives a stored series with the exceptions the native calendar read for the period,
// and every occurrence in the period: its start, the date that identifies it, and whether it is a replacement.
type Exception = NonNullable<EventTiming["exceptions"]>[number];

function changed(occurrenceDate: string, startsAt: string, endsAt: string): Exception {
  return { occurrenceDate, replacement: { startsAt, endsAt } };
}

function cancelled(occurrenceDate: string): Exception {
  return { occurrenceDate };
}

function withExceptions(series: EventTiming, ...exceptions: Exception[]): EventTiming {
  return { ...series, exceptions };
}

interface ExceptionRow {
  name: string;
  event: EventTiming;
  householdTimezone: string;
  period: [firstDate: string, lastDate: string];
  /** Each occurrence in the period, in order: its start, its identifying date, and "changed" for a replacement. */
  occurrences: [startsAt: string, occurrenceDate: string, changed?: "changed"][];
  shownOn?: string[][];
  clock?: [start: string, end: string][];
}

const january: ExceptionRow["period"] = ["2027-01-01", "2027-01-31"];
// 8:00 AM in Australia/Sydney every day from June 1, 2027, which is 5:00 PM the day before in America/Chicago.
const sydneyMorning = timedSeries("2027-05-31T22:00:00.000Z", "2027-05-31T23:00:00.000Z", "Australia/Sydney", rule("daily"));
// An all-day series on Thursdays from June 10, 2027.
const marketDay = allDaySeries("2027-06-10", "2027-06-11", rule("weekly"));

const exceptionRows: ExceptionRow[] = [
  {
    name: "a changed occurrence is shown as its replacement, and its original date has no occurrence",
    // The lesson of June 17 is moved to Friday June 18 from 4:00 PM to 5:30 PM.
    event: withExceptions(lesson, changed("2027-06-17", "2027-06-18T21:00:00.000Z", "2027-06-18T22:30:00.000Z")),
    householdTimezone: "America/Chicago", period: june,
    occurrences: [
      ["2027-06-10T19:00:00.000Z", "2027-06-10"], ["2027-06-18T21:00:00.000Z", "2027-06-17", "changed"], ["2027-06-24T19:00:00.000Z", "2027-06-24"],
    ],
    shownOn: [["2027-06-10"], ["2027-06-18"], ["2027-06-24"]],
    clock: [["2:00 PM", "3:00 PM"], ["4:00 PM", "5:30 PM"], ["2:00 PM", "3:00 PM"]],
  },
  {
    name: "a cancelled occurrence is left out, and the others stay",
    event: withExceptions(lesson, cancelled("2027-06-17")), householdTimezone: "America/Chicago", period: june,
    occurrences: [["2027-06-10T19:00:00.000Z", "2027-06-10"], ["2027-06-24T19:00:00.000Z", "2027-06-24"]],
  },
  {
    name: "a count of 3 whose second occurrence is cancelled has two occurrences and no fourth date",
    event: withExceptions(dailyUtc({ count: 3 }), cancelled("2027-01-02")), householdTimezone: "UTC", period: january,
    occurrences: [["2027-01-01T09:00:00.000Z", "2027-01-01"], ["2027-01-03T09:00:00.000Z", "2027-01-03"]],
  },
  {
    name: "a count of 3 whose every occurrence is cancelled has none",
    event: withExceptions(dailyUtc({ count: 3 }), cancelled("2027-01-01"), cancelled("2027-01-02"), cancelled("2027-01-03")),
    householdTimezone: "UTC", period: january, occurrences: [],
  },
  {
    name: "a count of 3 whose second occurrence is changed still has three occurrences and no fourth date",
    event: withExceptions(dailyUtc({ count: 3 }), changed("2027-01-02", "2027-01-10T14:00:00.000Z", "2027-01-10T15:00:00.000Z")),
    householdTimezone: "UTC", period: january,
    occurrences: [
      ["2027-01-01T09:00:00.000Z", "2027-01-01"], ["2027-01-03T09:00:00.000Z", "2027-01-03"], ["2027-01-10T14:00:00.000Z", "2027-01-02", "changed"],
    ],
  },
  {
    name: "an occurrence moved to after the series' end date is shown in the period it now falls in",
    event: withExceptions(dailyUtc({ endDate: "2027-01-05" }), changed("2027-01-05", "2027-03-20T09:00:00.000Z", "2027-03-20T10:00:00.000Z")),
    householdTimezone: "UTC", period: march, occurrences: [["2027-03-20T09:00:00.000Z", "2027-01-05", "changed"]], shownOn: [["2027-03-20"]],
  },
  {
    name: "an occurrence moved to after the series' end date leaves the period between empty",
    event: withExceptions(dailyUtc({ endDate: "2027-01-05" }), changed("2027-01-05", "2027-03-20T09:00:00.000Z", "2027-03-20T10:00:00.000Z")),
    householdTimezone: "UTC", period: ["2027-02-01", "2027-02-28"], occurrences: [],
  },
  {
    name: "an occurrence moved to before the series' first occurrence is shown in the period it now falls in",
    event: withExceptions(lesson, changed("2027-06-10", "2027-05-20T19:00:00.000Z", "2027-05-20T20:00:00.000Z")),
    householdTimezone: "America/Chicago", period: may, occurrences: [["2027-05-20T19:00:00.000Z", "2027-06-10", "changed"]], shownOn: [["2027-05-20"]],
  },
  {
    name: "the first occurrence moved to before the series began leaves its own date empty",
    event: withExceptions(lesson, changed("2027-06-10", "2027-05-20T19:00:00.000Z", "2027-05-20T20:00:00.000Z")),
    householdTimezone: "America/Chicago", period: ["2027-06-01", "2027-06-17"], occurrences: [["2027-06-17T19:00:00.000Z", "2027-06-17"]],
  },
  {
    name: "an occurrence moved onto a date that has another occurrence of the series is shown beside it, each under its own date",
    event: withExceptions(lesson, changed("2027-06-17", "2027-06-24T15:00:00.000Z", "2027-06-24T16:00:00.000Z")),
    householdTimezone: "America/Chicago", period: june,
    occurrences: [
      ["2027-06-10T19:00:00.000Z", "2027-06-10"], ["2027-06-24T15:00:00.000Z", "2027-06-17", "changed"], ["2027-06-24T19:00:00.000Z", "2027-06-24"],
    ],
    shownOn: [["2027-06-10"], ["2027-06-24"], ["2027-06-24"]],
  },
  {
    name: "an occurrence moved across the day the clocks go forward is at the instant it was given, read on the household's new clock",
    // From 2:30 AM on March 12, at UTC-6, to 3:30 AM on March 14, which is at UTC-5.
    event: withExceptions(chicagoNight(rule("daily", { count: 2 })), changed("2027-03-12", "2027-03-14T08:30:00.000Z", "2027-03-14T09:00:00.000Z")),
    householdTimezone: "America/Chicago", period: march,
    occurrences: [["2027-03-13T08:30:00.000Z", "2027-03-13"], ["2027-03-14T08:30:00.000Z", "2027-03-12", "changed"]],
    shownOn: [["2027-03-13"], ["2027-03-14"]], clock: [["2:30 AM", "3:00 AM"], ["3:30 AM", "4:00 AM"]],
  },
  {
    name: "a replacement that crosses midnight is one occurrence shown on both household dates",
    // From 11:00 PM on June 17 to 1:00 AM on June 18 in America/Chicago.
    event: withExceptions(lesson, cancelled("2027-06-10"), changed("2027-06-17", "2027-06-18T04:00:00.000Z", "2027-06-18T06:00:00.000Z")),
    householdTimezone: "America/Chicago", period: ["2027-06-01", "2027-06-20"],
    occurrences: [["2027-06-18T04:00:00.000Z", "2027-06-17", "changed"]],
    shownOn: [["2027-06-17", "2027-06-18"]], clock: [["Jun 17, 11:00 PM", "Jun 18, 1:00 AM"]],
  },
  {
    name: "a replacement that crosses the end of the period is shown on the dates inside it",
    event: withExceptions(lesson, changed("2027-06-24", "2027-07-01T04:00:00.000Z", "2027-07-01T06:00:00.000Z")),
    householdTimezone: "America/Chicago", period: ["2027-06-20", "2027-06-30"],
    occurrences: [["2027-07-01T04:00:00.000Z", "2027-06-24", "changed"]], shownOn: [["2027-06-30"]],
  },
  {
    name: "an exception is matched by the occurrence's date in the event timezone, not by the household date it is shown on",
    // The occurrence of June 2 in Australia/Sydney is shown on June 1 in America/Chicago, and is the one cancelled.
    event: withExceptions(sydneyMorning, cancelled("2027-06-02")), householdTimezone: "America/Chicago", period: ["2027-05-31", "2027-06-02"],
    occurrences: [["2027-05-31T22:00:00.000Z", "2027-06-01"], ["2027-06-02T22:00:00.000Z", "2027-06-03"]],
    shownOn: [["2027-05-31"], ["2027-06-02"]],
  },
  {
    name: "a replacement is shown on the household date of its own instant, whatever its date in the event timezone",
    // Moved to noon on June 5 in Australia/Sydney, which is 9:00 PM on June 4 in America/Chicago.
    event: withExceptions(sydneyMorning, changed("2027-06-02", "2027-06-05T02:00:00.000Z", "2027-06-05T03:00:00.000Z")),
    householdTimezone: "America/Chicago", period: ["2027-06-04", "2027-06-04"],
    occurrences: [["2027-06-04T22:00:00.000Z", "2027-06-05"], ["2027-06-05T02:00:00.000Z", "2027-06-02", "changed"]],
    shownOn: [["2027-06-04"], ["2027-06-04"]], clock: [["5:00 PM", "6:00 PM"], ["9:00 PM", "10:00 PM"]],
  },
  {
    name: "an all-day series' changed occurrence is on its new date and its cancelled one is left out, in every household timezone",
    event: withExceptions(marketDay, changed("2027-06-17", "2027-06-19", "2027-06-20"), cancelled("2027-06-24")),
    householdTimezone: "Australia/Lord_Howe", period: june,
    occurrences: [["2027-06-10", "2027-06-10"], ["2027-06-19", "2027-06-17", "changed"]], shownOn: [["2027-06-10"], ["2027-06-19"]],
  },
  {
    name: "an exception on a date on which the series has no occurrence changes nothing",
    // June 18, 2027 is a Friday, and June 3 is before the first lesson.
    event: withExceptions(lesson, changed("2027-06-18", "2027-06-19T19:00:00.000Z", "2027-06-19T20:00:00.000Z"), cancelled("2027-06-03"),
      changed("June 17", "2027-06-20T19:00:00.000Z", "2027-06-20T20:00:00.000Z")),
    householdTimezone: "America/Chicago", period: june,
    occurrences: [["2027-06-10T19:00:00.000Z", "2027-06-10"], ["2027-06-17T19:00:00.000Z", "2027-06-17"], ["2027-06-24T19:00:00.000Z", "2027-06-24"]],
  },
  {
    name: "an occurrence past the series' count that has an exception is still no occurrence",
    event: withExceptions(dailyUtc({ count: 3 }), changed("2027-01-04", "2027-01-20T09:00:00.000Z", "2027-01-20T10:00:00.000Z")),
    householdTimezone: "UTC", period: january,
    occurrences: [["2027-01-01T09:00:00.000Z", "2027-01-01"], ["2027-01-02T09:00:00.000Z", "2027-01-02"], ["2027-01-03T09:00:00.000Z", "2027-01-03"]],
  },
];

for (const row of exceptionRows) {
  test(`occurrences of a series with recurrence exceptions: ${row.name}`, () => {
    const period = householdPeriod(...row.period, row.householdTimezone);

    const occurrences = occurrencesIn([row.event], period);

    assert.deepEqual(occurrences.map(({ startsAt, occurrenceDate, replacement }) =>
      replacement ? [startsAt, occurrenceDate, "changed"] : [startsAt, occurrenceDate]), row.occurrences);
    if (row.shownOn) assert.deepEqual(occurrences.map(({ dates }) => dates), row.shownOn);
    if (row.clock) assert.deepEqual(occurrences.map(({ clock }) => [plainSpaces(clock?.start), plainSpaces(clock?.end)]), row.clock);
    for (const occurrence of occurrences) assert.equal(occurrence.event, row.event);
  });
}

test("a changed occurrence carries the replacement it was given, with whatever else the replacement holds, and its own end", () => {
  const replacement = { startsAt: "2027-06-18T21:00:00.000Z", endsAt: "2027-06-18T22:30:00.000Z", title: "Recital" };
  const series = { ...lesson, exceptions: [{ occurrenceDate: "2027-06-17", replacement }] };

  const occurrences = occurrencesIn([series], householdPeriod("2027-06-11", "2027-06-23", "America/Chicago"));

  assert.equal(occurrences.length, 1);
  assert.equal(occurrences[0].replacement, replacement);
  assert.equal(occurrences[0].replacement?.title, "Recital");
  assert.equal(occurrences[0].endsAt, "2027-06-18T22:30:00.000Z");
});

test("the date of a series with a count's last occurrence is found once for the series, whatever exceptions it is read with", () => {
  // The same stored series read with and without exceptions ends on the same date: a cancelled occurrence is counted.
  const series = dailyUtc({ count: 40 });
  const february: ExceptionRow["period"] = ["2027-02-01", "2027-02-28"];
  const starts = (event: EventTiming) => occurrencesIn([event], householdPeriod(...february, "UTC")).map(({ startsAt }) => startsAt);

  const plain = starts(series);
  const withCancelled = starts(withExceptions(series, cancelled("2027-01-15"), cancelled("2027-02-03")));
  const plainAgain = starts(series);

  assert.deepEqual(plain, on("2027-02", daysFrom(1, 9), "09:00"));
  assert.deepEqual(withCancelled, on("2027-02", [1, 2, 4, 5, 6, 7, 8, 9], "09:00"));
  assert.deepEqual(plainAgain, plain);
});

const exceptionOnRows: { name: string; series: EventTiming; date: string; occurrence: { startsAt: string; endsAt: string; replacement?: object } | undefined }[] = [
  { name: "a cancelled occurrence", series: withExceptions(lesson, cancelled("2027-06-17")), date: "2027-06-17", occurrence: undefined },
  {
    name: "a changed occurrence, by its original date", date: "2027-06-17",
    series: withExceptions(lesson, changed("2027-06-17", "2027-07-02T21:00:00.000Z", "2027-07-02T22:30:00.000Z")),
    occurrence: {
      startsAt: "2027-07-02T21:00:00.000Z", endsAt: "2027-07-02T22:30:00.000Z",
      replacement: { startsAt: "2027-07-02T21:00:00.000Z", endsAt: "2027-07-02T22:30:00.000Z" },
    },
  },
  {
    name: "the date a changed occurrence moved to, which identifies no occurrence", date: "2027-07-02",
    series: withExceptions(lesson, changed("2027-06-17", "2027-07-02T21:00:00.000Z", "2027-07-02T22:30:00.000Z")), occurrence: undefined,
  },
  {
    name: "another occurrence of a series with exceptions", date: "2027-06-24",
    series: withExceptions(lesson, cancelled("2027-06-17"), changed("2027-07-01", "2027-06-24T15:00:00.000Z", "2027-06-24T16:00:00.000Z")),
    occurrence: { startsAt: "2027-06-24T19:00:00.000Z", endsAt: "2027-06-24T20:00:00.000Z" },
  },
  {
    name: "a date with an exception on which the series has no occurrence", date: "2027-06-18",
    series: withExceptions(lesson, changed("2027-06-18", "2027-06-19T19:00:00.000Z", "2027-06-19T20:00:00.000Z")), occurrence: undefined,
  },
  {
    name: "a changed occurrence of an all-day series", date: "2027-06-17",
    series: withExceptions(marketDay, changed("2027-06-17", "2027-06-19", "2027-06-20")),
    occurrence: { startsAt: "2027-06-19", endsAt: "2027-06-20", replacement: { startsAt: "2027-06-19", endsAt: "2027-06-20" } },
  },
];

for (const row of exceptionOnRows) {
  test(`the occurrence of a series with recurrence exceptions on a date: ${row.name}`, () => {
    assert.deepEqual(occurrenceOn(row.series, row.date), row.occurrence);
  });
}

// Matching after a series edit. The lesson is on Mondays and Thursdays from 4:00 PM in America/Chicago, from Thursday
// June 10 until June 30, 2027. It has a changed occurrence on Monday June 14, a cancelled one on Thursday June 17,
// and a changed one on the first date. Each row edits the series and names the dates of the exceptions left unmatched,
// and which of those are unmatched because their own times no longer fit a series whose event type changed, while
// their date is still part of it. Every other is unmatched because its date is no longer part of the series.
const taughtLesson = timedSeries("2027-06-10T21:00:00.000Z", "2027-06-10T22:00:00.000Z", "America/Chicago",
  rule("weekly", { endDate: "2027-06-30" }, ["monday", "thursday"]));
const lessonExceptions = [
  changed("2027-06-10", "2027-06-11T21:00:00.000Z", "2027-06-11T22:00:00.000Z"),
  changed("2027-06-14", "2027-06-15T23:30:00.000Z", "2027-06-16T01:00:00.000Z"),
  cancelled("2027-06-17"),
];
const matchingRows: { name: string; edited: EventTiming; unmatched: string[]; timesNoLongerFit?: string[] }[] = [
  { name: "nothing changed", edited: taughtLesson, unmatched: [] },
  {
    name: "only the clock time changed",
    edited: { ...taughtLesson, startsAt: "2027-06-10T14:00:00.000Z", endsAt: "2027-06-10T15:30:00.000Z" }, unmatched: [],
  },
  { name: "the end condition changed to a count that still reaches every exception", edited: { ...taughtLesson, recurrence: rule("weekly", { count: 3 }, ["monday", "thursday"]) }, unmatched: [] },
  { name: "the end date moved before a cancelled occurrence's date", edited: { ...taughtLesson, recurrence: rule("weekly", { endDate: "2027-06-16" }, ["monday", "thursday"]) }, unmatched: ["2027-06-17"] },
  { name: "a count that ends the series before the cancelled occurrence", edited: { ...taughtLesson, recurrence: rule("weekly", { count: 2 }, ["monday", "thursday"]) }, unmatched: ["2027-06-17"] },
  { name: "Monday is no longer a weekday of the series", edited: { ...taughtLesson, recurrence: rule("weekly", { endDate: "2027-06-30" }, ["thursday"]) }, unmatched: ["2027-06-14"] },
  { name: "the series repeats every day", edited: { ...taughtLesson, recurrence: rule("daily", { endDate: "2027-06-30" }) }, unmatched: [] },
  { name: "the series repeats every month on the 10th", edited: { ...taughtLesson, recurrence: rule("monthly") }, unmatched: ["2027-06-14", "2027-06-17"] },
  {
    name: "the first occurrence moved to Monday June 14",
    edited: { ...taughtLesson, startsAt: "2027-06-14T21:00:00.000Z", endsAt: "2027-06-14T22:00:00.000Z" }, unmatched: ["2027-06-10"],
  },
  {
    name: "the event type changed to all-day on the same weekdays: the changed occurrences no longer fit, the cancelled one matches by date",
    edited: allDaySeries("2027-06-10", "2027-06-11", rule("weekly", { endDate: "2027-06-30" }, ["monday", "thursday"])),
    unmatched: ["2027-06-10", "2027-06-14"], timesNoLongerFit: ["2027-06-10", "2027-06-14"],
  },
  {
    name: "the event type changed to all-day on Thursdays only: the changed occurrence on a Thursday no longer fits, and Monday's date is no longer part of the series",
    edited: allDaySeries("2027-06-10", "2027-06-11", rule("weekly", { endDate: "2027-06-30" }, ["thursday"])),
    unmatched: ["2027-06-10", "2027-06-14"], timesNoLongerFit: ["2027-06-10"],
  },
  {
    name: "the event type changed to all-day and the recurrence rule was removed: no date is part of a series any more",
    edited: { kind: "all-day", startsAt: "2027-06-10", endsAt: "2027-06-11" },
    unmatched: ["2027-06-10", "2027-06-14", "2027-06-17"],
  },
  {
    name: "the event timezone changed to one where the first occurrence starts on Friday June 11: dates are read in the new event timezone",
    edited: { ...taughtLesson, timezone: "Australia/Sydney" }, unmatched: ["2027-06-10"],
  },
  {
    name: "the recurrence rule was removed: every exception is unmatched, the one on the first date too",
    edited: { kind: "timed", startsAt: taughtLesson.startsAt, endsAt: taughtLesson.endsAt, timezone: "America/Chicago" },
    unmatched: ["2027-06-10", "2027-06-14", "2027-06-17"],
  },
];

for (const row of matchingRows) {
  test(`the recurrence exceptions a series edit leaves unmatched: ${row.name}`, () => {
    const unmatched = unmatchedExceptions(taughtLesson, row.edited, lessonExceptions);

    assert.deepEqual(unmatched.map(({ occurrenceDate }) => occurrenceDate), row.unmatched);
    assert.deepEqual(unmatched.filter(({ reason }) => reason === "times no longer fit").map(({ occurrenceDate }) => occurrenceDate), row.timesNoLongerFit ?? []);
    assert.deepEqual(unmatched.filter(({ reason }) => reason === "date no longer in series").map(({ occurrenceDate }) => occurrenceDate),
      row.unmatched.filter((date) => !row.timesNoLongerFit?.includes(date)));
  });
}

test("the recurrence exceptions a series edit leaves unmatched are answered as they were given, each with what it holds and the reason it is unmatched", () => {
  const kept = { occurrenceDate: "2027-06-14", replacement: { startsAt: "2027-06-15T23:30:00.000Z", endsAt: "2027-06-16T01:00:00.000Z", title: "Recital" } };

  assert.deepEqual(unmatchedExceptions(taughtLesson, { ...taughtLesson, recurrence: rule("weekly", undefined, ["thursday"]) }, [kept]), [{ ...kept, reason: "date no longer in series" }]);
  assert.deepEqual(unmatchedExceptions({ ...taughtLesson, exceptions: [kept] }, { ...taughtLesson, exceptions: [{ occurrenceDate: "2027-06-17" }] }, [kept]), []);
});

// The dates by which a reader keeps a series' exceptions: only those between them can identify an occurrence of the
// rule that overlaps the period.
const identifyingDatesRows: { name: string; series: EventTiming; householdTimezone: string; period: ExceptionRow["period"]; dates: [string, string] | undefined }[] = [
  {
    name: "a timed series: the period's dates in the event timezone with a date to spare on either side",
    series: lesson, householdTimezone: "America/Chicago", period: june, dates: ["2027-05-30", "2027-07-02"],
  },
  {
    name: "a timed series whose occurrences last two days: from two days earlier",
    series: timedSeries("2027-06-10T19:00:00.000Z", "2027-06-12T19:00:00.000Z", "America/Chicago", rule("weekly")),
    householdTimezone: "America/Chicago", period: june, dates: ["2027-05-29", "2027-07-02"],
  },
  {
    name: "a timed series in an event timezone ahead of the household's: by the event timezone's dates",
    series: sydneyMorning, householdTimezone: "America/Chicago", period: ["2027-06-04", "2027-06-04"], dates: ["2027-06-03", "2027-06-06"],
  },
  { name: "an all-day series: the period's dates and the date before", series: marketDay, householdTimezone: "Australia/Sydney", period: june, dates: ["2027-05-31", "2027-06-30"] },
  {
    name: "a period 500 years on is as narrow", series: dailyUtc(), householdTimezone: "UTC", period: ["2527-03-01", "2527-03-31"],
    dates: ["2527-02-27", "2527-04-02"],
  },
  {
    name: "the first month a wall display can show: no earlier than the first date an occurrence can be identified by",
    series: allDaySeries("1000-01-01", "1000-01-02", rule("daily")), householdTimezone: "UTC", period: firstMonth, dates: ["1000-01-01", "1000-01-31"],
  },
  {
    name: "the last month a wall display can show: no later than the calendar's last date",
    series: dailyUtc(), householdTimezone: "UTC", period: lastMonth, dates: ["9999-11-29", "9999-12-31"],
  },
  { name: "a single event has none", series: dentist, householdTimezone: "UTC", period: june, dates: undefined },
  {
    name: "a timed series with no event timezone has none",
    series: { kind: "timed", startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z", recurrence: rule("daily") },
    householdTimezone: "UTC", period: june, dates: undefined,
  },
];

for (const row of identifyingDatesRows) {
  test(`the dates that can identify an occurrence of a series in a period: ${row.name}`, () => {
    const dates = occurrenceDatesIn(row.series, householdPeriod(...row.period, row.householdTimezone));

    assert.deepEqual(dates && [dates.first, dates.last], row.dates);
  });
}

test("every occurrence of a series in a period is identified by a date among those a reader keeps its exceptions by", () => {
  const series = [lesson, sydneyMorning, marketDay, chicagoNight(rule("daily")), regatta(), rent(), training()];
  for (const householdTimezone of householdTimezones) {
    for (const period of [june, march, ["2027-08-20", "2027-08-20"], ["2027-01-15", "2027-01-15"]] as ExceptionRow["period"][]) {
      const asked = householdPeriod(...period, householdTimezone);
      for (const event of series) {
        const dates = occurrenceDatesIn(event, asked);
        assert.ok(dates);
        for (const { occurrenceDate } of occurrencesIn([event], asked)) {
          assert.ok(occurrenceDate);
          const dayCount = Date.parse(occurrenceDate) / 86_400_000;
          assert.ok(dayCount >= Date.parse(dates.first) / 86_400_000 && dayCount <= Date.parse(dates.last) / 86_400_000,
            `${occurrenceDate} in ${householdTimezone}`);
        }
      }
    }
  }
});

const seriesEndRows: { name: string; series: EventTiming; householdTimezone: string; period: SeriesRow["period"]; ended: boolean }[] = [
  { name: "a series with no end has not", series: dailyUtc(), householdTimezone: "UTC", period: lastMonth, ended: false },
  { name: "a series whose end date is the period's first date has not", series: dailyUtc({ endDate: "2027-06-01" }), householdTimezone: "UTC", period: june, ended: false },
  { name: "a series whose end date is the day before the period has", series: dailyUtc({ endDate: "2027-05-31" }), householdTimezone: "UTC", period: june, ended: true },
  {
    name: "a series whose last occurrence ends as the period begins has",
    // 11:00 PM to midnight UTC on May 31.
    series: timedSeries("2027-05-01T23:00:00.000Z", "2027-05-02T00:00:00.000Z", "UTC", rule("daily", { endDate: "2027-05-31" })),
    householdTimezone: "UTC", period: june, ended: true,
  },
  {
    name: "a series whose last occurrence ends a minute into the period has not",
    series: timedSeries("2027-05-01T23:00:00.000Z", "2027-05-02T00:01:00.000Z", "UTC", rule("daily", { endDate: "2027-05-31" })),
    householdTimezone: "UTC", period: june, ended: false,
  },
  { name: "a count whose last occurrence is in the period has not", series: dailyUtc({ count: 152 }), householdTimezone: "UTC", period: june, ended: false },
  { name: "a count whose last occurrence is the day before the period has", series: dailyUtc({ count: 151 }), householdTimezone: "UTC", period: june, ended: true },
  {
    name: "a count that met the spring-forward gap ends a day later than its number of days",
    series: chicagoNight(rule("daily", { count: 5 })), householdTimezone: "America/Chicago", period: ["2027-03-17", "2027-03-31"], ended: false,
  },
  {
    name: "a count that met the spring-forward gap has ended the day after its last occurrence",
    series: chicagoNight(rule("daily", { count: 5 })), householdTimezone: "America/Chicago", period: ["2027-03-18", "2027-03-31"], ended: true,
  },
  { name: "an all-day series whose end date is the period's first date has not", series: allDaySeries("2027-05-01", "2027-05-02", rule("daily", { endDate: "2027-06-01" })), householdTimezone: "Australia/Sydney", period: june, ended: false },
  { name: "an all-day series whose end date is the day before the period has", series: allDaySeries("2027-05-01", "2027-05-02", rule("daily", { endDate: "2027-05-31" })), householdTimezone: "Australia/Sydney", period: june, ended: true },
  { name: "an all-day series with a count of 1 ended with its first occurrence", series: allDaySeries("2027-05-31", "2027-06-01", rule("yearly", { count: 1 })), householdTimezone: "UTC", period: june, ended: true },
];

for (const row of seriesEndRows) {
  test(`whether a series ended before a period begins: ${row.name}`, () => {
    assert.equal(seriesEndsBefore(row.series, householdPeriod(...row.period, row.householdTimezone)), row.ended);
  });
}

interface PeriodRow {
  householdTimezone: string;
  period: [firstDate: string, lastDate: string];
  startsAt: string;
  endsAt: string;
}

const periodRows: PeriodRow[] = [
  { householdTimezone: "America/Chicago", period: june, startsAt: "2027-06-01T05:00:00.000Z", endsAt: "2027-07-01T05:00:00.000Z" },
  // Clocks go forward on March 14, 2027: the month begins at UTC-6 and ends at UTC-5.
  { householdTimezone: "America/Chicago", period: ["2027-03-01", "2027-03-31"], startsAt: "2027-03-01T06:00:00.000Z", endsAt: "2027-04-01T05:00:00.000Z" },
  { householdTimezone: "Australia/Sydney", period: june, startsAt: "2027-05-31T14:00:00.000Z", endsAt: "2027-06-30T14:00:00.000Z" },
  { householdTimezone: "Australia/Lord_Howe", period: june, startsAt: "2027-05-31T13:30:00.000Z", endsAt: "2027-06-30T13:30:00.000Z" },
  // Lord Howe's clocks go forward half an hour on October 3, 2027: the month begins at UTC+10:30 and ends at UTC+11.
  { householdTimezone: "Australia/Lord_Howe", period: ["2027-10-01", "2027-10-31"], startsAt: "2027-09-30T13:30:00.000Z", endsAt: "2027-10-31T13:00:00.000Z" },
  { householdTimezone: "Asia/Kolkata", period: june, startsAt: "2027-05-31T18:30:00.000Z", endsAt: "2027-06-30T18:30:00.000Z" },
  { householdTimezone: "UTC", period: june, startsAt: "2027-06-01T00:00:00.000Z", endsAt: "2027-07-01T00:00:00.000Z" },
  // Midnight does not exist in Santiago on September 5, 2027, when clocks go from 12:00 AM to 1:00 AM.
  { householdTimezone: "America/Santiago", period: ["2027-09-05", "2027-09-05"], startsAt: "2027-09-05T04:00:00.000Z", endsAt: "2027-09-06T03:00:00.000Z" },
  // Before 1845 Manila kept local mean time on the American side of the date line, 15 hours 56 minutes behind UTC.
  { householdTimezone: "Asia/Manila", period: ["1844-06-01", "1844-06-30"], startsAt: "1844-06-01T15:56:08.000Z", endsAt: "1844-07-01T15:56:08.000Z" },
  // Kiritimati is 14 hours ahead of UTC, the furthest any timezone is today.
  { householdTimezone: "Pacific/Kiritimati", period: june, startsAt: "2027-05-31T10:00:00.000Z", endsAt: "2027-06-30T10:00:00.000Z" },
  { householdTimezone: "UTC", period: firstMonth, startsAt: "1000-01-01T00:00:00.000Z", endsAt: "1000-02-01T00:00:00.000Z" },
  // Local mean time in Kolkata was 5 hours 53 minutes 28 seconds ahead of UTC, so the year 1000 begins there in the year 999.
  { householdTimezone: "Asia/Kolkata", period: firstMonth, startsAt: "0999-12-31T18:06:32.000Z", endsAt: "1000-01-31T18:06:32.000Z" },
  // The year 9999 ends at an instant that cannot be stored, so the period ends at the last instant that can.
  { householdTimezone: "UTC", period: lastMonth, startsAt: "9999-12-01T00:00:00.000Z", endsAt: "9999-12-31T23:59:59.999Z" },
  { householdTimezone: "America/Chicago", period: lastMonth, startsAt: "9999-12-01T06:00:00.000Z", endsAt: "9999-12-31T23:59:59.999Z" },
  { householdTimezone: "Australia/Sydney", period: lastMonth, startsAt: "9999-11-30T13:00:00.000Z", endsAt: "9999-12-31T13:00:00.000Z" },
];

for (const row of periodRows) {
  test(`a period from ${row.period[0]} to ${row.period[1]} in ${row.householdTimezone} begins and ends at the household's midnights`, () => {
    const period = householdPeriod(...row.period, row.householdTimezone);

    assert.deepEqual(
      { firstDate: period.firstDate, lastDate: period.lastDate, startsAt: period.startsAt, endsAt: period.endsAt },
      { firstDate: row.period[0], lastDate: row.period[1], startsAt: row.startsAt, endsAt: row.endsAt },
    );
  });
}

test("an event saved in one event timezone lands on a different household date from its date in the event timezone", () => {
  // 2:00 PM on June 10 in the event timezone America/Chicago is 5:00 AM on June 11 in the household timezone.
  const [occurrence] = occurrencesIn([dentist], householdPeriod(...june, "Australia/Sydney"));

  assert.equal(eventTimingFields(dentist, "America/Chicago").date, "2027-06-10");
  assert.deepEqual(occurrence.dates, ["2027-06-11"]);
});

interface FieldsRow {
  name: string;
  fields: Parameters<typeof eventTimingFromFields>[0];
  householdTimezone?: string;
  stored: { kind: string; startsAt: string; endsAt: string; timezone: string | null; firstDate: string } | { error: string };
}

/** The fields of an all-day form: its first day and, for a form that has the field, its last day. */
function allDayFields(date: string, lastDate?: string): FieldsRow["fields"] {
  // The timed fields of an all-day form are disabled, and whatever they hold is ignored.
  return { kind: "all-day", date, ...(lastDate === undefined ? {} : { lastDate }), startsAt: "", endsAt: "", timezone: "America/Chicago" };
}

// An all-day event's first day and last day as the form holds them, and the exclusive end that is stored for them.
const allDayRangeRows = [
  { name: "equal to the first", firstDay: "2027-05-14", lastDay: "2027-05-14", endsAt: "2027-05-15" },
  { name: "several days later", firstDay: "2027-05-14", lastDay: "2027-05-16", endsAt: "2027-05-17" },
  { name: "in the next month", firstDay: "2027-06-29", lastDay: "2027-07-02", endsAt: "2027-07-03" },
  { name: "in the next year", firstDay: "2027-12-30", lastDay: "2028-01-01", endsAt: "2028-01-02" },
  { name: "on the last date that can be stored", firstDay: "9999-12-28", lastDay: "9999-12-30", endsAt: "9999-12-31" },
];

for (const { name, firstDay, lastDay, endsAt } of allDayRangeRows) {
  test(`the fields rendered for a stored all-day timing with a last day ${name} give the same first and last day back`, () => {
    const fields = eventTimingFields(allDay(firstDay, endsAt), "America/Chicago");

    assert.equal(fields.date, firstDay);
    assert.equal(fields.lastDate, lastDay);
    const stored = eventTimingFromFields({ kind: "all-day", timezone: "America/Chicago", ...fields }, "America/Chicago");
    assert.deepEqual("error" in stored ? stored : { startsAt: stored.timing.startsAt, endsAt: stored.timing.endsAt }, { startsAt: firstDay, endsAt });
  });
}

function timedFields(startsAt: string, endsAt: string, timezone: string): FieldsRow["fields"] {
  return { kind: "timed", date: "", startsAt, endsAt, timezone };
}

const refusedClockTime = { error: "Choose a valid start and end in the selected timezone." };
const refusedOrder = { error: "The end must be after the start." };
const refusedDate = { error: "Choose a valid date for the all-day event." };
const refusedLastDay = { error: "Choose a valid last day for the all-day event." };

const fieldsRows: FieldsRow[] = [
  {
    name: "an all-day date is stored with the next calendar date as its exclusive end, and with no event timezone",
    fields: allDayFields("2027-05-14"),
    stored: { kind: "all-day", startsAt: "2027-05-14", endsAt: "2027-05-15", timezone: null, firstDate: "2027-05-14" },
  },
  {
    name: "an all-day date on the last day of a year ends on the first day of the next",
    fields: allDayFields("2027-12-31"),
    stored: { kind: "all-day", startsAt: "2027-12-31", endsAt: "2028-01-01", timezone: null, firstDate: "2027-12-31" },
  },
  {
    name: "an all-day date on February 29 ends on March 1",
    fields: allDayFields("2028-02-29"),
    stored: { kind: "all-day", startsAt: "2028-02-29", endsAt: "2028-03-01", timezone: null, firstDate: "2028-02-29" },
  },
  {
    name: "an all-day date is the same stored date whatever the household timezone",
    fields: allDayFields("2027-05-14"), householdTimezone: "Australia/Lord_Howe",
    stored: { kind: "all-day", startsAt: "2027-05-14", endsAt: "2027-05-15", timezone: null, firstDate: "2027-05-14" },
  },
  { name: "an all-day date that is not on the calendar is refused", fields: allDayFields("2027-02-30"), stored: refusedDate },
  { name: "an all-day event without a date is refused", fields: allDayFields(""), stored: refusedDate },
  { name: "an all-day date after which no date can be stored is refused", fields: allDayFields("9999-12-31"), stored: refusedDate },
  ...allDayRangeRows.map(({ name, firstDay, lastDay, endsAt }): FieldsRow => ({
    name: `an all-day event with a last day ${name} is stored with the date after its last day as its exclusive end`,
    fields: allDayFields(firstDay, lastDay),
    stored: { kind: "all-day", startsAt: firstDay, endsAt, timezone: null, firstDate: firstDay },
  })),
  {
    name: "an all-day event over several days is the same stored dates whatever the household timezone",
    fields: allDayFields("2027-05-14", "2027-05-16"), householdTimezone: "Australia/Lord_Howe",
    stored: { kind: "all-day", startsAt: "2027-05-14", endsAt: "2027-05-17", timezone: null, firstDate: "2027-05-14" },
  },
  {
    name: "an all-day event with a last day before its first day is refused",
    fields: allDayFields("2027-05-14", "2027-05-13"), stored: { error: "The last day cannot be before the first day." },
  },
  {
    name: "an all-day event with a last day in an earlier year, written with a later month, is refused",
    fields: allDayFields("2027-01-02", "2026-12-31"), stored: { error: "The last day cannot be before the first day." },
  },
  { name: "an all-day last day that is not on the calendar is refused", fields: allDayFields("2027-02-27", "2027-02-30"), stored: refusedLastDay },
  { name: "an all-day event with an empty last day is refused", fields: allDayFields("2027-05-14", ""), stored: refusedLastDay },
  {
    name: "an all-day last day after which no date can be stored is refused",
    fields: allDayFields("9999-12-29", "9999-12-31"), stored: refusedLastDay,
  },
  {
    name: "an all-day event on several days that repeats is refused",
    fields: { ...allDayFields("2027-05-14", "2027-05-16"), recurrence: { repeats: "weekly", weekdays: [], ends: "never", endDate: "", count: "" } },
    stored: { error: "An all-day event that repeats is on a single day. Set the last day to the first day, or choose Does not repeat." },
  },
  {
    name: "an all-day event on several days whose recurrence controls say that it does not repeat is stored",
    fields: { ...allDayFields("2027-05-14", "2027-05-16"), recurrence: { repeats: "none", weekdays: [], ends: "never", endDate: "", count: "" } },
    stored: { kind: "all-day", startsAt: "2027-05-14", endsAt: "2027-05-17", timezone: null, firstDate: "2027-05-14" },
  },
  {
    name: "a timed start and end in America/Chicago (UTC-5) are stored as UTC instants",
    fields: timedFields("2027-06-10T14:00", "2027-06-10T15:00", "America/Chicago"),
    stored: {
      kind: "timed", startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z",
      timezone: "America/Chicago", firstDate: "2027-06-10",
    },
  },
  {
    name: "a timed start and end in America/New_York (UTC-4) are stored as UTC instants",
    fields: timedFields("2027-06-03T16:00", "2027-06-03T17:00", "America/New_York"),
    stored: {
      kind: "timed", startsAt: "2027-06-03T20:00:00.000Z", endsAt: "2027-06-03T21:00:00.000Z",
      timezone: "America/New_York", firstDate: "2027-06-03",
    },
  },
  {
    name: "a timed start in Australia/Sydney (UTC+10) is first shown on the household date before its own",
    fields: timedFields("2027-06-03T08:00", "2027-06-03T09:00", "Australia/Sydney"),
    stored: {
      kind: "timed", startsAt: "2027-06-02T22:00:00.000Z", endsAt: "2027-06-02T23:00:00.000Z",
      timezone: "Australia/Sydney", firstDate: "2027-06-02",
    },
  },
  {
    name: "a timed start and end in Australia/Lord_Howe (UTC+10:30) are stored as UTC instants",
    fields: timedFields("2027-06-03T08:00", "2027-06-03T09:00", "Australia/Lord_Howe"), householdTimezone: "Australia/Lord_Howe",
    stored: {
      kind: "timed", startsAt: "2027-06-02T21:30:00.000Z", endsAt: "2027-06-02T22:30:00.000Z",
      timezone: "Australia/Lord_Howe", firstDate: "2027-06-03",
    },
  },
  {
    name: "a timed start and end in Asia/Kolkata (UTC+5:30) are stored as UTC instants",
    fields: timedFields("2027-06-03T08:00", "2027-06-03T09:30", "Asia/Kolkata"), householdTimezone: "UTC",
    stored: {
      kind: "timed", startsAt: "2027-06-03T02:30:00.000Z", endsAt: "2027-06-03T04:00:00.000Z",
      timezone: "Asia/Kolkata", firstDate: "2027-06-03",
    },
  },
  {
    name: "a timed start in UTC late in the day is first shown on the next household date in Asia/Kolkata",
    fields: timedFields("2027-06-03T23:30", "2027-06-04T00:30", "UTC"), householdTimezone: "Asia/Kolkata",
    stored: {
      kind: "timed", startsAt: "2027-06-03T23:30:00.000Z", endsAt: "2027-06-04T00:30:00.000Z",
      timezone: "UTC", firstDate: "2027-06-04",
    },
  },
  {
    name: "an end at the start is refused",
    fields: timedFields("2027-06-03T16:00", "2027-06-03T16:00", "America/New_York"), stored: refusedOrder,
  },
  {
    name: "an end before the start is refused",
    fields: timedFields("2027-06-03T16:00", "2027-06-03T15:00", "America/New_York"), stored: refusedOrder,
  },
  {
    name: "a start in the spring-forward gap of America/Chicago is refused",
    // Clocks go from 2:00 AM to 3:00 AM on March 14, 2027.
    fields: timedFields("2027-03-14T02:30", "2027-03-14T03:30", "America/Chicago"), stored: refusedClockTime,
  },
  {
    name: "an end in the spring-forward gap of America/Chicago is refused",
    fields: timedFields("2027-03-14T01:30", "2027-03-14T02:30", "America/Chicago"), stored: refusedClockTime,
  },
  {
    name: "a start in the half-hour spring-forward gap of Australia/Lord_Howe is refused",
    // Clocks go from 2:00 AM to 2:30 AM on October 3, 2027.
    fields: timedFields("2027-10-03T02:15", "2027-10-03T03:00", "Australia/Lord_Howe"), stored: refusedClockTime,
  },
  {
    name: "a start that happens twice in America/Chicago is stored as its first instant",
    // Clocks go from 2:00 AM back to 1:00 AM on November 7, 2027: 1:30 AM is first at UTC-5, then at UTC-6.
    fields: timedFields("2027-11-07T01:30", "2027-11-07T03:00", "America/Chicago"),
    stored: {
      kind: "timed", startsAt: "2027-11-07T06:30:00.000Z", endsAt: "2027-11-07T09:00:00.000Z",
      timezone: "America/Chicago", firstDate: "2027-11-07",
    },
  },
  {
    name: "an end that happens twice in America/Chicago is stored as its first instant",
    fields: timedFields("2027-11-07T00:30", "2027-11-07T01:30", "America/Chicago"),
    stored: {
      kind: "timed", startsAt: "2027-11-07T05:30:00.000Z", endsAt: "2027-11-07T06:30:00.000Z",
      timezone: "America/Chicago", firstDate: "2027-11-07",
    },
  },
  {
    name: "a start that happens twice in Australia/Sydney is stored as its first instant",
    // Clocks go from 3:00 AM back to 2:00 AM on April 4, 2027: 2:30 AM is first at UTC+11, then at UTC+10.
    fields: timedFields("2027-04-04T02:30", "2027-04-04T04:00", "Australia/Sydney"), householdTimezone: "Australia/Sydney",
    stored: {
      kind: "timed", startsAt: "2027-04-03T15:30:00.000Z", endsAt: "2027-04-03T18:00:00.000Z",
      timezone: "Australia/Sydney", firstDate: "2027-04-04",
    },
  },
  {
    name: "a start that happens twice in Australia/Lord_Howe is stored as its first instant",
    // Clocks go from 2:00 AM back to 1:30 AM on April 4, 2027: 1:45 AM is first at UTC+11, then at UTC+10:30.
    fields: timedFields("2027-04-04T01:45", "2027-04-04T03:00", "Australia/Lord_Howe"), householdTimezone: "Australia/Lord_Howe",
    stored: {
      kind: "timed", startsAt: "2027-04-03T14:45:00.000Z", endsAt: "2027-04-03T16:30:00.000Z",
      timezone: "Australia/Lord_Howe", firstDate: "2027-04-04",
    },
  },
  {
    name: "a start that is not a date and a clock time is refused",
    fields: timedFields("2027-06-03", "2027-06-03T17:00", "America/Chicago"), stored: refusedClockTime,
  },
  {
    name: "a clock time on a date that is not on the calendar is refused",
    fields: timedFields("2027-02-30T09:00", "2027-02-30T10:00", "America/Chicago"), stored: refusedClockTime,
  },
  {
    name: "an end whose UTC instant is past the year 9999 is refused",
    fields: timedFields("9999-12-31T17:00", "9999-12-31T19:00", "America/Chicago"), stored: refusedClockTime,
  },
  {
    name: "a start whose household date is before the year 1000 is refused",
    fields: timedFields("1000-01-01T01:00", "1000-01-01T02:00", "UTC"),
    stored: { error: "Choose a time within the household calendar's date range." },
  },
];

for (const row of fieldsRows) {
  test(`form fields to stored timing: ${row.name}`, () => {
    const stored = eventTimingFromFields(row.fields, row.householdTimezone ?? "America/Chicago");

    assert.deepEqual("error" in stored ? stored : { ...stored.timing, firstDate: stored.firstDate }, row.stored);
  });
}

const noEnd = { ends: "never", endDate: "", count: "" };

function repeating(fields: FieldsRow["fields"], repeats: string, recurrence: Partial<NonNullable<FieldsRow["fields"]["recurrence"]>> = {}) {
  return { ...fields, recurrence: { repeats, weekdays: [], ...noEnd, ...recurrence } };
}

// Thursday June 10, 2027, from 2:00 PM to 3:00 PM in America/Chicago.
const thursdayAfternoon = timedFields("2027-06-10T14:00", "2027-06-10T15:00", "America/Chicago");
const storedThursdayAfternoon = {
  kind: "timed", startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z", timezone: "America/Chicago", firstDate: "2027-06-10",
};
const refusedOverlap = {
  error: "An occurrence of this series would still be going when the next one starts. Shorten the event or repeat it less often.",
};
const refusedCount = { error: "Enter a number of occurrences from 1 to 999." };

interface RecurrenceFieldsRow {
  name: string;
  fields: FieldsRow["fields"];
  stored: (FieldsRow["stored"] & { recurrence?: RecurrenceRule }) | { error: string };
}

const recurrenceFieldsRows: RecurrenceFieldsRow[] = [
  {
    name: "Does not repeat stores a single event, with no recurrence rule",
    fields: repeating(thursdayAfternoon, "none", { weekdays: ["monday"], ends: "after-count", count: "0" }),
    stored: storedThursdayAfternoon,
  },
  {
    name: "Daily with no end",
    fields: repeating(thursdayAfternoon, "daily"),
    stored: { ...storedThursdayAfternoon, recurrence: rule("daily") },
  },
  {
    name: "Weekly with no weekday ticked repeats on the start date's weekday",
    fields: repeating(thursdayAfternoon, "weekly"),
    stored: { ...storedThursdayAfternoon, recurrence: rule("weekly", undefined, ["thursday"]) },
  },
  {
    name: "Weekly without the start date's weekday ticked includes it, and lists the weekdays in the order of the week",
    fields: repeating(thursdayAfternoon, "weekly", { weekdays: ["saturday", "monday"] }),
    stored: { ...storedThursdayAfternoon, recurrence: rule("weekly", undefined, ["monday", "thursday", "saturday"]) },
  },
  {
    name: "Weekly takes the start date's weekday from the event timezone, not from UTC",
    // 8:00 AM on Friday June 11 in Australia/Sydney is still Thursday in UTC.
    fields: repeating(timedFields("2027-06-11T08:00", "2027-06-11T09:00", "Australia/Sydney"), "weekly"),
    stored: {
      kind: "timed", startsAt: "2027-06-10T22:00:00.000Z", endsAt: "2027-06-10T23:00:00.000Z", timezone: "Australia/Sydney",
      firstDate: "2027-06-10", recurrence: rule("weekly", undefined, ["friday"]),
    },
  },
  {
    name: "weekdays ticked for a rule that is not weekly are not stored",
    fields: repeating(thursdayAfternoon, "monthly", { weekdays: ["monday"] }),
    stored: { ...storedThursdayAfternoon, recurrence: rule("monthly") },
  },
  {
    name: "Yearly ending on a date stores the end date, and not a count typed beside it",
    fields: repeating(thursdayAfternoon, "yearly", { ends: "on-date", endDate: "2030-06-10", count: "7" }),
    stored: { ...storedThursdayAfternoon, recurrence: rule("yearly", { endDate: "2030-06-10" }) },
  },
  {
    name: "an end date on the start date is stored",
    fields: repeating(thursdayAfternoon, "daily", { ends: "on-date", endDate: "2027-06-10" }),
    stored: { ...storedThursdayAfternoon, recurrence: rule("daily", { endDate: "2027-06-10" }) },
  },
  {
    name: "an end date before the start date is refused",
    fields: repeating(thursdayAfternoon, "daily", { ends: "on-date", endDate: "2027-06-09" }),
    stored: { error: "The series cannot end before its first occurrence." },
  },
  {
    name: "an end date is compared with the start date in the event timezone",
    // The start is June 11 in Australia/Sydney and June 10 in the household timezone America/Chicago.
    fields: repeating(timedFields("2027-06-11T08:00", "2027-06-11T09:00", "Australia/Sydney"), "daily", { ends: "on-date", endDate: "2027-06-10" }),
    stored: { error: "The series cannot end before its first occurrence." },
  },
  {
    name: "an end date that is not on the calendar is refused",
    fields: repeating(thursdayAfternoon, "daily", { ends: "on-date", endDate: "2027-06-31" }),
    stored: { error: "Choose a valid end date for the series." },
  },
  {
    name: "a count of 1 is stored",
    fields: repeating(thursdayAfternoon, "daily", { ends: "after-count", count: "1", endDate: "2027-01-01" }),
    stored: { ...storedThursdayAfternoon, recurrence: rule("daily", { count: 1 }) },
  },
  {
    name: "a count of 999 is stored",
    fields: repeating(thursdayAfternoon, "daily", { ends: "after-count", count: "999" }),
    stored: { ...storedThursdayAfternoon, recurrence: rule("daily", { count: 999 }) },
  },
  { name: "a count of 0 is refused", fields: repeating(thursdayAfternoon, "daily", { ends: "after-count", count: "0" }), stored: refusedCount },
  { name: "a count of 1000 is refused", fields: repeating(thursdayAfternoon, "daily", { ends: "after-count", count: "1000" }), stored: refusedCount },
  { name: "a count that is not a whole number is refused", fields: repeating(thursdayAfternoon, "daily", { ends: "after-count", count: "2.5" }), stored: refusedCount },
  { name: "a missing count is refused", fields: repeating(thursdayAfternoon, "daily", { ends: "after-count" }), stored: refusedCount },
  {
    name: "a frequency the editor does not offer is refused",
    fields: repeating(thursdayAfternoon, "hourly"), stored: { error: "Choose how often the event repeats." },
  },
  {
    name: "a weekday that is not one is refused",
    fields: repeating(thursdayAfternoon, "weekly", { weekdays: ["someday"] }), stored: { error: "Choose the weekdays the series repeats on." },
  },
  {
    name: "an end that is none of the three choices is refused",
    fields: repeating(thursdayAfternoon, "daily", { ends: "sometime" }), stored: { error: "Choose when the series ends." },
  },
  {
    name: "an all-day series is stored on a single date, with a plain end date and no event timezone",
    fields: repeating(allDayFields("2028-02-29"), "yearly", { ends: "on-date", endDate: "2040-02-29" }),
    stored: {
      kind: "all-day", startsAt: "2028-02-29", endsAt: "2028-03-01", timezone: null, firstDate: "2028-02-29",
      recurrence: rule("yearly", { endDate: "2040-02-29" }),
    },
  },
  {
    name: "an all-day daily series is stored: its occurrences each occupy one date and never overlap",
    fields: repeating(allDayFields("2027-06-10"), "daily"),
    stored: { kind: "all-day", startsAt: "2027-06-10", endsAt: "2027-06-11", timezone: null, firstDate: "2027-06-10", recurrence: rule("daily") },
  },
  // A series may not overlap itself: an occurrence must be shorter than the shortest gap its rule can produce.
  {
    name: "a daily series whose occurrence lasts 24 hours is refused",
    fields: repeating(timedFields("2027-06-10T14:00", "2027-06-11T14:00", "UTC"), "daily"), stored: refusedOverlap,
  },
  {
    name: "a daily series whose occurrence lasts a minute less than 24 hours is stored",
    fields: repeating(timedFields("2027-06-10T14:00", "2027-06-11T13:59", "UTC"), "daily"),
    stored: {
      kind: "timed", startsAt: "2027-06-10T14:00:00.000Z", endsAt: "2027-06-11T13:59:00.000Z", timezone: "UTC",
      firstDate: "2027-06-10", recurrence: rule("daily"),
    },
  },
  {
    name: "a weekly series on one weekday whose occurrence lasts 7 days is refused",
    fields: repeating(timedFields("2027-06-10T14:00", "2027-06-17T14:00", "UTC"), "weekly"), stored: refusedOverlap,
  },
  {
    name: "a weekly series on Thursday and Saturday whose occurrence lasts 2 days, the gap between them, is refused",
    fields: repeating(timedFields("2027-06-10T14:00", "2027-06-12T14:00", "UTC"), "weekly", { weekdays: ["saturday"] }), stored: refusedOverlap,
  },
  {
    name: "a weekly series on Thursday and Saturday whose occurrence lasts a minute less than 2 days is stored",
    fields: repeating(timedFields("2027-06-10T14:00", "2027-06-12T13:59", "UTC"), "weekly", { weekdays: ["saturday"] }),
    stored: {
      kind: "timed", startsAt: "2027-06-10T14:00:00.000Z", endsAt: "2027-06-12T13:59:00.000Z", timezone: "UTC",
      firstDate: "2027-06-10", recurrence: rule("weekly", undefined, ["thursday", "saturday"]),
    },
  },
  {
    name: "a weekly series on Saturday and Sunday is held to the one day between them, across the end of the week",
    // Saturday June 12, 2027.
    fields: repeating(timedFields("2027-06-12T14:00", "2027-06-13T14:00", "UTC"), "weekly", { weekdays: ["sunday"] }), stored: refusedOverlap,
  },
  {
    name: "a weekly series on Monday and Thursday is held to the three days from Monday to Thursday, the shorter of its two gaps",
    fields: repeating(timedFields("2027-06-10T14:00", "2027-06-13T14:00", "UTC"), "weekly", { weekdays: ["monday"] }), stored: refusedOverlap,
  },
  {
    name: "a monthly series whose occurrence lasts 28 days is refused",
    fields: repeating(timedFields("2027-06-10T14:00", "2027-07-08T14:00", "UTC"), "monthly"), stored: refusedOverlap,
  },
  {
    name: "a monthly series whose occurrence lasts a minute less than 28 days is stored",
    fields: repeating(timedFields("2027-06-10T14:00", "2027-07-08T13:59", "UTC"), "monthly"),
    stored: {
      kind: "timed", startsAt: "2027-06-10T14:00:00.000Z", endsAt: "2027-07-08T13:59:00.000Z", timezone: "UTC",
      firstDate: "2027-06-10", recurrence: rule("monthly"),
    },
  },
  {
    name: "a yearly series whose occurrence lasts 365 days is refused",
    fields: repeating(timedFields("2027-06-10T14:00", "2028-06-09T14:00", "UTC"), "yearly"), stored: refusedOverlap,
  },
  {
    name: "a yearly series whose occurrence lasts a minute less than 365 days is stored",
    fields: repeating(timedFields("2027-06-10T14:00", "2028-06-09T13:59", "UTC"), "yearly"),
    stored: {
      kind: "timed", startsAt: "2027-06-10T14:00:00.000Z", endsAt: "2028-06-09T13:59:00.000Z", timezone: "UTC",
      firstDate: "2027-06-10", recurrence: rule("yearly"),
    },
  },
  {
    name: "a timing that is refused for a single event is refused for a series for the same reason",
    fields: repeating(timedFields("2027-06-03T16:00", "2027-06-03T15:00", "America/New_York"), "daily"), stored: refusedOrder,
  },
];

for (const row of recurrenceFieldsRows) {
  test(`recurrence controls to a stored recurrence rule: ${row.name}`, () => {
    const stored = eventTimingFromFields(row.fields, "America/Chicago");

    assert.deepEqual("error" in stored ? stored : { ...stored.timing, firstDate: stored.firstDate }, row.stored);
  });
}

// A row that names no household timezone is read by a household in the series' own event timezone.
const ruleTextRows: { name: string; series: EventTiming; householdTimezone?: string; text: string | undefined }[] = [
  { name: "a single event has none", series: dentist, text: undefined },
  { name: "daily", series: dailyUtc(), text: "Every day" },
  { name: "daily with a count", series: dailyUtc({ count: 10 }), text: "Every day, for 10 occurrences" },
  { name: "daily with a count of 1", series: dailyUtc({ count: 1 }), text: "Every day, for 1 occurrence" },
  { name: "weekly on the first occurrence's weekday", series: lesson, text: "Every week on Thursday" },
  {
    name: "weekly whose rule omits the first occurrence's weekday names that weekday",
    // Thursday June 10, 2027.
    series: allDaySeries("2027-06-10", "2027-06-11", rule("weekly", undefined, ["monday"])),
    text: "Every week on Monday and Thursday",
  },
  {
    name: "weekly on two weekdays with an end date", series: training({ endDate: "2027-06-30" }),
    text: "Every week on Monday and Wednesday, until June 30, 2027",
  },
  {
    name: "weekly names the first occurrence's weekday in the event timezone, and the weekdays in the order of the week from Sunday",
    // 8:00 AM on Friday June 11 in Australia/Sydney is still Thursday in UTC.
    series: timedSeries("2027-06-10T22:00:00.000Z", "2027-06-10T23:00:00.000Z", "Australia/Sydney", rule("weekly", undefined, ["sunday", "tuesday"])),
    text: "Every week on Sunday, Tuesday, and Friday",
  },
  { name: "monthly", series: rent(), text: "Every month on the 15th" },
  {
    name: "monthly on the 31st with an end date",
    series: timedSeries("2027-01-31T10:00:00.000Z", "2027-01-31T11:00:00.000Z", "UTC", rule("monthly", { endDate: "2028-01-31" })),
    text: "Every month on the 31st, until January 31, 2028",
  },
  { name: "monthly on the 22nd", series: allDaySeries("2027-06-22", "2027-06-23", rule("monthly")), text: "Every month on the 22nd" },
  { name: "monthly on the 3rd", series: allDaySeries("2027-06-03", "2027-06-04", rule("monthly")), text: "Every month on the 3rd" },
  { name: "monthly on the 11th", series: allDaySeries("2027-06-11", "2027-06-12", rule("monthly")), text: "Every month on the 11th" },
  { name: "yearly, in the event timezone", series: regatta(), text: "Every year on August 20" },
  { name: "yearly on February 29 with a count", series: leapDay({ count: 5 }), text: "Every year on February 29, for 5 occurrences" },
  {
    name: "a household in another timezone than the event timezone is told the timezone the rule is described in",
    series: training({ endDate: "2027-06-30" }), householdTimezone: "America/Chicago",
    text: "Every week on Monday and Wednesday, until June 30, 2027 (in Australia/Sydney)",
  },
  {
    name: "the event timezone follows a rule with no end",
    series: lesson, householdTimezone: "UTC", text: "Every week on Thursday (in America/Chicago)",
  },
  {
    name: "the event timezone follows a count", series: rent({ count: 3 }), householdTimezone: "America/Chicago",
    text: "Every month on the 15th, for 3 occurrences (in Asia/Kolkata)",
  },
  {
    name: "a household in the event timezone is told no timezone", series: lesson, householdTimezone: "America/Chicago",
    text: "Every week on Thursday",
  },
  {
    name: "an all-day series has no event timezone to tell, whatever the household timezone",
    series: leapDay({ count: 5 }), householdTimezone: "Australia/Lord_Howe", text: "Every year on February 29, for 5 occurrences",
  },
  { name: "a single event has none in another timezone either", series: dentist, householdTimezone: "Asia/Kolkata", text: undefined },
];

for (const row of ruleTextRows) {
  test(`a recurrence rule in words: ${row.name}`, () => {
    assert.equal(recurrenceRuleText(row.series, row.householdTimezone ?? row.series.timezone ?? "UTC"), row.text);
  });
}

const picnic = timed("2027-05-14T23:00:00.000Z", "2027-05-15T00:30:00.000Z");

const savedFieldsRows: { name: string; timing: EventTiming; eventTimezone: string; fields: ReturnType<typeof eventTimingFields> }[] = [
  {
    name: "an all-day event fills the date, and offers 9:00 to 10:00 on it should it become a timed event",
    timing: allDay("2027-05-14", "2027-05-15"), eventTimezone: "America/Chicago",
    fields: { date: "2027-05-14", lastDate: "2027-05-14", startsAt: "2027-05-14T09:00", endsAt: "2027-05-14T10:00" },
  },
  {
    name: "a timed event fills its clock times in its event timezone America/New_York",
    timing: timed("2027-06-03T20:00:00.000Z", "2027-06-03T21:00:00.000Z"), eventTimezone: "America/New_York",
    fields: { date: "2027-06-03", lastDate: "2027-06-03", startsAt: "2027-06-03T16:00", endsAt: "2027-06-03T17:00" },
  },
  {
    name: "a timed event fills its clock times in an event timezone the household list does not offer",
    timing: picnic, eventTimezone: "US/Pacific",
    fields: { date: "2027-05-14", lastDate: "2027-05-14", startsAt: "2027-05-14T16:00", endsAt: "2027-05-14T17:30" },
  },
  {
    name: "a timed event fills its clock times in Australia/Lord_Howe, where its date is the next one",
    timing: dentist, eventTimezone: "Australia/Lord_Howe",
    fields: { date: "2027-06-11", lastDate: "2027-06-11", startsAt: "2027-06-11T05:30", endsAt: "2027-06-11T06:30" },
  },
  {
    name: "a timed event fills midnight as 00:00 in Asia/Kolkata",
    timing: timed("2027-06-10T18:30:00.000Z", "2027-06-10T19:30:00.000Z"), eventTimezone: "Asia/Kolkata",
    fields: { date: "2027-06-11", lastDate: "2027-06-11", startsAt: "2027-06-11T00:00", endsAt: "2027-06-11T01:00" },
  },
  {
    name: "an all-day event over several days fills its first day and the last day it occupies",
    timing: campingTrip, eventTimezone: "America/Chicago",
    fields: { date: "2027-05-14", lastDate: "2027-05-16", startsAt: "2027-05-14T09:00", endsAt: "2027-05-14T10:00" },
  },
  {
    name: "a timed event across midnight fills the date of its last moment as the last day, should it become an all-day event",
    timing: nightShifts, eventTimezone: "America/Chicago",
    fields: { date: "2027-05-14", lastDate: "2027-05-16", startsAt: "2027-05-14T23:00", endsAt: "2027-05-16T01:00" },
  },
  {
    name: "a timed event that ends at midnight fills the date before as the last day",
    timing: timed("2027-05-15T03:00:00.000Z", "2027-05-15T05:00:00.000Z"), eventTimezone: "America/Chicago",
    fields: { date: "2027-05-14", lastDate: "2027-05-14", startsAt: "2027-05-14T22:00", endsAt: "2027-05-15T00:00" },
  },
];

for (const row of savedFieldsRows) {
  test(`stored timing to form fields: ${row.name}`, () => {
    assert.deepEqual(eventTimingFields(row.timing, row.eventTimezone), row.fields);
  });
}

// Clocks in America/Chicago go from 2:00 AM back to 1:00 AM on November 7, 2027: the hour from 1:00 to 2:00 happens
// twice, first at UTC-5 from 06:00Z and then at UTC-6 from 07:00Z. A form field holds a clock time, which does not
// say which of the two it is.
const lateShow = timedSeries("2027-11-05T05:30:00.000Z", "2027-11-05T07:00:00.000Z", "America/Chicago", rule("daily"));
const nightBus = timedSeries("2027-11-05T06:30:00.000Z", "2027-11-05T07:15:00.000Z", "America/Chicago", rule("daily"));

const filledFormRows: {
  name: string;
  /** The timing the form was filled from: an occurrence's own start and end. */
  filledFrom: { startsAt: string; endsAt: string };
  eventTimezone: string;
  /** What the form is filled with. */
  fields: { startsAt: string; endsAt: string };
  /** What is posted in place of what the form was filled with. */
  typed?: { startsAt?: string; endsAt?: string };
  stored: { startsAt: string; endsAt: string } | { error: string };
}[] = [
  {
    name: "posted as filled, an occurrence from 12:30 AM that ends in the second 1:00 AM hour keeps its own end",
    filledFrom: { startsAt: "2027-11-07T05:30:00.000Z", endsAt: "2027-11-07T07:00:00.000Z" }, eventTimezone: "America/Chicago",
    fields: { startsAt: "2027-11-07T00:30", endsAt: "2027-11-07T01:00" },
    stored: { startsAt: "2027-11-07T05:30:00.000Z", endsAt: "2027-11-07T07:00:00.000Z" },
  },
  {
    name: "posted as filled, an occurrence from the first 1:30 AM to the second 1:15 AM keeps its own start and end, although the end reads earlier than the start",
    filledFrom: { startsAt: "2027-11-07T06:30:00.000Z", endsAt: "2027-11-07T07:15:00.000Z" }, eventTimezone: "America/Chicago",
    fields: { startsAt: "2027-11-07T01:30", endsAt: "2027-11-07T01:15" },
    stored: { startsAt: "2027-11-07T06:30:00.000Z", endsAt: "2027-11-07T07:15:00.000Z" },
  },
  {
    name: "posted as filled, a timing that starts and ends in the second 1:00 AM hour keeps both instants",
    filledFrom: { startsAt: "2027-11-07T07:10:00.000Z", endsAt: "2027-11-07T07:50:00.000Z" }, eventTimezone: "America/Chicago",
    fields: { startsAt: "2027-11-07T01:10", endsAt: "2027-11-07T01:50" },
    stored: { startsAt: "2027-11-07T07:10:00.000Z", endsAt: "2027-11-07T07:50:00.000Z" },
  },
  {
    name: "a start that was typed is read as a clock time, and the end left as filled keeps its own instant in the second hour",
    filledFrom: { startsAt: "2027-11-07T05:30:00.000Z", endsAt: "2027-11-07T07:00:00.000Z" }, eventTimezone: "America/Chicago",
    fields: { startsAt: "2027-11-07T00:30", endsAt: "2027-11-07T01:00" },
    typed: { startsAt: "2027-11-07T00:45" },
    stored: { startsAt: "2027-11-07T05:45:00.000Z", endsAt: "2027-11-07T07:00:00.000Z" },
  },
  {
    name: "an end that was typed is read as the first instant of its clock time, as every typed clock time is",
    filledFrom: { startsAt: "2027-11-07T06:30:00.000Z", endsAt: "2027-11-07T07:15:00.000Z" }, eventTimezone: "America/Chicago",
    fields: { startsAt: "2027-11-07T01:30", endsAt: "2027-11-07T01:15" },
    typed: { endsAt: "2027-11-07T01:45" },
    stored: { startsAt: "2027-11-07T06:30:00.000Z", endsAt: "2027-11-07T06:45:00.000Z" },
  },
  {
    name: "an end typed before the start that was left as filled is refused",
    filledFrom: { startsAt: "2027-11-07T06:30:00.000Z", endsAt: "2027-11-07T07:15:00.000Z" }, eventTimezone: "America/Chicago",
    fields: { startsAt: "2027-11-07T01:30", endsAt: "2027-11-07T01:15" },
    typed: { endsAt: "2027-11-07T01:20" },
    stored: refusedOrder,
  },
  {
    name: "posted as filled on a date with no clock change, a timing is stored as it was",
    filledFrom: { startsAt: "2027-06-03T20:00:00.000Z", endsAt: "2027-06-03T21:00:00.000Z" }, eventTimezone: "America/New_York",
    fields: { startsAt: "2027-06-03T16:00", endsAt: "2027-06-03T17:00" },
    stored: { startsAt: "2027-06-03T20:00:00.000Z", endsAt: "2027-06-03T21:00:00.000Z" },
  },
];

for (const row of filledFormRows) {
  test(`a form filled from a stored timing, to stored timing: ${row.name}`, () => {
    const { date, lastDate: _lastDate, ...filled } = eventTimingFields({ kind: "timed", ...row.filledFrom }, row.eventTimezone);
    assert.deepEqual(filled, row.fields);

    const stored = eventTimingFromFields(
      { kind: "timed", date, ...filled, ...row.typed, timezone: row.eventTimezone }, "America/Chicago", row.filledFrom,
    );

    assert.deepEqual("error" in stored ? stored : { startsAt: stored.timing.startsAt, endsAt: stored.timing.endsAt }, row.stored);
  });
}

test("the occurrences a form is filled from at fall-back are the series' own: one that ends in the second 1:00 AM hour, and one that starts in the first and ends in the second", () => {
  assert.deepEqual(occurrenceOn(lateShow, "2027-11-07"), { startsAt: "2027-11-07T05:30:00.000Z", endsAt: "2027-11-07T07:00:00.000Z" });
  assert.deepEqual(occurrenceOn(nightBus, "2027-11-07"), { startsAt: "2027-11-07T06:30:00.000Z", endsAt: "2027-11-07T07:15:00.000Z" });
});

// Intl writes a range with an en dash between thin spaces on some runtimes and a hyphen between plain spaces on others.
const textRows: { name: string; timing: EventTiming; householdTimezone: string; text: RegExp }[] = [
  {
    name: "a timed event within one household date names the date once",
    timing: dentist, householdTimezone: "America/Chicago",
    text: /^Jun 10, 2027, 2:00\s[–-]\s3:00\sPM \(America\/Chicago\)$/,
  },
  {
    name: "a timed event is read in the household timezone, not its event timezone",
    timing: picnic, householdTimezone: "America/Chicago",
    text: /^May 14, 2027, 6:00\s[–-]\s7:30\sPM \(America\/Chicago\)$/,
  },
  {
    name: "a timed event lands on the next household date in Australia/Sydney",
    timing: dentist, householdTimezone: "Australia/Sydney",
    text: /^Jun 11, 2027, 5:00\s[–-]\s6:00\sAM \(Australia\/Sydney\)$/,
  },
  {
    name: "a timed event crossing midnight names both household dates",
    timing: nightShifts, householdTimezone: "America/Chicago",
    text: /^May 14, 2027, 11:00\sPM\s[–-]\sMay 16, 2027, 1:00\sAM \(America\/Chicago\)$/,
  },
  {
    name: "an all-day event on one date names that date",
    timing: schoolHoliday, householdTimezone: "America/Chicago",
    text: /^June 21, 2027 · All day$/,
  },
  ...householdTimezones.map((householdTimezone) => ({
    name: `a multi-day all-day event names its first and last dates, not its exclusive end, in ${householdTimezone}`,
    timing: campingTrip, householdTimezone,
    text: /^May 14\s[–-]\s16, 2027 · All day$/,
  })),
  {
    name: "an all-day event running into the next month names both months",
    timing: allDay("2027-05-30", "2027-06-02"), householdTimezone: "Asia/Kolkata",
    text: /^May 30\s[–-]\sJune 1, 2027 · All day$/,
  },
];

for (const row of textRows) {
  test(`stored timing to display text: ${row.name}`, () => {
    assert.match(eventTimingText(row.timing, row.householdTimezone), row.text);
  });
}

// The usual ways to step one millisecond or one day back from an end, or one day on from a last date. The scan is
// a tripwire for a second copy of the exclusive-end rule, not a proof that there is none: arithmetic spelled some
// other way passes it. Each line of source is searched with its spaces removed.
const stepsAcrossAnEnd = [
  /Date\.parse\(.*\)-1(?![\d.])/, // Date.parse(endsAt) - 1, with or without spaces or nested calls
  /\.(?:getTime|valueOf)\(\)-1(?![\d.])/,
  /\(\+[\w.]+-1\)/, // new Date(+end - 1)
  /(?:Date|getUTCDate|getDate|getUTCMilliseconds|getMilliseconds)\(\)[-+]1(?![\d.])/, // setUTCDate(getUTCDate() + 1)
  /[-+](?:864e5|86_?400_?000|24\*60\*60\*1000)\b/, // a day in milliseconds added or taken away
  /['"`][-+]1(?:days?|milliseconds?)['"`]/, // SQL date(ends_at, '-1 day')
];

function stepsFound(source: string) {
  return source.split("\n").map((line) => line.replace(/\s/g, "")).filter((line) => stepsAcrossAnEnd.some((step) => step.test(line)));
}

test("the scan for a second copy of the exclusive-end rule finds the usual spellings in both directions and leaves other arithmetic alone", () => {
  const copies = [
    "new Date(Date.parse(event.endsAt) - 1)", "new Date(Date.parse(event.endsAt)-1)", "Date.parse(String(row.ends_at)) - 1",
    "new Date(+end - 1)", "end.valueOf() - 1", "end.getTime()-1", "new Date(Date.parse(endsAt) - 86400000)",
    "end.getTime() - 24 * 60 * 60 * 1000", "date.setUTCDate(date.getUTCDate() - 1)", "date.setUTCDate(date.getUTCDate() + 1)",
    "SELECT date(ends_at, '-1 day')", "SELECT date(starts_at, '+1 day')", "new Date(Date.parse(lastDate) + 864e5)",
  ];
  const otherArithmetic = [
    "const token = value?.slice(name.length + 1);", "lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);",
    "new Date(Date.UTC(year, month, week * 7 + weekday - offset + 1))", "let before = midnight - 3 * day;",
    "for (let shown = first; shown <= last; shown++) dates.push(dateOf(shown));", "Date.parse(endsAt) - 1.5",
  ];

  assert.deepEqual(copies.filter((copy) => stepsFound(copy).length !== 1), []);
  assert.deepEqual(otherArithmetic.flatMap(stepsFound), []);
});

test("a scan of src finds the exclusive-end rule written once in each direction, both in the event timing module", () => {
  const source = new URL("../src/", import.meta.url);
  const files = (readdirSync(source, { recursive: true }) as string[]).map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".ts")).sort();
  assert.ok(files.includes("month-view.ts") && files.includes("event-editor.ts"), "The source was not found");

  const found = files.flatMap((file) => stepsFound(readFileSync(new URL(file, source), "utf8")).map((line) => `${file}: ${line}`));

  assert.deepEqual(found, [
    "event-timing.ts: returnnewDate(Date.parse(endsAt)-1);", // an end to the last moment before it
    "event-timing.ts: date.setUTCDate(date.getUTCDate()+1);", // an all-day event's last date to its stored end
  ]);
});
