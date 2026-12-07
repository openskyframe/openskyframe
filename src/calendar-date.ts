import { calendarMonthPattern } from "./browser/calendar-month.ts";

export { calendarMonthPattern };
const datePattern = /^[1-9]\d{3}-\d{2}-\d{2}$/;
const localTimePattern = /^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const hour = 60 * 60 * 1000;

export function calendarDateFormat(timeZone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
}

export function eventLocalDateTime(instant: string, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  return formatter.format(new Date(instant)).replace(" ", "T");
}

export function isCalendarMonth(value: string | null): value is string {
  return value !== null && calendarMonthPattern.test(value);
}

export function calendarMonth(value: string | null, today: string) {
  return isCalendarMonth(value) ? value : today.slice(0, 7);
}

export function isCalendarDate(value: string) {
  if (!datePattern.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function nextCalendarDate(value: string) {
  const date = new Date(value);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().split("T")[0];
}

export function timedEventRange(start: string, end: string, timeZone: string) {
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const localTime = (instant: number) => formatter.format(instant).replace(" ", "T");

  function resolve(value: string) {
    if (!localTimePattern.test(value)) return undefined;
    const expected = value + ":00";
    const guess = Date.parse(expected + "Z");
    if (!Number.isFinite(guess)) return undefined;
    // Try the UTC offsets on either side of the requested local time. A gap has no match.
    // An ambiguous local time resolves to its first occurrence.
    const matches = [-36, 0, 36].flatMap((delta) => {
      const probe = guess + delta * hour;
      const offset = Date.parse(localTime(probe) + "Z") - probe;
      const candidate = guess - offset;
      return Number.isFinite(candidate) && localTime(candidate) === expected ? [candidate] : [];
    });
    return matches.length ? new Date(Math.min(...matches)).toISOString() : undefined;
  }

  return { startsAt: resolve(start), endsAt: resolve(end) };
}
