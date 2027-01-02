import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { Script } from "node:vm";
import { linkBrowserScript } from "../src/browser-script.ts";
import { changeReplyStatus, readChangeReply } from "../src/browser/change-reply.ts";
import { hookDataKey, hookSelector, wallFormFields, wallHooks } from "../src/browser/wall-markup.ts";
import { wallRenderings, type PageScript } from "./wall-renderings.ts";
import { assertRecorded, recorded, recordedFiles as recordedIn } from "./wall-recording.ts";

const source = new URL("../src/", import.meta.url);
const declaration = "browser/wall-markup.ts";

function recordedFiles(kind: "wall-pages/" | "snapshot-replies/" | "change-replies/") {
  return recordedIn(recorded, kind);
}

let rendering: ReturnType<typeof wallRenderings> | undefined;
// Rendered once: both comparisons read the same household on the same day.
function rendered() {
  return rendering ??= wallRenderings();
}

function sorted(texts: Record<string, string>) {
  return Object.fromEntries(Object.entries(texts).sort(([a], [b]) => a < b ? -1 : 1));
}

test("every wall page is rendered byte for byte as it is recorded", async () => {
  const { pages } = await rendered();

  assertRecorded(recorded, "wall-pages/", pages);
});

test("the snapshot reply is byte for byte what it was, with an event state only when an event was asked about", async () => {
  const { replies } = await rendered();

  assertRecorded(recorded, "snapshot-replies/", replies);
  assert.deepEqual(Object.keys(JSON.parse(replies["no-event"])),
    ["version", "title", "month", "calendarHtml", "refreshedAt", "expiresAt", "householdTimezone", "canEdit", "revision", "appearance", "idleSettings", "perimeterHtml"]);
  // A display whose profile filter hides something is answered with the same keys and the same version.
  assert.deepEqual(Object.keys(JSON.parse(replies["filtered-display"])), Object.keys(JSON.parse(replies["no-event"])));
  assert.equal(JSON.parse(replies["filtered-display"]).version, JSON.parse(replies["no-event"]).version);
  // The regions come after every key the reply had before them, the event state among them (#142).
  for (const state of ["current", "changed", "missing", "restricted"]) {
    assert.deepEqual(Object.keys(JSON.parse(replies[`event-${state}`])).slice(-2), ["eventState", "perimeterHtml"], state);
    assert.equal(JSON.parse(replies[`event-${state}`]).eventState, state, state);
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

test("each change reply is byte for byte what is recorded, one for each outcome each kind of form can have and one current-state reply for an event, one for a list and one for a meal slot, with the declared keys of its outcome, and a stale one carries what the recorded stale page shows", async () => {
  const { changeReplies, pages } = await rendered();

  assertRecorded(recorded, "change-replies/", changeReplies);
  // The wire names: `outcome` first, then what that outcome carries. A deletion has nothing to validate.
  const keys = {
    applied: ["outcome", "location"], invalid: ["outcome", "message"], stale: ["outcome", "message", "currentEventHtml", "revision"],
    missing: ["outcome"], "not-permitted": ["outcome"], paused: ["outcome", "message"],
  };
  // Every form that saves also carries in its stale reply what it says after the answer to its own save was lost (#453,
  // #456). A deletion does not.
  const staleKeysWithLostAnswer = ["outcome", "message", "messageAfterLostAnswer", "currentEventHtml", "revision"];
  assert.deepEqual(Object.keys(keys).sort(), Object.keys(changeReplyStatus).sort());
  const outcomes = Object.keys(keys) as (keyof typeof keys)[];
  const calendar = /^\/wall\/calendar\?month=2027-0[67]&saved=random$/;
  // The lists forms the script sends are refused as not permitted only when the display is not paired, as every
  // change is: that reply is recorded for the calendar's forms.
  const list = /^\/wall\/lists\/view\?list=[0-9a-f-]{36}$/;
  const listOutcomes = outcomes.filter((outcome) => outcome !== "not-permitted");
  const forms = {
    "edit-form": { outcomes, stalePage: "edit-form-after-stale-save", location: calendar },
    "delete-confirmation": {
      outcomes: outcomes.filter((outcome) => outcome !== "invalid"), stalePage: "delete-confirmation-after-stale-delete", location: calendar,
    },
    "occurrence-form": { outcomes, stalePage: "occurrence-form-after-stale-save", location: calendar },
    "occurrence-cancellation": {
      outcomes: outcomes.filter((outcome) => outcome !== "invalid"), stalePage: "occurrence-cancellation-after-stale-cancellation", location: calendar,
    },
    "rename-list-form": { outcomes: listOutcomes, stalePage: "rename-list-form-after-stale-save", location: list },
    "item-form": { outcomes: listOutcomes, stalePage: "item-form-after-stale-save", location: list },
    // A meal slot's form, as the lists forms, returns to the week of the slot it saved (#178).
    "meal-slot-form": { outcomes: listOutcomes, stalePage: "meal-slot-form-after-stale-save", location: /^\/wall\/meals\?week=2027-06-06$/ },
  };
  const saysLostAnswer = new Set(["edit-form", "occurrence-form", "rename-list-form", "item-form", "meal-slot-form"]);
  const expected = Object.entries(forms).flatMap(([form, { outcomes: has }]) => has.map((outcome) => `${form}-${outcome}`));
  // One current-event reply (#105): the answer to a GET that asks for JSON to the edit form's own address.
  // And one for a list (#173): the answer to a GET that asks for JSON to the rename form's own address. And one for a
  // meal slot (#178), to a GET that asks for JSON to the slot form's own address.
  assert.deepEqual(Object.keys(changeReplies).sort(),
    [...expected, "edit-form-current-event", "rename-list-form-current-list", "meal-slot-form-current-entry"].sort());
  assert.equal(changeReplies["rename-list-form-current-list"], changeReplies["rename-list-form-stale"]);
  assert.equal(changeReplies["meal-slot-form-current-entry"], changeReplies["meal-slot-form-stale"]);
  // The event has not changed between the two, so the current-event reply is byte for byte the reply to the refused save:
  // the stale page's message, the content of its current-event panel and the revision the form must carry next.
  assert.equal(changeReplies["edit-form-current-event"], changeReplies["edit-form-stale"]);
  assert.equal(JSON.parse(changeReplies["edit-form-current-event"]).outcome, "stale");
  assert.deepEqual(readChangeReply(changeReplies["edit-form-current-event"]), JSON.parse(changeReplies["edit-form-current-event"]));

  const unescaped = (text: string) => text.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  for (const [form, { outcomes: has, stalePage, location }] of Object.entries(forms)) {
    for (const outcome of has) {
      const name = `${form}-${outcome}`;
      const reply = JSON.parse(changeReplies[name]);
      assert.equal(reply.outcome, outcome, name);
      // The rename form's missing reply is about a list that is gone, which it says, as the item form's would be.
      if (name === "rename-list-form-missing") assert.deepEqual(reply, { outcome, message: "List no longer available." }, name);
      else assert.deepEqual(Object.keys(reply), outcome === "stale" && saysLostAnswer.has(form) ? staleKeysWithLostAnswer : keys[outcome], name);
      // The reader the wall script uses takes the reply as the server sent it.
      assert.deepEqual(readChangeReply(changeReplies[name]), reply, name);
    }
    // The stale reply and the recorded stale page were answered to the same post: the message is the page's error
    // line, the current event is the content of the page's panel, and the revision is the one the page's form holds.
    const stale = JSON.parse(changeReplies[`${form}-stale`]);
    const page = pages[stalePage];
    assert.equal(stale.message, unescaped(page.match(/<p class="error" role="alert" id="page-error" data-mutation-error>([^<]+)<\/p>/)?.[1] ?? ""), form);
    assert.equal(stale.currentEventHtml, page.match(/<div(?: class="[^"]*")? data-reviewed-event>([\s\S]*?)<\/div>/)?.[1].trim(), form);
    assert.equal(stale.revision, page.match(/name="revision" value="([^"]+)"/)?.[1], form);
    assert.match(JSON.parse(changeReplies[`${form}-applied`]).location, location, form);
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
// The only source that may use them: the connection module's browser adapters, the kiosk link's, those that reckon the built-in screensaver's rounds, the service worker, and the
// wiring that hands the small page behaviours (server address, pairing approval, event type fields, an all-day event's length) their page.
const reachesBrowser = ["browser/wall-connection-browser.ts", "browser/disconnected-calendar.worker.ts", "browser/wall-page-behaviours.ts", "browser/kiosk-link-browser.ts", "browser/falling-reckoner-browser.ts"];
// Uses of one of the names that are not the browser's own: how long the HTTP server lets a socket stay idle, and how long a wall
// display's password check waits its turn, the health command's pause before it asks the server again, how long a command waits for a line at its prompt, the
// backup scheduler's wait for its next check, the waits of the packaged client's two programs that power the screen, and of its launcher, which watches over Firefox,
// how long the address of a wall display that waits to pair is held, and the name of the Sec-Fetch-Site header, by which
// administration tells a request sent by a page of another origin.
const notTheBrowsers: Record<string, string[]> = {
  "server.ts": ["setTimeout"], "administration.ts": ["setTimeout", "clearTimeout", "fetch"], "command.ts": ["setTimeout", "clearTimeout"],
  "backup-schedule.ts": ["setTimeout", "clearTimeout"], "display-pairing.ts": ["setTimeout", "clearTimeout"],
  "client/idle-session.ts": ["setTimeout"], "client/kiosk-idle.ts": ["setTimeout"],
  "client/launcher.ts": ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  // The names of the timers that a screensaver plugin is left.
  "screensaver-frame.ts": ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  // Of the worker of a screensaver plugin, which it keeps to functions.
  "browser/screensaver-prelude.worker.ts": ["setTimeout", "setInterval"],
};
const allowedNames: Record<string, string[]> = {
  ...notTheBrowsers,
  // The browser's: the scripts that stand in for a wall script that failed, and so can be handed nothing by it, wait for a
  // browser that began to leave the page and may not leave it after all (#468, #498).
  "browser/page-read.ts": ["setTimeout"],
  // Such a script also asks once a minute whether the server answers, and marks that it opens its page again by itself (#497).
  "browser/calendar-fallback.ts": ["setTimeout", "fetch", "sessionStorage"],
};

test("browser storage, timers, network requests and connectivity events are used only by the browser adapters, the service worker and the page behaviours' wiring", () => {
  const files = [...sourceFiles(), declaration];
  const uses = (file: string) => readFileSync(new URL(file, source), "utf8").match(browserReach) ?? [];
  for (const file of reachesBrowser) assert.notDeepEqual(uses(file), [], `${file} was expected to reach the browser`);

  const found = files.filter((file) => !reachesBrowser.includes(file)).flatMap((file) =>
    uses(file).filter((name) => !allowedNames[file]?.includes(name)).map((name) => `${file}: ${name}`));

  assert.deepEqual(found, []);
});

test("each page shown to a wall display without access carries the hook that clears the kept snapshot", async () => {
  const { pages } = await rendered();

  for (const name of ["connect", "pairing-code", "pairing-code-expired", "display-access-required"]) {
    assert.equal(pages[name].split(wallHooks.clearCalendarSnapshot).length - 1, 1, name);
  }
  const others = Object.keys(pages).filter((name) => pages[name].includes(wallHooks.clearCalendarSnapshot));
  assert.deepEqual(others.sort(), ["connect", "display-access-required", "pairing-code", "pairing-code-expired"]);
});

test("no wall page has a style attribute", async () => {
  for (const [name, page] of Object.entries((await rendered()).pages)) assert.doesNotMatch(page, /\sstyle=/i, name);
});

test("a wall page's only scripts are the wall script, inline on a calendar view, which has one in its head that waits for the stylesheet and one that says the calendar is not shown without the wall script, an event page over one, which waits for the stylesheet too, the lists pages, the meal plan and the chores page and at its address elsewhere, the disconnected calendar page's own, and the layout editor's at its address, which the layout editor at the wall display carries after the wall script, and before an event form the one that shows it without the wall script", async () => {
  const { pages } = await rendered();
  const scripts = Object.fromEntries(Object.entries(sorted(pages)).map(([name, page]) => [name, page.match(/<script[^>]*>/g) ?? []]));
  const wallScriptAtItsAddress = ['<script src="/wall/client.js" defer>'];
  // The first does nothing: with it the page has no body until its stylesheet has arrived (#466). The second shows the
  // form should the wall script not get as far (#417).
  const withFormFallback = ["<script>", "<script data-form-fallback>", "<script>"];
  const eventDetailsScripts = ["<script>", "<script>"];
  const layoutEditorScriptAtItsAddress = ['<script src="/layout-editor.js" defer>'];
  // The first is the one of an event page. The second says that the
  // calendar is not shown should the wall script not get as far as showing it (#468).
  const calendarViewScripts = ["<script>", "<script data-calendar-fallback>", "<script>"];
  const bothAtTheirAddresses = [...wallScriptAtItsAddress, ...layoutEditorScriptAtItsAddress];

  assert.deepEqual(scripts, {
    "about": wallScriptAtItsAddress,
    "add-form": withFormFallback,
    "add-form-after-refused-series": withFormFallback,
    "add-form-with-profiles": withFormFallback,
    "agenda-view": calendarViewScripts,
    "agenda-view-busy-only": calendarViewScripts,
    "agenda-view-with-meals": calendarViewScripts,
    "agenda-view-with-profiles": calendarViewScripts,
    "changed-occurrence-details": eventDetailsScripts,
    "connect": wallScriptAtItsAddress,
    "day-view": calendarViewScripts,
    "day-view-busy-only": calendarViewScripts,
    "day-view-with-meals": calendarViewScripts,
    "day-view-with-profiles": calendarViewScripts,
    "delete-confirmation": withFormFallback,
    "delete-confirmation-after-stale-delete": withFormFallback,
    "disconnected-calendar": ["<script>"],
    "display-access-required": wallScriptAtItsAddress,
    "edit-form": withFormFallback,
    "edit-form-after-stale-save": withFormFallback,
    "edit-form-from-agenda": withFormFallback,
    "event-details": eventDetailsScripts,
    "event-details-with-profiles": eventDetailsScripts,
    "layout-editor": layoutEditorScriptAtItsAddress,
    "layout-editor-after-refused-save": layoutEditorScriptAtItsAddress,
    "make-this-repeat-form": withFormFallback,
    "item-form": wallScriptAtItsAddress,
    "item-form-after-stale-save": wallScriptAtItsAddress,
    "list-deletion-confirmation": wallScriptAtItsAddress,
    "list-deletion-confirmation-after-stale-deletion": wallScriptAtItsAddress,
    "list-deletion-confirmation-after-too-many-wrong-passwords": wallScriptAtItsAddress,
    "list-deletion-confirmation-after-wrong-password": wallScriptAtItsAddress,
    "meal-plan": ["<script>"],
    "chores-empty": ["<script>"],
    "chores-open": ["<script>"],
    "chores-completed": ["<script>"],
    "chores-due-and-overdue": ["<script>"],
    "chores-skipped": ["<script>"],
    "chores-grouped": ["<script>"],
    "chores-filtered": ["<script>"],
    "meal-slot-form": wallScriptAtItsAddress,
    "meal-slot-form-after-stale-save": wallScriptAtItsAddress,
    "meal-slot-form-after-stale-save-against-a-cleared-slot": wallScriptAtItsAddress,
    "list-page": ["<script>"],
    "list-page-after-stale-move": ["<script>"],
    "lists-index": ["<script>"],
    "lists-index-empty": ["<script>"],
    "month-view": calendarViewScripts,
    "month-view-with-crowded-dates": calendarViewScripts,
    "month-view-calendar-only": calendarViewScripts,
    "month-view-with-meals": calendarViewScripts,
    "month-view-with-meals-widget": calendarViewScripts,
    "month-view-with-empty-meals-widget": calendarViewScripts,
    "month-view-with-profile-filter": calendarViewScripts,
    "month-view-with-profile-hidden": calendarViewScripts,
    "month-view-with-profiles": calendarViewScripts,
    "month-view-with-wall-pin": calendarViewScripts,
    "month-view-with-lists-widgets": calendarViewScripts,
    "month-view-with-recurrence-exceptions": calendarViewScripts,
    "month-view-with-night-hours": calendarViewScripts,
    "month-view-with-screensaver-plugin": calendarViewScripts,
    "month-view-with-series": calendarViewScripts,
    "occurrence-cancellation": withFormFallback,
    "occurrence-cancellation-after-stale-cancellation": withFormFallback,
    "occurrence-details": eventDetailsScripts,
    "occurrence-details-from-agenda": eventDetailsScripts,
    "occurrence-form": withFormFallback,
    "occurrence-form-after-stale-save": withFormFallback,
    "occurrence-form-with-profiles": withFormFallback,
    "pairing-code": wallScriptAtItsAddress,
    "pairing-code-expired": wallScriptAtItsAddress,
    "remove-checked-confirmation": wallScriptAtItsAddress,
    "rename-list-form": wallScriptAtItsAddress,
    "rename-list-form-after-stale-save": wallScriptAtItsAddress,
    "series-deletion-confirmation": withFormFallback,
    "series-deletion-confirmation-after-stale-deletion": withFormFallback,
    "series-deletion-confirmation-after-too-many-wrong-passwords": withFormFallback,
    "series-deletion-confirmation-after-wrong-password": withFormFallback,
    "series-form": withFormFallback,
    "series-form-after-review-cancel": withFormFallback,
    "series-form-after-stale-save": withFormFallback,
    "series-form-after-too-many-wrong-passwords": withFormFallback,
    "series-form-after-wrong-password": withFormFallback,
    "series-form-from-cancelled-occurrence": withFormFallback,
    "series-form-with-profiles": withFormFallback,
    "series-review": withFormFallback,
    "series-review-after-too-many-wrong-passwords": withFormFallback,
    "series-review-after-wrong-password": withFormFallback,
    "series-review-with-profiles": withFormFallback,
    "week-view": calendarViewScripts,
    "week-view-busy-only": calendarViewScripts,
    "week-view-with-meals": calendarViewScripts,
    "week-view-with-profile-hidden": calendarViewScripts,
    "week-view-with-profiles": calendarViewScripts,
    "wall-layout-editor": bothAtTheirAddresses,
    "wall-layout-editor-after-wrong-pin": bothAtTheirAddresses,
    "wall-layout-editor-in-refusal-period": bothAtTheirAddresses,
    "wall-layout-editor-without-wall-pin": wallScriptAtItsAddress,
  });
});

/** Whether the browser would read this as a script. Nothing of it is run. */
function isScript(text: string) {
  try {
    new Script(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Those of the names that a script declares in the scope it shares with the page's other scripts. The language has no
 * script that declares a name there, in whichever way, and declares it again with `let`. So this needs nothing of how an
 * engine keeps the names of a script that ran, which differs between versions of Node. Each half of the names is asked
 * about only when the script declares one of the whole. A function inside a block is not found.
 */
function declaredAmong(names: string[], script: string): string[] {
  if (names.length === 0 || isScript(`${script}\nlet ${names.join(", ")};`)) return [];
  if (names.length === 1) return names;
  const half = names.length / 2;
  return [...declaredAmong(names.slice(0, half), script), ...declaredAmong(names.slice(half), script)];
}

/** The names that both scripts declare in the scope they share. */
function declaredByBoth(earlier: string, later: string) {
  for (const script of [earlier, later]) assert.ok(isScript(script), "Expected a script");
  const words = (script: string) => new Set(script.match(/[A-Za-z_$][\w$]*/g));
  const inLater = words(later);
  // A word of the language is no name in the browser source, which is strict.
  const names = [...words(earlier)].filter((word) => inLater.has(word) && isScript(`"use strict"; let ${word};`));
  return declaredAmong(declaredAmong(names, later), earlier);
}

/** The names that two scripts of one page both declare in the scope they share, with the page and the two scripts. */
function namesDeclaredTwice(pages: Record<string, PageScript[]>) {
  const known = new Map<string, string[]>();
  const bothDeclare = (earlier: string, later: string) => {
    const pair = JSON.stringify([earlier, later]);
    const names = known.get(pair) ?? declaredByBoth(earlier, later);
    known.set(pair, names);
    return names;
  };
  return Object.entries(pages).flatMap(([page, scripts]) => scripts.flatMap((later, index) => scripts.slice(0, index).flatMap((earlier) => {
    const both = bothDeclare(earlier.text, later.text);
    return both.length > 0 ? [`${page}: ${earlier.script} and ${later.script} both declare ${both.join(", ")}`] : [];
  })));
}

test("no two scripts of a wall page declare the same name in the scope they share, where the browser may refuse the later one whole", async () => {
  const { pages, scripts } = await rendered();
  assert.deepEqual(Object.keys(scripts), Object.keys(pages));
  assert.deepEqual(scripts["wall-layout-editor"].map(({ script }) => script), ["/wall/client.js", "/layout-editor.js"]);

  assert.deepEqual(namesDeclaredTwice(scripts), []);
});

test("a name that two scripts of one page share is found whichever way each declares it, two functions of one name among them, and not one that a script keeps in a scope of its own", () => {
  const declared = (first: string, second: string) => namesDeclaredTwice({ page: [{ script: "first", text: first }, { script: "second", text: second }] });
  const found = ["page: first and second both declare shown"];

  assert.deepEqual(declared("function shown() {}", "function shown() {}"), found);
  assert.deepEqual(declared("const shown = 1;", "document.title; const shown = 2;"), found);
  assert.deepEqual(declared("const { title: shown } = document;", "class shown {}"), found);
  assert.deepEqual(declared("var shown = 1;", "async function shown() {}"), found);
  assert.deepEqual(declared("let shown;", "(() => {\nconst shown = 1;\n})();"), []);
  assert.deepEqual(declared("let shown;", "let hidden; shown = 1;"), []);
  for (const declaration of [
    "function shown() {}", "async function shown() {}", "function* shown() {}", "var shown = 1;", "let shown;", "const shown = 1;", "class shown {}",
    "const { title: shown } = document;", "const [hidden, shown] = [1, 2];",
  ]) {
    assert.deepEqual(declared(declaration, "let shown;"), found, declaration);
    assert.deepEqual(declared("let shown;", declaration), found, declaration);
    assert.deepEqual(declared(declaration, "shown = 1; { let shown; } (() => { var shown; })();"), [], declaration);
  }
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
