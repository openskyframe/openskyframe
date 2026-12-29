import { adminPage, errorMessage, fieldErrorAttributes, type PageError } from "./admin-view.ts";
import { linkBrowserScript } from "./browser-script.ts";
import { wallConnectPath, wallPairingPath, wallScriptPath } from "./browser/wall-addresses.ts";
import type { CalendarFallbackPage } from "./browser/calendar-fallback.ts";
import type { FallbackSelectors } from "./browser/form-fallback.ts";
import { hookSelector, wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import { pairingDurationMinutes } from "./display-pairing.ts";
import { escapeHtml, pageTitle } from "./page-shell.ts";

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

/** The heading of a calendar view's page whose wall script did not show the calendar. */
const calendarNotShownHeading = "Calendar not shown";

/**
 * What a calendar view's page runs besides, from its head: it says that the calendar is not shown when the wall script
 * did not get as far as undertaking to show it (browser/calendar-fallback.ts). Inline as the one of an event form is.
 */
export const calendarFallbackScript = linkBrowserScript("calendar-fallback.ts") + `\nsayCalendarNotShown(globalThis, ${JSON.stringify({
  fallback: hookSelector(wallHooks.calendarFallback),
  message: hookSelector(wallHooks.calendarNotShown),
  regions: `body > ${hookSelector(wallHooks.region)}`,
  title: pageTitle(calendarNotShownHeading),
} satisfies CalendarFallbackPage)});\n`;

/**
 * For the head of a calendar view's page: what its centre says should the wall script fail, laid out as the
 * disconnected calendar page's header is, and the script that puts it there. In a template nothing of it is on the page
 * until then. `address` is the page's own, which its button opens again.
 */
export function calendarFallback(address: string) {
  return `<template ${wallHooks.calendarNotShown}>
    <header>
      <div>
        <h1>${calendarNotShownHeading}</h1>
        <p class="connection" role="status">This page did not load completely.</p>
      </div>
      <div>
        <a class="retry" href="${escapeHtml(address)}">Open the calendar again</a>
      </div>
    </header>
  </template><script ${wallHooks.calendarFallback}>${calendarFallbackScript}</script>`;
}
