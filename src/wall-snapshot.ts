import { createHash } from "node:crypto";

export const wallSnapshotPath = "/wall/snapshot";
export const wallSnapshotWorkerPath = "/wall/snapshot-worker.js";
export const snapshotLifetime = 24 * 60 * 60 * 1000;

const networkTimeout = 4000;
const snapshotStorage = `
const snapshotKey = "openskyframe.disconnectedCalendar";
const snapshotLifetime = ${snapshotLifetime};

function validSnapshot(value) {
  return value?.version === 1 && typeof value.title === "string" && typeof value.calendarHtml === "string"
    && Number.isSafeInteger(value.refreshedAt) && value.refreshedAt > 0
    && Number.isSafeInteger(value.expiresAt) && value.expiresAt - value.refreshedAt === snapshotLifetime;
}

function readSnapshot() {
  try {
    const value = JSON.parse(localStorage.getItem(snapshotKey));
    if (validSnapshot(value) && Number.isSafeInteger(value.checkedAt)
      && value.checkedAt >= value.refreshedAt && value.checkedAt < value.expiresAt) return value;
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
if (document.querySelector("[data-clear-calendar-snapshot]")) clearSnapshot();
const calendarPage = document.querySelector("[data-paired-calendar]");
if (calendarPage && "serviceWorker" in navigator) {
  const registration = navigator.serviceWorker.register(${JSON.stringify(wallSnapshotWorkerPath)}, { scope: "/" });
  let refreshing = false;
  let refreshTimer;

  async function refreshSnapshot() {
    if (refreshing) return;
    clearTimeout(refreshTimer);
    refreshing = true;
    try {
      const month = calendarPage.dataset.pairedCalendar;
      const response = await fetch(${JSON.stringify(wallSnapshotPath)} + "?month=" + month, {
        cache: "no-store",
        signal: AbortSignal.timeout(${networkTimeout}),
      });
      if (!response.ok) {
        clearSnapshot();
        if (response.status === 403) location.reload();
        return;
      }
      const snapshot = await response.json();
      const now = Date.now();
      if (!validSnapshot(snapshot) || now < snapshot.refreshedAt || now >= snapshot.expiresAt) {
        clearSnapshot();
        return;
      }
      const previous = readSnapshot();
      if (!previous || snapshot.refreshedAt >= previous.refreshedAt) {
        const { version, title, calendarHtml, refreshedAt, expiresAt } = snapshot;
        localStorage.setItem(snapshotKey, JSON.stringify({ version, title, calendarHtml, refreshedAt, expiresAt, checkedAt: now }));
      }
    } catch (error) {
      if (error instanceof TypeError || error.name === "TimeoutError") location.reload();
      else clearSnapshot();
    } finally {
      refreshing = false;
      refreshTimer = setTimeout(refreshSnapshot, 15_000);
    }
  }

  registration.then(() => navigator.serviceWorker.ready).then(() => {
    addEventListener("offline", refreshSnapshot);
    refreshSnapshot();
  }).catch(() => {
    // The online calendar works without a service worker.
  });
}
`;

export const disconnectedMonthScript = snapshotStorage + `
const title = document.querySelector("h1");
const status = document.querySelector("[data-connection-message]");
const calendar = document.querySelector("[data-snapshot-calendar]");
const refresh = document.querySelector("[data-refresh]");
const refreshTime = refresh.querySelector("time");
let shownRefresh;
let expiryTimer;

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
  clearTimeout(expiryTimer);
  const snapshot = readSnapshot();
  const now = Date.now();
  if (!snapshot || now < snapshot.checkedAt || now >= snapshot.expiresAt) {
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
  expiryTimer = setTimeout(checkSnapshot, Math.min(60_000, snapshot.expiresAt - now));
}

addEventListener("pageshow", checkSnapshot);
document.addEventListener("visibilitychange", checkSnapshot);
checkSnapshot();
`;

export function wallSnapshotWorker(offlinePage: string, wallPaths: string[]) {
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
