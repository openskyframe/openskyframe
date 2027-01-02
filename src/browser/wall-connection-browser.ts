// Browser adapters for the wall display's connection module: the real storage, clock, network and page.
// Browser source (ADR-0013). The Firefox suite is what proves these; the module's own tests use the in-memory ones.
import { putCalendarNotShown, type CalendarFallbackWindow } from "./calendar-fallback.ts";
import { keepRegion } from "./kept-regions.ts";
import { isAppearance } from "./appearance.ts";
import { idleSettingsAttributes, statedIdleSettings } from "./stated-idle-settings.ts";
import { headingNeeds, shorterHeadings, shownDates } from "./calendar-heading.ts";
import {
  calendarViewMark, calendarViewMarked, calendarViewNamed, carriedCalendarView, carryingCalendarView, changeScopes, listParameter, disconnectedPageReturnView, unansweredPostMessage, unansweredPressWords,
  wallSnapshotWorkerPath, weekParameter,
} from "./wall-addresses.ts";
import { calendarRetryTimes } from "./wall-connection-timing.ts";
import { connectWallDisplay } from "./wall-connection.ts";
import {
  allDayHeightProperty, calendarNotShownParts, dayDateHeightProperty, displayTimeAtRefreshAttribute, focusOutlineRoom, headingFormClasses, hookDataKey, hookSelector, listFormFields,
  mealFormFields, monthNeverScrollsIn, monthTextAttribute, monthWeekProperty, moreOnDateName, navigationBarHeightProperty, seriesFormFields, timedRegion, wallFormFields, wallHooks, weekHeadingProperty, layoutSaveAction,
} from "./wall-markup.ts";
import { allDayScrollsAway, householdHour, openingPlace, type AllDayRoom } from "./all-day-room.ts";
import { drawMonthAsWritten, fitMonthWeeks, keepBarClear, keepWeekHeadingsWhole, type MonthDate } from "./text-size-fit.ts";
import type {
  CalendarView, DisconnectedScreen, DisconnectedView, EventDetailsView, EventPanel, FormSubject, FormView, LayoutEditorView, ListsConfirmationView, MealPlanView, ReadOnlyCalendar, WallClock, WallIdleness,
  WallNetwork, WallPage,
  WallReply, WallStorage, WallView,
} from "./wall-connection.ts";
import type { WallHook } from "./wall-markup.ts";
import { startWidgetBehaviours } from "./widget-behaviours.ts";
import { markReplacements } from "./last-touch.ts";
import { linkFollowed, showLinkTrying } from "./pressed-link.ts";
import { controlToFocus, forgetFocusLeft, leaveFocusOn, rememberEntry } from "./focus-return.ts";
import type { eventDrafts } from "./event-drafts.ts";
import type { OpenedPanel } from "./event-panel-browser.ts";

export type PageElement = {
  dataset: Record<string, string | undefined>;
  hidden: boolean;
  textContent: string | null;
  innerHTML: string;
  outerHTML: string;
  className: string;
  attributes: Iterable<{ name: string; value: string }>;
  childNodes: Iterable<unknown>;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  append(...nodes: unknown[]): void;
  before(...nodes: unknown[]): void;
  after(...nodes: unknown[]): void;
  remove(): void;
  cloneNode(deep: boolean): PageElement;
  closest(selector: string): PageElement | null;
  querySelectorAll(selector: string): Iterable<PageElement>;
  replaceWith(...nodes: unknown[]): void;
  dateTime?: string;
  querySelector(selector: string): PageElement | null;
  replaceChildren(...nodes: unknown[]): void;
  removeAttribute(name: string): void;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event: { preventDefault(): void; submitter?: { value: string } | null }) => void): void;
  firstElementChild: unknown;
  focus(): void;
};

type FieldElement = Pick<PageElement, "getAttribute" | "setAttribute" | "removeAttribute" | "focus"> & { value: string; defaultValue?: string };
type FormElement = PageElement & {
  action: string;
  elements: Record<string, FieldElement | undefined>;
  requestSubmit(submitter: unknown): void;
};
type SubmitButton = PageElement & { disabled: boolean; formNoValidate: boolean };

/**
 * Says of buttons whether they can be pressed for now, to a screen reader too. They keep the focus, which a disabled
 * button loses: the household comes back to where it was. What such a press would do is up to `refusePosts`.
 */
function tellPressable(buttons: Iterable<PageElement>, canBePressed: boolean) {
  for (const button of buttons) {
    if (canBePressed) button.removeAttribute("aria-disabled");
    else button.setAttribute("aria-disabled", "true");
  }
}

/**
 * Has the browser not send a form while `isRefused`, however that is asked for: a press, the Enter key in a field, or a
 * script. `sent` is called when it does send it, with the value of the button pressed, if any.
 */
function refusePosts(form: PageElement, isRefused: () => boolean, sent: (button: string | undefined) => void) {
  form.addEventListener("submit", (event) => {
    if (isRefused()) event.preventDefault();
    else sent(event.submitter?.value);
  });
}

/** Empties the field a password or the wall PIN is typed into, without reading it. */
function emptyPasswordField(form: PageElement) {
  const field = form.querySelector("input[type=password]") as (PageElement & { value: string }) | null;
  if (field) field.value = "";
}

/** The parts of a browser window the adapters use. A page passes its own global object. */
export type BrowserWindow = {
  document: {
    hidden: boolean;
    documentElement: Pick<PageElement, "dataset" | "setAttribute" | "removeAttribute">;
    querySelector(selector: string): PageElement | null;
    querySelectorAll(selector: string): Iterable<PageElement>;
    createElement(tag: string): PageElement;
    title: string;
    addEventListener(type: string, listener: (event: { target: unknown }) => void): void;
  };
  FormData: new (form: unknown) => unknown;
  URLSearchParams: new (fields: unknown) => { toString(): string };
  location: {
    replace(url: string): void;
    assign(url: string): void;
    reload(): void;
    pathname: string;
    search: string;
  };
  navigator: {
    serviceWorker?: {
      register(path: string, options: { scope: string }): Promise<unknown>;
      ready: Promise<unknown>;
      addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
    };
    locks?: { request<T>(name: string, action: () => T): Promise<T> };
  };
  localStorage: Pick<WallStorage, "getItem" | "setItem" | "removeItem">;
  sessionStorage: Pick<WallStorage, "getItem" | "setItem" | "removeItem">;
  scrollY: number;
  scrollTo(options: { top: number; behavior: "instant" }): void;
  performance: {
    now(): number;
    /** Absent where nothing tells how the page was come to, as in a test's browser. */
    getEntriesByType?(type: "navigation"): Iterable<{ type?: string }>;
  };
  Date: { now(): number };
  /** Absent where the page's sizes are not followed, as in a test's browser. */
  ResizeObserver?: new (callback: () => void) => { observe(target: unknown): void; disconnect(): void };
  AbortSignal: { timeout(duration: number): unknown };
  fetch(
    url: string,
    options: { cache: "no-store"; signal: unknown; method?: "POST"; headers?: Record<string, string>; body?: unknown },
  ): Promise<WallReply>;
  setTimeout(action: () => void, delay: number): unknown;
  clearTimeout(timer: unknown): void;
  addEventListener(
    type: string,
    // `persisted` is that of a page show, `key` and `newValue` those of a storage event.
    listener: (event: { persisted?: boolean; key?: string | null; newValue?: string | null }) => void,
  ): void;
  /** These two are used only where the page's sizes are followed. */
  innerHeight?: number;
  removeEventListener?(type: string, listener: () => void): void;
};

export function browserStorage(browser: BrowserWindow): WallStorage {
  return {
    // Reading `localStorage` itself can throw, so it is read at each use, where the caller expects that.
    getItem: (key) => browser.localStorage.getItem(key),
    setItem: (key, value) => browser.localStorage.setItem(key, value),
    removeItem: (key) => browser.localStorage.removeItem(key),
    lock: (name, action) => browser.navigator.locks
      ? browser.navigator.locks.request(name, action)
      : Promise.resolve().then(action),
    onChange(listener) {
      browser.addEventListener("storage", (event) => listener(event.key ?? null, event.newValue ?? null));
    },
  };
}

/** What the browser keeps for this window alone. Reading `sessionStorage` itself can throw too. */
export function browserSession(browser: Pick<BrowserWindow, "sessionStorage">): BrowserWindow["sessionStorage"] {
  return {
    getItem: (key) => browser.sessionStorage.getItem(key),
    setItem: (key, value) => browser.sessionStorage.setItem(key, value),
    removeItem: (key) => browser.sessionStorage.removeItem(key),
  };
}

export function browserClock(browser: BrowserWindow): WallClock {
  return {
    now: () => browser.Date.now(),
    wait(delay, action) {
      const timer = browser.setTimeout(action, delay);
      return () => browser.clearTimeout(timer);
    },
    monotonic: () => browser.performance.now(),
  };
}

/**
 * Has the browser install the service worker that delivers the disconnected calendar page. Resolves once that
 * worker is active. Undefined in a browser that has no service workers.
 */
export function installDisconnectedCalendarPage(browser: BrowserWindow) {
  const serviceWorker = "serviceWorker" in browser.navigator ? browser.navigator.serviceWorker : undefined;
  return serviceWorker?.register(wallSnapshotWorkerPath, { scope: "/" }).then(() => serviceWorker.ready);
}

function browserNetwork(browser: BrowserWindow): WallNetwork {
  return {
    whenDisconnectedPageReady: () => installDisconnectedCalendarPage(browser),
    request({ url, timeout, form, asksForJson }) {
      const signal = browser.AbortSignal.timeout(timeout);
      const headers = { Accept: "application/json" };
      if (form === undefined) return browser.fetch(url, { cache: "no-store", signal, ...(asksForJson ? { headers } : {}) });
      // The change a form makes, sent in the encoding the browser itself would post it in.
      return browser.fetch(url, { method: "POST", headers, body: new browser.URLSearchParams(form), cache: "no-store", signal });
    },
    onConnectivity(listener) {
      browser.addEventListener("offline", () => listener(false));
      browser.addEventListener("online", () => listener(true));
    },
    onUnansweredPost(listener) {
      const { serviceWorker } = browser.navigator;
      serviceWorker?.addEventListener("message", ({ data }) => { if (data === unansweredPostMessage) listener(); });
    },
  };
}

/**
 * A disconnected calendar snapshot is read-only, so its events do not link anywhere. Unwrapping a link leaves what the
 * snapshot writes: the live views put a link's words in the same element the snapshot puts them in.
 */
function unwrapLinks(calendar: PageElement) {
  for (const link of calendar.querySelectorAll("a")) link.replaceWith(...link.childNodes);
}

/** The regions of the frame: elements of the frame itself, which is the page's body or lies behind an event panel, around its centre. */
const regionsOfFrame = ":scope > " + hookSelector(wallHooks.region);

/** The regions of the page as the disconnected calendar page shows them (kept-regions.ts), in document order. */
function keptRegions(browser: BrowserWindow) {
  const body = browser.document.querySelector("body");
  return Array.from(body?.querySelectorAll(regionsOfFrame) ?? [], (region) => {
    const kept = region.cloneNode(true);
    keepRegion(kept, (tag) => browser.document.createElement(tag));
    return kept.outerHTML;
  }).join("");
}

function calendarView(browser: BrowserWindow, calendar: PageElement): CalendarView {
  const withoutLinks = calendar.cloneNode(true);
  unwrapLinks(withoutLinks);
  // The sizes the page's script sets through the CSSOM (ADR-0020) are this page's measurements: the snapshot keeps the
  // markup as the server wrote it, without a style attribute, and is measured again where it is drawn.
  for (const sized of withoutLinks.querySelectorAll("[style]")) sized.removeAttribute("style");
  for (const view of withoutLinks.querySelectorAll(".day-view, .week-view")) view.setAttribute(wallHooks.allDayScrolls, "");
  // So are the entries a month draws in each date: the snapshot draws them as the server wrote them.
  drawMonthAsWritten(monthDates(withoutLinks));
  return {
    kind: "calendar",
    shows: calendarViewMarked(calendar.dataset[hookDataKey(wallHooks.pairedCalendar)] ?? ""),
    // An address that names no date is the calendar's default view of today of its kind, which the wall follows.
    followsToday: carriedCalendarView(browser.location.search).date === undefined,
    // A calendar view's heading holds each of its forms (toolbar-heading.ts); the snapshot keeps the full one.
    title: (browser.document.querySelector(`h1 .${headingFormClasses[0]}`) ?? browser.document.querySelector("h1"))?.textContent ?? "",
    calendarHtml: withoutLinks.innerHTML,
    perimeterHtml: keptRegions(browser),
    refreshedAt: Number(calendar.dataset[hookDataKey(wallHooks.refreshedAt)]),
    householdTimezone: calendar.dataset[hookDataKey(wallHooks.householdTimezone)],
    revision: calendar.dataset[hookDataKey(wallHooks.calendarRevision)],
    requestedAt: Math.floor(browser.Date.now() - browser.performance.now()),
  };
}

function eventDetailsView(details: PageElement): EventDetailsView {
  return {
    kind: "event details",
    month: details.dataset[hookDataKey(wallHooks.detailsMonth)] ?? "",
    returnView: calendarViewNamed({
      view: details.dataset[hookDataKey(wallHooks.detailsView)], date: details.dataset[hookDataKey(wallHooks.detailsViewDate)],
    }),
    event: details.dataset[hookDataKey(wallHooks.detailsEvent)] ?? "",
    revision: details.dataset[hookDataKey(wallHooks.detailsRevision)] ?? "",
    canEdit: details.dataset[hookDataKey(wallHooks.detailsCanEdit)] === "true",
    occurrence: details.dataset[hookDataKey(wallHooks.detailsOccurrence)],
  };
}

/** A form about an event of the calendar: the add and edit forms and the delete confirmation. */
function eventFormView(browser: BrowserWindow, form: FormElement): FormView {
  return formView(browser, form, form.dataset[hookDataKey(wallHooks.eventMutation)] ?? "", {
    about: "event",
    month: form.elements[wallFormFields.month]?.value ?? "",
    returnView: calendarViewNamed({ view: form.elements[wallFormFields.view]?.value, date: form.elements[wallFormFields.viewDate]?.value }),
    event: form.elements[wallFormFields.event]?.value,
    occurrence: form.elements[wallFormFields.occurrence]?.value,
    scope: form.elements[wallFormFields.scope]?.value,
  });
}

/**
 * A form with a draft about something else the server stores: the form of the lists index, which creates a list, and
 * of a list's page, which adds an item, each of which carries the revision of what its page shows; and the forms that
 * rename a list and edit an item and a meal slot's form, which stay on a lost connection only with a draft open.
 */
function storedFormView(browser: BrowserWindow, form: FormElement): FormView {
  const pageRevision = form.dataset[hookDataKey(wallHooks.listsRevision)];
  return formView(browser, form, "Saving", {
    about: "stored",
    name: form.dataset[hookDataKey(wallHooks.storedForm)] ?? "",
    // The calendar view the page's address carries, which its form's address carries too.
    returnView: carriedCalendarView(browser.location.search),
    // The index and a list's page carry the revision of what the page shows; the rename and item forms, which are
    // rendered holding what they change, and a meal slot's form stay on a lost connection only with a draft open.
    ...(pageRevision === undefined
      ? {
        staysOnlyWithDraft: true,
        // The list's name on the rename form, the item's text on the item form and the meal entry on a meal slot's form.
        draftField: [listFormFields.name, listFormFields.text, mealFormFields.entry].find((name) => form.elements[name] !== undefined),
      }
      : { page: { list: form.elements[listFormFields.list]?.value, revision: pageRevision } }),
  });
}

/** A confirmation about a shared list. It is opened at the address it is posted to, with its list named there too. */
function listsConfirmationView(browser: BrowserWindow, form: FormElement): ListsConfirmationView {
  const { pathname, search } = browser.location;
  const [returnView, list] = [carriedCalendarView(search), form.elements[listFormFields.list]?.value];
  const address = list === undefined ? undefined : carryingCalendarView(pathname + "?" + new URLSearchParams({ [listParameter]: list }), returnView);
  return { kind: "lists confirmation", returnView, address };
}

/** The meal plan for one week: the week its address names, and the revision of the week it shows. */
function mealPlanView(browser: BrowserWindow, plan: PageElement): MealPlanView {
  return {
    kind: "meal plan",
    week: new URLSearchParams(browser.location.search).get(weekParameter),
    revision: plan.dataset[hookDataKey(wallHooks.mealPlanRevision)] ?? "",
    returnView: carriedCalendarView(browser.location.search),
  };
}

/** A form page as the server rendered it, with the DOM work of what the connection module shows on it and reads from it. */
function formView(browser: BrowserWindow, form: FormElement, action: string, subject: FormSubject): FormView {
  const find = (selector: string) => browser.document.querySelector(selector);
  const storedContent = hookSelector(wallHooks.storedContent);
  const contentName = hookDataKey(wallHooks.storedContent);
  const button = form.querySelector('[type="submit"]') as SubmitButton;
  const buttonLabel = button.textContent;
  const status = find(hookSelector(wallHooks.mutationStatus));
  const error = find(hookSelector(wallHooks.mutationError));
  const draft = form.querySelector(hookSelector(wallHooks.eventDraft));
  const reviewedEvent = find(hookSelector(wallHooks.reviewedEvent));
  // The field a refused draft marks in error, on the rename, item and meal slot forms, and the help of its own that
  // describes it: what the server rendered it described by, without the error.
  const draftField = subject.about === "stored" ? subject.draftField : undefined;
  const markedField = draftField === undefined ? undefined : form.elements[draftField];
  const errorId = error?.getAttribute("id") ?? "";
  const ownHelp = (markedField?.getAttribute("aria-describedby") ?? "").split(/\s+/).filter((id) => id !== "" && id !== errorId);
  // Whether the current panel holds something to show, which words in place of the subject do not count as.
  let panelHolds = Boolean(reviewedEvent?.firstElementChild);
  // True only while the browser is sending the form at this script's own request.
  let sendingNatively = false;
  // Whether that had the browser send it, which it does not with a required field empty.
  let sent = false;
  // The Cancel of the series review, which sends a form of its own.
  const back = form.querySelector("button.cancel") as (PageElement & { form: PageElement | null }) | null;
  const keepsFocus = subject.about === "event" && subject.scope === changeScopes.series;
  let cancelHeld = false;
  let cancelSent = (): boolean => false;
  // What is added to a form as it is being sent goes with it.
  const backForm = back?.form;
  if (backForm) refusePosts(backForm, () => cancelHeld, () => { if (cancelSent()) sayAnswerLost(backForm); });
  /** Has a form that is about to be sent tell the server that the answer to an earlier save never came. */
  function sayAnswerLost(sent: PageElement) {
    if (sent.querySelector(`[name="${seriesFormFields.answerLost}"]`) !== null) return;
    const field = browser.document.createElement("input");
    for (const [name, value] of [["type", "hidden"], ["name", seriesFormFields.answerLost], ["value", "yes"]]) field.setAttribute(name, value);
    sent.append(field);
  }
  return {
    kind: "form",
    action,
    subject,
    address: form.action,
    renderedError: error === null || error.hidden ? "" : error.textContent ?? "",
    renderedFieldInError: markedField?.getAttribute("aria-invalid") === "true" ? draftField : undefined,
    renderedCurrent: panelHolds,
    show(state) {
      if (draft) draft.hidden = !state.showsDraft;
      // Words in place of the subject replace what the page shows of it, which is asked for afresh before it is shown again.
      if (state.subjectReplacedBy !== "") {
        const contents = [...browser.document.querySelectorAll(storedContent)];
        for (const content of contents) content.textContent = state.subjectReplacedBy;
        if (reviewedEvent && panelHolds) reviewedEvent.textContent = state.subjectReplacedBy;
        // The tab of the index or a list's page is named after what it shows, as every page's tab is.
        if (contents.length) browser.document.title = state.subjectReplacedBy + " \u00b7 OpenSkyframe";
      }
      if (reviewedEvent) reviewedEvent.hidden = !state.showsCurrentEvent || !panelHolds;
      // The buttons of a page about an entire series keep the focus while they cannot be pressed. The module refuses a press
      // of them.
      button.disabled = !keepsFocus && !state.canSubmit;
      if (keepsFocus) tellPressable([button], state.canSubmit && !state.isSending);
      cancelHeld = state.awaitsServer || state.isSending;
      if (back) tellPressable([back], !cancelHeld);
      button.textContent = state.buttonReads ?? buttonLabel;
      button.formNoValidate = !state.checksRequiredFields;
      if (error) {
        error.textContent = state.error;
        error.hidden = state.error === "";
      }
      // As the server marks a field in error (fieldErrorAttributes in admin-view.ts): described by the error before its
      // own help, and invalid.
      if (markedField) {
        const inError = state.fieldInError === draftField;
        const describedBy = inError ? [errorId, ...ownHelp] : ownHelp;
        if (describedBy.length) markedField.setAttribute("aria-describedby", describedBy.join(" "));
        else markedField.removeAttribute("aria-describedby");
        if (inError) markedField.setAttribute("aria-invalid", "true");
        else markedField.removeAttribute("aria-invalid");
      }
      if (!status) return;
      const message = status.querySelector("span");
      const returnLink = status.querySelector(hookSelector(wallHooks.returnToCalendar));
      if (message) message.textContent = state.message;
      if (returnLink) returnLink.hidden = !state.offersReturn;
      status.hidden = state.message === "";
    },
    focusField: (name) => form.elements[name]?.focus(),
    // The one field, by its name: the form's other fields, a password among them, are not looked at.
    revision: () => form.elements[wallFormFields.revision]?.value,
    read: () => new browser.URLSearchParams(new browser.FormData(form)).toString(),
    putCurrent({ html, revision }) {
      const revisionField = form.elements[wallFormFields.revision];
      if (reviewedEvent) reviewedEvent.innerHTML = html;
      panelHolds = html !== "";
      if (revisionField) revisionField.value = revision;
    },
    // The fields the household types into on a lists form, a list's name and an item's text, and a meal slot's entry.
    // A meal slot's entry is a draft once it differs from the entry the form was rendered with. On the rename and item
    // forms, which are rendered holding the list's name or the item's text, a field is a draft once it differs from
    // what the form was rendered with.
    hasDraft() {
      const entry = form.elements[mealFormFields.entry];
      if (entry) return entry.value.trim() !== (entry.defaultValue ?? "").trim();
      const staysOnlyWithDraft = subject.about === "stored" && subject.staysOnlyWithDraft === true;
      return [listFormFields.name, listFormFields.text].some((name) => {
        const field = form.elements[name];
        if (field === undefined) return false;
        return staysOnlyWithDraft ? field.value.trim() !== (field.defaultValue ?? "").trim() : field.value.trim() !== "";
      });
    },
    putPage({ title, parts }) {
      // Each part of the page is put by its name; one the server no longer renders is left empty.
      for (const part of browser.document.querySelectorAll(storedContent)) {
        part.innerHTML = Object.hasOwn(parts, part.dataset[contentName] ?? "") ? parts[part.dataset[contentName] ?? ""] : "";
      }
      browser.document.title = title;
    },
    onSubmit(listener) {
      form.addEventListener("submit", (event) => {
        if (sendingNatively) {
          sent = true;
          return;
        }
        event.preventDefault();
        listener();
      });
    },
    cancelPosts: Boolean(backForm),
    onCancelPost(listener) { cancelSent = listener; },
    forgetPassword: () => emptyPasswordField(form),
    submitNatively(answerLost) {
      if (answerLost) sayAnswerLost(form);
      sendingNatively = true;
      sent = false;
      try {
        form.requestSubmit(button);
      } finally {
        sendingNatively = false;
      }
      return sent;
    },
  };
}

/** The layout editor at the wall display as the server rendered it, with the DOM work of what the connection module shows on it. */
function layoutEditorView(editor: PageElement): LayoutEditorView {
  const status = editor.querySelector(hookSelector(wallHooks.layoutEditorStatus));
  let isPaused = false;
  let postSent = (_post: "save" | "step"): void => undefined;
  refusePosts(editor, () => isPaused, (button) => postSent(button === layoutSaveAction ? "save" : "step"));
  return {
    kind: "layout editor",
    month: editor.dataset[hookDataKey(wallHooks.wallLayoutEditor)] ?? "",
    draftChanged: editor.dataset[hookDataKey(wallHooks.layoutDraftChanged)] === "true",
    show({ message, canPost }) {
      isPaused = !canPost;
      // The drag handles, which the editor's own script adds, are buttons of the form too.
      tellPressable(editor.querySelectorAll("button"), canPost);
      if (!status) return;
      status.textContent = message;
      status.hidden = message === "";
    },
    onPost(listener) { postSent = listener; },
    forgetPin: () => emptyPasswordField(editor),
    markSaveUnanswered() { editor.querySelector(hookSelector(wallHooks.layoutSaveUnanswered))?.setAttribute("value", "yes"); },
  };
}

/**
 * Puts the snapshot's regions around the disconnected calendar page's centre, in place of any it shows, and starts the
 * widgets' behaviours on them with the server's clock as it was last learned. `stillDrawn` says whether these regions
 * are still on the page: a behaviour of regions that were replaced does nothing more.
 */
function drawRegions(
  browser: BrowserWindow, snapshotCalendar: PageElement, calendar: DisconnectedScreen["calendar"], stillDrawn: () => boolean,
  prepare?: (region: PageElement) => void, frame = browser.document.querySelector("body"),
) {
  for (const shown of Array.from(frame?.querySelectorAll(regionsOfFrame) ?? [])) shown.remove();
  const centre = calendar?.perimeterHtml ? snapshotCalendar.closest("main") : null;
  if (!calendar || !centre) return;
  const holder = browser.document.createElement("div");
  holder.innerHTML = calendar.perimeterHtml;
  const regions = Array.from(holder.querySelectorAll(regionsOfFrame));
  // Kept again as it is drawn, as the calendar's links are removed again: nothing in a region can be tapped.
  for (const region of regions) {
    keepRegion(region, (tag) => browser.document.createElement(tag));
    prepare?.(region);
  }
  const beforeCentre = (region: PageElement) => ["top", "left"].includes(region.dataset[hookDataKey(wallHooks.region)] ?? "");
  centre.before(...regions.filter(beforeCentre));
  centre.after(...regions.filter((region) => !beforeCentre(region)));
  startWidgetBehaviours({
    find: (selector) => regions.map((region) => region.querySelector(selector)).find((found) => found !== null) ?? null,
    findAll: (selector) => regions.flatMap((region) => Array.from(region.querySelectorAll(selector))),
    serverTime: calendar.refreshedAt,
    displayTimeAtRefresh: calendar.displayTimeAtRefresh,
    displayTime: () => browser.Date.now(),
    later: (action, delay) => { browser.setTimeout(() => { if (stillDrawn()) action(); }, delay); },
    whenResized: browser.ResizeObserver ? resizeWatcher(browser) : undefined,
  });
}

/**
 * Calls an action whenever one of the elements changes size, as when the text size or the font changes, and gives
 * back what stops it.
 */
export function resizeWatcher(browser: Pick<BrowserWindow, "ResizeObserver">) {
  return (elements: PageElement[]) => (action: () => void) => {
    if (!browser.ResizeObserver) return () => {};
    const observer = new browser.ResizeObserver(action);
    for (const element of elements) observer.observe(element);
    return () => observer.disconnect();
  };
}

/** What stops the watch on the week headings each holder last drew: one watch for each holder, its latest drawing's. */
const dateHeadingWatches = new WeakMap<PageElement, () => void>();

type Sized = PageElement & {
  getBoundingClientRect(): { height: number };
  style: { setProperty(name: string, value: string): void };
};

/** What holds a week view, and is given the height of its row of dates: the stylesheet reckons the room for the hours there. */
const weekRoom = ".hours-room:has(> .week-view)";

/**
 * Keeps the week view's row of date headings as tall as its tallest heading needs, when what is given holds a week
 * view: the live page, the calendar it shows for reading only, or the disconnected page's kept snapshot, each time it is
 * drawn. Of a day view it gives the page's centre the height of the date. The stylesheet reckons the room for the hours by both.
 */
export function fitDateHeadings(browser: Pick<BrowserWindow, "ResizeObserver">, within: PageElement) {
  // The disconnected page draws its snapshot again into the same holder: the headings it drew before are gone.
  dateHeadingWatches.get(within)?.();
  dateHeadingWatches.delete(within);
  const watched = (action: () => void, ...headings: Sized[]) => { dateHeadingWatches.set(within, resizeWatcher(browser)(headings)(action)); };
  const date = within.querySelector(".day-view > h2") as Sized | null;
  const page = date && within.closest("main") as Sized | null;
  if (page) keepBarClear({ bar: date, page, property: dayDateHeightProperty, whenResized: (action) => watched(action, date) });
  const week = within.querySelector(weekRoom) as Sized | null;
  if (!week) return;
  // A heading's content: its link on a live page, its date once the links are taken out of a kept snapshot.
  const headings = Array.from(week.querySelectorAll(".week h2 > :first-child")) as Sized[];
  keepWeekHeadingsWhole({
    headings, week, property: weekHeadingProperty, outline: focusOutlineRoom,
    whenResized: (action) => watched(action, ...headings),
  });
}

/** What stops the watch on the day or the week each holder last drew, as for the week headings. */
const allDayWatches = new WeakMap<PageElement, () => void>();

type Laid = Placed & Scrolling & Pick<Sized, "style"> & {
  clientHeight: number; scrollHeight: number;
  ownerDocument?: { defaultView: { getComputedStyle(element: unknown): { overflowY: string } } | null };
};

/**
 * A day view or a week view as it is laid out, and what scrolls it. In a window that leaves the hours less than their least height that
 * is the page's centre, with the toolbar and all of the view (`whole`), as the stylesheet has it.
 */
function hoursView(within: PageElement) {
  const view = within.querySelector(".day-view, .week-view") as Laid | null;
  const hours = (view?.querySelector(".meals-and-hours") ?? view) as Laid | null;
  if (!view || !hours) return undefined;
  const centre = hours.ownerDocument?.defaultView?.getComputedStyle(hours).overflowY !== "auto" ? view.closest("main") as Laid | null : null;
  return { view, scroller: centre ?? hours, whole: centre !== null };
}

const heightOf = (element: unknown) => {
  const { top, bottom } = (element as Placed).getBoundingClientRect();
  return bottom - top;
};

/**
 * What a view's all-day events take of the height they share with its hours, and how high what stays in place above
 * both in the scroller is: a week's dates. None of it depends on whether the all-day events scroll away. Undefined
 * while the view has no size, as on a page that is hidden. A view that is scrolled whole shares no height between them:
 * whatever stayed in place would be over the hours.
 */
function allDayRoom(browser: Pick<BrowserWindow, "document">, { view, scroller, whole }: NonNullable<ReturnType<typeof hoursView>>): AllDayRoom & { dates: number } | undefined {
  if (scroller.clientHeight === 0) return undefined;
  const { top, bottom } = (whole ? view : scroller).getBoundingClientRect();
  const allDayRegion = view.querySelector(".all-day-region");
  const heading = view.querySelector(".week h2");
  const blocks = view.querySelector(".blocks") as Placed | null;
  const dates = allDayRegion || !heading ? 0 : heightOf(heading);
  // A week's lanes lie between its dates and its meals, as tall as the longest list of them, over its hours.
  const meals = Math.max(0, ...Array.from(view.querySelectorAll(".week .meals"), heightOf));
  const allDay = allDayRegion ? heightOf(allDayRegion)
    : blocks ? blocks.getBoundingClientRect().top - top + (whole ? 0 : scroller.scrollTop) - dates - meals : 0;
  if (whole) return { allDay, dates, shared: 0 };
  // A view that shows all it holds, as where the window scrolls, takes no room from its hours.
  if (scroller.scrollHeight <= scroller.clientHeight) return { allDay, dates, shared: Infinity };
  // The navigation bar floats over the foot of what scrolls. One at the top of the frame lies above it.
  const bar = (browser.document.querySelector(".navigation-bar") as Placed | null)?.getBoundingClientRect();
  return { allDay, dates, shared: (bar && bar.top > top ? Math.min(bottom, bar.top) : bottom) - top - dates };
}

/** Has a view's all-day events stay in place or scroll away as `room` has it. */
function placeAllDay(view: Laid, room: AllDayRoom) {
  const scrolls = allDayScrollsAway(room);
  if (scrolls) view.setAttribute(wallHooks.allDayScrolls, "");
  else view.removeAttribute(wallHooks.allDayScrolls);
  view.style.setProperty(allDayHeightProperty, `${scrolls ? 0 : room.allDay}px`);
}

/** Does so for a view that is on the page only to be measured. */
function fitAllDayNow(browser: Pick<BrowserWindow, "document">, within: PageElement) {
  const hours = hoursView(within);
  const room = hours && allDayRoom(browser, hours);
  if (room) placeAllDay(hours.view, room);
}

/**
 * Has the all-day events of a day view or a week view stay in place above its hours, or scroll away with them where they
 * would take more than half of the height (all-day-room.ts), now and each time what that goes by changes size. What
 * scrolls is the same element either way, scrolled as far, so the hours do not move when this changes. A view that nobody
 * has scrolled opens anew then: it would otherwise stay at its first all-day events, with its hours out of sight.
 */
export function fitAllDay(browser: Pick<BrowserWindow, "ResizeObserver" | "document" | "Date">, within: PageElement) {
  allDayWatches.get(within)?.();
  allDayWatches.delete(within);
  const hours = hoursView(within);
  if (!hours) return;
  const { view } = hours;
  // A watch tells of every size once as it begins: a view that is as it was fitted is left where it is.
  let fitted: string | undefined;
  function fit() {
    // What scrolls the view can be another element once the window has changed size.
    const hours = hoursView(within);
    if (hours?.view !== view) return;
    const { scroller } = hours;
    const room = allDayRoom(browser, hours);
    const measured = room && JSON.stringify([room, sizeOf(scroller)]);
    if (fitted === measured) return;
    fitted = undefined;
    if (!room) return;
    const untouched = standsAsOpened(within);
    placeAllDay(view, room);
    fitted = JSON.stringify([room, sizeOf(scroller)]);
    const opened = openings.get(within);
    if (opened?.view !== view) return;
    if (untouched) openHours(browser, within, opened.instant + browser.Date.now() - opened.displayTime, opened.householdTimezone);
    else if (opened.scroller === scroller) opened.size = sizeOf(scroller);
  }
  fit();
  const bar = browser.document.querySelector(".navigation-bar");
  // All that decides how much there is to scroll is among them, as `standsAsOpened` needs.
  const sized = [hours.scroller, view, view.querySelector(".meals-and-hours"), bar, view.querySelector(".all-day-region, .week h2"), view.querySelector(".lanes > li"), ...view.querySelectorAll(".hours, .meals")]
    .filter((each) => each !== null);
  allDayWatches.set(within, resizeWatcher(browser)(sized)(fit));
}

/**
 * How a holder's day or week last opened: where it was scrolled to, with how much to scroll there was, and the server's
 * and the display's clocks then. `scrolled` is whether somebody has scrolled it away from there.
 */
type Opening = { view: Laid; scroller: Laid; at: number; size: string; scrolled: boolean; instant: number; displayTime: number; householdTimezone: string | undefined };
const openings = new WeakMap<PageElement, Opening>();

const sizeOf = ({ clientHeight, scrollHeight }: Laid) => `${clientHeight} ${scrollHeight}`;
const isAway = ({ scroller, at }: Opening) => Math.abs(scroller.scrollTop - at) >= 1;

/**
 * Whether a day or a week is where it opened: nobody has scrolled it. The browser itself moves what scrolls as its size
 * changes, and tells of that as of any scroll: from the change until the view is fitted again, what was so before counts.
 */
function standsAsOpened(within: PageElement) {
  const opened = openings.get(within);
  if (!opened || hoursView(within)?.view !== opened.view) return false;
  return !(sizeOf(opened.scroller) === opened.size ? isAway(opened) : opened.scrolled);
}

/** Takes where a day or a week is scrolled to now for where it opened. */
function noteOpening(browser: Pick<BrowserWindow, "Date">, within: PageElement, instant: number, householdTimezone: string | undefined) {
  const hours = hoursView(within);
  if (!hours) return;
  const { view, scroller } = hours;
  const before = openings.get(within);
  const opened = { view, scroller, at: scroller.scrollTop, size: sizeOf(scroller), scrolled: false, instant, displayTime: browser.Date.now(), householdTimezone };
  openings.set(within, opened);
  if (before?.scroller === scroller) return;
  scroller.addEventListener("scroll", () => {
    const latest = openings.get(within);
    if (latest?.scroller === scroller && sizeOf(scroller) === latest.size) latest.scrolled = isAway(latest);
  });
}

/** The first date a day or a week shows. Undefined for the other views. */
const firstDateShown = (within: PageElement) => within.querySelector(".day-view h2 time, .week-view h2 time")?.getAttribute("datetime") ?? undefined;

/**
 * Scrolls a day or a week that has just been put on screen to where it opens (openingPlace). `instant` is the server's
 * clock now, by which the current hour is told on a view that shows today. One that is scrolled whole opens with its
 * toolbar, as an agenda does.
 */
function openHours(browser: Pick<BrowserWindow, "document" | "Date">, within: PageElement, instant: number, householdTimezone: string | undefined) {
  const hours = hoursView(within);
  const room = hours && allDayRoom(browser, hours);
  if (!hours || !room) return;
  const { view, scroller, whole } = hours;
  const now = householdTimezone ? householdHour(instant, householdTimezone) : undefined;
  const showsNow = now && view.querySelector(`h2 time[datetime="${now.date}"]`) !== null;
  const hour = showsNow ? view.querySelector(`.hours > [${wallHooks.startStep}="${now.hour * 60 / timedRegion.stepMinutes}"]`) as Placed | null : null;
  const foot = hour ? hour.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + scroller.scrollTop - room.dates : undefined;
  scroller.scrollTop = whole ? 0 : openingPlace(room, foot);
  noteOpening(browser, within, instant, householdTimezone);
}

/** What stops the watch on the month each holder last drew, as for the week headings. */
const monthWatches = new WeakMap<PageElement, () => void>();

/** What tells whether the window is a wall display's, in which a month never scrolls. */
type Matching = { matchMedia?(query: string): { matches: boolean } };
type Placed = PageElement & { getBoundingClientRect(): { top: number; bottom: number } };
type Measured = PageElement & { getBoundingClientRect(): { width: number; height: number } };

/** The dates of a month view, each with its entries, its meals and its "+N more", as fitMonthWeeks and drawMonthAsWritten take them. */
function monthDates(within: PageElement): MonthDate[] {
  return Array.from(within.querySelectorAll("tbody td:not(.outside)"), (cell) => {
    const more = cell.querySelector(hookSelector(wallHooks.moreOnDate)) as Placed | null;
    const lines = (selector: string) => Array.from(cell.querySelectorAll(selector), (line) => line as Placed).filter((line) => line !== more);
    // On a live page "+N more" is a link named by its count; in a snapshot its words alone.
    const words = more?.querySelector("span") ?? null;
    const link = more?.querySelector("a") ?? null;
    return {
      cell: cell as Placed,
      number: (cell.firstElementChild ?? cell) as Placed,
      lists: Array.from(cell.querySelectorAll(":scope > ul"), (list) => list as Placed),
      entries: lines(".events > li"),
      meals: lines(".meals > li"),
      more,
      count(entries: number, meals: number) {
        if (words) words.textContent = `+${entries + meals} more`;
        const name = link?.getAttribute("aria-label");
        // What it counts ends at the first comma, before the date.
        if (link && name) link.setAttribute("aria-label", name.replace(/^[^,]*/, moreOnDateName(entries, meals)));
      },
      text(size) {
        if (size === "usual") cell.removeAttribute(monthTextAttribute);
        else cell.setAttribute(monthTextAttribute, size);
      },
    };
  });
}

/**
 * Fits the weeks of a month view to its calendar (fitMonthWeeks), when what is given holds one: the live page, the
 * calendar it shows for reading only, or the disconnected page's kept snapshot, each time it is drawn. Fitted again, it
 * stays scrolled to where it was: while the weeks are measured there is nothing to scroll.
 */
export function fitMonth(browser: Pick<BrowserWindow, "ResizeObserver" | "innerHeight" | "addEventListener" | "removeEventListener"> & Scrolled & Matching, within: PageElement) {
  monthWatches.get(within)?.();
  monthWatches.delete(within);
  fitMonthNow(browser, within, (sized, fitAgain) => {
    if (!browser.ResizeObserver) return;
    // The room for the navigation bar is as tall as the page has noted it (keepBarClear). The window tells of its new size
    // before that is noted, and the bar's own size tells of it after.
    const root = browser.document.documentElement as { style?: { getPropertyValue(name: string): string } };
    // Without a region the centre is as tall as what it holds, so only the window tells that it got lower.
    const sizes = () => [browser.innerHeight, root.style?.getPropertyValue(navigationBarHeightProperty), ...sized.map((element) => {
      const { width, height } = element.getBoundingClientRect();
      return `${width} ${height}`;
    })].join();
    let fitted = sizes();
    const fit = () => {
      const place = placeOf(browser);
      fitAgain();
      scrollToPlace(browser, place);
      fitted = sizes();
    };
    // Told of a size for which it fits already, as of the one that a fit itself has given the calendar, it is not fitted
    // again: that would tell the page of a scroll that nobody made.
    const fitIfResized = () => { if (sizes() !== fitted) fit(); };
    const stop = resizeWatcher(browser)(sized)(fitIfResized);
    browser.addEventListener("resize", fitIfResized);
    monthWatches.set(within, () => {
      stop();
      browser.removeEventListener?.("resize", fitIfResized);
    });
  });
}

/** Fits it once, and gives what it goes by and what fits it again. */
function fitMonthNow(browser: Matching & Pick<BrowserWindow, "document">, within: PageElement, watch: (sized: Measured[], fitAgain: () => void) => void = () => {}) {
  const table = within.querySelector(".calendar > table");
  const calendar = table?.closest(".calendar") as (Placed & Pick<Sized, "style"> & { clientTop: number }) | null;
  const head = table?.querySelector("thead") as Placed | null | undefined;
  if (!table || !calendar || !head) return;
  const centre = calendar.closest("main");
  const weeks = Array.from(table.querySelectorAll("tbody > tr")).length;
  // The weeks hold the calendar as tall as they are, so what it stands in and what stands around it tell that it has another
  // room: the centre, and the toolbar, the profile filter and its buttons, and the navigation bar.
  const around = [
    ...centre ? [centre, ...Array.from(centre.querySelectorAll(":scope > header, form.profile-filter, form.profile-filter button"))] : [],
    ...Array.from(browser.document.querySelectorAll(".navigation-bar")),
  ];
  // The room under the headings, inside the calendar's border. Its foot is where it is and not at its height in whole px,
  // which is up to half a px too low on a screen with a fraction of a device pixel to each CSS px.
  fitMonthWeeks({
    calendar, weeks, dates: monthDates(table), property: monthWeekProperty,
    neverScrolls: () => browser.matchMedia?.(monthNeverScrollsIn).matches ?? false,
    room: () => calendar.getBoundingClientRect().bottom - calendar.clientTop - head.getBoundingClientRect().bottom,
    whenResized: (action) => watch([calendar, head, ...around] as Measured[], action),
  });
}

/**
 * Keeps what is scrolled as long as it is, until all of `release` is called. A month is shorter while it is fitted, and the browser
 * would pull what is scrolled up with it and tell the page of a scroll. What holds it lies outside the page's flow, so
 * the month has no more room for it.
 */
function holdScrolled(browser: Scrolled, centre: PageElement | null, release: (() => void)[]) {
  // A box's scroll height is told in whole px, so one px more keeps the rest of the last one.
  const hold = (within: PageElement, height: number) => {
    const holder = browser.document.createElement("div") as PageElement & { style: Record<string, string> };
    Object.assign(holder.style, { position: "absolute", top: "0", left: "0", width: "1px", height: `${height + 1}px`, visibility: "hidden" });
    release.push(() => holder.remove());
    within.append(holder);
  };
  const body = browser.document.querySelector("body");
  if (body && browser.scrollY > 0) hold(body, (browser.document.documentElement as unknown as { scrollHeight: number }).scrollHeight);
  const main = centre as PageElement & Scrolling & { scrollHeight: number; style: { position: string } } | null;
  if (main && main.scrollTop > 0) {
    const styled = main.hasAttribute("style");
    const { position } = main.style;
    release.push(() => {
      main.style.position = position;
      if (!styled) main.removeAttribute("style");
    });
    main.style.position = "relative";
    hold(main, main.scrollHeight);
  }
}

/** Keeps the headings of a week whole for once, on a calendar that is gone before any of them can change its size. */
function fitWeekHeadingsNow(within: PageElement) {
  const week = within.querySelector(weekRoom) as Sized | null;
  if (week) keepWeekHeadingsWhole({ headings: Array.from(within.querySelectorAll(".week h2 > :first-child")) as Sized[], week, property: weekHeadingProperty, outline: focusOutlineRoom, whenResized: () => {} });
}

/**
 * Has the page lay out the calendar of a snapshot reply, as it would show it (drawReadOnly), and gives what `read` makes of
 * that; without a reply, the calendar it shows, a month fitted anew. The reply's calendar takes the place of the page's own
 * for as long as this takes, in which the browser draws nothing: how many entries a date has room for, and where each of
 * them is, depends on the text size, the display's fonts and the date's meals, which the page alone can measure. The hours
 * of a week and of a day are scrolled as the page has them.
 */
export function calendarLaidOut<Read>(browser: Scrolled & Matching, calendar: PageElement, calendarHtml: string | undefined, read: (calendar: PageElement) => Read): Read {
  const place = placeOf(browser);
  const centre = calendar.closest("main");
  const [hidden, centreHidden] = [calendar.hidden, centre?.hidden ?? false];
  let reply: PageElement | undefined;
  // Whatever goes wrong, nothing of this stays on the page.
  const release: (() => void)[] = [];
  try {
    holdScrolled(browser, centre, release);
    if (calendarHtml === undefined) {
      fitMonthNow(browser, centre ?? calendar);
      return read(calendar);
    }
    reply = calendar.cloneNode(false);
    reply.innerHTML = calendarHtml;
    unwrapLinks(reply);
    if (calendar.hasAttribute(wallHooks.pairedCalendar)) standInForLinks(browser, reply, calendar.querySelector(unlinkedTitle) === null);
    calendar.after(reply);
    calendar.hidden = true;
    reply.hidden = false;
    if (centre) centre.hidden = false;
    fitWeekHeadingsNow(reply);
    fitMonthNow(browser, reply);
    // As the server writes it, every reply says that its all-day events scroll.
    fitAllDayNow(browser, reply);
    for (const [index, [left, top]] of (place.within ?? []).entries()) {
      const scroller = reply.querySelector(scrollers[index]);
      if (scroller && top > 0) Object.assign(scroller, { scrollLeft: left, scrollTop: top });
    }
    return read(reply);
  } finally {
    reply?.remove();
    calendar.hidden = hidden;
    if (centre) centre.hidden = centreHidden;
    for (const letGo of release) letGo();
    scrollToPlace(browser, place);
  }
}

type Focused = { target: unknown };
type Focusable = {
  matches(selector: string): boolean;
  scrollIntoView(options: { block: "nearest" | "start" }): void;
  getBoundingClientRect(): { top: number };
  closest(selector: string): Scrolling | null;
};
type Header = { contains(node: unknown): boolean; getBoundingClientRect(): { bottom: number } };

/**
 * Brings what the keyboard gives focus to whole into view, clear of what floats over what scrolls: the toolbar, the
 * navigation bar, and the week view's dates and all-day lanes. Firefox moves focus heeding only the edges of a box that
 * scrolls, not its scroll padding, so what is already within the edges stays under a bar. Scrolling it into view heeds
 * the padding. What is taller than the room between the bars, as an event with a long title is in large text, is shown
 * from its start, whichever way focus came to it: its nearest edge may be its foot. A pointer's press moves nothing:
 * what it pressed is in sight, and must still be there as it is lifted. Nor do the hours of a day move for an all-day
 * event that stays in place above them: it lies where the scroll padding is, and so would be taken for one out of sight.
 */
export function keepFocusClear(within: PageElement) {
  const header = within.querySelector("header") as Header | null;
  (within as PageElement & { addEventListener(type: "focusin", listener: (event: Focused) => void): void }).addEventListener("focusin", (event) => {
    const focused = event.target as Focusable;
    if (!focused.matches(":focus-visible")) return;
    const hours = focused.closest(`.day-view:not([${wallHooks.allDayScrolls}]) .all-day-region`) ? focused.closest(".meals-and-hours") : null;
    const scrolledTo = hours?.scrollTop ?? 0;
    focused.scrollIntoView({ block: "nearest" });
    if (header && !header.contains(focused) && focused.getBoundingClientRect().top < header.getBoundingClientRect().bottom) {
      focused.scrollIntoView({ block: "start" });
    }
    if (hours) hours.scrollTop = scrolledTo;
  });
}

/** What a calendar view draws a link around: an element, or all that is in one. The snapshot writes the same without the link. */
const linkedInCalendar = {
  elements: "td > .day-number",
  contents: `.week h2, .agenda h2, li.more, ${hookSelector(wallHooks.moreOnDate)}, .meals > li`,
  /** The same, on any but a busy-only calendar. */
  titles: "li > strong",
};
/** The title of an entry of a busy-only calendar, the one kind of entry that is no link on the page. */
const unlinkedTitle = "li > strong > .event-title";
/** What was a link on the page and is a span in a region that is kept (kept-regions.ts). */
const linkedInRegions = ".widget-title > span, .entries-more, span.entry, span.clock, .widget-plan-meal";

/**
 * Lays a snapshot's calendar out as the live view does, whose links have sizes, colours and edges of their own: each is
 * there again as a link without an address, which nothing can focus or follow and which is not announced as a link.
 */
function standInForLinks(browser: Pick<BrowserWindow, "document">, calendar: PageElement, titlesAreLinks: boolean) {
  for (const element of Array.from(calendar.querySelectorAll(linkedInCalendar.elements))) {
    const link = browser.document.createElement("a");
    element.replaceWith(link);
    link.append(element);
  }
  const { contents, titles } = linkedInCalendar;
  for (const element of Array.from(calendar.querySelectorAll(titlesAreLinks ? `${contents}, ${titles}` : contents))) {
    const link = browser.document.createElement("a");
    link.append(...Array.from(element.childNodes));
    element.append(link);
  }
}

/** The same for a kept region. `linkedTitles` are the types of widget whose title is a link. */
function standInForRegionLinks(browser: BrowserWindow, region: PageElement, linkedTitles: ReadonlySet<string | null>) {
  for (const span of Array.from(region.querySelectorAll(linkedInRegions))) {
    const link = browser.document.createElement("a");
    for (const { name, value } of Array.from(span.attributes)) link.setAttribute(name, value);
    link.append(...Array.from(span.childNodes));
    span.replaceWith(link);
  }
  // A widget whose content is not kept has its type's title alone.
  for (const widget of region.querySelectorAll(hookSelector(wallHooks.widget))) {
    const title = widget.querySelector(".widget-title");
    if (!title || title.querySelector("a") || !linkedTitles.has(widget.getAttribute(wallHooks.widget))) continue;
    const link = browser.document.createElement("a");
    link.append(...Array.from(title.childNodes));
    title.append(link);
  }
}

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
  // The link stays a link with its address; the connection module ignores a press while it cannot be pressed.
  const retry = browser.document.querySelector(hookSelector(wallHooks.retryWall));
  if (screen.canRetry) retry?.removeAttribute("aria-disabled");
  else retry?.setAttribute("aria-disabled", "true");
  const stated: [string, string | undefined][] = [
    [wallHooks.refreshedAt, screen.calendar?.refreshedAt.toString()],
    [displayTimeAtRefreshAttribute, screen.calendar?.displayTimeAtRefresh.toString()],
    [wallHooks.householdTimezone, screen.calendar?.householdTimezone],
  ];
  for (const [hook, value] of stated) {
    if (value === undefined) snapshotCalendar.removeAttribute(hook);
    else snapshotCalendar.setAttribute(hook, value);
  }
  snapshotCalendar.setAttribute(wallHooks.snapshotCalendar, screen.calendar?.shows ? calendarViewMark(screen.calendar.shows) : "");
  if (screen.calendar) {
    const refreshedAt = new Date(screen.calendar.refreshedAt);
    refreshTime.dateTime = refreshedAt.toISOString();
    refreshTime.textContent = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(refreshedAt);
    refresh.hidden = snapshotCalendar.hidden = false;
    snapshotCalendar.innerHTML = screen.calendar.html;
    unwrapLinks(snapshotCalendar);
    fitDateHeadings(browser, snapshotCalendar);
    fitMonth(browser, snapshotCalendar);
  } else {
    refresh.hidden = snapshotCalendar.hidden = true;
    refreshTime.removeAttribute("datetime");
    refreshTime.textContent = "";
    snapshotCalendar.replaceChildren();
  }
}

function disconnectedView(browser: BrowserWindow, snapshotCalendar: PageElement): DisconnectedView {
  // Each drawing of the regions replaces the one before it.
  let drawings = 0;
  return {
    kind: "disconnected",
    shows: disconnectedPageReturnView(browser.location.pathname, browser.location.search),
    // The service worker answers a one-press post that got no answer from the server with this page, at the address posted to.
    unansweredPress: unansweredPressWords(browser.location.pathname, browser.location.search),
    show(screen) {
      // "Try again" has the calendar drawn anew, twice, while the household looks at it: it stays where it was scrolled to.
      const place = placeOf(browser);
      // Until somebody scrolls it, it opens each time as a page does.
      const [asOpened, date] = [drawings === 0 || standsAsOpened(snapshotCalendar), firstDateShown(snapshotCalendar)];
      drawDisconnected(browser, snapshotCalendar, screen);
      const opens = asOpened || date !== undefined && firstDateShown(snapshotCalendar) !== date;
      const drawing = ++drawings;
      drawRegions(browser, snapshotCalendar, screen.calendar, () => drawing === drawings);
      // By the room that the regions leave it.
      fitAllDay(browser, snapshotCalendar);
      const before = drawing === 1 ? hoursPlaceLeft(browser, snapshotCalendar) : undefined;
      if (before) return scrollToPlace(browser, before, { byWayOfTop: true });
      scrollToPlace(browser, place);
      if (!opens || !screen.calendar) return;
      const { refreshedAt, displayTimeAtRefresh, householdTimezone } = screen.calendar;
      openHours(browser, snapshotCalendar, refreshedAt + browser.Date.now() - displayTimeAtRefresh, householdTimezone);
    },
  };
}

/**
 * Writes a calendar view's heading as the server does (toolbar-heading.ts): each of its forms, and the width each needs.
 * Its years are not marked: no receipt stands beside it.
 */
function drawHeading(browser: BrowserWindow, heading: PageElement, { title, shows }: ReadOnlyCalendar) {
  const forms = [title, ...(shows ? shorterHeadings(shows.kind, shownDates(shows)) : [])];
  heading.setAttribute("aria-label", title);
  for (const [index, hook] of [wallHooks.headingNeeds, wallHooks.shortHeadingNeeds].entries()) {
    // The last form needs no width: it is shown when no other fits.
    if (index < forms.length - 1) heading.setAttribute(hook, String(headingNeeds(forms[index])));
    else heading.removeAttribute(hook);
  }
  heading.replaceChildren(...forms.map((form, index) => {
    const span = browser.document.createElement("span");
    span.className = headingFormClasses[index];
    span.textContent = form;
    return span;
  }));
}

/**
 * Shows the calendar of a snapshot reply in a frame, a live calendar view's or the one behind an event panel, in place of
 * the calendar and regions there, for reading only. The frame's bars, which the reply says nothing of, stay as they are
 * and can no longer be used.
 */
function drawReadOnly(
  browser: BrowserWindow, frame: PageElement, calendar: PageElement, centre: PageElement, shown: ReadOnlyCalendar, stillDrawn: () => boolean,
) {
  const heading = centre.querySelector("h1");
  if (heading && heading.getAttribute("aria-label") !== shown.title) {
    drawHeading(browser, heading, shown);
  }
  for (const receipt of Array.from(centre.querySelectorAll(".receipt"))) receipt.remove();
  const titlesAreLinks = calendar.querySelector(unlinkedTitle) === null;
  calendar.innerHTML = shown.calendarHtml;
  unwrapLinks(calendar);
  standInForLinks(browser, calendar, titlesAreLinks);
  const linkedTitles = new Set(Array.from(frame.querySelectorAll(hookSelector(wallHooks.widget)))
    .filter((widget) => widget.querySelector(".widget-title > a")).map((widget) => widget.getAttribute(wallHooks.widget)));
  drawRegions(browser, calendar, { ...shown, html: shown.calendarHtml, perimeterHtml: shown.perimeterHtml ?? "" }, stillDrawn,
    (region) => standInForRegionLinks(browser, region, linkedTitles), frame);
  // The server is not lost: what the reply does not carry comes with the page.
  for (const unavailable of Array.from(frame.querySelectorAll(".widget-unavailable"))) unavailable.remove();
  for (const control of frame.querySelectorAll("a[href], button, input, select, textarea, summary")) control.setAttribute("inert", "");
}

/** Where in the browser's session a page leaves its place for the page that replaces it. */
const placeKey = "openskyframe.wall.place";
/** Where it leaves how far the profile filter is scrolled as one of its buttons is pressed, for the next page alone. */
const filterPlaceKey = "openskyframe.wall.filterPlace";
/** The profile filter's buttons, which scroll sideways where the filter is one row (filterRowAttribute). */
export const filterChoices = ".profile-filter-choices";
/** Where it leaves how a calendar view is scrolled, for the calendar behind an event panel that is opened from it. */
const calendarPlaceKey = "openskyframe.wall.calendarPlace";
/**
 * Where it leaves how the hours of a day or a week are scrolled, by the page's address, for when the browser loads that
 * page again or goes back to it: the latest few.
 */
const hoursPlacesKey = "openskyframe.wall.hoursPlaces";
const hoursPlacesKept = 10;

/**
 * What scrolls on a calendar view besides the window: its centre, the hours of a week and of a day with what is scrolled
 * together with them, and the profile filter where it is one row.
 */
const scrollers = [".wall-calendar main", ".week-view", ".meals-and-hours", filterChoices];
type Scrolling = { scrollTop: number; scrollLeft: number };
type Scrolled = Pick<BrowserWindow, "document" | "scrollY" | "scrollTo">;

/**
 * Where a page is scrolled to: the window, and each of `scrollers` as its left and top. `readOnly` says that the page
 * showed the calendar of the next one already, for reading only. `asOpened` says that nobody had scrolled the hours of
 * its day or its week, which the next page so opens at a place of its own. `date` is the first date of that day or week:
 * where another is shown, as after midnight at an address that names none, the place is none of its.
 */
type Place = { top: number; within?: [left: number, top: number][]; readOnly?: true; asOpened?: true; date?: string };

function placeOf(browser: Scrolled): Place {
  const within = scrollers.map((selector): [number, number] => {
    const scroller = browser.document.querySelector(selector) as Scrolling | null;
    return [scroller?.scrollLeft ?? 0, scroller?.scrollTop ?? 0];
  });
  return { top: browser.scrollY, within };
}

/**
 * Scrolls the page to a place. `byWayOfTop` is for a page that opens: Firefox puts one that replaces another at the same
 * address back where that one was scrolled to, before the page is fitted, and passes over a scroll to where a scroller
 * is already. It would then still move the week by what its date headings grew, at some later layout. Elsewhere that way
 * would only tell the page of a scroll that nobody made.
 */
function scrollToPlace(browser: Scrolled, { top, within = [] }: Place, { byWayOfTop = false } = {}) {
  if (top > 0) for (const to of byWayOfTop ? [0, top] : [top]) browser.scrollTo({ top: to, behavior: "instant" });
  for (const [index, [left, top]] of within.entries()) {
    const scroller = browser.document.querySelector(scrollers[index]) as Scrolling | null;
    if (!scroller || left <= 0 && top <= 0) continue;
    if (byWayOfTop) Object.assign(scroller, { scrollLeft: 0, scrollTop: 0 });
    Object.assign(scroller, { scrollLeft: left, scrollTop: top });
  }
}

/** The place left for the page at this address, if one was. It is there for the next page alone, whichever that is. */
function placeLeftFor(browser: BrowserWindow): Place | undefined {
  try {
    const kept = browser.sessionStorage.getItem(placeKey);
    browser.sessionStorage.removeItem(placeKey);
    const left = JSON.parse(kept ?? "null");
    if (left?.url === addressOf(browser)) return left;
  } catch {
    // Without its session storage the browser opens the page at its top.
  }
  return undefined;
}

/** The places left for the hours of a day or a week, by address, the latest last. */
function hoursPlaces(browser: BrowserWindow): [url: string, place: Place][] {
  try {
    const left = JSON.parse(browser.sessionStorage.getItem(hoursPlacesKey) ?? "null");
    if (Array.isArray(left)) return left;
  } catch {
    // The hours open as on any page.
  }
  return [];
}

/** Whether the browser loaded this page again, or went back or forward to it. */
function isReturnedTo(browser: BrowserWindow) {
  const [navigation] = browser.performance.getEntriesByType?.("navigation") ?? [];
  return navigation?.type === "reload" || navigation?.type === "back_forward";
}

/** Whether a place is that of other dates than the ones a day or a week shows. */
const isOfOtherDates = ({ date }: Place, within: PageElement) => date !== undefined && date !== firstDateShown(within);

/** Where somebody had scrolled the hours of a day or a week on this page before the browser loaded it again or went back to it. */
function hoursPlaceLeft(browser: BrowserWindow, within: PageElement): Place | undefined {
  if (!isReturnedTo(browser)) return undefined;
  const before = hoursPlaces(browser).find(([url]) => url === addressOf(browser))?.[1];
  return before && !before.asOpened && !isOfOtherDates(before, within) ? before : undefined;
}

/** How the calendar behind a panel was scrolled when it was last on screen, whatever pages came in between. */
function calendarPlaceLeft(browser: BrowserWindow, view: string | undefined): Place {
  try {
    const left = JSON.parse(browser.sessionStorage.getItem(calendarPlaceKey) ?? "null");
    if (left?.view !== undefined && left.view === view) return left;
  } catch {
    // The calendar is drawn from its top.
  }
  return { top: 0 };
}

/** Leaves for the next page how far the filter is scrolled as a button of it is pressed, and gives what scrolls it there again. */
function filterPlace(browser: BrowserWindow) {
  const choices = () => browser.document.querySelector(filterChoices) as Scrolling | null;
  let left = 0;
  try {
    left = Number(browser.sessionStorage.getItem(filterPlaceKey) ?? 0);
    browser.sessionStorage.removeItem(filterPlaceKey);
  } catch {
    // The filter shows its start.
  }
  browser.document.addEventListener("submit", () => {
    const row = choices();
    if (!row || row.scrollLeft <= 0) return;
    try {
      browser.sessionStorage.setItem(filterPlaceKey, String(row.scrollLeft));
    } catch {
      // The next page shows the filter's start.
    }
  });
  return () => {
    const row = choices();
    if (row && left > 0) row.scrollLeft = left;
  };
}

function addressOf({ location }: BrowserWindow) {
  return location.pathname + location.search;
}

const serverUnreachable = "The local server is unreachable.";

/** What the module needs of the event drafts. */
type WindowDrafts = Pick<ReturnType<typeof eventDrafts>, "forgetAll">;

function browserPage(browser: BrowserWindow, drafts: WindowDrafts, fitRegions?: () => void, opened?: OpenedPanel): WallPage {
  const find = (hook: WallHook) => browser.document.querySelector(hookSelector(hook));
  const calendar = find(wallHooks.pairedCalendar);
  const snapshotCalendar = calendar ? null : find(wallHooks.snapshotCalendar);
  const withoutAccess = find(wallHooks.clearCalendarSnapshot) !== null;
  // The add and edit forms and the delete confirmation.
  const eventForm = find(wallHooks.eventMutation);
  // The lists forms with a draft.
  const storedForm = eventForm ? null : find(wallHooks.storedForm);
  const form = eventForm ?? storedForm;
  const eventDetails = find(wallHooks.eventDetails);
  const layoutEditor = find(wallHooks.wallLayoutEditor);
  const mealPlan = find(wallHooks.mealPlanRevision);
  // The confirmations about a shared list, which hold no draft.
  const listsConfirmation = find(wallHooks.listsConfirmation);
  // The About page, as a paired wall display is sent it.
  const about = find(wallHooks.aboutPage);
  const chores = find(wallHooks.choresPage);
  // The frame of the calendar behind an event panel, and the calendar in it, which is not there for a display whose
  // pairing was revoked meanwhile.
  const behind = find(wallHooks.calendarBehind) as (PageElement & Scrolling) | null;
  const calendarBehind = find(wallHooks.calendarBehindView);
  let view: WallView | undefined;
  if (calendar) view = calendarView(browser, calendar);
  else if (snapshotCalendar) view = disconnectedView(browser, snapshotCalendar);
  else if (withoutAccess) view = { kind: "without access" };
  else if (eventForm) view = eventFormView(browser, eventForm as FormElement);
  else if (storedForm) view = storedFormView(browser, storedForm as FormElement);
  else if (eventDetails) view = eventDetailsView(eventDetails);
  else if (layoutEditor) view = layoutEditorView(layoutEditor);
  else if (mealPlan) view = mealPlanView(browser, mealPlan);
  else if (listsConfirmation) view = listsConfirmationView(browser, listsConfirmation as FormElement);
  else if (chores) view = { kind: "chores", returnView: carriedCalendarView(browser.location.search) };
  else if (about) view = { kind: "about", returnView: carriedCalendarView(browser.location.search) };
  // A calendar view is served hidden as a whole. Of the disconnected calendar page only the calendar is hidden.
  // A form is served hidden inside a main that is not: the form is what is revealed, the main what is hidden.
  // Event details, the layout editor, the meal plan, the confirmations about a shared list, the chores page and the About
  // page are served shown: each is hidden only as it leaves.
  const hidden = calendar?.closest("main") ?? snapshotCalendar ?? eventDetails?.closest("main") ?? layoutEditor?.closest("main")
    ?? mealPlan?.closest("main") ?? listsConfirmation?.closest("main") ?? chores?.closest("main") ?? about?.closest("main");
  const formPage = form?.closest("main");
  const left = placeLeftFor(browser);
  const placeLeft = left && calendar && isOfOtherDates(left, calendar) ? undefined : left;
  const returnToPlace = () => scrollToPlace(browser, placeLeft ?? { top: 0 }, { byWayOfTop: true });
  const returnToFilterPlace = calendar ? filterPlace(browser) : undefined;
  /**
   * Opens the hours of a day or a week that is on screen for the first time, unless they were scrolled on the page this
   * one replaces, or on this one before the browser loaded it again or went back to it. After a calendar shown for
   * reading only they stay where that one had them.
   */
  const openCalendar = (centre: PageElement) => {
    // A page that is shown again after it was put away, as from the browser's history, is not opened again.
    if (place.within && !place.asOpened) return;
    if (placeLeft && !(placeLeft.asOpened && !placeLeft.readOnly)) {
      if (placeLeft.asOpened) noteOpening(browser, centre, ...clockOf(calendar));
      return;
    }
    const before = left ? undefined : hoursPlaceLeft(browser, centre);
    if (before) scrollToPlace(browser, before, { byWayOfTop: true });
    else openHours(browser, centre, ...clockOf(calendar));
  };
  /** The server's clock as it drew a calendar, and the household's timezone. */
  const clockOf = (drawn: PageElement | null) =>
    [Number(drawn?.dataset[hookDataKey(wallHooks.refreshedAt)]), drawn?.dataset[hookDataKey(wallHooks.householdTimezone)]] as const;
  /** Fits a calendar view that has just been put on screen. The regions first: they decide what room the calendar has. */
  const fitCalendar = (centre: PageElement) => {
    fitRegions?.();
    fitDateHeadings(browser, centre);
    fitAllDay(browser, centre);
    fitMonth(browser, centre);
  };
  if (behind) {
    const left = calendarPlaceLeft(browser, behind.dataset[hookDataKey(wallHooks.calendarBehind)]);
    behind.scrollTop = left.top;
    scrollToPlace(browser, { ...left, top: 0 });
    const centre = calendarBehind?.closest("main");
    if (centre && (left.asOpened || !left.within)) openHours(browser, centre, ...clockOf(calendarBehind));
  }
  const session = browserSession(browser);
  const focusLeft = calendar ? controlToFocus(browser.document, session) : undefined;
  forgetFocusLeft(session, opened !== undefined);
  // A link that is followed is pressed first, with a finger or with Enter. What is drawn on the page later has it too.
  if (calendar) {
    browser.document.addEventListener("click", ({ target }) => {
      const link = (target as PageElement | null)?.closest?.("a[href]");
      if (link) rememberEntry(browser.document, session, link as unknown as Parameters<typeof rememberEntry>[2]);
    });
  }
  // As far as the page reaches without its form, and all the way once that is revealed.
  returnToPlace();
  // Where the page was scrolled to when it was last seen: a hidden page has nothing to scroll.
  let place: Place = { top: 0 };
  const placeShown = (centre: PageElement): Place => ({ ...placeOf(browser), date: firstDateShown(centre), ...(standsAsOpened(centre) ? { asOpened: true } : {}) });
  const hide = () => {
    const shown = formPage ?? hidden;
    if (!shown) return;
    if (!shown.hidden) place = placeShown(shown);
    if (calendar && !shown.hidden) leaveCalendarPlace();
    if ((calendar || snapshotCalendar) && !shown.hidden && place.date !== undefined) leaveHoursPlace();
    shown.hidden = true;
    if (behind) behind.hidden = true;
  };
  const hideEverything = () => {
    hide();
    for (const region of browser.document.querySelector("body")?.querySelectorAll(regionsOfFrame) ?? []) region.hidden = true;
  };
  /** Whether the page has shown a day or a week, whose place the page that replaces it takes over. */
  const showedHours = () => calendar !== null && place.date !== undefined;
  const leaveCalendarPlace = () => {
    try {
      browser.sessionStorage.setItem(calendarPlaceKey, JSON.stringify({ view: calendar?.dataset[hookDataKey(wallHooks.pairedCalendar)], ...place }));
    } catch {
      // The calendar behind a panel is drawn from its top.
    }
  };
  const leaveHoursPlace = () => {
    const address = addressOf(browser);
    try {
      const others = hoursPlaces(browser).filter(([url]) => url !== address).slice(1 - hoursPlacesKept);
      browser.sessionStorage.setItem(hoursPlacesKey, JSON.stringify([...others, [address, place]]));
    } catch {
      // The hours open as on any page, and not where they were some time before.
      try { browser.sessionStorage.removeItem(hoursPlacesKey); } catch {}
    }
  };
  // A calendar that stands in for the page has its place left for the page to come: they show the same.
  let readOnlyDrawings = 0;
  let panelClosed = false;
  const leavePlaceFor = (url: string) => {
    try {
      browser.sessionStorage.setItem(placeKey, JSON.stringify({ url, ...place, ...(readOnlyDrawings > 0 || panelClosed ? { readOnly: true } : {}) }));
    } catch {
      // The page opens at its top.
    }
  };
  // What the panel is about: the event that focus returns to.
  const inPanel = view?.kind === "event details" ? view : view?.kind === "form" && view.subject.about === "event" ? view.subject : undefined;
  if ((view?.kind === "form" || view?.kind === "event details") && inPanel && opened && behind) {
    let drawings = 0;
    const leaveFocus = () => leaveFocusOn(session, { event: inPanel.event, occurrence: inPanel.occurrence, visible: opened.lastUsedKeys() });
    const panel: EventPanel = {
      calendarRevision: calendarBehind?.dataset[hookDataKey(wallHooks.calendarRevision)],
      showCalendar(shown) {
        const centre = calendarBehind?.closest("main");
        if (!calendarBehind || !centre) return;
        const scrolled = { ...placeOf(browser), top: 0 };
        const asOpened = standsAsOpened(centre);
        behind.hidden = false;
        const drawing = ++drawings;
        drawReadOnly(browser, behind, calendarBehind, centre, shown, () => drawing === drawings);
        fitCalendar(centre);
        scrollToPlace(browser, scrolled);
        if (asOpened) openHours(browser, centre, shown.refreshedAt, clockOf(calendarBehind)[1]);
      },
      hideCalendar() {
        behind.hidden = true;
        calendarBehind?.replaceChildren();
        for (const region of Array.from(behind.querySelectorAll(regionsOfFrame))) region.remove();
      },
      draftAfterLostAnswer: opened.draftAfterLostAnswer,
      keepDraft(answerLost, sent) {
        opened.keepDraft(answerLost, sent);
        // The calendar that answers a form the browser sends is the next page.
        if (sent) leaveFocus();
      },
      discardDraft: opened.discardDraft,
      close() {
        const centre = calendarBehind?.closest("main");
        // With no calendar behind it there is no place to return to: the page opens as any.
        place = { ...(centre ? placeShown(centre) : placeOf(browser)), top: behind.scrollTop, ...(behind.hidden ? { asOpened: true } : {}) };
        panelClosed = !behind.hidden;
        opened.takeOff();
        leaveFocus();
      },
      onDismiss: opened.onDismiss,
      showTrying: opened.showTrying,
    };
    view.panel = panel;
  }
  /** On a page that says that the connection is lost, or that its calendar is not shown: the line under its heading. */
  let lossLine: PageElement | null = null;
  /** Has the root element state this under this name, or nothing under it. */
  function stateOnRoot(hook: string, value: string | undefined) {
    const root = browser.document.documentElement;
    if (value === undefined) root.removeAttribute(hook);
    else root.setAttribute(hook, value);
  }

  return {
    view,
    appearance() {
      const { dataset } = browser.document.documentElement;
      const stated = {
        theme: dataset[hookDataKey(wallHooks.appearanceTheme)], effects: dataset[hookDataKey(wallHooks.appearanceEffects)],
      };
      return isAppearance(stated) ? stated : undefined;
    },
    applyAppearance(appearance) {
      stateOnRoot(wallHooks.appearanceTheme, appearance?.theme);
      stateOnRoot(wallHooks.appearanceEffects, appearance?.effects);
    },
    idleSettings: () => statedIdleSettings(browser.document.documentElement),
    applyIdleSettings(settings) {
      for (const [hook, value] of idleSettingsAttributes(settings)) stateOnRoot(hook, value);
    },
    undertakeReveal() { (find(wallHooks.formFallback) ?? find(wallHooks.calendarFallback))?.remove(); },
    sayCalendarNotShown() {
      putCalendarNotShown(browser as unknown as CalendarFallbackWindow, { ...calendarNotShownParts, ...calendarRetryTimes });
      lossLine = browser.document.querySelector("main .connection");
    },
    sayConnectionLost() {
      hideEverything();
      const centre = formPage ?? hidden;
      if (!centre) return;
      const { document } = browser;
      // An event panel or another sheet holds its heading and content in a section. A page of the frame holds its heading in a
      // header, as the disconnected calendar page does, and can have sections beside that.
      const sheet = centre.querySelector(":scope > header") ? null : centre.querySelector(":scope > section");
      // The heading that is there is what the panel is named by.
      const heading = sheet?.querySelector("h1") ?? document.createElement("h1");
      heading.textContent = "Connection lost";
      const message = document.createElement("p");
      message.className = "connection";
      message.setAttribute(wallHooks.connectionMessage, "");
      message.setAttribute("role", "status");
      message.textContent = serverUnreachable;
      if (sheet) {
        for (const beside of Array.from(centre.querySelectorAll(":scope > :not(.brand)"))) if (beside !== sheet) beside.remove();
        sheet.replaceChildren(heading, message);
      } else {
        const [header, words] = [document.createElement("header"), document.createElement("div")];
        words.append(heading, message);
        header.append(words);
        centre.replaceChildren(header);
      }
      document.title = "Connection lost \u00b7 OpenSkyframe";
      centre.hidden = false;
      lossLine = message;
    },
    // Put there anew, the same words are told again.
    sayServerUnreachable() { if (lossLine) lossLine.textContent = serverUnreachable; },
    onLinkPress(listener) {
      browser.document.addEventListener("click", (event) => {
        const followed = linkFollowed(event as unknown as Parameters<typeof linkFollowed>[0]);
        if (!followed) return;
        const { link, url } = followed;
        // One that was opened by the page before it is not told of as it opens, and is from now on.
        lossLine?.setAttribute("role", "status");
        const taken = listener({ url, open: () => browser.location.assign(url), showTrying: (trying) => showLinkTrying(link, trying) });
        if (taken) (event as unknown as { preventDefault(): void }).preventDefault();
      });
    },
    reveal() {
      if (form) {
        form.hidden = false;
        // A field the page was answered with an error about is focused once it is shown, which the browser cannot
        // do for a field that was hidden as the page opened.
        const field = form.querySelector("[autofocus]");
        if (field) field.focus();
        else opened?.focusHeading();
        returnToPlace();
      } else if (hidden) {
        // Of what is served shown, an event's details alone are in a panel.
        if (eventDetails) opened?.focusHeading();
        if (!hidden.hidden) return;
        hidden.hidden = false;
        if (!calendar) return;
        // While it was hidden nothing of it had a size. It is fitted before it is put in its place: a row of date
        // headings that grows after that takes the week's hours along.
        fitCalendar(hidden);
        returnToPlace();
        openCalendar(hidden);
        returnToFilterPlace?.();
        const asOpened = standsAsOpened(hidden);
        focusLeft?.();
        // The browser brings what has the focus back into sight. Nobody has scrolled the view by that.
        if (asOpened) noteOpening(browser, hidden, ...clockOf(calendar));
      }
    },
    hide,
    hideEverything,
    showReadOnly(shown) {
      const centre = calendar?.closest("main");
      if (!calendar || !centre) return;
      if (!centre.hidden) place = placeShown(centre);
      centre.hidden = false;
      const drawing = ++readOnlyDrawings;
      const frame = browser.document.querySelector("body");
      if (frame) drawReadOnly(browser, frame, calendar, centre, shown, () => drawing === readOnlyDrawings);
      browser.document.title = shown.title + " \u00b7 OpenSkyframe";
      fitCalendar(centre);
      if (isOfOtherDates(place, centre)) place = { top: 0, asOpened: true };
      scrollToPlace(browser, place);
      if (!place.asOpened) return;
      openHours(browser, centre, shown.refreshedAt, calendar.dataset[hookDataKey(wallHooks.householdTimezone)]);
      place = placeShown(centre);
    },
    goTo(url, keepsPlace) {
      if (keepsPlace || readOnlyDrawings > 0 || url === addressOf(browser) && showedHours() && !place.asOpened) leavePlaceFor(url);
      browser.location.replace(url);
    },
    reload() {
      if (readOnlyDrawings > 0 || showedHours()) leavePlaceFor(addressOf(browser));
      browser.location.reload();
    },
    forgetDrafts: drafts.forgetAll,
    listen(listener) {
      // Firefox tells the page it is about to unload before it cancels the page's requests (#56).
      browser.addEventListener("beforeunload", () => listener("about to leave"));
      browser.addEventListener("pagehide", () => listener("put away"));
      browser.addEventListener("pageshow", (event) => listener(event.persisted ? "restored" : "shown"));
      // Only the disconnected calendar page acts on its visibility and has a "Try again" link.
      if (!snapshotCalendar) return;
      browser.document.addEventListener("visibilitychange", () => listener("visibility changed"));
      find(wallHooks.retryWall)?.addEventListener("click", (event) => {
        event.preventDefault();
        listener("retry");
      });
    },
  };
}

/**
 * Starts the connection behaviour of the page this runs on, on the wall display it runs on, with its idle module if it
 * has one. `drafts` are the event drafts of this window, the same ones that the panel is opened with. `fitRegions` is
 * called when the page has been given other regions, which may not fit the window. `opened` is the event panel, on the
 * page of one.
 */
export function connectBrowserWallDisplay(browser: BrowserWindow, drafts: WindowDrafts, idleness?: WallIdleness, fitRegions?: () => void, opened?: OpenedPanel) {
  const [storage, session, clock] = [browserStorage(browser), browserSession(browser), browserClock(browser)];
  const page = markReplacements(browserPage(browser, drafts, fitRegions, opened), () => browser.document.hidden, { clock, session });
  connectWallDisplay({ storage, clock, network: browserNetwork(browser), page, idleness });
}
