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
// Forms (#35): how soon a form that cannot be saved asks again.
const retryInterval = 3000;
const changeRequestTimeout = 4000;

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
  /**
   * Rejects when the server cannot be reached, or has not replied in full within `timeout` milliseconds.
   * With `form` (#35), posts those fields, encoded as a form posts them, and asks for the reply as JSON.
   */
  request(request: { url: string; timeout: number; form?: string }): Promise<WallReply>;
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

// --- Forms (#35) ---

/**
 * An open form that changes the calendar, as the server rendered it: the add form, the edit form, or the delete
 * confirmation (#36), which has no draft and shows the event it deletes in the "Current event" panel.
 */
export type FormView = {
  kind: "form";
  /** The word its status messages use for what it does: "Saving", "Deleting". */
  action: string;
  /** YYYY-MM: the month the household came from. */
  month: string;
  /** The saved event it changes. Undefined on the add form, whose change the browser sends as an ordinary form. */
  event: string | undefined;
  /** Where its change is posted. */
  address: string;
};

/** What a form shows about the connection and the event, all of it decided by this module. */
export type FormState = {
  /** The status line. Empty shows none. */
  message: string;
  /** Whether the form's button can be pressed. */
  canSubmit: boolean;
  /** What the button reads in place of the form's own words. */
  buttonReads: string | undefined;
  /** Whether the browser refuses a press while a required field is empty. */
  checksRequiredFields: boolean;
  /** Whether the link back to the calendar is offered. */
  offersReturn: boolean;
  showsDraft: boolean;
  /** The "Current event" panel, which the page shows only when it has an event to put in it. */
  showsCurrentEvent: boolean;
};

/** A form's fields as they are at this moment. */
export type FormFields = {
  /** The revision of the event the form holds. Undefined on the add form. */
  revision: string | undefined;
  /** Every field, encoded as a form posts them. */
  body: string;
};

// --- End of forms (#35) ---

// #36: the event details page.
/** The details of one event as the server rendered them, from where the household reaches the edit form and the delete confirmation. */
export type EventDetailsView = {
  kind: "event-details";
  /** YYYY-MM: the month the household came from. */
  month: string;
  event: string;
  /** The revision of the event the page shows. */
  revision: string;
  /** Whether the page was rendered for a wall display that may change the event. */
  canEdit: boolean;
};

/** The pages the connection module has a part in. */
export type WallView =
  | MonthView
  // #34
  | DisconnectedView
  | WithoutAccessView
  // #35, and the delete confirmation (#36)
  | FormView
  // #36
  | EventDetailsView;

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

  // --- Forms (#35): used only on a page whose view is a form ---
  /** Shows the form in this state. The draft's fields are never touched. */
  showForm(state: FormState): void;
  readForm(): FormFields;
  /**
   * Shows the message of the page the server answered a refused change with, or `fallbackMessage` when it has none.
   * With `reviewCurrent`, and when that page carries the event as it is now and its revision, also puts that event
   * in the "Current event" panel and that revision in the form. Returns whether it did.
   */
  applyRefusal(html: string, how: { reviewCurrent: boolean; fallbackMessage: string }): boolean;
  /** From now on the listener is called when the household presses the form's button, and the browser does not send the form. */
  onSubmit(listener: () => void): void;
  /** Has the browser send the form its own way, as if the button had been pressed. That replaces the page. */
  submitNatively(): void;
  // --- End of forms (#35) ---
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
  // #35
  if (view?.kind === "form") connectFormView(adapters, view);
  // #36
  if (view?.kind === "event-details") connectEventDetailsView(adapters, view);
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

/** What a page that only shows the calendar tells the part of this module that keeps it truthful. */
type ShownPage = {
  /** YYYY-MM: the month whose disconnected calendar the display drops to. */
  month: string;
  /** What each snapshot request says the page shows. */
  asksAbout: Record<string, string>;
  /**
   * Readies storage, then lets the household see the page. Resolves to false when the page left instead.
   * `canWorkDisconnected` says whether this browser can ever open the disconnected calendar page.
   */
  open(canWorkDisconnected: boolean): Promise<boolean>;
  /** What a snapshot reply means for the page: it still holds, the server has a newer one, or another page takes its place. */
  after(reply: SnapshotReply): "stay" | "reload" | { goTo: string };
};

/**
 * The connection behaviour of a page that shows the calendar and changes nothing: the month view and event details.
 * It asks the server every 15 seconds, drops to the disconnected calendar when the connection goes, and applies
 * only the reply to its latest request.
 */
function keepPageCurrent({ clock, network, page }: WallDisplayAdapters, snapshots: ReturnType<typeof snapshotStore>, shown: ShownPage) {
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
    leave(disconnectedCalendarAddress(shown.month));
  }

  async function askServer() {
    const requestedAt = clock.now();
    const request = ++latestRequest;
    const isCurrent = () => request === latestRequest && !leaving;
    try {
      const reply = await network.request({
        url: wallSnapshotPath + "?" + new URLSearchParams(shown.asksAbout),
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
      const next = shown.after(snapshot);
      if (!isCurrent() || !await snapshots.keep(snapshot, requestedAt, true) || !isCurrent()) return;
      if (next === "reload") leave();
      else if (next !== "stay") leave(next.goTo);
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
  const opened = shown.open(disconnectedPageReady !== undefined);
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
    // The live page works without the disconnected calendar page.
  });
}

function connectMonthView(adapters: WallDisplayAdapters, view: MonthView) {
  const { storage, clock, page } = adapters;
  const snapshots = snapshotStore({
    storage,
    lock: (name, action) => storage.lock(name, action),
    now: () => clock.now(),
  });

  keepPageCurrent(adapters, snapshots, {
    month: view.month,
    asksAbout: { month: view.month },
    /** Keeps the page's own calendar before anyone sees it. */
    async open(canWorkDisconnected) {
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
    },
    after: (reply) => reply.revision === view.revision ? "stay" : "reload",
  });
}

// #36: the event details page.
function connectEventDetailsView(adapters: WallDisplayAdapters, view: EventDetailsView) {
  const { storage, clock, page } = adapters;
  const snapshots = snapshotStore({
    storage,
    lock: (name, action) => storage.lock(name, action),
    now: () => clock.now(),
  });

  keepPageCurrent(adapters, snapshots, {
    month: view.month,
    asksAbout: { month: view.month, event: view.event, revision: view.revision },
    /** Clears what a disconnection left behind before anyone sees the event. */
    async open() {
      await snapshots.clearDisconnected();
      page.reveal();
      return true;
    },
    after(reply) {
      if (reply.eventState === "restricted") return { goTo: monthViewAddress(view.month) };
      // The page was rendered for another state of the event: the server's current answer replaces it.
      return reply.eventState === "current" && reply.canEdit === view.canEdit ? "stay" : "reload";
    },
  });
}

// --- Forms (#35) ---

function monthViewAddress(month: string) {
  return "/wall/calendar?month=" + month;
}

function connectFormView({ storage, clock, network, page }: WallDisplayAdapters, view: FormView) {
  const snapshots = snapshotStore({
    storage,
    lock: (name, action) => storage.lock(name, action),
    now: () => clock.now(),
  });

  // Nothing is applied once the page has started to leave.
  let leaving = false;
  let asking = false;
  // From the press of the button until the save has an outcome. Nothing else is asked meanwhile.
  let saving = false;
  // Only the reply to the latest snapshot request is applied.
  let latestRequest = 0;
  let stopWaiting = (): void => undefined;
  // What the form shows now. Until the first reply it shows what the server rendered.
  let canSubmit = true;
  let showsDraft = true;

  function show(message: string, shown: Partial<FormState> & Pick<FormState, "showsDraft" | "showsCurrentEvent">) {
    const state = {
      message,
      canSubmit: message === "",
      buttonReads: undefined,
      checksRequiredFields: true,
      offersReturn: false,
      ...shown,
    };
    canSubmit = state.canSubmit;
    showsDraft = state.showsDraft;
    page.showForm(state);
  }

  function leave(url: string) {
    leaving = true;
    page.hide();
    page.goTo(url);
  }

  /** The draft stays as visible as it was: the household can read it and go on typing through an outage. */
  function loseConnection() {
    snapshots.markDisconnected();
    show("Calendar connection lost. " + view.action + " is unavailable.", { showsDraft, showsCurrentEvent: false });
  }

  /** Clears what a disconnection left behind before anyone sees the form. */
  async function open() {
    await snapshots.clearDisconnected();
    page.reveal();
  }

  /** Asks the server and shows what it says. Resolves to whether the display may change the calendar. */
  async function askServer() {
    const about = new URLSearchParams({ month: view.month });
    if (view.event !== undefined) {
      about.set("event", view.event);
      // The form holds a newer revision once the household has reviewed a stale change.
      about.set("revision", String(page.readForm().revision));
    }
    const requestedAt = clock.now();
    const request = ++latestRequest;
    const isCurrent = () => request === latestRequest && !leaving;
    try {
      const reply = await network.request({ url: wallSnapshotPath + "?" + about, timeout: snapshotRequestTimeout });
      if (!isCurrent()) return false;
      if (reply.status === 403) {
        // The pairing was revoked: nothing of the calendar may remain when the pairing page opens.
        leaving = true;
        page.hide();
        await snapshots.clearDisconnected(true);
        page.goTo(pairingAddress);
        return false;
      }
      if (reply.status < 200 || reply.status > 299) {
        show("The calendar server is unavailable. " + view.action + " is paused.", { showsDraft, showsCurrentEvent: false });
        return false;
      }
      const snapshot: SnapshotReply = JSON.parse(await reply.text());
      const eventState = snapshot.eventState;
      const canEdit = snapshot.canEdit === true;
      if (!isCurrent() || !await snapshots.keep(snapshot, requestedAt, true) || !isCurrent()) return false;
      const panels = { showsDraft: eventState !== "missing", showsCurrentEvent: eventState === "current" };
      if (eventState === "restricted") {
        leave(monthViewAddress(view.month));
      } else if (eventState === "missing") {
        show("Event no longer available.", { ...panels, offersReturn: true });
      } else if (!canEdit) {
        show("Calendar is read-only. " + view.action + " is unavailable.", panels);
      } else if (eventState === "changed") {
        show("Another wall display changed this event.", {
          ...panels, canSubmit: true, buttonReads: "Review current event", checksRequiredFields: false,
        });
      } else {
        show("", panels);
      }
      return canEdit;
    } catch {
      if (isCurrent()) loseConnection();
      return false;
    }
  }

  async function refresh() {
    if (asking || leaving) return;
    stopWaiting();
    if (saving) {
      stopWaiting = clock.wait(retryInterval, refresh);
      return;
    }
    asking = true;
    try {
      await askServer();
    } finally {
      asking = false;
      // A form that cannot be saved is waiting for the connection or the permission to come back.
      if (!leaving) stopWaiting = clock.wait(canSubmit ? refreshInterval : retryInterval, refresh);
    }
  }

  /** Sends the change once. Whatever becomes of it, the display never sends it again on its own. */
  async function sendChange() {
    try {
      const reply = await network.request({ url: view.address, timeout: changeRequestTimeout, form: page.readForm().body });
      if (reply.status >= 200 && reply.status <= 299) {
        const applied: { location: string } = JSON.parse(await reply.text());
        leave(applied.location);
      } else if (reply.status === 403 || reply.status === 404) {
        // No longer permitted, or no such event: the next snapshot reply says which, and what to show.
        await askServer();
      } else {
        const reviewing = page.applyRefusal(await reply.text(), {
          reviewCurrent: reply.status === 409,
          fallbackMessage: "The calendar server did not accept this change.",
        });
        if (reviewing) show("", { showsDraft: true, showsCurrentEvent: true });
      }
    } catch {
      // The change may or may not have reached the server. The next snapshot reply tells the household.
      loseConnection();
    }
  }

  async function save() {
    if (!canSubmit || saving || leaving) return;
    saving = true;
    try {
      if (!await askServer() || !canSubmit || leaving) return;
      if (view.event === undefined) page.submitNatively();
      else await sendChange();
    } finally {
      saving = false;
    }
  }

  page.listen((happened) => {
    if (happened === "put away") page.hide();
    else if (happened === "restored") page.reload();
  });
  const opened = open();
  const disconnectedPageReady = network.whenDisconnectedPageReady();
  // Without the disconnected calendar page the form is the server's own: the browser sends it.
  if (disconnectedPageReady === undefined) return;
  page.onSubmit(save);
  Promise.all([disconnectedPageReady, opened]).then(() => {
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
    // The form works without the disconnected calendar page.
  });
}

// --- End of forms (#35) ---
