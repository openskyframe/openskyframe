import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { openAdministration } from "../src/administration.ts";
import { stylesheet } from "../src/stylesheet.ts";
import { passwordAnswerTimeout, passwordWaitLimit, serverAnswerTimeout } from "../src/browser/wall-connection-timing.ts";

const origin = "https://192.168.50.20:8443";
const wallPages = [
  "/", "/wall", "/wall/calendar", "/wall/events/new", "/wall/events/view", "/wall/events/edit", "/wall/events/delete",
  "/wall/lists", "/wall/lists/view", "/wall/lists/rename", "/wall/lists/items/edit", "/wall/lists/remove-checked",
  "/wall/meals", "/wall/meals/slot", "/wall/chores",
];
/**
 * Where the one-press controls of a list's page and the confirmations that remove the checked items and delete the
 * list post their forms, and where the chores page's Complete and Undo, a calendar view's meal overlay switch, the navigation bar's
 * calendar-only switch and the filter bar's buttons post theirs (owner's ruling on spec #81's flow-down into spec #85).
 */
const onePressPosts = [
  "/wall/lists/items/check", "/wall/lists/items/uncheck", "/wall/lists/items/move-up", "/wall/lists/items/move-down",
  "/wall/lists/items/remove", "/wall/lists/remove-checked", "/wall/lists/delete", "/wall/chores/completion", "/wall/meals/overlay", "/wall/calendar-only",
  "/wall/profile-filter",
];

/** Where the browser itself posts a form that holds a draft: the layout editor's, and those of an entire series (#472). */
const draftPosts = ["/wall/layout", "/wall/events/edit"];

type WorkerEvent = { waitUntil(work: Promise<unknown>): void };
type PageRequest = { url: string; mode: string; method: string; cache?: string };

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
  const timeouts: { after: number; expire(): void; stopped: boolean }[] = [];
  const skippedWaiting = Promise.resolve("skipped waiting");
  const pages = {
    /** What the worker sent the wall display's two open pages, one of which it does not control. */
    told: [] as unknown[],
    /** Gives the worker its pages. A test can have it wait for good, as Firefox can with what a worker asks of its clients (#538). */
    match: async (_asked: unknown): Promise<{ postMessage(message: unknown): void }[]> =>
      [0, 1].map(() => ({ postMessage: (message: unknown) => { pages.told.push(message); } })),
  };

  runInNewContext(await (await workerRoute(t)).text(), {
    self: {
      addEventListener: (type: string, listener: (event: never) => void) => listeners.set(type, listener),
      location: { origin },
      skipWaiting: () => skippedWaiting,
      // Firefox can leave this waiting for good (#538).
      clients: { claim: () => new Promise(() => {}), matchAll: (asked: unknown) => pages.match(asked) },
    },
    fetch: (request: PageRequest, { signal }: { signal: AbortSignal }) => {
      network.requests.push({ request, signal });
      return Promise.race([
        network.answer(request),
        new Promise<never>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
      ]);
    },
    setTimeout: (expire: () => void, after: number) => timeouts.push({ after, expire, stopped: false }),
    clearTimeout: (timer?: number) => { if (timer !== undefined) timeouts[timer - 1].stopped = true; },
    AbortSignal: {
      /** Stops by itself: nothing is left waiting for it to be cleared. */
      timeout(after: number) {
        const controller = new AbortController();
        timeouts.push({ after, expire: () => controller.abort(new DOMException("The server did not answer", "TimeoutError")), stopped: true });
        return controller.signal;
      },
    },
    AbortController, Blob, Response, URL,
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

  return { dispatch, answerTo, network, pages, timeouts, skippedWaiting };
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
  assert.equal(response.headers.get("Content-Security-Policy"), `default-src 'none'; script-src ${ownScript}; connect-src 'self' http://127.0.0.1:47380; style-src ${ownStyles}; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`);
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

test("a navigation the server answers gets the server's own status, headers and page, whatever the status", async (t) => {
  const worker = await installedWorker(t);
  const headers = { "content-security-policy": "default-src 'none'", "content-type": "text/html; charset=utf-8" };
  worker.network.answer = () => Promise.resolve(new Response("<h1>June 2027</h1>", { status: 403, statusText: "Forbidden", headers }));

  const answer = await worker.answerTo({ url: origin + "/wall/calendar?month=2027-06" });

  assert.ok(answer);
  assert.deepEqual([answer.status, answer.statusText, Object.fromEntries(answer.headers)], [403, "Forbidden", headers]);
  assert.equal(await answer.text(), "<h1>June 2027</h1>");
  assert.ok(worker.timeouts.every(({ stopped }) => stopped));
  assert.deepEqual(worker.network.requests.map(({ request }) => request),
    [{ url: origin + "/wall/calendar?month=2027-06", mode: "navigate", method: "GET" }]);
});

test("a reply that may have no body, on which the browser stays where it is, is passed through unchanged", async (t) => {
  for (const status of [204, 205, 304]) {
    const worker = await installedWorker(t);
    // Firefox gives such a reply a body, which is empty.
    const fromServer = Object.defineProperty(new Response(null, { status }), "body", { value: new Blob([]).stream() });
    worker.network.answer = () => Promise.resolve(fromServer);

    assert.equal(await worker.answerTo({ url: origin + "/wall/calendar?month=2027-06" }), fromServer, String(status));
  }
});

/** A page whose parts arrive as the test sends them. */
function arrivingPage() {
  let body: ReadableStreamDefaultController<Uint8Array> | undefined;
  const reply = new Response(new ReadableStream<Uint8Array>({ start(controller) { body = controller; } }));
  return { reply, send: (part: string) => body?.enqueue(new TextEncoder().encode(part)), end: () => body?.close(), fail: (error: Error) => body?.error(error) };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

test("a page that arrives in parts is handed to the browser once all of it is there, however long that takes while it keeps arriving", async (t) => {
  const worker = await installedWorker(t);
  const page = arrivingPage();
  worker.network.answer = () => Promise.resolve(page.reply);

  const answer = worker.answerTo({ url: origin + "/wall/calendar?month=2027-06" });
  let answered = false;
  void answer?.then(() => { answered = true; });
  for (const part of ["<main hidden>", "June 2027", "</main>"]) {
    page.send(part);
    await settled();
    assert.equal(answered, false, part);
    // Each part gives the server its 4 seconds again.
    assert.deepEqual(worker.timeouts.filter(({ stopped }) => !stopped).map(({ after }) => after), [4000], part);
  }
  assert.ok(worker.timeouts.length > 3);
  page.end();

  assert.equal(await (await answer)?.text(), "<main hidden>June 2027</main>");
  assert.ok(worker.timeouts.every(({ stopped }) => stopped));
});

test("a page that stops arriving for 4 seconds, or whose connection fails part of the way, is answered with the disconnected calendar page", async (t) => {
  for (const stops of ["silent", "failed"]) {
    const worker = await installedWorker(t);
    const page = arrivingPage();
    worker.network.answer = () => Promise.resolve(page.reply);
    const answer = worker.answerTo({ url: origin + "/wall/calendar?month=2027-06" });
    page.send("<main hidden>");
    await settled();

    if (stops === "silent") {
      worker.timeouts.at(-1)?.expire();
      // The browser cuts the body of a request that is given up.
      assert.equal(worker.network.requests[0].signal.aborted, true);
      page.fail(new DOMException("The request was given up", "AbortError"));
    } else page.fail(new TypeError("The connection failed"));

    await assertDisconnectedCalendarPage(await answer);
  }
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
    "a form submission": { url: origin + "/wall/events", method: "POST" },
    "a change the page's script sends": { url: origin + "/wall/events/edit", method: "POST", mode: "cors" },
    "a form submission to connect": { url: origin + "/wall", method: "POST" },
    "a navigation to another origin": { url: "https://calendar.example/wall/calendar" },
    "a navigation to a page outside the wall": { url: origin + "/admin" },
  };
  for (const [name, request] of Object.entries(leftAlone)) {
    assert.equal(worker.answerTo(request), undefined, `The worker answered ${name}`);
  }
  assert.deepEqual(worker.network.requests, []);
});

test("a one-press control of a list's page, the chores page, the meal overlay, the calendar-only switch or the profile filter pressed while the server is unreachable lands on the disconnected calendar page, its post sent once and not again (#173)", async (t) => {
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

test("the service worker answers the posts of the one-press controls with the disconnected calendar and of nothing else: a form that holds a draft is not among them, and leaves the browser on its page (#413, #472)", async (t) => {
  const [, delivery] = (await (await workerRoute(t)).text()).match(/^deliverDisconnectedCalendar\(self, (.*)\);$/m) ?? [];
  assert.deepEqual([...JSON.parse(delivery).onePressPaths].sort(), [...onePressPosts].sort());
  assert.deepEqual([...JSON.parse(delivery).draftPaths].sort(), [...draftPosts].sort());
});

for (const [lost, stop] of [
  ["cannot be reached", (worker) => { worker.network.answer = unreachable; }],
  ["takes the post and answers nothing for 14 seconds", () => {}],
] as [string, (worker: Awaited<ReturnType<typeof installedWorker>>) => void][]) {
  test(`a post of a form with a draft while the server ${lost} leaves the browser on its page, is sent once, and is told to every open page without anything of what was posted (#472)`, async (t) => {
    for (const path of draftPosts) {
      const worker = await installedWorker(t);
      stop(worker);
      const url = origin + path + "?month=2027-06";

      const answer = worker.answerTo({ url, method: "POST" });
      await settled();
      worker.timeouts.at(-1)?.expire();

      assert.equal((await answer)?.status, 204, path);
      assert.deepEqual(worker.timeouts.map(({ after }) => after), [14_000]);
      await settled();
      assert.deepEqual(worker.pages.told, ["openskyframe.unansweredPost", "openskyframe.unansweredPost"]);
      assert.deepEqual(worker.network.requests.map(({ request }) => [request.url, request.method]), [[url, "POST"]]);
    }
  });
}

test("the browser stays on the page of a form with a draft that got no answer also when the worker is never given its pages, and nothing of the worker waits for them (#472, #538)", async (t) => {
  const worker = await installedWorker(t);
  worker.network.answer = unreachable;
  let asked: unknown;
  worker.pages.match = (pages) => { asked = pages; return new Promise(() => {}); };

  assert.equal((await worker.answerTo({ url: origin + "/wall/layout", method: "POST" }))?.status, 204);
  // A page opened before the worker was there is not controlled by it, and is told too.
  assert.deepEqual({ ...asked as object }, { type: "window", includeUncontrolled: true });
  assert.deepEqual(worker.pages.told, []);
});

test("the server has as long to begin its answer to a post that can carry a password as it may let the check wait, and then what any answer has; another press has 4 seconds (#472)", async (t) => {
  // The server's own limit, which it takes from the same place.
  assert.equal(passwordAnswerTimeout, passwordWaitLimit + serverAnswerTimeout);
  for (const [path, limit] of [...draftPosts.map((path) => [path, passwordAnswerTimeout] as const),
    ["/wall/lists/delete", passwordAnswerTimeout], ["/wall/lists/items/check", serverAnswerTimeout]] as const) {
    const worker = await installedWorker(t);
    void worker.answerTo({ url: origin + path, method: "POST" });
    assert.deepEqual(worker.timeouts.map(({ after }) => after), [limit], path);
  }
  const worker = await installedWorker(t);
  void worker.answerTo({ url: origin + "/wall/layout" });
  assert.deepEqual(worker.timeouts.map(({ after }) => after), [serverAnswerTimeout], "the page itself");
});

test("going back to a page that answered a post sends nothing again, neither a draft nor a password, and is answered with the disconnected calendar page (#472)", async (t) => {
  const worker = await installedWorker(t);
  for (const address of ["/wall/layout", "/wall/events/edit?event=event-7&scope=series", "/wall/lists/delete?view=week"]) {
    for (const cache of ["only-if-cached", "force-cache"]) {
      await assertDisconnectedCalendarPage(await worker.answerTo({ url: origin + address, method: "POST", cache }));
    }
  }
  assert.deepEqual(worker.network.requests, []);
  assert.deepEqual(worker.pages.told, []);
});

test("the server's answer to a form with a draft is passed on as it arrives, a refusal among them, and no page is told (#472)", async (t) => {
  const worker = await installedWorker(t);
  // Its end has not come yet.
  const fromServer = new Response(new ReadableStream(), { status: 401 });
  worker.network.answer = () => Promise.resolve(fromServer);

  assert.equal(await worker.answerTo({ url: origin + "/wall/layout", method: "POST" }), fromServer);
  assert.deepEqual(worker.pages.told, []);
});

test("a one-press post the server answers with a redirect is passed through unchanged, and a post anywhere else on the lists is left to the browser (#173)", async (t) => {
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

test("on install the service worker asks to activate immediately, and its activation ends though claiming the open pages never would (#538)", async (t) => {
  const worker = await installedWorker(t);

  assert.deepEqual(worker.dispatch("install"), [worker.skippedWaiting]);
  let activated = false;
  void Promise.all(worker.dispatch("activate")).then(() => { activated = true; });
  await settled();
  assert.equal(activated, true);
});
