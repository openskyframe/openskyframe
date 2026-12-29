// What the wall page does when its text, its font or the space around it changes sizes that the stylesheet alone
// cannot follow: it keeps what is scrolled to clear of the toolbar and the navigation bar that float over it, it
// shows a clock's time alone when its widget cannot hold the time and the date together, it gives the week view's
// row of date headings the height its tallest heading needs, it fits the month view's weeks into the calendar, and it
// hides the top and bottom regions where a navigation bar that wraps onto more rows leaves the calendar less than its
// least height.
// Browser source (ADR-0013). The page behaviours (wall-page-behaviours.ts) hand each of these its part of the page.
import {
  filterRowAttribute, goesOnAttribute, monthRoomAttribute, monthRowProperty, monthSpaceProperty, writtenEntries, type MonthSpacing, type MonthText,
} from "./wall-markup.ts";

type Measured = { getBoundingClientRect(): { height: number } };
type Styled = { style: { setProperty(name: string, value: string): void } };
type Overflowing = { scrollHeight: number; clientHeight: number };
type Marked = { setAttribute(name: string, value: string): void };
type Unmarked = Marked & { removeAttribute(name: string): void };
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

/**
 * Marks a row that scrolls sideways with the ends that it goes on past, now and each time it is scrolled or it or what it
 * holds changes size, so that the stylesheet can show there that more follows. A row that holds all it has gets no mark.
 */
export function markRowEnds({ row, whenScrolled, whenResized }: {
  row: Unmarked & { scrollLeft: number; scrollWidth: number; clientWidth: number };
  whenScrolled: (action: () => void) => void;
  whenResized: (action: () => void) => void;
}) {
  function mark() {
    const { scrollLeft, scrollWidth, clientWidth } = row;
    // These are rounded each on its own, so an end that is a px away is reached.
    const ends = [...scrollLeft > 1 ? ["before"] : [], ...scrollLeft + clientWidth < scrollWidth - 1 ? ["after"] : []];
    if (ends.length) row.setAttribute(goesOnAttribute, ends.join(" "));
    else row.removeAttribute(goesOnAttribute);
  }
  mark();
  whenScrolled(mark);
  whenResized(mark);
}

/** A date of the month view, as its week is fitted to the calendar. */
export type MonthDate = {
  /** The date's cell, and its number, the first thing in it, as far below its top as its foot needs room under it. */
  cell: Placed;
  number: Placed;
  /** The lists in its cell: its entries', and its meals' when the meal overlay is shown. */
  lists: { hidden: boolean }[];
  /** Its entries in order, each one line. */
  entries: Hideable[];
  /** Its meals in order, which come after its entries. */
  meals: Hideable[];
  /** Its "+N more", which a date with an entry or a meal has. */
  more: Hideable | null;
  /** Writes how many entries and how many meals its "+N more" counts, in its words and its name. */
  count(entries: number, meals: number): void;
  /** Draws its entries and its meals at the size given. */
  text(size: MonthText): void;
};

/**
 * Has each date of a month draw as many of its first entries as its week holds, each week having an equal share of the
 * room, and gives the height of a week. The page and the picture of it that a screensaver paints both go by this: `draw`
 * has a date draw so many entries, and "+N more" for the rest, and `needs` says how tall a week it then needs. Undefined
 * where a week cannot hold even what a date draws without any entry.
 */
export function fitWeeks({ room, weeks, counts, most, draw, needs }: {
  room: number;
  weeks: number;
  /** How many entries each date has. */
  counts: readonly number[];
  /** The most of them that a date can draw in a week of the height given, where that is known before it is measured. */
  most?(date: number, week: number): number;
  draw(date: number, entries: number): void;
  needs(date: number): number;
}) {
  const share = Math.floor(room / weeks * 100) / 100;
  const drawn = counts.map((entries, at) => Math.min(entries, most?.(at, share) ?? entries));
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
 * The sizes in CSS px that the month's spacing goes by, as the stylesheet has them: a touch area, which a date's number
 * and one line of the month each are; the least a number may be, in the one layout too low for that (DESIGN.md section
 * 4); the room above and under what a date draws; the gap between its lines; the line between two weeks; and what the
 * browser may add in all by drawing each of these to a sixtieth of a px.
 */
export const monthDateSizes = { touch: 48, leastTouch: 46, padding: 8, gap: 4, border: 1, rounding: 0.05 } as const;

/** Rounded down, so that what is drawn is never the hundredth of a px too tall. */
const downTo = (length: number) => Math.floor(length * 100) / 100;

/**
 * How the dates of a month lay out what they draw in weeks of the height given, on a wall display, where the month never
 * scrolls: "+N more" beside the number where a row of its own would leave no room for one line, then less spacing where
 * one line fits only so, and where none does, the number and "+N more" alone. Undefined where not even those fit.
 */
export function monthSpacing(week: number): { spacing: MonthSpacing; space: number; row: number } | undefined {
  const { touch, leastTouch, padding, gap, border, rounding } = monthDateSizes;
  const room = week - border - rounding;
  if (room >= 3 * touch + 2 * gap + 2 * padding) return { spacing: "roomy", space: padding, row: touch };
  if (room >= 2 * touch + gap + 2 * padding) return { spacing: "beside", space: padding, row: touch };
  // The room that is left, for the space above, half as much between the number and the line, and the space under it.
  if (room >= 2 * touch) return { spacing: "close", space: downTo((room - 2 * touch) / 2.5), row: touch };
  const row = Math.min(touch, downTo(room));
  if (row < leastTouch) return undefined;
  return { spacing: "numbers", space: Math.min(padding, downTo((room - row) / 2)), row };
}

/**
 * Fits the month view's weeks to the calendar, now and each time it changes size: each week is an equal share of the
 * room under the weekday headings, which `room` measures while every date shows its number alone, and each date
 * draws as many of its entries and then of its meals as its share holds, and "+N more" for the rest. A date with meals
 * that does not hold them all is drawn with smaller text first, then with each meal on one line, before it hides a meal,
 * and every meal before an entry; its entries and meals are drawn in full or not at all.
 *
 * Where `neverScrolls` says so, on a wall display's screen, the dates lay out what they draw as closely as the share
 * asks for (monthSpacing), and where that is not close enough, the profile filter gives the month all of its room but one
 * row, before any date is measured. Elsewhere, where a share cannot hold even a date's number and its "+N more", as in a much
 * lower window or with much larger text, the month is drawn as the server wrote it, with the weeks' least height, and
 * scrolls.
 */
export function fitMonthWeeks({ calendar, weeks, dates, room, neverScrolls, property, whenResized }: {
  calendar: Styled & Unmarked;
  weeks: number;
  dates: MonthDate[];
  room: () => number;
  neverScrolls: () => boolean;
  property: string;
  whenResized: (action: () => void) => void;
}) {
  /** How many steps a date has from its number alone to all it holds: each entry and meal, then a meal's whole words, then the usual size. */
  const stepsOf = ({ entries, meals, more }: MonthDate) => !more ? 0 : entries.length + meals.length + (meals.length ? 2 : 0);
  /**
   * The most steps that a week can hold: every line of a date is touch tall at the least, at each text size and spacing,
   * so one with more lines than that begins with as many. A date with a hundred events would else be measured a hundred
   * times over, with the whole page laid out again each time.
   */
  const mostSteps = (at: number, week: number) => {
    const lines = Math.max(0, Math.floor(week / monthDateSizes.touch));
    return dates[at].entries.length + dates[at].meals.length > lines ? lines : stepsOf(dates[at]);
  };
  function draw(date: MonthDate, steps: number) {
    const { entries, meals, more, count, text } = date;
    if (!more) return;
    const all = entries.length + meals.length;
    [...entries, ...meals].forEach((line, index) => { line.hidden = index >= steps; });
    text(!meals.length || steps === all + 2 ? "usual" : steps === all + 1 ? "small" : "one-line");
    const drawn = Math.min(steps, all);
    more.hidden = drawn === all;
    count(entries.length - Math.min(drawn, entries.length), meals.length - Math.max(0, drawn - entries.length));
  }
  /** How far below its cell's top a date's content needs, with room under it as above its number. */
  function needs({ cell, number, entries, meals, more }: MonthDate) {
    const top = cell.getBoundingClientRect().top;
    // The lines of a list stand one under another, so the last that is drawn is the lowest. Measuring each of them would
    // take a crowded date a square of its lines.
    const shown = [number, ...[entries, meals, more ? [more] : []].flatMap((lines) => lines.filter(({ hidden }) => !hidden).slice(-1))];
    return Math.max(...shown.map((part) => part.getBoundingClientRect().bottom)) + number.getBoundingClientRect().top - 2 * top;
  }
  function layOut(laid: ReturnType<typeof monthSpacing>) {
    if (laid) calendar.setAttribute(monthRoomAttribute, laid.spacing);
    else calendar.removeAttribute(monthRoomAttribute);
    calendar.style.setProperty(monthSpaceProperty, laid ? `${laid.space}px` : "");
    calendar.style.setProperty(monthRowProperty, laid ? `${laid.row}px` : "");
  }
  function fit() {
    // As low as a week can be, so that the room is what the calendar has and not what its dates ask for.
    layOut({ spacing: "numbers", space: 0, row: 0 });
    calendar.style.setProperty(property, "0px");
    calendar.removeAttribute(filterRowAttribute);
    for (const { lists } of dates) for (const list of lists) list.hidden = true;
    let height = room();
    const laid = () => neverScrolls() ? monthSpacing(downTo(height / weeks)) : undefined;
    let spacing = laid();
    if (!spacing && neverScrolls()) {
      calendar.setAttribute(filterRowAttribute, "one");
      const more = room();
      if (monthSpacing(downTo(more / weeks))) {
        height = more;
        spacing = laid();
      } else calendar.removeAttribute(filterRowAttribute);
    }
    for (const { lists } of dates) for (const list of lists) list.hidden = false;
    layOut(spacing);
    const week = fitWeeks({
      room: height, weeks, counts: dates.map(stepsOf), most: mostSteps,
      draw: (at, steps) => draw(dates[at], steps), needs: (at) => needs(dates[at]),
    });
    if (week === undefined) {
      layOut(undefined);
      calendar.removeAttribute(filterRowAttribute);
      drawMonthAsWritten(dates);
    }
    calendar.style.setProperty(property, week === undefined ? "" : `${week}px`);
  }
  fit();
  whenResized(fit);
}

/**
 * Draws each date of a month as the server wrote it, as the kept snapshot of a fitted month is: at most three entries,
 * every meal, and "+N more" for the rest, hidden while it counts none.
 */
export function drawMonthAsWritten(dates: Pick<MonthDate, "entries" | "meals" | "more" | "count" | "text">[]) {
  for (const { entries, meals, more, count, text } of dates) {
    if (!more) continue;
    const drawn = writtenEntries(entries.length);
    entries.forEach((entry, index) => { entry.hidden = index >= drawn; });
    for (const meal of meals) meal.hidden = false;
    text("usual");
    more.hidden = drawn === entries.length;
    count(entries.length - drawn, 0);
  }
}
