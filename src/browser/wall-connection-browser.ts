// Browser adapters for the wall display's connection module: the real storage, clock, network and page.
// Browser source (ADR-0013). The Firefox suite is what proves these; the module's own tests use the in-memory ones.
import { connectWallDisplay } from "./wall-connection.ts";
import { hookDataKey, hookSelector, wallFormFields, wallHooks } from "./wall-markup.ts";
import type { FormView, MonthView, WallClock, WallNetwork, WallPage, WallReply, WallStorage } from "./wall-connection.ts";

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
  // Forms (#35)
  querySelector(selector: string): PageElement | null;
  firstElementChild: unknown;
  replaceChildren(...nodes: unknown[]): void;
};

// Forms (#35)
type FormElement = PageElement & {
  action: string;
  elements: Record<string, { value: string } | undefined>;
  requestSubmit(submitter: unknown): void;
  addEventListener(type: "submit", listener: (event: { preventDefault(): void }) => void): void;
};
type SubmitButton = PageElement & { disabled: boolean; formNoValidate: boolean };
type ParsedPage = { querySelector(selector: string): (PageElement & { value: string }) | null };

/** The parts of a browser window the adapters use. A page passes its own global object. */
export type BrowserWindow = {
  document: { querySelector(selector: string): PageElement | null };
  // Forms (#35)
  FormData: new (form: unknown) => unknown;
  URLSearchParams: new (fields: unknown) => { toString(): string };
  DOMParser: new () => { parseFromString(html: string, type: "text/html"): ParsedPage };
  location: { replace(url: string): void; reload(): void };
  navigator: {
    serviceWorker?: { register(path: string, options: { scope: string }): Promise<unknown>; ready: Promise<unknown> };
    locks?: { request<T>(name: string, action: () => T): Promise<T> };
  };
  localStorage: Pick<WallStorage, "getItem" | "setItem" | "removeItem">;
  performance: { now(): number };
  Date: { now(): number };
  AbortSignal: { timeout(duration: number): unknown };
  fetch(
    url: string,
    options: { cache: "no-store"; signal: unknown; method?: "POST"; headers?: Record<string, string>; body?: unknown },
  ): Promise<WallReply>;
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
    request({ url, timeout, form }) {
      const signal = browser.AbortSignal.timeout(timeout);
      if (form === undefined) return browser.fetch(url, { cache: "no-store", signal });
      // Forms (#35): the change a form makes, sent in the encoding the browser itself would post it in.
      return browser.fetch(url, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: new browser.URLSearchParams(form),
        cache: "no-store",
        signal,
      });
    },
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

// --- Forms (#35) ---

/** The DOM work of a form page: what the connection module shows on it and reads from it. */
function browserForm(browser: BrowserWindow, form: FormElement) {
  const find = (selector: string) => browser.document.querySelector(selector);
  const button = form.querySelector('[type="submit"]') as SubmitButton;
  const buttonLabel = button.textContent;
  const status = find(hookSelector(wallHooks.mutationStatus));
  const error = find(hookSelector(wallHooks.mutationError));
  const draft = form.querySelector(hookSelector(wallHooks.eventDraft));
  const reviewedEvent = find(hookSelector(wallHooks.reviewedEvent));
  // True only while the browser is sending the form at this script's own request.
  let sendingNatively = false;
  const view: FormView = {
    kind: "form",
    action: form.dataset[hookDataKey(wallHooks.eventMutation)] ?? "",
    month: form.elements[wallFormFields.month]?.value ?? "",
    event: form.elements[wallFormFields.event]?.value,
    address: form.action,
  };
  const members: Pick<WallPage, "showForm" | "readForm" | "applyRefusal" | "onSubmit" | "submitNatively"> = {
    showForm(state) {
      if (draft) draft.hidden = !state.showsDraft;
      if (reviewedEvent) reviewedEvent.hidden = !state.showsCurrentEvent || !reviewedEvent.firstElementChild;
      button.disabled = !state.canSubmit;
      button.textContent = state.buttonReads ?? buttonLabel;
      button.formNoValidate = !state.checksRequiredFields;
      if (!status) return;
      const message = status.querySelector("span");
      const returnLink = status.querySelector(hookSelector(wallHooks.returnToCalendar));
      if (message) message.textContent = state.message;
      if (returnLink) returnLink.hidden = !state.offersReturn;
      status.hidden = state.message === "";
    },
    readForm: () => ({
      revision: form.elements[wallFormFields.revision]?.value,
      body: new browser.URLSearchParams(new browser.FormData(form)).toString(),
    }),
    applyRefusal(html, { reviewCurrent, fallbackMessage }) {
      const refused = new browser.DOMParser().parseFromString(html, "text/html");
      const currentEvent = refused.querySelector(hookSelector(wallHooks.reviewedEvent));
      const currentRevision = refused.querySelector('input[name="' + wallFormFields.revision + '"]');
      const revisionField = form.elements[wallFormFields.revision];
      const reviewing = reviewCurrent && currentEvent !== null && currentRevision !== null;
      if (reviewing && reviewedEvent && revisionField) {
        reviewedEvent.replaceChildren(...currentEvent.childNodes);
        revisionField.value = currentRevision.value;
      }
      if (error) {
        error.textContent = refused.querySelector(hookSelector(wallHooks.mutationError))?.textContent || fallbackMessage;
        error.hidden = false;
      }
      return reviewing;
    },
    onSubmit(listener) {
      form.addEventListener("submit", (event) => {
        if (sendingNatively) return;
        event.preventDefault();
        listener();
      });
    },
    submitNatively() {
      sendingNatively = true;
      try {
        form.requestSubmit(button);
      } finally {
        sendingNatively = false;
      }
    },
  };
  return { view, members };
}

const noForm: Pick<WallPage, "showForm" | "readForm" | "applyRefusal" | "onSubmit" | "submitNatively"> = {
  showForm: () => undefined,
  readForm: () => ({ revision: undefined, body: "" }),
  applyRefusal: () => false,
  onSubmit: () => undefined,
  submitNatively: () => undefined,
};

// --- End of forms (#35) ---

function browserPage(browser: BrowserWindow): WallPage {
  const calendar = browser.document.querySelector(hookSelector(wallHooks.pairedCalendar));
  // Forms (#35): the add and edit forms. The delete confirmation, which is not an editor, joins with #36.
  const editor = browser.document.querySelector(hookSelector(wallHooks.eventMutation) + hookSelector(wallHooks.eventEditor));
  const form = editor ? browserForm(browser, editor as FormElement) : undefined;
  const main = (calendar ?? editor)?.closest("main");
  return {
    view: calendar ? monthView(browser, calendar) : form?.view,
    // A form is served hidden inside a main that is not; a month view inside a hidden main.
    reveal() {
      if (editor) editor.hidden = false;
      else if (main) main.hidden = false;
    },
    hide() { if (main) main.hidden = true; },
    goTo: (url) => browser.location.replace(url),
    reload: () => browser.location.reload(),
    listen(listener) {
      browser.addEventListener("pagehide", () => listener("put away"));
      browser.addEventListener("pageshow", (event) => { if (event.persisted) listener("restored"); });
    },
    ...(form?.members ?? noForm),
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
