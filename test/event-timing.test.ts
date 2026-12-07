import assert from "node:assert/strict";
import { test } from "node:test";
import { householdPeriod, occurrencesIn, type EventTiming } from "../src/event-timing.ts";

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
