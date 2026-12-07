import { createHash } from "node:crypto";
import { linkBrowserScript } from "./browser-script.ts";
import { snapshotLifetime } from "./browser/calendar-snapshot.ts";
import { wallSnapshotPath } from "./browser/wall-connection.ts";
import { wallSnapshotWorkerPath } from "./browser/wall-connection-browser.ts";

export { snapshotLifetime, wallSnapshotPath, wallSnapshotWorkerPath };

const networkTimeout = 4000;
// The snapshot rules are browser source (ADR-0013). What follows hands them the display's storage, lock and clock
// under the names the rest of these scripts use.
const snapshotStorage = `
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

// Every live wall page's connection behaviour is the connection module (src/browser/wall-connection.ts), which the
// last line below starts. The names declared before it are no longer used by any page; #38 removes them.
/** The browser module a live wall page's script is linked from, and the script that follows it. */
export const wallConnectionEntry = "wall-connection-browser.ts";
export const wallConnectionStart = snapshotStorage + `
connectBrowserWallDisplay(globalThis);
`;

/** A live wall page's connection behaviour as one script on its own. */
export const wallSnapshotRefreshScript = linkBrowserScript(wallConnectionEntry) + wallConnectionStart;

// The disconnected calendar page runs on the connection module too. Its script is the module and its browser
// adapters, whole, because the page has to work with the server unreachable.
const disconnectedMonthScript = linkBrowserScript(wallConnectionEntry) + `
connectBrowserWallDisplay(globalThis);
`;

// The service worker is browser source (ADR-0013). The server hands it the page to deliver and the browser hands it `self`.
const snapshotWorkerSource = linkBrowserScript("disconnected-calendar.worker.ts");

export function wallSnapshotWorker(renderOfflinePage: (script: string) => string, wallPaths: string[]) {
  const offlinePage = renderOfflinePage(disconnectedMonthScript);
  const scriptHash = createHash("sha256").update(disconnectedMonthScript).digest("base64");
  const offlineHeaders = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
  };
  const delivery = { wallPaths, page: offlinePage, pageHeaders: offlineHeaders, networkTimeout };
  return `${snapshotWorkerSource}\ndeliverDisconnectedCalendar(self, ${JSON.stringify(delivery)});\n`;
}
