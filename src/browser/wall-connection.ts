// The wall display's connection behaviour: when to ask the server, when to drop to the disconnected calendar,
// and which reply may still be applied. It is told what happened through four adapters (storage, clock, network,
// page) and decides what the wall display shows. It touches nothing else, so Node tests can describe a sequence
// of events with the in-memory adapters (wall-connection-memory.ts) and read what the household would see.
// Browser source (ADR-0013). The browser adapters are in wall-connection-browser.ts.
import { snapshotLifetime, snapshotStore } from "./calendar-snapshot.ts";
import type { SnapshotReply } from "./snapshot-reply.ts";

export const wallSnapshotPath = "/wall/snapshot";
const pairingAddress = "/wall";
const snapshotRequestTimeout = 4000;
const refreshInterval = 15_000;

/** Storage adapter: what the wall display keeps between pages, shared by every page it has open. */
export type WallStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** Runs the action while no other page of this wall display runs one under the same name. */
  lock<T>(name: string, action: () => T): Promise<T>;
};

/** Clock adapter: the wall display's own time. */
export type WallClock = {
  /** Milliseconds, on the wall display's clock. */
  now(): number;
  /** Runs the action once, `delay` milliseconds from now. Returns a function that calls it off. */
  wait(delay: number, action: () => void): () => void;
};

export type WallReply = {
  status: number;
  text(): Promise<string>;
};

/** Network adapter: requests to the server and what the browser says about the connection. */
export type WallNetwork = {
  /**
   * Resolves once this browser can open the disconnected calendar page without the server, which is when its
   * service worker is active. Undefined in a browser that never can. Asking is what starts the installation.
   */
  whenDisconnectedPageReady(): Promise<unknown> | undefined;
  /** Rejects when the server cannot be reached, or has not replied in full within `timeout` milliseconds. */
  request(request: { url: string; timeout: number }): Promise<WallReply>;
  /** Calls the listener when the browser reports that it went offline (false) or came online (true). */
  onConnectivity(listener: (online: boolean) => void): void;
};

/** The live month view as the server rendered it. */
export type MonthView = {
  kind: "month";
  /** YYYY-MM. */
  month: string;
  title: string;
  /** The month's calendar without its event links: a snapshot is read-only. */
  calendarHtml: string;
  /** The server's clock when it rendered the page. */
  refreshedAt: number;
  /** What the server calls this state of the calendar. A snapshot reply that names another means the view is stale. */
  revision: string | undefined;
  /** The wall display's clock when it asked for this page. */
  requestedAt: number;
};

/** The pages the connection module has a part in. The other wall pages join here (#34, #35, #36). */
export type WallView = MonthView;

/** Page adapter: the one page this module was started on. */
export type WallPage = {
  /** What the page is, read once. Undefined on a page the module has no part in. */
  view: WallView | undefined;
  /** Lets the household see the view. Pages are served hidden. */
  reveal(): void;
  hide(): void;
  /** Replaces this page with the one at `url`. */
  goTo(url: string): void;
  reload(): void;
  /**
   * Calls the listener when the browser puts the page away (it is being left, or kept in the back-forward cache)
   * and when it restores the page from that cache.
   */
  listen(listener: (happened: "put away" | "restored") => void): void;
};

export type WallDisplayAdapters = { storage: WallStorage; clock: WallClock; network: WallNetwork; page: WallPage };

export function disconnectedCalendarAddress(month: string) {
  return "/wall/calendar?disconnected=1&month=" + month;
}

/** Starts the connection behaviour of one page of a wall display. Everything after this reaches it through the adapters. */
export function connectWallDisplay(adapters: WallDisplayAdapters) {
  const view = adapters.page.view;
  if (view) connectMonthView(adapters, view);
}

function connectMonthView({ storage, clock, network, page }: WallDisplayAdapters, view: MonthView) {
  const snapshots = snapshotStore({
    storage,
    lock: (name, action) => storage.lock(name, action),
    now: () => clock.now(),
  });
  // Nothing is applied once the page has started to leave.
  let leaving = false;
  let asking = false;
  // Only the reply to the latest request is applied.
  let latestRequest = 0;
  let stopWaiting = (): void => undefined;

  function leave(url?: string) {
    leaving = true;
    page.hide();
    if (url === undefined) page.reload();
    else page.goTo(url);
  }

  function loseConnection() {
    snapshots.markDisconnected();
    leave(disconnectedCalendarAddress(view.month));
  }

  /** Keeps the page's own calendar before anyone sees it. Resolves to false when the page left instead. */
  async function open(canWorkDisconnected: boolean) {
    if (canWorkDisconnected) {
      const retained = await snapshots.keep({
        version: 1,
        title: view.title,
        month: view.month,
        calendarHtml: view.calendarHtml,
        refreshedAt: view.refreshedAt,
        expiresAt: view.refreshedAt + snapshotLifetime,
      }, view.requestedAt, true);
      // A page older than the disconnection is not the display's current authorization.
      if (!retained && snapshots.wasDisconnected()) {
        page.goTo(disconnectedCalendarAddress(view.month));
        return false;
      }
    } else {
      await snapshots.clearDisconnected();
    }
    page.reveal();
    return true;
  }

  async function askServer() {
    const requestedAt = clock.now();
    const request = ++latestRequest;
    const isCurrent = () => request === latestRequest && !leaving;
    try {
      const reply = await network.request({
        url: wallSnapshotPath + "?" + new URLSearchParams({ month: view.month }),
        timeout: snapshotRequestTimeout,
      });
      if (!isCurrent()) return;
      if (reply.status === 403) {
        // The pairing was revoked: nothing of the calendar may remain when the pairing page opens.
        leaving = true;
        page.hide();
        await snapshots.clearDisconnected(true);
        page.goTo(pairingAddress);
        return;
      }
      if (reply.status < 200 || reply.status > 299) return;
      const snapshot: SnapshotReply = JSON.parse(await reply.text());
      const revision = snapshot.revision;
      if (!isCurrent() || !await snapshots.keep(snapshot, requestedAt, true) || !isCurrent()) return;
      if (revision !== view.revision) leave();
    } catch {
      if (isCurrent()) loseConnection();
    }
  }

  async function refresh() {
    if (asking || leaving) return;
    stopWaiting();
    asking = true;
    try {
      await askServer();
    } finally {
      asking = false;
      if (!leaving) stopWaiting = clock.wait(refreshInterval, refresh);
    }
  }

  page.listen((happened) => {
    if (happened === "put away") page.hide();
    else page.reload();
  });
  const disconnectedPageReady = network.whenDisconnectedPageReady();
  const opened = open(disconnectedPageReady !== undefined);
  if (disconnectedPageReady === undefined) return;
  Promise.all([disconnectedPageReady, opened]).then(([, revealed]) => {
    if (!revealed) return;
    network.onConnectivity((online) => {
      if (online) {
        refresh();
      } else if (!leaving) {
        // Whatever is in flight was asked before the connection went and must not be applied after it.
        latestRequest++;
        loseConnection();
      }
    });
    refresh();
  }).catch(() => {
    // The live calendar works without the disconnected calendar page.
  });
}
