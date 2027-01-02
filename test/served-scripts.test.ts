import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { createContext, runInContext, runInNewContext, Script } from "node:vm";
import { openAdministration } from "../src/administration.ts";
import { mostSteps, reckonRound, type GivenRound } from "../src/browser/falling-round.ts";
import * as inMemoryAdapters from "../src/browser/wall-connection-memory.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";
const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);

/** What a paired wall display is sent: each text exactly as the server sends it. */
async function servedToWallDisplay(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const app = openAdministration({ directory, origin });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST",
    headers: { Origin: origin, Cookie: cookie },
    body: new URLSearchParams(fields),
  }));
  const cookie = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";

  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = cookie(await post("/sign-in", { password }));
  const wall = cookie(await post("/wall/connect", { serverUrl: origin + "/" }));
  const code = (await (await send("/wall", wall)).text()).match(/<code[^>]*>([A-F0-9-]+)<\/code>/)?.[1] ?? "";
  await post("/admin/displays", { code }, admin);

  const monthPage = await send("/wall/calendar", wall);
  assert.equal(monthPage.status, 200);
  const worker = await (await send("/wall/snapshot-worker.js")).text();
  const wallScript = await (await send("/wall/client.js")).text();
  // The address is in the script that asks for it.
  const fallingWorkerAddress = /"(\/wall\/falling-worker\.js\?version=\w+)"/.exec(wallScript)?.[1] ?? "";
  const fallingWorker = await send(fallingWorkerAddress);
  const otherFallingWorkers = await Promise.all(["/wall/falling-worker.js", "/wall/falling-worker.js?version=0123456789abcdef"].map(async (address) => (await send(address)).status));
  const editorPage = await send("/admin/layout", admin);
  return {
    layoutEditor: {
      script: await (await send("/layout-editor.js")).text(),
      page: await editorPage.text(),
      policy: editorPage.headers.get("content-security-policy") ?? "",
    },
    wallScript,
    monthPage: await monthPage.text(),
    worker,
    fallingWorker: { others: otherFallingWorkers, script: await fallingWorker.text(), type: fallingWorker.headers.get("content-type"), policy: fallingWorker.headers.get("content-security-policy") },
    disconnectedPage: await pageDeliveredWhileUnreachable(worker),
  };
}

/** Runs the service worker and asks it for the calendar while the server cannot be reached. */
async function pageDeliveredWhileUnreachable(worker: string) {
  const listeners = new Map<string, (event: unknown) => void>();
  runInNewContext(worker, {
    self: {
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      location: { origin },
    },
    fetch: () => Promise.reject(new TypeError("The server is unreachable")),
    AbortSignal, Response, URL,
  });
  let delivered: Promise<Response> | undefined;
  listeners.get("fetch")?.({
    request: { url: origin + "/wall/calendar", mode: "navigate", method: "GET" },
    respondWith: (response: Promise<Response>) => { delivered = response; },
  });
  assert.ok(delivered, "The service worker did not answer the calendar request");
  return (await delivered).text();
}

function inlineScripts(page: string) {
  const scripts = [...page.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(([, text]) => text);
  assert.notEqual(scripts.length, 0, "The page has no inline script");
  return scripts;
}

/** The page's own script, the last it has: a calendar page has one in its head that does nothing. */
function pageScript(page: string) {
  return inlineScripts(page).at(-1) as string;
}

function assertJavaScript(text: string, name: string) {
  assert.doesNotThrow(() => new Script(text), `${name} is not valid JavaScript`);
}

test("every script sent to a wall display's browser is valid JavaScript", async (t) => {
  const served = await servedToWallDisplay(t);

  assertJavaScript(served.wallScript, "The wall script route");
  assertJavaScript(served.worker, "The service worker");
  assertJavaScript(served.fallingWorker.script, "The worker of Falling pieces");
  assertJavaScript(served.layoutEditor.script, "The layout editor's script");
  for (const script of inlineScripts(served.monthPage)) assertJavaScript(script, "The month view's script");
  for (const script of inlineScripts(served.disconnectedPage)) assertJavaScript(script, "The disconnected calendar page's script");

  assert.throws(() => assertJavaScript("const snapshotLifetime: number = 1;", "A script with a type annotation left in"),
    /type annotation left in is not valid JavaScript/);
});

test("no script sent to a wall display's browser contains the in-memory adapters, which exist for the fast tests", async (t) => {
  const served = await servedToWallDisplay(t);
  const names = Object.keys(inMemoryAdapters).sort();
  assert.deepEqual(names, ["inMemoryClock", "inMemoryIdleness", "inMemoryNetwork", "inMemoryPage", "inMemoryStorage"]);

  // The service worker's text holds the whole disconnected calendar page, script included.
  const scripts = {
    "the wall script": served.wallScript, "the month view": served.monthPage, "the service worker": served.worker,
    "the layout editor's script": served.layoutEditor.script, "the worker of Falling pieces": served.fallingWorker.script,
  };
  const found = Object.entries(scripts).flatMap(([where, text]) =>
    names.filter((name) => text.includes(name)).map((name) => `${name} in ${where}`));

  assert.deepEqual(found, []);
});

test("the worker of Falling pieces, as it is served, reckons the same round as anywhere else, and may load nothing, and a page of another version gets none", async (t) => {
  const { fallingWorker } = await servedToWallDisplay(t);
  assert.deepEqual([fallingWorker.type, fallingWorker.policy], ["text/javascript; charset=utf-8", "default-src 'none'"]);
  assert.deepEqual(fallingWorker.others, [404, 404]);
  let hears: ((event: { data: GivenRound }) => void) | undefined;
  const said: unknown[] = [];
  runInNewContext(fallingWorker.script, { self: {
    addEventListener(type: string, listener: typeof hears) { if (type === "message") hears = listener; },
    postMessage(outcome: unknown) { said.push(structuredClone(outcome)); },
  } });
  const given: GivenRound = {
    round: 1, seed: 1, lanes: 1, screen: { width: 1920, height: 1080 }, time: { left: 700, right: 1200, date: 500, bottom: 560 }, least: 1.2, most: 1.75, steps: mostSteps(2),
    pieces: [0, 1].map((at) => ({ id: at, kind: "entry", dayIndex: at, width: 200, height: 48, place: { x: 400 + 300 * at, y: 400 }, lane: 0 })),
    edges: [0, 1].map(() => ({ along: 300, across: 300 })),
  };
  hears?.({ data: given });
  const work = reckonRound(given);
  let step = work.next();
  while (!step.done) step = work.next();
  assert.notEqual(step.value, "none");
  assert.deepEqual(said, [step.value]);
  hears?.({ data: { ...given, steps: 3 } });
  assert.equal(said[1], "none");
});

test("the layout editor's page loads its script from its address, which contains the drag behaviour and does nothing on a page without the editor's regions", async (t) => {
  const { layoutEditor } = await servedToWallDisplay(t);
  assert.match(layoutEditor.page, /<script src="\/layout-editor\.js" defer><\/script>/);
  assert.match(layoutEditor.policy, /(?:^|; )script-src 'self'(?:;|$)/);
  assert.match(layoutEditor.script, /^function dropOutcome\(/m);
  assert.match(layoutEditor.script, /^function startLayoutEditor\(/m);
  assert.match(layoutEditor.script, /\nstartLayoutEditor\(globalThis\);\n\}\)\(\);\n$/);

  const asked: string[] = [];
  runInNewContext(layoutEditor.script, { document: { querySelectorAll: (selector: string) => (asked.push(selector), []) } });
  assert.deepEqual(asked, ["[data-layout-region]"]);
});

test("no script sent to a wall display's browser names the page parser, and the wall script reads a change by the declared change reply", async (t) => {
  const served = await servedToWallDisplay(t);

  // The service worker's text holds the whole disconnected calendar page, script included.
  const scripts = { "the wall script": served.wallScript, "the month view": served.monthPage, "the service worker": served.worker };
  for (const [where, text] of Object.entries(scripts)) assert.doesNotMatch(text, /DOMParser|parseFromString/, where);
  // The declaration the server builds its replies to is in the script that reads them.
  assert.match(served.wallScript, /^function readChangeReply\(/m);
  for (const key of ["outcome", "message", "currentEventHtml", "revision", "location"]) assert.ok(served.wallScript.includes(key), key);
});

/** Runs the disconnected calendar page's script the way that page would, on a display with the given storage and clock. */
function openDisconnectedPage(
  script: string, clock: { now: number }, stored: Map<string, string>, search = "",
  fetch: () => Promise<unknown> = () => Promise.reject(new TypeError("The server is unreachable")),
  session = new Map<string, string>(), pathname = "/wall/calendar",
) {
  type Element = Record<string, unknown> & {
    textContent: string; innerHTML: string; hidden: boolean;
    attributes: Record<string, string>;
    listeners: Record<string, ((event: { preventDefault(): void }) => void)[]>;
  };
  const elements = new Map<string, Element>();
  const element = (selector: string) => {
    const found: Element = elements.get(selector) ?? {
      textContent: "",
      innerHTML: "",
      hidden: true,
      querySelector: (inner: string) => absent.some((start) => inner.startsWith(start)) ? null : element(selector + " " + inner),
      querySelectorAll: () => [],
      attributes: {},
      listeners: {},
      addEventListener(type: string, listener: (event: { preventDefault(): void }) => void) {
        (found.listeners[type] ??= []).push(listener);
      },
      replaceChildren() {},
      setAttribute(name: string, value: string) { found.attributes[name] = value; },
      removeAttribute(name: string) { delete found.attributes[name]; },
    };
    elements.set(selector, found);
    return found;
  };
  // What the pages run here do not hold: the month view's snapshot holds no week view, for one, nor any weeks.
  const absent = ["[data-paired", "[data-calendar-behind", "[data-event", "[data-stored", "[data-pairing", "[data-clear", "input", ".day-view", ".week-view", ".hours-room", ".calendar > table"];
  const root = { dataset: {}, ...element("html") };
  const listeners: { type: string; listener: (event: object) => void }[] = [];
  const visibilityListeners: (() => void)[] = [];
  const document = {
    documentElement: root,
    hidden: false,
    querySelector: (selector: string) => absent.some((start) => selector.startsWith(start)) ? null : element(selector),
    addEventListener(type: string, listener: () => void) { if (type === "visibilitychange") visibilityListeners.push(listener); },
  };
  const page = createContext({
    Date: class extends Date { static now() { return clock.now; } },
    performance: { now: () => 0 },
    document,
    location: { pathname, search, origin },
    navigator: {},
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
    sessionStorage: {
      getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => session.set(key, value),
      removeItem: (key: string) => session.delete(key),
    },
    addEventListener: (type: string, listener: (event: object) => void) => { listeners.push({ type, listener }); },
    setTimeout: () => 0,
    clearTimeout() {},
    AbortSignal, URLSearchParams,
    fetch,
  });
  runInContext(script, page);
  /** The browser tells the page of something a person did, or with `isTrusted` false of what a script did. */
  const happens = (type: string, event: object = {}) => { for (const each of listeners) if (each.type === type) each.listener({ type, isTrusted: true, ...event }); };
  /** The browser hides the page, or shows it again. */
  const turn = (hidden: boolean) => {
    document.hidden = hidden;
    for (const listener of visibilityListeners) listener();
  };
  return { page, element, root, happens, turn };
}

const juneSnapshot = {
  version: 1, title: "June 2027", month: "2027-06", calendarHtml: "<table>Dentist</table>",
  refreshedAt: noon + 1_000, expiresAt: noon + 1_000 + day,
};

const snapshotKey = "openskyframe.disconnectedCalendar";
const lastTouchKey = "openskyframe.lastTouch";
const replacedKey = "openskyframe.wall.replacedAt";

/**
 * Runs the wall script the way a live wall page would, on a page that has only the given elements, by selector.
 * The server is unreachable unless the page is given a `fetch`, and the time is the real time unless it is given a clock.
 */
function openLiveWallPage(script: string, page: {
  elements: Record<string, object>;
  stored?: Map<string, string>;
  /** What the browser keeps for this window alone. */
  session?: Map<string, string>;
  navigator?: object;
  fetch?: (path: string) => Promise<{ status: number }>;
  clock?: { now: number };
  /** The fragment of the page's address, with its "#". */
  hash?: string;
  /** The attributes of the page's root element, as its dataset holds them. */
  root?: Record<string, string>;
  /** The browser does not show the page, as when the screen is off. */
  hidden?: boolean;
}) {
  const clock = page.clock;
  const stored = page.stored ?? new Map<string, string>();
  const session = page.session ?? new Map<string, string>();
  const opened: string[] = [];
  const timers: { action: () => void; delay: number }[] = [];
  const listeners: { type: string; listener: (event: object) => void }[] = [];
  const browser: Record<string, unknown> = {
    Date: clock ? class extends Date { static now() { return clock.now; } } : Date,
    performance: { now: () => 0 },
    document: {
      documentElement: { dataset: page.root ?? {} }, hidden: page.hidden ?? false,
      querySelector: (selector: string) => page.elements[selector] ?? null, addEventListener() {},
      createElement: () => ({ classList: { add() {} }, setAttribute() {}, textContent: "" }),
    },
    location: { pathname: "/wall/calendar", search: "", hash: page.hash ?? "", origin, replace: (address: string) => { opened.push(address); }, reload() {} },
    navigator: page.navigator ?? {},
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
    sessionStorage: {
      getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => session.set(key, value),
      removeItem: (key: string) => session.delete(key),
    },
    addEventListener: (type: string, listener: (event: object) => void) => { listeners.push({ type, listener }); },
    setTimeout: (action: () => void, delay: number) => timers.push({ action, delay }),
    clearTimeout() {},
    AbortSignal, URLSearchParams,
    fetch: page.fetch ?? (() => Promise.reject(new TypeError("The server is unreachable"))),
  };
  browser.window = browser;
  runInNewContext(script, browser);
  /** The browser tells the page that something of this type happened. */
  const happens = (type: string, event: object = {}) => { for (const each of listeners) if (each.type === type) each.listener(event); };
  return { stored, session, opened, timers, happens };
}

test("the wall script on the connect page clears the kept snapshot and every event draft, and offers the server address the wall display last used", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);
  const addressField = { value: "" };
  const stored = new Map([
    [snapshotKey, JSON.stringify({ ...juneSnapshot, requestedAt: noon + 1_000, checkedAt: noon + 1_000 })],
    ["openskyframe.serverUrl", origin],
  ]);

  const session = new Map([["openskyframe.wall.eventDrafts", JSON.stringify({ '["","",""]': { units: ["title"], entries: [["title", "Typed"]], typedStarts: [], keptAt: noon, sent: false } })]]);
  openLiveWallPage(wallScript, {
    elements: { "[data-clear-calendar-snapshot]": {}, 'input[name="serverUrl"]': addressField },
    stored, session,
  });
  await settled();

  assert.equal(addressField.value, origin);
  assert.equal(stored.has(snapshotKey), false);
  assert.equal(session.has("openskyframe.wall.eventDrafts"), false);
});

test("the wall script on the connect page opened with the address the packaged client's setup screen handed over submits it at once, and otherwise waits", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);
  for (const [hash, submits] of [["#" + new URLSearchParams({ connect: origin }), true], ["", false], ["#" + new URLSearchParams({ connect: "https://192.0.2.1:8443" }), false]] as const) {
    const submitted: string[] = [];
    const addressField = { value: "", form: { requestSubmit: () => { submitted.push(addressField.value); } } };

    openLiveWallPage(wallScript, { elements: { "[data-clear-calendar-snapshot]": {}, 'input[name="serverUrl"]': addressField }, hash });
    await settled();

    assert.deepEqual(submitted, submits ? [origin] : [], hash);
  }
});

test("the wall script on the pairing code page installs the disconnected calendar page once and opens the calendar when the wall display is approved", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);
  const registered: string[] = [];
  const asked: string[] = [];
  const answers = [204, 200];

  const { opened, timers } = openLiveWallPage(wallScript, {
    elements: { "[data-clear-calendar-snapshot]": {}, "[data-pairing-code]": {} },
    navigator: {
      serviceWorker: {
        register(path: string, options: { scope: string }) {
          registered.push(path + " for " + options.scope);
          return Promise.reject(new Error("This browser refuses service workers"));
        },
        ready: new Promise(() => {}),
      },
    },
    fetch(path) {
      asked.push(path);
      return Promise.resolve({ status: answers.shift() ?? 204 });
    },
  });
  await settled();

  assert.deepEqual(registered, ["/wall/snapshot-worker.js for /"]);
  assert.deepEqual(asked, ["/wall/pairing-status"]);
  assert.deepEqual(opened, []);
  assert.deepEqual(timers.map((timer) => timer.delay), [3000]);

  timers[0].action();
  await settled();

  assert.deepEqual(asked, ["/wall/pairing-status", "/wall/pairing-status"]);
  assert.deepEqual(opened, ["/wall/calendar"]);
});

test("the wall script on the pairing code page does not leave it while Show a new code is on its way, and does again once the browser restored the page (#310)", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);
  const page = openLiveWallPage(wallScript, {
    elements: { "[data-clear-calendar-snapshot]": {}, "[data-pairing-code]": {} }, fetch: () => Promise.resolve({ status: 410 }),
  });
  const checkAgain = async () => {
    page.timers.findLast(({ delay }) => delay === 3000)?.action();
    await settled();
  };
  page.happens("submit");
  await settled();
  // The browser shows a page as it first loads, too.
  page.happens("pageshow", { persisted: false });
  await checkAgain();
  assert.deepEqual(page.opened, []);
  page.happens("pageshow", { persisted: true });
  await checkAgain();
  assert.deepEqual(page.opened, ["/wall"]);
});

test("the wall script on the pairing code page puts the warning into the page's status message a minute before the code expires (#310)", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);
  const status = { textContent: "", dataset: { pairingCodeWarning: "300000" } };
  const page = openLiveWallPage(wallScript, {
    elements: { "[data-clear-calendar-snapshot]": {}, "[data-pairing-code]": {}, "[data-pairing-code-warning]": status },
    fetch: () => Promise.resolve({ status: 204 }),
  });
  await settled();

  assert.equal(status.textContent, "");
  assert.deepEqual(page.timers.map(({ delay }) => delay).sort(), [240_000, 3000]);
});

test("the wall script asks for a new pairing code by itself on the page of an expired one that the packaged client opened, and waits for a press in any other browser (#310)", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);
  for (const [hash, submits] of [["#" + new URLSearchParams({ connect: origin }), 1], ["", 0]] as const) {
    let submitted = 0;
    openLiveWallPage(wallScript, { elements: { "[data-clear-calendar-snapshot]": {}, "[data-pairing-code-expired]": { requestSubmit() { submitted++; } } }, hash });
    await settled();
    assert.equal(submitted, submits, hash);
  }
});

// What the event form's own control for a day and a time asks of the editor. The fields here are in no label, so it
// stands in for none of them: that is the Firefox suite's to show (test/browser/event-time.test.ts).
const heardOfControls = { append() {}, addEventListener() {} };

test("the wall script on an event editor shows the time fields of the chosen event type, and again when the browser shows the page", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);
  const timed = { hidden: false, disabled: false, dataset: { eventKind: "timed" } };
  const allDay = { hidden: false, disabled: false, dataset: { eventKind: "all-day" } };
  const eventType = { value: "all-day", addEventListener() {} };
  const editor = {
    ...heardOfControls,
    querySelector: (selector: string) => selector === 'select[name="kind"]' ? eventType : null,
    querySelectorAll: (selector: string) => selector === "[data-event-kind]" ? [timed, allDay] : [],
  };

  const { happens } = openLiveWallPage(wallScript, { elements: { "[data-event-editor]": editor } });

  assert.deepEqual([timed.hidden, timed.disabled, allDay.hidden, allDay.disabled], [true, true, false, false]);
  // The browser restores the page with the other event type chosen.
  eventType.value = "timed";
  happens("pageshow");
  assert.deepEqual([timed.hidden, timed.disabled, allDay.hidden, allDay.disabled], [false, false, true, true]);
});

test("the wall script on the add form shows the recurrence controls that the chosen Repeats and Ends ask for, and says when some months or years have no occurrence", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);
  const listeners: Record<string, (() => void)[]> = {};
  const field = (name: string, value: string) => ({
    value, closest: () => null, addEventListener(_type: string, listener: () => void) { (listeners[name] ??= []).push(listener); },
  });
  const fields: Record<string, ReturnType<typeof field>> = {
    kind: field("kind", "timed"), startsAt: field("startsAt", "2027-05-31T09:00"), date: field("date", "2027-05-12"),
    repeats: field("repeats", "none"), ends: field("ends", "never"),
  };
  // In the order of the week from Sunday, as the add form lists them.
  const checkboxes = Array.from({ length: 7 }, () => ({ disabled: false, checked: false }));
  const group = (controls: object[], recurrenceEnd?: string, inner: object[] = []) => ({
    hidden: false, dataset: { recurrenceEnd },
    querySelectorAll: (selector: string) => selector === "input, select" ? controls : selector === "[data-recurrence-end]" ? inner : [],
  });
  const endDate = group([{ disabled: false }], "on-date");
  const count = group([{ disabled: false }], "after-count");
  const weekdays = group(checkboxes);
  const end = group([{ disabled: false }], "", [endDate, count]);
  const message = { hidden: false, textContent: "" };
  const editor = {
    ...heardOfControls,
    querySelector(selector: string) {
      const named = selector.match(/^(?:select)?\[name="(\w+)"\]$/)?.[1];
      if (named) return fields[named] ?? null;
      return { "[data-recurrence-weekdays]": weekdays, "[data-recurrence-end]": end, "[data-months-without-occurrence]": message }[selector] ?? null;
    },
    querySelectorAll: () => [],
  };
  const choose = (name: string, value: string) => {
    fields[name].value = value;
    for (const listener of listeners[name] ?? []) listener();
  };
  const shown = () => ({ weekdays: !weekdays.hidden, end: !end.hidden, endDate: !endDate.hidden, count: !count.hidden });

  openLiveWallPage(wallScript, { elements: { "[data-event-editor]": editor } });

  assert.deepEqual(shown(), { weekdays: false, end: false, endDate: false, count: false });
  assert.equal(message.hidden, true);

  choose("repeats", "monthly");
  assert.deepEqual(shown(), { weekdays: false, end: true, endDate: false, count: false });
  assert.equal(message.hidden, false);
  assert.equal(message.textContent, "Some months have no 31st. This series does not occur in those months.");

  // A yearly series from February 29 occurs only in leap years, and the same line says so.
  choose("startsAt", "2028-02-29T09:00");
  assert.equal(message.textContent, "Some months have no 29th. This series does not occur in those months.");
  choose("repeats", "yearly");
  assert.equal(message.hidden, false);
  assert.equal(message.textContent, "Only leap years have a February 29. This series occurs only in leap years.");

  // An all-day event's date is the start date: May 12, 2027 is a Wednesday.
  choose("kind", "all-day");
  assert.equal(message.hidden, true);
  choose("repeats", "weekly");
  choose("ends", "after-count");
  assert.deepEqual(shown(), { weekdays: true, end: true, endDate: false, count: true });
  assert.deepEqual(checkboxes.map(({ checked, disabled }) => checked && disabled), [false, false, false, true, false, false, false]);
});

test("the wall script contains the behaviour that keeps an all-day event's length, and on an event editor moves the last day with the first day", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);
  assert.match(wallScript, /^function keepAllDayLength\(/m);
  assertJavaScript(wallScript, "The wall script route");

  const heard: Record<string, (() => void)[]> = {};
  const field = (name: string, value: string) => ({
    value, closest: () => null, addEventListener(_type: string, listener: () => void) { (heard[name] ??= []).push(listener); },
  });
  const fields: Record<string, ReturnType<typeof field>> = { date: field("date", "2027-06-18"), lastDate: field("lastDate", "2027-06-20") };
  const editor = {
    ...heardOfControls,
    querySelector: (selector: string) => fields[selector.match(/^\[name="(\w+)"\]$/)?.[1] ?? ""] ?? null,
    querySelectorAll: () => [],
  };
  const changeFirstDay = (date: string) => {
    fields.date.value = date;
    for (const listener of heard.date ?? []) listener();
  };

  const { happens } = openLiveWallPage(wallScript, { elements: { "[data-event-editor]": editor } });

  changeFirstDay("2027-12-30");
  assert.equal(fields.lastDate.value, "2028-01-01");
  // The browser restores the page as a one-day event, and tells neither field that it changed.
  fields.date.value = fields.lastDate.value = "2027-07-04";
  happens("pageshow");
  changeFirstDay("2027-07-09");
  assert.equal(fields.lastDate.value, "2027-07-09");
});

test("the script served with the month view keeps the calendar that page shows, and the script of the disconnected calendar page reads it back", async (t) => {
  const served = await servedToWallDisplay(t);
  // Before it, the script that waits for the stylesheet and the one that says the calendar is not shown.
  const [, , monthViewScript, ...otherMonthViewScripts] = inlineScripts(served.monthPage);
  const [disconnectedPageScript, ...otherDisconnectedPageScripts] = inlineScripts(served.disconnectedPage);
  assert.deepEqual([otherMonthViewScripts, otherDisconnectedPageScripts], [[], []]);
  // The month view as the server rendered it a second and a half ago, on a wall display whose browser can install
  // the disconnected calendar page and whose server then stops answering.
  const clock = { now: noon + 1_500 };
  const main = { hidden: true, querySelector: () => null };
  const calendar = {
    dataset: {
      pairedCalendar: juneSnapshot.month, refreshedAt: String(juneSnapshot.refreshedAt), calendarRevision: "revision-1",
      householdTimezone: "America/Chicago",
    },
    cloneNode: () => ({ innerHTML: juneSnapshot.calendarHtml, querySelectorAll: () => [] }),
    closest: (selector: string) => selector === "main" ? main : null,
  };

  const monthView = openLiveWallPage(monthViewScript, {
    elements: { "[data-paired-calendar]": calendar, h1: { textContent: juneSnapshot.title } },
    navigator: { serviceWorker: { register: () => Promise.resolve(), ready: Promise.resolve(), addEventListener() {} } },
    clock,
    root: { theme: "dark", effects: "reduced", whenIdle: "dark", screensaverAfter: "5", darkAfter: "60" },
  });
  await settled();

  // The keep: the served month view script stored the page's own calendar, then left for the disconnected calendar.
  // A page whose body has no region keeps no region.
  const kept = { ...juneSnapshot, perimeterHtml: "", householdTimezone: "America/Chicago", appearance: { theme: "dark", effects: "reduced" },
    idleSettings: { whenIdle: "dark", screensaverAfterMinutes: 5, darkAfterMinutes: 60 }, requestedAt: noon + 1_500 };
  assert.deepEqual(JSON.parse(monthView.stored.get(snapshotKey) ?? "null"), { ...kept, checkedAt: noon + 1_500 });
  // The page's address, the calendar's own, names no month: it is the month of today, which the wall follows.
  assert.deepEqual(monthView.opened, ["/wall/calendar?disconnected=1"]);

  clock.now = noon + 2_000;
  const { element, root } = openDisconnectedPage(disconnectedPageScript, clock, monthView.stored, new URL(monthView.opened[0], origin).search);
  await settled();

  // The read: the served disconnected calendar page script got that snapshot back and shows it.
  assert.equal(element("h1").textContent, "June 2027");
  assert.equal(element("[data-snapshot-calendar]").innerHTML, "<table>Dentist</table>");
  assert.equal(element("[data-snapshot-calendar]").hidden, false);
  assert.equal(element("[data-refresh] time").dateTime, new Date(noon + 1_000).toISOString());
  // Its picture is of this month, and tells the household's time by the server's clock.
  assert.deepEqual(element("[data-snapshot-calendar]").attributes, {
    "data-snapshot-calendar": "2027-06", "data-refreshed-at": String(juneSnapshot.refreshedAt),
    "data-household-timezone": "America/Chicago", "data-display-time-at-refresh": String(noon + 1_500),
  });
  assert.deepEqual(JSON.parse(monthView.stored.get(snapshotKey) ?? "null"), { ...kept, checkedAt: noon + 2_000 });
  // It is drawn in the appearance the month view stated, and states its idle settings, which the snapshot kept.
  assert.deepEqual(root.attributes, {
    "data-theme": "dark", "data-effects": "reduced", "data-when-idle": "dark", "data-screensaver-after": "5", "data-dark-after": "60",
  });

  // Once the snapshot's 24 hours are up, the page states no appearance and follows the browser's preference.
  clock.now = noon + 1_500 + day;
  const expired = openDisconnectedPage(disconnectedPageScript, clock, monthView.stored);
  await settled();
  assert.equal(expired.element("h1").textContent, "Connection lost");
  assert.deepEqual(expired.root.attributes, {});
  assert.deepEqual(expired.element("[data-snapshot-calendar]").attributes, { "data-snapshot-calendar": "" });
});

test("the script of the disconnected calendar page the service worker delivers shows the kept snapshot and records that it looked", async (t) => {
  const [script, ...others] = inlineScripts((await servedToWallDisplay(t)).disconnectedPage);
  assert.deepEqual(others, []);
  const stored = new Map([[snapshotKey, JSON.stringify({ ...juneSnapshot, requestedAt: noon + 1_000, checkedAt: noon + 1_000 })]]);

  const { element } = openDisconnectedPage(script, { now: noon + 2_000 }, stored);
  await settled();

  assert.equal(element("h1").textContent, "June 2027");
  assert.equal(element("[data-connection-message]").textContent, "Disconnected \u00b7 Calendar read-only");
  assert.equal(element("[data-refresh] time").dateTime, new Date(noon + 1_000).toISOString());
  assert.equal(element("[data-snapshot-calendar]").innerHTML, "<table>Dentist</table>");
  assert.equal(element("[data-snapshot-calendar]").hidden, false);
  assert.deepEqual(JSON.parse(stored.get(snapshotKey) ?? "null"), { ...juneSnapshot, requestedAt: noon + 1_000, checkedAt: noon + 2_000 });
  assert.equal(stored.get(snapshotKey + ".disconnected"), String(noon + 2_000));
});

test("the disconnected calendar page keeps when it was last touched, where the live page the wall display returns to reads it", async (t) => {
  const { monthPage, disconnectedPage } = await servedToWallDisplay(t);
  const stored = new Map([[lastTouchKey, String(noon)]]);
  const clock = { now: noon + 1_000 };
  // The live page went to it by itself, which is no touch, and what a script does is none either.
  const session = new Map([[replacedKey, String(noon)]]);
  const { happens, turn } = openDisconnectedPage(inlineScripts(disconnectedPage)[0], clock, stored, "", undefined, session);
  await settled();
  assert.equal(session.has(replacedKey), false);
  happens("click", { isTrusted: false });
  assert.equal(stored.get(lastTouchKey), String(noon));
  let at = 1;
  for (const [type, event] of [["pointerdown", {}], ["pointermove", { screenX: 5, screenY: 5 }], ["wheel", {}], ["click", {}], ["input", {}], ["keydown", {}]] as const) {
    clock.now = noon + ++at * 60_000;
    happens(type, event);
    assert.equal(stored.get(lastTouchKey), String(clock.now), type);
  }
  // A pointer that rests while the page moves under it is no touch.
  const last = String(clock.now);
  clock.now += 60_000;
  happens("pointermove", { screenX: 5, screenY: 5 });
  assert.equal(stored.get(lastTouchKey), last);
  // Being hidden is none either, and being shown again is one, as on a live page.
  turn(true);
  assert.equal(stored.get(lastTouchKey), last);
  clock.now += 7 * 60 * 60_000;
  turn(false);
  assert.equal(stored.get(lastTouchKey), String(clock.now));
  clock.now += 60_000;
  assert.match(pageScript(monthPage), new RegExp(lastTouchKey));
  // Opened with the server lost, as when the display starts then, it counts as a touch itself.
  openDisconnectedPage(inlineScripts(disconnectedPage)[0], clock, stored);
  assert.equal(stored.get(lastTouchKey), String(clock.now));
});

test("a live page that leaves by itself marks that in the browser's session, and one that is hidden as it leaves does not", async (t) => {
  const script = pageScript((await servedToWallDisplay(t)).monthPage);
  for (const hidden of [false, true]) {
    const calendar = {
      dataset: { pairedCalendar: juneSnapshot.month, refreshedAt: String(juneSnapshot.refreshedAt), calendarRevision: "revision-1" },
      cloneNode: () => ({ innerHTML: juneSnapshot.calendarHtml, querySelectorAll: () => [] }),
      closest: () => ({ hidden: true, querySelector: () => null }),
    };
    // The server does not answer, so the page goes to the disconnected calendar page.
    const { opened, session } = openLiveWallPage(script, {
      elements: { "[data-paired-calendar]": calendar, h1: { textContent: juneSnapshot.title } },
      navigator: { serviceWorker: { register: () => Promise.resolve(), ready: Promise.resolve(), addEventListener() {} } },
      clock: { now: noon }, hidden,
    });
    await settled();
    assert.equal(opened.length, 1);
    assert.equal(session.get(replacedKey), hidden ? undefined : String(noon));
  }
});

test("the place a page left for the next one is taken away by whichever page comes, also when it cannot be read", async (t) => {
  const { disconnectedPage } = await servedToWallDisplay(t);
  for (const left of [JSON.stringify({ url: "/wall/lists", top: 700 }), "not JSON", "7", "null"]) {
    const session = new Map([["openskyframe.wall.place", left]]);
    openDisconnectedPage(inlineScripts(disconnectedPage)[0], { now: noon }, new Map(), "", undefined, session);
    await settled();
    assert.equal(session.has("openskyframe.wall.place"), false, left);
  }
});

// #47
test("on the disconnected calendar page the \"Try again\" link carries aria-disabled=\"true\" while it cannot be pressed, a press then sends nothing, and otherwise the attribute is absent", async (t) => {
  const [script] = inlineScripts((await servedToWallDisplay(t)).disconnectedPage);
  const stored = new Map([[snapshotKey, JSON.stringify({ ...juneSnapshot, requestedAt: noon + 1_000, checkedAt: noon + 1_000 })]]);
  const attempts: { fail(): void }[] = [];
  const fetch = () => new Promise((_resolve, reject) => {
    attempts.push({ fail: () => reject(new TypeError("The server is unreachable")) });
  });
  const { element } = openDisconnectedPage(script, { now: noon + 2_000 }, stored, "", fetch);
  await settled();
  const link = element("[data-retry-wall]");
  let navigated = 0;
  const press = () => {
    navigated++;
    for (const listener of link.listeners.click) listener({ preventDefault() { navigated--; } });
  };
  // Opening: the first attempt is in flight, nobody asked for it.
  assert.equal(attempts.length, 1);
  assert.equal("aria-disabled" in link.attributes, false);

  press();
  assert.equal(link.attributes["aria-disabled"], "true");
  assert.equal(element("[data-connection-message]").textContent, "Checking calendar access\u2026");
  assert.equal(element("h1").textContent, "June 2027");
  assert.equal(element("[data-snapshot-calendar]").hidden, false);
  press();
  await settled();
  assert.equal(attempts.length, 1);
  assert.equal(link.attributes["aria-disabled"], "true");

  attempts[0].fail();
  await settled();
  assert.equal("aria-disabled" in link.attributes, false);
  assert.equal(element("[data-connection-message]").textContent, "Disconnected \u00b7 Calendar read-only");
  // The link never takes the wall display anywhere by itself.
  assert.equal(navigated, 0);
});

test("the wall script contains the clock's behaviour, and on a page with the clock shows the server's household time on a wall display whose clock is hours out", async (t) => {
  const { wallScript, monthPage } = await servedToWallDisplay(t);
  assert.match(wallScript, /^function runWallClock\(/m);
  // The month view's clock, as the server sends it, carries no time.
  assert.match(monthPage, /<time class="clock-time" data-clock-time hidden><\/time>/);

  const serverTime = Date.UTC(2027, 5, 10, 17, 5);
  const time = { textContent: null, hidden: true };
  const date = { textContent: "Thursday, June 10", dateTime: "2027-06-10" };
  const clock = {
    dataset: { clock: "America/Chicago" },
    querySelector: (selector: string) => ({ "[data-clock-time]": time, "[data-clock-date]": date })[selector] ?? null,
    // Outside a widget, so nothing measures whether it holds the date.
    closest: () => null,
  };
  const { timers } = openLiveWallPage(wallScript, {
    elements: { "[data-refreshed-at]": { dataset: { refreshedAt: String(serverTime) } }, "[data-clock]": clock },
    clock: { now: serverTime - 5 * 60 * 60 * 1000 + 123 },
  });

  assert.equal(time.hidden, false);
  assert.equal(String(time.textContent).replace(/\s/g, " "), "12:05 PM");
  assert.ok(timers.some(({ delay }) => delay === 60 * 1000), "Expected the clock to show the next minute when it begins");
});

test("the wall script contains the behaviour that moves calendar widgets' entries with the clock, and on a page with them shows those the server's clock gives", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);
  assert.match(wallScript, /^function runWidgetEntries\(/m);

  // Noon on June 10 in Chicago by the server's clock: the first entry, which ended at 11:00 AM, gives way.
  const serverTime = Date.UTC(2027, 5, 10, 17);
  const entry = (startsAt: number, endsAt: number, hidden: boolean) => {
    const day = { textContent: "Today" };
    const now = { hidden: true };
    return {
      hidden, day, now,
      dataset: { entryStartsAt: String(startsAt), entryEndsAt: String(endsAt), entryDate: "2027-06-10" },
      querySelector: (selector: string) => ({ "[data-entry-day]": day, "[data-entry-now]": now })[selector] ?? null,
    };
  };
  const ended = entry(serverTime - 2 * 60 * 60 * 1000, serverTime - 60 * 60 * 1000, false);
  const inProgress = entry(serverTime - 30 * 60 * 1000, serverTime + 30 * 60 * 1000, true);
  const empty = { hidden: true };
  const list = {
    dataset: { entries: "America/Chicago", entriesLookAhead: "7", entriesShown: "1" },
    querySelectorAll: (selector: string) => selector === "[data-entry]" ? [ended, inProgress] : [],
    closest: (selector: string) => selector === "[data-widget]" ? { querySelector: (inner: string) => inner === "[data-entries-empty]" ? empty : null } : null,
  };
  const { timers } = openLiveWallPage(wallScript, {
    elements: {
      "[data-refreshed-at]": { dataset: { refreshedAt: String(serverTime) } },
      body: { querySelectorAll: (selector: string) => selector === "[data-entries]" ? [list] : [] },
    },
    clock: { now: serverTime - 5 * 60 * 60 * 1000 },
  });

  assert.deepEqual({ ended: ended.hidden, inProgress: inProgress.hidden, now: inProgress.now.hidden, empty: empty.hidden },
    { ended: true, inProgress: false, now: false, empty: true });
  assert.ok(timers.some(({ delay }) => delay === 60 * 1000), "Expected the entries to be decided again when the next minute begins");
});

test("on a page with the agenda, the wall script shows today's entries the server's clock gives and says in the last line how many more remain", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);

  // Noon on June 10 in Chicago by the server's clock: the first entry ended at 11:00 AM, the agenda shows one entry,
  // and of the two of today's that have not ended, one more remains. Tomorrow's is not today's.
  const serverTime = Date.UTC(2027, 5, 10, 17);
  const hour = 60 * 60 * 1000;
  const entry = (startsAt: number, endsAt: number, date: string, hidden: boolean) => {
    const now = { hidden: true };
    return {
      hidden, now,
      dataset: { entryStartsAt: String(startsAt), entryEndsAt: String(endsAt), entryDate: date },
      querySelector: (selector: string) => ({ "[data-entry-now]": now })[selector] ?? null,
    };
  };
  const ended = entry(serverTime - 2 * hour, serverTime - hour, "2027-06-10", false);
  const inProgress = entry(serverTime - hour / 2, serverTime + hour / 2, "2027-06-10", true);
  const later = entry(serverTime + hour, serverTime + 2 * hour, "2027-06-10", true);
  const tomorrow = entry(serverTime + 24 * hour, serverTime + 25 * hour, "2027-06-11", true);
  const empty = { hidden: true };
  const more = { hidden: true, textContent: "0 more today" };
  const widget = { querySelector: (inner: string) => ({ "[data-entries-empty]": empty, "[data-entries-more]": more })[inner] ?? null };
  const list = {
    dataset: { entries: "America/Chicago", entriesShown: "1" },
    querySelectorAll: (selector: string) => selector === "[data-entry]" ? [ended, inProgress, later, tomorrow] : [],
    closest: (selector: string) => selector === "[data-widget]" ? widget : null,
  };
  openLiveWallPage(wallScript, {
    elements: {
      "[data-refreshed-at]": { dataset: { refreshedAt: String(serverTime) } },
      body: { querySelectorAll: (selector: string) => selector === "[data-entries]" ? [list] : [] },
    },
    clock: { now: serverTime - 5 * hour },
  });

  assert.deepEqual({
    shown: [ended, inProgress, later, tomorrow].map(({ hidden }) => !hidden), now: inProgress.now.hidden, empty: empty.hidden, more,
  }, { shown: [false, true, false, false], now: false, empty: true, more: { hidden: false, textContent: "1 more today" } });
});

test("the disconnected calendar page's script reads from its address whether it answers a one-press post: it says that the change may not have been saved where one was posted, and not in place of the opened confirmation that removes the checked items, whose address names the list (#413)", async (t) => {
  const { disconnectedPage } = await servedToWallDisplay(t);
  const [script] = inlineScripts(disconnectedPage);
  const unreachable = "The local server is unreachable.";
  for (const [pathname, search, message] of [
    ["/wall/lists/items/check", "", unreachable + " The change may not have been saved."],
    ["/wall/chores/completion", "", unreachable + " The change may not have been saved."],
    ["/wall/lists/remove-checked", "", unreachable + " The change may not have been saved."],
    ["/wall/lists/remove-checked", "?view=week", unreachable + " The change may not have been saved."],
    ["/wall/lists/remove-checked", "?list=groceries", unreachable],
    ["/wall/calendar", "?disconnected=1", unreachable],
  ]) {
    const { element } = openDisconnectedPage(script, { now: noon }, new Map(), search, undefined, undefined, pathname);
    await settled();
    assert.equal(element("[data-connection-message]").textContent, message, pathname + search);
  }
});
