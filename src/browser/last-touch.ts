// When a wall display was last touched, kept from one page of it to the next. The live pages keep it through the idle
// module (idle-display.ts); the disconnected calendar page, which shows no screensaver, keeps it with countTouches.
// A page that somebody opens, or that opens as the display starts, counts as a touch. One that the wall display puts in
// place of another by itself does not: the page before it leaves a mark that says so.
// Browser source (ADR-0013).
import type { WallClock, WallPage, WallStorage } from "./wall-connection.ts";

/** What the last touch is told by and kept in: the display's own clock and storage. */
export type TouchKeeping = { clock: Pick<WallClock, "now">; storage: Pick<WallStorage, "getItem" | "setItem"> };

/** What the mark is told by and left in: the display's own clock, and what the browser keeps for this one window. */
export type ReplacementMark = { clock: Pick<WallClock, "now">; session: Pick<WallStorage, "getItem" | "setItem" | "removeItem"> };

const replacedKey = "openskyframe.wall.replacedAt";

/** The longest a page takes to come in place of another: the 4 seconds the server has to answer, and time to start in. */
const longestReplacement = 10_000;

/**
 * A page that leaves the mark as it goes to another by itself. It leaves none while it is hidden: whatever comes then is
 * seen for the first time when the display is shown again, as when its screen has power again, and is awake.
 */
export function markReplacements<Page extends Pick<WallPage, "goTo" | "reload">>(page: Page, hidden: () => boolean, { clock, session }: ReplacementMark): Page {
  function mark() {
    if (hidden()) return;
    try { session.setItem(replacedKey, String(clock.now())); } catch { /* The next page counts as opened. */ }
  }
  return {
    ...page,
    goTo(url, keepsPlace) { mark(); page.goTo(url, keepsPlace); },
    reload() { mark(); page.reload(); },
  };
}

/**
 * Whether this page came in place of another by itself, just now. The mark is taken away, whatever it says. One that is
 * old was left before a crash or by a page the browser did not leave: whenever it is not sure, the page was opened.
 */
export function cameByItself({ clock, session }: ReplacementMark) {
  try {
    const mark = session.getItem(replacedKey);
    session.removeItem(replacedKey);
    const age = clock.now() - Number(mark);
    return mark !== null && age >= 0 && age <= longestReplacement;
  } catch {
    return false;
  }
}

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
type TouchedWindow = {
  document: { hidden: boolean; addEventListener(type: "visibilitychange", listener: () => void): void };
  addEventListener(type: string, listener: (event: TouchEvent) => void, options: { capture: true; passive: true }): void;
};

/**
 * Keeps the last touch of a page, its opening and its being shown again among them as on a live page, and does nothing
 * else. The page is told of every touch as if nobody listened.
 */
export function countTouches(browser: TouchedWindow, keeping: TouchKeeping & ReplacementMark) {
  const { touched } = keptLastTouch(keeping);
  if (!cameByItself(keeping)) touched();
  browser.document.addEventListener("visibilitychange", () => { if (!browser.document.hidden) touched(); });
  const moves = pointerMoves();
  for (const type of touchEvents) {
    browser.addEventListener(type, (event) => {
      // What a script does is not a touch.
      if (event.isTrusted && (type !== "pointermove" || moves(event))) touched();
    }, { capture: true, passive: true });
  }
}
