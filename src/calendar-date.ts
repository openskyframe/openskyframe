import { dayOf } from "./browser/calendar-date.ts";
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

const monthAndDay = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** The first and last day counts of the dates a wall display can show: those of the years 1000 to 9999. */
export const firstShownDay = dayOf("1000-01-01");
export const lastShownDay = dayOf("9999-12-31");

const withWeekday = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
const withWeekdayAndYear = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** A calendar date (YYYY-MM-DD) with its weekday, as the calendar views head and name a date: "Tuesday, June 8". */
export function dateWithWeekday(date: string) {
  return withWeekday.format(new Date(date));
}

/** A calendar date with its weekday and its year, as the day view is headed: "Tuesday, June 8, 2027". */
export function dateWithWeekdayAndYear(date: string) {
  return withWeekdayAndYear.format(new Date(date));
}

/**
 * A run of calendar dates (YYYY-MM-DD, the last no earlier than the first) in words: "June 1 – 28, 2027",
 * "June 20 – July 17, 2027", "December 20, 2027 – January 16, 2028". Both months, or both years, are named only
 * when they differ.
 */
export function dateRangeText(firstDate: string, lastDate: string) {
  const [first, last] = [new Date(firstDate), new Date(lastDate)];
  const [firstYear, lastYear] = [firstDate.slice(0, 4), lastDate.slice(0, 4)];
  if (firstYear !== lastYear) return `${monthAndDay.format(first)}, ${firstYear} – ${monthAndDay.format(last)}, ${lastYear}`;
  if (firstDate === lastDate) return `${monthAndDay.format(first)}, ${firstYear}`;
  const end = firstDate.slice(0, 7) === lastDate.slice(0, 7) ? String(last.getUTCDate()) : monthAndDay.format(last);
  return `${monthAndDay.format(first)} – ${end}, ${firstYear}`;
}

// The shorter forms of the calendar views' headings, which a toolbar too narrow for the full heading shows instead
// (toolbar-heading.ts), each naming the same dates: months and weekdays short, then the dates in figures.
const monthShortAndYear = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const monthShortAndDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const withShortWeekdayAndYear = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** A month (YYYY-MM) short, as a month view's heading is when the full one does not fit: "Sep 2027". */
export function shortMonthText(month: string) {
  return monthShortAndYear.format(new Date(`${month}-01`));
}

/** A calendar date with its weekday and month short: "Wed, Sep 29, 2027". */
export function shortDateWithWeekdayAndYear(date: string) {
  return withShortWeekdayAndYear.format(new Date(date));
}

/** A calendar date in figures, month first, its year in two: "9/29/27". */
export function numericDate(date: string) {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}/${date.slice(2, 4)}`;
}

/** A run of dates as dateRangeText writes it, with the months short: "Sep 26 – Oct 2, 2027". */
export function shortDateRangeText(firstDate: string, lastDate: string) {
  const [first, last] = [new Date(firstDate), new Date(lastDate)];
  const [firstYear, lastYear] = [firstDate.slice(0, 4), lastDate.slice(0, 4)];
  if (firstYear !== lastYear) return `${monthShortAndDay.format(first)}, ${firstYear} – ${monthShortAndDay.format(last)}, ${lastYear}`;
  if (firstDate === lastDate) return `${monthShortAndDay.format(first)}, ${firstYear}`;
  const end = firstDate.slice(0, 7) === lastDate.slice(0, 7) ? String(last.getUTCDate()) : monthShortAndDay.format(last);
  return `${monthShortAndDay.format(first)} – ${end}, ${firstYear}`;
}

/** A run of dates in figures, its year written once when both dates share it: "9/26 – 10/2/27", "12/15/27 – 1/11/28". */
export function numericDateRangeText(firstDate: string, lastDate: string) {
  if (firstDate === lastDate) return numericDate(firstDate);
  const monthAndDayOf = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
  return firstDate.slice(0, 4) === lastDate.slice(0, 4)
    ? `${monthAndDayOf(firstDate)} – ${numericDate(lastDate)}`
    : `${numericDate(firstDate)} – ${numericDate(lastDate)}`;
}
