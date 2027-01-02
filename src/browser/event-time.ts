// The times and days an event form holds, and what a step, a length or half of the day makes of them. A time is text as
// the form sends it, YYYY-MM-DDTHH:mm, a time of day in the event's timezone. It is counted as if every day had 24 hours
// and never converted, so no timezone moves it, and one that the clock change skips can be chosen: the server says so.
// Browser source (ADR-0013).

import { dateOf, dayOf, isCalendarDate } from "./calendar-date.ts";

/** The kind of clock the household reads: with AM and PM, or from 00 to 23. There is no setting for it yet. */
export type HouseholdClock = 12 | 24;
export const householdClock: HouseholdClock = 12;

const minutesOfADay = 24 * 60;
const minuteStep = 5;
const dayAndTime = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;

/** The lengths an event's end can be set by, in minutes, and what each says. */
export const eventLengths = [
  { minutes: 15, says: "15 min" }, { minutes: 30, says: "30 min" }, { minutes: 45, says: "45 min" }, { minutes: 60, says: "1 hour" },
  { minutes: 90, says: "1½ hours" }, { minutes: 120, says: "2 hours" }, { minutes: 180, says: "3 hours" },
];

/** The length a new event opens with, in minutes. */
const usualLength = 60;

/** A time's calendar date and its minutes since midnight, or undefined for text that is no time. */
function partsOf(value: string) {
  const [, date, hour, minute] = dayAndTime.exec(value) ?? [];
  return date !== undefined && isCalendarDate(date) ? { date, minutes: Number(hour) * 60 + Number(minute) } : undefined;
}

const twoDigits = (number: number) => String(number).padStart(2, "0");
const onDay = (date: string, minutes: number) => `${date}T${twoDigits(Math.floor(minutes / 60))}:${twoDigits(minutes % 60)}`;

export function isLocalTime(value: string) {
  return partsOf(value) !== undefined;
}

/** The time with its clock changed by `change`, on the same day: what passes midnight comes round to the day's other end. */
function withMinutes(value: string, change: (minutes: number) => number) {
  const parts = partsOf(value);
  return parts ? onDay(parts.date, (change(parts.minutes) + minutesOfADay) % minutesOfADay) : value;
}

export function stepHour(value: string, by: 1 | -1) {
  return withMinutes(value, (minutes) => minutes + by * 60);
}

/** The next or the last multiple of 5 minutes: from 10:07 that is 10:10 or 10:05. */
export function stepMinutes(value: string, by: 1 | -1) {
  return withMinutes(value, (minutes) => (by === 1 ? Math.floor(minutes / minuteStep) + 1 : Math.ceil(minutes / minuteStep) - 1) * minuteStep);
}

export function withHalf(value: string, half: "AM" | "PM") {
  return withMinutes(value, (minutes) => minutes % (minutesOfADay / 2) + (half === "PM" ? minutesOfADay / 2 : 0));
}

/** The date so many days on, or the same date when the server would not accept that one. */
export function stepDay(date: string, by: number) {
  const stepped = dateOf(dayOf(date) + by);
  return isCalendarDate(stepped) ? stepped : date;
}

/** The time so many minutes after another, or undefined when there is none the server would accept. */
export function localTimeAfter(value: string, minutes: number) {
  const parts = partsOf(value);
  if (!parts) return undefined;
  const after = parts.minutes + minutes;
  const date = dateOf(dayOf(parts.date) + Math.floor(after / minutesOfADay));
  return isCalendarDate(date) ? onDay(date, (after % minutesOfADay + minutesOfADay) % minutesOfADay) : undefined;
}

/** How many minutes one time is after another, below 0 when it is before it, or undefined when either is no time. */
export function minutesBetween(starts: string, ends: string) {
  const [from, to] = [partsOf(starts), partsOf(ends)];
  return from && to ? (dayOf(to.date) - dayOf(from.date)) * minutesOfADay + to.minutes - from.minutes : undefined;
}

/** The one of the lengths that an event with these times has, if any. */
export function fittingLength(starts: string, ends: string) {
  const length = minutesBetween(starts, ends);
  return eventLengths.find(({ minutes }) => minutes === length);
}

/** What a time shows: its hour, its minutes and, on a clock of 12 hours, the half of the day. */
export function shownTime(value: string, clock: HouseholdClock) {
  const minutes = partsOf(value)?.minutes ?? 0;
  const hour = Math.floor(minutes / 60);
  return {
    hour: clock === 24 ? twoDigits(hour) : String(hour % 12 || 12), minutes: twoDigits(minutes % 60),
    half: clock === 24 ? undefined : hour < 12 ? "AM" as const : "PM" as const,
  };
}

export function saidTime(value: string, clock: HouseholdClock) {
  const { hour, minutes, half } = shownTime(value, clock);
  return `${hour}:${minutes}${half ? ` ${half}` : ""}`;
}

const shortDay = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** A calendar date as a button shows it. */
export function saidDay(date: string) {
  return shortDay.format(new Date(date));
}

export type TimedEventTimes = {
  /** The "Start" field. Its value is a time, or something else while a person is changing it. */
  startsAt: { value: string; defaultValue: string; addEventListener(type: "change" | "input", listener: () => void): void };
  endsAt: { value: string; defaultValue: string };
  /** Calls the listener each time the page is shown, including when the browser restores it with its fields filled. */
  whenPageShown(listener: () => void): void;
};

/**
 * Moves a timed event's end with its start, so that the event keeps its length. An end that is not after the start stays.
 * A form shown with no start, as a draft can hold, has no length to keep: the start it is given comes with the length that
 * the server rendered, or else with the usual one.
 */
export function keepEventLength({ startsAt, endsAt, whenPageShown }: TimedEventTimes) {
  // The start the end was last measured from. One that is emptied or half typed meanwhile does not replace it.
  let knownStart = startsAt.value;
  function readStart() {
    knownStart = startsAt.value;
  }

  function renderedLength() {
    const length = minutesBetween(startsAt.defaultValue, endsAt.defaultValue);
    return length !== undefined && length > 0 ? length : usualLength;
  }

  function moveEnd() {
    const length = isLocalTime(knownStart) ? minutesBetween(knownStart, endsAt.value) : renderedLength();
    if (!isLocalTime(startsAt.value)) return;
    knownStart = startsAt.value;
    if (length !== undefined && length > 0) endsAt.value = localTimeAfter(startsAt.value, length) ?? endsAt.value;
  }

  // Hearing of a change by the second of the two events moves nothing: the start is then where it was last read.
  startsAt.addEventListener("change", moveEnd);
  startsAt.addEventListener("input", moveEnd);
  whenPageShown(readStart);
}
