// Browser adapters for the idle module: what is done at the real window, the real page, and what is laid over it.
// Browser source (ADR-0013). The Firefox suite is what proves these; the module's own tests use the in-memory ones.
import { startIdleDisplay } from "./idle-display.ts";
import { defaultIdleSettings } from "./idle-settings.ts";
import { statedIdleSettings } from "./stated-idle-settings.ts";
import { pointerMoves, touchEvents } from "./last-touch.ts";
import { shorterHeadings, shownDates } from "./calendar-heading.ts";
import { typeSizes } from "./calendar-painting.ts";
import { calendarOfView, datesOfView } from "./screensaver-calendar.ts";
import { screensaverNow } from "./screensaver-now.ts";
import { readPluginStatus } from "./screensaver-plugin.ts";
import { stillCalendarOn } from "./still-calendar.ts";
import { calendarViewMarked, calendarViewNamed, wallScreensaverFramePath } from "./wall-addresses.ts";
import { calendarLaidOut } from "./wall-connection-browser.ts";
import { displayTimeAtRefreshAttribute, hookDataKey, hookSelector, labelPlaceProperties, monthRoomAttribute, monthTextAttribute, wallHooks } from "./wall-markup.ts";
import type { IdleDisplay, IdleInput, IdleInputs, IdleLayer, IdlePage } from "./idle-display.ts";
import type { CalendarData, CalendarPlace, EntryPlace, PaintedCanvas, PlaceBox, Screensaver, ScreensaverTheme, ScreenSize } from "./screensaver.ts";
import type { OtherView, ReadElement } from "./screensaver-calendar.ts";
import type { FrameMessage } from "./screensaver-frame.ts";
import type { CalendarViewAddress } from "./wall-addresses.ts";
import type { BrowserWindow, PageElement } from "./wall-connection-browser.ts";
import type { WallHook } from "./wall-markup.ts";

type IdleElement = Omit<ReadElement, "querySelector" | "querySelectorAll"> & {
  dataset: Record<string, string | undefined>;
  closest(selector: string): unknown;
  querySelector(selector: string): IdleElement | null;
  querySelectorAll(selector: string): Iterable<IdleElement>;
  scrollTop?: number;
  getBoundingClientRect(): { x: number; y: number; width: number; bottom: number };
};
type FocusedField = { matches(selector: string): boolean; blur(): void; focus(options: { preventScroll: boolean }): void };
type LayerElement = { append(element: unknown): void; className: string; textContent: string; style: { setProperty(name: string, value: string): void }; setAttribute(name: string, value: string): void; remove(): void };

/** The frame of a screensaver plugin. Once it is off the page it has no window. */
type FrameElement = LayerElement & { contentWindow: { postMessage(message: FrameMessage, origin: string): void } | null; addEventListener(type: "load", listener: () => void): void };
type FrameListener = (event: { source: unknown; data: unknown }) => void;

/** An event of a pointer, a wheel, a key or a field, with what the adapter reads of it. */
type InputEvent = {
  type: string;
  isTrusted: boolean;
  cancelable: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
  pointerId: number;
  screenX: number;
  screenY: number;
  code: string;
  repeat: boolean;
};
type InputListener = (event: InputEvent) => void;
type ListenerOptions = { capture: true; passive: boolean };

/** The parts of a browser window the adapters use. A page passes its own global object. */
export type IdleWindow = {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  document: {
    hidden: boolean;
    documentElement: { dataset: Record<string, string | undefined> };
    body: { append(element: unknown): void };
    activeElement: unknown;
    querySelector(selector: string): unknown;
    createElement(tag: string): unknown;
    addEventListener(type: "visibilitychange", listener: () => void): void;
  };
  getComputedStyle(element: unknown): { fontSize: string; getPropertyValue(name: string): string };
  requestAnimationFrame(draw: (time: number) => void): number;
  cancelAnimationFrame(request: number): void;
  addEventListener(type: string, listener: InputListener, options?: ListenerOptions): void;
  removeEventListener(type: string, listener: InputListener, options: ListenerOptions): void;
  addEventListener(type: "message", listener: FrameListener): void;
  removeEventListener(type: "message", listener: FrameListener): void;
  /** Absent, as the next is, where a page's appearance is not followed, as in a test's browser. */
  matchMedia?(query: string): { matches: boolean; addEventListener(type: "change", listener: () => void): void };
  MutationObserver?: new (listener: () => void) => { observe(target: unknown, options: { attributeFilter: string[] }): void };
};

/** What the page's script already has of the display: its clock, its storage and the page's sizes. */
type OfThePage = Omit<IdleDisplay, "inputs" | "page" | "layer" | "screensaver"> & {
  /** The display's clock at the page's refresh, on a page whose calendar does not state it. */
  displayTimeAtRefresh: number;
  whenResized: (elements: unknown[]) => (action: () => void) => unknown;
  /** Asks the server for the text of the display's screensaver plugin, and has none when that fails. Absent where it has no plugin. */
  pluginText?: () => Promise<string | undefined>;
};

/** What the module is told of while the page has the screen: every touch, and a pointer's lift. The page waits for none. */
const pageEvents = [...touchEvents.filter((type) => type !== "click" && type !== "keydown"), "pointerup", "pointercancel"];
/** What it is told of first even then, since the end of a waking touch or key can still come. */
const takenEvents = ["click", "keydown", "keypress", "keyup"];
/** Everything a browser tells of a pointer. A layer over the page takes all of it. */
const layerEvents = [
  "pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "mousemove", "mouseup", "touchstart", "touchmove", "touchend",
  "touchcancel", "auxclick", "dblclick", "contextmenu", "wheel", "dragstart", "selectstart", "input",
];

/** The colours a screensaver is given, each with the stylesheet's own name for it (design-tokens.ts). */
const pictureColours = {
  background: "--color-background", surface: "--color-surface-calendar", text: "--color-text-primary", secondary: "--color-text-secondary",
  border: "--color-border", accent: "--color-accent", weekend: "--fill-weekend", fill: "--fill-accent",
  // Of the glass look, for what is drawn on a canvas alone.
  washStart: "--picture-wash-start", washMiddle: "--picture-wash-middle", washEnd: "--picture-wash-end",
  washLowerLeft: "--picture-wash-lower-left", washRight: "--picture-wash-right", washLowerRight: "--picture-wash-lower-right",
  glassStart: "--picture-glass-start", glassMiddle: "--picture-glass-middle", glassEnd: "--picture-glass-end",
  rimStart: "--picture-rim-start", rimUpper: "--picture-rim-upper", rimLower: "--picture-rim-lower",
  rimEnd: "--picture-rim-end", highlight: "--picture-highlight", shading: "--picture-shading",
  hairline: "--picture-hairline", shadow: "--picture-shadow",
};

/** How far from the edge of an entry of a week its words usually begin, and how much further on its time does, in px. */
const usualEntry = { start: 16, indent: 16 };

/** What scrolls the hours of each view that has them. */
const hoursScroller = { week: ".week-view", day: ".meals-and-hours" } as const;

/**
 * Starts the idle module on a wall page, live or disconnected. A page without a calendar view shows no picture, counts its touches
 * and goes dark as the others do.
 * Returns the connection module's side of it.
 */
export function startBrowserIdleDisplay(browser: IdleWindow, { clock, storage, session, screen, displayTimeAtRefresh, whenResized, pluginText }: OfThePage, screensaver: Screensaver) {
  const { inputs, layer } = coveredInputs(browser, pluginText);
  return startIdleDisplay({ clock, storage, session, screen, inputs, layer, screensaver, page: idlePage(browser, () => clock.now(), displayTimeAtRefresh, whenResized) });
}

function idlePage(browser: IdleWindow, displayTime: () => number, displayTimeAtRefresh: number, whenResized: OfThePage["whenResized"]): IdlePage {
  const { document } = browser;
  const root = document.documentElement;
  const find = (selector: string) => document.querySelector(selector) as IdleElement | null;
  const lessMotion = browser.matchMedia?.("(prefers-reduced-motion: reduce)");
  // The live page's calendar, or the kept snapshot's on the disconnected calendar page. Each names its view.
  const calendarHook = find(hookSelector(wallHooks.pairedCalendar)) ? wallHooks.pairedCalendar : wallHooks.snapshotCalendar;
  const calendarOnPage = () => find(hookSelector(calendarHook));

  type OnIt = Omit<CalendarPlace["calendar"], "x" | "y" | "width" | "bottom">;

  /**
   * How much of a week or a day has gone out of sight under its dates where the page's centre scrolls all of the view, as in
   * a window that leaves the hours too little height: the dates stay in place at the top, and the picture has the calendar begin there.
   */
  function goneUnderDates(calendar: IdleElement) {
    const [view, date] = [calendar.querySelector(".day-view, .week-view"), calendar.querySelector(".day-view h2, .week-view h2")];
    return view && date ? Math.max(0, date.getBoundingClientRect().y - view.getBoundingClientRect().y) : 0;
  }

  /** Where the page has the dates of a week, a day or an agenda and what is on them, with the hours as if they were scrolled to their start. */
  function datesOfOther(view: OtherView, calendar: IdleElement, corner: { x: number; y: number }): OnIt {
    const scrolled = view === "agenda" ? 0 : (calendar.querySelector(hoursScroller[view])?.scrollTop ?? 0) + goneUnderDates(calendar);
    const boxOf = (element: IdleElement | null, down = 0): PlaceBox => {
      const { x, y, width, bottom } = element?.getBoundingClientRect() ?? { ...corner, width: 0, bottom: corner.y };
      return { x: x - corner.x, y: y - corner.y + down, width, height: bottom - y };
    };
    // The all-day events stay in place, or scroll away with the hours as the page has fitted them (fitAllDayNow).
    const allDayScrolls = calendar.querySelector(hookSelector(wallHooks.allDayScrolls)) !== null;
    const itemBox = (item: IdleElement) => boxOf(item, allDayScrolls || item.hasAttribute(wallHooks.startStep) ? scrolled : 0);
    const styled = (element: unknown, name: string) => parseFloat(browser.getComputedStyle(element).getPropertyValue(name)) || 0;
    /** An entry of a week, with how the page has its words where it has too little room for them as they usually are. */
    const entryPlace = (item: IdleElement): EntryPlace => {
      const [title, timing] = [item.querySelector(".event-title"), item.querySelector(".event-timing")];
      if (view !== "week" || !title || !timing) return itemBox(item);
      const words = { start: styled(item, "padding-left"), end: styled(item, "padding-right"), indent: styled(timing, "padding-left"), title: styled(title, "font-size") };
      const asUsual = words.start === usualEntry.start && words.indent === usualEntry.indent && words.title === styled(item, "font-size");
      return { ...itemBox(item), ...!asUsual && { words } };
    };
    /** The lines of a short date whose weekday the page has over its number, each as it is shown. */
    const linesOf = (short: IdleElement) => {
      const weekday = short.querySelector(".short-weekday");
      if (!weekday || browser.getComputedStyle(weekday).getPropertyValue("display") !== "block") return undefined;
      const letters = weekday.textContent?.trim() ?? "";
      const third = weekday.querySelector(".third-letter");
      const number = (short.textContent?.trim() ?? "").slice(letters.length).trim();
      return [
        { words: third && third.getBoundingClientRect().width === 0 ? letters.slice(0, -(third.textContent?.length ?? 0)) : letters, size: styled(weekday, "font-size") },
        { words: number, size: styled(short, "font-size") },
      ];
    };
    const [first, second] = Array.from(calendar.querySelectorAll(".hours li"), (hour) => boxOf(hour, scrolled).y);
    // The planned meals stand over the hours and scroll with them.
    const meals = calendar.querySelector(".meals");
    const mealsTake = first === undefined || !meals ? 0 : first - boxOf(meals, scrolled).y;
    // Over both stand the day's all-day region or the week's lanes, the first of which begins right under the line at the dates' foot.
    const regionFrom = allDayScrolls ? Math.min(...Array.from(calendar.querySelectorAll(".all-day-region, .lanes > li"), (each) => boxOf(each, scrolled).y)) : Infinity;
    // A week whose hours begin at its edge has them on two lines.
    const week = view === "week" ? calendar.querySelector(".week-view") : null;
    const hoursSize = week && styled(week, "padding-left") === 0 ? styled(calendar.querySelector(".hours li"), "font-size") : undefined;
    const allDay = first === undefined || regionFrom === Infinity ? 0 : first - mealsTake - regionFrom;
    return {
      dates: datesOfView(view, calendar).map(({ row, heading, entries, counts }) => {
        const short = heading?.querySelector(".short-date");
        const lines = short && short.getBoundingClientRect().width > 0 ? linesOf(short) : undefined;
        return {
          row: boxOf(row), heading: boxOf(heading), ...short && short.getBoundingClientRect().width > 0 && { shown: lines?.map(({ words }) => words).join(" ") ?? short.textContent?.trim() ?? "" },
          ...lines && { lines },
          events: entries.map(entryPlace), counts: counts.map(itemBox),
        };
      }),
      ...first !== undefined && second !== undefined && { hours: { y: first, height: second - first, scrolled, above: allDay + mealsTake, ...allDay > 0 && { allDay }, ...hoursSize !== undefined && { narrow: hoursSize } } },
    };
  }

  /** Where the page has the dates of a month, and what they draw. */
  function datesOfMonth(calendar: IdleElement, corner: { x: number; y: number }): OnIt {
    const cells = Array.from(calendar.querySelectorAll("tbody td"));
    const below = (selector: string) => cells.flatMap((cell) => {
      const part = cell.querySelector(selector)?.getBoundingClientRect();
      // What is hidden has no size.
      return part && part.width > 0 ? [part.y - cell.getBoundingClientRect().y] : [];
    })[0];
    const [number, entries] = [below(".day-number"), below(".events")];
    const boxFrom = ({ x: left, y: top }: { x: number; y: number }, element: IdleElement | null): PlaceBox | undefined => {
      const { x, y, width, bottom } = element?.getBoundingClientRect() ?? { x: 0, y: 0, width: 0, bottom: 0 };
      return width > 0 ? { x: x - left, y: y - top, width, height: bottom - y } : undefined;
    };
    // Set only on a wall display's screen, where a month never scrolls (text-size-fit.ts).
    const spacing = calendar.getAttribute(monthRoomAttribute) ?? "roomy";
    const empty = calendar.querySelector("p.empty");
    const nothing = boxFrom(corner, empty);
    return {
      weeks: cells.filter((_, index) => index % 7 === 0).map((cell) => {
        const { y, bottom } = cell.getBoundingClientRect();
        return { y: y - corner.y, height: bottom - y };
      }),
      ...number !== undefined && { number }, ...entries !== undefined && { entries },
      more: cells.map((cell) => {
        const { y, bottom } = cell.querySelector(hookSelector(wallHooks.moreOnDate))?.getBoundingClientRect() ?? { y: 0, bottom: 0 };
        return bottom - y;
      }),
      ...spacing !== "roomy" && {
        oneRow: cells.map((cell) => {
          const own = cell.getBoundingClientRect();
          const more = boxFrom(own, cell.querySelector(hookSelector(wallHooks.moreOnDate)));
          return { number: boxFrom(own, cell.querySelector(".day-number")) ?? { x: 0, y: 0, width: 0, height: 0 }, ...more && { more } };
        }),
      },
      ...cells.some((cell) => cell.hasAttribute(monthTextAttribute)) && { smaller: cells.map((cell) => cell.hasAttribute(monthTextAttribute)) },
      ...nothing && { nothing: { ...nothing, size: parseFloat(browser.getComputedStyle(empty).fontSize) } },
    };
  }

  /** The form of its name that a view's heading has room for, where that is a shorter one, for the view that is to be shown. */
  function shorterTitle(heading: IdleElement, shows: CalendarViewAddress) {
    const form = Array.from(heading.querySelectorAll("span")).findIndex((span) => span.getBoundingClientRect().width > 0);
    return form > 0 ? shorterHeadings(shows.kind, shownDates(shows))[form - 1] : undefined;
  }

  function placeOf(calendar: IdleElement, heading: IdleElement, shows: CalendarViewAddress): CalendarPlace {
    const { x, y: top, width, bottom } = calendar.getBoundingClientRect();
    const y = top + goneUnderDates(calendar);
    // A week or a day that the page's centre scrolls whole reaches out of the calendar's box, with the calendar's edge, 1 px, about it.
    const foot = Math.max(bottom, ...Array.from(calendar.querySelectorAll(".hours-room > *"), (part) => part.getBoundingClientRect().bottom + 1));
    const title = heading.getBoundingClientRect();
    const shown = shorterTitle(heading, shows);
    const capsule = (heading.closest(".wall-calendar header > *") as IdleElement | null)?.getBoundingClientRect();
    const [rem, titleSize] = [root, heading].map((element) => parseFloat(browser.getComputedStyle(element).fontSize));
    return {
      rem,
      calendar: { x, y, width, bottom: Math.min(foot, find("main")?.getBoundingClientRect().bottom ?? foot),
        ...shows.kind === "month" ? datesOfMonth(calendar, { x, y }) : datesOfOther(shows.kind, calendar, { x, y }) },
      title: { x: title.x, y: title.y, ...shown !== undefined && { shown }, ...titleSize < typeSizes(rem).title && { size: titleSize } },
      ...capsule && { heading: { x: capsule.x, y: capsule.y, width: capsule.width, height: capsule.bottom - capsule.y } },
    };
  }

  function read(calendar: IdleElement, title: string, shows: CalendarViewAddress): CalendarData | undefined {
    const place = placeOf(calendar, find("h1") ?? calendar, shows);
    // The calendar has no size until the page shows it.
    return place.calendar.width === 0 ? undefined : { ...calendarOfView(shows.kind, calendar, title), place };
  }
  const titleOf = (heading: IdleElement) => heading.getAttribute("aria-label") ?? heading.textContent?.trim() ?? "";

  function viewOnPage() {
    const calendar = calendarOnPage();
    const heading = find("h1");
    const mark = calendar?.dataset[hookDataKey(calendarHook)];
    return calendar && heading && mark ? { calendar, title: titleOf(heading), shows: calendarViewMarked(mark) } : undefined;
  }

  return {
    hidden: () => document.hidden,
    paired: () => find(hookSelector(wallHooks.clearCalendarSnapshot)) === null,
    idleSettings: () => statedIdleSettings(root) ?? defaultIdleSettings,
    calendar() {
      const shown = viewOnPage();
      return shown && read(shown.calendar, shown.title, shown.shows);
    },
    laidOut(snapshot) {
      const shown = viewOnPage();
      const shows = snapshot ? calendarViewNamed(snapshot) : shown?.shows;
      // A reply of another kind of view is not laid out in the page of this one.
      if (!shown || shows?.kind !== shown.shows.kind) return undefined;
      const title = snapshot?.title ?? shown.title;
      return calendarLaidOut(browser as unknown as BrowserWindow, shown.calendar as unknown as PageElement, snapshot?.calendarHtml, (element) => {
        const calendar = element as unknown as IdleElement;
        const measured = read(calendar, title, shows);
        if (measured || !snapshot) return measured;
        // How much a date has room for is not known: it draws no entry, and counts them all.
        const asWritten = calendarOfView(shows.kind, calendar, title);
        return { ...asWritten, days: asWritten.days.map(({ counts: _, ...day }) => ({ ...day, events: [], more: day.more + day.events.length })) };
      });
    },
    time() {
      const stated = (hook: WallHook) => calendarOnPage()?.dataset[hookDataKey(hook)];
      return screensaverNow({
        householdTimezone: stated(wallHooks.householdTimezone), serverTime: Number(stated(wallHooks.refreshedAt) ?? root.dataset[hookDataKey(wallHooks.servedAt)]) || undefined,
        displayTimeAtRefresh: Number(calendarOnPage()?.getAttribute(displayTimeAtRefreshAttribute)) || displayTimeAtRefresh, displayTime: displayTime(),
      });
    },
    theme({ profiles }): ScreensaverTheme {
      const computed = browser.getComputedStyle(root);
      const valueOf = (name: string) => computed.getPropertyValue(name).trim();
      const colours = Object.fromEntries(Object.entries(pictureColours).map(([name, property]) => [name, valueOf(property)]));
      for (const { colour } of profiles) colours[colour] = valueOf(`--profile-${colour}`);
      return { name: root.dataset[hookDataKey(wallHooks.appearanceTheme)] === "dark" ? "dark" : "light", colours, ...valueOf("--wash") === "none" && { plain: true } };
    },
    wantsLessMotion: () => root.dataset[hookDataKey(wallHooks.appearanceEffects)] === "reduced" || (lessMotion?.matches ?? false),
    releaseField() {
      const field = document.activeElement as FocusedField | null;
      if (!field?.matches("input, textarea, select")) return () => {};
      field.blur();
      return () => field.focus({ preventScroll: true });
    },
    listen(listener) {
      document.addEventListener("visibilitychange", () => listener(document.hidden ? "hidden" : "shown"));
      browser.addEventListener("blur", () => listener("left"));
      browser.addEventListener("resize", () => listener("resized"));
      lessMotion?.addEventListener("change", () => listener("appearance changed"));
      if (browser.MutationObserver) {
        new browser.MutationObserver(() => listener("appearance changed")).observe(root, { attributeFilter: [wallHooks.appearanceTheme, wallHooks.appearanceEffects] });
      }
      const calendar = calendarOnPage();
      if (calendar) whenResized([calendar])(() => listener("calendar shown"));
    },
  };
}

/** The window's input and the layer, which are one adapter: while the layer is there, it takes everything a pointer does. */
function coveredInputs(browser: IdleWindow, pluginText: OfThePage["pluginText"]): { inputs: IdleInputs; layer: IdleLayer } {
  let tell: (input: IdleInput) => "swallow" | undefined = () => undefined;
  let laid: LayerElement | undefined;
  /** What was laid over the page before, which stays under a plugin until that has drawn. */
  let beneath: LayerElement | undefined;
  let label: LayerElement | undefined;
  /** Draws the still calendar again, while that is what is laid over the page. */
  let drawStillAgain: ReturnType<typeof stillCalendarOn> | undefined;
  const moves = pointerMoves();

  function inputOf(event: InputEvent): IdleInput | undefined {
    switch (event.type) {
      case "pointerdown": return { kind: "press", pointer: event.pointerId };
      case "pointerup": case "pointercancel": return { kind: "lift", pointer: event.pointerId };
      case "pointermove": return { kind: moves(event) ? "move" : "echo" };
      case "keydown": return { kind: "key down", key: event.code, repeats: event.repeat };
      case "keyup": return { kind: "key up", key: event.code };
      case "keypress": return { kind: "key press" };
      case "click": case "wheel": case "input": return { kind: event.type };
      default: return { kind: "echo" };
    }
  }

  function take(event: InputEvent) {
    // What a script does is not a touch.
    const input = event.isTrusted ? inputOf(event) : undefined;
    if (!input || tell(input) !== "swallow") return;
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  }
  const takeForPage: InputListener = (event) => {
    if (!laid) take(event);
  };
  // A page that scrolls does not wait for a passive listener. The layer's are not passive: they stop the scroll.
  const passive = { capture: true, passive: true } as const;
  const stopping = { capture: true, passive: false } as const;

  function clearBeneath() {
    beneath?.remove();
    beneath = undefined;
  }

  /** Lays an element over the page, in place of what is there, or over that until it is cleared away. */
  function lay(element: LayerElement, { over = false } = {}) {
    element.setAttribute("aria-hidden", "true");
    browser.document.body.append(element);
    clearBeneath();
    if (over) beneath = laid;
    else laid?.remove();
    laid = element;
    drawStillAgain = undefined;
    for (const type of layerEvents) browser.addEventListener(type, take, stopping);
  }

  function canvasOf({ width, height, pixelRatio }: ScreenSize) {
    const canvas = browser.document.createElement("canvas") as LayerElement & PaintedCanvas;
    canvas.className = "idle-layer";
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    return canvas;
  }

  /**
   * A plugin's frame has no origin of its own, and so nothing of the display: only its window and the shape of what it
   * sends tell what is the plugin's. It is laid in an element of the page, which takes every touch.
   */
  function runInFrame(text: NonNullable<OfThePage["pluginText"]>): NonNullable<IdleLayer["coverWithPlugin"]> {
    return (says) => {
      const layer = browser.document.createElement("div") as LayerElement;
      layer.className = "idle-layer";
      const frame = browser.document.createElement("iframe") as FrameElement;
      frame.className = "idle-plugin";
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("inert", "");
      frame.setAttribute("src", wallScreensaverFramePath);
      layer.append(frame);
      const send = (message: FrameMessage) => frame.contentWindow?.postMessage(message, "*");
      /** What it is told before the frame's script and the plugin are there. */
      let waiting: FrameMessage[] | undefined = [];
      const listener: FrameListener = ({ source, data }) => {
        const status = source !== null && source === frame.contentWindow ? readPluginStatus(data) : undefined;
        if (status) says(status);
      };
      browser.addEventListener("message", listener);
      const loaded = new Promise<void>((resolve) => { frame.addEventListener("load", resolve); });
      lay(layer, { over: true });
      void text().then(async (plugin) => {
        if (plugin === undefined) return says({ status: "unavailable" });
        await loaded;
        for (const message of [{ plugin }, ...waiting ?? []]) send(message);
        waiting = undefined;
      });
      return {
        tell(call) {
          if (waiting) waiting.push(call);
          else send(call);
        },
        covers: clearBeneath,
        end: () => browser.removeEventListener("message", listener),
      };
    };
  }

  const size = (): ScreenSize => ({ width: browser.innerWidth, height: browser.innerHeight, pixelRatio: browser.devicePixelRatio || 1 });
  return {
    inputs: {
      listen(listener) {
        tell = listener;
        for (const type of pageEvents) browser.addEventListener(type, takeForPage, passive);
        for (const type of takenEvents) browser.addEventListener(type, take, stopping);
      },
    },
    layer: {
      size,
      cover() {
        const window = size();
        const canvas = canvasOf(window);
        lay(canvas);
        return { canvas, size: window };
      },
      ...pluginText && { coverWithPlugin: runInFrame(pluginText) },
      drawStillCalendar(still) {
        if (drawStillAgain) return drawStillAgain(size(), still);
        const canvas = canvasOf(size());
        const draw = stillCalendarOn(canvas);
        // Drawn before it covers anything.
        draw(size(), still);
        lay(canvas);
        drawStillAgain = draw;
      },
      coverInBlack() {
        const black = browser.document.createElement("div") as LayerElement;
        black.className = "idle-layer idle-dark";
        lay(black);
      },
      eachFrame(draw) {
        let request = browser.requestAnimationFrame(function next(time) {
          request = browser.requestAnimationFrame(next);
          draw(time);
        });
        return () => browser.cancelAnimationFrame(request);
      },
      turnClear() {
        clearBeneath();
        if (!laid) lay(browser.document.createElement("div") as LayerElement);
        if (!laid) return;
        laid.className = "idle-layer idle-over";
        // The element stays, since the touch that began on it ends on it. A plugin's frame goes: off the page, what runs in it is ended.
        laid.textContent = "";
      },
      remove() {
        clearBeneath();
        laid?.remove();
        laid = drawStillAgain = undefined;
        for (const type of layerEvents) browser.removeEventListener(type, take, stopping);
      },
      label(said) {
        if (!said) {
          label?.remove();
          label = undefined;
          return;
        }
        const element = label ?? browser.document.createElement("p") as LayerElement;
        element.style.setProperty(labelPlaceProperties.across, `${said.place.x}px`);
        element.style.setProperty(labelPlaceProperties.down, `${said.place.y}px`);
        if (label) return;
        element.className = "idle-label";
        element.textContent = said.words;
        // The page under it says so itself, to who does not see the picture.
        element.setAttribute("aria-hidden", "true");
        browser.document.body.append(element);
        label = element;
      },
    },
  };
}
