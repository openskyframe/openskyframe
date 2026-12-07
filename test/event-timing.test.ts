import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  eventTimingFields, eventTimingFromFields, eventTimingText, householdPeriod, occurrencesIn, supportsEventEditing,
  type EventTiming,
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

function allDayFields(date: string): FieldsRow["fields"] {
  // The timed fields of an all-day form are disabled, and whatever they hold is ignored.
  return { kind: "all-day", date, startsAt: "", endsAt: "", timezone: "America/Chicago" };
}

function timedFields(startsAt: string, endsAt: string, timezone: string): FieldsRow["fields"] {
  return { kind: "timed", date: "", startsAt, endsAt, timezone };
}

const refusedClockTime = { error: "Choose a valid start and end in the selected timezone." };
const refusedOrder = { error: "The end must be after the start." };
const refusedDate = { error: "Choose a valid date for the all-day event." };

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

const picnic = timed("2027-05-14T23:00:00.000Z", "2027-05-15T00:30:00.000Z");

const savedFieldsRows: { name: string; timing: EventTiming; eventTimezone: string; fields: ReturnType<typeof eventTimingFields> }[] = [
  {
    name: "an all-day event fills the date, and offers 9:00 to 10:00 on it should it become a timed event",
    timing: allDay("2027-05-14", "2027-05-15"), eventTimezone: "America/Chicago",
    fields: { date: "2027-05-14", startsAt: "2027-05-14T09:00", endsAt: "2027-05-14T10:00" },
  },
  {
    name: "a timed event fills its clock times in its event timezone America/New_York",
    timing: timed("2027-06-03T20:00:00.000Z", "2027-06-03T21:00:00.000Z"), eventTimezone: "America/New_York",
    fields: { date: "2027-06-03", startsAt: "2027-06-03T16:00", endsAt: "2027-06-03T17:00" },
  },
  {
    name: "a timed event fills its clock times in an event timezone the household list does not offer",
    timing: picnic, eventTimezone: "US/Pacific",
    fields: { date: "2027-05-14", startsAt: "2027-05-14T16:00", endsAt: "2027-05-14T17:30" },
  },
  {
    name: "a timed event fills its clock times in Australia/Lord_Howe, where its date is the next one",
    timing: dentist, eventTimezone: "Australia/Lord_Howe",
    fields: { date: "2027-06-11", startsAt: "2027-06-11T05:30", endsAt: "2027-06-11T06:30" },
  },
  {
    name: "a timed event fills midnight as 00:00 in Asia/Kolkata",
    timing: timed("2027-06-10T18:30:00.000Z", "2027-06-10T19:30:00.000Z"), eventTimezone: "Asia/Kolkata",
    fields: { date: "2027-06-11", startsAt: "2027-06-11T00:00", endsAt: "2027-06-11T01:00" },
  },
];

for (const row of savedFieldsRows) {
  test(`stored timing to form fields: ${row.name}`, () => {
    assert.deepEqual(eventTimingFields(row.timing, row.eventTimezone), row.fields);
  });
}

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

test("the editor's fields hold a timed event or an all-day event on one date, and not an all-day event on several", () => {
  assert.equal(supportsEventEditing(dentist), true);
  assert.equal(supportsEventEditing(nightShifts), true);
  assert.equal(supportsEventEditing(schoolHoliday), true);
  assert.equal(supportsEventEditing(allDay("2027-12-31", "2028-01-01")), true);
  assert.equal(supportsEventEditing(campingTrip), false);
});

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
