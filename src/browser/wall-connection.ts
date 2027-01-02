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
import type { ListsContent } from "./lists-reply.ts";
import { connectDisconnectedView } from "./wall-connection-disconnected.ts";
import { connectEventDetailsView } from "./wall-connection-event-details.ts";
import { connectFormView } from "./wall-connection-form.ts";
import { connectCalendarView } from "./wall-connection-calendar.ts";
import { connectLayoutEditorView } from "./wall-connection-layout-editor.ts";
import { connectMealPlanView } from "./wall-connection-meal-plan.ts";
import { connectListsConfirmationView } from "./wall-connection-lists-confirmation.ts";
import { connectAboutView } from "./wall-connection-about.ts";
import type { Appearance } from "./appearance.ts";
import type { IdleSettings } from "./idle-settings.ts";
import type { CalendarSnapshot } from "./calendar-snapshot.ts";
import type { CalendarViewAddress, CarriedCalendarView } from "./wall-addresses.ts";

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
  /**
   * Calls the listener when a form with a draft that the browser posted got no answer from the server, and the browser
   * stays on the page that sent it. The server may have received it.
   */
  onUnansweredPost(listener: () => void): void;
};

/** A live calendar view as the server rendered it, of whichever kind. */
export type CalendarView = {
  kind: "calendar";
  /** The view's kind and anchor date. */
  shows: CalendarViewAddress;
  /**
   * Whether the page's address names no date, so that it is the calendar's default view of today of its kind: it
   * drops to the disconnected page of its kind with no date, which returns to the view of today, so that the wall
   * follows today. Left out, the page drops to the view it shows, at its date.
   */
  followsToday?: boolean;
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
  /** Undefined on a page rendered before it stated one. */
  householdTimezone?: string;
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
  /** The panel the details are in. Undefined on a page without one. */
  panel?: EventPanel;
};

/**
 * What a form changes, as the form states it. The module builds the form's snapshot requests and the words of its
 * messages from this, and from nothing else about the form.
 */
export type FormSubject = EventFormSubject | StoredFormSubject;

/**
 * An event of the calendar: the add form, the edit form, or the delete confirmation, which has no draft and shows
 * the event it deletes in the "Current event" panel. The occurrence form and the occurrence cancellation are the
 * edit form and the delete confirmation of one occurrence of a series; the series form, the review of the
 * recurrence exceptions its edit leaves unmatched and the series deletion confirmation are those of an entire series.
 */
export type EventFormSubject = {
  about: "event";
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
};

/**
 * Anything else the server stores, such as a shared list or a meal slot. The snapshot reply says nothing about it and the
 * calendar's permissions play no part in it: its snapshot requests name no month and no event, and tell only
 * whether the server answers, so that saving pauses while it does not. Its change is always sent by this module,
 * and the change reply alone says what became of it. It is the one way a form keeps a draft of something the server
 * stores other than the calendar: shared lists now, and the forms of meals and chores are meant to use it too.
 */
export type StoredFormSubject = {
  about: "stored";
  /** What its messages call it at the start of a sentence: "List", "Item", "Meal slot". */
  name: string;
  /**
   * The calendar view the page's address carries: the view the wall last showed, with or without its date. The page
   * asks for that view's snapshot and drops to its disconnected page. Undefined carries the month of today, as the
   * address that names nothing does.
   */
  returnView?: CarriedCalendarView;
  /**
   * On a form of its own that stays on screen when the server is lost only while a draft is open on it, as the rename
   * and item forms and a meal slot's form: without one it leaves for the disconnected calendar, as the index and a
   * list's page do. Left out, a form of its own stays whatever it holds.
   */
  staysOnlyWithDraft?: boolean;
  /**
   * On the rename, item and meal slot forms: the name of the field that holds the draft, which a save refused for its
   * draft marks in error. Left out, no refusal marks a field.
   */
  draftField?: string;
  /**
   * On the index and a list's page, whose form creates a list or adds an item around what the page shows: the list
   * the page is about (undefined on the index) and the revision of what it shows, as the lists reply gives it. Such a
   * form adds something new, so the browser sends it once the server answers, as it sends the calendar's add form.
   * With no draft in progress the page is replaced when what it shows has changed, and leaves for the disconnected
   * calendar when the server is lost. Undefined on a form of its own, which the module sends.
   */
  page?: { list: string | undefined; revision: string };
};

/** An open form, as the server rendered it, and what only a form can do. */
export type FormView = {
  kind: "form";
  /** The word its status messages use for what it does: "Saving", "Deleting". */
  action: string;
  subject: FormSubject;
  /** Where its change is posted, and where the current state of what it changes is asked for. */
  address: string;
  /**
   * The error line as the server rendered it: what it said when it refused the change that led to this page, such
   * as a wrong administrator password on a form the browser sends. Empty when it rendered none.
   */
  renderedError: string;
  /** The name of the field that error line is about, on a form with a `draftField` the server rendered in error. */
  renderedFieldInError: string | undefined;
  /**
   * Whether the server rendered the current panel with something in it, as it does on a form refused because what
   * it changes changed, and on the delete confirmation.
   */
  renderedCurrent: boolean;
  /** Shows the form in this state. What the draft's fields hold is never touched. */
  show(state: FormState): void;
  /** Moves focus to the field of this name. */
  focusField(name: string): void;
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
   * Puts what the form changes as it is now, the event or the list or item, into the panel of what is reviewed, as
   * the content the server rendered for that panel (`html`), and its revision into the form, which the next press
   * then carries. Both come from a stale change reply, to a change or to a request for the current state; the reply's
   * wire key for the content stays `currentEventHtml`. Whether the panel is shown is left to the module.
   */
  putCurrent(current: { html: string; revision: string }): void;
  /**
   * Whether the household has typed a draft: a field it types into holds more than white space, or, on a form that
   * stays only with a draft open, as the rename and item forms and a meal slot's form, something other than what the
   * form was rendered with: on a meal slot's form, a meal entry other than the one it was rendered with.
   */
  hasDraft(): boolean;
  /**
   * Puts what the page shows around the form, its draft aside, as the lists reply gives it now: each part of the page
   * by its name, and the tab's title. Only a form on the index or a list's page is told this.
   */
  putPage(content: ListsContent): void;
  /** From now on the listener is called when the household presses the form's button, and the browser does not send the form. */
  onSubmit(listener: () => void): void;
  /**
   * Whether its Cancel sends a form, as the series review's does, which leaves for the series form with the draft. On
   * every other form Cancel is a link.
   */
  cancelPosts: boolean;
  /**
   * Calls the listener when the browser sends the form of such a Cancel. It returns whether the answer to an earlier save
   * never came, which that form then tells the server.
   */
  onCancelPost(listener: () => boolean): void;
  /** Empties the administrator password's field, unread. */
  forgetPassword(): void;
  /**
   * Has the browser send the form its own way, as if the button had been pressed. That replaces the page. `answerLost`: the
   * answer to an earlier save of the form never came, which a form about an entire series tells the server.
   * Returns whether it does send it: it sends none that holds an empty required field.
   */
  submitNatively(answerLost: boolean): boolean;
  /** On a form about an event: the panel the form is in, over the calendar view it leads back to. */
  panel?: EventPanel;
};

/** A link to another wall page that the household pressed, or what closes an event panel, which leads to one as well. */
export type PressedLink = {
  /** The address it leads to. */
  url: string;
  /** Opens that page, as the browser does for a link. */
  open(): void;
  /** Says of the link whether the server is being asked for its page, before this one is left for it. */
  showTrying(trying: boolean): void;
};

/** How the household closes an event panel: Cancel discards what was typed, anything else keeps it. */
export type PanelDismissal = "keeps the draft" | "discards the draft";

export type EventPanel = {
  /** The revision of the calendar behind the panel, as the server rendered it. Undefined when it rendered none. */
  calendarRevision: string | undefined;
  /** Shows this calendar behind the panel from now on, in place of the one there. */
  showCalendar(calendar: ReadOnlyCalendar): void;
  /** Leaves nothing of the calendar behind the panel. */
  hideCalendar(): void;
  /** Whether the draft the form was opened with was kept after a save whose answer never came. */
  draftAfterLostAnswer: boolean;
  /**
   * Keeps what was typed for the next time the form is opened, if anything was. `answerLost`: a save of it was sent whose
   * answer has not come. `sent` says that the form is being sent: it is forgotten when a calendar view says it was saved.
   */
  keepDraft(answerLost: boolean, sent?: "sent"): void;
  /**
   * Forgets what was typed. When what the panel is about is gone, so is whatever was typed into any form about it: an
   * occurrence's, or the whole series'. When the event may not be shown any more, that is every form about the event.
   */
  discardDraft(because?: "gone" | "not shown"): void;
  /** Takes the panel off the screen, and leaves the calendar behind it there, for reading only, until the next page comes. */
  close(): void;
  /** Calls the listener when the household asks to close the panel. */
  onDismiss(listener: (dismissal: PanelDismissal) => void): void;
  /** Says of the panel's Cancel, or Back, what a pressed link says of itself (`PressedLink`). */
  showTrying(trying: boolean): void;
};

/** What a form shows about the connection and the event, all of it decided by this module. */
export type FormState = {
  /** The status line. Empty shows none. */
  message: string;
  /** Whether the form's button can be pressed. */
  canSubmit: boolean;
  /**
   * Whether the server does not answer as it should. While it does not, the Cancel of the series review, which asks the
   * server for the series form, cannot be pressed either. The Cancel of every other form is a link, and stays one.
   */
  awaitsServer: boolean;
  /**
   * Whether the browser is sending a form of a page about an entire series. Until its answer comes no other can be sent:
   * neither button can be pressed, and the one with the focus keeps it.
   */
  isSending: boolean;
  /** What the button reads in place of the form's own words. */
  buttonReads: string | undefined;
  /** Whether the browser refuses a press while a required field is empty. */
  checksRequiredFields: boolean;
  /** Whether the link back is offered: to the calendar on a form about an event, to Lists on a list's page. */
  offersReturn: boolean;
  showsDraft: boolean;
  /** The "Current event" panel, which the page shows only when it has an event to put in it. */
  showsCurrentEvent: boolean;
  /** The error line: what the server said when it refused the form's last change. Empty shows none. */
  error: string;
  /**
   * The name of the field the error line is about, which is marked in error as the server marks it: described by the
   * error before its own help, and invalid. Undefined marks none, and leaves the draft's field its own help alone.
   */
  fieldInError: string | undefined;
  /**
   * What the page shows in place of everything of the form's subject other than the draft: what the page shows
   * around the form and the current panel. Empty shows the subject. Only a form about something else the server
   * stores is ever shown with words here.
   */
  subjectReplacedBy: string;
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
  /** Calls the listener when the browser posts the draft: with Save, or for a step of it. */
  onPost(listener: (post: "save" | "step") => void): void;
  /** Empties the wall PIN's field, unread. */
  forgetPin(): void;
  /** Has the draft say, from now on and through every step, that a Save of it got no answer. */
  markSaveUnanswered(): void;
};

/** What the layout editor shows about the connection, all of it decided by this module. */
export type LayoutEditorState = {
  /** The status line. Empty shows none. */
  message: string;
  /**
   * Whether the draft can be posted: with Save, or for a step of it, by a button or by dragging a widget. While it cannot,
   * no button of the editor's form can be pressed and nothing can be dragged.
   */
  canPost: boolean;
};

/**
 * The meal plan for one week, as the server rendered it. It is replaced when a meal slot of its week changes, and
 * nothing of it is kept: it leaves for the disconnected calendar when the server is lost.
 */
export type MealPlanView = {
  kind: "meal plan";
  /** The week parameter in the page's address, as written there: null when it names none, as This week's address does. */
  week: string | null;
  /** The revision of the week the page shows, which the meal plan reply is compared with. */
  revision: string;
  /** The calendar view the page's address carries, as a lists page's has it: its snapshot is asked for and it drops to its disconnected page. */
  returnView?: CarriedCalendarView;
};

/** The disconnected calendar page, which the wall display shows while the server cannot be reached, and what only it can do. */
export type DisconnectedView = {
  kind: "disconnected";
  /**
   * The calendar view the page's address names, which it returns to when the server answers again
   * (`disconnectedPageReturnView`): a view at its date, or a kind of view with no date, which returns to that kind's
   * view of the household's date then. Undefined when it names neither, and the page returns to the view it kept.
   */
  shows: CarriedCalendarView | undefined;
  /**
   * What the page says when it stands in for the server's answer to a one-press post, which never arrived, so that the
   * change may or may not be saved, as its address tells (`unansweredPressWords`): the service worker answers such a
   * post with this page, and never sends it again. Such a page never loads itself again, which would send the post.
   * Undefined on a page that answers none.
   */
  unansweredPress?: string;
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
   * calendar, no region and no refresh time. `shows` is the calendar view, which a snapshot kept before it named one
   * leaves out, and `householdTimezone` what a picture of the calendar tells the time in.
   */
  calendar: {
    refreshedAt: number; displayTimeAtRefresh: number; html: string; perimeterHtml: string;
    shows?: CalendarViewAddress; householdTimezone?: string;
  } | undefined;
  /** Whether "Try again" can be pressed. */
  canRetry: boolean;
};

/**
 * A confirmation about a shared list: the one that removes the checked items and the one that deletes the list with
 * the administrator password. It holds no draft, and a typed password is none, so it leaves for the disconnected
 * calendar page when the server is lost, and nothing of the list stays on screen or in storage.
 */
export type ListsConfirmationView = {
  kind: "lists confirmation";
  /** The address the confirmation is opened at, whichever address the page is at: it can be the answer to its own refused post. */
  address?: string;
  /** The calendar view the page's address carries, as a lists form's subject has it. */
  returnView?: CarriedCalendarView;
};

/**
 * The About page, as a paired wall display is sent it: a wall page that is not the calendar and holds no draft, so it
 * leaves for the disconnected calendar page when the server is lost, as ruled. The About page sent to a browser
 * that holds no display pairing is no page this module has a part in, and stays.
 */
export type AboutView = {
  kind: "about";
  /** The calendar view the page's address carries, as a lists form's subject has it. */
  returnView?: CarriedCalendarView;
};

/**
 * The chores page. Its Complete and Undo are one-press controls and it holds no draft, so it leaves for the
 * disconnected calendar page when the server is lost, as a confirmation about a shared list does.
 */
export type ChoresView = {
  kind: "chores";
  /** The calendar view the page's address carries, as a lists page's has it. */
  returnView?: CarriedCalendarView;
};

/**
 * A page shown to a wall display without access: connect, pairing code, or "Display access required".
 * Nothing of the calendar may be kept once it opens.
 */
export type WithoutAccessView = { kind: "without access" };

/** The pages the connection module has a part in. A view carries what only a page of its kind can do. */
export type WallView =
  | CalendarView | EventDetailsView | FormView | LayoutEditorView | MealPlanView | ListsConfirmationView | ChoresView | AboutView
  | DisconnectedView | WithoutAccessView;

/** The calendar of a snapshot reply and the view it is of, with the wall display's clock when it was asked for. */
export type ReadOnlyCalendar = Pick<CalendarSnapshot, "title" | "calendarHtml" | "perimeterHtml" | "refreshedAt">
  & { shows: CalendarViewAddress | undefined; displayTimeAtRefresh: number };

/** Page adapter: the one page this module was started on, and what every page can do. */
export type WallPage = {
  /** What the page is, read once. Undefined on a page the module has no part in. */
  view: WallView | undefined;
  /** The wall display's appearance as the page states it now. Undefined on a page that states none. */
  appearance(): Appearance | undefined;
  /** Draws the page in this appearance from now on. Undefined: in none, as the browser prefers. */
  applyAppearance(appearance: Appearance | undefined): void;
  /** The wall display's idle settings as the page states them now. Undefined on a page that states none. */
  idleSettings(): IdleSettings | undefined;
  /** Has the page state these from now on. The idleness adapter reads them there, and is told of it (`idleSettingsChanged`). */
  applyIdleSettings(settings: IdleSettings): void;
  /**
   * Says that `reveal` will be called, or the page replaced, however long that takes. A page whose script never says so,
   * as one that threw before it did, shows its form by itself (form-fallback.ts), or says that its calendar is not shown
   * (calendar-fallback.ts).
   */
  undertakeReveal(): void;
  /**
   * On a calendar view: says that its calendar is not shown and offers to open it again, with nothing of the calendar or
   * the regions around it left on the page.
   */
  sayCalendarNotShown(): void;
  /**
   * On any other page than a calendar view: says that the connection is lost, with nothing left on the page of what it
   * held. A form's fields can be read no more by then.
   */
  sayConnectionLost(): void;
  /**
   * On a page that says either of these: says, and has a screen reader say, that the server is unreachable, also when the
   * page says so already. Any other page has words of its own for it.
   */
  sayServerUnreachable(): void;
  /** Lets the household see the view. Pages are served hidden. */
  reveal(): void;
  hide(): void;
  /** Hides the view and the regions around it, so that nothing of the calendar is left on the page. */
  hideEverything(): void;
  /**
   * On a calendar view: shows this calendar and its regions in place of the page's own, for reading only, scrolled to
   * where the page was. Nothing of the page's own calendar and regions is left on it, and none of its controls can be used.
   */
  showReadOnly(calendar: ReadOnlyCalendar): void;
  /** Replaces this page with the one at `url`, scrolled to where this one was if it is to keep its place. */
  goTo(url: string, keepsPlace?: boolean): void;
  reload(): void;
  /**
   * Calls the listener when the household presses a link to another wall page. It returns whether it sees to the press: the
   * browser does not open the link then.
   */
  onLinkPress(listener: (pressed: PressedLink) => boolean): void;
  /**
   * Forgets every event draft this window keeps, and keeps none from now on: the pairing was revoked. The page does so
   * itself before it leaves, since the script of the pairing page comes after that page is shown, or not at all.
   */
  forgetDrafts(): void;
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

/**
 * Idleness adapter: the picture that an idle wall display draws over the page, the black it goes dark in, and the touch
 * that ends either. The idle module (idle-display.ts) is the one that decides about them.
 */
export type WallIdleness = {
  /** Whether the page is covered, or the touch that ended that is not over: the page is not replaced meanwhile. */
  holdsPage(): boolean;
  /** Calls the listener when that is so no more. It can be called when nothing was held. */
  onRelease(listener: () => void): void;
  /** Calls the listener in the moment that what covers the page ends, before the browser draws the page. */
  onUncover(listener: () => void): void;
  /** Gives the calendar as the server has it now, which the picture shows from now on. The server is not lost any more. */
  showCalendar(snapshot: CalendarSnapshot): void;
  /**
   * The page states the display's idle settings anew. Where they are others than before, what covers the page is at once
   * what is due by them, with nobody touching the display: a picture or dark can begin by this, and end. A picture that
   * begins shows the calendar of `snapshot`, the reply that brought them, if there is one.
   */
  idleSettingsChanged(snapshot?: CalendarSnapshot): void;
  /** The server is lost: a picture goes on with the calendar it has, and says so until it is given the next one. */
  loseServer(): void;
  /** What a picture shows may not be shown any more: ends it without a touch. The display still goes dark at its time, and one that is dark stays so. */
  endPicture(): void;
  /**
   * The page is to be replaced: from now on nothing that is done to the display reaches it, also once it is on screen
   * again and the touch that woke it is over.
   */
  keepTouchesFromPage(): void;
  /** The page is not replaced after all, and says so: what is done to the display reaches it again. */
  giveTouchesToPage(): void;
  /** Ends the picture or dark for good, without a touch. */
  end(): void;
};

/** `idleness` is left out where no page is ever covered, as in a test of the rest. */
export type WallDisplayAdapters = { storage: WallStorage; clock: WallClock; network: WallNetwork; page: WallPage; idleness?: WallIdleness };

/** Starts the connection behaviour of one page of a wall display. Everything after this reaches it through the adapters. */
export function connectWallDisplay(display: WallDisplayAdapters) {
  const { storage, clock } = display;
  const { view } = display.page;
  if (view === undefined) return;
  // Firefox freezes a page that it keeps in its back-forward cache, right after telling it that it was put away and then
  // that its visibility changed. A lock that the page asks for in between is given to it and stays taken, and the next
  // live page waits for that lock before it asks the server anything, and on a display that was disconnected before it is
  // shown. What was asked for before is no danger: Firefox does not keep a
  // page that waits for a lock.
  let putAway = false;
  const page: WallPage = {
    ...display.page,
    listen: (listener) => display.page.listen((happened) => {
      if (happened === "put away") putAway = true;
      else if (happened === "restored") putAway = false;
      listener(happened);
    }),
  };
  const adapters = { ...display, page };
  const snapshots = snapshotStore({
    storage,
    // A page that is put away asks for nothing: what it waits for comes with the page the browser restores.
    lock: (name, action) => putAway ? new Promise(() => {}) : storage.lock(name, action),
    now: () => clock.now(),
  });

  if (view.kind === "calendar") connectCalendarView(adapters, snapshots, view);
  else if (view.kind === "event details") connectEventDetailsView(adapters, snapshots, view);
  else if (view.kind === "form") connectFormView(adapters, snapshots, view);
  else if (view.kind === "layout editor") connectLayoutEditorView(adapters, snapshots, view);
  else if (view.kind === "meal plan") connectMealPlanView(adapters, snapshots, view);
  else if (view.kind === "lists confirmation" || view.kind === "chores") connectListsConfirmationView(adapters, snapshots, view);
  else if (view.kind === "about") connectAboutView(adapters, snapshots, view);
  else if (view.kind === "disconnected") connectDisconnectedView(adapters, snapshots, view);
  // A wall display without access keeps nothing of the calendar.
  else if (view.kind === "without access") snapshots.clearDisconnected(true);
}
