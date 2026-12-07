// Browser adapters for the wall display's connection module: the real storage, clock, network and page.
// Browser source (ADR-0013). The Firefox suite is what proves these; the module's own tests use the in-memory ones.
import { connectWallDisplay } from "./wall-connection.ts";
import { hookDataKey, hookSelector, wallHooks } from "./wall-markup.ts";
import type { MonthView, WallClock, WallNetwork, WallPage, WallReply, WallStorage } from "./wall-connection.ts";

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
};

/** The parts of a browser window the adapters use. A page passes its own global object. */
export type BrowserWindow = {
  document: { querySelector(selector: string): PageElement | null };
  location: { replace(url: string): void; reload(): void };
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
  addEventListener(type: string, listener: (event: { persisted?: boolean }) => void): void;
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
  };
}

function browserClock(browser: BrowserWindow): WallClock {
  return {
    now: () => browser.Date.now(),
    wait(delay, action) {
      const timer = browser.setTimeout(action, delay);
      return () => browser.clearTimeout(timer);
    },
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

function browserPage(browser: BrowserWindow): WallPage {
  const calendar = browser.document.querySelector(hookSelector(wallHooks.pairedCalendar));
  const main = calendar?.closest("main");
  return {
    view: calendar ? monthView(browser, calendar) : undefined,
    reveal() { if (main) main.hidden = false; },
    hide() { if (main) main.hidden = true; },
    goTo: (url) => browser.location.replace(url),
    reload: () => browser.location.reload(),
    listen(listener) {
      browser.addEventListener("pagehide", () => listener("put away"));
      browser.addEventListener("pageshow", (event) => { if (event.persisted) listener("restored"); });
    },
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
