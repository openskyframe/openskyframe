// What the walk of touch-target-walk.ts says of a page that does not load in time: whether the server had the request,
// in Firefox, on loads made to never end.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { errors, type Page } from "playwright-core";
import { explainLoadTimeouts } from "./load-record.ts";
import { launchTrustedFirefox, testCertificates } from "./support.ts";

const secret = "not-for-a-public-log";

/** A server that never answers "/silent" nor "/silent.css", in a browser whose late loads are explained. */
async function silentServer(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-load-record-"));
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const { certPath, keyPath, caPath } = testCertificates(directory, host);
  const answers: Record<string, { type: string; body: string }> = {
    "/": { type: "text/html", body: "<!doctype html><title>Start</title><h1>Start</h1>" },
    "/half": { type: "text/html", body: '<!doctype html><title>Half</title><link rel="stylesheet" href="/silent.css"><h1>Half</h1>' },
    // One that leaves the page that registered it without a worker in charge, and one in charge whose activation never ends.
    "/worker.js": { type: "text/javascript", body: 'addEventListener("fetch", () => {});' },
    "/stuck.js": { type: "text/javascript", body: 'addEventListener("activate", (event) => event.waitUntil(clients.claim().then(() => new Promise(() => {})))); addEventListener("fetch", () => {});' },
  };
  const server = createServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, (request, response) => {
    const answer = answers[(request.url ?? "").split("?")[0]];
    if (answer) response.writeHead(200, { "Content-Type": answer.type, "Set-Cookie": `session=${secret}; Secure; HttpOnly` }).end(answer.body);
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  const origin = `https://${host}:${(server.address() as AddressInfo).port}`;
  const context = await launchTrustedFirefox(join(directory, "browser"), caPath);
  t.after(async () => {
    await context.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  });
  explainLoadTimeouts(context);
  const page = await context.newPage();
  await page.goto(origin + "/");
  return { page, origin };
}

/**
 * What is added to the failure of the load of `url`, which must run out of time: the requests the server had, those the
 * browser asked for, and what is told of a service worker. Firefox may ask for a favicon, or again for the worker's
 * script, meanwhile, so a test looks for its own requests among them.
 */
async function lateLoad(page: Page, url: string) {
  const error: unknown = await page.goto(url, { timeout: 2_000 }).then(() => assert.fail("Expected the load to run out of time"), (error: unknown) => error);
  assert.ok(error instanceof errors.TimeoutError, String(error));
  assert.match(error.message, /^page\.goto: Timeout 2000ms exceeded\./);
  assert.match(error.message, /While the page was loading/);
  assert.ok(error.stack?.includes(error.message), "Expected the stack, which the test's log shows, to hold the whole message");
  // Playwright's own lines before it name the address as the test gave it.
  const added = error.message.slice(error.message.indexOf("While the page was loading"));
  assert.doesNotMatch(added, new RegExp(secret));
  const [, server, browser, atTimeout, later] = /The server had:(.*)The browser asked for:(.*)\n  Service workers of the page showing, \S+:\n    at the time-out: (.*)\n    a second later: (.*)\n$/s.exec(added) ?? assert.fail(added);
  return { server, browser, workers: [atTimeout, later] };
}

test("a page that does not load in time fails with the requests that reached the server, so that one the server never had is told from one it did not answer, and with the state of each service worker of the page showing, so that a stuck activation is seen", { timeout: 90_000 }, async (t) => {
  const { page, origin } = await silentServer(t);

  await t.test("the server had the request and did not answer it", async () => {
    const { server, browser, workers } = await lateLoad(page, `${origin}/silent?token=${secret}`);
    assert.match(server, /^ +GET \/silent at \d+ ms, not answered$/m);
    assert.match(browser, /^ +GET \/silent at \d+ ms, not finished$/m);
    assert.deepEqual(workers, ["in charge none; none registered", "in charge none; none registered"]);
  });

  await t.test("the page came and its stylesheet did not", async () => {
    const { server, browser } = await lateLoad(page, origin + "/half");
    assert.match(server, /^ +GET \/half at \d+ ms, answered 200 at \d+ ms$/m);
    assert.match(server, /^ +GET \/silent\.css at \d+ ms, not answered$/m);
    assert.match(browser, /^ +GET \/half at \d+ ms, finished at \d+ ms$/m);
    assert.match(browser, /^ +GET \/silent\.css at \d+ ms, not finished$/m);
  });

  await t.test("the request never reached the server, with an active service worker that is not in charge of the page showing", async () => {
    await page.goto(origin + "/");
    await page.evaluate(async (script) => {
      await navigator.serviceWorker.register(script);
      const { active } = await navigator.serviceWorker.ready;
      while (active?.state !== "activated") await new Promise((resolve) => setTimeout(resolve, 20));
    }, `/worker.js?token=${secret}`);
    await page.route("**/silent*", () => { /* Held in the browser, for good. */ });
    const { server, browser, workers } = await lateLoad(page, `${origin}/silent?token=${secret}`);
    assert.doesNotMatch(server, /\/silent/);
    assert.match(browser, /^ +GET \/silent at \d+ ms, not finished$/m);
    const told = "in charge none; registered for /: installing none, waiting none, active /worker.js activated";
    assert.deepEqual(workers, [told, told]);
  });

  await t.test("a page that loads, and a load that fails otherwise, are left as they are", async () => {
    await page.unroute("**/silent*");
    assert.equal((await page.goto(origin + "/"))?.status(), 200);
    const refused: unknown = await page.goto("https://127.0.0.1:1/").catch((error: unknown) => error);
    assert.ok(refused instanceof Error);
    assert.doesNotMatch(refused.message, /While the page was loading/);
  });

  // Last, as every later load of this browser would wait for it too.
  await t.test("a service worker whose activation never ends is told as activating both times, and the server never had the request", async () => {
    await page.goto(origin + "/");
    await page.evaluate(async (script) => {
      await (await navigator.serviceWorker.getRegistration())?.unregister();
      await navigator.serviceWorker.register(script);
      while (navigator.serviceWorker.controller?.scriptURL !== new URL(script, location.href).href) await new Promise((resolve) => setTimeout(resolve, 20));
    }, "/stuck.js");
    const { server, workers } = await lateLoad(page, origin + "/silent");
    assert.doesNotMatch(server, /\/silent/);
    const told = "in charge /stuck.js activating; registered for /: installing none, waiting none, active /stuck.js activating";
    assert.deepEqual(workers, [told, told]);
  });
});
