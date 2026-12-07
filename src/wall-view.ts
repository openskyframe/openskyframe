import { adminPage, errorMessage } from "./admin-view.ts";
import { linkBrowserScript } from "./browser-script.ts";
import { hookSelector, wallHooks } from "./browser/wall-markup.ts";
import { pairingDurationMinutes } from "./display-pairing.ts";
import { wallConnectionEntry, wallConnectionStart, wallSnapshotWorkerPath } from "./wall-snapshot.ts";

export * from "./wall-paths.ts";

export const wallScriptPath = "/wall/client.js";

export function connectDisplayPage(error?: string) {
  return adminPage("Connect this wall display", `
    <p ${wallHooks.clearCalendarSnapshot}>Enter the HTTPS server address for this installation.</p>
    ${errorMessage(error)}
    <form method="post" action="/wall/connect">
      <label>Server URL<input name="serverUrl" type="url" required autocomplete="url" spellcheck="false" inputmode="url"></label>
      <button type="submit">Connect display</button>
    </form>`, wallScriptPath);
}

export function waitingForDisplayApprovalPage(code: string) {
  const formatted = `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
  return adminPage("Pair this wall display", `
    <p ${wallHooks.clearCalendarSnapshot}>Enter this code in Household administration within ${pairingDurationMinutes} minutes.</p>
    <output ${wallHooks.pairingCode}><code>${formatted}</code></output>
    <p>This page opens the calendar when the administrator approves the display.</p>
    <a href="/wall">Check approval</a>`, wallScriptPath);
}

// These page behaviours and the connection module are browser source (ADR-0013), linked together so that a module
// they share is in the script once. What follows hands each of them its page.
const wallPageBehaviours = linkBrowserScript(["server-address.ts", "pairing-approval.ts", "event-type-fields.ts", wallConnectionEntry]);

export const wallScript = wallPageBehaviours + `
rememberServerAddress({
  origin: location.origin,
  showsMonthView: document.querySelector("${hookSelector(wallHooks.pairedCalendar)}") !== null,
  addressField: document.querySelector('input[name="serverUrl"]'),
  storage: () => localStorage,
});

if (document.querySelector("${hookSelector(wallHooks.pairingCode)}")) {
  // The disconnected calendar page is installed while the display waits, so that it is there once the display is paired.
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register(${JSON.stringify(wallSnapshotWorkerPath)}, { scope: "/" }).catch(() => {
      // Pairing does not depend on it.
    });
  }
  awaitPairingApproval({
    request: (path) => fetch(path),
    open: (address) => location.replace(address),
    later: (action, delay) => { setTimeout(action, delay); },
  });
}

const eventEditor = document.querySelector("${hookSelector(wallHooks.eventEditor)}");
if (eventEditor) {
  showEventTypeFields({
    eventType: eventEditor.querySelector('select[name="kind"]'),
    timingFields: eventEditor.querySelectorAll("${hookSelector(wallHooks.eventKind)}"),
    whenPageShown: (listener) => window.addEventListener("pageshow", listener),
  });
}
` + wallConnectionStart;
