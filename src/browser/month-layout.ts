// How the stylesheet lays out a date of the month view, in numbers: for a month that is not on the page, as the picture
// of it that a screensaver paints (month-painting.ts), and the reply that a picture under way is given. What a week then
// holds is found as the page finds it (text-size-fit.ts).
// Browser source (ADR-0013). Calculation alone.
import { fitWeeks } from "./text-size-fit.ts";
import type { CalendarPlace } from "./screensaver.ts";

/** The month view's sizes in CSS px, as the stylesheet has them: touch, a date's padding, the gap under its number and between its lines, and the least height of the weeks. */
export const monthSizes = { touch: 48, padding: 8, gap: 4, border: 1, leastWeek: 132 } as const;
/** In rem, the least width of a month at which "+N more" stands beside the date's number (design-tokens.ts, monthMoreBesideNumber). */
export const moreBesideNumberFrom = 80;

/** The width of the calendar, the height its weeks share, and the size of its text, in CSS px. */
export type MonthRoom = { width: number; weeks: number; rem: number };
/** How many entries a date draws, and how many its "+N more" counts. */
export type DrawnDate = { entries: number; more: number };
/** The same with the entries of the date's meals, where the page shows those under its events: a picture draws none. */
export type DateOnPage = DrawnDate & { meals?: readonly string[] };

/** The height of an entry, and of "+N more": one line, touch tall at the least. */
export function monthLine(rem: number) {
  return Math.max(monthSizes.touch, 1.25 * 1.0625 * rem);
}

export function moreStandsBesideNumber({ width, rem }: Pick<MonthRoom, "width" | "rem">) {
  return width >= moreBesideNumberFrom * rem;
}

/** How much of its letters' size a letter is wide: a guess, for words that no page has laid out. */
const letterWidth = 0.55;

/** About how tall a date's meals are: under a line of their own, each the name of its slot over as many lines as its words take. */
function heightOfMeals(meals: readonly string[], { width, rem }: Pick<MonthRoom, "width" | "rem">) {
  if (meals.length === 0) return 0;
  const { touch, padding, gap, border } = monthSizes;
  const room = (width - 2 * border) / 7 - border - 4 * padding;
  const lines = (words: string) => Math.ceil([...words].length * letterWidth * 1.0625 * rem / room);
  const height = meals.reduce((sum, words) => sum + Math.max(touch, 2 * gap + 1.25 * (rem + lines(words) * 1.0625 * rem)), 0);
  return padding + border + gap + height + (meals.length - 1) * gap;
}

/** How tall a week must be for a date that draws so much. */
export function heightOfDate({ entries, more, meals = [] }: DateOnPage, size: Pick<MonthRoom, "width" | "rem">) {
  const { touch, padding, gap } = monthSizes;
  const lines = entries + (more > 0 && !moreStandsBesideNumber(size) ? 1 : 0);
  return padding + touch + lines * (gap + monthLine(size.rem)) + heightOfMeals(meals, size) + padding;
}

/**
 * The height of each week of a month in the room for them, and what each of its dates draws of the entries it has, any
 * others being counted already. Undefined where the month is drawn as the server wrote it, and scrolls.
 */
export function monthLayout(dates: readonly DateOnPage[], weeks: number, room: MonthRoom): { week: number; dates: DrawnDate[] } | undefined {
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

/** The same for a month where the page has it. Undefined, too, where the page says that it draws the month as written. */
export function layoutOnPage(dates: readonly DateOnPage[], { rem, calendar: { y, width, bottom, leastWeek } }: CalendarPlace) {
  if (leastWeek !== undefined) return undefined;
  return monthLayout(dates, dates.length / 7, { width, rem, weeks: bottom - y - 2 * monthSizes.border - headingsHeight });
}
