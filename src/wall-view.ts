import { createHash } from "node:crypto";
import { adminPage, errorMessage, fieldErrorAttributes, type PageError } from "./admin-view.ts";
import { inScopeOfItsOwn, linkBrowserScript } from "./browser-script.ts";
import { pairingCodeWarning } from "./browser/pairing-approval.ts";
import { wallConnectPath, wallFallingWorkerPath, wallNewPairingCodePath, wallPairingPath, wallScriptPath } from "./browser/wall-addresses.ts";
import type { CalendarFallbackPage } from "./browser/calendar-fallback.ts";
import type { FormFallbackPage } from "./browser/form-fallback.ts";
import { calendarNotShownParts, hookSelector, wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import { calendarRetryTimes, longestDeparture } from "./browser/wall-connection-timing.ts";
import { pairingDurationMinutes, shownPairingCode } from "./display-pairing.ts";
import { escapeHtml } from "./page-shell.ts";

/** The page a wall display asks to be paired from. `serverUrl` is the address its person already entered, once it was checked. */
export function connectDisplayPage(error?: PageError<typeof wallFormFields.serverUrl>, serverUrl?: string) {
  return adminPage("Connect this wall display", `
    <p ${wallHooks.clearCalendarSnapshot}>Enter the HTTPS server address for this installation.</p>
    ${errorMessage(error?.message)}
    <form method="post" action="${wallConnectPath}">
      <label>Server URL<input name="${wallFormFields.serverUrl}" type="url" required autocomplete="url" spellcheck="false" inputmode="url"${serverUrl === undefined ? "" : ` value="${escapeHtml(serverUrl)}"`}${fieldErrorAttributes(error?.field === wallFormFields.serverUrl)}></label>
      <button type="submit">Connect display</button>
    </form>`, wallScriptPath);
}

const newCodeButton = '<button type="submit">Show a new code</button>';

/**
 * The page of a wall display that shows its pairing code, which has `left` milliseconds. The server says how long that is
 * as the script does, so that a browser without scripts reads it by choosing Check approval.
 */
export function waitingForDisplayApprovalPage({ code, left }: { code: string; left: number }, error?: PageError) {
  return adminPage("Pair this wall display", `
    <p ${wallHooks.clearCalendarSnapshot}>Approve this code in Household administration. It works for ${pairingDurationMinutes} minutes after it is first shown.</p>
    ${errorMessage(error?.message)}
    <output ${wallHooks.pairingCode}><code>${shownPairingCode(code)}</code></output>
    <div role="status" ${wallHooks.pairingCodeWarning}="${left}">${pairingCodeWarning(left)}</div>
    <p>This page opens the calendar when the administrator approves the display. If it does not, choose Check approval.</p>
    <form method="post" action="${wallNewPairingCodePath}" class="actions pairing-actions">
      ${newCodeButton}
      <a class="cancel" href="${wallPairingPath}">Check approval</a>
    </form>`, wallScriptPath);
}

/** The page of a wall display whose pairing code expired before it was approved. One press gets it another. */
export function pairingCodeExpiredPage(error?: PageError) {
  return adminPage("Pairing code expired", `
    <p ${wallHooks.clearCalendarSnapshot}>This wall display was not approved in time. A new code works for ${pairingDurationMinutes} minutes.</p>
    ${errorMessage(error?.message)}
    <form method="post" action="${wallNewPairingCodePath}" ${wallHooks.pairingCodeExpired}>
      ${newCodeButton}
    </form>`, wallScriptPath);
}

/** The worker that reckons the rounds of the built-in screensaver for a live wall page (ADR-0025). */
export const fallingWorkerScript = linkBrowserScript("falling-round.worker.ts") + "\nreckonForPage(self);\n";
/** Says which worker it is. A page that is held under the picture while the server is updated asks for the one it knows, and gets no other. */
export const fallingWorkerVersion = createHash("sha256").update(fallingWorkerScript).digest("hex").slice(0, 16);

// Every live wall page runs the same script: the small page behaviours and the connection module, which are browser
// source (ADR-0013), linked together with the line that hands them the page.
export const wallScript = linkBrowserScript("wall-page-behaviours.ts") + `\nstartWallPage(globalThis, ${JSON.stringify(`${wallFallingWorkerPath}?version=${fallingWorkerVersion}`)});\n`;

/**
 * What an event form's page runs besides, from before its form: it shows the form when the wall script did not get as
 * far as undertaking to (browser/form-fallback.ts). It is a script of its own, inline, so that it is there whatever
 * becomes of the wall script and of the rest of the page, and in a scope of its own, since both declare the same names.
 */
export const formFallbackScript = inScopeOfItsOwn(linkBrowserScript("form-fallback.ts") + `\nshowFormWithoutWallScript(globalThis, ${JSON.stringify({
  fallback: hookSelector(wallHooks.formFallback),
  form: `form${hookSelector(wallHooks.eventMutation)}`,
  afterForm: hookSelector(wallHooks.calendarBehind),
  status: hookSelector(wallHooks.mutationStatus),
  statusText: `${hookSelector(wallHooks.mutationStatus)} span`,
  returnToCalendar: hookSelector(wallHooks.returnToCalendar),
  longestDeparture,
} satisfies FormFallbackPage)});`);

/**
 * What a calendar view's page runs besides, from its head: it says that the calendar is not shown when the wall script
 * did not get as far as undertaking to show it (browser/calendar-fallback.ts). Inline as the one of an event form is,
 * and in a scope of its own, since the wall script declares the same names.
 */
export const calendarFallbackScript = inScopeOfItsOwn(linkBrowserScript("calendar-fallback.ts") + `\nsayCalendarNotShown(globalThis, ${JSON.stringify({
  fallback: hookSelector(wallHooks.calendarFallback), ...calendarNotShownParts, ...calendarRetryTimes,
} satisfies CalendarFallbackPage)});`);

/**
 * For the head of a calendar view's page: what its centre says should the wall script fail, laid out as the
 * disconnected calendar page's header is, and the script that puts it there. In a template nothing of it is on the page
 * until then. `address` is the page's own, which its button opens again.
 */
export function calendarFallback(address: string) {
  return `<template ${wallHooks.calendarNotShown}>
    <header>
      <div>
        <h1>Calendar not shown</h1>
        <p class="connection" role="status">This page did not load completely.</p>
      </div>
      <div>
        <a class="retry" href="${escapeHtml(address)}">Open the calendar again</a>
      </div>
    </header>
  </template><script ${wallHooks.calendarFallback}>${calendarFallbackScript}</script>`;
}
