// The idle module: what a wall display does when nobody touches it. After ten minutes (idle-timing.ts) it draws a
// screensaver over the page, and one touch ends it and does nothing else. It is told what happens through adapters
// (clock, storage, input, page, and the layer it draws on) and touches nothing else, so that Node tests can say what
// happens with the in-memory ones (idle-display-memory.ts) and read what the household would see.
// Browser source (ADR-0013). The browser adapters are in idle-display-browser.ts.
import { idleShows } from "./idle-timing.ts";
import type { CalendarData, PaintedCanvas, RunningScreensaver, Screensaver, ScreensaverNow, ScreensaverTheme, ScreenSize } from "./screensaver.ts";
import type { WallClock, WallStorage } from "./wall-connection.ts";

/** Something a person did at the wall display, as the input adapter tells it. */
export type IdleInput =
  /** A finger, a pen or a mouse button goes down. `first` when nothing else of its kind is down. */
  | { kind: "press"; pointer: number; first: boolean }
  /** It is lifted, or the browser gives it up. */
  | { kind: "lift"; pointer: number }
  | { kind: "key down"; key: string; repeats: boolean }
  | { kind: "key up"; key: string }
  /** What the browser tells of a key that types something, between it going down and up. */
  | { kind: "key press" }
  /**
   * `move`: a pointer moves. `click`: what a lift is followed by, or a control pressed with no pointer. `input`: a
   * field's value changes. `echo`: anything else the browser tells of a pointer: what a long press opens, a drag, and the
   * touch and mouse events beside its presses, moves and lifts.
   */
  | { kind: "move" | "wheel" | "click" | "input" | "echo" };

/** Input adapter: everything done at the display, before the page is told. */
export type IdleInputs = {
  /** The page is not told of what the listener says to swallow, and the browser does nothing for it. */
  listen(listener: (input: IdleInput) => "swallow" | undefined): void;
};

/** Page adapter: the wall page under the picture, which the module never changes. */
export type IdlePage = {
  hidden(): boolean;
  /** The calendar on screen. Undefined on a page that shows none a screensaver can draw, and until it is shown. */
  calendar(): CalendarData | undefined;
  /** The household's time by the server's clock, and how long until the next minute begins. */
  time(): { now: ScreensaverNow; untilNextMinute: number };
  theme(): ScreensaverTheme;
  /** Whether the display is set to reduced effects, or its browser asks for less motion. */
  wantsLessMotion(): boolean;
  /** Takes focus off a field, so that an on-screen keyboard goes away. Returns what gives it back, with its caret. */
  releaseField(): () => void;
  /** `left`: another window has the keyboard now, and the page is not told of the keys released there. */
  listen(listener: (happened: "hidden" | "shown" | "left" | "resized" | "appearance changed" | "calendar shown") => void): void;
};

/** Layer adapter: a canvas over the whole page. */
export type IdleLayer = {
  /** Puts the canvas over the page. */
  cover(): { canvas: PaintedCanvas; size: ScreenSize };
  size(): ScreenSize;
  /** Calls `draw` as the screen is about to be drawn, with the time of that in milliseconds. Returns what stops it. */
  eachFrame(draw: (time: number) => void): () => void;
  /** Shows the page again and stays over it, so that what is done to the display still lands on the layer. */
  turnClear(): void;
  remove(): void;
};

export type IdleDisplay = {
  clock: Pick<WallClock, "now" | "wait">;
  storage: Pick<WallStorage, "getItem" | "setItem">;
  inputs: IdleInputs;
  page: IdlePage;
  layer: IdleLayer;
  screensaver: Screensaver;
};

/** When the display was last touched, by its own clock, kept from one page of it to the next. */
const lastTouchKey = "openskyframe.lastTouch";

/** The least time between two writes of the last touch: a moving mouse is told of many times a second. */
const keepsTouchEvery = 1000;

/**
 * How long after the waking touch is lifted the clear layer stays. A click, and the mouse events a browser makes of
 * a touch, come after the lift, and may not come at all, as after a long press or a drag.
 */
const touchSettles = 300;

/** At most 30 frames a second, with room for a screen whose frames come a little early. */
const leastFrameTime = 1000 / 30 - 4;

/** The most a screensaver's time moves on in one frame, so that a pause does not make it jump. */
const mostFrameTime = 100;

export function startIdleDisplay({ clock, storage, inputs, page, layer, screensaver }: IdleDisplay) {
  let lastTouch = 0;
  let keptTouch = 0;
  let stopWaiting: (() => void) | undefined;
  /** The picture over the page, while there is one. */
  let picture: { tell(what: (running: RunningScreensaver) => void): void; end(): void } | undefined;
  /** A screensaver that failed is not started again before the next touch. */
  let failed = false;
  /** While the clear layer waits for the waking touch to be over: what is still down, and the wait after the last lift. */
  let waking: { down: Set<number>; stopSettling?: () => void } | undefined;
  /** The waking key, and what is pressed while it is down, each until it is released. */
  const wakingKeys = new Set<string>();

  function keepLastTouch(time: number) {
    lastTouch = time;
    keptTouch = time;
    try { storage.setItem(lastTouchKey, String(time)); } catch { /* Storage can be disabled: the page remembers it alone. */ }
  }

  /** The latest touch of any page of this display. One later than the clock, which was set back, becomes now. */
  function readLastTouch() {
    let kept = 0;
    try { kept = Number(storage.getItem(lastTouchKey)) || 0; } catch { /* Storage can be disabled. */ }
    const latest = Math.max(kept, lastTouch);
    const now = clock.now();
    if (latest <= 0 || latest > now) keepLastTouch(now);
    else lastTouch = latest;
    return lastTouch;
  }

  function touched() {
    failed = false;
    lastTouch = clock.now();
    if (Math.abs(lastTouch - keptTouch) >= keepsTouchEvery) keepLastTouch(lastTouch);
    // Otherwise the look already waited for finds the later touch and waits again.
    if (!stopWaiting) look();
  }

  /** Decides what the display shows now, and waits until that can change. */
  function look() {
    stopWaiting?.();
    stopWaiting = undefined;
    if (picture) return;
    const { shows, lookAgainIn } = idleShows({ now: clock.now(), lastTouch: readLastTouch(), hidden: page.hidden() });
    // The page says when any of this changes.
    if (failed || page.hidden() || page.wantsLessMotion()) return;
    const data = page.calendar();
    if (!data) return;
    if (shows === "screensaver") start(data);
    else if (lookAgainIn !== undefined) stopWaiting = clock.wait(lookAgainIn, look);
  }

  function start(data: CalendarData) {
    letGoOfTouch();
    const giveFocusBack = page.releaseField();
    const { canvas, size } = layer.cover();
    let running: RunningScreensaver | undefined;
    let stopFrames = () => {};
    let stopClock = () => {};
    const end = () => {
      stopFrames();
      stopClock();
      picture = undefined;
      try { running?.stop(); } catch { /* It is over whatever it says. */ }
      giveFocusBack();
    };
    // The household gets its calendar back whatever goes wrong with a picture of it.
    const attempt = (action: () => void) => {
      try {
        action();
      } catch {
        failed = true;
        end();
        layer.remove();
      }
    };
    attempt(() => {
      const started = screensaver.start({
        canvas, size, data, now: page.time().now, theme: page.theme(), notice: { shown: false }, moved() {},
      });
      running = started;
      picture = { tell: (what) => attempt(() => what(started)), end };
      started.frame(0);
      let shownFor = 0;
      let last: number | undefined;
      stopFrames = layer.eachFrame((time) => {
        last ??= time;
        if (time - last < leastFrameTime) return;
        shownFor += Math.min(mostFrameTime, time - last);
        last = time;
        attempt(() => started.frame(shownFor));
      });
      const tellEachMinute = () => {
        stopClock = clock.wait(page.time().untilNextMinute, () => attempt(() => {
          started.clock?.(page.time().now);
          tellEachMinute();
        }));
      };
      tellEachMinute();
    });
  }

  /** Shows the calendar at once. The layer stays, clear, for a touch that is not over. */
  function wake() {
    picture?.end();
    touched();
  }

  /** The waking touch is over, or a new picture takes the layer. */
  function letGoOfTouch() {
    if (!waking) return;
    waking.stopSettling?.();
    waking = undefined;
    layer.remove();
  }

  /** Follows the waking touch while the clear layer takes all of it: it is over a moment after its last lift. */
  function followWakingTouch(input: IdleInput) {
    waking ??= { down: new Set() };
    if (input.kind === "press") {
      // A lift the browser never told of does not hold the layer for ever.
      if (input.first) waking.down.clear();
      waking.down.add(input.pointer);
    } else if (input.kind === "lift") waking.down.delete(input.pointer);
    // A mouse that moves on after its click does not hold the layer either: only these begin the wait again.
    if (waking.stopSettling && !["press", "lift", "wheel"].includes(input.kind)) return;
    waking.stopSettling?.();
    waking.stopSettling = waking.down.size === 0 ? clock.wait(touchSettles, letGoOfTouch) : undefined;
  }

  inputs.listen((input) => {
    if (input.kind === "key down" || input.kind === "key press" || input.kind === "key up") return takeKey(input);
    if (picture) {
      if (input.kind === "press" || input.kind === "wheel" || input.kind === "click") {
        layer.turnClear();
        wake();
        followWakingTouch(input);
      } else if (input.kind === "input") {
        layer.remove();
        wake();
      }
      return "swallow";
    }
    touched();
    if (!waking || input.kind === "input") return undefined;
    followWakingTouch(input);
    return "swallow";
  });

  function takeKey(input: Extract<IdleInput, { kind: "key down" | "key press" | "key up" }>) {
    if (picture) {
      if (input.kind === "key down") {
        wakingKeys.add(input.key);
        layer.remove();
        wake();
      }
      return "swallow";
    }
    touched();
    // Pressed anew: the browser never told of its release.
    if (input.kind === "key down" && !input.repeats && wakingKeys.has(input.key)) wakingKeys.clear();
    if (wakingKeys.size === 0) return undefined;
    if (input.kind === "key down") wakingKeys.add(input.key);
    else if (input.kind === "key up") wakingKeys.delete(input.key);
    return "swallow";
  }

  page.listen((happened) => {
    if (happened === "left" || happened === "hidden") wakingKeys.clear();
    if (happened === "hidden" || (happened === "appearance changed" && page.wantsLessMotion())) {
      if (picture) {
        picture.end();
        layer.remove();
      }
      letGoOfTouch();
      look();
    } else if (happened === "shown") touched();
    else if (!picture) {
      if (happened !== "left") look();
    } else if (happened === "appearance changed") picture.tell((running) => running.theme?.(page.theme()));
    else if (happened === "resized") {
      const place = page.calendar()?.place;
      if (place) picture.tell((running) => running.resize?.(layer.size(), place));
    }
  });
  look();
}
