// Browser adapters for the idle module: what is done at the real window, the real page, and what is laid over it.
// Browser source (ADR-0013). The Firefox suite is what proves these; the module's own tests use the in-memory ones.
import { startIdleDisplay } from "./idle-display.ts";
import { pointerMoves, touchEvents } from "./last-touch.ts";
import { layoutOnPage } from "./month-layout.ts";
import { monthCalendar } from "./screensaver-calendar.ts";
import { screensaverNow } from "./screensaver-now.ts";
import { stillCalendarOn } from "./still-calendar.ts";
import { calendarViewMarked } from "./wall-addresses.ts";
import { displayTimeAtRefreshAttribute, hookDataKey, hookSelector, labelPlaceProperties, monthWeekProperty, wallHooks } from "./wall-markup.ts";
import type { IdleDisplay, IdleInput, IdleInputs, IdleLayer, IdlePage } from "./idle-display.ts";
import type { CalendarPlace, PaintedCanvas, Screensaver, ScreensaverTheme, ScreenSize } from "./screensaver.ts";
import type { ReadElement } from "./screensaver-calendar.ts";
import type { WallHook } from "./wall-markup.ts";

type IdleElement = ReadElement & {
  dataset: Record<string, string | undefined>;
  style: { getPropertyValue(name: string): string };
  closest(selector: string): unknown;
  getBoundingClientRect(): { x: number; y: number; width: number; bottom: number };
};
type FocusedField = { matches(selector: string): boolean; blur(): void; focus(options: { preventScroll: boolean }): void };
type LayerElement = { className: string; textContent: string; style: { setProperty(name: string, value: string): void }; setAttribute(name: string, value: string): void; remove(): void };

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
  /** Absent, as the next is, where a page's appearance is not followed, as in a test's browser. */
  matchMedia?(query: string): { matches: boolean; addEventListener(type: "change", listener: () => void): void };
  MutationObserver?: new (listener: () => void) => { observe(target: unknown, options: { attributeFilter: string[] }): void };
};

/** What the page's script already has of the display: its clock, its storage and the page's sizes. */
type OfThePage = Omit<IdleDisplay, "inputs" | "page" | "layer" | "screensaver"> & {
  /** The display's clock at the page's refresh, on a page whose calendar does not state it. */
  displayTimeAtRefresh: number;
  whenResized: (elements: unknown[]) => (action: () => void) => unknown;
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

/**
 * Starts the idle module on a wall page, live or disconnected. A page without the month view shows no picture, counts its touches
 * and goes dark as the others do.
 * Returns the connection module's side of it.
 */
export function startBrowserIdleDisplay(browser: IdleWindow, { clock, storage, session, displayTimeAtRefresh, whenResized }: OfThePage, screensaver: Screensaver) {
  const { inputs, layer } = coveredInputs(browser);
  return startIdleDisplay({ clock, storage, session, inputs, layer, screensaver, page: idlePage(browser, () => clock.now(), displayTimeAtRefresh, whenResized) });
}

function idlePage(browser: IdleWindow, displayTime: () => number, displayTimeAtRefresh: number, whenResized: OfThePage["whenResized"]): IdlePage {
  const { document } = browser;
  const root = document.documentElement;
  const find = (selector: string) => document.querySelector(selector) as IdleElement | null;
  const lessMotion = browser.matchMedia?.("(prefers-reduced-motion: reduce)");
  // The live page's calendar, or the kept snapshot's on the disconnected calendar page. Each names its view.
  const calendarHook = find(hookSelector(wallHooks.pairedCalendar)) ? wallHooks.pairedCalendar : wallHooks.snapshotCalendar;
  const calendarOnPage = () => find(hookSelector(calendarHook));

  function placeOf(calendar: IdleElement, heading: IdleElement): CalendarPlace {
    const { x, y, width, bottom } = calendar.getBoundingClientRect();
    const title = heading.getBoundingClientRect();
    const capsule = (heading.closest(".wall-calendar header > *") as IdleElement | null)?.getBoundingClientRect();
    // The page's script keeps the height of a week on the calendar where the month fits it (text-size-fit.ts), and
    // where it does not, the stylesheet has the least one.
    const leastWeek = calendar.style.getPropertyValue(monthWeekProperty) ? undefined
      : parseFloat(browser.getComputedStyle(calendar).getPropertyValue(monthWeekProperty)) || undefined;
    return {
      rem: parseFloat(browser.getComputedStyle(root).fontSize),
      calendar: { x, y, width, bottom: Math.min(bottom, find("main")?.getBoundingClientRect().bottom ?? bottom), ...leastWeek && { leastWeek } },
      title: { x: title.x, y: title.y },
      ...capsule && { heading: { x: capsule.x, y: capsule.y, width: capsule.width, height: capsule.bottom - capsule.y } },
    };
  }

  return {
    hidden: () => document.hidden,
    paired: () => find(hookSelector(wallHooks.clearCalendarSnapshot)) === null,
    calendar() {
      const calendar = calendarOnPage();
      const heading = find("h1");
      const mark = calendar?.dataset[hookDataKey(calendarHook)];
      if (!calendar || !heading || !mark || calendarViewMarked(mark).kind !== "month") return undefined;
      const place = placeOf(calendar, heading);
      // The calendar has no size until the page shows it.
      if (place.calendar.width === 0) return undefined;
      return { ...monthCalendar(calendar, heading.getAttribute("aria-label") ?? heading.textContent?.trim() ?? ""), place };
    },
    calendarOf({ title, month, calendarHtml }, place) {
      // The snapshot of a month alone names it so.
      if (month === undefined) return undefined;
      const calendar = document.createElement("div") as ReadElement & { innerHTML: string };
      calendar.innerHTML = calendarHtml;
      return monthCalendar(calendar, title, (dates) => layoutOnPage(dates, place)?.dates);
    },
    time() {
      const stated = (hook: WallHook) => calendarOnPage()?.dataset[hookDataKey(hook)];
      return screensaverNow({
        householdTimezone: stated(wallHooks.householdTimezone), serverTime: Number(stated(wallHooks.refreshedAt)) || undefined,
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
function coveredInputs(browser: IdleWindow): { inputs: IdleInputs; layer: IdleLayer } {
  let tell: (input: IdleInput) => "swallow" | undefined = () => undefined;
  let laid: LayerElement | undefined;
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

  /** Lays an element over the page, in place of what is there. */
  function lay(element: LayerElement) {
    element.setAttribute("aria-hidden", "true");
    browser.document.body.append(element);
    laid?.remove();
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
        if (!laid) lay(browser.document.createElement("div") as LayerElement);
        if (laid) laid.className = "idle-layer idle-over";
      },
      remove() {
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
