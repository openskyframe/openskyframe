import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { createContext, runInContext, runInNewContext, Script } from "node:vm";
import { openAdministration } from "../src/administration.ts";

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
  return {
    wallScript: await (await send("/wall/client.js")).text(),
    monthPage: await monthPage.text(),
    worker,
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

function assertJavaScript(text: string, name: string) {
  assert.doesNotThrow(() => new Script(text), `${name} is not valid JavaScript`);
}

test("every script sent to a wall display's browser is valid JavaScript", async (t) => {
  const served = await servedToWallDisplay(t);

  assertJavaScript(served.wallScript, "The wall script route");
  assertJavaScript(served.worker, "The service worker");
  for (const script of inlineScripts(served.monthPage)) assertJavaScript(script, "The month view's script");
  for (const script of inlineScripts(served.disconnectedPage)) assertJavaScript(script, "The disconnected calendar page's script");

  assert.throws(() => assertJavaScript("const snapshotLifetime: number = 1;", "A script with a type annotation left in"),
    /type annotation left in is not valid JavaScript/);
});

/**
 * Runs a served page script the way its page would, on a display with the given storage and clock: on a live wall
 * page that none of the wall's behaviours has a part in, or on the disconnected calendar page.
 */
function openPage(script: string, clock: { now: number }, shows: "live" | "disconnected" = "live", stored = new Map<string, string>()) {
  type Element = Record<string, unknown> & { textContent: string; innerHTML: string; hidden: boolean };
  const elements = new Map<string, Element>();
  const element = (selector: string) => {
    const found = elements.get(selector) ?? {
      textContent: "",
      innerHTML: "",
      hidden: true,
      querySelector: (inner: string) => element(selector + " " + inner),
      querySelectorAll: () => [],
      addEventListener() {},
      replaceChildren() {},
      removeAttribute() {},
    };
    elements.set(selector, found);
    return found;
  };
  const absent = ["[data-paired", "[data-event", "[data-pairing", "[data-clear", "input"];
  if (shows === "live") absent.push("[data-snapshot");
  const page = createContext({
    Date: class extends Date { static now() { return clock.now; } },
    performance: { now: () => 0 },
    document: {
      querySelector: (selector: string) => absent.some((start) => selector.startsWith(start)) ? null : element(selector),
      addEventListener() {},
    },
    location: { search: "", origin },
    navigator: {},
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
    addEventListener() {},
    setTimeout: () => 0,
    clearTimeout() {},
    AbortSignal, URLSearchParams,
    fetch: () => Promise.reject(new TypeError("The server is unreachable")),
  });
  runInContext(script, page);
  return { page, element };
}

const juneSnapshot = {
  version: 1, title: "June 2027", month: "2027-06", calendarHtml: "<table>Dentist</table>",
  refreshedAt: noon + 1_000, expiresAt: noon + 1_000 + day,
};

test("the script served for a live wall page keeps a snapshot and reads it back", async (t) => {
  const { wallScript } = await servedToWallDisplay(t);
  const clock = { now: noon };
  const { page } = openPage(wallScript, clock);
  clock.now = noon + 2_000;

  const kept: boolean = await runInContext(`keepSnapshot(${JSON.stringify(juneSnapshot)}, ${noon + 1_000}, true)`, page);
  const read: string | undefined = runInContext("JSON.stringify(readSnapshot())", page);

  assert.equal(kept, true);
  assert.deepEqual(read === undefined ? undefined : JSON.parse(read), { ...juneSnapshot, requestedAt: noon + 1_000, checkedAt: noon + 2_000 });
});

test("the script of the disconnected calendar page the service worker delivers shows the kept snapshot and records that it looked", async (t) => {
  const [script, ...others] = inlineScripts((await servedToWallDisplay(t)).disconnectedPage);
  assert.deepEqual(others, []);
  const snapshotKey = "openskyframe.disconnectedCalendar";
  const stored = new Map([[snapshotKey, JSON.stringify({ ...juneSnapshot, requestedAt: noon + 1_000, checkedAt: noon + 1_000 })]]);

  const { element } = openPage(script, { now: noon + 2_000 }, "disconnected", stored);
  await settled();

  assert.equal(element("h1").textContent, "June 2027");
  assert.equal(element("[data-connection-message]").textContent, "Disconnected \u00b7 Read-only");
  assert.equal(element("[data-refresh] time").dateTime, new Date(noon + 1_000).toISOString());
  assert.equal(element("[data-snapshot-calendar]").innerHTML, "<table>Dentist</table>");
  assert.equal(element("[data-snapshot-calendar]").hidden, false);
  assert.deepEqual(JSON.parse(stored.get(snapshotKey) ?? "null"), { ...juneSnapshot, requestedAt: noon + 1_000, checkedAt: noon + 2_000 });
  assert.equal(stored.get(snapshotKey + ".disconnected"), String(noon + 2_000));
});
