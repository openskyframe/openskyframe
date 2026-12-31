// What a screensaver is given and what it answers to. A screensaver is a module that exports `start`; it sees a canvas
// and data, never the page, so what it can show is what is written here. "Falling pieces" (falling-pieces.ts), the one
// that comes with OpenSkyframe, is written to it, and the idle module (idle-display.ts) runs it.
//
// A screensaver plugin, which a display runs in a sandbox (ADR-0029), has the language and what draws, and besides:
// - It is one file. A plugin with the word `import` anywhere in its text is not started, nor one with the word `from`
//   and then a quotation mark, with nothing but white space or comments between: also in a comment or a string.
// - A promise that is left rejected ends the run, as an error does.
// - The timers take only functions, never text, and `FontFace` only the bytes of a font, never an address.
// - There is no `Function`, nor another way to make code of text, and a canvas has no
//   `convertToBlob` or `toBlob`.
// Browser source (ADR-0013). Types alone.

/** The width and height in CSS px, and how many of the screen's own pixels one of them is. */
export type ScreenSize = { width: number; height: number; pixelRatio: number };

/** The time in the household timezone, as the clock widget writes it: "12:20 PM", "Thursday, June 10". Both are empty when it is not known. */
export type ScreensaverNow = { instant: number; time: string; date: string };

/** The theme the display is drawn in, and its colours, each as CSS writes one. */
export type ScreensaverTheme = {
  name: "light" | "dark";
  /**
   * `background`, `surface`, `text`, `secondary`, `border`, `accent`, `weekend`, `fill`, and one for each `colour` of a profile.
   * Those of the glass look (glass-painting.ts): of the wash `washStart`, `washMiddle`, `washEnd`, `washLowerLeft`, `washRight` and
   * `washLowerRight`; of glass over the wash `glassStart`, `glassMiddle` and `glassEnd`; and of its lens edge `rimStart`, `rimUpper`,
   * `rimLower`, `rimEnd`, `highlight`, `shading`, `hairline` and `shadow`, which let some of what is under them through.
   */
  colours: Record<string, string>;
  /** Whether the page is drawn without the glass look, on its plain background, as a browser that asks for less transparency has it. */
  plain?: true;
};

export type CalendarEntry = {
  /** Made from what the entry shows: the same for an entry that has not changed, and never the event's identifier. */
  id: string;
  /** "Busy" on a busy-only calendar. */
  title: string;
  /** As the view writes it: "9:00 AM – 9:30 AM", "All day". */
  time: string;
  allDay: boolean;
  /**
   * In the week and day views, the minutes of its date that a block beside the hours stands for: one that crosses
   * midnight has a part on each date. Null for what stands above the hours, and in the other views. They are as the clocks
   * show them: in the hour that an autumn night has twice, a block can end at the minute it begins or at an earlier one.
   */
  from: number | null;
  to: number | null;
  /** The `id` of each profile it is for. */
  profiles: string[];
};

export type CalendarDay = {
  /** "2027-06-10"; null for a month's cell outside the month. */
  date: string | null;
  day: number | null;
  heading: string;
  weekend: boolean;
  today: boolean;
  events: CalendarEntry[];
  /** How many entries the date counts and does not draw, by its "+N more", or 0. */
  more: number;
  /** In the week and day views, where a date can have several, each "N more" on its own, with the minutes of the date that it stands for beside the hours, or null above them. */
  counts?: { more: number; from: number | null; to: number | null }[];
  /** What the agenda says of a date with nothing on it: "Nothing scheduled today."; only where it says it. */
  nothing?: string;
};

/** The calendar view on screen: what it shows of its events, and nothing that it does not show. */
export type CalendarData = {
  view: "month" | "week" | "day" | "agenda";
  /** "June 2027" */
  title: string;
  /** The month view's column headings; empty in the others. */
  weekdays: string[];
  /** Every date of a month's weeks, of a week or of a day, and in the agenda each that is listed. */
  days: CalendarDay[];
  /** In the week and day views, the first hour that they show, counted from midnight, and what each is called: nothing for one that the clocks skip. */
  hours?: { first: number; labels: string[] };
  /** Whoever the entries are for. `colour` names a key of the theme's colours. */
  profiles: { id: string; name: string; colour: string }[];
  /** What a view with nothing in it says of that: "No events this month."; empty in any other. */
  empty: string;
  place: CalendarPlace;
};

/** A place on the page and its size, in CSS px. */
export type PlaceBox = { x: number; y: number; width: number; height: number };

/**
 * The place of an entry. `words` is only there in a week, where the page has its words otherwise than usual, for want of room: how far
 * from its edges they begin and end, how much further on its time begins, and the size of the letters of its title. That is 0 for an entry with room for no more than an ellipsis.
 */
export type EntryPlace = PlaceBox & { words?: { start: number; end: number; indent: number; title: number } };

/** Where the page has the calendar and its heading, in CSS px from the window's corner, and the size of its text. */
export type CalendarPlace = {
  rem: number;
  calendar: {
    x: number; y: number; width: number; bottom: number;
    /** Where the page has each week of the month, from the calendar's top. Left out where no page has laid it out. */
    weeks?: { y: number; height: number }[];
    /** How far below a date's top the page has its number, and the first of its lines. They grow with the text. */
    number?: number;
    entries?: number;
    /** How tall each date's "+N more" is, whose words take two lines where the date is narrow for them; 0 for a date without. */
    more?: number[];
    /**
     * In a month whose weeks are too low for "+N more" to have a row of its own, or for the usual spacing: where each date's
     * number and its "+N more" stand beside each other, from the date's corner. A date without "+N more" has its number alone.
     */
    oneRow?: { number: PlaceBox; more?: PlaceBox }[];
    /** Which dates of a month have their entries in smaller text, to make room for their meals. */
    smaller?: boolean[];
    /** Where the words of a month with nothing in it stand, from the calendar's corner, and the size of their letters. */
    nothing?: PlaceBox & { size: number };
    /**
     * In the week, day and agenda views, where the page has each of the `days`, from the calendar's corner: the heading's cell
     * of a week or of a day, or the row of an agenda; its date, with the short form that a narrow column shows of it, and where
     * the page has that on lines of their own, `lines`, each with the size of its letters; and each
     * of its `events` and `counts`. What scrolls with the hours is where it is with them scrolled to their start.
     * Left out where no page has laid them out.
     */
    dates?: { row: PlaceBox; heading: PlaceBox; shown?: string; lines?: { words: string; size: number }[]; events: EntryPlace[]; counts: PlaceBox[] }[];
    /**
     * Where the first hour of the week and day views begins, from the calendar's top, how tall each is, and how far up the page
     * has them scrolled, under what stands above them. `above` is how much scrolls with them over the first hour: the room of the
     * planned meals, of which a screensaver is told no more, and over that the all-day region where the page scrolls it away
     * with the hours. `allDay` is how much of it that region is, and is left out where that stays in place. `narrow` is only
     * there in a week too narrow for its text, whose hours begin at the calendar's edge and are each on two lines, "10" over
     * "AM": the size of their letters.
     */
    hours?: { y: number; height: number; scrolled: number; above: number; allDay?: number; narrow?: number };
  };
  /** Where the words of the heading begin, what they are where the page has room only for a shorter form of `title`, and the size of their letters, where that is less than usual. */
  title: { x: number; y: number; shown?: string; size?: number };
  /** The capsule of glass that the page has its heading on, if it has one. */
  heading?: PlaceBox;
};

export type ScreensaverStart = {
  /** Already as large as `size` says. The screensaver alone draws on it. */
  canvas: PaintedCanvas;
  size: ScreenSize;
  data: CalendarData;
  now: ScreensaverNow;
  theme: ScreensaverTheme;
  /** Whether the display says so when a screensaver shows the calendar out of its real order. */
  notice: { shown: boolean };
  /**
   * Whether it takes the place of another picture. Its first frame then covers the whole screen, so that the page does
   * not show between the two. Over the page itself it may arrive as it likes.
   */
  replaces: boolean;
  /** Says that the first item has just been put out of its real order. */
  moved(): void;
};

export type RunningScreensaver = {
  /** Draws the picture for `time`, in milliseconds since the start. About 30 times a second at most, never before the last one returned. */
  frame(time: number): void;
  /** The calendar changed: takes the new data without starting again. */
  update?(data: CalendarData): void;
  /** A minute began: changes the time and nothing more. */
  clock?(now: ScreensaverNow): void;
  /** The window changed: fits the new size. */
  resize?(size: ScreenSize, place: CalendarPlace): void;
  /** The display's theme changed: takes the new colours without starting again. */
  theme?(theme: ScreensaverTheme): void;
  /**
   * The run is over: lets go of what it holds. A plugin need not have it, and is told only when it is started again in
   * its own place, for a change it has no call for. A touch, a key, dark, the still calendar and a page that is hidden end
   * it without a word.
   */
  stop?(): void;
};

export type Screensaver = { start(options: ScreensaverStart): RunningScreensaver };

/** What a screensaver uses of a canvas, on the page or off screen. */
export type PaintedCanvas = {
  width: number;
  height: number;
  /** `willReadFrequently` keeps the pixels where they can be read without waiting for what draws. */
  getContext(kind: "2d", options?: { willReadFrequently: boolean }): Brush | null;
};

type Gradient = { addColorStop(offset: number, colour: string): void };

/** What a screensaver uses of a canvas's drawing context. */
export type Brush = {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  globalAlpha: number;
  globalCompositeOperation: string;
  font: string;
  letterSpacing: string;
  textAlign: string;
  textBaseline: string;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetY: number;
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  scale(x: number, y: number): void;
  beginPath(): void;
  rect(x: number, y: number, width: number, height: number): void;
  roundRect(x: number, y: number, width: number, height: number, radius: number): void;
  arc(x: number, y: number, radius: number, from: number, to: number): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): Gradient;
  createRadialGradient(x0: number, y0: number, radius0: number, x1: number, y1: number, radius1: number): Gradient;
  drawImage(image: PaintedCanvas, x: number, y: number, width: number, height: number): void;
  drawImage(
    image: PaintedCanvas, fromX: number, fromY: number, fromWidth: number, fromHeight: number,
    x: number, y: number, width: number, height: number,
  ): void;
  /** Four numbers for each pixel, from 0 to 255: red, green, blue and opacity. */
  getImageData(x: number, y: number, width: number, height: number): { width: number; height: number; data: Uint8ClampedArray };
};
