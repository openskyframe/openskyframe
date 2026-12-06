import { createHash } from "node:crypto";

export const wallSnapshotPath = "/wall/snapshot";
export const wallSnapshotWorkerPath = "/wall/snapshot-worker.js";
export const snapshotLifetime = 24 * 60 * 60 * 1000;

const networkTimeout = 4000;
const snapshotStorage = `
const snapshotKey = "openskyframe.disconnectedCalendar";
const snapshotLifetime = ${snapshotLifetime};
const invalidationKey = snapshotKey + ".invalidatedAt";

function withSnapshotLock(action) {
  return navigator.locks ? navigator.locks.request(snapshotKey, action) : Promise.resolve().then(action);
}

function validSnapshot(value) {
  return value?.version === 1 && typeof value.title === "string" && typeof value.calendarHtml === "string"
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
`;

export const wallSnapshotRefreshScript = snapshotStorage + `
function invalidateSnapshot() {
  return withSnapshotLock(() => {
    try {
      const invalidatedAt = Number(localStorage.getItem(invalidationKey)) || 0;
      localStorage.setItem(invalidationKey, String(Math.max(Date.now(), invalidatedAt)));
    } catch { /* Storage can be disabled. */ }
    clearSnapshot();
  });
}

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
      const { version, title, calendarHtml, refreshedAt, expiresAt } = snapshot;
      localStorage.setItem(snapshotKey, JSON.stringify({
        version, title, calendarHtml, refreshedAt, expiresAt, requestedAt, checkedAt: now,
      }));
    } catch { /* The live calendar remains usable if snapshots cannot be stored. */ }
  });
}

if (document.querySelector("[data-clear-calendar-snapshot]")) invalidateSnapshot();
const calendarPage = document.querySelector("[data-paired-calendar]");
const wallEditor = document.querySelector("[data-event-editor]");
if (calendarPage && "serviceWorker" in navigator) {
  const refreshedAt = Number(calendarPage.dataset.refreshedAt);
  keepSnapshot({
    version: 1,
    title: document.querySelector("h1").textContent,
    calendarHtml: calendarPage.innerHTML,
    refreshedAt,
    expiresAt: refreshedAt + snapshotLifetime,
  }, Math.floor(Date.now() - performance.now()));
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
  let refreshing = false;
  let refreshTimer;

  function signalConnectionLoss() {
    if (wallEditor) {
      // Keep the open draft in the editor and prevent a save while the server is unavailable.
      wallEditor.querySelector('[type="submit"]').disabled = true;
      document.querySelector("[data-editor-disconnected]").hidden = false;
    } else {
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
    if (response.ok) await keepSnapshot(await response.json(), requestedAt);
    else await invalidateSnapshot();
    return response.status;
  }

  async function refreshSnapshot() {
    if (refreshing) return;
    clearTimeout(refreshTimer);
    refreshing = true;
    try {
      const status = await requestSnapshot();
      if (calendarPage && status === 403) location.reload();
      else if (wallEditor && status !== 200) signalConnectionLoss();
    } catch (error) {
      if (error instanceof TypeError || error.name === "TimeoutError") signalConnectionLoss();
    } finally {
      refreshing = false;
      if (!wallEditor || !wallEditor.querySelector('[type="submit"]').disabled) {
        refreshTimer = setTimeout(refreshSnapshot, 15_000);
      }
    }
  }

  if (wallEditor) {
    const saveButton = wallEditor.querySelector('[type="submit"]');
    let checkingSave = false;
    let confirmedOnline = false;
    wallEditor.addEventListener("submit", async (event) => {
      if (confirmedOnline) return;
      event.preventDefault();
      if (saveButton.disabled || checkingSave) return;
      checkingSave = true;
      try {
        if (await requestSnapshot() !== 200) {
          signalConnectionLoss();
        } else if (!saveButton.disabled) {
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

  registration.then(() => navigator.serviceWorker.ready).then(() => {
    addEventListener("offline", refreshSnapshot);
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

addEventListener("pageshow", checkSnapshot);
addEventListener("storage", (event) => {
  if (event.key === invalidationKey || (event.key === snapshotKey && event.newValue === null)) checkSnapshot();
});
document.addEventListener("visibilitychange", checkSnapshot);
checkSnapshot();
`;

export function wallSnapshotWorker(renderOfflinePage: (script: string) => string, wallPaths: string[]) {
  const offlinePage = renderOfflinePage(disconnectedMonthScript);
  const scriptHash = createHash("sha256").update(disconnectedMonthScript).digest("base64");
  const offlineHeaders = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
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
