// When a wall display was last touched, kept from one page of it to the next. The live pages keep it through the idle
// module (idle-display.ts); the disconnected calendar page, which shows no screensaver, keeps it with countTouches.
// Browser source (ADR-0013).
import type { WallClock, WallStorage } from "./wall-connection.ts";

/** What the last touch is told by and kept in: the display's own clock and storage. */
export type TouchKeeping = { clock: Pick<WallClock, "now">; storage: Pick<WallStorage, "getItem" | "setItem"> };

const lastTouchKey = "openskyframe.lastTouch";

/** The least time between two writes of the last touch: a moving mouse is told of many times a second. */
const keepsTouchEvery = 1000;

export function keptLastTouch({ clock, storage }: TouchKeeping) {
  let lastTouch = 0;
  let keptTouch = 0;

  function keep(time: number) {
    lastTouch = time;
    keptTouch = time;
    try { storage.setItem(lastTouchKey, String(time)); } catch { /* Storage can be disabled: the page remembers it alone. */ }
  }

  return {
    /** The display is touched now. */
    touched() {
      lastTouch = clock.now();
      if (Math.abs(lastTouch - keptTouch) >= keepsTouchEvery) keep(lastTouch);
    },
    /** The latest touch of any page of this display. One later than the clock, which was set back, becomes now. */
    read() {
      let kept = 0;
      try { kept = Number(storage.getItem(lastTouchKey)) || 0; } catch { /* Storage can be disabled. */ }
      const latest = Math.max(kept, lastTouch);
      const now = clock.now();
      if (latest <= 0 || latest > now) keep(now);
      else lastTouch = latest;
      return lastTouch;
    },
  };
}

/** What counts as a touch, as a browser tells of it. */
export const touchEvents = ["pointerdown", "pointermove", "wheel", "click", "input", "keydown"];

/** Whether a pointer has moved since the last time: a browser also tells of one that rests while the page moves under it. */
export function pointerMoves() {
  let pointerAt = "";
  return ({ screenX, screenY }: { screenX: number; screenY: number }) => {
    const before = pointerAt;
    pointerAt = `${screenX} ${screenY}`;
    return pointerAt !== before;
  };
}

type TouchEvent = { type: string; isTrusted: boolean; screenX: number; screenY: number };
type TouchedWindow = { addEventListener(type: string, listener: (event: TouchEvent) => void, options: { capture: true; passive: true }): void };

/** Keeps the last touch of a page and does nothing else. The page is told of every touch as if nobody listened. */
export function countTouches(browser: TouchedWindow, keeping: TouchKeeping) {
  const { touched } = keptLastTouch(keeping);
  const moves = pointerMoves();
  for (const type of touchEvents) {
    browser.addEventListener(type, (event) => {
      // What a script does is not a touch.
      if (event.isTrusted && (type !== "pointermove" || moves(event))) touched();
    }, { capture: true, passive: true });
  }
}
