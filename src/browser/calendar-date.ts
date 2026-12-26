// Calendar dates and the whole days they are counted in. Shared with the server through src/calendar-date.ts, so
// the wall display moves and accepts only the dates the server accepts. Browser source (ADR-0013).

const calendarDatePattern = /^[1-9]\d{3}-\d{2}-\d{2}$/;
export const millisecondsInADay = 24 * 60 * 60 * 1000;

/** Whether a value is a calendar date as an address or a form writes one: YYYY-MM-DD, on a day that exists. */
export function isCalendarDate(value: string) {
  if (!calendarDatePattern.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Written as text, a date keeps its order only while its year has four digits, and a household date can fall
// outside the years 1000 to 9999, so dates are counted as whole days when they are compared or stepped through.
/** The day count of a calendar date written as an all-day event stores it. */
export function dayOf(date: string) {
  return Math.floor(Date.parse(date) / millisecondsInADay);
}

/** The calendar date of a day count. */
export function dateOf(dayCount: number) {
  return new Date(dayCount * millisecondsInADay).toISOString().slice(0, 10);
}
