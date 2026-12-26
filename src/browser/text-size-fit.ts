// What the wall page does when its text, its font or the space around it changes sizes that the stylesheet alone
// cannot follow: it keeps what is scrolled to clear of the toolbar and the navigation bar that float over it, it
// shows a clock's time alone when its widget cannot hold the time and the date together, it gives the week view's
// row of date headings the height its tallest heading needs, and it hides the top and bottom regions where a
// navigation bar that wraps onto more rows leaves the calendar less than its least height.
// Browser source (ADR-0013). The page behaviours (wall-page-behaviours.ts) hand each of these its part of the page.

type Measured = { getBoundingClientRect(): { height: number } };
type Styled = { style: { setProperty(name: string, value: string): void } };
type Overflowing = { scrollHeight: number; clientHeight: number };
type Marked = { setAttribute(name: string, value: string): void };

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
