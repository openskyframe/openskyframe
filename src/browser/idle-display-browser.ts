// Browser adapters for the idle module: what is done at the real window, the real page, and a canvas over it.
// Browser source (ADR-0013). The Firefox suite is what proves these; the module's own tests use the in-memory ones.
import { startIdleDisplay } from "./idle-display.ts";
import { monthCalendar } from "./screensaver-calendar.ts";
import { calendarViewMarked } from "./wall-addresses.ts";
import { serverClockAt } from "./wall-clock.ts";
import { hookDataKey, hookSelector, wallHooks } from "./wall-markup.ts";
import type { IdleDisplay, IdleInput, IdleInputs, IdleLayer, IdlePage } from "./idle-display.ts";
import type { CalendarPlace, PaintedCanvas, Screensaver, ScreensaverTheme, ScreenSize } from "./screensaver.ts";
import type { ReadElement } from "./screensaver-calendar.ts";

type IdleElement = ReadElement & {
  dataset: Record<string, string | undefined>;
  getBoundingClientRect(): { x: number; y: number; width: number; bottom: number };
};
type FocusedField = { matches(selector: string): boolean; blur(): void; focus(options: { preventScroll: boolean }): void };
type LayerElement = PaintedCanvas & { className: string; setAttribute(name: string, value: string): void; remove(): void };

/** An event of a pointer, a wheel, a key or a field, with what the adapter reads of it. */
type InputEvent = {
  type: string;
  isTrusted: boolean;
  cancelable: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
  pointerId: number;
  isPrimary: boolean;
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
  /** The display's clock at the page's refresh. */
  displayTimeAtRefresh: number;
  whenResized: (elements: unknown[]) => (action: () => void) => unknown;
};

/** What counts as a touch while the page has the screen. The page is told of all of these and waits for none. */
const touchEvents = ["pointerdown", "pointermove", "wheel", "click", "input"];
const keyEvents = ["keydown", "keypress", "keyup"];
/** Everything a browser tells of a pointer. A layer over the page takes all of it. */
const layerEvents = [
  "pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "mousemove", "mouseup", "touchstart", "touchmove", "touchend",
  "touchcancel", "click", "auxclick", "dblclick", "contextmenu", "wheel", "dragstart", "selectstart", "input",
];

/** The colours a screensaver is given, each with the stylesheet's own name for it (design-tokens.ts). */
const pictureColours = {
  background: "--color-background", surface: "--color-surface-calendar", text: "--color-text-primary", secondary: "--color-text-secondary",
  border: "--color-border", accent: "--color-accent", weekend: "--fill-weekend", fill: "--fill-accent",
};

/** Starts the idle module on a live wall page. A page without the month view starts no screensaver and counts its touches. */
export function startBrowserIdleDisplay(browser: IdleWindow, { clock, storage, displayTimeAtRefresh, whenResized }: OfThePage, screensaver: Screensaver) {
  const { inputs, layer } = coveredInputs(browser);
  startIdleDisplay({ clock, storage, inputs, layer, screensaver, page: idlePage(browser, () => clock.now(), displayTimeAtRefresh, whenResized) });
}

function idlePage(browser: IdleWindow, displayTime: () => number, displayTimeAtRefresh: number, whenResized: OfThePage["whenResized"]): IdlePage {
  const { document } = browser;
  const root = document.documentElement;
  const find = (selector: string) => document.querySelector(selector) as IdleElement | null;
  const lessMotion = browser.matchMedia?.("(prefers-reduced-motion: reduce)");
  const calendarOnPage = () => find(hookSelector(wallHooks.pairedCalendar));

  function placeOf(calendar: IdleElement, heading: IdleElement): CalendarPlace {
    const { x, y, width, bottom } = calendar.getBoundingClientRect();
    const title = heading.getBoundingClientRect();
    return {
      rem: parseFloat(browser.getComputedStyle(root).fontSize),
      calendar: { x, y, width, bottom: Math.min(bottom, find("main")?.getBoundingClientRect().bottom ?? bottom) },
      title: { x: title.x, y: title.y },
    };
  }

  /** The timezone a widget of the page shows its times in. A page without one leaves the display's own. */
  function householdTimezone() {
    for (const hook of [wallHooks.clock, wallHooks.entries]) {
      const named = find(hookSelector(hook))?.dataset[hookDataKey(hook)];
      if (named) return named;
    }
    return new Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  return {
    hidden: () => document.hidden,
    calendar() {
      const calendar = calendarOnPage();
      const heading = find("h1");
      const mark = calendar?.dataset[hookDataKey(wallHooks.pairedCalendar)];
      if (!calendar || !heading || !mark || calendarViewMarked(mark).kind !== "month") return undefined;
      const place = placeOf(calendar, heading);
      // The calendar has no size until the page shows it.
      if (place.calendar.width === 0) return undefined;
      return { ...monthCalendar(calendar, heading.getAttribute("aria-label") ?? heading.textContent?.trim() ?? ""), place };
    },
    time() {
      const now = displayTime();
      const rendered = Number(calendarOnPage()?.dataset[hookDataKey(wallHooks.refreshedAt)]) || displayTimeAtRefresh;
      const { time, date, untilNextMinute } = serverClockAt(rendered, displayTimeAtRefresh, now, householdTimezone());
      return { now: { instant: rendered + now - displayTimeAtRefresh, time, date }, untilNextMinute };
    },
    theme(): ScreensaverTheme {
      const computed = browser.getComputedStyle(root);
      const valueOf = (name: string) => computed.getPropertyValue(name).trim();
      const colours = Object.fromEntries(Object.entries(pictureColours).map(([name, property]) => [name, valueOf(property)]));
      const calendar = calendarOnPage();
      for (const { colour } of calendar ? monthCalendar(calendar, "").profiles : []) colours[colour] = valueOf(`--profile-${colour}`);
      return { name: root.dataset[hookDataKey(wallHooks.appearanceTheme)] === "dark" ? "dark" : "light", colours };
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
  let canvas: LayerElement | undefined;
  let pointerAt = "";

  function inputOf(event: InputEvent): IdleInput | undefined {
    switch (event.type) {
      case "pointerdown": return { kind: "press", pointer: event.pointerId, first: event.isPrimary };
      case "pointerup": case "pointercancel": return { kind: "lift", pointer: event.pointerId };
      case "pointermove": {
        // A browser also tells of a pointer that rests while the page moves under it.
        const at = `${event.screenX} ${event.screenY}`;
        if (at === pointerAt) return canvas ? { kind: "echo" } : undefined;
        pointerAt = at;
        return { kind: "move" };
      }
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
    if (!canvas) take(event);
  };
  // A page that scrolls does not wait for a passive listener. The layer's are not passive: they stop the scroll.
  const passive = { capture: true, passive: true } as const;
  const stopping = { capture: true, passive: false } as const;

  const size = (): ScreenSize => ({ width: browser.innerWidth, height: browser.innerHeight, pixelRatio: browser.devicePixelRatio || 1 });
  return {
    inputs: {
      listen(listener) {
        tell = listener;
        for (const type of touchEvents) browser.addEventListener(type, takeForPage, passive);
        for (const type of keyEvents) browser.addEventListener(type, take, stopping);
      },
    },
    layer: {
      size,
      cover() {
        const { width, height, pixelRatio } = size();
        canvas = browser.document.createElement("canvas") as LayerElement;
        canvas.className = "screensaver";
        canvas.setAttribute("aria-hidden", "true");
        canvas.width = Math.round(width * pixelRatio);
        canvas.height = Math.round(height * pixelRatio);
        browser.document.body.append(canvas);
        for (const type of layerEvents) browser.addEventListener(type, take, stopping);
        return { canvas, size: { width, height, pixelRatio } };
      },
      eachFrame(draw) {
        let request = browser.requestAnimationFrame(function next(time) {
          request = browser.requestAnimationFrame(next);
          draw(time);
        });
        return () => browser.cancelAnimationFrame(request);
      },
      turnClear() {
        if (canvas) canvas.className = "screensaver screensaver-over";
      },
      remove() {
        canvas?.remove();
        canvas = undefined;
        for (const type of layerEvents) browser.removeEventListener(type, take, stopping);
      },
    },
  };
}
