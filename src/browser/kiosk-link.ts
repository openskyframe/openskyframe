// What the wall page says to the packaged client's kiosk session, which powers the screen (#405, ADR-0017): that it goes
// dark, that it is awake again, that it is alive, and the idle settings the session goes on with while the page is silent.
// It says it to the client's own page server on the loopback address (src/client/idle-link.ts), which trusts nothing of it
// but where it comes from. The page waits for no answer, and does without one.
// Browser source (ADR-0013). The browser adapter is in kiosk-link-browser.ts. The client takes the address and the
// messages from here too.
import { awakeUntakenKey } from "./last-touch.ts";
import { clientHandoverMark } from "./wall-addresses.ts";
import type { IdleScreen } from "./idle-display.ts";
import type { IdleSettings, NightHours } from "./idle-settings.ts";
import type { WallClock, WallStorage } from "./wall-connection.ts";

/** The packaged client's page server. The wall pages' policy lets them reach it, and nothing else beside their own server. */
export const kioskLinkOrigin = "http://127.0.0.1:47380";
/** Where the client's page server takes what the wall page says. */
export const kioskLinkPath = "/idle";

/** What of a wall display's idle settings the kiosk session needs to go on without the page. */
export type KioskIdleSettings = {
  /** Minutes after the last touch. Null for a display that shows its screensaver only. */
  darkAfterMinutes: number | null;
  /** Clock times such as 22:00 in the household's timezone, which differ and may cross midnight. */
  nightHours: NightHours | null;
};

/** What the wall page says to the kiosk session. */
export type KioskMessage =
  /** The page is alive. The first one of a page, and the one after a change, say the display's idle settings. */
  | { kind: "heartbeat"; settings?: KioskIdleSettings }
  /** The page has gone dark. */
  | { kind: "dark" }
  /** The page has left dark. It is said until it is taken. */
  | { kind: "awake" }
  /** The display has no idle settings any more: its pairing was revoked. */
  | { kind: "no settings" }
  /** The page runs, and the page leaves: what tells it from a Firefox that hangs (signs-of-life.ts). `page` is an id of its own. */
  | { kind: "alive"; page: string }
  | { kind: "leaving"; page: string };

/** What of the display's own idle settings (#366) the kiosk session is told. The one place the session's are taken from. */
export function kioskIdleSettings({ whenIdle, darkAfterMinutes, nightHours }: IdleSettings): KioskIdleSettings {
  return { darkAfterMinutes: whenIdle === "screensaver" ? null : darkAfterMinutes, nightHours: nightHours ?? null };
}

const openedByClientKey = "openskyframe.openedByClient";
const heartbeatEvery = 60_000;

/** How soon a word of awake that was not taken is said again: later each time, up to the last. */
const awakeAgainFirst = 2_000;
const awakeAgainAtMost = 60_000;
/** How long an answer to it is waited for: longer than the browser adapter waits, so that no two are under way. */
const awakeAnswerWithin = 15_000;

export type KioskLink = {
  /** The fragment of the page's address, with its "#", or "" when it has none. */
  fragment: string;
  storage: Pick<WallStorage, "getItem" | "setItem">;
  /** What the browser keeps for this window alone. */
  session: Pick<WallStorage, "getItem" | "setItem" | "removeItem">;
  clock: Pick<WallClock, "wait">;
  /** Whether the display is paired. One that is not has no idle settings. */
  paired: boolean;
  /** The display's idle settings as they are now: the page can be told others while it is open. */
  idleSettings(): IdleSettings;
  /** Sends a message. Resolves with whether it was taken, and may as well fail or never end. */
  post(message: KioskMessage): Promise<boolean>;
};

/** Whether the packaged client opened this page or one before it, by the mark it hands over, which is kept for the pages after it. */
export function openedByClient({ fragment, storage }: Pick<KioskLink, "fragment"> & { storage: Pick<WallStorage, "getItem" | "setItem"> }) {
  let opened = new URLSearchParams(fragment.slice(1)).get(clientHandoverMark.parameter) === clientHandoverMark.value;
  try {
    if (opened) storage.setItem(openedByClientKey, "1");
    else opened = storage.getItem(openedByClientKey) !== null;
  } catch { /* A browser that keeps nothing knows it of the page that was handed over alone. */ }
  return opened;
}

/**
 * Starts telling the kiosk session of a page that the packaged client opened. What it returns has the session told when the page goes dark and wakes. In any other browser
 * it says nothing, now or later, and returns nothing.
 */
export function kioskLink({ fragment, storage, session, clock, paired, idleSettings, post }: KioskLink): IdleScreen | undefined {
  if (!openedByClient({ fragment, storage })) return undefined;

  async function say(message: KioskMessage) {
    try { return await post(message); } catch { return false; }
  }

  /** Ends the wait for the next word of awake, and what the answer to the last would do. */
  let stopAwake = () => {};
  /** Says that the page is awake until that is taken: a screen that stays off for a lost word has nobody to touch it in the morning. */
  function sayAwake(again = awakeAgainFirst) {
    stopAwake();
    const later = () => sayAwake(Math.min(again * 2, awakeAgainAtMost));
    let stopWaiting = clock.wait(Math.max(again, awakeAnswerWithin), later);
    let waits = true;
    stopAwake = () => { waits = false; stopWaiting(); };
    void say({ kind: "awake" }).then((wasTaken) => {
      if (!waits) return;
      if (wasTaken) return endAwake();
      stopWaiting();
      stopWaiting = clock.wait(again, later);
    });
  }
  function endAwake() {
    stopAwake();
    try { session.removeItem(awakeUntakenKey); } catch { /* The next page may say it once more. */ }
  }
  // A page that is dark itself says so as it starts, before this.
  try { if (session.getItem(awakeUntakenKey) !== null) stopAwake = clock.wait(awakeAgainFirst, () => sayAwake()); } catch { /* None is known of. */ }

  /** The settings the session has taken from this page, as they were sent. */
  let taken = "";
  let stopHeartbeat = () => {};
  function heartbeat() {
    stopHeartbeat = clock.wait(heartbeatEvery, heartbeat);
    const settings = kioskIdleSettings(idleSettings());
    const sent = JSON.stringify(settings);
    if (sent === taken) void say({ kind: "heartbeat" });
    else void say({ kind: "heartbeat", settings }).then((wasTaken) => { if (wasTaken) taken = sent; });
  }
  if (paired) heartbeat();
  else void say({ kind: "no settings" });

  return {
    dark() {
      endAwake();
      void say({ kind: "dark" });
    },
    awake() {
      try { session.setItem(awakeUntakenKey, "1"); } catch { /* This page alone says it again. */ }
      sayAwake();
    },
    revoked() {
      stopHeartbeat();
      void say({ kind: "no settings" });
    },
  };
}
