import { adminPage, errorMessage, fieldErrorAttributes, type PageError } from "./admin-view.ts";
import { linkBrowserScript } from "./browser-script.ts";
import { wallConnectPath, wallPairingPath, wallScriptPath } from "./browser/wall-addresses.ts";
import type { FallbackSelectors } from "./browser/form-fallback.ts";
import { hookSelector, wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import { pairingDurationMinutes } from "./display-pairing.ts";

export function connectDisplayPage(error?: PageError<typeof wallFormFields.serverUrl>) {
  return adminPage("Connect this wall display", `
    <p ${wallHooks.clearCalendarSnapshot}>Enter the HTTPS server address for this installation.</p>
    ${errorMessage(error?.message)}
    <form method="post" action="${wallConnectPath}">
      <label>Server URL<input name="${wallFormFields.serverUrl}" type="url" required autocomplete="url" spellcheck="false" inputmode="url"${fieldErrorAttributes(error?.field === wallFormFields.serverUrl)}></label>
      <button type="submit">Connect display</button>
    </form>`, wallScriptPath);
}

export function waitingForDisplayApprovalPage(code: string) {
  const formatted = `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
  return adminPage("Pair this wall display", `
    <p ${wallHooks.clearCalendarSnapshot}>Enter this code in Household administration within ${pairingDurationMinutes} minutes.</p>
    <output ${wallHooks.pairingCode}><code>${formatted}</code></output>
    <p>This page opens the calendar when the administrator approves the display.</p>
    <a href="${wallPairingPath}">Check approval</a>`, wallScriptPath);
}

// Every live wall page runs the same script: the small page behaviours and the connection module, which are browser
// source (ADR-0013), linked together with the line that hands them the page.
export const wallScript = linkBrowserScript("wall-page-behaviours.ts") + "\nstartWallPage(globalThis);\n";

/**
 * What an event form's page runs besides, from before its form: it shows the form when the wall script did not get as
 * far as undertaking to (browser/form-fallback.ts). It is a script of its own, inline, so that it is there whatever
 * becomes of the wall script and of the rest of the page.
 */
export const formFallbackScript = linkBrowserScript("form-fallback.ts") + `\nshowFormWithoutWallScript(globalThis, ${JSON.stringify({
  fallback: hookSelector(wallHooks.formFallback),
  form: `form${hookSelector(wallHooks.eventMutation)}`,
  afterForm: hookSelector(wallHooks.calendarBehind),
  status: hookSelector(wallHooks.mutationStatus),
  statusText: `${hookSelector(wallHooks.mutationStatus)} span`,
  returnToCalendar: hookSelector(wallHooks.returnToCalendar),
} satisfies FallbackSelectors)});\n`;
