// What the server sends for a screensaver plugin (#368): the frame it runs in, its text, and who is sent them; and what
// the wall page takes for one of the statuses that a plugin's run tells it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { runInNewContext, Script } from "node:vm";
import { openAdministration } from "../src/administration.ts";
import { readPluginStatus } from "../src/browser/screensaver-plugin.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import { privateDataDirectory, recordedPasswordCost } from "./recorded-household.ts";
import { asksForScripts } from "../src/browser/screensaver-frame.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";
const framePath = "/wall/screensaver/frame";
const pluginPath = "/wall/screensaver/plugin";
const plugin = "/* A plugin */ export function start() { return { frame() {}, stop() {} }; } // é";

/** A household with a paired wall display, one whose pairing was revoked, and an administrator signed in. */
async function household(t: TestContext, options: { screensaverPlugin?: string } = { screensaverPlugin: plugin }) {
  const app = openAdministration({ directory: privateDataDirectory(t), origin, passwordCost: recordedPasswordCost, ...options });
  t.after(() => app.close());
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = cookieOf(await post("/sign-in", { password }));
  const waiting = async () => cookieOf(await post("/wall/connect", { serverUrl: origin }));
  const pair = async () => {
    const wall = await waiting();
    const code = /<code[^>]*>([A-F0-9-]+)<\/code>/.exec(await (await send("/wall", wall)).text())?.[1] ?? "";
    assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
    return wall;
  };
  assert.equal((await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin)).status, 303);
  const wall = await pair();
  const revoked = await pair();
  assert.equal((await post("/admin/displays/revoke", { displayId: "2" }, admin)).status, 303);
  return { send, admin, wall, revoked, waiting: await waiting() };
}

const policyOf = (response: Response) => response.headers.get("content-security-policy") ?? "";
const scriptOf = (page: string) => /<script>([\s\S]*)<\/script>/.exec(page)?.[1] ?? "";

test("the frame's address answers a paired wall display with one fixed page, whichever plugin it has, that holds a canvas and one script, under a policy that allows that script and scripts and workers from blobs, and nothing else", async (t) => {
  const { send, wall } = await household(t);
  const response = await send(framePath, wall);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  const page = await response.text();
  assert.match(page, /<canvas><\/canvas>/);
  assert.equal(page.match(/<script/g)?.length, 1);
  const script = scriptOf(page);
  assert.doesNotThrow(() => new Script(script));
  const hash = createHash("sha256").update(script).digest("base64");
  assert.equal(policyOf(response), `default-src 'none'; script-src 'sha256-${hash}' blob:; worker-src blob:; sandbox allow-scripts; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`);

  const other = await household(t, {});
  assert.equal(await (await other.send(framePath, other.wall)).text(), page);
});

test("the plugin's address answers a paired wall display with the plugin's text as it was given, of a type that no browser runs, and one without a plugin with nothing", async (t) => {
  const { send, wall } = await household(t);
  const response = await send(pluginPath, wall);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(policyOf(response), /^default-src 'none';/);
  assert.equal(await response.text(), plugin);

  const without = await household(t, {});
  assert.equal((await without.send(pluginPath, without.wall)).status, 404);
});

test("an unpaired browser, a display that waits for approval, one whose pairing was revoked and a signed-in administrator's browser are refused both addresses, and sent nothing of either", async (t) => {
  const { send, admin, revoked, waiting } = await household(t);
  for (const path of [framePath, pluginPath]) {
    for (const [who, cookie] of Object.entries({ unpaired: "", waiting, revoked, admin })) {
      const response = await send(path, cookie);
      assert.equal(response.status, 403, `${path} ${who}`);
      const answer = await response.text();
      assert.doesNotMatch(answer, /A plugin|<canvas/, `${path} ${who}`);
    }
  }
});

test("the service worker answers neither address", async (t) => {
  const { send } = await household(t);
  const worker = await (await send("/wall/snapshot-worker.js")).text();
  assert.match(worker, /"\/wall\/calendar"/);
  const listeners = new Map<string, (event: unknown) => void>();
  runInNewContext(worker, {
    self: { addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener), location: { origin } },
    fetch: () => Promise.reject(new TypeError("The server is unreachable")), AbortSignal, Response, URL,
  });
  const answers = (path: string, mode: string) => {
    let answered = false;
    listeners.get("fetch")?.({ request: { url: origin + path, mode, method: "GET" }, respondWith: (response: Promise<unknown>) => { answered = true; response.catch(() => {}); } });
    return answered;
  };
  assert.equal(answers("/wall/calendar", "navigate"), true);
  for (const path of [framePath, pluginPath]) for (const mode of ["navigate", "cors"]) assert.equal(answers(path, mode), false, `${path} ${mode}`);
});

test("a live wall page may frame the server's own pages and reach the packaged client's page server (#405), and its policy says nothing else beside its own server; the disconnected calendar page's and administration's may frame none", async (t) => {
  const { send, wall, admin } = await household(t);
  const pages = ["/wall/calendar", "/wall/calendar?view=week", "/wall/events/new", "/wall/lists", "/wall/meals", "/wall/chores", "/wall/layout"];
  for (const path of pages) {
    const response = await send(path, wall);
    assert.equal(response.status, 200, path);
    const directives = policyOf(response).split("; ");
    assert.equal(directives.at(-1), "frame-src 'self'", path);
    assert.match(directives.slice(0, -1).join("; "),
      /^default-src 'none'; style-src 'self'(?: 'sha256-[\w+/=]+'){2}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; script-src 'self'(?: 'sha256-[\w+/=]+')+; connect-src 'self' http:\/\/127\.0\.0\.1:47380; worker-src 'self'$/, path);
  }
  for (const path of ["/admin", "/admin/profiles", "/admin/layout", "/admin/diagnostics"]) {
    const response = await send(path, admin);
    assert.equal(response.status, 200, path);
    assert.doesNotMatch(policyOf(response), /frame-src/, path);
  }
  assert.doesNotMatch(await (await send("/wall/snapshot-worker.js")).text(), /frame-src/);
});

test("a page of a paired wall display that has a plugin says so on its root element, and one that has none does not", async (t) => {
  const root = async ({ send, wall }: Awaited<ReturnType<typeof household>>) => /<html[^>]*>/.exec(await (await send("/wall/calendar", wall)).text())?.[0] ?? "";
  assert.ok((await root(await household(t))).includes(` ${wallHooks.screensaverPlugin}`));
  assert.ok(!(await root(await household(t, {}))).includes(wallHooks.screensaverPlugin));
});

test("a status is one of four plain words of exactly its own shape, and anything else is none", () => {
  const takes = { update: true, clock: false, resize: true, theme: false };
  for (const status of [{ status: "done" }, { status: "moved" }, { status: "failed" }, { status: "started", takes }]) assert.deepEqual(readPluginStatus(status), status);
  for (const other of [
    undefined, null, "done", 1, [], ["done"], {}, { status: "finished" }, { status: 1 }, { status: ["done"] }, { status: "done", more: 1 }, { status: "failed", takes },
    { status: "started" }, { status: "started", takes: null }, { status: "started", takes: { ...takes, stop: true } }, { status: "started", takes: { update: true, clock: true, resize: true } },
    { status: "started", takes: { ...takes, theme: "yes" } }, { status: "started", takes, more: 1 }, { status: "toString" },
  ]) assert.equal(readPluginStatus(other), undefined, JSON.stringify(other));
});

test("a plugin's text asks for scripts with the word import, or with from and a string after it, whatever white space and comments are between; other uses of from do not", () => {
  for (const text of [
    'import "a"', "const later = import(address)", "// no import", 'export { a } from "a"', "export*from'a'", 'export * as b from\n\t"a"', 'export { a } from/**/"a"',
    'export { a } from /* a * b / c **/ // "\r\n /*/ */ \u2028\ufeff\u00a0"a"', "export { a } from // one\u2029'a'", 'export { "a" }from"a"', "// far from 'here'",
  ]) assert.equal(asksForScripts(text), true, text);
  for (const text of [
    "", "from", "important", 'Array.from("abc")', "Array.from ( 'abc' )", 'const from = "a"', 'xfrom"a"', "from/*", 'from/*/"a"', 'from // "a"', "from / 'a'", 'from /* "a" */ (b)', "[from, 'a']", "export { a as from };",
  ]) assert.equal(asksForScripts(text), false, text);
});

test("a long text made to be slow to read is read in a time that grows with its length alone", () => {
  // As long as a plugin may be (#358).
  const longest = 1024 * 1024;
  const fill = (part: string, end = "") => part.repeat(Math.floor((longest - end.length) / part.length)) + end;
  for (const text of [
    fill("from/*"), fill("from/*", "*/" + "x"), fill("from//"), fill("from "), fill("from/**/"), "from" + fill(" ").slice(4), "from" + fill("/**/").slice(4), "from" + fill("//\n").slice(4),
    fill("from/*").slice(0, longest / 2) + "*/" + fill("/**/").slice(longest / 2), fill("/*from"), fill("impor"), fill("//from \n"),
  ]) {
    const began = performance.now();
    assert.equal(asksForScripts(text), false);
    const took = performance.now() - began;
    assert.ok(took < 1000, `${Math.round(took)} ms for ${JSON.stringify(text.slice(0, 20))}…`);
  }
});
