// What the wall page says to the packaged client's kiosk session, which powers the screen (#405, ADR-0017): that it goes
// dark, that it is awake again, that it is alive, and the idle settings the session goes on with while the page is silent.
// It says it to the client's own page server on the loopback address (src/client/idle-link.ts), which trusts nothing of it
// but where it comes from. The page waits for no answer, and does without one.
// Browser source (ADR-0013). The browser adapter is in kiosk-link-browser.ts. The client takes the address and the
// messages from here too.
import { clientHandoverMark } from "./wall-addresses.ts";
import type { IdleScreen } from "./idle-display.ts";
import type { IdleSettings } from "./idle-settings.ts";
import type { WallClock, WallStorage } from "./wall-connection.ts";

/** The packaged client's page server. The wall pages' policy lets them reach it, and nothing else beside their own server. */
export const kioskLinkOrigin = "http://127.0.0.1:47380";
/** Where the client's page server takes what the wall page says. */
export const kioskLinkPath = "/idle";

/** What of a wall display's idle settings the kiosk session needs to go on without the page. */
export type KioskIdleSettings = {
  /** Minutes after the last touch. Null for a display that shows its screensaver only. */
  darkAfterMinutes: number | null;
  /** Clock times such as 22:00, which differ and may cross midnight. */
  nightHours: { from: string; to: string } | null;
};

/** What the wall page says to the kiosk session. */
export type KioskMessage =
  /** The page is alive. The first one of a page, and the one after a change, say the display's idle settings. */
  | { kind: "heartbeat"; settings?: KioskIdleSettings }
  /** The page has gone dark. */
  | { kind: "dark" }
  /** The page has left dark. */
  | { kind: "awake" }
  /** The display has no idle settings any more: its pairing was revoked. */
  | { kind: "no settings" };

/** What of the display's own idle settings (#366) the kiosk session is told. The one place the session's are taken from. */
export function kioskIdleSettings({ whenIdle, darkAfterMinutes }: IdleSettings): KioskIdleSettings {
  return { darkAfterMinutes: whenIdle === "screensaver" ? null : darkAfterMinutes, nightHours: null };
}

const openedByClientKey = "openskyframe.openedByClient";
const heartbeatEvery = 60_000;

export type KioskLink = {
  /** The fragment of the page's address, with its "#", or "" when it has none. */
  fragment: string;
  storage: Pick<WallStorage, "getItem" | "setItem">;
  clock: Pick<WallClock, "wait">;
  /** Whether the display is paired. One that is not has no idle settings. */
  paired: boolean;
  /** The display's idle settings as they are now: the page can be told others while it is open. */
  idleSettings(): IdleSettings;
  /** Sends a message. Resolves with whether it was taken, and may as well fail or never end. */
  post(message: KioskMessage): Promise<boolean>;
};

/**
 * Starts telling the kiosk session of a page that the packaged client opened, by the mark it hands over, which is kept
 * for the pages after it. What it returns has the session told when the page goes dark and wakes. In any other browser
 * it says nothing, now or later, and returns nothing.
 */
export function kioskLink({ fragment, storage, clock, paired, idleSettings, post }: KioskLink): IdleScreen | undefined {
  let opened = new URLSearchParams(fragment.slice(1)).get(clientHandoverMark.parameter) === clientHandoverMark.value;
  try {
    if (opened) storage.setItem(openedByClientKey, "1");
    else opened = storage.getItem(openedByClientKey) !== null;
  } catch { /* A browser that keeps nothing knows it of the page that was handed over alone. */ }
  if (!opened) return undefined;

  async function say(message: KioskMessage) {
    try { return await post(message); } catch { return false; }
  }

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
    dark() { void say({ kind: "dark" }); },
    awake() { void say({ kind: "awake" }); },
    revoked() {
      stopHeartbeat();
      void say({ kind: "no settings" });
    },
  };
}
