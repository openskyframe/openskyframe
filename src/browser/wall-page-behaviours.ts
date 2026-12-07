// What every live wall page runs: each small page behaviour is handed its part of the page, and then the
// connection module is started on it. The disconnected calendar page runs the connection module alone.
// Browser source (ADR-0013). With the browser adapters (wall-connection-browser.ts) this is the only place a wall
// page's script touches the browser itself. The Firefox suite is what proves it.
import { showEventTypeFields } from "./event-type-fields.ts";
import { awaitPairingApproval } from "./pairing-approval.ts";
import { rememberServerAddress } from "./server-address.ts";
import { wallSnapshotWorkerPath } from "./wall-addresses.ts";
import { connectBrowserWallDisplay } from "./wall-connection-browser.ts";
import { hookSelector, wallFormFields, wallHooks } from "./wall-markup.ts";
import type { BrowserWindow, PageElement } from "./wall-connection-browser.ts";

type Field = PageElement & { value: string; disabled: boolean };

/** The parts of a browser window a live wall page uses. A page passes its own global object. */
export type WallPageWindow = BrowserWindow & {
  location: { origin: string };
  fetch(path: string): Promise<{ status: number }>;
};

export function startWallPage(browser: WallPageWindow) {
  const find = (selector: string) => browser.document.querySelector(selector);

  rememberServerAddress({
    origin: browser.location.origin,
    showsMonthView: find(hookSelector(wallHooks.pairedCalendar)) !== null,
    addressField: find('input[name="' + wallFormFields.serverUrl + '"]') as Field | null,
    // Reading `localStorage` itself can throw, so it is read where the behaviour expects that.
    storage: () => browser.localStorage,
  });

  if (find(hookSelector(wallHooks.pairingCode))) {
    // The disconnected calendar page is installed while the display waits, so that it is there once the display is paired.
    const serviceWorker = "serviceWorker" in browser.navigator ? browser.navigator.serviceWorker : undefined;
    serviceWorker?.register(wallSnapshotWorkerPath, { scope: "/" }).catch(() => {
      // Pairing does not depend on it.
    });
    awaitPairingApproval({
      request: (path) => browser.fetch(path),
      open: (address) => browser.location.replace(address),
      later: (action, delay) => { browser.setTimeout(action, delay); },
    });
  }

  const eventEditor = find(hookSelector(wallHooks.eventEditor));
  const eventType = eventEditor?.querySelector('select[name="' + wallFormFields.kind + '"]') as Field | null | undefined;
  if (eventEditor && eventType) {
    showEventTypeFields({
      eventType,
      timingFields: eventEditor.querySelectorAll(hookSelector(wallHooks.eventKind)) as Iterable<Field>,
      whenPageShown: (listener) => browser.addEventListener("pageshow", listener),
    });
  }

  connectBrowserWallDisplay(browser);
}
