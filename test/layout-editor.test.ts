// The layout editor in household administration: requests to the application's handler. What is observed is the
// editor's page, the stored layout and its revision, and the next calendar page.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { defaultRegions, prepareWallLayout, type RegionLayout, type RegionName } from "../src/wall-layout.ts";
import { registeredWidgetTypes, type WidgetType } from "../src/wall-widgets.ts";
import { editorButtons, editorFields, pressed } from "./layout-editor-form.ts";
import { recordedPasswordCost, withDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

type Options = Parameters<typeof openAdministration>[0];

const editor = "/admin/layout";
const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";

/** A claimed household with one paired wall display and its administrator signed in, which a test may restart. */
async function household(t: TestContext, options: Partial<Options> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const open = () => openAdministration({ directory, origin, passwordCost: recordedPasswordCost, ...options });
  let app = open();
  t.after(() => app.close());
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | [string, string][], cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  let admin = cookieOf(await post("/sign-in", { password }));
  const wall = cookieOf(await post("/wall/connect", { serverUrl: origin + "/" }));
  const waiting = await (await send("/wall", wall)).text();
  await post("/admin/displays", { code: waiting.match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "" }, admin);
  const home = {
    send, post, wall,
    get admin() { return admin; },
    /** The editor as an administrator opens it. */
    async open() {
      const response = await send(editor, admin);
      assert.equal(response.status, 200);
      return response.text();
    },
    /** Presses a button of the editor's page, with the changes given made first, as the administrator. */
    press(page: string, button: string, changes: Record<string, string> = {}, cookie = admin) {
      return post(editor, pressed(page, button, changes), cookie);
    },
    /** Presses a button and expects the editor again, with the status given. */
    async step(page: string, button: string, changes: Record<string, string> = {}, status = 200): Promise<string> {
      const response = await home.press(page, button, changes);
      assert.equal(response.status, status, button);
      return response.text();
    },
    async calendar() {
      const response = await send("/wall/calendar?month=2027-06", wall);
      assert.equal(response.status, 200);
      return response.text();
    },
    /** Closes and reopens the household's data; the administrator signs in again. */
    async restart() {
      app.close();
      app = open();
      admin = cookieOf(await post("/sign-in", { password }));
    },
    /** The layout as it is stored, read through a connection of its own, as another reader of the household database would. */
    storedLayout() {
      return withDatabase(directory, (database) => prepareWallLayout(database).read());
    },
    /** Stores the regions given directly in the household's data, as another writer of the household database would. */
    storeRegions(regions: Partial<Record<RegionName, RegionLayout>>) {
      withDatabase(directory, (database) => prepareWallLayout(database).storeRegions({ ...defaultRegions, ...regions }));
    },
  };
  return home;
}

test("the layout editor is answered 403 without an administrator session, for reading and for every post", async (t) => {
  const home = await household(t);
  const page = await home.open();
  const buttons = editorButtons(page).map(({ name }) => name);
  assert.ok(buttons.length >= 8, `Expected the editor's buttons, found ${buttons.join(", ")}`);

  for (const cookie of ["", home.wall]) {
    assert.equal((await home.send(editor, cookie)).status, 403);
    for (const button of buttons) assert.equal((await home.press(page, button, {}, cookie)).status, 403, button);
  }
  assert.equal(home.storedLayout().revision, "default");
});

/** Each region as the editor shows it: whether it is on, its units used and total, its size, and its widgets' remove buttons. */
function regionsShown(page: string) {
  return Object.fromEntries(Array.from(page.matchAll(/<fieldset class="layout-region">\s*<legend>(\w+) region<\/legend>([\s\S]*?)<\/fieldset>/g),
    ([, region, body]) => {
      const [, state, used, total] = body.match(/<p class="layout-units">(On|Off): (\d+) of (\d+) units used<\/p>/) ?? [];
      return [region.toLowerCase(), {
        on: state === "On", used: Number(used), total: Number(total),
        size: body.match(/<option value="([^"]+)" selected>/)?.[1],
        widgets: Array.from(body.matchAll(/aria-label="Remove ([^"]+) from the \w+ region"/g), ([, name]) => name),
      }];
    }));
}

/** The schematic's regions, each with the titles of its widgets in order, and where its navigation bar is drawn. */
function schematicOf(page: string) {
  const frame = page.match(/<div class="schematic-frame">([\s\S]*?)<\/figure>/)?.[1] ?? "";
  return {
    regions: Object.fromEntries(Array.from(frame.matchAll(/<div class="schematic-region schematic-(\w+) schematic-size-(\w+)">([\s\S]*?)<\/div>/g),
      ([, region, size, body]) => [region, { size, widgets: Array.from(body.matchAll(/<span class="schematic-widget[^"]*">([^<]*)<\/span>/g), ([, title]) => title) }])),
    bar: frame.indexOf("schematic-bar") < frame.indexOf("schematic-calendar") ? "top" : "bottom",
  };
}

test("each draft step is answered with the editor showing the new draft, and the stored layout and its revision are what they were", async (t) => {
  const home = await household(t);
  const before = home.storedLayout();
  let page = await home.open();
  assert.equal(regionsShown(page).top.on, false);

  page = await home.step(page, "Turn on the top region");
  assert.equal(regionsShown(page).top.on, true);
  page = await home.step(page, "Turn off the right region");
  assert.equal(regionsShown(page).right.on, false);
  page = await home.step(page, "Set size of the top region", { "top.size": "tall" });
  assert.equal(regionsShown(page).top.size, "tall");
  page = await home.step(page, "Remove Up next from the right region");
  assert.deepEqual(regionsShown(page).right.widgets, ["Clock", "Today"]);
  page = await home.step(page, "Add widget to the top region", { "top.add": "upcoming" });
  assert.deepEqual(regionsShown(page).top.widgets, ["Up next"]);
  page = await home.step(page, "Move the navigation bar", { navigation: "top" });
  assert.equal(schematicOf(page).bar, "top");
  assert.match(page, /<option value="top" selected>Top<\/option>/);

  assert.deepEqual(home.storedLayout(), before);
  assert.equal(before.revision, "default");
});

test("each region's used and total units, and the schematic's regions and widget titles, match the draft", async (t) => {
  const home = await household(t);
  let page = await home.open();
  assert.deepEqual(schematicOf(page), { regions: { right: { size: "medium", widgets: ["Clock", "Up next", "Today"] } }, bar: "bottom" });
  assert.deepEqual(regionsShown(page).right, { on: true, used: 7, total: 8, size: "medium", widgets: ["Clock", "Up next", "Today"] });

  page = await home.step(page, "Turn on the top region");
  page = await home.step(page, "Remove Up next from the right region");
  page = await home.step(page, "Add widget to the top region", { "top.add": "upcoming" });

  // A top region at medium height leaves a side region 7 units; Up next takes 4 of a row's 12 at medium.
  const shown = regionsShown(page);
  assert.deepEqual([shown.top.used, shown.top.total], [4, 12]);
  assert.deepEqual([shown.right.used, shown.right.total], [4, 7]);
  assert.deepEqual([shown.left.used, shown.left.total, shown.left.on], [0, 7, false]);
  assert.deepEqual(schematicOf(page), {
    regions: { top: { size: "medium", widgets: ["Up next"] }, right: { size: "medium", widgets: ["Clock", "Today"] } }, bar: "bottom",
  });
});

/** The regions of a calendar page, each with its widgets' types in order. */
function calendarRegions(page: string) {
  return Object.fromEntries(Array.from(page.matchAll(/<aside class="region" data-region="([^"]+)"[^>]*>([\s\S]*?)<\/aside>/g),
    ([, region, body]) => [region, Array.from(body.matchAll(/<section class="widget" data-widget="([^"]+)"/g), ([, type]) => type)]));
}

test("Save of a valid draft stores it, the next calendar page shows it, and it survives closing and reopening the household's data", async (t) => {
  const home = await household(t);
  let page = await home.open();
  page = await home.step(page, "Turn on the top region");
  page = await home.step(page, "Remove Up next from the right region");
  page = await home.step(page, "Add widget to the top region", { "top.add": "upcoming" });

  const saved = await home.press(page, "Save wall layout", { navigation: "top" });

  assert.equal(saved.status, 303);
  const confirmed = await (await home.send(saved.headers.get("location") ?? "", home.admin)).text();
  assert.match(confirmed, /<p role="status">Wall layout saved\./);
  assert.deepEqual(regionsShown(confirmed).top.widgets, ["Up next"]);
  const expected = { top: ["upcoming"], right: ["clock", "agenda"] };
  assert.deepEqual(calendarRegions(await home.calendar()), expected);
  assert.ok((await home.calendar()).indexOf('class="navigation-bar"') < (await home.calendar()).indexOf("<main"), "Expected the bar before the calendar");
  assert.notEqual(home.storedLayout().revision, "default");

  await home.restart();

  assert.deepEqual(calendarRegions(await home.calendar()), expected);
  assert.equal(home.storedLayout().navigation, "top");
});

test("Save of a draft whose right region needs more units than it has stores nothing, and shows the editor with the draft intact and a sentence naming the region, its capacity and what its widgets need", async (t) => {
  const home = await household(t);
  let page = await home.open();
  page = await home.step(page, "Turn on the top region");
  page = await home.step(page, "Turn on the bottom region");

  const refused = await home.press(page, "Save wall layout");

  assert.equal(refused.status, 400);
  const shown = await refused.text();
  assert.match(shown, /<li>The right region holds 6 units and its widgets need 7\. Removing or shrinking a widget, or turning off a region, will fix it\.<\/li>/);
  assert.deepEqual([regionsShown(shown).top.on, regionsShown(shown).bottom.on], [true, true]);
  assert.deepEqual(regionsShown(shown).right.widgets, ["Clock", "Up next", "Today"]);
  assert.equal(home.storedLayout().revision, "default");
  assert.deepEqual(calendarRegions(await home.calendar()), { right: ["clock", "upcoming", "agenda"] });
});

test("turning on a top region that leaves a full side region over capacity lists that problem in the editor before Save", async (t) => {
  const home = await household(t);
  home.storeRegions({ right: { on: true, size: "medium", placements: [
    { type: "clock", size: "medium", options: {} }, { type: "upcoming", size: "medium", options: {} }, { type: "agenda", size: "medium", options: {} },
  ] } });
  let page = await home.open();
  assert.doesNotMatch(page, /class="layout-problems"/);

  page = await home.step(page, "Turn on the top region");

  assert.match(page, /<li>The right region holds 7 units and its widgets need 8\. /);
});

/** The labels a region's "Add widget" choice offers, in order. */
function offered(page: string, region: RegionName) {
  const choice = page.match(new RegExp(`<select name="${region}\\.add">([\\s\\S]*?)</select>`))?.[1] ?? "";
  return Array.from(choice.matchAll(/<option value="[^"]*">([^<]*)<\/option>/g), ([, label]) => label);
}

test("“Add widget” for the top region does not offer the agenda, and no region offers a type placed as often as it allows or whose availability test fails", async (t) => {
  const plain = { options: [], render: () => ({ state: "ready" as const, content: "<p>Ready.</p>" }), keptWhileDisconnected: false, examples: [] };
  const lists: WidgetType = {
    ...plain, type: "lists", title: "List", fits: { column: { small: 1 }, row: { small: 2 } }, available: () => true, repeatableBy: "list",
    options: [{ name: "list", label: "List", kind: "choice", default: "shopping",
      values: () => [{ value: "shopping", label: "Shopping" }, { value: "packing", label: "Packing" }] }],
  };
  const chores: WidgetType = { ...plain, type: "chores", title: "Chores", fits: { column: { small: 1 }, row: { small: 2 } }, available: () => false };
  const home = await household(t, { widgetTypes: [...registeredWidgetTypes, lists, chores] });
  let page = await home.open();

  assert.deepEqual(offered(page, "top"), ["List: Shopping", "List: Packing"]);
  page = await home.step(page, "Remove Today from the right region");
  assert.deepEqual(offered(page, "top"), ["List: Shopping", "List: Packing"]);
  assert.deepEqual(offered(page, "left"), ["Today", "List: Shopping", "List: Packing"]);
  page = await home.step(page, "Add widget to the left region", { "left.add": "lists:packing" });
  assert.deepEqual(offered(page, "bottom"), ["List: Shopping"]);
  assert.deepEqual(regionsShown(page).left.widgets, ["List: Packing"]);
  page = await home.step(page, "Add widget to the left region", { "left.add": "lists:shopping" });
  assert.deepEqual(offered(page, "left"), ["Today"]);
  assert.deepEqual(offered(page, "top"), []);
  assert.match(page, /No widget is left to add to the top region\./);
  // The same post again, offering what is no longer offered, adds nothing.
  const again = await home.press(page, "Add widget to the left region", { "left.add": "lists:shopping" });
  assert.equal(again.status, 400);
  assert.deepEqual(regionsShown(await again.text()).left.widgets, ["List: Packing", "List: Shopping"]);
});

test("Save with a held revision that is no longer the stored one stores nothing, shows the draft with a notice that the layout was changed elsewhere, and a second Save from that page stores it", async (t) => {
  const home = await household(t);
  const held = await home.step(await home.open(), "Turn on the left region");
  const elsewhere = await home.press(await home.open(), "Save wall layout", { navigation: "top" });
  assert.equal(elsewhere.status, 303);
  const changed = home.storedLayout();

  const stale = await home.press(held, "Save wall layout");

  assert.equal(stale.status, 409);
  const shown = await stale.text();
  assert.match(shown, /The wall layout was changed elsewhere after this editor was opened\./);
  assert.equal(regionsShown(shown).left.on, true);
  assert.match(shown, /<option value="bottom" selected>/);
  assert.deepEqual(home.storedLayout(), changed);

  assert.equal((await home.press(shown, "Save wall layout")).status, 303);
  const stored = home.storedLayout();
  assert.equal(stored.regions.left.on, true);
  assert.equal(stored.navigation, "bottom");
});

test("Save of a draft equal to the stored layout stores nothing and the revision is what it was", async (t) => {
  const home = await household(t);
  const unchanged = await home.press(await home.open(), "Save wall layout");
  assert.equal(unchanged.status, 303);
  assert.equal(home.storedLayout().revision, "default");
  assert.match(await (await home.send(unchanged.headers.get("location") ?? "", home.admin)).text(), /Nothing to save/);

  // A draft that is changed and changed back is equal too, and so is a stored layout saved again.
  await home.press(await home.open(), "Save wall layout", { navigation: "top" });
  const revision = home.storedLayout().revision;
  let page = await home.open();
  page = await home.step(page, "Turn on the left region");
  page = await home.step(page, "Turn off the left region");
  assert.equal((await home.press(page, "Save wall layout")).status, 303);
  assert.equal(home.storedLayout().revision, revision);
});

test("a posted draft naming an unknown type, region, size or option value is refused and stores nothing", async (t) => {
  const home = await household(t);
  const page = await home.open();

  for (const [about, changes] of [
    ["an unknown type", { "right.1.type": "dragon" }],
    ["an unknown region", { "middle.on": "on" }],
    ["an unknown region size", { "right.size": "huge" }],
    ["a top region size in a side region", { "right.size": "tall" }],
    ["an unknown widget size", { "right.2.size": "huge" }],
    ["an unknown option", { "right.2.option.colour": "red" }],
    ["an unknown option value", { "right.2.option.lookAhead": "forever" }],
    ["an unknown navigation position", { navigation: "left" }],
  ] as const) {
    for (const button of ["Save wall layout", "Turn on the top region"]) {
      const response = await home.press(page, button, changes);
      assert.equal(response.status, 400, `${about}, ${button}`);
      assert.match(await response.text(), /<h1>Wall layout not changed<\/h1>/, about);
    }
  }
  assert.equal(home.storedLayout().revision, "default");
});

test("every control of the editor has an accessible name that tells it apart from its siblings, as the two widgets of one region show", async (t) => {
  const home = await household(t);
  const page = await home.open();
  const buttons = editorButtons(page).map(({ name }) => name);
  const fields = Array.from(page.matchAll(/<label>([^<]+)<select/g), ([, label]) => label);
  const links = Array.from(page.matchAll(/<a [^>]*>([^<]+)<\/a>/g), ([, text]) => text);
  const names = [...buttons, ...fields, ...links];

  assert.ok(buttons.includes("Remove Clock from the right region"));
  assert.ok(buttons.includes("Remove Up next from the right region"));
  assert.deepEqual(names.filter((name, index) => names.indexOf(name) !== index), []);
});

test("the household administration page leads to the layout editor", async (t) => {
  const home = await household(t);
  const page = await (await home.send("/admin", home.admin)).text();
  assert.match(page, /<a href="\/admin\/layout">Edit the wall layout<\/a>/);
});
