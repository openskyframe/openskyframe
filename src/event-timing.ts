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

function nextCalendarDate(value: string) {
  const date = new Date(value);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().split("T")[0];
}

// The exclusive-end rule, in both directions. Nothing else adds to or subtracts from an end.
/** The last moment an event occupies: a stored end is the first moment, or the first date, after the event. */
function lastMoment(endsAt: string) {
  return new Date(Date.parse(endsAt) - 1);
}

/** The end stored for an all-day event whose last date is the one given. */
const exclusiveEndDate = nextCalendarDate;

/** The first and last household dates an event occupies. */
function occupiedDates({ kind, startsAt, endsAt }: EventTiming, householdDate: Intl.DateTimeFormat) {
  return kind === "all-day"
    ? { first: startsAt, last: lastMoment(endsAt).toISOString().slice(0, 10) }
    : { first: householdDate.format(new Date(startsAt)), last: householdDate.format(lastMoment(endsAt)) };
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
  /** The instant the first date begins in the household timezone, and the instant the last date ends. */
  startsAt: string;
  endsAt: string;
}

// Stored instants are compared as text, which keeps their order only while the year has four digits.
const lastComparableInstant = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/** The first instant on which the household's date satisfies a condition that, once true, stays true. */
function firstInstant(near: string, householdDate: Intl.DateTimeFormat, reached: (date: string) => boolean) {
  // No timezone is 36 hours from UTC, so the answer lies between these two. Midnight itself may not exist.
  const midnight = Date.parse(near + "T00:00:00Z");
  let before = midnight - 36 * hour;
  let from = midnight + 36 * hour;
  while (from - before > 1) {
    const middle = Math.floor((before + from) / 2);
    if (reached(householdDate.format(middle).padStart(10, "0"))) from = middle;
    else before = middle;
  }
  return new Date(Math.min(from, lastComparableInstant)).toISOString();
}

export function householdPeriod(firstDate: string, lastDate: string, householdTimezone: string): Period {
  const householdDate = calendarDateFormat(householdTimezone);
  return {
    householdTimezone, firstDate, lastDate,
    startsAt: firstInstant(firstDate, householdDate, (date) => date >= firstDate),
    endsAt: firstInstant(lastDate, householdDate, (date) => date > lastDate),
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
  const { householdTimezone: timeZone, firstDate, lastDate } = period;
  const householdDate = calendarDateFormat(timeZone);
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  const dateAndClock = new Intl.DateTimeFormat("en-US", {
    timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  return events.flatMap((event) => {
    const { kind, startsAt, endsAt } = event;
    const { first, last } = occupiedDates(event, householdDate);
    if (first > lastDate || last < firstDate) return [];
    const dates: string[] = [];
    const lastShown = last < lastDate ? last : lastDate;
    for (let date = first > firstDate ? first : firstDate; date <= lastShown; date = nextCalendarDate(date)) dates.push(date);
    if (kind === "all-day") return [{ event, startsAt, endsAt, dates }];
    const start = new Date(startsAt);
    const end = new Date(endsAt);
    // An end at midnight is written with its date, although the occurrence is not shown on that date.
    const shown = first === householdDate.format(end) ? clock : dateAndClock;
    return [{ event, startsAt, endsAt, dates, clock: { start: shown.format(start), end: shown.format(end) } }];
  });
}
