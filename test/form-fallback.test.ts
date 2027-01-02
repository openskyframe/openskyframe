// An event form shows itself when the wall script did not get as far as showing it (#417): the two scripts of the page
// as it is served, run in its order on a stand-in for the browser. The Firefox suite has the same in a browser.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { longestDeparture } from "../src/browser/wall-connection-timing.ts";
import { stylesheetFirst } from "../src/page-shell.ts";
import { calendarFallbackScript } from "../src/wall-view.ts";
import { lesson, seriesHousehold } from "./series-fixture.ts";

const disconnectedKey = "openskyframe.disconnectedCalendar.disconnected";

function inlineScripts(page: string) {
  return Array.from(page.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g), ([, text]) => text);
}

async function deletionScripts(t: TestContext) {
  const { open, addresses } = await seriesHousehold(t);
  const { page } = await open(addresses(lesson, "2027-06-14").seriesDeletion);
  const scripts = inlineScripts(page);
  // The first is the one in the head that waits for the stylesheet.
  assert.equal(scripts.length, 3);
  assert.ok(page.indexOf("<script data-form-fallback>") < page.indexOf('data-event-mutation="'), "the fallback is there before the form");
  return { fallback: scripts[1], wallScript: scripts[2] };
}

/**
 * The page of an event form in a browser whose display is marked disconnected. The lock under which the snapshot is
 * cleared is given to the page when the test says so.
 */
function openFormPage({ wholeForm = true, looksFor = (_selector: string): void => undefined, serviceWorker = (): undefined => undefined } = {}) {
  const stored = new Map([[disconnectedKey, "1"]]);
  const requests: string[] = [];
  const waiting: (() => void)[] = [];
  const listeners: { type: string; listener: () => void }[] = [];
  const timers: { action: () => void; delay: number }[] = [];
  const element = (more = {}) => ({
    hidden: true, textContent: "", dataset: {}, elements: {}, querySelector: () => null, querySelectorAll: () => [], closest: () => null,
    hasAttribute: () => false, getAttribute: () => null, addEventListener() {}, ...more,
  });
  const form = element({
    dataset: { eventMutation: "Deleting" }, querySelector: (selector: string) => selector === '[type="submit"]' ? element() : null,
    submit() { requests.push("submit"); }, requestSubmit() { requests.push("submit"); },
  });
  const [status, statusText, returnLink] = [element(), element({ hidden: false }), element()];
  const elements: Record<string, object | undefined> = {
    "[data-form-fallback]": { remove() { delete elements["[data-form-fallback]"]; } },
    "form[data-event-mutation]": form, "[data-event-mutation]": form,
    "[data-mutation-error]": element(), "[data-mutation-status]": status, "[data-mutation-status] span": statusText, "[data-return-to-calendar]": returnLink,
    ...(wholeForm ? { "[data-calendar-behind]": element() } : {}),
  };
  const listen = (type: string, listener: () => void) => { listeners.push({ type, listener }); };
  const kept = {
    getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
  };
  const window: Record<string, unknown> = {
    Date, performance: { now: () => 0 }, AbortSignal, URLSearchParams, scrollY: 0, scrollTo() {}, innerHeight: 1080,
    document: {
      hidden: false, title: "", documentElement: { dataset: {} }, addEventListener: listen, querySelectorAll: () => [],
      querySelector(selector: string) { looksFor(selector); return elements[selector] ?? null; },
    },
    location: { pathname: "/wall/events/delete", search: "", hash: "", origin: "https://192.0.2.1", replace() {}, reload() {} },
    navigator: {
      get serviceWorker() { return serviceWorker(); },
      locks: { request: (_name: string, action: () => unknown) => new Promise((resolve) => { waiting.push(() => resolve(action())); }) },
    },
    localStorage: kept, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener: listen, setTimeout(action: () => void, delay: number) { timers.push({ action, delay }); }, clearTimeout() {},
    fetch(url: string) { requests.push(url); return new Promise(() => undefined); },
  };
  window.window = window;
  const context = createContext(window);
  return {
    form, status, statusText, returnLink, requests,
    isMarked: () => stored.has(disconnectedKey),
    /** Runs a script of the page, and returns what it threw. */
    run(script: string) {
      try { runInContext(script, context); } catch (error) { return (error as Error).message; }
      return undefined;
    },
    /** The browser has read the page to its end. */
    pageRead() { for (const { type, listener } of listeners) if (type === "DOMContentLoaded") listener(); },
    /** The browser starts to leave the page while it is still arriving: it ends the page and says that it has read it. */
    startLeaving() {
      for (const { type, listener } of listeners) if (type === "beforeunload") listener();
      this.pageRead();
    },
    /** The browser has not left the page after this long. */
    stillThereAfter(delay: number) { for (const timer of timers) if (timer.delay <= delay) timer.action(); },
    /** The page is given its turn to clear the snapshot. */
    async giveLock() { for (const go of waiting.splice(0)) go(); await settled(); },
    /** The browser puts the page away and brings it back from its back-forward cache. */
    returnTo() { for (const { type, listener } of listeners) if (type === "pageshow") (listener as (event: object) => void)({ persisted: true }); },
  };
}

test("an event form is shown once the page is read when the wall script threw before it undertook to show the form, wherever it threw, and nothing is sent", async (t) => {
  const { fallback, wallScript } = await deletionScripts(t);
  const thrown = () => { throw new Error("made to throw"); };
  const places = {
    "in the page's behaviours": openFormPage({ looksFor: (selector) => { if (selector === "[data-refreshed-at]") thrown(); } }),
    "in the browser adapter": openFormPage({ looksFor: (selector) => { if (selector === "[data-event-details]") thrown(); } }),
    "in the connection module": openFormPage({ serviceWorker: thrown }),
  };
  for (const [place, page] of Object.entries(places)) {
    assert.equal(page.run(fallback), undefined, place);
    assert.equal(page.run(wallScript), "made to throw", place);
    assert.equal(page.form.hidden, true, place);
    page.pageRead();
    await settled();
    assert.equal(page.form.hidden, false, place);
    assert.equal(page.status.hidden, true, place);
    page.returnTo();
    assert.deepEqual([page.form.hidden, page.requests], [false, []], place);
  }
});

test("an event form whose wall script never ran is shown once the page is read when all of the form arrived, and otherwise the way back to the calendar is", async (t) => {
  const { fallback, wallScript } = await deletionScripts(t);
  // A browser runs no part of a script whose end did not arrive.
  assert.doesNotMatch(wallScript, /<\/script/);
  const whole = openFormPage();
  whole.run(fallback);
  assert.equal(whole.form.hidden, true);
  whole.pageRead();
  assert.deepEqual([whole.form.hidden, whole.status.hidden], [false, true]);

  const inPart = openFormPage({ wholeForm: false });
  inPart.run(fallback);
  inPart.pageRead();
  assert.deepEqual([inPart.form.hidden, inPart.status.hidden, inPart.returnLink.hidden], [true, false, false]);
  assert.equal(inPart.statusText.textContent, "This page did not load completely.");
  assert.deepEqual([whole.requests, inPart.requests], [[], []]);
});

test("an event form's page shows nothing new while the browser leaves it before all of it arrived, and shows what it has when the browser stays after all", async (t) => {
  const { fallback } = await deletionScripts(t);
  for (const { wholeForm, shown } of [{ wholeForm: true, shown: [false, true] }, { wholeForm: false, shown: [true, false] }]) {
    const page = openFormPage({ wholeForm });
    page.run(fallback);
    page.startLeaving();
    page.stillThereAfter(longestDeparture - 1);
    assert.deepEqual([page.form.hidden, page.status.hidden], [true, true], `whole form: ${wholeForm}, while the browser leaves the page`);
    page.stillThereAfter(longestDeparture);
    assert.deepEqual([page.form.hidden, page.status.hidden], shown, `whole form: ${wholeForm}, when the browser stays`);
    assert.deepEqual(page.requests, []);
  }
});

test("an event form whose wall script runs is shown only once the snapshot is cleared, however long after the page is read, and the fallback does nothing", async (t) => {
  const { fallback, wallScript } = await deletionScripts(t);
  const page = openFormPage();
  assert.equal(page.run(fallback), undefined);
  assert.equal(page.run(wallScript), undefined);
  page.pageRead();
  await settled();
  assert.deepEqual([page.form.hidden, page.isMarked()], [true, true]);
  await page.giveLock();
  assert.deepEqual([page.form.hidden, page.isMarked()], [false, false]);
  assert.deepEqual([page.status.hidden, page.requests], [true, []]);
});

test("the policy of an event form's page names its three inline scripts by hash, and allows no other inline script but the fallback in the head of a calendar view", async (t) => {
  const { send, wall, addresses } = await seriesHousehold(t);
  const response = await send(addresses(lesson, "2027-06-14").seriesDeletion, wall);
  const own = inlineScripts(await response.text());
  assert.equal(own.length, 3);
  assert.equal(own[0], stylesheetFirst);
  // Every wall page has the same policy. A calendar view waits for its stylesheet with the first of these too, and
  // says with a script of its own that its calendar is not shown.
  const hashes = [...own, calendarFallbackScript].map((script) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`);
  const sources = /(?:^|; )script-src ([^;]*)/.exec(response.headers.get("Content-Security-Policy") ?? "")?.[1].split(" ") ?? [];
  assert.deepEqual(sources.sort(), ["'self'", ...hashes].sort());
});
