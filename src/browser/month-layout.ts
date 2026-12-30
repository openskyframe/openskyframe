// How the stylesheet lays out a date of the month view, in numbers: for a picture of the month in a room of its own, as
// the still calendar's (still-calendar.ts). The picture that covers the page has the places that the page measured
// (CalendarPlace). What a week holds is found as the page finds it (text-size-fit.ts), of the entries the page draws.
// Browser source (ADR-0013). Calculation alone.
import { fitWeeks, monthDateSizes } from "./text-size-fit.ts";
import type { CalendarPlace } from "./screensaver.ts";

/** The month view's sizes in CSS px, as the stylesheet has them: touch, a date's padding, the gap under its number and between its lines, and the least height of the weeks. */
export const monthSizes = { ...monthDateSizes, leastWeek: 132 } as const;
/** In rem, the least width of a month at which "+N more" stands beside the date's number (design-tokens.ts, monthMoreBesideNumber). */
export const moreBesideNumberFrom = 80;

/**
 * The width of the calendar, the height its weeks share, and the size of its text, in CSS px. `entries` is how far below
 * a date's top its first line is, and `more` how tall its "+N more", where the page has measured them: both grow with
 * the text.
 */
export type MonthRoom = { width: number; weeks: number; rem: number; entries?: number; more?: number };
/** How many entries a date draws, and how many its "+N more" counts. */
export type DrawnDate = { entries: number; more: number };

/** The height of an entry, and of "+N more": one line, touch tall at the least. */
export function monthLine(rem: number) {
  return Math.max(monthSizes.touch, 1.25 * 1.0625 * rem);
}

/** The height of a date's number, and its least width: touch at the least, and its figures' line where that is taller. */
export function numberHeight(rem: number) {
  return Math.max(monthSizes.touch, 1.75 * rem);
}

/** The room on each side of a date's figures, for the round ends of today's fill. */
export function besideFigures(rem: number) {
  return Math.max(monthSizes.padding, 0.375 * rem);
}

export function moreStandsBesideNumber({ width, rem }: Pick<MonthRoom, "width" | "rem">) {
  return width >= moreBesideNumberFrom * rem;
}

/** How far below a date's top its first line is. */
export function entriesFrom({ entries, rem }: Pick<MonthRoom, "entries" | "rem">) {
  return entries ?? monthSizes.padding + numberHeight(rem) + monthSizes.gap;
}

/** How tall a week must be for a date that draws so much. */
export function heightOfDate({ entries, more }: DrawnDate, size: Omit<MonthRoom, "weeks">) {
  const { padding, gap } = monthSizes;
  const line = monthLine(size.rem);
  const counted = more > 0 && !moreStandsBesideNumber(size) ? gap + Math.max(line, size.more ?? 0) : 0;
  return entriesFrom(size) - gap + entries * (gap + line) + counted + padding;
}

/**
 * The height of each week of a month in the room for them, and what each of its dates draws of the entries it has, any
 * others being counted already. Undefined where the month is drawn as the server wrote it, and scrolls.
 */
export function monthLayout(dates: readonly DrawnDate[], weeks: number, room: MonthRoom): { week: number; dates: DrawnDate[] } | undefined {
  const drawn = dates.map(({ entries, more }) => ({ entries, more }));
  const week = fitWeeks({
    room: room.weeks, weeks, counts: dates.map(({ entries }) => entries),
    draw: (at, entries) => { drawn[at] = { entries, more: dates[at].more + dates[at].entries - entries }; },
    needs: (at) => heightOfDate({ ...dates[at], ...drawn[at] }, room),
  });
  return week === undefined ? undefined : { week, dates: drawn };
}

/** The height of a month's weekday headings, with the line under them. */
export const headingsHeight = monthSizes.touch + monthSizes.border;

/** The same for a month as wide as the calendar's place and down to its foot. */
export function layoutInPlace(dates: readonly DrawnDate[], { rem, calendar: { y, width, bottom, entries, more = [] } }: CalendarPlace) {
  return monthLayout(dates, dates.length / 7, { width, rem, entries, more: Math.max(0, ...more), weeks: bottom - y - 2 * monthSizes.border - headingsHeight });
}
