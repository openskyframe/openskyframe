import { dateOf, dayOf, isCalendarDate } from "./browser/calendar-date.ts";
import { calendarDateFormat } from "./calendar-date.ts";
import { rangeText } from "./date-range.ts";

export { isCalendarDate };

export const weekdayNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
export type Weekday = (typeof weekdayNames)[number];

export const recurrenceFrequencies = ["daily", "weekly", "monthly", "yearly"] as const;

/**
 * The pattern by which a series repeats, and when it ends. A monthly series repeats on the calendar date of its
 * first occurrence and a yearly series on that month and date, both read in the event timezone. A date that a
 * month or a year does not have is never moved to a nearby one: the series does not occur there.
 */
export interface RecurrenceRule {
  frequency: (typeof recurrenceFrequencies)[number];
  /** The weekdays of a weekly series. The weekday of the first occurrence is one of them, listed or not. */
  weekdays: Weekday[];
  /**
   * The last date an occurrence may start on, read in the event timezone, or the plain date for an all-day series.
   * A series has an end date, a count, or neither.
   */
  endDate: string | null;
  /** How many occurrences the series has. One that does not occur at a clock change is not counted. */
  count: number | null;
}

/**
 * Event timing as the native calendar stores it. A timed event's start and end are UTC ISO timestamps. An all-day
 * event's are ISO calendar dates, the same in every timezone. Both ends are exclusive.
 */
export interface EventTiming {
  kind: "timed" | "all-day";
  startsAt: string;
  endsAt: string;
  /** The event timezone, in which a timed series keeps its clock time. A single event's timing does not depend on it. */
  timezone?: string | null;
  /** Present on a series, whose start and end are those of its first occurrence. */
  recurrence?: RecurrenceRule;
  /**
   * The series' recurrence exceptions that were read with it. An occurrence that has one is not worked out from
   * the rule: it is left out when it was cancelled, and is its replacement when it was changed.
   */
  exceptions?: readonly RecurrenceException[];
}

/** An occurrence's own start and end, written as its event's are stored. */
export interface OccurrenceTiming {
  startsAt: string;
  endsAt: string;
}

/**
 * An occurrence of a series that was changed or cancelled, identified as every occurrence is: by its original
 * start date in the event timezone, or the plain date of an all-day series.
 */
export interface RecurrenceException {
  occurrenceDate: string;
  /**
   * What a changed occurrence was replaced with, which may be at any date and time, inside the series' span or
   * outside it. Its event type and event timezone are the series'. Absent for a cancelled occurrence.
   */
  replacement?: OccurrenceTiming;
}

/** What a series' changed occurrences are replaced with: the timing, and whatever its reader keeps beside it. */
type ReplacementOf<Event extends EventTiming> = NonNullable<NonNullable<Event["exceptions"]>[number]["replacement"]>;

const hour = 60 * 60 * 1000;
const localTimePattern = /^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}$/;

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

// Calendar dates are counted as whole days (dayOf and dateOf) when they are compared or stepped through.
const day = 24 * hour;

/** The day count of the household's date at an instant. */
function householdDayOf(instant: number | Date, householdDate: Intl.DateTimeFormat) {
  const part = Object.fromEntries(householdDate.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  // Not Date.UTC, which reads a year below 100 as one in the twentieth century.
  return Math.floor(new Date(0).setUTCFullYear(part.year, part.month - 1, part.day) / day);
}

/** The day counts of the first and last household dates an event occupies. */
function occupiedDays({ kind, startsAt, endsAt }: EventTiming, household: ZoneClock) {
  return kind === "all-day"
    ? { first: dayOf(startsAt), last: Math.floor(lastMoment(endsAt).getTime() / day) }
    : { first: zoneDayAt(Date.parse(startsAt), household), last: zoneDayAt(lastMoment(endsAt).getTime(), household) };
}

/** The last calendar date an all-day event or occurrence occupies, wherever a view period cuts it short. */
export function allDayLastDate({ endsAt }: Pick<EventTiming, "endsAt">) {
  return lastMoment(endsAt).toISOString().slice(0, 10);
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
  /**
   * For an occurrence of a series, the date that identifies it within the series: its start date in the event
   * timezone, or the plain date of an all-day series. Absent for a single event.
   */
  occurrenceDate?: string;
  /** For a changed occurrence, the replacement its start and end were taken from, as its event's exception holds it. */
  replacement?: ReplacementOf<Event>;
  /** Each household date in the period on which the occurrence is shown, in order. */
  dates: string[];
  /** A timed occurrence's start and end as the household reads them, dated when it crosses midnight or lasts 24 hours or longer. */
  clock?: { start: string; end: string };
}

/**
 * A timezone's clock, asked for once for each timezone, with what has been read from it so far. Reading the clock
 * is the costly step of working out occurrences, so a reading that many occurrences need is taken once.
 */
interface ZoneClock {
  format: Intl.DateTimeFormat;
  /** How far the timezone's clock is ahead of UTC at each UTC midnight read so far, by that midnight's day count. */
  offsetsAtMidnight: Map<number, number>;
  /** The instant found for each local time on a date around which the clocks change, read so far. */
  instants: Map<number, number | undefined>;
}

const zoneClocks = new Map<string, ZoneClock>();
// Each of a clock's readings is small, and a clock keeps no more of them than this.
const readingsKept = 4096;

function zoneClock(timeZone: string) {
  let clock = zoneClocks.get(timeZone);
  if (!clock) {
    const format = new Intl.DateTimeFormat("sv-SE", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    clock = { format, offsetsAtMidnight: new Map(), instants: new Map() };
    zoneClocks.set(timeZone, clock);
  }
  return clock;
}

/** Keeps a reading, letting go of the oldest one kept when there are too many. */
function keepReading<Reading>(readings: Map<number, Reading>, key: number, reading: Reading) {
  if (readings.size >= readingsKept) readings.delete(readings.keys().next().value as number);
  readings.set(key, reading);
  return reading;
}

/** Whether a timed series can keep its clock time in a timezone: the runtime knows it. */
export function supportsEventTimezone(timeZone: string) {
  try {
    zoneClock(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The count of a calendar date given as numbers, with the month counted from zero. A date past a month's end runs on. */
function dayCountOf(year: number, month: number, dayOfMonth: number) {
  // Not Date.UTC, which reads a year below 100 as one in the twentieth century.
  return Math.floor(new Date(0).setUTCFullYear(year, month, dayOfMonth) / day);
}

/**
 * The date and clock time a timezone shows at an instant, as the milliseconds a UTC clock showing the same would
 * count. Local times are compared and stepped through as these numbers, never as text.
 */
function readLocalTime(instant: number, { format }: ZoneClock) {
  const part = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  const milliseconds = ((instant % 1000) + 1000) % 1000;
  return dayCountOf(part.year, part.month - 1, part.day) * day
    + ((part.hour * 60 + part.minute) * 60 + part.second) * 1000 + milliseconds;
}

/** How far a timezone's clock is ahead of UTC at the UTC midnight with the day count given. */
function offsetAtMidnight(dayCount: number, clock: ZoneClock) {
  const midnight = dayCount * day;
  // Past either end of the instants a Date can hold there is no clock to read.
  if (!Number.isFinite(new Date(midnight).getTime())) return NaN;
  return clock.offsetsAtMidnight.get(dayCount)
    ?? keepReading(clock.offsetsAtMidnight, dayCount, readLocalTime(midnight, clock) - midnight);
}

/**
 * How far a timezone's clock is ahead of UTC throughout the UTC days from one to another, or nothing when it
 * changes among them or cannot be read at one of their midnights. Clocks that change stay changed for longer than
 * the few days asked about here, so the same reading at each midnight means no change between them.
 */
function steadyOffset(firstDayCount: number, lastDayCount: number, clock: ZoneClock) {
  const offset = offsetAtMidnight(firstDayCount, clock);
  for (let dayCount = firstDayCount + 1; dayCount <= lastDayCount + 1; dayCount++) {
    if (offsetAtMidnight(dayCount, clock) !== offset) return undefined;
  }
  return Number.isNaN(offset) ? undefined : offset;
}

/** The date and clock time a timezone shows at an instant: read from its clock only on a day the clocks may change. */
function localTimeAt(instant: number, clock: ZoneClock) {
  const dayCount = Math.floor(instant / day);
  const offset = steadyOffset(dayCount, dayCount, clock);
  return offset === undefined ? readLocalTime(instant, clock) : instant + offset;
}

/** The instant at which a timezone shows a local time, or nothing when its clock never shows that time. */
function instantAt(localTime: number, clock: ZoneClock) {
  // No timezone has been a whole day from UTC, so the instant lies on the UTC day of the same count as the local
  // date, on the day before or on the day after. Where the clocks do not change on those days, they show each
  // local time once.
  const dayCount = Math.floor(localTime / day);
  const offset = steadyOffset(dayCount - 1, dayCount + 1, clock);
  if (offset !== undefined) return localTime - offset;
  if (clock.instants.has(localTime)) return clock.instants.get(localTime);
  // Try the UTC offsets on either side of the local time. A gap has no match.
  // An ambiguous local time resolves to its first instant.
  let first: number | undefined;
  for (const delta of [-36, 0, 36]) {
    const probe = localTime + delta * hour;
    const candidate = localTime - (readLocalTime(probe, clock) - probe);
    if ((first === undefined || candidate < first) && readLocalTime(candidate, clock) === localTime) first = candidate;
  }
  return keepReading(clock.instants, localTime, first);
}

/** The count of the date a timezone shows at an instant. */
function zoneDayAt(instant: number, clock: ZoneClock) {
  return Math.floor(localTimeAt(instant, clock) / day);
}

// The last calendar date that can be written with a four-digit year.
const lastCalendarDay = dayCountOf(9999, 11, 31);

function weekdayOf(dayCount: number) {
  // The day counted as zero, January 1, 1970, was a Thursday.
  return ((dayCount % 7) + 11) % 7;
}

/**
 * A series as its occurrences are worked out. Dates are day counts in the event timezone, or of the plain dates of
 * an all-day series.
 */
interface SeriesPlan {
  series: EventTiming;
  rule: RecurrenceRule;
  /** The date of the first occurrence. */
  firstDay: number;
  /** A timed series: its event timezone's clock, the clock time it keeps, and how long an occurrence lasts. */
  timed?: { clock: ZoneClock; timeOfDay: number; length: number };
  /** An all-day series: how many dates an occurrence occupies. */
  dates: number;
}

/**
 * How a series' occurrences are worked out, or nothing for a timed series with no event timezone: there is no
 * timezone for it to keep its clock time in, so it has no occurrence that can be worked out.
 */
function seriesPlan(series: EventTiming, rule: RecurrenceRule): SeriesPlan | undefined {
  if (series.kind === "all-day") {
    const firstDay = dayOf(series.startsAt);
    return { series, rule, firstDay, dates: dayOf(series.endsAt) - firstDay };
  }
  if (!series.timezone) return undefined;
  const clock = zoneClock(series.timezone);
  const start = Date.parse(series.startsAt);
  const localStart = localTimeAt(start, clock);
  const firstDay = Math.floor(localStart / day);
  return {
    series, rule, firstDay, dates: 1,
    timed: { clock, timeOfDay: localStart - firstDay * day, length: Date.parse(series.endsAt) - start },
  };
}

/**
 * The dates from one to another, both included, on which the rule places an occurrence, in order. The work is
 * bounded by the dates asked for, not by how long the series has run.
 */
function* candidateDays({ rule, firstDay }: SeriesPlan, from: number, to: number) {
  const start = Math.max(from, firstDay);
  if (rule.frequency === "daily") {
    for (let candidate = start; candidate <= to; candidate++) yield candidate;
    return;
  }
  if (rule.frequency === "weekly") {
    const selected = new Set([weekdayOf(firstDay), ...rule.weekdays.map((weekday) => weekdayNames.indexOf(weekday))]);
    for (let candidate = start; candidate <= to; candidate++) {
      if (selected.has(weekdayOf(candidate))) yield candidate;
    }
    return;
  }
  const first = new Date(firstDay * day);
  const dayOfMonth = first.getUTCDate();
  const from0 = new Date(start * day);
  if (rule.frequency === "monthly") {
    for (let year = from0.getUTCFullYear(), month = from0.getUTCMonth(); dayCountOf(year, month, 1) <= to; month++) {
      const candidate = dayCountOf(year, month, dayOfMonth);
      // A month without the date does not have the occurrence: the date that runs on into the next month is not it.
      if (candidate >= start && candidate <= to && candidate < dayCountOf(year, month + 1, 1)) yield candidate;
    }
    return;
  }
  const month = first.getUTCMonth();
  for (let year = from0.getUTCFullYear(); dayCountOf(year, 0, 1) <= to; year++) {
    const candidate = dayCountOf(year, month, dayOfMonth);
    // February 29 of a year that is not a leap year runs on into March.
    if (candidate >= start && candidate <= to && candidate < dayCountOf(year, month + 1, 1)) yield candidate;
  }
}

/** The start and end of the occurrence on a date the rule places one on, or nothing when it does not occur. */
function occurrenceOnDay({ series, firstDay, timed, dates }: SeriesPlan, candidate: number) {
  if (candidate === firstDay) return { startsAt: series.startsAt, endsAt: series.endsAt };
  if (!timed) {
    // The end is stored as the date after the last, and no date after the year 9999 can be stored.
    return candidate + dates <= lastCalendarDay
      ? { startsAt: dateOf(candidate), endsAt: dateOf(candidate + dates) }
      : undefined;
  }
  // The clock time may not exist on the date, where clocks go forward over it.
  const start = instantAt(candidate * day + timed.timeOfDay, timed.clock);
  if (start === undefined || start + timed.length > lastComparableInstant) return undefined;
  return { startsAt: new Date(start).toISOString(), endsAt: new Date(start + timed.length).toISOString() };
}

/** The date of the occurrence that uses up the count, or nothing when the calendar's last date comes first. */
function dayOfLastCounted(plan: SeriesPlan, count: number, occurs: (candidate: number) => boolean) {
  let counted = 0;
  for (const candidate of candidateDays(plan, plan.firstDay, lastCalendarDay)) {
    if (occurs(candidate) && ++counted === count) return candidate;
  }
  return undefined;
}

// The date a series with a count ends on takes up to that many steps of its rule to find, so it is found once for
// each series and kept. It depends on the series' own timing, its event timezone and its rule, which make up the
// key, and on nothing else: not on the period asked about, and not on the household timezone.
const countedEnds = new Map<string, { earliest: number; last?: number }>();
const countedEndsKept = 10_000;

/**
 * The last date on which the series has an occurrence, as far as the dates up to the one given are concerned:
 * a date the rule places an occurrence on, no later than the one given, belongs to the series when it is no later
 * than the answer.
 */
function lastDayUpTo(plan: SeriesPlan, to: number) {
  const { rule, series, timed } = plan;
  if (rule.endDate !== null) return dayOf(rule.endDate);
  if (rule.count === null) return Infinity;
  const { count } = rule;
  const key = JSON.stringify([series.kind, series.startsAt, series.endsAt, series.timezone ?? null, rule]);
  let ends = countedEnds.get(key);
  if (!ends) {
    // Were every date the rule falls on to occur, the count would be used up here.
    ends = { earliest: dayOfLastCounted(plan, count, () => true) ?? Infinity };
    // The series kept longest makes room. It is found again, at the same cost, if it is asked about again.
    if (countedEnds.size >= countedEndsKept) countedEnds.delete(countedEnds.keys().next().value as string);
    countedEnds.set(key, ends);
  }
  // Only a clock change stops an occurrence of the rule from occurring, and it can only move the end later. So an
  // all-day series ends there, and a timed series is not looked at one occurrence at a time for a period that
  // closes by that date.
  if (!timed || to <= ends.earliest) return ends.earliest;
  return ends.last ??= dayOfLastCounted(plan, count, (candidate) => occurrenceOnDay(plan, candidate) !== undefined) ?? Infinity;
}

/** The occurrence the rule places on a date, or nothing: the rule does not fall on it, or the series has ended, or it does not occur. */
function ruleOccurrenceOn(plan: SeriesPlan, wanted: number) {
  if (wanted > lastDayUpTo(plan, wanted)) return undefined;
  for (const candidate of candidateDays(plan, wanted, wanted)) return occurrenceOnDay(plan, candidate);
  return undefined;
}

// The first calendar date that can identify an occurrence: one written with a four-digit year.
const firstCalendarDay = dayCountOf(1000, 0, 1);

/**
 * The dates in the event timezone on which an occurrence that overlaps the period can start, with a date to spare
 * on either side of a timed series. What lies outside the period is left out where the occurrences are placed on
 * its dates.
 */
function identifyingDays({ timed, dates }: SeriesPlan, period: Period) {
  const spare = 1;
  const from = timed
    ? zoneDayAt(Date.parse(period.startsAt) - timed.length, timed.clock) - spare
    : dayOf(period.firstDate) - dates;
  const to = Math.min(lastCalendarDay, timed ? zoneDayAt(Date.parse(period.endsAt), timed.clock) + spare : dayOf(period.lastDate));
  return { from, to };
}

/**
 * The first and last of the dates that can identify an occurrence of the series' rule that overlaps the period.
 * A reader that keeps the series' recurrence exceptions by their dates needs those between the two, and the
 * changed ones whose replacement overlaps the period, and no others. Nothing for an event with no occurrence
 * that a date identifies.
 */
export function occurrenceDatesIn(series: EventTiming, period: Period) {
  const plan = series.recurrence && seriesPlan(series, series.recurrence);
  if (!plan) return undefined;
  const { from, to } = identifyingDays(plan, period);
  return { first: dateOf(Math.max(from, firstCalendarDay)), last: dateOf(to) };
}

/** A series' recurrence exceptions by the day count of the date each is kept under. One under text that is no date is left out. */
function exceptionsByDay<Series extends EventTiming>(series: Series) {
  const exceptions = new Map<number, { occurrenceDate: string; replacement?: ReplacementOf<Series> }>();
  for (const exception of series.exceptions ?? []) {
    if (isCalendarDate(exception.occurrenceDate)) {
      exceptions.set(dayOf(exception.occurrenceDate), exception as { occurrenceDate: string; replacement?: ReplacementOf<Series> });
    }
  }
  return exceptions;
}

/**
 * The start, end and identifying date of each occurrence of a series that can overlap a period, in the order of
 * their starts. A changed occurrence is its replacement, wherever that is, and a cancelled one is left out.
 */
function seriesOccurrences<Series extends EventTiming>(series: Series, rule: RecurrenceRule, period: Period) {
  const plan = seriesPlan(series, rule);
  if (!plan) return [];
  const { from, to } = identifyingDays(plan, period);
  const last = lastDayUpTo(plan, to);
  const exceptions = exceptionsByDay(series);
  const occurrences: (OccurrenceTiming & { occurrenceDate: string; replacement?: ReplacementOf<Series> })[] = [];
  for (const candidate of candidateDays(plan, from, Math.min(to, last))) {
    // A changed or cancelled occurrence is not at the place the rule gives it.
    if (exceptions.has(candidate)) continue;
    const occurrence = occurrenceOnDay(plan, candidate);
    if (occurrence) occurrences.push({ ...occurrence, occurrenceDate: dateOf(candidate) });
  }
  if (exceptions.size === 0) return occurrences;
  for (const [original, { occurrenceDate, replacement }] of exceptions) {
    // An exception replaces an occurrence of the series: one kept under a date the series has no occurrence on is none.
    if (!replacement || !ruleOccurrenceOn(plan, original)) continue;
    occurrences.push({ startsAt: replacement.startsAt, endsAt: replacement.endsAt, occurrenceDate, replacement });
  }
  // Starts are instants or plain dates, and either is read as a number: text keeps no order across every year.
  return occurrences.sort((earlier, later) => Date.parse(earlier.startsAt) - Date.parse(later.startsAt));
}

/**
 * The occurrences that the events have in a period, in the order of the events and, for a series, of its
 * occurrences. An occurrence that spans several days is one occurrence, shown on each household date it occupies.
 */
export function occurrencesIn<Event extends EventTiming>(events: readonly Event[], period: Period): Occurrence<Event>[] {
  const timeZone = period.householdTimezone;
  const firstDay = dayOf(period.firstDate);
  const lastDay = dayOf(period.lastDate);
  const household = zoneClock(timeZone);
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  const dateAndClock = new Intl.DateTimeFormat("en-US", {
    timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  // A clock time is written the same on every date, so each is written once however many occurrences are at it.
  const clockTimes = new Map<number, string>();
  function clockTime(instant: number) {
    const local = localTimeAt(instant, household);
    const timeOfDay = local - Math.floor(local / day) * day;
    let written = clockTimes.get(timeOfDay);
    if (written === undefined) clockTimes.set(timeOfDay, written = clock.format(instant));
    return written;
  }
  return events.flatMap((event) => {
    const { kind, recurrence } = event;
    const happenings: (OccurrenceTiming & { occurrenceDate?: string; replacement?: ReplacementOf<Event> })[] = recurrence
      ? seriesOccurrences(event, recurrence, period)
      : [{ startsAt: event.startsAt, endsAt: event.endsAt }];
    return happenings.flatMap((happening): Occurrence<Event>[] => {
      const { startsAt, endsAt } = happening;
      const { first, last } = occupiedDays({ kind, startsAt, endsAt }, household);
      if (first > lastDay || last < firstDay) return [];
      const dates: string[] = [];
      for (let shown = Math.max(first, firstDay); shown <= Math.min(last, lastDay); shown++) dates.push(dateOf(shown));
      if (kind === "all-day") return [{ event, ...happening, dates }];
      const start = Date.parse(startsAt);
      const end = Date.parse(endsAt);
      // An end at midnight is written with its date, although the occurrence is not shown on that date. An occurrence
      // of 24 hours or longer, which the all-day region shows, is written with its dates even within one 25-hour date.
      const written = first === zoneDayAt(end, household) && end - start < longestBlock
        ? { start: clockTime(start), end: clockTime(end) }
        : { start: dateAndClock.format(start), end: dateAndClock.format(end) };
      return [{ event, ...happening, dates, clock: written }];
    });
  });
}

/** How long a timed occurrence lasts, at the least, to be shown in the all-day region rather than as a block. */
const longestBlock = 24 * 60 * 60 * 1000;

/**
 * Whether a calendar view shows an occurrence in its all-day region: an all-day occurrence, or a timed one of 24
 * hours or longer, which has no block in the timed region.
 */
export function inAllDayRegion({ event, startsAt, endsAt }: Pick<Occurrence, "event" | "startsAt" | "endsAt">) {
  return event.kind === "all-day" || Date.parse(endsAt) - Date.parse(startsAt) >= longestBlock;
}

/**
 * The order of a date's entries: those of the all-day region first (all-day occurrences and timed ones of 24 hours
 * or longer), then the other timed ones by start, ties in the order given.
 */
export function inDayOrder<Event extends EventTiming>(occurrences: readonly Occurrence<Event>[]) {
  const startOf = (occurrence: Occurrence<Event>) => inAllDayRegion(occurrence) ? -Infinity : Date.parse(occurrence.startsAt);
  return [...occurrences].sort((one, other) => {
    const [a, b] = [startOf(one), startOf(other)];
    return a === b ? 0 : a < b ? -1 : 1;
  });
}

const minute = 60 * 1000;
/** The minutes of a household date's clock, from its midnight to the next. */
export const minutesInADay = 24 * 60;

/**
 * A timed occurrence's part on one household date it is shown on: the clock time at which it starts there and the
 * one at which it ends there, in minutes from that date's midnight as the household's clock reads them. A part that
 * continues from the day before starts at 0, midnight, and one that continues into the next ends at 1440, the next
 * midnight. On a date the clocks change, the clock times are those the clock shows: a part through the hour the
 * clocks skip spans it, and a part in the hour the clocks show twice can end at or before the time it starts.
 */
export interface ClockPart {
  date: string;
  start: number;
  end: number;
}

/** The parts of a timed occurrence, one on each household date it is shown on, in the order of its dates. */
export function clockParts({ startsAt, endsAt, dates }: Pick<Occurrence, "startsAt" | "endsAt" | "dates">, householdTimezone: string): ClockPart[] {
  const household = zoneClock(householdTimezone);
  const [start, end] = [startsAt, endsAt].map((instant) => localTimeAt(Date.parse(instant), household));
  return dates.map((date) => {
    const midnight = dayOf(date) * day;
    return {
      date,
      start: start >= midnight ? (start - midnight) / minute : 0,
      end: end < midnight + day ? (end - midnight) / minute : minutesInADay,
    };
  });
}

/**
 * The labels of a household date's hours, as the household reads its clock: for each of the 24 clock hours from
 * midnight, the hour as it is written ("7 AM"), or nothing for an hour whose start the clocks skip on that date.
 * An hour the clocks show twice is labelled once.
 */
export function hourLabels(date: string, householdTimezone: string): (string | undefined)[] {
  const household = zoneClock(householdTimezone);
  const written = new Intl.DateTimeFormat("en-US", { timeZone: householdTimezone, hour: "numeric" });
  return Array.from({ length: 24 }, (_, clockHour) => {
    const instant = instantAt(dayOf(date) * day + clockHour * hour, household);
    return instant === undefined ? undefined : written.format(instant);
  });
}

/**
 * The occurrence of a series that its date identifies: the one that starts on that date in the event timezone, or
 * on that plain date for an all-day series. A changed occurrence is identified by its original date and is its
 * replacement, which it is answered with. Nothing for a date on which the series has no occurrence, for a cancelled
 * occurrence, and for a single event, whose one occurrence no date identifies. The series is read with whatever
 * exception it has on that date.
 */
export function occurrenceOn<Series extends EventTiming>(
  series: Series, occurrenceDate: string,
): (OccurrenceTiming & { replacement?: ReplacementOf<Series> }) | undefined {
  if (!series.recurrence || !isCalendarDate(occurrenceDate)) return undefined;
  const plan = seriesPlan(series, series.recurrence);
  if (!plan) return undefined;
  const wanted = dayOf(occurrenceDate);
  const occurrence = ruleOccurrenceOn(plan, wanted);
  const exception = exceptionsByDay(series).get(wanted);
  if (!occurrence || !exception) return occurrence;
  const { replacement } = exception;
  return replacement && { startsAt: replacement.startsAt, endsAt: replacement.endsAt, replacement };
}

/**
 * Why a series edit leaves a recurrence exception unmatched: the edited series has no occurrence on its original
 * date any more, or it still has one, and the exception's own start and end no longer fit a series that turned
 * between timed and all-day.
 */
export type UnmatchedReason = "date no longer in series" | "times no longer fit";

/**
 * The recurrence exceptions of a series that an edit of it leaves unmatched, in the order given, each with the
 * reason. An exception matches when the edited series still has an occurrence on the exception's original date, so
 * an edit that changes only the clock time or the end condition keeps every exception whose date survives. A changed
 * occurrence's own start and end are written as its series' were, so one does not match a series whose event type
 * changed; a cancelled occurrence holds none, and still matches by its date. An event that no longer repeats
 * matches none: no date is part of a series any more.
 */
export function unmatchedExceptions<Exception extends RecurrenceException>(
  series: EventTiming, edited: EventTiming, exceptions: readonly Exception[],
): (Exception & { reason: UnmatchedReason })[] {
  // The edited series is asked where its rule places an occurrence: its exceptions have no say in that.
  const rule: EventTiming = { ...edited, exceptions: undefined };
  return exceptions.flatMap((exception) => {
    const reason: UnmatchedReason | undefined = occurrenceOn(rule, exception.occurrenceDate) === undefined ? "date no longer in series"
      : exception.replacement !== undefined && edited.kind !== series.kind ? "times no longer fit" : undefined;
    return reason ? [{ ...exception, reason }] : [];
  });
}

/**
 * Whether a series ended before a period begins: its last occurrence is over by then. A series with an end date
 * lasts until an occurrence starting on that date would be over, and a series with neither an end date nor a
 * count never ends.
 */
export function seriesEndsBefore(series: EventTiming, period: Period) {
  const plan = series.recurrence && seriesPlan(series, series.recurrence);
  if (!plan) return false;
  const { timed } = plan;
  if (!timed) return lastDayUpTo(plan, dayOf(period.firstDate)) + plan.dates <= dayOf(period.firstDate);
  const periodStart = Date.parse(period.startsAt);
  // A last occurrence on a later date in the event timezone than the one the period begins on is not over.
  const last = lastDayUpTo(plan, zoneDayAt(periodStart, timed.clock) + 1);
  if (last === Infinity) return false;
  const localStart = last * day + timed.timeOfDay;
  // Where the clock time does not exist on the end date, the instant the clocks show an hour either way will do.
  const start = last === plan.firstDay ? Date.parse(series.startsAt)
    : instantAt(localStart, timed.clock) ?? localStart - (readLocalTime(localStart, timed.clock) - localStart);
  return start + timed.length <= periodStart;
}

/** A stored event's timing in words, as the household reads it on the event's details. */
export function eventTimingText({ kind, startsAt, endsAt }: EventTiming, householdTimezone: string) {
  if (kind === "all-day") {
    const date = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });
    return `${rangeText(date, new Date(startsAt), lastMoment(endsAt))} · All day`;
  }
  const time = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: householdTimezone });
  return `${rangeText(time, new Date(startsAt), new Date(endsAt))} (${householdTimezone})`;
}

const longDate = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });
const monthAndDay = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
const weekdayName = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" });
const listed = new Intl.ListFormat("en-US", { type: "conjunction" });
const ordinalEndings = { one: "st", two: "nd", few: "rd", other: "th", zero: "th", many: "th" };
const ordinalKind = new Intl.PluralRules("en-US", { type: "ordinal" });

/**
 * A series' recurrence rule in words, as the household reads it on an occurrence's details. Nothing for a single
 * event. The rule is described in the event timezone, which is named when it is not the household timezone: the
 * weekday or the date the household reads an occurrence on can then differ from the rule's.
 */
export function recurrenceRuleText(series: EventTiming, householdTimezone: string) {
  const rule = series.recurrence;
  const plan = rule && seriesPlan(series, rule);
  if (!rule || !plan) return undefined;
  const { firstDay } = plan;
  const first = new Date(firstDay * day);
  let repeats = "Every day";
  if (rule.frequency === "weekly") {
    const selected = new Set([weekdayOf(firstDay), ...rule.weekdays.map((weekday) => weekdayNames.indexOf(weekday))]);
    // In the order of the week as the month view lays it out, from Sunday: the day counted as three, January 4, 1970, was one.
    const names = weekdayNames.flatMap((_, weekday) => selected.has(weekday) ? [weekdayName.format((weekday + 3) * day)] : []);
    repeats = `Every week on ${listed.format(names)}`;
  } else if (rule.frequency === "monthly") {
    const dayOfMonth = first.getUTCDate();
    repeats = `Every month on the ${dayOfMonth}${ordinalEndings[ordinalKind.select(dayOfMonth)]}`;
  } else if (rule.frequency === "yearly") {
    repeats = `Every year on ${monthAndDay.format(first)}`;
  }
  // Only a timed series has an event timezone.
  const where = plan.timed && series.timezone && series.timezone !== householdTimezone ? ` (in ${series.timezone})` : "";
  if (rule.endDate !== null) return `${repeats}, until ${longDate.format(new Date(rule.endDate))}${where}`;
  if (rule.count !== null) return `${repeats}, for ${rule.count} ${rule.count === 1 ? "occurrence" : "occurrences"}${where}`;
  return repeats + where;
}

/** What an event editor's recurrence controls hold, as the form posts them. */
export interface RecurrenceFields {
  /** "none" for an event that does not repeat, or a frequency. */
  repeats: string;
  /** The weekdays ticked. They count only for a weekly series. */
  weekdays: string[];
  /** "never", "on-date" or "after-count". Only the field the choice names is read. */
  ends: string;
  endDate: string;
  count: string;
}

/**
 * The timing an event editor's form holds: a first day and a last day for an all-day event, or a start and an end
 * in an event timezone.
 */
interface EventTimingFields {
  kind: EventTiming["kind"];
  /** An all-day event's first day. */
  date: string;
  /** The last day an all-day event occupies. Absent on the occurrence form, which has one date and holds an event on one day. */
  lastDate?: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  /** Absent on a form that has no recurrence controls, which holds a single event. */
  recurrence?: RecurrenceFields;
}

function isWeekday(value: string): value is Weekday {
  return (weekdayNames as readonly string[]).includes(value);
}

function isFrequency(value: string): value is RecurrenceRule["frequency"] {
  return (recurrenceFrequencies as readonly string[]).includes(value);
}

/** The most occurrences a series with a count can have. */
export const largestCount = 999;

/** The fewest days from one occurrence to the next that a rule can produce. */
function shortestGapDays({ frequency, weekdays }: RecurrenceRule) {
  if (frequency === "daily") return 1;
  if (frequency === "monthly") return 28;
  if (frequency === "yearly") return 365;
  const selected = weekdays.map((weekday) => weekdayNames.indexOf(weekday)).sort((a, b) => a - b);
  // Around the week: from each selected weekday to the next, and from the last to the first of the week after.
  return Math.min(...selected.map((weekday, index) => (selected[(index + 1) % selected.length] - weekday + 6) % 7 + 1));
}

/**
 * The recurrence rule to store for what the recurrence controls hold, for a first occurrence that starts on the
 * date given in its event timezone. Nothing for an event that does not repeat.
 */
function recurrenceFromFields(
  { repeats, weekdays, ends, endDate, count }: RecurrenceFields, firstDate: string, length: number | undefined,
): { rule?: RecurrenceRule } | { error: string } {
  if (repeats === "none") return {};
  if (!isFrequency(repeats)) return { error: "Choose how often the event repeats." };
  const rule: RecurrenceRule = { frequency: repeats, weekdays: [], endDate: null, count: null };
  if (repeats === "weekly") {
    if (!weekdays.every(isWeekday)) return { error: "Choose the weekdays the series repeats on." };
    // The weekday of the first occurrence is always one of them.
    const selected = new Set<string>([weekdayNames[weekdayOf(dayOf(firstDate))], ...weekdays]);
    rule.weekdays = weekdayNames.filter((weekday) => selected.has(weekday));
  }
  if (ends === "on-date") {
    if (!isCalendarDate(endDate)) return { error: "Choose a valid end date for the series." };
    if (dayOf(endDate) < dayOf(firstDate)) return { error: "The series cannot end before its first occurrence." };
    rule.endDate = endDate;
  } else if (ends === "after-count") {
    if (!/^[1-9]\d{0,2}$/.test(count)) return { error: `Enter a number of occurrences from 1 to ${largestCount}.` };
    rule.count = Number(count);
  } else if (ends !== "never") {
    return { error: "Choose when the series ends." };
  }
  // A series may not overlap itself. An all-day series occupies one date, so its occurrences never do.
  if (length !== undefined && length >= shortestGapDays(rule) * day) {
    return { error: "An occurrence of this series would still be going when the next one starts. Shorten the event or repeat it less often." };
  }
  return { rule };
}

/**
 * What a form is refused with when its start or its end is no clock time of the timezone it was posted with: text
 * that is no date and time, or a time the clocks skip there. A form with no timezone control says it in its own words.
 */
export const noSuchStartOrEnd = "Choose a valid start and end in the selected timezone.";

/** The instant of a date and clock time in a timezone, or nothing when the clock never shows that time there. */
function instantOf(localTime: string, timeZone: string) {
  if (!localTimePattern.test(localTime)) return undefined;
  const local = Date.parse(localTime + ":00Z");
  // A date the calendar does not have is read as one that runs on into the next month.
  if (!Number.isFinite(local) || !new Date(local).toISOString().startsWith(localTime)) return undefined;
  const instant = instantAt(local, zoneClock(timeZone));
  return instant === undefined ? undefined : new Date(instant).toISOString();
}

/**
 * The timing to store for what an event editor's form holds, with the first household date the event is shown on,
 * or the reason the form is refused.
 *
 * A form that was filled from a stored start and end is read with them. A clock time does not say which instant it
 * is where the clocks go back and show an hour twice, so a field that still holds what it was filled with keeps
 * the instant it was filled from, and only a field that was changed is read as a clock time. A form posted as it
 * was filled is therefore stored as the timing it was filled from, wherever that timing lies.
 */
export function eventTimingFromFields(
  { kind, date, lastDate = date, startsAt: start, endsAt: end, timezone, recurrence }: EventTimingFields, householdTimezone: string,
  filledFrom?: OccurrenceTiming,
): { timing: EventTiming & { timezone: string | null }; firstDate: string } | { error: string } {
  if (kind === "all-day") {
    const noSuchDate = { error: "Choose a valid date for the all-day event." };
    const noSuchLastDay = { error: "Choose a valid last day for the all-day event." };
    if (!isCalendarDate(date)) return noSuchDate;
    if (!isCalendarDate(lastDate)) return noSuchLastDay;
    if (dayOf(lastDate) < dayOf(date)) return { error: "The last day cannot be before the first day." };
    // The date after the last one a calendar date can be written for cannot be stored as an end.
    const endsAt = exclusiveEndDate(lastDate);
    if (!isCalendarDate(endsAt)) return lastDate === date ? noSuchDate : noSuchLastDay;
    const repeating = recurrence ? recurrenceFromFields(recurrence, date, undefined) : {};
    if ("error" in repeating) return repeating;
    // An all-day series occupies a single date (ADR-0012).
    if (repeating.rule && lastDate !== date) {
      return { error: "An all-day event that repeats is on a single day. Set the last day to the first day, or choose Does not repeat." };
    }
    return {
      timing: { kind, startsAt: date, endsAt, timezone: null, ...(repeating.rule ? { recurrence: repeating.rule } : {}) },
      firstDate: date,
    };
  }
  const filled = filledFrom && supportsEventTimezone(timezone) ? eventTimingFields({ kind, ...filledFrom }, timezone) : undefined;
  const startsAt = filledFrom && start === filled?.startsAt ? filledFrom.startsAt : instantOf(start, timezone);
  const endsAt = filledFrom && end === filled?.endsAt ? filledFrom.endsAt : instantOf(end, timezone);
  if (!startsAt || !endsAt || !isCalendarDate(startsAt.slice(0, 10)) || !isCalendarDate(endsAt.slice(0, 10))) {
    return { error: noSuchStartOrEnd };
  }
  if (Date.parse(endsAt) <= Date.parse(startsAt)) return { error: "The end must be after the start." };
  const householdDate = calendarDateFormat(householdTimezone);
  const first = householdDate.format(new Date(startsAt));
  if (!isCalendarDate(first) || !isCalendarDate(householdDate.format(lastMoment(endsAt)))) {
    return { error: "Choose a time within the household calendar's date range." };
  }
  // The start the form holds is written in the event timezone, so its date is the first occurrence's own.
  const repeating = recurrence ? recurrenceFromFields(recurrence, start.slice(0, 10), Date.parse(endsAt) - Date.parse(startsAt)) : {};
  if ("error" in repeating) return repeating;
  return {
    timing: { kind, startsAt, endsAt, timezone, ...(repeating.rule ? { recurrence: repeating.rule } : {}) },
    firstDate: first,
  };
}

function localTime(instant: string, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  return formatter.format(new Date(instant)).replace(" ", "T");
}

/**
 * What an event editor's form holds for a stored timing. A timed event's clock times are in the event timezone
 * given, and its first and last day are the dates of its start and of its last moment there, for a form that is
 * switched to an all-day event. An all-day event's last day is the last date it occupies, and its clock times are
 * an hour on its first day, for a form that is switched to a timed event.
 */
export function eventTimingFields({ kind, startsAt, endsAt }: EventTiming, eventTimezone: string) {
  if (kind === "all-day") {
    const lastDate = lastMoment(endsAt).toISOString().slice(0, 10);
    return { date: startsAt, lastDate, startsAt: `${startsAt}T09:00`, endsAt: `${startsAt}T10:00` };
  }
  const start = localTime(startsAt, eventTimezone);
  const lastDate = localTime(lastMoment(endsAt).toISOString(), eventTimezone).slice(0, 10);
  return { date: start.slice(0, 10), lastDate, startsAt: start, endsAt: localTime(endsAt, eventTimezone) };
}
