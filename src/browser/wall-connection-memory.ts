// In-memory adapters for the wall display's connection module: a wall display that exists only in a test.
// A test builds them, hands them to connectWallDisplay, says what happens, and reads what the display was told.
// Nothing here is served to a browser; it sits beside the browser adapters because both fill the same four seams.
import type { Appearance } from "./appearance.ts";
import type { IdleSettings } from "./idle-settings.ts";
import type { CalendarSnapshot } from "./calendar-snapshot.ts";
import type { ListsContent } from "./lists-reply.ts";
import type {
  CalendarView, DisconnectedScreen, DisconnectedView, EventDetailsView, EventPanel, FormState, FormView, LayoutEditorState, LayoutEditorView, PanelDismissal, PressedLink,
  AboutView, ChoresView, ListsConfirmationView, MealPlanView, WallClock, WallIdleness, WallNetwork, WallPage, WallPageEvent, ReadOnlyCalendar,
  WallReply, WallStorage, WallView, WithoutAccessView,
} from "./wall-connection.ts";

/** What a wall display keeps between pages. Pages opened on the same display share one of these. */
export function inMemoryStorage() {
  const entries = new Map<string, string>();
  let lastHolder: Promise<unknown> = Promise.resolve();
  let available = true;
  let locksRefused = false;
  let letGo = (): void => undefined;
  // What refuses each request for the lock that nobody has been granted yet.
  const waiting = new Set<(reason: Error) => void>();
  const changeListeners: ((key: string | null, value: string | null) => void)[] = [];
  const whileAvailable = <T>(action: () => T) => {
    if (!available) throw new Error("This browser refuses storage");
    return action();
  };
  const storage: WallStorage = {
    getItem: (key) => whileAvailable(() => entries.get(key) ?? null),
    setItem: (key, value) => whileAvailable(() => { entries.set(key, value); }),
    removeItem: (key) => whileAvailable(() => { entries.delete(key); }),
    lock(_name, action) {
      if (locksRefused) return Promise.reject(new Error("This browser refuses the lock"));
      return new Promise((resolve, reject) => {
        waiting.add(reject);
        const held = lastHolder.then(() => waiting.delete(reject) ? action() : undefined);
        lastHolder = held.catch(() => undefined);
        held.then((done) => resolve(done as Awaited<ReturnType<typeof action>>), reject);
      });
    },
    onChange(listener) { changeListeners.push(listener); },
  };
  return {
    ...storage,
    entries,
    /** The browser refuses every read and write from now on, as one with storage turned off does. */
    refuse() { available = false; },
    /** The browser refuses every lock asked for from now on: the promise of the request is rejected. */
    refuseLocks() { locksRefused = true; },
    /** The browser refuses, now, every lock that is being waited for, and grants none of them later. */
    refuseWaiting() {
      for (const refuse of waiting) refuse(new Error("This browser refuses the lock"));
      waiting.clear();
    },
    /** Another of this display's pages holds the lock from now until `letGoOfLock`, so that nobody else is granted it. */
    holdLock() { void storage.lock("held", () => new Promise<void>((resolve) => { letGo = resolve; })); },
    letGoOfLock() { letGo(); },
    /**
     * The browser tells this display's open pages that another of its pages changed what is kept under `key`, or cleared
     * everything, with no key. It can do so late, when something is kept there again.
     */
    changedElsewhere(key: string | null) {
      for (const listener of changeListeners) listener(key, key === null ? null : entries.get(key) ?? null);
    },
    /** Another of this display's pages clears everything kept at once: the browser reports that with no key. */
    clearedElsewhere() {
      entries.clear();
      for (const listener of changeListeners) listener(null, null);
    },
  };
}

/** A clock that moves only when the test says so. */
export function inMemoryClock(startingAt: number) {
  // Timers run on the time that has passed, as a browser's do, not on what the clock reads.
  let time = 0;
  let setBackBy = 0;
  let timers: { due: number; action: () => void }[] = [];
  const clock: WallClock = {
    now: () => startingAt + time - setBackBy,
    wait(delay, action) {
      const timer = { due: time + delay, action };
      timers.push(timer);
      return () => { timers = timers.filter((other) => other !== timer); };
    },
    monotonic: () => time,
  };
  return {
    ...clock,
    /**
     * Lets time pass, running each timer that comes due at its own moment. What a timer starts continues
     * only when the test next awaits, so let the display settle before reading what it did.
     */
    advance(duration: number) {
      const end = time + duration;
      for (;;) {
        const next = timers.filter((timer) => timer.due <= end).sort((a, b) => a.due - b.due)[0];
        if (!next) break;
        timers = timers.filter((timer) => timer !== next);
        time = Math.max(time, next.due);
        next.action();
      }
      time = end;
    },
    /** The display sleeps for this long: the clock goes on, and no timer runs before time next passes awake. */
    sleep(duration: number) { time += duration; },
    /** How many timers are waiting. */
    waiting: () => timers.length,
    /** Someone, or a time server, sets the display's clock back. No time passes and no timer moves. */
    setBack(duration: number) { setBackBy += duration; },
    /**
     * The clock as another page of the same display reads it: the same time passes and the same timers run, and it
     * reads `duration` earlier, as the clocks of two pages of one browser can differ by a millisecond.
     */
    readingBehind(duration: number): WallClock { return { ...clock, now: () => clock.now() - duration }; },
  };
}

export type InMemoryRequest = {
  url: string;
  timeout: number;
  /** "POST" for a change request, which posts a form. Every other request is a "GET". */
  method: "GET" | "POST";
  /** The fields a change request posted. Undefined for a snapshot request and for a request for the current event. */
  form: string | undefined;
  /** Whether the request asks for the reply as JSON: a change request does, and so does a request for the current event. */
  asksForJson: boolean;
  /** The display's clock when the request was sent. */
  sentAt: number;
  /** The server answers. A body that is not a string is sent as JSON. */
  reply(status: number, body?: unknown): void;
  /**
   * The server's reply starts to arrive, with this status, and its body has not: reading the body waits. `fail`,
   * `cancel` or the timeout then ends the request there, and reading the body fails.
   */
  startReply(status: number): void;
  /** The request never reaches the server, or the connection drops before the reply has arrived in full. */
  fail(): void;
  /**
   * The browser cancels the request, as it does to every request in flight when the page starts to leave
   * (`startLeaving` on the page). The page is told nothing that sets this apart from an unreachable server.
   */
  cancel(): void;
};

/**
 * The network of one page. `disconnectedPage` says whether the browser can open the disconnected calendar page
 * without the server: "ready", "installing" (until `installed()` or `refuseInstallation()` is called) or "unsupported".
 */
export function inMemoryNetwork(
  clock: WallClock,
  { disconnectedPage = "ready" }: { disconnectedPage?: "ready" | "installing" | "unsupported" } = {},
) {
  const requests: InMemoryRequest[] = [];
  const listeners: ((online: boolean) => void)[] = [];
  const unansweredPostListeners: (() => void)[] = [];
  let installed = (): void => undefined;
  let refused = (_reason: Error): void => undefined;
  const ready = disconnectedPage === "unsupported" ? undefined : new Promise<void>((resolve, reject) => {
    installed = resolve;
    refused = reject;
    if (disconnectedPage === "ready") resolve();
  });
  const network: WallNetwork = {
    whenDisconnectedPageReady: () => ready,
    request({ url, timeout, form, asksForJson = false }) {
      return new Promise<WallReply>((resolve, reject) => {
        // Ends the request without a full reply: before any of it has arrived, or while its body is being read.
        let end = reject;
        const stopWaiting = clock.wait(timeout, () => end(new Error("The server did not reply in time")));
        requests.push({
          url,
          timeout,
          method: form === undefined ? "GET" : "POST",
          form,
          asksForJson: asksForJson || form !== undefined,
          sentAt: clock.now(),
          reply(status, body = "") {
            stopWaiting();
            const text = typeof body === "string" ? body : JSON.stringify(body);
            resolve({ status, text: () => Promise.resolve(text) });
          },
          startReply(status) {
            const body = new Promise<string>((_, endBody) => { end = endBody; });
            // Nobody may be reading the body when the request ends.
            body.catch(() => undefined);
            resolve({ status, text: () => body });
          },
          fail() {
            stopWaiting();
            end(new Error("The server is unreachable"));
          },
          cancel() {
            stopWaiting();
            end(new Error("The browser cancelled the request"));
          },
        });
      });
    },
    onConnectivity(listener) { listeners.push(listener); },
    onUnansweredPost(listener) { unansweredPostListeners.push(listener); },
  };
  return {
    ...network,
    /** Every request sent so far, oldest first. */
    requests,
    /** The browser's service worker becomes active. */
    installed: () => installed(),
    /** The browser refuses to install its service worker, as one that keeps nothing for a site does. */
    refuseInstallation: () => refused(new Error("This browser refuses the service worker")),
    /** A form with a draft that the browser posted got no answer, and the browser stays on the page. */
    leavePostUnanswered() { for (const listener of unansweredPostListeners) listener(); },
    /** The browser reports that it is offline. */
    goOffline() { for (const listener of listeners) listener(false); },
    /** The browser reports that it is online. */
    comeOnline() { for (const listener of listeners) listener(true); },
  };
}

/**
 * An idle wall display with a picture over its page, or with none until `start()` is called. The idle module
 * (idle-display.ts) is the real one.
 */
export function inMemoryIdleness({ covered = true } = {}) {
  let holds = covered;
  let ended = false;
  let serverLost = false;
  let touchesKept = false;
  let settingsChanged = 0;
  const calendars: CalendarSnapshot[] = [];
  const listeners: (() => void)[] = [];
  const uncoverListeners: (() => void)[] = [];
  function wake() {
    for (const listener of uncoverListeners) listener();
    holds = false;
    for (const listener of listeners) listener();
  }
  // It covers the page with a picture. A test of a dark display runs the idle module itself.
  const idleness: WallIdleness = {
    holdsPage: () => holds,
    onRelease(listener) { listeners.push(listener); },
    onUncover(listener) { uncoverListeners.push(listener); },
    showCalendar(snapshot) { serverLost = false; calendars.push(snapshot); },
    idleSettingsChanged() { settingsChanged++; },
    loseServer() { serverLost = true; },
    // As the idle module does: the page is let go, with no touch.
    endPicture() { if (holds) wake(); },
    keepTouchesFromPage() { touchesKept = true; },
    giveTouchesToPage() { touchesKept = false; },
    end() { ended = true; holds = false; },
  };
  return {
    ...idleness,
    /** Every calendar given for the picture, oldest first. */
    calendars,
    /** How many times the page has stated the display's idle settings anew. */
    timesSettingsChanged: () => settingsChanged,
    /** Whether the picture was ended for good. */
    ended: () => ended,
    /** Whether the picture says that the server is lost. */
    saysServerLost: () => holds && serverLost,
    /** Whether nothing that is done to the display reaches the page, as it is to be replaced. */
    keepsTouches: () => touchesKept,
    /** Nobody has touched the display for a while: a picture covers the page. */
    start() { holds = true; },
    /** A touch has ended the picture, and is over itself. */
    wake,
  };
}

/**
 * What a page was told to do, in the words a test reads: "reveal", "hide", "hide everything", "reload", "go to <address>",
 * "show <title>: <message>" on the disconnected calendar page, "show form", "focus <field>", "put current",
 * "put page" and "submit natively" on a form, "show editor" on the layout editor, "show read-only <title>" and
 * "say not shown" on a calendar view, "say connection lost" on any other page, and "say unreachable" on one that says
 * either. "open <address>" is a link's page.
 * On an event panel: "show <title> behind", "show nothing behind" and "close panel".
 */
export type PageInstruction = string;

/**
 * A form as the server rendered it. Without `renderedError` it rendered no error line, without `renderedFieldInError`
 * no field in error, and without `renderedCurrent` an empty current panel. `currentEvent` is what that panel holds as
 * rendered, and `pageContent` what the page shows around the form as rendered, on the index or a list's page.
 */
type RenderedForm = Pick<FormView, "kind" | "action" | "subject" | "address">
  & Partial<Pick<FormView, "renderedError" | "renderedFieldInError" | "renderedCurrent" | "cancelPosts">>
  /**
   * `calendarBehind`: the revision of the calendar the server rendered behind the form's panel, which has one then.
   * `draftAfterLostAnswer`: whether the draft the panel was opened with was kept after a save whose answer never came.
   */
  & { currentEvent?: string; pageContent?: ListsContent; calendarBehind?: string; draftAfterLostAnswer?: boolean };

/** Event details as the server rendered them, with `calendarBehind` as on a form. */
type RenderedDetails = Omit<EventDetailsView, "panel"> & { calendarBehind?: string };

/** A page as the server rendered it: what a test says the page is. The in-memory page adds what a page of that kind can do. */
export type RenderedView =
  | CalendarView
  | RenderedDetails
  | RenderedForm
  | Pick<LayoutEditorView, "kind" | "month" | "draftChanged">
  | MealPlanView
  | ListsConfirmationView
  | ChoresView
  | AboutView
  | Pick<DisconnectedView, "kind" | "shows" | "unansweredPress">
  | WithoutAccessView;

/**
 * One page as the server rendered it (`rendered`; undefined for a page the connection module has no part in).
 * `told` is called at the moment of each instruction, so a test can record what was true just then.
 * `stated` is the wall display's appearance as the server stated it on the page; undefined for a page that states none.
 * `idleSettings` are the display's as the server stated them on the page, or undefined where it stated none.
 */
export function inMemoryPage(
  rendered: RenderedView | undefined,
  told: (instruction: PageInstruction) => void = () => undefined,
  stated?: Appearance,
  { idleSettings: statedIdleSettings }: { idleSettings?: IdleSettings } = {},
) {
  const instructions: PageInstruction[] = [];
  const listeners: ((happened: WallPageEvent) => void)[] = [];
  let draftsForgotten = false;
  let revealed = false;
  let revealUndertaken = false;
  let notShown = false;
  let connectionLost = false;
  let appearance = stated;
  let idleSettings = statedIdleSettings;
  let screen: DisconnectedScreen | undefined;
  let readOnly: ReadOnlyCalendar | undefined;
  const linkListeners: ((pressed: PressedLink) => boolean)[] = [];
  const tried = new Set<string>();
  const showTrying = (link: string, trying: boolean) => { if (trying) tried.add(link); else tried.delete(link); };
  const happens = (happened: WallPageEvent) => { for (const listener of listeners) listener(happened); };
  const tell = (instruction: PageInstruction) => {
    instructions.push(instruction);
    told(instruction);
  };
  const submitListeners: (() => void)[] = [];
  const cancelListeners: (() => boolean)[] = [];
  const editorPostListeners: ((post: "save" | "step") => void)[] = [];
  const dismissListeners: ((dismissal: PanelDismissal) => void)[] = [];
  /** What is on screen behind and in place of an event panel, and what became of the draft in it. */
  const panel = {
    /** The calendar behind it: the one the server rendered, the title of one it was given since, or none. */
    calendar: ((rendered?.kind === "form" || rendered?.kind === "event details") && rendered.calendarBehind !== undefined
      ? "as rendered" : undefined) as string | undefined,
    closed: false,
    /** The draft kept for the next time the form opens. */
    keptDraft: undefined as Record<string, string> | undefined,
    keptAsSent: false,
    /** Whether it was kept as one of which a save was sent that nobody heard the outcome of. */
    keptAfterLostAnswer: false,
    /** Why the draft was discarded last: Cancel, a save, or an event that is gone, which takes every draft about it along. */
    discarded: undefined as "this draft" | "every draft of what is gone" | undefined,
  };
  /**
   * The form of a page whose view is one. A test types into `fields`, and reads the rest.
   * A change is answered with a change reply (change-reply.ts), as the server answers it.
   */
  const form = {
    /** The draft: what the household has typed, by field name. */
    fields: {} as Record<string, string>,
    /**
     * The revision the form holds. Undefined on the add form. A form about anything else the server stores holds
     * one, as a form that changes something saved does.
     */
    revision: rendered?.kind === "form" && (rendered.subject.about === "stored" || rendered.subject.event !== undefined)
      ? "revision-1" : undefined,
    /** What the "Current event" panel holds, shown or not. */
    currentEvent: rendered?.kind === "form" ? rendered.currentEvent : undefined,
    /** On the index or a list's page: what the page holds around the form, shown or not. */
    pageContent: rendered?.kind === "form" ? rendered.pageContent : undefined,
    /** What the page was told to put around the form, oldest first. */
    pagesPut: [] as ListsContent[],
    /** The state the page was last told to show. Undefined while it shows what the server rendered. */
    shown: undefined as FormState | undefined,
    /** How many times the browser sent the form its own way. */
    nativeSubmissions: 0,
    /** Whether the last of those said that the answer to an earlier save never came. */
    submittedAfterLostAnswer: false,
    /** Whether the last Cancel that sends a form of its own said so. */
    cancelledAfterLostAnswer: false,
    /**
     * The name of every field whose value the connection module has read, oldest first and once for each read. A
     * field it is not named in was never read: on a form about an entire series, that is the administrator password.
     */
    reads: [] as string[],
  };

  /** The panel a page is in, when the server rendered a calendar behind it. */
  function inPanel(calendarRevision: string | undefined, draftAfterLostAnswer = false): { panel?: EventPanel } {
    if (calendarRevision === undefined) return {};
    return {
      panel: {
        calendarRevision,
        showCalendar({ title }) { panel.calendar = title; tell("show " + title + " behind"); },
        hideCalendar() { panel.calendar = undefined; tell("show nothing behind"); },
        draftAfterLostAnswer,
        keepDraft(answerLost, sent) {
          if (!draftsForgotten) Object.assign(panel, { keptDraft: { ...form.fields }, keptAsSent: sent !== undefined, keptAfterLostAnswer: answerLost });
        },
        discardDraft(because) { Object.assign(panel, { keptDraft: undefined, discarded: because === "gone" ? "every draft of what is gone" : because ? "every draft of the event" : "this draft" }); },
        close() { revealed = false; panel.closed = true; tell("close panel"); },
        onDismiss(listener) { dismissListeners.push(listener); },
        showTrying(trying) { showTrying("the panel's way out", trying); },
      },
    };
  }

  function eventDetailsView({ calendarBehind, ...view }: RenderedDetails): EventDetailsView {
    return { ...view, ...inPanel(calendarBehind) };
  }

  function formView({ currentEvent: _current, pageContent: _content, calendarBehind, draftAfterLostAnswer, ...view }: RenderedForm): FormView {
    return {
      ...view,
      renderedError: view.renderedError ?? "",
      renderedFieldInError: view.renderedFieldInError,
      renderedCurrent: view.renderedCurrent ?? false,
      show(state) { form.shown = state; tell("show form"); },
      focusField(name) { tell("focus " + name); },
      revision() {
        form.reads.push("revision");
        return form.revision;
      },
      read() {
        const { subject } = view;
        const fields: Record<string, string> = {};
        if (subject.about === "stored") {
          // It posts the revision it holds, and nothing that names a month or an event.
          if (form.revision !== undefined) fields.revision = form.revision;
        } else {
          fields.month = subject.month;
          // A form reached from a view other than the month view posts that view's kind and anchor date too.
          if (subject.returnView !== undefined) Object.assign(fields, { view: subject.returnView.kind, viewDate: subject.returnView.date });
          if (subject.event !== undefined) Object.assign(fields, { revision: form.revision, event: subject.event });
          // A form about a series posts the occurrence it was reached from and the scope of its change.
          if (subject.occurrence !== undefined) Object.assign(fields, { occurrence: subject.occurrence });
          if (subject.scope !== undefined) Object.assign(fields, { scope: subject.scope });
        }
        const posted = { ...fields, ...form.fields };
        form.reads.push(...Object.keys(posted));
        return new URLSearchParams(posted).toString();
      },
      putCurrent({ html, revision }) {
        form.currentEvent = html;
        form.revision = revision;
        tell("put current");
      },
      // On the rename and item forms and a meal slot's form, which may be rendered holding what they change, an empty
      // field is a draft too once it was typed into.
      hasDraft: () => view.subject.about === "stored" && view.subject.staysOnlyWithDraft
        ? Object.keys(form.fields).length > 0
        : Object.values(form.fields).some((value) => value.trim() !== ""),
      putPage(content) {
        form.pageContent = content;
        form.pagesPut.push(content);
        tell("put page");
      },
      onSubmit(listener) { submitListeners.push(listener); },
      submitNatively(answerLost) {
        form.nativeSubmissions++;
        form.submittedAfterLostAnswer = answerLost;
        tell("submit natively");
        return true;
      },
      cancelPosts: view.cancelPosts ?? false,
      onCancelPost(listener) { cancelListeners.push(listener); },
      forgetPassword() { delete form.fields.password; },
      ...inPanel(calendarBehind, draftAfterLostAnswer),
    };
  }

  /**
   * The layout editor of a page whose view is one: what it was last told to show. Its form is the browser's to send,
   * as `form` is for a form the browser sends: a test types into `form.fields`, and the module never reads them.
   */
  const editor = {
    shown: undefined as LayoutEditorState | undefined,
    /** Whether the draft says that a Save of it got no answer. */
    saveUnanswered: false,
  };

  function layoutEditorView(view: Pick<LayoutEditorView, "kind" | "month" | "draftChanged">): LayoutEditorView {
    return {
      ...view,
      show(state) { editor.shown = state; tell("show editor"); },
      onPost(listener) { editorPostListeners.push(listener); },
      forgetPin() { delete form.fields.pin; },
      markSaveUnanswered() { editor.saveUnanswered = true; },
    };
  }

  function disconnectedView(view: Pick<DisconnectedView, "kind" | "shows" | "unansweredPress">): DisconnectedView {
    return {
      ...view,
      show(shown) {
        screen = shown;
        tell("show " + shown.title + ": " + shown.message);
      },
    };
  }

  const view: WallView | undefined = rendered?.kind === "form" ? formView(rendered)
    : rendered?.kind === "event details" ? eventDetailsView(rendered)
    : rendered?.kind === "layout editor" ? layoutEditorView(rendered)
    : rendered?.kind === "disconnected" ? disconnectedView(rendered)
    : rendered;
  const page: WallPage = {
    view,
    appearance: () => appearance,
    applyAppearance(applied) { appearance = applied; },
    idleSettings: () => idleSettings,
    applyIdleSettings(applied) { idleSettings = applied; },
    undertakeReveal() { revealUndertaken = true; },
    sayCalendarNotShown() { notShown = true; revealed = false; readOnly = undefined; tell("say not shown"); },
    sayConnectionLost() { connectionLost = true; revealed = false; panel.calendar = undefined; tell("say connection lost"); },
    sayServerUnreachable() { if (notShown || connectionLost) tell("say unreachable"); },
    onLinkPress(listener) { linkListeners.push(listener); },
    reveal() { revealed = true; tell("reveal"); },
    hide() { revealed = false; readOnly = undefined; panel.calendar = undefined; tell("hide"); },
    hideEverything() { revealed = false; readOnly = undefined; panel.calendar = undefined; tell("hide everything"); },
    showReadOnly(calendar) { revealed = false; readOnly = calendar; tell("show read-only " + calendar.title); },
    goTo(url, keepsPlace) { tell("go to " + url + (keepsPlace ? " and keep its place" : "")); },
    reload() { tell("reload"); },
    forgetDrafts() { draftsForgotten = true; panel.keptDraft = undefined; },
    listen(listener) { listeners.push(listener); },
  };
  return {
    ...page,
    form,
    panel,
    editor,
    /** The household closes the event panel: with Cancel, or with Escape or a press outside it. */
    dismiss(dismissal: PanelDismissal) { for (const listener of dismissListeners) listener(dismissal); },
    /**
     * The household presses a link to another wall page. Returns whether the browser opens it there and then: the page
     * can take the press, and open the link later or not at all.
     */
    pressLink(url: string) {
      const open = () => { tell("open " + url); happens("about to leave"); };
      if (linkListeners.some((listener) => listener({ url, open, showTrying: (trying) => showTrying(url, trying) }))) return false;
      open();
      return true;
    },
    /** The links that show that they are being tried, by address, and "the panel's way out" for that of an event panel. */
    tried: () => [...tried],
    /** The household presses the series review's Cancel, which the browser posts. */
    pressCancelPost() {
      if (form.shown?.awaitsServer || form.shown?.isSending) return;
      for (const listener of cancelListeners) form.cancelledAfterLostAnswer = listener();
      happens("about to leave");
    },
    /** The household presses a button of the layout editor or drags a widget, and the browser posts the draft. */
    pressEditor(post: "save" | "step") {
      if (editor.shown?.canPost === false) return;
      for (const listener of editorPostListeners) listener(post);
      happens("about to leave");
    },
    /** The household presses the form's button. A form nobody listens to is sent by the browser. */
    pressSubmit() {
      if (submitListeners.length === 0) form.nativeSubmissions++;
      for (const listener of submitListeners) listener();
    },
    /**
     * What the household sees of the form's page now, as the browser adapter draws it: the draft's fields, the page
     * around the form and the current panel, each replaced by what the form state says while it says so, and the
     * status line. A panel or a page content that is not shown is undefined.
     */
    seen() {
      const shown = form.shown;
      const replaced = shown?.subjectReplacedBy || undefined;
      const panelShown = (shown?.showsCurrentEvent ?? true) && form.currentEvent !== undefined;
      return {
        fields: { ...form.fields },
        pageContent: form.pageContent === undefined ? undefined
          : replaced === undefined ? form.pageContent
          : { title: replaced, parts: Object.fromEntries(Object.keys(form.pageContent.parts).map((name) => [name, replaced])) },
        currentEvent: panelShown ? replaced ?? form.currentEvent : undefined,
        message: shown?.message ?? "",
        canSubmit: shown?.canSubmit ?? true,
      };
    },
    /** Every instruction so far, oldest first. */
    instructions,
    /** The calendar the page shows for reading only, in place of its own. Undefined while it shows none. */
    readOnly: () => readOnly,
    /** Whether the page was told to forget every event draft of the window, and so keeps none any more. */
    draftsForgotten: () => draftsForgotten,
    /** Whether the household can see the view. */
    revealed: () => revealed,
    /** Whether a calendar view says that its calendar is not shown, in place of the calendar. */
    saysNotShown: () => notShown,
    /** Whether the page says that the connection is lost in place of everything it held. */
    saysConnectionLost: () => connectionLost,
    /** Whether the page was told that it will be revealed. Until then a form page would show its form by itself, and a calendar view say that its calendar is not shown. */
    revealUndertaken: () => revealUndertaken,
    /**
     * The browser starts to leave the page: a link was pressed, a form sent, or the page told to load again. A test
     * then cancels the requests in flight, as the browser does. Whether the page is in fact left is up to the test.
     */
    startLeaving() { happens("about to leave"); },
    /** The browser puts the page away: it is being left, or kept in the back-forward cache. */
    putAway() { for (const listener of listeners) listener("put away"); },
    /** The browser brings the page back from the back-forward cache. */
    restore() { for (const listener of listeners) listener("restored"); },
    /** What the disconnected calendar page shows now. Undefined until it is told what to show. */
    screen: () => screen,
    /** The browser has shown the page after loading it. */
    show() { happens("shown"); },
    /** The page became visible, or stopped being visible. */
    changeVisibility() { happens("visibility changed"); },
    /** Someone presses "Try again". */
    pressTryAgain() { happens("retry"); },
  };
}
