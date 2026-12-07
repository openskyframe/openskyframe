import { createHash } from "node:crypto";
import { calendarMonthPattern } from "./calendar-date.ts";
import { wallCalendarUrl } from "./wall-paths.ts";

// The wall scripts append a month to this: the calendar address of an empty month.
const monthUrlPrefix = JSON.stringify(wallCalendarUrl(""));

export const wallSnapshotPath = "/wall/snapshot";
export const wallSnapshotWorkerPath = "/wall/snapshot-worker.js";
export const snapshotLifetime = 24 * 60 * 60 * 1000;

const networkTimeout = 4000;
const reconnectDelay = 3000;
const snapshotStorage = `
const snapshotKey = "openskyframe.disconnectedCalendar";
const snapshotLifetime = ${snapshotLifetime};
const invalidationKey = snapshotKey + ".invalidatedAt";
const disconnectedKey = snapshotKey + ".disconnected";
const monthPattern = ${calendarMonthPattern};

function withSnapshotLock(action) {
  return navigator.locks ? navigator.locks.request(snapshotKey, action) : Promise.resolve().then(action);
}

function validSnapshot(value) {
  return value?.version === 1 && typeof value.title === "string" && typeof value.calendarHtml === "string"
    && (value.month === undefined || (typeof value.month === "string" && monthPattern.test(value.month)))
    && Number.isSafeInteger(value.refreshedAt) && value.refreshedAt > 0
    && Number.isSafeInteger(value.expiresAt) && value.expiresAt - value.refreshedAt === snapshotLifetime;
}

function readSnapshot() {
  try {
    const value = JSON.parse(localStorage.getItem(snapshotKey));
    const invalidatedAt = Number(localStorage.getItem(invalidationKey)) || 0;
    if (validSnapshot(value) && Number.isSafeInteger(value.requestedAt) && value.requestedAt > invalidatedAt
      && Number.isSafeInteger(value.checkedAt) && value.checkedAt >= value.requestedAt
      && value.checkedAt - value.requestedAt < snapshotLifetime) return value;
  } catch {
    // A display with unavailable or corrupt storage has no usable snapshot.
  }
  return undefined;
}

function clearSnapshot() {
  try { localStorage.removeItem(snapshotKey); } catch { /* Storage can be disabled. */ }
}
function invalidateSnapshot(cutoff = Date.now()) {
  try {
    const invalidatedAt = Number(localStorage.getItem(invalidationKey)) || 0;
    localStorage.setItem(invalidationKey, String(Math.max(cutoff, invalidatedAt)));
    localStorage.removeItem(disconnectedKey);
  } catch { /* Storage can be disabled. */ }
  clearSnapshot();
}

function markDisconnected() {
  try { localStorage.setItem(disconnectedKey, String(Date.now())); } catch { /* Storage can be disabled. */ }
}

function wasDisconnected() {
  try { return localStorage.getItem(disconnectedKey) !== null; } catch { return false; }
}

// A disconnected calendar snapshot is read-only, so its events do not link anywhere.
function unwrapLinks(root) {
  for (const link of root.querySelectorAll("a")) link.replaceWith(...link.childNodes);
}

function clearDisconnectedSnapshot(always = false) {
  return withSnapshotLock(() => {
    if (!always && !wasDisconnected()) return false;
    invalidateSnapshot();
    return true;
  }).catch(() => false);
}
`;

export const wallSnapshotRefreshScript = snapshotStorage + `
function keepSnapshot(snapshot, requestedAt, authorizedRefresh = false) {
  return withSnapshotLock(() => {
    const now = Date.now();
    if (!validSnapshot(snapshot) || now < requestedAt || now - requestedAt >= snapshotLifetime) return false;
    try {
      const invalidatedAt = Number(localStorage.getItem(invalidationKey)) || 0;
      if (requestedAt <= invalidatedAt) return false;
      const previous = readSnapshot();
      if (previous && now < previous.checkedAt) {
        clearSnapshot();
        return false;
      }
      if (previous && requestedAt < previous.requestedAt) return false;
      const disconnectedAt = localStorage.getItem(disconnectedKey);
      if (disconnectedAt !== null) {
        if (!authorizedRefresh || requestedAt <= Number(disconnectedAt)) return false;
        // Purge the disconnected view and retain the fresh authorization in the same storage lock.
        invalidateSnapshot(requestedAt - 1);
      }

      // The server's clock labels the refresh. The browser measures its lifetime from request start.
      const { version, title, month, calendarHtml, refreshedAt, expiresAt } = snapshot;
      localStorage.setItem(snapshotKey, JSON.stringify({
        version, title, month, calendarHtml, refreshedAt, expiresAt, requestedAt, checkedAt: now,
      }));
    } catch { /* The live calendar remains usable if snapshots cannot be stored. */ }
    return true;
  });
}

if (document.querySelector("[data-clear-calendar-snapshot]")) clearDisconnectedSnapshot(true);
const calendarPage = document.querySelector("[data-paired-calendar]");
const wallMutation = document.querySelector("[data-event-mutation]");
const eventDetails = document.querySelector("[data-event-details]");
const liveView = wallMutation ?? (calendarPage ?? eventDetails)?.closest("main");
let connectedViewReady = Promise.resolve(true);

function disconnectedCalendarUrl(month) {
  return "/wall/calendar?disconnected=1&month=" + month;
}

if (liveView) {
  const navigationStartedAt = Math.floor(Date.now() - performance.now());
  connectedViewReady = (async () => {
    if (calendarPage && "serviceWorker" in navigator) {
      const refreshedAt = Number(calendarPage.dataset.refreshedAt);
      const month = calendarPage.dataset.pairedCalendar;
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

if ("serviceWorker" in navigator && document.querySelector("[data-pairing-code]")) {
  registerSnapshotWorker().catch(() => {
    // Pairing does not depend on offline support.
  });
}
if (liveView && "serviceWorker" in navigator) {
  const registration = registerSnapshotWorker();
  const submitButton = wallMutation?.querySelector('[type="submit"]');
  const mutationStatus = document.querySelector("[data-mutation-status]");
  const mutationError = document.querySelector("[data-mutation-error]");
  const draft = wallMutation?.querySelector("[data-event-draft]");
  const reviewedEvent = document.querySelector("[data-reviewed-event]");
  const submitLabel = submitButton?.textContent;
  const action = wallMutation?.dataset.eventMutation;
  const month = calendarPage?.dataset.pairedCalendar ?? wallMutation?.elements.month.value ?? eventDetails?.dataset.month;
  const event = wallMutation?.elements.event?.value ?? eventDetails?.dataset.event;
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
    mutationStatus.querySelector("[data-return-to-calendar]").hidden = !offerReturn;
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
      const eventRevision = wallMutation?.elements.revision?.value ?? eventDetails.dataset.revision;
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
      } else if (calendarPage && calendarRevision !== calendarPage.dataset.calendarRevision) {
        leaveLiveView();
      } else if (eventDetails && (snapshot.eventState !== "current" || String(snapshot.canEdit) !== eventDetails.dataset.canEdit)) {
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
      const currentEvent = page.querySelector("[data-reviewed-event]");
      const currentRevision = page.querySelector('input[name="revision"]');
      if (response.status === 409 && currentEvent && currentRevision) {
        reviewedEvent.replaceChildren(...currentEvent.childNodes);
        wallMutation.elements.revision.value = currentRevision.value;
        showEventPanels({ draft: true, reviewedEvent: true });
        showMutationStatus("");
      }
      mutationError.textContent = page.querySelector("[data-mutation-error]")?.textContent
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
          if (wallMutation.elements.event) {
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
const status = document.querySelector("[data-connection-message]");
const calendar = document.querySelector("[data-snapshot-calendar]");
const refresh = document.querySelector("[data-refresh]");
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

    const month = readSnapshot()?.month ?? new URLSearchParams(location.search).get("month");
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
  if (!snapshot || clockWentBack || now < snapshot.checkedAt || now - snapshot.requestedAt >= snapshotLifetime) {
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
document.querySelector("[data-retry-wall]").addEventListener("click", (event) => {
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
