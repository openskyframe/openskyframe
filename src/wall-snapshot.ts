import { createHash } from "node:crypto";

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
const monthPattern = /^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/;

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
function invalidateSnapshot() {
  try {
    const invalidatedAt = Number(localStorage.getItem(invalidationKey)) || 0;
    localStorage.setItem(invalidationKey, String(Math.max(Date.now(), invalidatedAt)));
  } catch { /* Storage can be disabled. */ }
  clearSnapshot();
}

function markDisconnected() {
  try { localStorage.setItem(disconnectedKey, "1"); } catch { /* Storage can be disabled. */ }
}

function wasDisconnected() {
  try { return localStorage.getItem(disconnectedKey) === "1"; } catch { return false; }
}

function clearDisconnectedSnapshot(always = false) {
  return withSnapshotLock(() => {
    if (!always && !wasDisconnected()) return false;
    invalidateSnapshot();
    try { localStorage.removeItem(disconnectedKey); } catch { /* Storage can be disabled. */ }
    return true;
  });
}
`;

export const wallSnapshotRefreshScript = snapshotStorage + `
function keepSnapshot(snapshot, requestedAt) {
  return withSnapshotLock(() => {
    try {
      const now = Date.now();
      if (!validSnapshot(snapshot) || now < requestedAt || now - requestedAt >= snapshotLifetime) return;
      const invalidatedAt = Number(localStorage.getItem(invalidationKey)) || 0;
      if (requestedAt <= invalidatedAt) return;
      const previous = readSnapshot();
      if (previous && now < previous.checkedAt) {
        clearSnapshot();
        return;
      }
      if (previous && requestedAt < previous.requestedAt) return;

      // The server's clock labels the refresh. The browser measures its lifetime from request start.
      const { version, title, month, calendarHtml, refreshedAt, expiresAt } = snapshot;
      localStorage.setItem(snapshotKey, JSON.stringify({
        version, title, month, calendarHtml, refreshedAt, expiresAt, requestedAt, checkedAt: now,
      }));
    } catch { /* The live calendar remains usable if snapshots cannot be stored. */ }
  });
}

if (document.querySelector("[data-clear-calendar-snapshot]")) clearDisconnectedSnapshot(true);
const calendarPage = document.querySelector("[data-paired-calendar]");
const wallEditor = document.querySelector("[data-event-editor]");
const liveView = calendarPage ? calendarPage.closest("main") : wallEditor;
let connectedViewReady = Promise.resolve();
if (liveView) {
  const navigationStartedAt = Math.floor(Date.now() - performance.now());
  connectedViewReady = clearDisconnectedSnapshot().then((wasReconnecting) => {
    if (calendarPage && "serviceWorker" in navigator && !wasReconnecting) {
      const refreshedAt = Number(calendarPage.dataset.refreshedAt);
      keepSnapshot({
        version: 1,
        title: document.querySelector("h1").textContent,
        month: calendarPage.dataset.pairedCalendar,
        calendarHtml: calendarPage.innerHTML,
        refreshedAt,
        expiresAt: refreshedAt + snapshotLifetime,
      }, navigationStartedAt);
    }
    liveView.hidden = false;
  });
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
if ((calendarPage || wallEditor) && "serviceWorker" in navigator) {
  const registration = registerSnapshotWorker();
  const saveButton = wallEditor?.querySelector('[type="submit"]');
  const editorStatus = document.querySelector("[data-editor-disconnected]");
  let refreshing = false;
  let refreshTimer;
  let leaving = false;

  function showEditorStatus(message) {
    if (!saveButton) return;
    saveButton.disabled = message !== "";
    editorStatus.querySelector("span").textContent = message;
    editorStatus.hidden = message === "";
  }

  function signalConnectionLoss() {
    markDisconnected();
    if (wallEditor) {
      showEditorStatus("Calendar connection lost. Saving is unavailable.");
    } else {
      leaving = true;
      location.reload();
    }
  }

  async function requestSnapshot() {
    const month = calendarPage?.dataset.pairedCalendar ?? wallEditor.elements.month.value;
    const requestedAt = Date.now();
    const response = await fetch(${JSON.stringify(wallSnapshotPath)} + "?month=" + month, {
      cache: "no-store",
      signal: AbortSignal.timeout(${networkTimeout}),
    });
    if (response.status === 403) {
      leaving = true;
      await clearDisconnectedSnapshot(true);
      location.replace("/wall");
      return false;
    }
    if (!response.ok) return false;
    const snapshot = await response.json();
    await clearDisconnectedSnapshot();
    await keepSnapshot(snapshot, requestedAt);
    if (wallEditor) {
      showEditorStatus(snapshot.canEdit === true ? "" : "Calendar is read-only. Saving is unavailable.");
    }
    return snapshot.canEdit === true;
  }

  async function refreshSnapshot() {
    if (refreshing || leaving) return;
    clearTimeout(refreshTimer);
    refreshing = true;
    try {
      await requestSnapshot();
    } catch (error) {
      if (error instanceof TypeError || error.name === "TimeoutError") signalConnectionLoss();
    } finally {
      refreshing = false;
      if (!leaving) refreshTimer = setTimeout(refreshSnapshot, saveButton?.disabled ? ${reconnectDelay} : 15_000);
    }
  }

  if (saveButton) {
    let checkingSave = false;
    let confirmedOnline = false;
    wallEditor.addEventListener("submit", async (event) => {
      if (confirmedOnline) return;
      event.preventDefault();
      if (saveButton.disabled || checkingSave || leaving) return;
      checkingSave = true;
      try {
        if (await requestSnapshot() && !saveButton.disabled && !leaving) {
          confirmedOnline = true;
          wallEditor.requestSubmit(saveButton);
        }
      } catch {
        signalConnectionLoss();
      } finally {
        confirmedOnline = checkingSave = false;
      }
    });
  }

  Promise.all([registration.then(() => navigator.serviceWorker.ready), connectedViewReady]).then(() => {
    addEventListener("offline", refreshSnapshot);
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
    const calendarUrl = month && monthPattern.test(month) ? "/wall/calendar?month=" + month : "/wall/calendar";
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

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.mode !== "navigate" || request.method !== "GET" || url.origin !== self.location.origin
    || !wallPaths.has(url.pathname)) return;

  event.respondWith((async () => {
    try {
      return await fetch(request, { signal: AbortSignal.timeout(${networkTimeout}) });
    } catch {
      return new Response(${JSON.stringify(offlinePage)}, { headers: ${JSON.stringify(offlineHeaders)} });
    }
  })());
});
`;
}
