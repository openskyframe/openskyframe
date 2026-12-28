// What the wall page does when its text, its font or the space around it changes sizes that the stylesheet alone
// cannot follow: it keeps what is scrolled to clear of the toolbar and the navigation bar that float over it, it
// shows a clock's time alone when its widget cannot hold the time and the date together, it gives the week view's
// row of date headings the height its tallest heading needs, it fits the month view's weeks into the calendar, and it
// hides the top and bottom regions where a navigation bar that wraps onto more rows leaves the calendar less than its
// least height.
// Browser source (ADR-0013). The page behaviours (wall-page-behaviours.ts) hand each of these its part of the page.
import { writtenEntries } from "./wall-markup.ts";

type Measured = { getBoundingClientRect(): { height: number } };
type Styled = { style: { setProperty(name: string, value: string): void } };
type Overflowing = { scrollHeight: number; clientHeight: number };
type Marked = { setAttribute(name: string, value: string): void };
type Placed = { getBoundingClientRect(): { top: number; bottom: number } };
type Hideable = Placed & { hidden: boolean };

/**
 * Gives the page the height of a bar that floats over what it scrolls, the calendar's toolbar or the navigation bar, in
 * a custom property now and each time the bar's size changes, so that what is scrolled to stops clear of the bar rather
 * than under it.
 */
export function keepBarClear({ bar, page, property, whenResized }: {
  bar: Measured;
  page: Styled;
  property: string;
  whenResized: (action: () => void) => void;
}) {
  function measure() {
    page.style.setProperty(property, `${bar.getBoundingClientRect().height}px`);
  }
  measure();
  whenResized(measure);
}

/**
 * Marks the frame as having its top and bottom regions shown while the window holds them, the navigation bar at the
 * height it is drawn and what `room` gives, and as having them hidden while it does not, now and each time the bar
 * changes size or the window does. The stylesheet's own rule for a short screen counts the bar in its one row, before
 * any script runs; this counts the rows it wraps onto in a narrow window, or with larger text. Returns what fits them
 * again, for a page that is given other regions.
 */
export function keepEndRegionsInRoom({ frame, bar, viewport, room, attribute, whenResized }: {
  frame: Marked;
  bar: Measured;
  /** The window's height. */
  viewport: () => number;
  /**
   * The height the window must have besides the navigation bar for the regions to be shown: the frame's margins, the
   * calendar's least height and the gap above the bar, and each top or bottom region that is on and its gap. Undefined
   * while neither is on.
   */
  room: () => number | undefined;
  attribute: string;
  whenResized: (action: () => void) => void;
}) {
  function fit() {
    const needed = room();
    if (needed === undefined) return;
    frame.setAttribute(attribute, viewport() < needed + bar.getBoundingClientRect().height ? "hidden" : "shown");
  }
  fit();
  whenResized(fit);
  return fit;
}

/**
 * Gives the week view the height its tallest date heading needs in a custom property, now and each time a heading
 * changes size: the heading's content, which is its link on a live page and its date on the disconnected one, with
 * room for a focus outline about it. The stylesheet takes the larger of this and the row's least height, so the row
 * grows only when a date takes three lines, and the lanes and timed regions under the row move down with it.
 */
export function keepWeekHeadingsWhole({ headings, week, property, outline, whenResized }: {
  headings: Measured[];
  week: Styled;
  property: string;
  /** The room a focus outline takes on each side of what it surrounds: its width and its offset. */
  outline: number;
  whenResized: (action: () => void) => void;
}) {
  function measure() {
    const tallest = Math.max(0, ...headings.map((heading) => heading.getBoundingClientRect().height));
    week.style.setProperty(property, `${Math.round((tallest + 2 * outline) * 100) / 100}px`);
  }
  measure();
  whenResized(measure);
}

/**
 * Marks a running clock as showing its time and date when its widget holds both, and otherwise its time alone, now
 * and each time the widget or the clock's time changes size. The date stays in the clock's name.
 */
export function fitClock({ clock, widget, attribute, whenResized }: {
  clock: Marked;
  widget: Overflowing;
  attribute: string;
  whenResized: (action: () => void) => void;
}) {
  function fit() {
    clock.setAttribute(attribute, "time-and-date");
    if (widget.scrollHeight > widget.clientHeight) clock.setAttribute(attribute, "time");
  }
  fit();
  whenResized(fit);
}

/** A date of the month view, as its week is fitted to the calendar. */
export type MonthDate = {
  /** The date's cell, and its number, the first thing in it, as far below its top as its foot needs room under it. */
  cell: Placed;
  number: Placed;
  /** The lists in its cell: its entries', and its meals' when the meal overlay is shown. */
  lists: Hideable[];
  /** Its entries in order, each one line. */
  entries: Hideable[];
  /** Its "+N more", which a date with an entry has. */
  more: Hideable | null;
  /** Writes how many entries its "+N more" counts, in its words and its name. */
  count(entries: number): void;
};

/**
 * Has each date of a month draw as many of its first entries as its week holds, each week having an equal share of the
 * room, and gives the height of a week. The page and the picture of it that a screensaver paints both go by this: `draw`
 * has a date draw so many entries, and "+N more" for the rest, and `needs` says how tall a week it then needs. Undefined
 * where a week cannot hold even what a date draws without any entry.
 */
export function fitWeeks({ room, weeks, counts, draw, needs }: {
  room: number;
  weeks: number;
  /** How many entries each date has. */
  counts: readonly number[];
  draw(date: number, entries: number): void;
  needs(date: number): number;
}) {
  const share = Math.floor(room / weeks * 100) / 100;
  const drawn = [...counts];
  drawn.forEach((entries, at) => draw(at, entries));
  // Each round measures every date that draws too much at once, so that the page is laid out once a round, and
  // takes one more entry from each of them.
  for (let crowded = drawn.map((_, at) => at); crowded.length;) {
    crowded = crowded.filter((at) => drawn[at] > 0 && needs(at) > share);
    for (const at of crowded) draw(at, drawn[at] -= 1);
  }
  return drawn.some((_, at) => needs(at) > share) ? undefined : share;
}

/**
 * Fits the month view's weeks to the calendar, now and each time it changes size: each week is an equal share of the
 * room under the weekday headings, which `room` measures while every date shows its number alone, and each date
 * draws as many of its first entries as its share holds, then "+N more" for the rest, wherever the stylesheet puts it.
 * A date's entries are drawn in full or not at all, at the size they have. Where a share cannot hold even a
 * date's number and its "+N more", as in a window much lower than the wall display's screen, or a date's meals, the
 * month is drawn as the server wrote it, with the weeks' least height, and scrolls.
 */
export function fitMonthWeeks({ calendar, weeks, dates, room, property, whenResized }: {
  calendar: Styled;
  weeks: number;
  dates: MonthDate[];
  room: () => number;
  property: string;
  whenResized: (action: () => void) => void;
}) {
  function draw({ entries, more, count }: MonthDate, drawn: number) {
    entries.forEach((entry, index) => { entry.hidden = index >= drawn; });
    if (!more) return;
    more.hidden = drawn === entries.length;
    count(entries.length - drawn);
  }
  /** How far below its cell's top a date's content needs, with room under it as above its number. */
  function needs({ cell, number, lists, more }: MonthDate) {
    const top = cell.getBoundingClientRect().top;
    const shown = [number, ...lists, ...more && !more.hidden ? [more] : []];
    return Math.max(...shown.map((part) => part.getBoundingClientRect().bottom)) + number.getBoundingClientRect().top - 2 * top;
  }
  function fit() {
    calendar.style.setProperty(property, "0px");
    for (const { lists } of dates) for (const list of lists) list.hidden = true;
    const height = room();
    for (const { lists } of dates) for (const list of lists) list.hidden = false;
    const week = fitWeeks({
      room: height, weeks, counts: dates.map(({ entries }) => entries.length),
      draw: (at, drawn) => draw(dates[at], drawn), needs: (at) => needs(dates[at]),
    });
    if (week === undefined) drawMonthAsWritten(dates);
    calendar.style.setProperty(property, week === undefined ? "" : `${week}px`);
  }
  fit();
  whenResized(fit);
}

/**
 * Draws each date of a month as the server wrote it, as the kept snapshot of a fitted month is: at most three entries,
 * and "+N more" for the rest, hidden while it counts none.
 */
export function drawMonthAsWritten(dates: Pick<MonthDate, "entries" | "more" | "count">[]) {
  for (const { entries, more, count } of dates) {
    if (!more) continue;
    const drawn = writtenEntries(entries.length);
    entries.forEach((entry, index) => { entry.hidden = index >= drawn; });
    more.hidden = drawn === entries.length;
    count(entries.length - drawn);
  }
}
