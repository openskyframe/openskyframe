// What a calendar view's heading says: the dates its view shows, and its shorter forms naming the same dates, each with
// the width it needs (toolbar-heading.ts). Browser source (ADR-0013): the server writes the heading of a page with it,
// and a page that shows the calendar of a snapshot reply, which names its view and its full heading, writes that
// heading as the server would.
import { dateOf, dayOf } from "./calendar-date.ts";
import { mostHeadingNeeds, weekLimits } from "./wall-markup.ts";
import type { CalendarViewAddress } from "./wall-addresses.ts";

/** The first and last day counts of the dates a wall display can show: those of the years 1000 to 9999. */
export const firstShownDay = dayOf("1000-01-01");
export const lastShownDay = dayOf("9999-12-31");

/** The number of household dates an agenda lists, and by which Previous and Next move it. */
export const agendaLength = 28;

/**
 * The first date of the week that contains a date: its Sunday. The one place a calendar view says which day a week
 * starts on, so that the rows of the month view and the week view start on the same day. The date returned can lie
 * before the year 1000.
 */
export function firstDateOfWeek(date: string) {
  return dateOf(dayOf(date) - new Date(date).getUTCDay());
}

/** The first and last household dates (YYYY-MM-DD) of a view's period. */
export type ShownDates = { firstDate: string; lastDate: string };

/** The dates a calendar view shows: its month, its week from Sunday, its date, or 28 dates from it, cut to the dates a wall display can show. */
export function shownDates({ kind, date }: CalendarViewAddress): ShownDates {
  if (kind === "day") return { firstDate: date, lastDate: date };
  if (kind === "agenda") return { firstDate: date, lastDate: dateOf(Math.min(dayOf(date) + agendaLength - 1, lastShownDay)) };
  if (kind === "week") {
    const sunday = dayOf(firstDateOfWeek(date));
    return { firstDate: dateOf(Math.max(sunday, firstShownDay)), lastDate: dateOf(Math.min(sunday + weekLimits.daysInAWeek - 1, lastShownDay)) };
  }
  const lastDay = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  return { firstDate: `${date.slice(0, 7)}-01`, lastDate: lastDay.toISOString().slice(0, 10) };
}

// The shorter forms: months and weekdays short, then the dates in figures.
const monthShortAndYear = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const monthShortAndDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const withShortWeekdayAndYear = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** A month (YYYY-MM) short, as a month view's heading is when the full one does not fit: "Sep 2027". */
function shortMonthText(month: string) {
  return monthShortAndYear.format(new Date(`${month}-01`));
}

/** A calendar date with its weekday and month short: "Wed, Sep 29, 2027". */
function shortDateWithWeekdayAndYear(date: string) {
  return withShortWeekdayAndYear.format(new Date(date));
}

/** A calendar date in figures, month first, its year in two: "9/29/27". */
function numericDate(date: string) {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}/${date.slice(2, 4)}`;
}

/** A run of dates as dateRangeText writes it, with the months short: "Sep 26 – Oct 2, 2027". */
function shortDateRangeText(firstDate: string, lastDate: string) {
  const [first, last] = [new Date(firstDate), new Date(lastDate)];
  const [firstYear, lastYear] = [firstDate.slice(0, 4), lastDate.slice(0, 4)];
  if (firstYear !== lastYear) return `${monthShortAndDay.format(first)}, ${firstYear} – ${monthShortAndDay.format(last)}, ${lastYear}`;
  if (firstDate === lastDate) return `${monthShortAndDay.format(first)}, ${firstYear}`;
  const end = firstDate.slice(0, 7) === lastDate.slice(0, 7) ? String(last.getUTCDate()) : monthShortAndDay.format(last);
  return `${monthShortAndDay.format(first)} – ${end}, ${firstYear}`;
}

/** A run of dates in figures, its year written once when both dates share it: "9/26 – 10/2/27", "12/15/27 – 1/11/28". */
function numericDateRangeText(firstDate: string, lastDate: string) {
  if (firstDate === lastDate) return numericDate(firstDate);
  const monthAndDayOf = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
  return firstDate.slice(0, 4) === lastDate.slice(0, 4)
    ? `${monthAndDayOf(firstDate)} – ${numericDate(lastDate)}`
    : `${numericDate(firstDate)} – ${numericDate(lastDate)}`;
}

/**
 * The shorter forms of a view's heading, longest first, which its toolbar shows where the full heading does not fit:
 * "Sep 2027" for a month, "Sep 26 – Oct 2, 2027" then "9/26 – 10/2/27" for a week.
 */
export function shorterHeadings(kind: CalendarViewAddress["kind"], { firstDate, lastDate }: ShownDates): readonly [string] | readonly [string, string] {
  if (kind === "month") return [shortMonthText(firstDate.slice(0, 7))];
  if (kind === "day") return [shortDateWithWeekdayAndYear(firstDate), numericDate(firstDate)];
  return [shortDateRangeText(firstDate, lastDate), numericDateRangeText(firstDate, lastDate)];
}

// How wide each character a heading writes is drawn in bold, in ems: the widest of DejaVu Sans, Liberation Sans, Noto
// Sans and Cantarell, as Firefox drew them at 1000 px, rounded up. A heading's width is taken as the sum of its
// characters', without its kerning or its slightly negative letter spacing, so it errs wide: a form is shown only
// where it fits with every one of those fonts. A character not listed is taken as wider than any listed.
const characterWidths: Readonly<Record<string, number>> = {
  "0": 0.696, "1": 0.696, "2": 0.696, "3": 0.696, "4": 0.696, "5": 0.696, "6": 0.696, "7": 0.696, "8": 0.696, "9": 0.696,
  "A": 0.774, "B": 0.763, "C": 0.734, "D": 0.831, "E": 0.684, "F": 0.684, "G": 0.821, "H": 0.837, "I": 0.39, "J": 0.557,
  "K": 0.778, "L": 0.667, "M": 0.996, "N": 0.837, "O": 0.851, "P": 0.733, "Q": 0.851, "R": 0.771, "S": 0.68, "T": 0.703,
  "U": 0.813, "V": 0.774, "W": 1.104, "X": 0.771, "Y": 0.725, "Z": 0.726, "a": 0.675, "b": 0.716, "c": 0.593, "d": 0.716,
  "e": 0.679, "f": 0.406, "g": 0.716, "h": 0.712, "i": 0.343, "j": 0.343, "k": 0.666, "l": 0.343, "m": 1.042, "n": 0.712,
  "o": 0.688, "p": 0.716, "q": 0.716, "r": 0.494, "s": 0.596, "t": 0.479, "u": 0.712, "v": 0.652, "w": 0.924, "x": 0.646,
  "y": 0.652, "z": 0.583, " ": 0.349, ",": 0.38, "–": 0.557, "/": 0.415, ".": 0.38,
};
const unlistedWidth = 1.2;

/** The width a heading form needs, in half ems of its type size, rounded up and at most mostHeadingNeeds. */
export function headingNeeds(form: string) {
  const ems = [...form].reduce((sum, character) => sum + (characterWidths[character] ?? unlistedWidth), 0);
  return Math.min(mostHeadingNeeds, Math.ceil(ems * 2));
}
