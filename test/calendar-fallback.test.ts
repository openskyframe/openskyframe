// A calendar view says that its calendar is not shown when the wall script did not get as far as showing it (#468): the
// fallback as the page is served with it, on a stand-in for the browser. The Firefox suite has it with the wall script.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { calendarRetryAnswerTimeout, calendarRetryInterval, longestDeparture, longestPress } from "../src/browser/wall-connection-timing.ts";
import { formFallbackScript } from "../src/wall-view.ts";
import { seriesHousehold } from "./series-fixture.ts";

const views = {
  month: "/wall/calendar?month=2027-06",
  week: "/wall/calendar?view=week&date=2027-06-09",
  day: "/wall/calendar?view=day&date=2027-06-09",
  agenda: "/wall/calendar?view=agenda&date=2027-06-09",
};

async function calendarPage(t: TestContext, address: string) {
  const { send, wall } = await seriesHousehold(t);
  const response = await send(address, wall);
  assert.equal(response.status, 200);
  const page = await response.text();
  return {
    page, policy: response.headers.get("Content-Security-Policy") ?? "",
    message: page.match(/<template data-calendar-not-shown>([\s\S]*?)<\/template>/)?.[1] ?? "",
    fallback: page.match(/<script data-calendar-fallback>([\s\S]*?)<\/script>/)?.[1] ?? "",
  };
}

/** Runs the fallback on a page with one region, whose centre is hidden, shown already or, cut short, not there. */
function readPage(fallback: string, { centre, wallScriptUndertook = false, leavesAfter }: {
  centre: "hidden" | "shown" | "missing"; wallScriptUndertook?: boolean;
  /** The browser starts to leave the page while it is still arriving, and has not left it after this long. */
  leavesAfter?: number;
}) {
  const element = (holds: string, hidden = false) => ({
    holds, hidden, id: "", tabIndex: 0, removed: false, remove() { this.removed = true; }, replaceChildren(...nodes: unknown[]) { this.holds = nodes.join(); },
  });
  const main = element("the calendar", centre === "hidden");
  const region = element("a widget");
  const appended: ReturnType<typeof element>[] = [];
  const elements: Record<string, object | undefined> = {
    "[data-calendar-fallback]": wallScriptUndertook ? undefined : {},
    "[data-calendar-not-shown]": { content: { toString: () => "the message", querySelector: (selector: string) => selector === "h1" ? { textContent: "Calendar not shown" } : null } },
    main: centre === "missing" ? undefined : main,
  };
  let pageRead = (): void => assert.fail("the fallback waits for the page to be read");
  const document = {
    title: "June 2027 · OpenSkyframe", body: { append: (added: ReturnType<typeof element>) => { appended.push(added); } },
    createElement: () => element("nothing", true),
    querySelector: (selector: string) => elements[selector] ?? null,
    querySelectorAll: (selector: string) => selector === "body > [data-region]" ? [region] : [],
    addEventListener(type: string, listener: () => void) { if (type === "DOMContentLoaded") pageRead = listener; },
  };
  let aboutToLeave = (): void => undefined;
  const timers: { action: () => void; delay: number }[] = [];
  runInNewContext(fallback, {
    document, history: { state: null }, setTimeout: (action: () => void, delay: number) => { timers.push({ action, delay }); },
    addEventListener(type: string, listener: () => void) { if (type === "beforeunload") aboutToLeave = listener; },
  });
  assert.deepEqual([main.holds, main.hidden, region.removed], ["the calendar", centre === "hidden", false], "nothing changes before the page is read");
  // Firefox ends such a page there and then, and says that it has read it.
  if (leavesAfter !== undefined) aboutToLeave();
  pageRead();
  for (const { action, delay } of timers) if (delay <= (leavesAfter ?? 0)) action();
  const shown = centre === "missing" ? appended[0] : main;
  // The skip link leads to the centre by its id, and gives it focus.
  if (centre === "missing" && shown) assert.deepEqual([shown.id, shown.tabIndex], ["centre", -1]);
  return { shows: shown?.hidden === false ? shown.holds : "nothing", regionThere: !region.removed, title: document.title };
}

/**
 * A page on which the fallback says that the calendar is not shown, on a clock that the test moves. Its address carries a
 * receipt, which that of its button does not. `state` is what the browser keeps for the page as it is opened.
 */
function failedPage(fallback: string, { state = null, centreHidden = true }: { state?: unknown; centreHidden?: boolean } = {}) {
  const button = "https://192.0.2.1/wall/calendar?month=2027-06";
  const listeners: Record<string, (() => void)[]> = {};
  const listen = (type: string, listener: () => void) => { (listeners[type] ??= []).push(listener); };
  const tell = (type: string) => { for (const listener of listeners[type] ?? []) listener(); };
  let now = 0;
  let timers: { action: () => void; at: number }[] = [];
  const status = { announced: true, removeAttribute(name: string) { if (name === "role") this.announced = false; } };
  const parts: Record<string, object> = { h1: { textContent: "Calendar not shown" }, a: { href: button }, "[role=status]": status };
  let drawn = 0;
  const main = { hidden: centreHidden, replaceChildren() { drawn += 1; } };
  const elements: Record<string, object> = {
    "[data-calendar-fallback]": {}, "[data-calendar-not-shown]": { content: { querySelector: (selector: string) => parts[selector] ?? null } }, main,
  };
  const history = { state, address: button + "&saved=0123", replaceState(next: unknown, _title: string, address?: string) { this.state = next; if (address) this.address = address; } };
  const requests: { url: string; options: { cache: string; redirect: string; signal: unknown }; reply(status: number, type?: string): void; fail(): void }[] = [];
  const opened: { address: string; state: unknown }[] = [];
  runInNewContext(fallback, {
    history, addEventListener: listen,
    document: { title: "", addEventListener: listen, querySelector: (selector: string) => elements[selector] ?? null, querySelectorAll: () => [] },
    location: { reload() { opened.push({ address: history.address, state: history.state }); } },
    AbortSignal: { timeout: (delay: number) => delay },
    setTimeout(action: () => void, delay: number) { timers.push({ action, at: now + delay }); },
    fetch: (url: string, options: { cache: string; redirect: string; signal: unknown }) => new Promise((resolve, reject) => {
      requests.push({ url, options, reply: (status, type = "basic") => resolve({ status, type, text: () => Promise.resolve("") }), fail: () => reject(new TypeError("NetworkError")) });
    }),
  });
  tell("DOMContentLoaded");
  return {
    button, history, requests, opened, status, tell,
    drawn: () => drawn,
    async advance(delay: number) {
      const until = now + delay;
      for (;;) {
        const next = timers.filter(({ at }) => at <= until).sort((one, other) => one.at - other.at)[0];
        if (!next) break;
        timers = timers.filter((timer) => timer !== next);
        now = next.at;
        next.action();
        await settled();
      }
      now = until;
    },
  };
}

test("each calendar view is served with a message that its calendar is not shown, inert until it is needed, whose button opens the page's own address again without the receipt it carries", async (t) => {
  for (const [view, address] of Object.entries(views)) {
    const { page, message } = await calendarPage(t, address + "&saved=0123");
    assert.match(message, /<h1>Calendar not shown<\/h1>/, view);
    assert.match(message, /<p class="connection" role="status">This page did not load completely\.<\/p>/, view);
    assert.ok(message.includes(`href="${address.replaceAll("&", "&amp;")}">Open the calendar again</a>`), message);
    assert.ok(page.indexOf("<script data-calendar-fallback>") < page.indexOf("<body"), "the fallback is there before anything of the calendar");
    assert.match(page, /<main id="centre" tabindex="-1" hidden>/, view);
  }
});

test("the fallback puts the message in place of the calendar and its regions once the page is read, also when the page was cut short before its centre, and leaves the page as it is when the wall script undertook to show the calendar or has shown it, or while the browser leaves it", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  const said = { shows: "the message", regionThere: false, title: "Calendar not shown · OpenSkyframe" };
  const title = "June 2027 · OpenSkyframe";
  assert.deepEqual(readPage(fallback, { centre: "hidden" }), said);
  assert.deepEqual(readPage(fallback, { centre: "missing" }), said);
  assert.deepEqual(readPage(fallback, { centre: "hidden", leavesAfter: longestDeparture - 1 }), { shows: "nothing", regionThere: true, title }, "while the browser leaves the page");
  assert.deepEqual(readPage(fallback, { centre: "hidden", leavesAfter: longestDeparture }), said, "when the browser stays after all");
  assert.deepEqual(readPage(fallback, { centre: "hidden", wallScriptUndertook: true }), { shows: "nothing", regionThere: true, title });
  assert.deepEqual(readPage(fallback, { centre: "shown" }), { shows: "the calendar", regionThere: true, title });
});

test("a page that says that the calendar is not shown asks for the address of its button once a minute, and opens it, without the receipt its own address carries, only when the server has answered with a page, whatever page that is", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  for (const { answer, opens } of [
    { answer: [200], opens: true }, { answer: [403], opens: true }, { answer: [0, "opaqueredirect"], opens: true },
    // A server that is starting, or what stands before a server that is not there, would leave a page that never tries again.
    { answer: [500], opens: false }, { answer: [502], opens: false }, { answer: [503], opens: false }, { answer: undefined, opens: false },
  ] as { answer?: [number, string?]; opens: boolean }[]) {
    const page = failedPage(fallback);
    const what = String(answer);
    await page.advance(calendarRetryInterval - 1);
    assert.equal(page.requests.length, 0, what);
    await page.advance(1);
    assert.deepEqual(page.requests.map(({ url, options }) => ({ url, ...options })), [{ url: page.button, cache: "no-store", redirect: "manual", signal: calendarRetryAnswerTimeout }], what);
    assert.deepEqual(page.opened, [], "not before the server answers");
    if (answer) page.requests[0].reply(...answer);
    else page.requests[0].fail();
    await settled();
    assert.deepEqual(page.opened.map(({ address }) => address), opens ? [page.button] : [], what);
    // Nothing on the page changes, and it asks again in a minute.
    assert.equal(page.drawn(), 1, what);
    await page.advance(calendarRetryInterval - 1);
    assert.equal(page.requests.length, 1, what);
    await page.advance(1);
    assert.equal(page.requests.length, 2, what);
  }
});

test("a page that says that the calendar is not shown leaves the household's own press alone: it opens nothing while the browser leaves for another page or a finger has just come down, and tries again a minute later", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  for (const [happened, lasts] of [["beforeunload", longestDeparture], ["pointerdown", longestPress], ["keydown", longestPress]] as const) {
    for (const during of [true, false]) {
      const page = failedPage(fallback);
      await page.advance(calendarRetryInterval - (during ? 0 : 1));
      page.tell(happened);
      await page.advance(during ? 0 : 1);
      page.requests[0].reply(200);
      await settled();
      assert.deepEqual(page.opened, [], `${happened}, during the try: ${during}`);
      assert.ok(lasts < calendarRetryInterval);
      await page.advance(calendarRetryInterval);
      page.requests[1].reply(200);
      await settled();
      assert.equal(page.opened.length, 1, `${happened}: the browser did not leave`);
    }
  }
});

test("only the first page that says that the calendar is not shown tells a screen reader, and not one that the page before it opened by itself", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  const first = failedPage(fallback);
  assert.equal(first.status.announced, true);
  await first.advance(calendarRetryInterval);
  first.requests[0].reply(200);
  await settled();
  const second = failedPage(fallback, { state: first.opened[0].state });
  assert.deepEqual([second.drawn(), second.status.announced], [1, false]);
  // What the page was opened by is not kept for a page that the browser loads again for another reason.
  assert.equal(second.history.state, null);
  await second.advance(calendarRetryInterval);
  second.requests[0].reply(200);
  await settled();
  assert.equal(second.opened.length, 1, "it goes on trying");
});

test("a page whose calendar is on screen never opens itself again because of the fallback", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  const page = failedPage(fallback, { centreHidden: false });
  await page.advance(10 * calendarRetryInterval);
  assert.deepEqual([page.drawn(), page.requests, page.opened], [0, [], []]);
});

test("the policy of a calendar view's page names each of its inline scripts by hash, and allows no other inline script but the one of an event form", async (t) => {
  const { page, policy } = await calendarPage(t, views.week);
  const own = Array.from(page.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g), ([, text]) => text);
  assert.equal(own.length, 3);
  // The wall script has the functions of the fallback too, in one scope with it. A second constant of one name would stop it.
  assert.doesNotMatch(own[1], /^(?:const|let|class)\b/m);
  const hashes = [...own, formFallbackScript].map((script) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`);
  const sources = /(?:^|; )script-src ([^;]*)/.exec(policy)?.[1].split(" ") ?? [];
  assert.deepEqual(sources.sort(), ["'self'", ...hashes].sort());
});
