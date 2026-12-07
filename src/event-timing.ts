import { calendarDateFormat } from "./calendar-date.ts";

/**
 * Event timing as the native calendar stores it. A timed event's start and end are UTC ISO timestamps. An all-day
 * event's are ISO calendar dates, the same in every timezone. Both ends are exclusive.
 */
export interface EventTiming {
  kind: "timed" | "all-day";
  startsAt: string;
  endsAt: string;
}

const hour = 60 * 60 * 1000;
const datePattern = /^[1-9]\d{3}-\d{2}-\d{2}$/;
const localTimePattern = /^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}$/;

function isCalendarDate(value: string) {
  if (!datePattern.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// The exclusive-end rule, in both directions. Nothing else adds to or subtracts from an end.
/** The last moment an event occupies: a stored end is the first moment, or the first date, after the event. */
function lastMoment(endsAt: string) {
  return new Date(Date.parse(endsAt) - 1);
}

/** The end stored for an all-day event whose last date is the one given: the next calendar date. */
function exclusiveEndDate(lastDate: string) {
  const date = new Date(lastDate);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().split("T")[0];
}

// Calendar dates are counted as whole days when they are compared or stepped through. Written as text, a date
// keeps its order only while its year has four digits, and a household date can fall outside the years 1000 to 9999.
const day = 24 * hour;

/** The day count of a calendar date written as an all-day event stores it. */
function dayOf(date: string) {
  return Math.floor(Date.parse(date) / day);
}

function dateOf(dayCount: number) {
  return new Date(dayCount * day).toISOString().slice(0, 10);
}

/** The day count of the household's date at an instant. */
function householdDayOf(instant: number | Date, householdDate: Intl.DateTimeFormat) {
  const part = Object.fromEntries(householdDate.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  // Not Date.UTC, which reads a year below 100 as one in the twentieth century.
  return Math.floor(new Date(0).setUTCFullYear(part.year, part.month - 1, part.day) / day);
}

/** The day counts of the first and last household dates an event occupies. */
function occupiedDays({ kind, startsAt, endsAt }: EventTiming, householdDate: Intl.DateTimeFormat) {
  return kind === "all-day"
    ? { first: dayOf(startsAt), last: Math.floor(lastMoment(endsAt).getTime() / day) }
    : { first: householdDayOf(new Date(startsAt), householdDate), last: householdDayOf(lastMoment(endsAt), householdDate) };
}

/**
 * A run of whole calendar dates in the household timezone. The dates are compared with all-day events and the
 * instants with timed events, each written as that kind of event is stored.
 */
export interface Period {
  householdTimezone: string;
  /** The first and last household dates of the period, both part of it. */
  firstDate: string;
  lastDate: string;
  /**
   * The instant the first date begins in the household timezone, and the instant the last date ends. A last date
   * that ends after the year 9999 ends here at that year's last millisecond, the latest instant that can be stored.
   */
  startsAt: string;
  endsAt: string;
}

// Stored instants are compared as text, which keeps their order only while the year has four digits.
const lastComparableInstant = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/** The first instant on which the household's day count satisfies a condition that, once true, stays true. */
function firstInstant(near: string, householdDate: Intl.DateTimeFormat, reached: (dayCount: number) => boolean) {
  // The instant is a midnight in the household timezone, on the date given or on the next, or the first instant
  // after a midnight the clocks skip. No timezone has been a whole day from UTC, so it lies within three days of
  // the date's midnight in UTC.
  const midnight = Date.parse(near);
  let before = midnight - 3 * day;
  let from = midnight + 3 * day;
  while (from - before > 1) {
    const middle = Math.floor((before + from) / 2);
    if (reached(householdDayOf(middle, householdDate))) from = middle;
    else before = middle;
  }
  return new Date(Math.min(from, lastComparableInstant)).toISOString();
}

export function householdPeriod(firstDate: string, lastDate: string, householdTimezone: string): Period {
  const householdDate = calendarDateFormat(householdTimezone);
  const firstDay = dayOf(firstDate);
  const lastDay = dayOf(lastDate);
  return {
    householdTimezone, firstDate, lastDate,
    startsAt: firstInstant(firstDate, householdDate, (dayCount) => dayCount >= firstDay),
    endsAt: firstInstant(lastDate, householdDate, (dayCount) => dayCount > lastDay),
  };
}

/** One scheduled happening of an event. An event that is not part of a series has one: the event itself. */
export interface Occurrence<Event extends EventTiming = EventTiming> {
  event: Event;
  /** The occurrence's own start and end, written as its event's are stored. */
  startsAt: string;
  endsAt: string;
  /** Each household date in the period on which the occurrence is shown, in order. */
  dates: string[];
  /** A timed occurrence's start and end as the household reads them, dated when it crosses midnight. */
  clock?: { start: string; end: string };
}

/**
 * The occurrences that the events have in a period, in the order of the events. An occurrence that spans several
 * days is one occurrence, shown on each household date it occupies.
 */
export function occurrencesIn<Event extends EventTiming>(events: readonly Event[], period: Period): Occurrence<Event>[] {
  const timeZone = period.householdTimezone;
  const firstDay = dayOf(period.firstDate);
  const lastDay = dayOf(period.lastDate);
  const householdDate = calendarDateFormat(timeZone);
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  const dateAndClock = new Intl.DateTimeFormat("en-US", {
    timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  return events.flatMap((event) => {
    const { kind, startsAt, endsAt } = event;
    const { first, last } = occupiedDays(event, householdDate);
    if (first > lastDay || last < firstDay) return [];
    const dates: string[] = [];
    for (let shown = Math.max(first, firstDay); shown <= Math.min(last, lastDay); shown++) dates.push(dateOf(shown));
    if (kind === "all-day") return [{ event, startsAt, endsAt, dates }];
    const start = new Date(startsAt);
    const end = new Date(endsAt);
    // An end at midnight is written with its date, although the occurrence is not shown on that date.
    const written = first === householdDayOf(end, householdDate) ? clock : dateAndClock;
    return [{ event, startsAt, endsAt, dates, clock: { start: written.format(start), end: written.format(end) } }];
  });
}

/** A stored event's timing in words, as the household reads it on the event's details. */
export function eventTimingText({ kind, startsAt, endsAt }: EventTiming, householdTimezone: string) {
  if (kind === "all-day") {
    const date = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });
    return `${date.formatRange(new Date(startsAt), lastMoment(endsAt))} · All day`;
  }
  const time = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: householdTimezone });
  return `${time.formatRange(new Date(startsAt), new Date(endsAt))} (${householdTimezone})`;
}

/** The timing an event editor's form holds: one date for an all-day event, or a start and an end in an event timezone. */
interface EventTimingFields {
  kind: EventTiming["kind"];
  date: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
}

/** The instant of a date and clock time in a timezone, or nothing when the clock never shows that time there. */
function instantOf(localTime: string, timeZone: string) {
  if (!localTimePattern.test(localTime)) return undefined;
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const shown = (instant: number) => formatter.format(instant).replace(" ", "T");
  const expected = localTime + ":00";
  const guess = Date.parse(expected + "Z");
  if (!Number.isFinite(guess)) return undefined;
  // Try the UTC offsets on either side of the requested local time. A gap has no match.
  // An ambiguous local time resolves to its first instant.
  const matches = [-36, 0, 36].flatMap((delta) => {
    const probe = guess + delta * hour;
    const offset = Date.parse(shown(probe) + "Z") - probe;
    const candidate = guess - offset;
    return Number.isFinite(candidate) && shown(candidate) === expected ? [candidate] : [];
  });
  return matches.length ? new Date(Math.min(...matches)).toISOString() : undefined;
}

/**
 * The timing to store for what an event editor's form holds, with the first household date the event is shown on,
 * or the reason the form is refused.
 */
export function eventTimingFromFields(
  { kind, date, startsAt: start, endsAt: end, timezone }: EventTimingFields, householdTimezone: string,
): { timing: EventTiming & { timezone: string | null }; firstDate: string } | { error: string } {
  if (kind === "all-day") {
    if (isCalendarDate(date)) {
      const endsAt = exclusiveEndDate(date);
      if (isCalendarDate(endsAt)) return { timing: { kind, startsAt: date, endsAt, timezone: null }, firstDate: date };
    }
    return { error: "Choose a valid date for the all-day event." };
  }
  const startsAt = instantOf(start, timezone);
  const endsAt = instantOf(end, timezone);
  if (!startsAt || !endsAt || !isCalendarDate(startsAt.slice(0, 10)) || !isCalendarDate(endsAt.slice(0, 10))) {
    return { error: "Choose a valid start and end in the selected timezone." };
  }
  if (Date.parse(endsAt) <= Date.parse(startsAt)) return { error: "The end must be after the start." };
  const householdDate = calendarDateFormat(householdTimezone);
  const first = householdDate.format(new Date(startsAt));
  if (!isCalendarDate(first) || !isCalendarDate(householdDate.format(lastMoment(endsAt)))) {
    return { error: "Choose a time within the household calendar's date range." };
  }
  return { timing: { kind, startsAt, endsAt, timezone }, firstDate: first };
}

/** Whether an event editor's form can hold the timing: it has one date for an all-day event. */
export function supportsEventEditing({ kind, startsAt, endsAt }: EventTiming) {
  return kind === "timed" || exclusiveEndDate(startsAt) === endsAt;
}

function localTime(instant: string, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  return formatter.format(new Date(instant)).replace(" ", "T");
}

/**
 * What an event editor's form holds for a stored timing it supports. A timed event's clock times are in the event
 * timezone given. An all-day event's are an hour on its date, for a form that is switched to a timed event.
 */
export function eventTimingFields({ kind, startsAt, endsAt }: EventTiming, eventTimezone: string) {
  if (kind === "all-day") return { date: startsAt, startsAt: `${startsAt}T09:00`, endsAt: `${startsAt}T10:00` };
  const start = localTime(startsAt, eventTimezone);
  return { date: start.slice(0, 10), startsAt: start, endsAt: localTime(endsAt, eventTimezone) };
}
