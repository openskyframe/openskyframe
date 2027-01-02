// What the disconnected calendar page runs: the connection module, and the idle module with the built-in screensaver,
// whichever one is chosen for the live pages, since this page has to work with the server unreachable.
// Browser source (ADR-0013). The Firefox suite is what proves it.
import { eventDrafts } from "./event-drafts.ts";
import { fallingPieces } from "./falling-pieces.ts";
import { slicedReckoner } from "./falling-reckoner-browser.ts";
import { startBrowserIdleDisplay } from "./idle-display-browser.ts";
import { openedByClient } from "./kiosk-link.ts";
import { giveBrowserSignsOfLife } from "./signs-of-life-browser.ts";
import { browserClock, browserSession, browserStorage, connectBrowserWallDisplay, resizeWatcher } from "./wall-connection-browser.ts";
import type { ReckoningWindow } from "./falling-reckoner-browser.ts";
import type { IdleWindow } from "./idle-display-browser.ts";
import type { BrowserWindow, PageElement } from "./wall-connection-browser.ts";

/** Starts the page's script. The page passes its own global object. */
export function startDisconnectedPage(browser: BrowserWindow) {
  // So that a packaged client does not take a lost server for a Firefox that hangs.
  if (openedByClient({ fragment: "", storage: browserStorage(browser) })) giveBrowserSignsOfLife(browser);
  const [clock, whenResized] = [browserClock(browser), resizeWatcher(browser)];
  const idleness = startBrowserIdleDisplay(browser as unknown as IdleWindow, {
    clock,
    storage: browserStorage(browser),
    session: browserSession(browser),
    // The page states it with the kept snapshot. Until then there is no calendar on it.
    displayTimeAtRefresh: clock.now(),
    whenResized: (elements) => whenResized(elements as PageElement[]),
  }, fallingPieces(slicedReckoner(browser as unknown as ReckoningWindow)));
  connectBrowserWallDisplay(browser, eventDrafts({ clock, session: browserSession(browser) }), idleness);
}
