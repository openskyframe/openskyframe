import { calendarMonthPattern } from "./browser/calendar-month.ts";

export { calendarMonthPattern };

export function calendarDateFormat(timeZone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
}

export function isCalendarMonth(value: string | null): value is string {
  return value !== null && calendarMonthPattern.test(value);
}

export function calendarMonth(value: string | null, today: string) {
  return isCalendarMonth(value) ? value : today.slice(0, 7);
}
