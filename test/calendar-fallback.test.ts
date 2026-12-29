// A calendar view says that its calendar is not shown when the wall script did not get as far as showing it (#468): the
// fallback as the page is served with it, on a stand-in for the browser. The Firefox suite has it with the wall script.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { runInNewContext, Script } from "node:vm";
import { inMemoryInputs, inMemoryLayer, inMemoryPage, inMemoryScreen, inMemoryScreensaver } from "../src/browser/idle-display-memory.ts";
import { startIdleDisplay } from "../src/browser/idle-display.ts";
import { defaultIdleSettings } from "../src/browser/idle-settings.ts";
import { kioskLink } from "../src/browser/kiosk-link.ts";
import { wallHandoverUrl } from "../src/browser/wall-addresses.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";
import { calendarRetryAnswerTimeout, calendarRetryInterval, longestDeparture } from "../src/browser/wall-connection-timing.ts";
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
    send, page, policy: response.headers.get("Content-Security-Policy") ?? "",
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

const aCalendar = '<div class="calendar" data-paired-calendar="2027-06"></div>';

/**
 * A page on which the fallback says that the calendar is not shown, on a clock that the test moves. Its address carries a
 * receipt, which that of its button does not. `state` is what the browser keeps for the page as it is opened,
 * and `session` what it keeps for the window. `covered` is whether the idle display has something laid over the page.
 */
function failedPage(fallback: string, { state = null, centreHidden = true, session = inMemoryStorage(), displayTime = () => 0, covered = () => false, hidden = () => false }: {
  state?: unknown; centreHidden?: boolean; session?: Pick<ReturnType<typeof inMemoryStorage>, "getItem" | "setItem" | "removeItem">; displayTime?: () => number; covered?: () => boolean; hidden?: () => boolean;
} = {}) {
  const button = "https://192.0.2.1/wall/calendar?month=2027-06";
  const listeners: Record<string, (() => void)[]> = {};
  const listen = (type: string, listener: () => void) => { (listeners[type] ??= []).push(listener); };
  const tell = (type: string) => { for (const listener of listeners[type] ?? []) listener(); };
  let bodyChanged = (): void => undefined;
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
  const requests: { url: string; options: { cache: string; redirect: string; signal: unknown }; reply(status?: number, text?: string): void; fail(): void }[] = [];
  const opened: { address: string; state: unknown }[] = [];
  runInNewContext(fallback, {
    history, addEventListener: listen, sessionStorage: session, Date: { now: displayTime },
    document: {
      title: "", get hidden() { return hidden(); }, body: {}, addEventListener: listen, querySelectorAll: () => [],
      querySelector: (selector: string) => selector === ".idle-layer" ? covered() ? {} : null : elements[selector] ?? null,
    },
    location: { reload() { opened.push({ address: history.address, state: history.state }); } },
    AbortSignal: { timeout: (delay: number) => delay },
    MutationObserver: class { constructor(listener: () => void) { bodyChanged = listener; } observe() {} },
    setTimeout(action: () => void, delay: number) { timers.push({ action, at: now + delay }); },
    fetch: (url: string, options: { cache: string; redirect: string; signal: unknown }) => new Promise((resolve, reject) => {
      requests.push({ url, options, reply: (status = 200, text = aCalendar) => resolve({ status, text: () => Promise.resolve(text) }), fail: () => reject(new TypeError("NetworkError")) });
    }),
  });
  tell("DOMContentLoaded");
  return {
    button, history, requests, opened, status, tell,
    /** The idle display has laid something over the page or taken it away. */
    coverChanged: () => bodyChanged(),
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

test("a page that says that the calendar is not shown asks for the address of its button once a minute, and opens it, without the receipt its own address carries, only when the server has answered with a calendar or with a page for a display without access", async (t) => {
  const { fallback, send } = await calendarPage(t, views.month);
  const refused = await send(views.month);
  assert.equal(refused.status, 403);
  for (const { answer, opens } of [
    { answer: [200, aCalendar], opens: true },
    // A display whose pairing was revoked is led to a page that has this, which every page for a display without access has.
    { answer: [200, "<p data-clear-calendar-snapshot>"], opens: true },
    // One with no pairing, or that waits for approval, is refused with such a page.
    { answer: [403, await refused.text()], opens: true },
    { answer: [403, "Forbidden"], opens: false }, { answer: [403, aCalendar], opens: false }, { answer: [404, "<p data-clear-calendar-snapshot>"], opens: false },
    // A server that is starting, or what stands before a server that is not there, would leave a page that never tries again.
    { answer: [500, aCalendar], opens: false }, { answer: [502, "Bad gateway"], opens: false }, { answer: [404, "Not found"], opens: false },
    { answer: [429, "Too many requests"], opens: false }, { answer: [200, "<h1>Sign in to the network</h1>"], opens: false }, { answer: undefined, opens: false },
  ] as { answer?: [number, string?]; opens: boolean }[]) {
    const page = failedPage(fallback);
    const what = String(answer);
    await page.advance(calendarRetryInterval - 1);
    assert.equal(page.requests.length, 0, what);
    await page.advance(1);
    assert.deepEqual(page.requests.map(({ url, options }) => ({ url, ...options })), [{ url: page.button, cache: "no-store", redirect: "follow", signal: calendarRetryAnswerTimeout }], what);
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

test("a page that says that the calendar is not shown leaves the household's own press alone: it opens nothing while the browser leaves for another page or a finger or a key has come down in the last half minute, and tries again a minute later", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  assert.ok(longestDeparture < calendarRetryInterval);
  for (const happened of ["beforeunload", "pointerdown", "keydown"]) {
    for (const during of [true, false]) {
      const page = failedPage(fallback);
      await page.advance(calendarRetryInterval - (during ? 0 : longestDeparture - 1));
      page.tell(happened);
      await page.advance(during ? 0 : longestDeparture - 1);
      // A press before the try has the server not asked at all.
      assert.equal(page.requests.length, during ? 1 : 0, happened);
      page.requests[0]?.reply();
      await settled();
      assert.deepEqual(page.opened, [], `${happened}, during the try: ${during}`);
      await page.advance(calendarRetryInterval);
      page.requests.at(-1)?.reply();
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
  first.requests[0].reply();
  await settled();
  const second = failedPage(fallback, { state: first.opened[0].state });
  assert.deepEqual([second.drawn(), second.status.announced], [1, false]);
  // What the page was opened by is not kept for a page that the browser loads again for another reason.
  assert.equal(second.history.state, null);
  await second.advance(calendarRetryInterval);
  second.requests[0].reply();
  await settled();
  assert.equal(second.opened.length, 1, "it goes on trying");
});

/**
 * A wall display whose calendar page says that the calendar is not shown while its idle module runs, as it does when the
 * browser refuses the lock. It is opened by a person, and whatever comes after it by the page before.
 */
function failingDisplay(fallback: string) {
  const [clock, storage, session] = [inMemoryClock(Date.UTC(2027, 5, 10, 17)), inMemoryStorage(), inMemoryStorage()];
  let repaired = false;
  const open = (state: unknown = null) => {
    const layer = inMemoryLayer();
    const inputs = inMemoryInputs();
    const page = repaired ? undefined : failedPage(fallback, { state, session, displayTime: () => clock.now(), covered: () => layer.over() !== "nothing" });
    startIdleDisplay({ clock, storage, session, inputs, layer, screensaver: inMemoryScreensaver(), page: inMemoryPage(repaired ? {} : { calendar: "none" }) });
    return { layer, inputs, page };
  };
  let shown = open();
  let loads = 0;
  return {
    sees: () => shown.layer.over(), says: () => shown.page !== undefined, loads: () => loads,
    repair() { repaired = true; },
    /** A touch that is over, and what comes within the second after it. A display that is not dark has the page told of it. */
    async tap({ answered = true } = {}) {
      const finger = shown.inputs.press();
      if (finger.reachedPage()) shown.page?.tell("pointerdown");
      finger.lift();
      shown.page?.coverChanged();
      clock.advance(1_000);
      shown.page?.coverChanged();
      await settled();
      if (answered) await this.answer();
    },
    /** The server answers what the page has asked last. */
    async answer() {
      shown.page?.requests.at(-1)?.reply();
      await settled();
      const next = shown.page?.opened[0];
      if (!next) return;
      loads++;
      shown = open(next.state);
    },
    async wait(minutes: number) {
      for (let minute = 0; minute < minutes; minute++) {
        clock.advance(60_000);
        shown.page?.coverChanged();
        await shown.page?.advance(60_000);
        await this.answer();
      }
    },
  };
}

test("a page that opens itself again each minute does not count as a touch: the display goes dark six hours after the last one, and nothing is loaded while it is dark", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  const display = failingDisplay(fallback);
  await display.wait(359);
  assert.deepEqual([display.sees(), display.loads()], ["nothing", 359]);
  await display.wait(1);
  assert.equal(display.sees(), "black");
  await display.wait(120);
  assert.deepEqual([display.sees(), display.loads()], ["black", 359]);
  // Touched, it is awake, tries at once and goes on trying.
  await display.tap();
  assert.deepEqual([display.sees(), display.says(), display.loads()], ["nothing", true, 360]);
  await display.wait(2);
  assert.deepEqual([display.sees(), display.says(), display.loads()], ["nothing", true, 362]);
});

test("a calendar that comes back by itself does not count as a touch either, and does not light a dark display", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  const idle = failingDisplay(fallback);
  await idle.wait(100);
  idle.repair();
  await idle.wait(1);
  assert.deepEqual([idle.says(), idle.sees()], [false, "picture"], "as untouched as it was");
  await idle.wait(259);
  assert.equal(idle.sees(), "black");

  const dark = failingDisplay(fallback);
  await dark.wait(365);
  dark.repair();
  await dark.wait(120);
  assert.deepEqual([dark.says(), dark.sees()], [true, "black"]);
  // The touch that wakes it has the calendar shown at once.
  await dark.tap();
  assert.deepEqual([dark.says(), dark.sees()], [false, "nothing"]);
});

test("a press right after the touch that wakes a dark display is left alone by the try that this touch began, and a touch of a display that is lit begins none", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  const display = failingDisplay(fallback);
  await display.wait(365);
  const before = display.loads();
  await display.tap({ answered: false });
  // The second finds the page awake, and the answer to the try comes after it.
  await display.tap();
  assert.deepEqual([display.loads(), display.says()], [before, true]);

  const lit = failingDisplay(fallback);
  await lit.wait(5);
  await lit.tap();
  assert.equal(lit.loads(), 5);
});

test("in the kiosk, where dark powers the screen off and so hides the page, the calendar comes back behind the screen, which is told of nothing but dark", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  const [clock, storage, session] = [inMemoryClock(Date.UTC(2027, 5, 10, 17)), inMemoryStorage(), inMemoryStorage()];
  const told: string[] = [];
  let [off, repaired, loads] = [false, false, 0];
  const open = (state: unknown = null) => {
    const [layer, screen, idle] = [inMemoryLayer(), inMemoryScreen(), inMemoryPage(repaired ? {} : { calendar: "none" })];
    if (off) idle.hide();
    const page = repaired ? undefined : failedPage(fallback, { state, session, hidden: () => off, displayTime: () => clock.now(), covered: () => layer.over() !== "nothing" });
    startIdleDisplay({ clock, storage, session, inputs: inMemoryInputs(), layer, screensaver: inMemoryScreensaver(), page: idle, screen });
    return { screen, idle, page };
  };
  let shown = open();
  const wait = async (minutes: number) => {
    for (let minute = 0; minute < minutes; minute++) {
      clock.advance(60_000);
      shown.page?.coverChanged();
      const words = shown.screen.told.splice(0);
      told.push(...words);
      if (words.includes("dark")) {
        off = true;
        shown.idle.hide();
        shown.page?.coverChanged();
      }
      await shown.page?.advance(60_000);
      shown.page?.requests.at(-1)?.reply();
      await settled();
      const next = shown.page?.opened[0];
      if (!next) continue;
      loads++;
      shown = open(next.state);
    }
  };
  await wait(365);
  assert.equal(off, true);
  const before = loads;
  await wait(5);
  assert.equal(loads, before + 5, "it goes on behind the screen");
  repaired = true;
  await wait(1);
  assert.equal(shown.page, undefined, "the calendar is there before anybody touches the display");
  await wait(400);
  assert.deepEqual([...told, ...shown.screen.told], ["dark"]);
});

test("pages that open themselves again each minute through the night tell the kiosk session of dark once as the night begins, two minutes after a touch, and of awake once as it ends, and else that they are alive", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  const minute = 60_000;
  const [evening, morning] = [Date.parse("2027-06-10T21:30:00-05:00"), Date.parse("2027-06-11T06:00:00-05:00")];
  const settings = { ...defaultIdleSettings, nightHours: { from: "22:00", to: "06:00", timezone: "America/Chicago" } };
  const touchedAt = evening + 5 * 60 * minute;
  const [display, storage, session] = [inMemoryClock(evening), inMemoryStorage(), inMemoryStorage()];
  const said: { kind: string; at: number }[] = [];
  // A power-off hides the window first, and so the page, whether the screen then loses its power or a try has to be made again.
  let [hidden, loads] = [false, 0];
  /** Ends what the page before waits for, as the browser does with one that another takes the place of. */
  let leave = () => {};
  const open = (state: unknown = null) => {
    const stops: (() => void)[] = [];
    leave = () => { for (const stop of stops) stop(); };
    const clock: Pick<typeof display, "now" | "wait"> = {
      now: () => display.now(),
      wait(time, ended) {
        const stop = display.wait(time, ended);
        stops.push(stop);
        return stop;
      },
    };
    const [layer, idle] = [inMemoryLayer(), inMemoryPage({ calendar: "none" })];
    idle.follow(display, 0);
    idle.setIdleSettings(settings);
    if (hidden) idle.hide();
    const page = failedPage(fallback, { state, session, hidden: () => hidden, displayTime: () => clock.now(), covered: () => layer.over() !== "nothing" });
    const screen = kioskLink({
      fragment: new URL(wallHandoverUrl("https://192.0.2.1")).hash, storage, session, clock, paired: true, idleSettings: () => settings,
      async post({ kind }) { said.push({ kind, at: clock.now() }); return true; },
    });
    startIdleDisplay({ clock, storage, session, inputs: inMemoryInputs(), layer, screensaver: inMemoryScreensaver(), page: idle, screen });
    return { idle, page };
  };
  let shown = open();
  const turn = (hide: boolean) => {
    if (hidden === hide) return;
    hidden = hide;
    if (hide) shown.idle.hide();
    else shown.idle.show();
  };
  while (display.now() < morning + 10 * minute) {
    if (display.now() === touchedAt) turn(false);
    const before = said.length;
    display.advance(minute);
    await settled();
    const word = said.slice(before).filter(({ kind }) => kind !== "heartbeat").at(-1)?.kind;
    if (word) turn(word === "dark");
    shown.page.coverChanged();
    await shown.page.advance(minute);
    shown.page.requests.at(-1)?.reply();
    await settled();
    const next = shown.page.opened[0];
    if (!next) continue;
    loads++;
    leave();
    shown = open(next.state);
    await settled();
  }
  assert.ok(loads > 450, `${loads} pages`);
  assert.deepEqual(said.filter(({ kind }) => kind !== "heartbeat").map(({ kind, at }) => `${kind} ${new Date(at).toISOString()}`), [
    { kind: "dark", at: evening + 30 * minute }, { kind: "dark", at: touchedAt + 2 * minute }, { kind: "awake", at: morning },
  ].map(({ kind, at }) => `${kind} ${new Date(at).toISOString()}`));
});

test("a page that opens itself again while it is hidden leaves no mark, as the wall display's other pages leave none", async (t) => {
  const { fallback } = await calendarPage(t, views.month);
  for (const hidden of [true, false]) {
    const session = inMemoryStorage();
    const page = failedPage(fallback, { session, hidden: () => hidden, displayTime: () => 5 });
    await page.advance(calendarRetryInterval);
    page.requests[0].reply();
    await settled();
    assert.equal(page.opened.length, 1);
    assert.equal(session.getItem("openskyframe.wall.replacedAt"), hidden ? null : "5");
  }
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
  // The wall script has the functions and constants of the fallback too. A second constant of one name in one scope would stop it.
  assert.doesNotThrow(() => new Script(own[1] + "\n" + own[2]));
  const hashes = [...own, formFallbackScript].map((script) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`);
  const sources = /(?:^|; )script-src ([^;]*)/.exec(policy)?.[1].split(" ") ?? [];
  assert.deepEqual(sources.sort(), ["'self'", ...hashes].sort());
});
