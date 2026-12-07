// The wall display's connection behaviour: when to ask the server, when to drop to the disconnected calendar,
// and which reply may still be applied. It is told what happened through four adapters (storage, clock, network,
// page) and decides what the wall display shows. It touches nothing else, so Node tests can describe a sequence
// of events with the in-memory adapters (wall-connection-memory.ts) and read what the household would see.
// Browser source (ADR-0013). The browser adapters are in wall-connection-browser.ts.
import { calendarMonthPattern } from "./calendar-month.ts";
import { invalidationKey, snapshotKey, snapshotLifetime, snapshotStore } from "./calendar-snapshot.ts";
import type { SnapshotReply } from "./snapshot-reply.ts";

export const wallSnapshotPath = "/wall/snapshot";
const pairingAddress = "/wall";
const snapshotRequestTimeout = 4000;
const refreshInterval = 15_000;
// #34: the disconnected calendar page.
const calendarAddress = "/wall/calendar";
const pairingStatusPath = "/wall/pairing-status";
const pairingStatusTimeout = 4000;
const reconnectDelay = 3000;
const longestWaitBetweenExpiryChecks = 60_000;
// The wall display's clock may fall this far behind the time that has passed before it counts as set back.
const clockTolerance = 1000;

/** Storage adapter: what the wall display keeps between pages, shared by every page it has open. */
export type WallStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** Runs the action while no other page of this wall display runs one under the same name. */
  lock<T>(name: string, action: () => T): Promise<T>;
  // #34: the disconnected calendar page.
  /** Calls the listener when another page of this wall display changes what is kept: the key, and its value now. */
  onChange(listener: (key: string | null, value: string | null) => void): void;
};

/** Clock adapter: the wall display's own time. */
export type WallClock = {
  /** Milliseconds, on the wall display's clock. */
  now(): number;
  /** Runs the action once, `delay` milliseconds from now. Returns a function that calls it off. */
  wait(delay: number, action: () => void): () => void;
  // #34: the disconnected calendar page.
  /** Milliseconds that have passed since some fixed moment, whatever the wall display's clock was set to meanwhile. */
  monotonic(): number;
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

// #34: the disconnected calendar page.
/** The disconnected calendar page: what the wall display shows while the server cannot be reached. */
export type DisconnectedView = {
  kind: "disconnected";
  /** The month in the page's address, as written there. Null when the address names none. */
  month: string | null;
};

// #34: connect, pairing code and "Display access required".
/** A page shown to a wall display without access. Nothing of the calendar may be kept once it opens. */
export type WithoutAccessView = { kind: "without access" };

// #34: the disconnected calendar page.
/** Everything the disconnected calendar page shows at one time. */
export type DisconnectedScreen = {
  title: string;
  /** The browser tab's title. Undefined leaves it as it is. */
  tabTitle: string | undefined;
  message: string;
  /** The snapshot's calendar and the server's clock at its last refresh. Undefined shows no calendar and no refresh time. */
  calendar: { refreshedAt: number; html: string } | undefined;
};

/** The pages the connection module has a part in. The other wall pages join here (#35, #36). */
export type WallView =
  | MonthView
  // #34
  | DisconnectedView
  | WithoutAccessView;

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
  listen(listener: (happened: WallPageEvent) => void): void;
  // #34: the disconnected calendar page.
  /** Replaces what the disconnected calendar page shows. */
  showDisconnected(screen: DisconnectedScreen): void;
};

export type WallPageEvent =
  | "put away"
  | "restored"
  // #34: the browser has shown the page (not from the back-forward cache), the page became visible or stopped
  // being visible, and someone pressed "Try again".
  | "shown"
  | "visibility changed"
  | "retry";

export type WallDisplayAdapters = { storage: WallStorage; clock: WallClock; network: WallNetwork; page: WallPage };

export function disconnectedCalendarAddress(month: string) {
  return "/wall/calendar?disconnected=1&month=" + month;
}

/** Starts the connection behaviour of one page of a wall display. Everything after this reaches it through the adapters. */
export function connectWallDisplay(adapters: WallDisplayAdapters) {
  const view = adapters.page.view;
  if (view?.kind === "month") connectMonthView(adapters, view);
  // #34
  if (view?.kind === "disconnected") connectDisconnectedView(adapters, view);
  if (view?.kind === "without access") clearSnapshotOfDisplayWithoutAccess(adapters);
}

// #34: connect, pairing code and "Display access required".
function clearSnapshotOfDisplayWithoutAccess({ storage, clock }: WallDisplayAdapters) {
  snapshotStore({
    storage,
    lock: (name, action) => storage.lock(name, action),
    now: () => clock.now(),
  }).clearDisconnected(true);
}

// #34: the disconnected calendar page.
function connectDisconnectedView({ storage, clock, network, page }: WallDisplayAdapters, view: DisconnectedView) {
  const snapshots = snapshotStore({
    storage,
    lock: (name, action) => storage.lock(name, action),
    now: () => clock.now(),
  });

  // The refresh time of the snapshot on screen, so that a check redraws only what has changed.
  let shownRefresh: number | undefined;
  let stopWaitingForExpiry = (): void => undefined;
  // Once the server has answered, the page only clears up and leaves.
  let reconnecting = false;
  let looking = false;
  let stopWaitingToLook = (): void => undefined;
  const openedAt = clock.now();
  const openedAtMonotonic = clock.monotonic();

  function showConnectionLoss() {
    snapshots.clear();
    shownRefresh = undefined;
    page.showDisconnected({
      title: "Connection lost",
      tabTitle: "Connection lost \u00b7 OpenSkyframe",
      message: "The local server is unreachable.",
      calendar: undefined,
    });
  }

  /** Asks the server whether this wall display is still paired. Any answer to that means the server is back. */
  async function lookForServer() {
    if (reconnecting || looking) return;
    stopWaitingToLook();
    looking = true;
    try {
      const reply = await network.request({ url: pairingStatusPath, timeout: pairingStatusTimeout });
      // Paired, pairing pending, or neither. Anything else is not the server's answer to the question.
      if (reply.status !== 200 && reply.status !== 204 && reply.status !== 410) return;

      const month = snapshots.lastKept()?.month ?? view.month;
      reconnecting = true;
      stopWaitingForExpiry();
      // Nothing of the calendar stays on screen or in storage while the display finds out what it may show now.
      page.showDisconnected({
        title: "Reconnecting",
        tabTitle: undefined,
        message: "Checking calendar access\u2026",
        calendar: undefined,
      });
      await snapshots.clearDisconnected(true);
      if (reply.status !== 200) page.goTo(pairingAddress);
      else if (month && calendarMonthPattern.test(month)) page.goTo(calendarAddress + "?month=" + month);
      else page.goTo(calendarAddress);
    } catch {
      // The last authorized snapshot stays on screen while the server is unreachable.
    } finally {
      looking = false;
      if (!reconnecting) stopWaitingToLook = clock.wait(reconnectDelay, lookForServer);
    }
  }

  function check() {
    return snapshots.withLock(update);
  }

  function update() {
    if (reconnecting) return;
    stopWaitingForExpiry();
    const snapshot = snapshots.read();
    const now = clock.now();
    // A clock that was set back would keep the snapshot past its 24 hours.
    const clockWentBack = now - openedAt + clockTolerance < clock.monotonic() - openedAtMonotonic;
    if (!snapshot || clockWentBack) {
      showConnectionLoss();
      return;
    }
    // Records this look, so that a clock later found reading earlier than it is known to have been set back.
    try {
      storage.setItem(snapshotKey, JSON.stringify({ ...snapshot, checkedAt: now }));
    } catch {
      showConnectionLoss();
      return;
    }
    if (shownRefresh !== snapshot.refreshedAt) {
      page.showDisconnected({
        title: snapshot.title,
        tabTitle: snapshot.title + " \u00b7 OpenSkyframe",
        message: "Disconnected \u00b7 Read-only",
        calendar: { refreshedAt: snapshot.refreshedAt, html: snapshot.calendarHtml },
      });
      shownRefresh = snapshot.refreshedAt;
    }
    // Looks again at least once a minute, and exactly when the snapshot's time is up.
    const remaining = snapshotLifetime - (now - snapshot.requestedAt);
    stopWaitingForExpiry = clock.wait(Math.min(longestWaitBetweenExpiryChecks, remaining), check);
  }

  snapshots.markDisconnected();
  page.listen((happened) => {
    if (happened === "retry") {
      lookForServer();
    } else if (happened === "restored") {
      page.reload();
    } else if (happened === "put away") {
      page.hide();
      shownRefresh = undefined;
    } else {
      check();
    }
  });
  // Another page of this wall display cleared the snapshot: a pairing page did, or the snapshot's time ran out there.
  storage.onChange((key, value) => {
    if (key === invalidationKey || (key === snapshotKey && value === null)) check();
  });
  network.onConnectivity((online) => { if (online) lookForServer(); });
  check();
  lookForServer();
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
    else if (happened === "restored") page.reload();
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
