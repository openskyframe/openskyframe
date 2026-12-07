// In-memory adapters for the wall display's connection module: a wall display that exists only in a test.
// A test builds them, hands them to connectWallDisplay, says what happens, and reads what the display was told.
// Nothing here is served to a browser; it sits beside the browser adapters because both fill the same four seams.
import type { FormState, WallClock, WallNetwork, WallPage, WallReply, WallStorage, WallView } from "./wall-connection.ts";

/** What a wall display keeps between pages. Pages opened on the same display share one of these. */
export function inMemoryStorage() {
  const entries = new Map<string, string>();
  let lastHolder: Promise<unknown> = Promise.resolve();
  const storage: WallStorage = {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value); },
    removeItem: (key) => { entries.delete(key); },
    lock(_name, action) {
      const held = lastHolder.then(action);
      lastHolder = held.catch(() => undefined);
      return held;
    },
  };
  return { ...storage, entries };
}

/** A clock that moves only when the test says so. */
export function inMemoryClock(startingAt: number) {
  let time = startingAt;
  let timers: { due: number; action: () => void }[] = [];
  const clock: WallClock = {
    now: () => time,
    wait(delay, action) {
      const timer = { due: time + delay, action };
      timers.push(timer);
      return () => { timers = timers.filter((other) => other !== timer); };
    },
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
        time = next.due;
        next.action();
      }
      time = end;
    },
    /** How many timers are waiting. */
    waiting: () => timers.length,
  };
}

export type InMemoryRequest = {
  url: string;
  timeout: number;
  /** The fields a change request posted (#35). Undefined for a snapshot request. */
  form: string | undefined;
  /** The display's clock when the request was sent. */
  sentAt: number;
  /** The server answers. A body that is not a string is sent as JSON. */
  reply(status: number, body?: unknown): void;
  /** The request never reaches the server. */
  fail(): void;
};

/**
 * The network of one page. `disconnectedPage` says whether the browser can open the disconnected calendar page
 * without the server: "ready", "installing" (until `installed()` is called) or "unsupported".
 */
export function inMemoryNetwork(
  clock: WallClock,
  { disconnectedPage = "ready" }: { disconnectedPage?: "ready" | "installing" | "unsupported" } = {},
) {
  const requests: InMemoryRequest[] = [];
  const listeners: ((online: boolean) => void)[] = [];
  let installed = (): void => undefined;
  const ready = disconnectedPage === "unsupported" ? undefined : new Promise<void>((resolve) => {
    installed = resolve;
    if (disconnectedPage === "ready") resolve();
  });
  const network: WallNetwork = {
    whenDisconnectedPageReady: () => ready,
    request({ url, timeout, form }) {
      return new Promise<WallReply>((resolve, reject) => {
        const stopWaiting = clock.wait(timeout, () => reject(new Error("The server did not reply in time")));
        requests.push({
          url,
          timeout,
          form,
          sentAt: clock.now(),
          reply(status, body = "") {
            stopWaiting();
            const text = typeof body === "string" ? body : JSON.stringify(body);
            resolve({ status, text: () => Promise.resolve(text) });
          },
          fail() {
            stopWaiting();
            reject(new Error("The server is unreachable"));
          },
        });
      });
    },
    onConnectivity(listener) { listeners.push(listener); },
  };
  return {
    ...network,
    /** Every request sent so far, oldest first. */
    requests,
    /** The browser's service worker becomes active. */
    installed: () => installed(),
    /** The browser reports that it is offline. */
    goOffline() { for (const listener of listeners) listener(false); },
    /** The browser reports that it is online. */
    comeOnline() { for (const listener of listeners) listener(true); },
  };
}

/** What a page was told to do, in the words a test reads: "reveal", "hide", "reload" or "go to <address>". */
export type PageInstruction = string;

/**
 * One page as the server rendered it (`view`; undefined for a page the connection module has no part in).
 * `told` is called at the moment of each instruction, so a test can record what was true just then.
 */
export function inMemoryPage(view: WallView | undefined, told: (instruction: PageInstruction) => void = () => undefined) {
  const instructions: PageInstruction[] = [];
  const listeners: ((happened: "put away" | "restored") => void)[] = [];
  let revealed = false;
  const tell = (instruction: PageInstruction) => {
    instructions.push(instruction);
    told(instruction);
  };
  // --- Forms (#35) ---
  const submitListeners: (() => void)[] = [];
  /**
   * The form of a page whose view is one. A test types into `fields`, and reads the rest.
   * A refused change is answered in the test's own words: the JSON of `{ message?, currentEvent?, revision? }`.
   */
  const form = {
    /** The draft: what the household has typed, by field name. */
    fields: {} as Record<string, string>,
    /** The revision the form holds. Undefined on the add form. */
    revision: view?.kind === "form" && view.event !== undefined ? "revision-1" : undefined,
    /** What the "Current event" panel holds, shown or not. */
    currentEvent: undefined as string | undefined,
    /** The error line. */
    error: undefined as string | undefined,
    /** The state the page was last told to show. Undefined while it shows what the server rendered. */
    shown: undefined as FormState | undefined,
    /** How many times the browser sent the form its own way. */
    nativeSubmissions: 0,
  };
  // --- End of forms (#35) ---
  const page: WallPage = {
    view,
    reveal() { revealed = true; tell("reveal"); },
    hide() { revealed = false; tell("hide"); },
    goTo(url) { tell("go to " + url); },
    reload() { tell("reload"); },
    listen(listener) { listeners.push(listener); },
    // --- Forms (#35) ---
    showForm(state) { form.shown = state; tell("show form"); },
    readForm() {
      const fields: Record<string, string> = { month: view?.kind === "form" ? view.month : "" };
      if (view?.kind === "form" && view.event !== undefined) Object.assign(fields, { revision: form.revision, event: view.event });
      return { revision: form.revision, body: new URLSearchParams({ ...fields, ...form.fields }).toString() };
    },
    applyRefusal(html, { reviewCurrent, fallbackMessage }) {
      const refusal: { message?: string; currentEvent?: string; revision?: string } = JSON.parse(html);
      const reviewing = reviewCurrent && refusal.currentEvent !== undefined && refusal.revision !== undefined;
      if (reviewing) {
        form.currentEvent = refusal.currentEvent;
        form.revision = refusal.revision;
      }
      form.error = refusal.message || fallbackMessage;
      tell("apply refusal");
      return reviewing;
    },
    onSubmit(listener) { submitListeners.push(listener); },
    submitNatively() { form.nativeSubmissions++; tell("submit natively"); },
    // --- End of forms (#35) ---
  };
  return {
    ...page,
    // --- Forms (#35) ---
    form,
    /** The household presses the form's button. A form nobody listens to is sent by the browser. */
    pressSubmit() {
      if (submitListeners.length === 0) form.nativeSubmissions++;
      for (const listener of submitListeners) listener();
    },
    // --- End of forms (#35) ---
    /** Every instruction so far, oldest first. */
    instructions,
    /** Whether the household can see the view. */
    revealed: () => revealed,
    /** The browser puts the page away: it is being left, or kept in the back-forward cache. */
    putAway() { for (const listener of listeners) listener("put away"); },
    /** The browser brings the page back from the back-forward cache. */
    restore() { for (const listener of listeners) listener("restored"); },
  };
}
