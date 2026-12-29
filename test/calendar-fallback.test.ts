// A calendar view says that its calendar is not shown when the wall script did not get as far as showing it (#468): the
// fallback as the page is served with it, on a stand-in for the browser. The Firefox suite has it with the wall script.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { longestDeparture } from "../src/browser/wall-connection-timing.ts";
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
    "[data-calendar-not-shown]": { content: { toString: () => "the message", querySelector: () => ({ textContent: "Calendar not shown" }) } },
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
    document, setTimeout: (action: () => void, delay: number) => { timers.push({ action, delay }); },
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

test("the policy of a calendar view's page names each of its inline scripts by hash, and allows no other inline script but the one of an event form", async (t) => {
  const { page, policy } = await calendarPage(t, views.week);
  const own = Array.from(page.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g), ([, text]) => text);
  assert.equal(own.length, 3);
  const hashes = [...own, formFallbackScript].map((script) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`);
  const sources = /(?:^|; )script-src ([^;]*)/.exec(policy)?.[1].split(" ") ?? [];
  assert.deepEqual(sources.sort(), ["'self'", ...hashes].sort());
});
