// When a wall display was last touched, kept from one page of it to the next by the idle module (idle-display.ts).
// A page that somebody opens, or that opens as the display starts, counts as a touch. One that the wall display puts in
// place of another by itself does not: the page before it leaves a mark that says so.
// Browser source (ADR-0013).
import type { WallClock, WallPage, WallStorage } from "./wall-connection.ts";

/** What the last touch is told by and kept in: the display's own clock and storage. */
export type TouchKeeping = { clock: Pick<WallClock, "now">; storage: Pick<WallStorage, "getItem" | "setItem"> };

/** What the mark is told by and left in: the display's own clock, and what the browser keeps for this one window. */
export type ReplacementMark = { clock: Pick<WallClock, "now">; session: Pick<WallStorage, "getItem" | "setItem" | "removeItem"> };

const replacedKey = "openskyframe.wall.replacedAt";

/**
 * How long after a page has left for another by itself the page that comes still counts as put in its place: more than the
 * 4 seconds a server that sends nothing is waited for, and time to start in. A page that takes longer to arrive over a
 * slow network counts as opened.
 */
export const longestReplacement = 10_000;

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

const darkSaidKey = "openskyframe.wall.darkSaid";

/** Kept for the window while the packaged client has not taken a word of awake (kiosk-link.ts): a page can be replaced meanwhile. An approved pairing leaves it to the calendar. */
export const awakeUntakenKey = "openskyframe.wall.awakeUntaken";

/** What was so as the page went dark, or as the screen behind a hidden one was told of dark. */
export type DarkSaid = {
  /** When that was, by the server's clock. */
  at: number;
  /** When the display had been touched last, by its own clock, and how long that was ago. */
  lastTouch: number;
  idleFor: number;
  /** The idle settings by which it was due, as JSON. */
  settings: string;
  /** The page had nobody to tell, as the disconnected calendar page. */
  untold?: boolean;
};

/**
 * That dark was the last thing to come of the pages of this window, so that a hidden one has a screen without power, and
 * what was so by then. It is kept for the window: a page that is hidden by that is replaced as its calendar changes, and
 * the one that comes counts as a touch of its own. A word of awake from before it that was never taken is out of date.
 */
export function keptDarkSaid(session: ReplacementMark["session"]) {
  let dark: DarkSaid | undefined;
  try {
    const kept = JSON.parse(session.getItem(darkSaidKey) ?? "null") as DarkSaid | null;
    if (typeof kept?.settings === "string") dark = kept;
  } catch { /* This page knows of its own dark alone. */ }
  return {
    /** Undefined with dark not the last word. */
    read: () => dark,
    said(now: DarkSaid) {
      dark = now;
      try {
        session.removeItem(awakeUntakenKey);
        session.setItem(darkSaidKey, JSON.stringify(now));
      } catch { /* As above. */ }
    },
    over() {
      dark = undefined;
      try { session.removeItem(darkSaidKey); } catch { /* As above. */ }
    },
  };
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
