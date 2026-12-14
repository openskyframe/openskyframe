// The wall display's connection behaviour: when to ask the server, when to drop to the disconnected calendar,
// and which reply may still be applied. It is told what happened through four adapters (storage, clock, network,
// page) and decides what the wall display shows. It touches nothing else, so Node tests can describe a sequence
// of events with the in-memory adapters (wall-connection-memory.ts) and read what the household would see.
// Browser source (ADR-0013). The browser adapters are in wall-connection-browser.ts.
//
// This file is the module's interface: the adapters, the views a page can be, and the one function that starts it.
// The behaviour of each kind of view is in the wall-connection-*.ts file named after it, and what the live pages
// share is in wall-connection-live-page.ts.
import { snapshotStore } from "./calendar-snapshot.ts";
import { connectDisconnectedView } from "./wall-connection-disconnected.ts";
import { connectEventDetailsView } from "./wall-connection-event-details.ts";
import { connectFormView } from "./wall-connection-form.ts";
import { connectCalendarView } from "./wall-connection-calendar.ts";
import { connectLayoutEditorView } from "./wall-connection-layout-editor.ts";
import type { Appearance } from "./appearance.ts";
import type { CalendarViewAddress } from "./wall-addresses.ts";

/** Storage adapter: what the wall display keeps between pages, shared by every page it has open. */
export type WallStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** Runs the action while no other page of this wall display runs one under the same name. */
  lock<T>(name: string, action: () => T): Promise<T>;
  /** Calls the listener when another page of this wall display changes what is kept: the key, and its value now. */
  onChange(listener: (key: string | null, value: string | null) => void): void;
};

/** Clock adapter: the wall display's own time. */
export type WallClock = {
  /** Milliseconds, on the wall display's clock. */
  now(): number;
  /** Runs the action once, `delay` milliseconds from now. Returns a function that calls it off. */
  wait(delay: number, action: () => void): () => void;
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
   * Rejects when the server cannot be reached, or has not replied in full within `timeout` milliseconds, and also
   * when the browser cancels the request because the page is about to leave.
   * With `form`, posts those fields, encoded as a form posts them, and asks for the reply as JSON: the server
   * then answers with a change reply (change-reply.ts).
   * With `asksForJson` and no form, the request is a GET that asks for the reply as JSON: sent to a form's own
   * address it asks for the current event, sends no change, and is answered with a change reply too.
   */
  request(request: { url: string; timeout: number; form?: string; asksForJson?: boolean }): Promise<WallReply>;
  /** Calls the listener when the browser reports that it went offline (false) or came online (true). */
  onConnectivity(listener: (online: boolean) => void): void;
};

/** A live calendar view as the server rendered it, of whichever kind. */
export type CalendarView = {
  kind: "calendar";
  /** The view's kind and anchor date. */
  shows: CalendarViewAddress;
  title: string;
  /** The view's calendar without its event links: a snapshot is read-only. */
  calendarHtml: string;
  /**
   * The regions around the calendar as the disconnected calendar page shows them (kept-regions.ts): kept widgets
   * without links or forms, every other widget's title and "Unavailable while disconnected". Empty with no region.
   */
  perimeterHtml: string;
  /** The server's clock when it rendered the page. */
  refreshedAt: number;
  /** What the server calls this state of the calendar. A snapshot reply that names another means the view is stale. */
  revision: string | undefined;
  /** The wall display's clock when it asked for this page. */
  requestedAt: number;
};

/** The details of one event as the server rendered them, from where the household reaches the edit form and the delete confirmation. */
export type EventDetailsView = {
  kind: "event details";
  /** YYYY-MM: the month the household came from. */
  month: string;
  /** The calendar view the page leads back to when it names one other than the month view of `month`. */
  returnView?: CalendarViewAddress;
  event: string;
  /** The revision of the event the page shows. */
  revision: string;
  /** Whether the page was rendered for a wall display that may change the event. */
  canEdit: boolean;
  /** On the details of an occurrence of a series: the date that identifies the occurrence (YYYY-MM-DD). */
  occurrence?: string;
};

/**
 * An open form that changes the calendar, as the server rendered it, and what only a form can do: the add form,
 * the edit form, or the delete confirmation, which has no draft and shows the event it deletes in the
 * "Current event" panel. The occurrence form and the occurrence cancellation are the edit form and the delete
 * confirmation of one occurrence of a series; the series form, the review of the recurrence exceptions its edit
 * leaves unmatched and the series deletion confirmation are those of an entire series.
 */
export type FormView = {
  kind: "form";
  /** The word its status messages use for what it does: "Saving", "Deleting". */
  action: string;
  /** YYYY-MM: the month the household came from. */
  month: string;
  /** The calendar view the form leads back to when it names one other than the month view of `month`. */
  returnView?: CalendarViewAddress;
  /** The saved event it changes. Undefined on the add form, whose change the browser sends as an ordinary form. */
  event: string | undefined;
  /** On a form about a series: the date that identifies the occurrence the form was reached from (YYYY-MM-DD). */
  occurrence?: string;
  /**
   * On a form about a series, what its change reaches: `occurrence` for that one occurrence, `series` for the
   * entire series. The browser sends a form whose scope is `series` as an ordinary form, as it does the add form:
   * it carries the administrator password, so of its fields the module reads `revision` alone.
   */
  scope?: string;
  /** Where its change is posted, and where the current event it changes is asked for. */
  address: string;
  /**
   * The error line as the server rendered it: what it said when it refused the change that led to this page, such
   * as a wrong administrator password on a form the browser sends. Empty when it rendered none.
   */
  renderedError: string;
  /** Shows the form in this state. The draft's fields are never touched. */
  show(state: FormState): void;
  /**
   * The revision of the event the form holds, at this moment, read from that one field: no other field is looked
   * at. Undefined on the add form.
   */
  revision(): string | undefined;
  /**
   * Every field of the form at this moment, encoded as a form posts them. The module reads them only to send the
   * change itself, which it never does for the add form or a form whose scope is `series`.
   */
  read(): string;
  /**
   * Puts the event as it is now into the "Current event" panel, as the content the server rendered for that panel
   * (`html`), and its revision into the form, which the next press then carries. Both come from a stale change
   * reply, to a change or to a request for the current event. Whether the panel is shown is left to the module.
   */
  putCurrentEvent(current: { html: string; revision: string }): void;
  /** From now on the listener is called when the household presses the form's button, and the browser does not send the form. */
  onSubmit(listener: () => void): void;
  /** Has the browser send the form its own way, as if the button had been pressed. That replaces the page. */
  submitNatively(): void;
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
  /** The error line: what the server said when it refused the form's last change. Empty shows none. */
  error: string;
};

/**
 * The layout editor at the wall display, as the server rendered it, and what only it can do. Its draft travels in its
 * form, which the browser sends: this module never reads a field of it, the wall PIN least of all.
 */
export type LayoutEditorView = {
  kind: "layout editor";
  /** YYYY-MM: the household's current month, which the editor asks the server about and leaves for. */
  month: string;
  /** Whether the draft the editor holds differs from the stored layout, which is when a draft is open on it. */
  draftChanged: boolean;
  /** Shows the editor in this state. The draft's fields are never touched. */
  show(state: LayoutEditorState): void;
};

/** What the layout editor shows about the connection, all of it decided by this module. */
export type LayoutEditorState = {
  /** The status line. Empty shows none. */
  message: string;
  /** Whether Save can be pressed. */
  canSave: boolean;
};

/** The disconnected calendar page, which the wall display shows while the server cannot be reached, and what only it can do. */
export type DisconnectedView = {
  kind: "disconnected";
  /** The calendar view the page's address names. Undefined when it names none that a wall display can show. */
  shows: CalendarViewAddress | undefined;
  /** Replaces what the page shows. */
  show(screen: DisconnectedScreen): void;
};

/** Everything the disconnected calendar page shows at one time. */
export type DisconnectedScreen = {
  title: string;
  /** The browser tab's title. Undefined leaves it as it is. */
  tabTitle: string | undefined;
  message: string;
  /**
   * The snapshot's calendar and the regions around it, which are empty for a snapshot kept without them, and the
   * server's clock at its last refresh with the wall display's clock at that refresh: the clock and the calendar
   * widgets' entries follow the server's clock by the difference last learned between the two. Undefined shows no
   * calendar, no region and no refresh time.
   */
  calendar: { refreshedAt: number; displayTimeAtRefresh: number; html: string; perimeterHtml: string } | undefined;
  /** Whether "Try again" can be pressed. */
  canRetry: boolean;
};

/**
 * A page shown to a wall display without access: connect, pairing code, or "Display access required".
 * Nothing of the calendar may be kept once it opens.
 */
export type WithoutAccessView = { kind: "without access" };

/** The pages the connection module has a part in. A view carries what only a page of its kind can do. */
export type WallView = CalendarView | EventDetailsView | FormView | LayoutEditorView | DisconnectedView | WithoutAccessView;

/** Page adapter: the one page this module was started on, and what every page can do. */
export type WallPage = {
  /** What the page is, read once. Undefined on a page the module has no part in. */
  view: WallView | undefined;
  /** The wall display's appearance as the page states it now. Undefined on a page that states none. */
  appearance(): Appearance | undefined;
  /** Draws the page in this appearance from now on. Undefined: in none, as the browser prefers. */
  applyAppearance(appearance: Appearance | undefined): void;
  /** Lets the household see the view. Pages are served hidden. */
  reveal(): void;
  hide(): void;
  /** Replaces this page with the one at `url`. */
  goTo(url: string): void;
  reload(): void;
  /** Calls the listener when one of these happens to the page. */
  listen(listener: (happened: WallPageEvent) => void): void;
};

export type WallPageEvent =
  // The browser puts the page away: it is being left, or kept in the back-forward cache.
  | "put away"
  // The browser starts to leave the page for another, or to load it again. It cancels the page's requests in flight,
  // and each fails as if the server were unreachable. The page may still stay: not every navigation replaces it.
  | "about to leave"
  // The browser brings the page back from that cache.
  | "restored"
  // The browser has shown the page, other than from that cache.
  | "shown"
  // The page became visible, or stopped being visible.
  | "visibility changed"
  // Someone pressed "Try again" on the disconnected calendar page.
  | "retry";

export type WallDisplayAdapters = { storage: WallStorage; clock: WallClock; network: WallNetwork; page: WallPage };

/** Starts the connection behaviour of one page of a wall display. Everything after this reaches it through the adapters. */
export function connectWallDisplay(adapters: WallDisplayAdapters) {
  const { storage, clock, page } = adapters;
  const view = page.view;
  if (view === undefined) return;
  const snapshots = snapshotStore({
    storage,
    lock: (name, action) => storage.lock(name, action),
    now: () => clock.now(),
  });

  if (view.kind === "calendar") connectCalendarView(adapters, snapshots, view);
  else if (view.kind === "event details") connectEventDetailsView(adapters, snapshots, view);
  else if (view.kind === "form") connectFormView(adapters, snapshots, view);
  else if (view.kind === "layout editor") connectLayoutEditorView(adapters, snapshots, view);
  else if (view.kind === "disconnected") connectDisconnectedView(adapters, snapshots, view);
  // A wall display without access keeps nothing of the calendar.
  else if (view.kind === "without access") snapshots.clearDisconnected(true);
}
