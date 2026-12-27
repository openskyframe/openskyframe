import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { openAdministration } from "../src/administration.ts";
import { stylesheet } from "../src/stylesheet.ts";

const origin = "https://192.168.50.20:8443";
const wallPages = [
  "/", "/wall", "/wall/calendar", "/wall/events/new", "/wall/events/view", "/wall/events/edit", "/wall/events/delete",
  "/wall/lists", "/wall/lists/view", "/wall/lists/rename", "/wall/lists/items/edit", "/wall/lists/remove-checked",
  "/wall/meals", "/wall/meals/slot", "/wall/chores",
];
/**
 * Where the one-press controls of a list's page and the confirmation that removes the checked items post their
 * forms, and where the chores page's Complete and Undo, a calendar view's meal overlay switch and the navigation bar's
 * calendar-only switch post theirs (owner's ruling on spec #81's flow-down into spec #85).
 */
const onePressPosts = [
  "/wall/lists/items/check", "/wall/lists/items/uncheck", "/wall/lists/items/move-up", "/wall/lists/items/move-down",
  "/wall/lists/items/remove", "/wall/lists/remove-checked", "/wall/chores/completion", "/wall/meals/overlay", "/wall/calendar-only",
];

type WorkerEvent = { waitUntil(work: Promise<unknown>): void };
type PageRequest = { url: string; mode: string; method: string };

async function workerRoute(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const app = openAdministration({ directory, origin });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return app.handle(new Request(origin + "/wall/snapshot-worker.js"));
}

/** Runs the service worker exactly as served, in a stand-in for a browser's service worker surroundings. */
async function installedWorker(t: TestContext) {
  const listeners = new Map<string, (event: never) => void>();
  const network = {
    requests: [] as { request: PageRequest; signal: AbortSignal }[],
    /** What the server does with the next request; by default it never answers. */
    answer: (_request: PageRequest): Promise<Response> => new Promise(() => {}),
  };
  const timeouts: { after: number; expire(): void }[] = [];
  const skippedWaiting = Promise.resolve("skipped waiting");
  const claimedPages = Promise.resolve("claimed open pages");

  runInNewContext(await (await workerRoute(t)).text(), {
    self: {
      addEventListener: (type: string, listener: (event: never) => void) => listeners.set(type, listener),
      location: { origin },
      skipWaiting: () => skippedWaiting,
      clients: { claim: () => claimedPages },
    },
    fetch: (request: PageRequest, { signal }: { signal: AbortSignal }) => {
      network.requests.push({ request, signal });
      return Promise.race([
        network.answer(request),
        new Promise<never>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
      ]);
    },
    AbortSignal: {
      timeout(after: number) {
        const controller = new AbortController();
        timeouts.push({ after, expire: () => controller.abort(new DOMException("The server did not answer", "TimeoutError")) });
        return controller.signal;
      },
    },
    Response, URL,
  });

  function dispatch(type: "install" | "activate") {
    const waitedFor: Promise<unknown>[] = [];
    const event: WorkerEvent = { waitUntil: (work) => { waitedFor.push(work); } };
    listeners.get(type)?.(event as never);
    return waitedFor;
  }

  /** The worker's answer to a request, or undefined when it leaves the request to the browser. */
  function answerTo(request: Partial<PageRequest> & { url: string }) {
    let answer: Promise<Response> | undefined;
    const event = {
      request: { mode: "navigate", method: "GET", ...request },
      respondWith: (response: Promise<Response>) => { answer = response; },
    };
    listeners.get("fetch")?.(event as never);
    return answer;
  }

  return { dispatch, answerTo, network, timeouts, skippedWaiting, claimedPages };
}

const unreachable = () => Promise.reject(new TypeError("The server is unreachable"));

async function assertDisconnectedCalendarPage(response: Response | undefined) {
  assert.ok(response, "The worker gave no answer");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.equal(response.headers.get("Cache-Control"), "no-store");

  const page = await response.text();
  assert.match(page, /data-snapshot-calendar/);
  const scripts = [...page.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  const [, attributes, script] = scripts[0];
  assert.equal(attributes, "");
  // The regions' behaviours: the clock, the choice of the calendar widgets' entries, and keeping nothing tappable (#142).
  for (const behaviour of ["runWallClock", "runWidgetEntries", "agendaChoices", "upcomingChoices", "keepRegion"]) {
    assert.match(script, new RegExp(`^function ${behaviour}\\(`, "m"), behaviour);
  }
  const ownScript = `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
  const policy = new Map((response.headers.get("Content-Security-Policy") ?? "").split("; ").map((directive) => {
    const [name, ...sources] = directive.split(" ");
    return [name, sources.join(" ")];
  }));
  assert.equal(policy.get("default-src"), "'none'");
  assert.equal(policy.get("script-src"), ownScript);
  assert.equal(policy.get("form-action"), "'none'");
  assert.equal(policy.has("script-src-elem"), false);
  // The page cannot ask the server for the stylesheet, so it carries the whole text, and its policy allows that one block by hash.
  const styles = [...page.matchAll(/<style([^>]*)>([\s\S]*?)<\/style>/g)];
  assert.equal(styles.length, 1);
  assert.equal(styles[0][1], "");
  assert.equal(styles[0][2], stylesheet);
  const ownStyles = `'sha256-${createHash("sha256").update(styles[0][2]).digest("base64")}'`;
  assert.equal(policy.get("style-src"), ownStyles);
  // Whatever its script does, a screensaver among that, the page may do no more than this (#365).
  assert.equal(response.headers.get("Content-Security-Policy"), `default-src 'none'; script-src ${ownScript}; connect-src 'self'; style-src ${ownStyles}; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`);
  for (const behaviour of ["startIdleDisplay", "startFallingPieces", "stillCalendarOn"]) assert.match(script, new RegExp(`^(?:export )?(?:function|const) ${behaviour}\\b`, "m"), behaviour);
  assert.doesNotMatch(page, /<link\b|\sstyle\s*=/);
}

test("the service worker is served at its address with the headers a browser needs to install it for every wall page", async (t) => {
  const response = await workerRoute(t);

  assert.equal(response.status, 200);
  assert.deepEqual(Object.fromEntries(response.headers), {
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; connect-src 'self'",
    "content-type": "text/javascript; charset=utf-8",
    "referrer-policy": "same-origin",
    "service-worker-allowed": "/",
    "x-content-type-options": "nosniff",
  });
});

test("a navigation to each wall page while the server is unreachable is answered with the disconnected calendar page", async (t) => {
  const worker = await installedWorker(t);
  worker.network.answer = unreachable;

  for (const path of wallPages) {
    const answer = worker.answerTo({ url: origin + path + (path === "/" ? "" : "?month=2027-06") });

    assert.ok(answer, `The worker left ${path} to the browser`);
    await assertDisconnectedCalendarPage(await answer);
  }
  assert.equal(worker.network.requests.length, wallPages.length);
});

test("a navigation the server has not answered after 4 seconds is answered with the disconnected calendar page at that moment", async (t) => {
  const worker = await installedWorker(t);

  const answer = worker.answerTo({ url: origin + "/wall/calendar?month=2027-06" });
  let answered = false;
  answer?.then(() => { answered = true; });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(answered, false);
  assert.deepEqual(worker.timeouts.map(({ after }) => after), [4000]);

  worker.timeouts[0].expire();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(answered, true);
  await assertDisconnectedCalendarPage(await answer);
});

test("a navigation the server answers is passed through unchanged", async (t) => {
  const worker = await installedWorker(t);
  const fromServer = new Response("<h1>June 2027</h1>", { status: 403, headers: { "Content-Type": "text/html; charset=utf-8" } });
  worker.network.answer = () => Promise.resolve(fromServer);

  const answer = worker.answerTo({ url: origin + "/wall/calendar?month=2027-06" });

  assert.equal(await answer, fromServer);
  assert.deepEqual(worker.network.requests.map(({ request }) => request),
    [{ url: origin + "/wall/calendar?month=2027-06", mode: "navigate", method: "GET" }]);
});

test("a navigation to the disconnected calendar address is answered with the disconnected calendar page without calling the network", async (t) => {
  const worker = await installedWorker(t);

  const answer = worker.answerTo({ url: origin + "/wall/calendar?disconnected=1&month=2027-06" });

  await assertDisconnectedCalendarPage(await answer);
  assert.deepEqual(worker.network.requests, []);
});

test("the service worker leaves alone everything but a navigation to a wall page on its own origin", async (t) => {
  const worker = await installedWorker(t);

  const leftAlone = {
    "a script request": { url: origin + "/wall/client.js", mode: "no-cors" },
    "a snapshot request": { url: origin + "/wall/snapshot?month=2027-06", mode: "cors" },
    "a pairing check": { url: origin + "/wall/pairing-status", mode: "cors" },
    "a request for a wall page that is not a navigation": { url: origin + "/wall/calendar", mode: "same-origin" },
    "a form submission": { url: origin + "/wall/events/edit", method: "POST" },
    "a form submission to connect": { url: origin + "/wall", method: "POST" },
    "a navigation to another origin": { url: "https://calendar.example/wall/calendar" },
    "a navigation to a page outside the wall": { url: origin + "/admin" },
  };
  for (const [name, request] of Object.entries(leftAlone)) {
    assert.equal(worker.answerTo(request), undefined, `The worker answered ${name}`);
  }
  assert.deepEqual(worker.network.requests, []);
});

test("a one-press control of a list's page, the chores page, the meal overlay or the calendar-only switch pressed while the server is unreachable lands on the disconnected calendar page, its post sent once and not again (#173)", async (t) => {
  const worker = await installedWorker(t);
  worker.network.answer = unreachable;

  for (const path of onePressPosts) {
    const answer = worker.answerTo({ url: origin + path, method: "POST" });

    assert.ok(answer, `The worker left the post to ${path} to the browser`);
    await assertDisconnectedCalendarPage(await answer);
  }
  assert.deepEqual(worker.network.requests.map(({ request }) => [request.url, request.method]),
    onePressPosts.map((path) => [origin + path, "POST"]));
});

test("a one-press post the server answers is passed through unchanged, and a post anywhere else on the lists is left to the browser (#173)", async (t) => {
  const worker = await installedWorker(t);
  const fromServer = new Response(null, { status: 303, headers: { Location: "/wall/lists/view?list=groceries" } });
  worker.network.answer = () => Promise.resolve(fromServer);

  assert.equal(await worker.answerTo({ url: origin + "/wall/lists/items/check", method: "POST" }), fromServer);
  for (const path of ["/wall/lists", "/wall/lists/items", "/wall/lists/rename", "/wall/lists/items/edit"]) {
    assert.equal(worker.answerTo({ url: origin + path, method: "POST" }), undefined, path);
  }
  // A one-press address is only ever posted to: a navigation to it is the browser's own.
  assert.equal(worker.answerTo({ url: origin + "/wall/lists/items/move-up" }), undefined);
  assert.equal(worker.network.requests.length, 1);
});

test("on install the service worker asks to activate immediately, and on activation it takes control of open pages", async (t) => {
  const worker = await installedWorker(t);

  assert.deepEqual(worker.dispatch("install"), [worker.skippedWaiting]);
  assert.deepEqual(worker.dispatch("activate"), [worker.claimedPages]);
});
