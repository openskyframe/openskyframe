// Browser adapters for the wall display's connection module: the real storage, clock, network and page.
// Browser source (ADR-0013). The Firefox suite is what proves these; the module's own tests use the in-memory ones.
import { connectWallDisplay } from "./wall-connection.ts";
import { hookDataKey, hookSelector, wallHooks } from "./wall-markup.ts";
import type {
  DisconnectedScreen, MonthView, WallClock, WallNetwork, WallPage, WallReply, WallStorage, WallView,
} from "./wall-connection.ts";

export const wallSnapshotWorkerPath = "/wall/snapshot-worker.js";

type PageElement = {
  dataset: Record<string, string | undefined>;
  hidden: boolean;
  textContent: string | null;
  innerHTML: string;
  childNodes: Iterable<unknown>;
  cloneNode(deep: boolean): PageElement;
  closest(selector: string): PageElement | null;
  querySelectorAll(selector: string): Iterable<PageElement>;
  replaceWith(...nodes: unknown[]): void;
  // #34: the disconnected calendar page.
  dateTime?: string;
  querySelector(selector: string): PageElement | null;
  replaceChildren(): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: (event: { preventDefault(): void }) => void): void;
};

/** The parts of a browser window the adapters use. A page passes its own global object. */
export type BrowserWindow = {
  document: {
    querySelector(selector: string): PageElement | null;
    // #34: the disconnected calendar page.
    title: string;
    addEventListener(type: string, listener: () => void): void;
  };
  location: {
    replace(url: string): void;
    reload(): void;
    // #34: the disconnected calendar page.
    search: string;
  };
  navigator: {
    serviceWorker?: { register(path: string, options: { scope: string }): Promise<unknown>; ready: Promise<unknown> };
    locks?: { request<T>(name: string, action: () => T): Promise<T> };
  };
  localStorage: Pick<WallStorage, "getItem" | "setItem" | "removeItem">;
  performance: { now(): number };
  Date: { now(): number };
  AbortSignal: { timeout(duration: number): unknown };
  fetch(url: string, options: { cache: "no-store"; signal: unknown }): Promise<WallReply>;
  setTimeout(action: () => void, delay: number): unknown;
  clearTimeout(timer: unknown): void;
  addEventListener(
    type: string,
    // `key` and `newValue` (#34) are those of a storage event.
    listener: (event: { persisted?: boolean; key?: string | null; newValue?: string | null }) => void,
  ): void;
};

function browserStorage(browser: BrowserWindow): WallStorage {
  return {
    // Reading `localStorage` itself can throw, so it is read at each use, where the caller expects that.
    getItem: (key) => browser.localStorage.getItem(key),
    setItem: (key, value) => browser.localStorage.setItem(key, value),
    removeItem: (key) => browser.localStorage.removeItem(key),
    lock: (name, action) => browser.navigator.locks
      ? browser.navigator.locks.request(name, action)
      : Promise.resolve().then(action),
    // #34
    onChange(listener) {
      browser.addEventListener("storage", (event) => listener(event.key ?? null, event.newValue ?? null));
    },
  };
}

function browserClock(browser: BrowserWindow): WallClock {
  return {
    now: () => browser.Date.now(),
    wait(delay, action) {
      const timer = browser.setTimeout(action, delay);
      return () => browser.clearTimeout(timer);
    },
    // #34
    monotonic: () => browser.performance.now(),
  };
}

function browserNetwork(browser: BrowserWindow): WallNetwork {
  return {
    whenDisconnectedPageReady() {
      const serviceWorker = "serviceWorker" in browser.navigator ? browser.navigator.serviceWorker : undefined;
      return serviceWorker?.register(wallSnapshotWorkerPath, { scope: "/" }).then(() => serviceWorker.ready);
    },
    request: ({ url, timeout }) => browser.fetch(url, { cache: "no-store", signal: browser.AbortSignal.timeout(timeout) }),
    onConnectivity(listener) {
      browser.addEventListener("offline", () => listener(false));
      browser.addEventListener("online", () => listener(true));
    },
  };
}

function monthView(browser: BrowserWindow, calendar: PageElement): MonthView {
  // A disconnected calendar snapshot is read-only, so its events do not link anywhere.
  const withoutLinks = calendar.cloneNode(true);
  for (const link of withoutLinks.querySelectorAll("a")) link.replaceWith(...link.childNodes);
  return {
    kind: "month",
    month: calendar.dataset[hookDataKey(wallHooks.pairedCalendar)] ?? "",
    title: browser.document.querySelector("h1")?.textContent ?? "",
    calendarHtml: withoutLinks.innerHTML,
    refreshedAt: Number(calendar.dataset[hookDataKey(wallHooks.refreshedAt)]),
    revision: calendar.dataset[hookDataKey(wallHooks.calendarRevision)],
    requestedAt: Math.floor(browser.Date.now() - browser.performance.now()),
  };
}

// #34: the disconnected calendar page.
/** Puts a screen of the disconnected calendar page into its markup. */
function drawDisconnected(browser: BrowserWindow, snapshotCalendar: PageElement, screen: DisconnectedScreen) {
  const title = browser.document.querySelector("h1");
  const message = browser.document.querySelector(hookSelector(wallHooks.connectionMessage));
  const refresh = browser.document.querySelector(hookSelector(wallHooks.refresh));
  const refreshTime = refresh?.querySelector("time");
  if (!title || !message || !refresh || !refreshTime) return;
  title.textContent = screen.title;
  if (screen.tabTitle !== undefined) browser.document.title = screen.tabTitle;
  message.textContent = screen.message;
  if (screen.calendar) {
    const refreshedAt = new Date(screen.calendar.refreshedAt);
    refreshTime.dateTime = refreshedAt.toISOString();
    refreshTime.textContent = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(refreshedAt);
    snapshotCalendar.innerHTML = screen.calendar.html;
    // A disconnected calendar snapshot is read-only, so its events do not link anywhere.
    for (const link of snapshotCalendar.querySelectorAll("a")) link.replaceWith(...link.childNodes);
    refresh.hidden = snapshotCalendar.hidden = false;
  } else {
    refresh.hidden = snapshotCalendar.hidden = true;
    refreshTime.removeAttribute("datetime");
    refreshTime.textContent = "";
    snapshotCalendar.replaceChildren();
  }
}

function browserPage(browser: BrowserWindow): WallPage {
  const calendar = browser.document.querySelector(hookSelector(wallHooks.pairedCalendar));
  // #34
  const snapshotCalendar = calendar ? null : browser.document.querySelector(hookSelector(wallHooks.snapshotCalendar));
  const withoutAccess = browser.document.querySelector(hookSelector(wallHooks.clearCalendarSnapshot)) !== null;
  let view: WallView | undefined;
  if (calendar) view = monthView(browser, calendar);
  // #34
  else if (snapshotCalendar) view = { kind: "disconnected", month: new URLSearchParams(browser.location.search).get("month") };
  else if (withoutAccess) view = { kind: "without access" };
  // The month view is served hidden as a whole. Of the disconnected calendar page (#34) only the calendar is hidden.
  const hidden = calendar?.closest("main") ?? snapshotCalendar;
  return {
    view,
    reveal() { if (hidden) hidden.hidden = false; },
    hide() { if (hidden) hidden.hidden = true; },
    goTo: (url) => browser.location.replace(url),
    reload: () => browser.location.reload(),
    listen(listener) {
      browser.addEventListener("pagehide", () => listener("put away"));
      // #34: "shown".
      browser.addEventListener("pageshow", (event) => listener(event.persisted ? "restored" : "shown"));
      // #34
      if (!snapshotCalendar) return;
      browser.document.addEventListener("visibilitychange", () => listener("visibility changed"));
      browser.document.querySelector(hookSelector(wallHooks.retryWall))?.addEventListener("click", (event) => {
        event.preventDefault();
        listener("retry");
      });
    },
    // #34
    showDisconnected(screen) { if (snapshotCalendar) drawDisconnected(browser, snapshotCalendar, screen); },
  };
}

/** Starts the connection behaviour of the page this runs on, on the wall display it runs on. */
export function connectBrowserWallDisplay(browser: BrowserWindow) {
  connectWallDisplay({
    storage: browserStorage(browser),
    clock: browserClock(browser),
    network: browserNetwork(browser),
    page: browserPage(browser),
  });
}
