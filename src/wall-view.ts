import { adminPage, errorMessage } from "./admin-view.ts";
import { hookDataKey, hookSelector, wallHooks } from "./browser/wall-markup.ts";
import { pairingDurationMinutes } from "./display-pairing.ts";
import { wallSnapshotRefreshScript } from "./wall-snapshot.ts";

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

export const wallScript = `
const addressKey = "openskyframe.serverUrl";
try {
  if (document.querySelector("${hookSelector(wallHooks.pairedCalendar)}")) {
    localStorage.setItem(addressKey, location.origin);
  }
  const serverUrl = document.querySelector('input[name="serverUrl"]');
  if (serverUrl && localStorage.getItem(addressKey) === location.origin) {
    serverUrl.value = location.origin;
  }
} catch {
  // A browser that blocks local storage can still use the pairing cookie.
}

async function checkApproval() {
  try {
    const response = await fetch("/wall/pairing-status");
    if (response.status === 200) {
      location.replace("/wall/calendar");
      return;
    }
    if (response.status === 410) {
      location.replace("/wall");
      return;
    }
  } catch {
    // Retry when the server is reachable again.
  }
  setTimeout(checkApproval, 3000);
}

if (document.querySelector("${hookSelector(wallHooks.pairingCode)}")) checkApproval();

const eventEditor = document.querySelector("${hookSelector(wallHooks.eventEditor)}");
if (eventEditor) {
  const kind = eventEditor.querySelector('select[name="kind"]');
  const timingFields = eventEditor.querySelectorAll("${hookSelector(wallHooks.eventKind)}");
  function showTimingFields() {
    for (const fields of timingFields) {
      fields.hidden = fields.disabled = fields.dataset.${hookDataKey(wallHooks.eventKind)} !== kind.value;
    }
  }
  kind.addEventListener("change", showTimingFields);
  window.addEventListener("pageshow", showTimingFields);
  showTimingFields();
}
` + wallSnapshotRefreshScript;
