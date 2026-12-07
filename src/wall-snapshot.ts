import { createHash } from "node:crypto";
import { linkBrowserScript } from "./browser-script.ts";
import { snapshotLifetime } from "./browser/calendar-snapshot.ts";
import { hookDataKey, hookSelector, wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import { wallCalendarUrl } from "./wall-paths.ts";

// The wall scripts append a month to this: the calendar address of an empty month.
const monthUrlPrefix = JSON.stringify(wallCalendarUrl(""));

export const wallSnapshotPath = "/wall/snapshot";
export const wallSnapshotWorkerPath = "/wall/snapshot-worker.js";
export { snapshotLifetime };

const networkTimeout = 4000;
const reconnectDelay = 3000;
// The snapshot rules are browser source (ADR-0013). What follows hands them the display's storage, lock and clock
// under the names the rest of these scripts use.
const snapshotStorage = linkBrowserScript("calendar-snapshot.ts") + `
const monthPattern = calendarMonthPattern;
const {
  keep: keepSnapshot, read: readSnapshot, lastKept: lastKeptSnapshot, clear: clearSnapshot,
  clearDisconnected: clearDisconnectedSnapshot, markDisconnected, wasDisconnected, withLock: withSnapshotLock,
} = snapshotStore({
  storage: {
    getItem: (key) => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
    removeItem: (key) => localStorage.removeItem(key),
  },
  lock: (name, action) => navigator.locks ? navigator.locks.request(name, action) : Promise.resolve().then(action),
  now: () => Date.now(),
});

// A disconnected calendar snapshot is read-only, so its events do not link anywhere.
function unwrapLinks(root) {
  for (const link of root.querySelectorAll("a")) link.replaceWith(...link.childNodes);
}
`;

export const wallSnapshotRefreshScript = snapshotStorage + `
if (document.querySelector("${hookSelector(wallHooks.clearCalendarSnapshot)}")) clearDisconnectedSnapshot(true);
const calendarPage = document.querySelector("${hookSelector(wallHooks.pairedCalendar)}");
const wallMutation = document.querySelector("${hookSelector(wallHooks.eventMutation)}");
const eventDetails = document.querySelector("${hookSelector(wallHooks.eventDetails)}");
const liveView = wallMutation ?? (calendarPage ?? eventDetails)?.closest("main");
let connectedViewReady = Promise.resolve(true);

function disconnectedCalendarUrl(month) {
  return "/wall/calendar?disconnected=1&month=" + month;
}

if (liveView) {
  const navigationStartedAt = Math.floor(Date.now() - performance.now());
  connectedViewReady = (async () => {
    if (calendarPage && "serviceWorker" in navigator) {
      const refreshedAt = Number(calendarPage.dataset.${hookDataKey(wallHooks.refreshedAt)});
      const month = calendarPage.dataset.${hookDataKey(wallHooks.pairedCalendar)};
      const snapshotCalendar = calendarPage.cloneNode(true);
      unwrapLinks(snapshotCalendar);
      const retained = await keepSnapshot({
        version: 1,
        title: document.querySelector("h1").textContent,
        month,
        calendarHtml: snapshotCalendar.innerHTML,
        refreshedAt,
        expiresAt: refreshedAt + snapshotLifetime,
      }, navigationStartedAt, true);
      if (!retained && wasDisconnected()) {
        location.replace(disconnectedCalendarUrl(month));
        return false;
      }
    } else {
      await clearDisconnectedSnapshot();
    }
    liveView.hidden = false;
    return true;
  })();
  addEventListener("pagehide", () => { liveView.hidden = true; });
  addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
}

function registerSnapshotWorker() {
  return navigator.serviceWorker.register(${JSON.stringify(wallSnapshotWorkerPath)}, { scope: "/" });
}

if ("serviceWorker" in navigator && document.querySelector("${hookSelector(wallHooks.pairingCode)}")) {
  registerSnapshotWorker().catch(() => {
    // Pairing does not depend on offline support.
  });
}
if (liveView && "serviceWorker" in navigator) {
  const registration = registerSnapshotWorker();
  const submitButton = wallMutation?.querySelector('[type="submit"]');
  const mutationStatus = document.querySelector("${hookSelector(wallHooks.mutationStatus)}");
  const mutationError = document.querySelector("${hookSelector(wallHooks.mutationError)}");
  const draft = wallMutation?.querySelector("${hookSelector(wallHooks.eventDraft)}");
  const reviewedEvent = document.querySelector("${hookSelector(wallHooks.reviewedEvent)}");
  const submitLabel = submitButton?.textContent;
  const action = wallMutation?.dataset.${hookDataKey(wallHooks.eventMutation)};
  const month = calendarPage?.dataset.${hookDataKey(wallHooks.pairedCalendar)} ?? wallMutation?.elements.${wallFormFields.month}.value ?? eventDetails?.dataset.${hookDataKey(wallHooks.detailsMonth)};
  const event = wallMutation?.elements.${wallFormFields.event}?.value ?? eventDetails?.dataset.${hookDataKey(wallHooks.detailsEvent)};
  let refreshing = false;
  let confirmingSubmit = false;
  let refreshTimer;
  let leaving = false;
  let latestRequest = 0;

  function leaveLiveView(url) {
    leaving = true;
    liveView.closest("main").hidden = true;
    if (url) location.replace(url);
    else location.reload();
  }

  function showMutationStatus(message, { blocked = message !== "", needsReview = false, offerReturn = false } = {}) {
    if (!submitButton) return;
    submitButton.disabled = blocked;
    submitButton.textContent = needsReview ? "Review current event" : submitLabel;
    submitButton.formNoValidate = needsReview;
    mutationStatus.querySelector("span").textContent = message;
    mutationStatus.querySelector("${hookSelector(wallHooks.returnToCalendar)}").hidden = !offerReturn;
    mutationStatus.hidden = message === "";
  }

  function showEventPanels(shown) {
    if (draft) draft.hidden = !shown.draft;
    if (reviewedEvent) reviewedEvent.hidden = !shown.reviewedEvent || !reviewedEvent.firstElementChild;
  }

  function signalConnectionLoss() {
    markDisconnected();
    if (wallMutation) {
      showEventPanels({ draft: !draft?.hidden, reviewedEvent: false });
      showMutationStatus("Calendar connection lost. " + action + " is unavailable.");
    } else {
      leaveLiveView(disconnectedCalendarUrl(month));
    }
  }

  async function requestSnapshot() {
    const params = new URLSearchParams({ month });
    if (event) {
      params.set("event", event);
      const eventRevision = wallMutation?.elements.${wallFormFields.revision}?.value ?? eventDetails.dataset.${hookDataKey(wallHooks.detailsRevision)};
      params.set("revision", eventRevision);
    }
    const requestedAt = Date.now();
    const request = ++latestRequest;
    const isCurrent = () => request === latestRequest && !leaving;
    try {
      const response = await fetch(${JSON.stringify(wallSnapshotPath)} + "?" + params, {
        cache: "no-store",
        signal: AbortSignal.timeout(${networkTimeout}),
      });
      if (!isCurrent()) return false;
      if (response.status === 403) {
        leaving = true;
        liveView.closest("main").hidden = true;
        await clearDisconnectedSnapshot(true);
        location.replace("/wall");
        return false;
      }
      if (!response.ok) {
        showEventPanels({ draft: !draft?.hidden, reviewedEvent: false });
        showMutationStatus("The calendar server is unavailable. " + action + " is paused.");
        return false;
      }
      const snapshot = await response.json();
      const calendarRevision = snapshot.revision;
      if (!isCurrent() || !await keepSnapshot(snapshot, requestedAt, true) || !isCurrent()) return false;
      if (snapshot.eventState === "restricted") {
        leaveLiveView(${monthUrlPrefix} + month);
      } else if (calendarPage && calendarRevision !== calendarPage.dataset.${hookDataKey(wallHooks.calendarRevision)}) {
        leaveLiveView();
      } else if (eventDetails && (snapshot.eventState !== "current" || String(snapshot.canEdit) !== eventDetails.dataset.${hookDataKey(wallHooks.detailsCanEdit)})) {
        leaveLiveView();
      } else if (wallMutation) {
        showEventPanels({ draft: snapshot.eventState !== "missing", reviewedEvent: snapshot.eventState === "current" });
        if (snapshot.eventState === "missing") {
          showMutationStatus("Event no longer available.", { blocked: true, offerReturn: true });
        } else if (snapshot.canEdit !== true) {
          showMutationStatus("Calendar is read-only. " + action + " is unavailable.");
        } else if (snapshot.eventState === "changed") {
          showMutationStatus("Another wall display changed this event.", { blocked: false, needsReview: true });
        } else {
          showMutationStatus("");
        }
      }
      return snapshot.canEdit === true;
    } catch {
      if (isCurrent()) signalConnectionLoss();
      return false;
    }
  }

  async function refreshSnapshot() {
    if (refreshing || leaving) return;
    clearTimeout(refreshTimer);
    if (confirmingSubmit) {
      refreshTimer = setTimeout(refreshSnapshot, ${reconnectDelay});
      return;
    }
    refreshing = true;
    try {
      await requestSnapshot();
    } finally {
      refreshing = false;
      if (!leaving) refreshTimer = setTimeout(refreshSnapshot, submitButton?.disabled ? ${reconnectDelay} : 15_000);
    }
  }

  async function submitEventChange() {
    try {
      const response = await fetch(wallMutation.action, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: new URLSearchParams(new FormData(wallMutation)),
        cache: "no-store",
        signal: AbortSignal.timeout(${networkTimeout}),
      });
      if (response.ok) {
        const { location } = await response.json();
        leaveLiveView(location);
        return;
      }
      if (response.status === 403 || response.status === 404) {
        await requestSnapshot();
        return;
      }
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const currentEvent = page.querySelector("${hookSelector(wallHooks.reviewedEvent)}");
      const currentRevision = page.querySelector('input[name="${wallFormFields.revision}"]');
      if (response.status === 409 && currentEvent && currentRevision) {
        reviewedEvent.replaceChildren(...currentEvent.childNodes);
        wallMutation.elements.${wallFormFields.revision}.value = currentRevision.value;
        showEventPanels({ draft: true, reviewedEvent: true });
        showMutationStatus("");
      }
      mutationError.textContent = page.querySelector("${hookSelector(wallHooks.mutationError)}")?.textContent
        || "The calendar server did not accept this change.";
      mutationError.hidden = false;
    } catch {
      signalConnectionLoss();
    }
  }

  if (submitButton) {
    let confirmedOnline = false;
    wallMutation.addEventListener("submit", async (event) => {
      if (confirmedOnline) return;
      event.preventDefault();
      if (submitButton.disabled || confirmingSubmit || leaving) return;
      confirmingSubmit = true;
      try {
        if (await requestSnapshot() && !submitButton.disabled && !leaving) {
          if (wallMutation.elements.${wallFormFields.event}) {
            await submitEventChange();
          } else {
            confirmedOnline = true;
            wallMutation.requestSubmit(submitButton);
          }
        }
      } finally {
        confirmedOnline = confirmingSubmit = false;
      }
    });
  }

  Promise.all([registration.then(() => navigator.serviceWorker.ready), connectedViewReady]).then(([, ready]) => {
    if (!ready) return;
    addEventListener("offline", () => {
      if (leaving) return;
      latestRequest++;
      signalConnectionLoss();
    });
    addEventListener("online", refreshSnapshot);
    refreshSnapshot();
  }).catch(() => {
    // The online calendar works without a service worker.
  });
}
`;

const disconnectedMonthScript = snapshotStorage + `
const title = document.querySelector("h1");
const status = document.querySelector("${hookSelector(wallHooks.connectionMessage)}");
const calendar = document.querySelector("${hookSelector(wallHooks.snapshotCalendar)}");
const refresh = document.querySelector("${hookSelector(wallHooks.refresh)}");
const refreshTime = refresh.querySelector("time");
let shownRefresh;
let expiryTimer;
const firstWallTime = Date.now();
const firstMonotonicTime = performance.now();
let reconnectTimer;
let reconnecting = false;
let checkingConnection = false;

markDisconnected();

async function checkConnection() {
  if (reconnecting || checkingConnection) return;
  clearTimeout(reconnectTimer);
  checkingConnection = true;
  try {
    const response = await fetch("/wall/pairing-status", {
      cache: "no-store",
      signal: AbortSignal.timeout(${networkTimeout}),
    });
    if (![200, 204, 410].includes(response.status)) return;

    const month = lastKeptSnapshot()?.month ?? new URLSearchParams(location.search).get("month");
    reconnecting = true;
    clearTimeout(expiryTimer);
    calendar.replaceChildren();
    calendar.hidden = refresh.hidden = true;
    refreshTime.removeAttribute("datetime");
    refreshTime.textContent = "";
    title.textContent = "Reconnecting";
    status.textContent = "Checking calendar access…";
    await clearDisconnectedSnapshot(true);
    const calendarUrl = month && monthPattern.test(month) ? ${monthUrlPrefix} + month : "/wall/calendar";
    location.replace(response.status === 200 ? calendarUrl : "/wall");
  } catch {
    // Continue showing the last authorized snapshot while the server is unreachable.
  } finally {
    checkingConnection = false;
    if (!reconnecting) reconnectTimer = setTimeout(checkConnection, ${reconnectDelay});
  }
}

function showConnectionLoss() {
  clearSnapshot();
  shownRefresh = undefined;
  title.textContent = "Connection lost";
  document.title = "Connection lost · OpenSkyframe";
  status.textContent = "The local server is unreachable.";
  refresh.hidden = calendar.hidden = true;
  refreshTime.removeAttribute("datetime");
  refreshTime.textContent = "";
  calendar.replaceChildren();
}

function checkSnapshot() {
  return withSnapshotLock(updateDisconnectedView);
}

function updateDisconnectedView() {
  if (reconnecting) return;
  clearTimeout(expiryTimer);
  const snapshot = readSnapshot();
  const now = Date.now();
  const clockWentBack = now - firstWallTime + 1000 < performance.now() - firstMonotonicTime;
  if (!snapshot || clockWentBack) {
    showConnectionLoss();
    return;
  }

  try {
    localStorage.setItem(snapshotKey, JSON.stringify({ ...snapshot, checkedAt: now }));
  } catch {
    showConnectionLoss();
    return;
  }
  if (shownRefresh !== snapshot.refreshedAt) {
    title.textContent = snapshot.title;
    document.title = snapshot.title + " · OpenSkyframe";
    status.textContent = "Disconnected · Read-only";
    const refreshedAt = new Date(snapshot.refreshedAt);
    refreshTime.dateTime = refreshedAt.toISOString();
    refreshTime.textContent = new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium", timeStyle: "short",
    }).format(refreshedAt);
    calendar.innerHTML = snapshot.calendarHtml;
    unwrapLinks(calendar);
    refresh.hidden = calendar.hidden = false;
    shownRefresh = snapshot.refreshedAt;
  }
  const remaining = snapshotLifetime - (now - snapshot.requestedAt);
  expiryTimer = setTimeout(checkSnapshot, Math.min(60_000, remaining));
}

addEventListener("pagehide", () => {
  calendar.hidden = true;
  shownRefresh = undefined;
});
addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
  else checkSnapshot();
});
addEventListener("online", checkConnection);
document.querySelector("${hookSelector(wallHooks.retryWall)}").addEventListener("click", (event) => {
  event.preventDefault();
  checkConnection();
});
addEventListener("storage", (event) => {
  if (event.key === invalidationKey || (event.key === snapshotKey && event.newValue === null)) checkSnapshot();
});
document.addEventListener("visibilitychange", checkSnapshot);
checkSnapshot();
checkConnection();
`;

export function wallSnapshotWorker(renderOfflinePage: (script: string) => string, wallPaths: string[]) {
  const offlinePage = renderOfflinePage(disconnectedMonthScript);
  const scriptHash = createHash("sha256").update(disconnectedMonthScript).digest("base64");
  const offlineHeaders = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
  };
  return `
self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
const wallPaths = new Set(${JSON.stringify(wallPaths)});

function disconnectedResponse() {
  return new Response(${JSON.stringify(offlinePage)}, { headers: ${JSON.stringify(offlineHeaders)} });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.mode !== "navigate" || request.method !== "GET" || url.origin !== self.location.origin
    || !wallPaths.has(url.pathname)) return;
  if (url.pathname === "/wall/calendar" && url.searchParams.get("disconnected") === "1") {
    event.respondWith(Promise.resolve(disconnectedResponse()));
  } else {
    event.respondWith(fetch(request, { signal: AbortSignal.timeout(${networkTimeout}) }).catch(disconnectedResponse));
  }
});
`;
}
