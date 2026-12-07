import { adminPage, errorMessage } from "./admin-view.ts";
import { linkBrowserScript } from "./browser-script.ts";
import { wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import { pairingDurationMinutes } from "./display-pairing.ts";

// The wall display's addresses, as the server's pages and request handling build them.
export const wallCalendarPath = "/wall/calendar";
export const wallEventsPath = "/wall/events";
export const newWallEventPath = wallEventsPath + "/new";
export const wallEventDetailsPath = wallEventsPath + "/view";
export const wallEventEditPath = wallEventsPath + "/edit";
export const wallEventDeletePath = wallEventsPath + "/delete";

export function wallCalendarUrl(month: string) {
  return `${wallCalendarPath}?month=${month}`;
}

export function wallEventUrl(path: string, id: string, month: string) {
  return `${path}?${new URLSearchParams({ event: id, month })}`;
}

export const wallScriptPath = "/wall/client.js";

export function connectDisplayPage(error?: string) {
  return adminPage("Connect this wall display", `
    <p ${wallHooks.clearCalendarSnapshot}>Enter the HTTPS server address for this installation.</p>
    ${errorMessage(error)}
    <form method="post" action="/wall/connect">
      <label>Server URL<input name="${wallFormFields.serverUrl}" type="url" required autocomplete="url" spellcheck="false" inputmode="url"></label>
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

// Every live wall page runs the same script: the small page behaviours and the connection module, which are browser
// source (ADR-0013), linked together with the line that hands them the page.
export const wallScript = linkBrowserScript("wall-page-behaviours.ts") + "\nstartWallPage(globalThis);\n";
