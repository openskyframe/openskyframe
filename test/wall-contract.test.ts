import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { linkBrowserScript } from "../src/browser-script.ts";
import { hookDataKey, hookSelector, wallFormFields, wallHooks } from "../src/browser/wall-markup.ts";
import { wallRenderings } from "./wall-renderings.ts";

// Recorded from the server as it was before the wall display's contract was declared in one place.
const recorded = new URL("./recorded/", import.meta.url);
const source = new URL("../src/", import.meta.url);
const declaration = "browser/wall-markup.ts";

function recordedFiles(directory: string) {
  return Object.fromEntries(readdirSync(new URL(directory, recorded)).sort().map((file) =>
    [file.replace(/\.\w+$/, ""), readFileSync(new URL(directory + file, recorded), "utf8")]));
}

let rendering: ReturnType<typeof wallRenderings> | undefined;
// Rendered once: both comparisons read the same household on the same day.
function rendered() {
  return rendering ??= wallRenderings();
}

function sorted(texts: Record<string, string>) {
  return Object.fromEntries(Object.entries(texts).sort(([a], [b]) => a < b ? -1 : 1));
}

test("every wall page is rendered byte for byte as it was before the contract was declared", async () => {
  const { pages } = await rendered();

  assert.deepEqual(sorted(pages), recordedFiles("wall-pages/"));
});

test("the snapshot reply is byte for byte what it was, with an event state only when an event was asked about", async () => {
  const { replies } = await rendered();

  assert.deepEqual(sorted(replies), recordedFiles("snapshot-replies/"));
  assert.deepEqual(Object.keys(JSON.parse(replies["no-event"])),
    ["version", "title", "month", "calendarHtml", "refreshedAt", "expiresAt", "canEdit", "revision"]);
  for (const state of ["current", "changed", "missing", "restricted"]) {
    assert.ok(replies[`event-${state}`].endsWith(`,"eventState":"${state}"}`), state);
  }
  // A request that names an occurrence of a series is answered with the same keys and the same version.
  const eventReplyKeys = Object.keys(JSON.parse(replies["event-current"]));
  for (const [name, state] of [
    ["occurrence-current", "current"], ["occurrence-changed", "changed"],
    ["occurrence-missing-without-a-date", "missing"], ["occurrence-missing-on-another-date", "missing"],
    ["occurrence-missing-after-cancellation", "missing"],
    // A page about the entire series, reached from that cancelled occurrence, is told about the series.
    ["series-changed-after-cancellation", "changed"],
  ]) {
    const reply = JSON.parse(replies[name]);
    assert.deepEqual(Object.keys(reply), eventReplyKeys, name);
    assert.equal(reply.version, JSON.parse(replies["event-current"]).version, name);
    assert.equal(reply.eventState, state, name);
  }
});

function sourceFiles() {
  return (readdirSync(source, { recursive: true }) as string[])
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".ts") && file !== declaration);
}

test("the declared markup hooks are exactly the hooks the recorded wall pages carry", () => {
  const carried = new Set(Object.values(recordedFiles("wall-pages/")).flatMap((page) => page.match(/data-[a-z-]+/g) ?? []));

  assert.deepEqual(Object.values(wallHooks).sort(), [...carried].sort());
});

test("no markup, request-handling or browser source names a markup hook or a declared form field outside the declaration", () => {
  const fields = Object.values(wallFormFields).join("|");
  const bareNames = [
    /(?<![\w-])data-[a-z][a-z-]*/g, // a hook as an attribute or in a selector
    /\.dataset\.\w+/g, // a hook read through the element's dataset
    new RegExp(String.raw`name=\\?"(?:${fields})\\?"`, "g"), // a form field in markup or in a selector
    new RegExp(String.raw`\.elements\.(?:${fields})\b`, "g"), // a form field read from its form
    new RegExp(String.raw`\bform\.get\("(?:${fields})"\)`, "g"), // a form field read from what the form posted
  ];
  const files = sourceFiles();
  assert.ok(files.includes("event-editor.ts") && files.includes("browser/calendar-snapshot.ts"), "The source was not found");

  const found = files.flatMap((file) => {
    const text = readFileSync(new URL(file, source), "utf8");
    return bareNames.flatMap((name) => text.match(name) ?? []).map((name) => `${file}: ${name}`);
  });

  assert.deepEqual(found, []);
});

test("no markup, request-handling or browser source spells a wall display address outside the one declaration of them", () => {
  const addresses = "browser/wall-addresses.ts";
  const files = [...sourceFiles(), declaration].filter((file) => file !== addresses);
  assert.match(readFileSync(new URL(addresses, source), "utf8"), /"\/wall"/, "The declaration was not found");

  const found = files.flatMap((file) =>
    (readFileSync(new URL(file, source), "utf8").match(/\/wall(?![\w-])[^\s"'`<]*/g) ?? []).map((address) => `${file}: ${address}`));

  assert.deepEqual(found, []);
});

// The names by which a script reaches the browser's storage, timers, network and connectivity signals.
const browserReach = /\b(?:localStorage|sessionStorage|indexedDB|setTimeout|setInterval|clearTimeout|clearInterval|fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|navigator|onLine)\b|["'`](?:online|offline|storage)["'`]/g;
// The only source that may use them: the connection module's browser adapters, the service worker, and the
// wiring that hands the small page behaviours (server address, pairing approval, event type fields) their page.
const reachesBrowser = ["browser/wall-connection-browser.ts", "browser/disconnected-calendar.worker.ts", "browser/wall-page-behaviours.ts"];
// Node's own use of one of the names: how long the HTTP server lets a socket stay idle, and how long a wall
// display's password check waits its turn.
const notTheBrowsers: Record<string, string[]> = { "server.ts": ["setTimeout"], "administration.ts": ["setTimeout", "clearTimeout"] };

test("browser storage, timers, network requests and connectivity events are used only by the browser adapters, the service worker and the page behaviours' wiring", () => {
  const files = [...sourceFiles(), declaration];
  const uses = (file: string) => readFileSync(new URL(file, source), "utf8").match(browserReach) ?? [];
  for (const file of reachesBrowser) assert.notDeepEqual(uses(file), [], `${file} was expected to reach the browser`);

  const found = files.filter((file) => !reachesBrowser.includes(file)).flatMap((file) =>
    uses(file).filter((name) => !notTheBrowsers[file]?.includes(name)).map((name) => `${file}: ${name}`));

  assert.deepEqual(found, []);
});

test("each page shown to a wall display without access carries the hook that clears the kept snapshot", async () => {
  const { pages } = await rendered();

  for (const name of ["connect", "pairing-code", "display-access-required"]) {
    assert.equal(pages[name].split(wallHooks.clearCalendarSnapshot).length - 1, 1, name);
  }
  const others = Object.keys(pages).filter((name) => pages[name].includes(wallHooks.clearCalendarSnapshot));
  assert.deepEqual(others.sort(), ["connect", "display-access-required", "pairing-code"]);
});

test("a wall page's only scripts are the wall script, inline on the month view and at its address elsewhere, and the disconnected calendar page's own", async () => {
  const { pages } = await rendered();
  const scripts = Object.fromEntries(Object.entries(sorted(pages)).map(([name, page]) => [name, page.match(/<script[^>]*>/g) ?? []]));
  const wallScriptAtItsAddress = ['<script src="/wall/client.js" defer>'];

  assert.deepEqual(scripts, {
    "add-form": wallScriptAtItsAddress,
    "add-form-after-refused-series": wallScriptAtItsAddress,
    "changed-occurrence-details": wallScriptAtItsAddress,
    "connect": wallScriptAtItsAddress,
    "delete-confirmation": wallScriptAtItsAddress,
    "delete-confirmation-after-stale-delete": wallScriptAtItsAddress,
    "disconnected-calendar": ["<script>"],
    "display-access-required": wallScriptAtItsAddress,
    "edit-form": wallScriptAtItsAddress,
    "edit-form-after-stale-save": wallScriptAtItsAddress,
    "event-details": wallScriptAtItsAddress,
    "make-this-repeat-form": wallScriptAtItsAddress,
    "month-view": ["<script>"],
    "month-view-with-recurrence-exceptions": ["<script>"],
    "month-view-with-series": ["<script>"],
    "occurrence-cancellation": wallScriptAtItsAddress,
    "occurrence-cancellation-after-stale-cancellation": wallScriptAtItsAddress,
    "occurrence-details": wallScriptAtItsAddress,
    "occurrence-form": wallScriptAtItsAddress,
    "occurrence-form-after-stale-save": wallScriptAtItsAddress,
    "pairing-code": wallScriptAtItsAddress,
    "series-deletion-confirmation": wallScriptAtItsAddress,
    "series-deletion-confirmation-after-stale-deletion": wallScriptAtItsAddress,
    "series-deletion-confirmation-after-too-many-wrong-passwords": wallScriptAtItsAddress,
    "series-deletion-confirmation-after-wrong-password": wallScriptAtItsAddress,
    "series-form": wallScriptAtItsAddress,
    "series-form-after-review-cancel": wallScriptAtItsAddress,
    "series-form-after-stale-save": wallScriptAtItsAddress,
    "series-form-after-too-many-wrong-passwords": wallScriptAtItsAddress,
    "series-form-after-wrong-password": wallScriptAtItsAddress,
    "series-form-from-cancelled-occurrence": wallScriptAtItsAddress,
    "series-review": wallScriptAtItsAddress,
    "series-review-after-too-many-wrong-passwords": wallScriptAtItsAddress,
    "series-review-after-wrong-password": wallScriptAtItsAddress,
  });
});

test("a hook gives the selector and the dataset key that browser code finds it by", () => {
  assert.equal(hookSelector(wallHooks.pairedCalendar), "[data-paired-calendar]");
  assert.equal(hookDataKey(wallHooks.pairedCalendar), "pairedCalendar");
  assert.equal(hookDataKey(wallHooks.detailsCanEdit), "canEdit");
});

test("the declaration can be linked into a browser script", () => {
  const script = linkBrowserScript("wall-markup.ts");

  assert.match(script, /^const wallHooks = /m);
  assert.doesNotMatch(script, /^(?:import|export)\b/m);
});
