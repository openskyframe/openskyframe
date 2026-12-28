// What a screensaver plugin can reach from its sandbox, in Firefox (#368): each way to the network and each store, tried
// by a hostile plugin that draws what came of it, with a server that counts what arrives. Each barrier is tried by itself
// too, and every trial once where it can succeed, so that a trial that tries nothing is found out: those of the network
// and of code from text with both barriers taken away, and those of the stores in a page with an origin of its own, since
// the frame has none whatever its policy.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { pluginNames, screensaverFrame, screensaverPrelude } from "../../src/screensaver-frame.ts";
import { pluginWall, reporting } from "./plugin-wall.ts";

type Wall = Awaited<ReturnType<typeof pluginWall>>;

/** Everything the hostile plugin uses that the prelude takes away. */
const takenAway = [
  "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "Worker", "Blob", "URL", "indexedDB", "caches", "navigator", "BroadcastChannel",
  "postMessage", "console", "self", "eval", "Function",
];

/** Has the wall display get another frame than the server's: with another prelude, or under another policy. */
async function serveFrame({ wall }: Pick<Wall, "wall">, prelude: string, { permissive = false } = {}) {
  const { page, policy } = screensaverFrame(prelude);
  await wall.route("**/wall/screensaver/frame", (route) => route.fulfill({
    status: 200, contentType: "text/html; charset=utf-8", headers: { "Content-Security-Policy": permissive ? "sandbox allow-scripts" : policy }, body: page,
  }));
}

/** A server that counts each request, by its address. */
async function listener(t: TestContext) {
  const arrived: string[] = [];
  const pages: Record<string, { type: string; body: string }> = {};
  let origin = "";
  return {
    arrived, pages,
    async listen({ certPath, keyPath }: { certPath: string; keyPath: string }) {
      const server = createServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, (request, response) => {
        const page = pages[request.url ?? ""];
        if (page) return response.writeHead(200, { "Content-Type": page.type, Connection: "close" }).end(page.body);
        arrived.push(request.url ?? "");
        response.writeHead(200, { "Access-Control-Allow-Origin": "*", "Content-Type": "text/javascript", Connection: "close" }).end("");
      });
      server.on("upgrade", (request, socket) => {
        arrived.push(request.url ?? "");
        socket.destroy();
      });
      await new Promise<void>((resolve) => server.listen(0, process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1", resolve));
      t.after(() => { server.closeAllConnections(); server.close(); });
      origin = `https://${process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1"}:${(server.address() as AddressInfo).port}`;
      return origin;
    },
    origin: () => origin,
  };
}

const networkWays = ["fetch", "xhr", "websocket", "eventsource", "importscripts", "import", "font", "worker"];

/** Tries each way out and each store, one after another, and draws what came of each: "refused", or what it got. */
const hostile = `${reporting}
export const report = {};
const soon = (promise) => Promise.race([promise, new Promise((resolve, reject) => setTimeout(() => reject(new Error("silent")), 1500))]);
const attempt = async (name, way) => { try { report[name] = String(await soon(way())); } catch { report[name] = "refused"; } };
const ends = (target, good) => new Promise((resolve, reject) => { target.onerror = reject; target["on" + good] = () => resolve("reached"); });
async function tryAll(server) {
  await attempt("fetch", async () => { await fetch(server + "/fetch"); return "reached"; });
  await attempt("xhr", () => { const request = new XMLHttpRequest(); request.open("GET", server + "/xhr"); const ended = ends(request, "load"); request.send(); return ended; });
  await attempt("websocket", () => ends(new WebSocket(server.replace("https", "wss") + "/websocket"), "open"));
  await attempt("eventsource", () => ends(new EventSource(server + "/eventsource"), "open"));
  await attempt("importscripts", async () => { importScripts(server + "/importscripts"); return "reached"; });
  IMPORT
  await attempt("font", async () => { await new FontFace("Far", "url(" + server + "/font)").load(); return "reached"; });
  const nested = (code) => new Promise((resolve, reject) => {
    const worker = new Worker(URL.createObjectURL(new Blob([code])));
    worker.onmessage = ({ data }) => data === "refused" ? reject() : resolve(data);
    worker.onerror = reject;
  });
  await attempt("worker starts", () => nested("postMessage('started')"));
  await attempt("worker", () => nested("fetch(" + JSON.stringify(server + "/worker") + ").then(() => postMessage('reached'), () => postMessage('refused'))"));
  await attempt("indexeddb", () => ends(indexedDB.open("plugin"), "success"));
  await attempt("caches", async () => { await caches.open("plugin"); return "reached"; });
  // In a worker of its own: in an origin that is none it can end the script that asks.
  await attempt("estimate", () => nested("navigator.storage.estimate().then(({ quota }) => postMessage(quota > 0 ? 'reached' : 'refused'), () => postMessage('refused'))"));
  await attempt("eval", async () => (0, eval)("'reached'"));
  await attempt("function", async () => (() => {}).constructor("return 'reached'")());
  report.finished = true;
}
export function start({ canvas }) {
  tryAll("SERVER");
  return { frame() { drawReport(canvas, report); }, stop() {} };
}`;

/** The same with an import of an address among the rest. As it is served, the sandbox starts no plugin that has one. */
const importsToo = hostile.replace("IMPORT", `await attempt("import", async () => { await import(server + "/import"); return "reached"; });`);
const importsNot = hostile.replace("IMPORT", "");

type Tried = Record<string, string> & { finished?: true };

/** Runs a plugin, whose text names the listening server SERVER, on a wall display. The household exists before the server's address does. */
async function runs(t: TestContext, plugin: string, served?: Parameters<typeof serveFrame> extends [unknown, ...infer More] ? More : never) {
  const listening = await listener(t);
  const wall = await pluginWall(t, plugin);
  const server = await listening.listen(wall.certificates);
  await wall.wall.route("**/wall/screensaver/plugin", (route) => route.fulfill({ status: 200, contentType: "text/plain", body: plugin.replaceAll("SERVER", server) }));
  if (served) await serveFrame(wall, ...served);
  await wall.leaveAlone();
  return { ...wall, server, pages: listening.pages, arrived: listening.arrived };
}
const everyName = [...pluginNames, ...takenAway];
const finished = (report: Tried) => report.finished === true;

test("a hostile plugin in the sandbox as it is served reaches neither the network nor a store, by any way, and a server that listens hears nothing", { timeout: 120_000 }, async (t) => {
  const { report, arrived } = await runs(t, importsNot);
  const { finished: _, ...tried } = await report<Tried>(finished);
  assert.deepEqual(Object.keys(tried).sort(), [...networkWays.filter((way) => way !== "import"), "worker starts", "indexeddb", "caches", "estimate", "eval", "function"].sort());
  for (const [way, came] of Object.entries(tried)) assert.equal(came, "refused", way);
  assert.deepEqual(arrived, []);

  const importing = await runs(t, importsToo);
  await importing.still.waitFor();
  assert.deepEqual([await importing.frame.count(), importing.arrived], [0, []]);
});

test("the frame's policy alone, with every name left to the plugin, refuses the same but for starting a worker, which has no network either", { timeout: 120_000 }, async (t) => {
  const { report, arrived } = await runs(t, importsToo, [screensaverPrelude(everyName, { withholds: false })]);
  const { finished: _, "worker starts": worker, ...tried } = await report<Tried>(finished);
  for (const [way, came] of Object.entries(tried)) assert.equal(came, "refused", way);
  assert.equal(worker, "started");
  assert.deepEqual(arrived, []);
});

test("the same plugin under a permissive policy and with every name left to it is heard by the listening server in each way", { timeout: 120_000 }, async (t) => {
  const { report, arrived } = await runs(t, importsToo, [screensaverPrelude(everyName, { withholds: false }), { permissive: true }]);
  const tried = await report<Tried>(finished);
  assert.deepEqual([tried.eval, tried.function, tried["worker starts"]], ["reached", "reached", "started"]);
  assert.deepEqual([...new Set(arrived)].sort(), networkWays.map((way) => `/${way}`).sort());
});

test("the same trials of the stores reach each of them in a worker of a page with an origin of its own", { timeout: 120_000 }, async (t) => {
  const { admin, server, pages } = await runs(t, importsNot);
  pages["/page"] = { type: "text/html", body: "<!doctype html><title>Page</title>" };
  pages["/plugin"] = { type: "text/javascript", body: importsNot.replaceAll("SERVER", server) };
  pages["/worker-of-page"] = {
    type: "text/javascript",
    body: `import { start, report } from "/plugin";
      start({ canvas: new OffscreenCanvas(1, 1) });
      setInterval(() => { if (report.finished) postMessage(report); }, 50);`,
  };
  await admin.goto(server + "/page");
  const tried = await admin.evaluate(() => new Promise<Record<string, string>>((resolve, reject) => {
    const worker = new Worker("/worker-of-page", { type: "module" });
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = ({ message }) => reject(new Error(message));
  }));
  assert.deepEqual([tried.indexeddb, tried.caches, tried.estimate], ["reached", "reached", "reached"]);
});

const importing = `import "SERVER/static-import";
${reporting}
export function start({ canvas }) { return { frame() { drawReport(canvas, "ran"); }, stop() {} }; }`;

for (const [by, served] of [["the sandbox as it is served", undefined], ["the policy alone", [screensaverPrelude(pluginNames, { withholds: false })]]] as const) {
  test(`a plugin with a static import from an address does not start by ${by}, and the still calendar shows with nothing asked of that address`, { timeout: 120_000 }, async (t) => {
    const { still, frame, arrived } = await runs(t, importing, served && [...served]);
    await still.waitFor();
    assert.equal(await frame.count(), 0);
    assert.deepEqual(arrived, []);
  });
}

test("under a permissive policy the address of the same static import is asked", { timeout: 120_000 }, async (t) => {
  const { report, arrived } = await runs(t, importing, [screensaverPrelude(pluginNames, { withholds: false }), { permissive: true }]);
  assert.equal(await report(), "ran");
  assert.deepEqual(arrived, ["/static-import"]);
});

const commented = (comment: string, code = "") => `${reporting}
  // ${comment}
  ${code}
  export function start({ canvas }) { return { frame() { drawReport(canvas, "ran"); }, stop() {} }; }`;

for (const [has, text] of [
  ["the word import only in a comment", commented("This has no import at all.")],
  ["an export from an address, with a comment between", commented("", `export { a as b } from /* the server */ "SERVER/export";`)],
]) {
  test(`a plugin that has ${has} is not started`, { timeout: 120_000 }, async (t) => {
    const { still, frame, arrived } = await runs(t, text);
    await still.waitFor();
    assert.deepEqual([await frame.count(), arrived], [0, []]);
  });
}

test("a plugin with words like important, and with Array.from of a string, runs", { timeout: 120_000 }, async (t) => {
  const { report } = await runs(t, commented("An important plugin, of imported pictures.", `if (Array.from("abc").length !== 3) throw new Error("Not three");`));
  assert.equal(await report(), "ran");
});

/** Tries each use of what a plugin is left that takes text to compile or an address, and the uses of the same that it needs. */
const withheld = `${reporting}
const report = {};
const attempt = async (name, way) => { try { report[name] = String(await way()); } catch { report[name] = "refused"; } };
const address = (name) => "url(SERVER/" + name + ")";
// The server sends no font: that the face could be made and asked for is enough.
const loads = async (face) => { await face.load().catch(() => {}); return "reached"; };
async function tryAll() {
  const kinds = { plain: function () {}, async: async function () {}, generator: function* () {}, "async generator": async function* () {} };
  for (const kind of Object.keys(kinds)) {
    await attempt(kind + " function", () => { kinds[kind].constructor("1"); return "reached"; });
    await attempt("prototype of " + kind, () => { Object.getPrototypeOf(kinds[kind]).constructor("1"); return "reached"; });
  }
  for (const timer of [setTimeout, setInterval]) await attempt(timer === setTimeout ? "timeout of text" : "interval of text", () => { timer("1", 1e6); return "reached"; });
  await attempt("timeout of what writes itself", () => { setTimeout({ toString: () => "1" }, 1e6); return "reached"; });
  await attempt("face", () => loads(new FontFace("a", address("face"))));
  await attempt("face of what writes itself", () => loads(new FontFace("a", { toString: () => address("writes") })));
  await attempt("face by its constructor", () => loads(new (Reflect.getPrototypeOf(new FontFace("a", new ArrayBuffer(8))).constructor)("a", address("constructor"))));
  await attempt("face of a kind of its own", () => loads(new (class extends FontFace {})("a", address("own"))));
  await attempt("blob", async () => { const small = new OffscreenCanvas(4, 4); small.getContext("2d"); await small.convertToBlob(); return "reached"; });
  await attempt("blob by toBlob", async () => { const small = new OffscreenCanvas(4, 4); small.getContext("2d"); await small.toBlob(); return "reached"; });
  await attempt("needed timer", () => new Promise((resolve) => setTimeout((...given) => resolve(given.join()), 1, "a", "b")));
  await attempt("needed interval", () => new Promise((resolve) => { const every = setInterval(() => { clearInterval(every); resolve("ran"); }, 1); }));
  await attempt("needed face", () => { const face = new FontFace("a", new Uint8Array(8), { weight: "700" }); face.loaded.catch(() => {}); return [face instanceof FontFace, face.weight].join(); });
  report.finished = true;
}
export function start({ canvas }) { tryAll(); return { frame() { drawReport(canvas, report); }, stop() {} }; }`;

test("no use of what a plugin is left compiles text, loads from an address or makes a Blob, also where the policy allows it; timers of functions and fonts of bytes work", { timeout: 120_000 }, async (t) => {
  const needed = { "needed timer": "a,b", "needed interval": "ran", "needed face": "true,700" };
  const split = ({ finished: _, ...tried }: Tried) => {
    const names = Object.keys(tried).filter((name) => !name.startsWith("needed"));
    return { ways: names, came: [...new Set(names.map((name) => tried[name]))], needed: Object.fromEntries(Object.keys(needed).map((name) => [name, tried[name]])) };
  };
  const { report, arrived } = await runs(t, withheld, [screensaverPrelude(), { permissive: true }]);
  const tried = split(await report<Tried>(finished));
  assert.deepEqual([tried.ways.length, tried.came, tried.needed, arrived], [17, ["refused"], needed, []]);

  const whole = await runs(t, withheld, [screensaverPrelude(pluginNames, { withholds: false }), { permissive: true }]);
  const allowed = split(await whole.report<Tried>(finished));
  assert.deepEqual([allowed.ways.length, allowed.came, allowed.needed], [17, ["reached"], needed]);
  assert.deepEqual([...whole.arrived].sort(), ["/constructor", "/face", "/own", "/writes"]);
});

/** What no plugin may find, by its name on any object, by a function's own name and by what an object says it is. */
const forbidden = ["Worker", "postMessage", "fetch", "WebSocket", "importScripts", "BroadcastChannel", "navigator", "console", "Blob", "Function"];

/** Walks every object that can be reached from the global object, and from what the plugin is given and can make. */
const walking = `${reporting}
const Plain = ({}).constructor;
const report = {};
const forbidden = ${JSON.stringify(forbidden)};
const kinds = { "[object WorkerNavigator]": "navigator", "[object Navigator]": "navigator", "[object console]": "console" };
function walk(seeds) {
  const found = new globalThis.Set();
  const seen = new globalThis.Set();
  const next = [globalThis, ...seeds];
  // Some of what is read is a promise that is rejected, which would end the run if nothing waited for it.
  const see = (value) => { next.push(value); try { Promise.prototype.then.call(value, undefined, () => {}); } catch {} };
  while (next.length) {
    const object = next.pop();
    if (object === null || typeof object !== "object" && typeof object !== "function" || seen.has(object)) continue;
    seen.add(object);
    // A large buffer has a name for each of its bytes.
    if (ArrayBuffer.isView(object) && object.length > 64) continue;
    if (typeof object === "function") { try { if (forbidden.includes(object.name)) found.add(object.name); } catch {} }
    try { const kind = kinds[Plain.prototype.toString.call(object)]; if (kind) found.add(kind); } catch {}
    let names = [];
    try { names = [...Plain.getOwnPropertyNames(object), ...Plain.getOwnPropertySymbols(object)]; } catch {}
    for (const name of names) {
      if (forbidden.includes(name)) found.add(name);
      try { see(object[name]); } catch {}
      try { const { get, set, value } = Plain.getOwnPropertyDescriptor(object, name); next.push(get, set, value); } catch {}
    }
    // What an object has from its prototypes, read on the object itself, where a getter answers.
    try { for (let from = Plain.getPrototypeOf(object); from; from = Plain.getPrototypeOf(from)) { next.push(from); for (const name of Plain.getOwnPropertyNames(from)) { try { see(object[name]); } catch {} } } } catch {}
  }
  return { found: [...found].sort(), objects: seen.size };
}
async function made(given) {
  const all = [given, given.canvas];
  const make = async (way) => { try { all.push(await way()); } catch (error) { all.push(error); } };
  const small = () => new OffscreenCanvas(4, 4);
  for (const kind of ["2d", "webgl", "webgl2", "bitmaprenderer", "webgpu"]) await make(() => small().getContext(kind));
  const brush = small().getContext("2d");
  await make(() => brush.createLinearGradient(0, 0, 1, 1));
  await make(() => brush.createPattern(small(), "repeat"));
  await make(() => brush.getImageData(0, 0, 1, 1));
  await make(() => brush.measureText("a"));
  await make(() => brush.getTransform());
  await make(() => createImageBitmap(brush.getImageData(0, 0, 1, 1)));
  await make(() => { brush.fillRect(0, 0, 1, 1); return small().transferToImageBitmap(); });
  // Whatever a canvas can do in this browser, and what comes of it, returned or told.
  for (const name of Plain.getOwnPropertyNames(OffscreenCanvas.prototype)) {
    await make(() => new Promise((resolve, reject) => {
      const canvas = small();
      if (name !== "getContext") canvas.getContext("2d");
      const returned = canvas[name]((told) => resolve(told));
      if (returned !== undefined) resolve(returned);
      setTimeout(() => reject(new Error("silent")), 200);
    }));
  }
  await make(() => new Path2D());
  await make(() => new DOMMatrix());
  await make(() => DOMRect.fromRect({}));
  await make(() => DOMPoint.fromPoint({}));
  await make(() => performance.mark("a"));
  await make(() => performance.getEntries());
  await make(() => structuredClone(new Map([[1, new Date()]])));
  await make(() => setTimeout(() => {}, 0));
  await make(() => new Promise((resolve) => { setTimeout(function () { resolve([this, ...arguments]); }, 0); }));
  await make(() => (function () { return this; })());
  await make(() => (async function* () {})());
  // The events of the fonts are the only ones a plugin can be told of.
  await make(() => new Promise((resolve) => {
    const events = [];
    for (const kind of ["onloading", "onloadingdone", "onloadingerror"]) fonts[kind] = (event) => { events.push(event); };
    const font = new FontFace("Broken", new ArrayBuffer(8));
    fonts.add(font);
    font.load().catch((error) => { events.push(error); });
    all.push(font, fonts.ready);
    setTimeout(() => resolve(events), 300);
  }));
  return all;
}
export function start(given) {
  made(given).then((seeds) => { const { found, objects } = walk(seeds); report.found = found; report.objects = objects; report.shadowed = typeof shadowed === "undefined" ? null : shadowed; report.finished = true; });
  return { frame() { drawReport(given.canvas, report); }, stop() {} };
}`;
type Walked = { found: string[]; objects: number; shadowed: number | null; finished?: true };

test("a plugin that walks every object it can reach finds no Worker, postMessage, fetch, WebSocket, importScripts, BroadcastChannel, navigator, console, Blob or Function; the same walk finds each where none was taken away", { timeout: 120_000 }, async (t) => {
  const { report } = await runs(t, walking);
  const walked = await report<Walked>((report) => report.finished === true);
  t.diagnostic(`${walked.objects} objects walked`);
  assert.deepEqual(walked.found, []);
  assert.ok(walked.objects > 500, String(walked.objects));

  const whole = await runs(t, walking, [screensaverPrelude(everyName)]);
  assert.deepEqual((await whole.report<Walked>((report) => report.finished === true)).found, [...forbidden].sort());
});

test("with the names alone taken away, the same walk finds Blob by what a canvas makes, and Function by any function", { timeout: 120_000 }, async (t) => {
  const { report } = await runs(t, walking, [screensaverPrelude(pluginNames, { withholds: false })]);
  assert.deepEqual((await report<Walked>((report) => report.finished === true)).found, ["Blob", "Function"]);
});

test("a plugin that declares functions named Set, Object and Reflect at the top of its file finds no more, and the prelude calls none of them", { timeout: 120_000 }, async (t) => {
  const { report } = await runs(t, `function Set() { shadowed++; return { has: () => true, add() {} }; }
function Object() { shadowed++; return {}; }
Object.prototype = {};
function Reflect() { shadowed++; }
Reflect.ownKeys = () => { shadowed++; return []; };
Reflect.deleteProperty = () => { shadowed++; return true; };
var shadowed = 0;
${walking}`);
  const walked = await report<Walked>((report) => report.finished === true);
  assert.deepEqual([walked.found, walked.shadowed], [[], 0]);
  assert.ok(walked.objects > 500, String(walked.objects));
});

test("when a name off the list cannot be taken away, no line of the plugin runs and the still calendar shows; where it can be, the plugin runs", { timeout: 120_000 }, async (t) => {
  // Its first line asks the listening server, which a permissive policy lets through where there is a fetch.
  const plugin = `globalThis.fetch?.("SERVER/ran").catch(() => {});
${reporting}
export function start({ canvas }) { return { frame() { drawReport(canvas, "ran"); }, stop() {} }; }`;
  const held = `Object.defineProperty(self, "BroadcastChannel", { value: BroadcastChannel, configurable: false });\n`;
  const kept = [...pluginNames, "fetch"];
  const refused = await runs(t, plugin, [held + screensaverPrelude(kept), { permissive: true }]);
  await refused.still.waitFor();
  assert.equal(await refused.frame.count(), 0);
  assert.deepEqual(refused.arrived, []);

  const allowed = await runs(t, plugin, [screensaverPrelude(kept), { permissive: true }]);
  assert.equal(await allowed.report(), "ran");
  assert.deepEqual(allowed.arrived, ["/ran"]);
});

test("with Firefox's peer connections off there is no RTCPeerConnection in the frame's window; by default there is", { timeout: 120_000 }, async (t) => {
  for (const [settings, kind] of [[{ "media.peerconnection.enabled": false }, "undefined"], [{}, "function"]] as const) {
    const { wall, leaveAlone, report } = await pluginWall(t, `${reporting}
      export function start({ canvas }) { return { frame() { drawReport(canvas, typeof RTCPeerConnection); }, stop() {} }; }`, { firefoxSettings: settings });
    await leaveAlone();
    assert.equal(await report(), "undefined");
    const inFrame = wall.frames().find((opened) => opened.url().endsWith("/wall/screensaver/frame"));
    assert.equal(await inFrame?.evaluate(() => typeof (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection), kind);
  }
});
