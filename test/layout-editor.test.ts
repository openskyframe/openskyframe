// The layout editor in household administration: requests to the application's handler. What is observed is the
// editor's page, the stored layout and its revision, and the next calendar page.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { dropOutcome } from "../src/browser/layout-drag.ts";
import { defaultRegions, prepareWallLayout, type RegionLayout, type RegionName } from "../src/wall-layout.ts";
import { registeredWidgetTypes, type WidgetType } from "../src/wall-widgets.ts";
import { editorButtons, editorFields, editorWidgets, pressed } from "./layout-editor-form.ts";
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
    /** Stores events directly in the household's native calendar, as another writer of the household database would. */
    storeEvents(statements: string) {
      withDatabase(directory, (database) => database.exec(statements));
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
  return Object.fromEntries(Array.from(page.matchAll(/<fieldset class="layout-region"[^>]*>\s*<legend>(\w+) region<\/legend>([\s\S]*?)<\/fieldset>/g),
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
    ["a switch's value other than on or off", { "right.1.option.tapReturnsToToday": "maybe" }],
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
  for (const control of [
    "Move Clock later in the right region", "Move Up next earlier in the right region", "Move Up next later in the right region",
    "Move Today earlier in the right region", "Move Clock from the right region to the top region", "Move Today from the right region to the left region",
    "Set size and options of Clock in the right region", "Set size and options of Up next in the right region", "Set size of Today in the right region",
    "Size of Clock in the right region", "Tap returns to today for Clock in the right region", "Size of Up next in the right region",
    "Look ahead for Up next in the right region", "Size of Today in the right region",
    "Apply the Right rail preset", "Apply the Top strip preset", "Apply the Left agenda preset", "Restore the default layout",
  ]) assert.ok(names.includes(control), `Expected a control named “${control}”`);
  assert.deepEqual(names.filter((name, index) => names.indexOf(name) !== index), []);
});

test("the household administration page leads to the layout editor", async (t) => {
  const home = await household(t);
  const page = await (await home.send("/admin", home.admin)).text();
  assert.match(page, /<a href="\/admin\/layout">Edit the wall layout<\/a>/);
});

test("“Move later” and “Move earlier” change the order in the draft, the first widget has no “Move earlier” and the last no “Move later”, and after Save the calendar page shows the widgets in the saved order", async (t) => {
  const home = await household(t);
  let page = await home.open();
  const ordering = (shown: string) => editorButtons(shown).map(({ name }) => name).filter((name) => /^Move .* (earlier|later) in the right region$/.test(name));
  assert.deepEqual(ordering(page), [
    "Move Clock later in the right region", "Move Up next earlier in the right region", "Move Up next later in the right region",
    "Move Today earlier in the right region",
  ]);

  page = await home.step(page, "Move Clock later in the right region");
  assert.deepEqual(regionsShown(page).right.widgets, ["Up next", "Clock", "Today"]);
  page = await home.step(page, "Move Today earlier in the right region");
  assert.deepEqual(regionsShown(page).right.widgets, ["Up next", "Today", "Clock"]);
  assert.deepEqual(ordering(page), [
    "Move Up next later in the right region", "Move Today earlier in the right region", "Move Today later in the right region",
    "Move Clock earlier in the right region",
  ]);
  // A post asking to move the first widget earlier, or the last later, is no action the editor has.
  for (const action of ["move-earlier:right:1", "move-later:right:3"]) {
    const refused = await home.post(editor, [...editorFields(page), ["action", action]], home.admin);
    assert.equal(refused.status, 400, action);
  }
  assert.equal(home.storedLayout().revision, "default");

  assert.equal((await home.press(page, "Save wall layout")).status, 303);

  assert.deepEqual(calendarRegions(await home.calendar()), { right: ["upcoming", "agenda", "clock"] });
});

test("moving a widget to another region keeps its options, gives it a size its type supports there when its present size is not one, and is not offered for a region whose orientation its type does not declare", async (t) => {
  const home = await household(t);
  let page = await home.open();
  const moves = (shown: string, widget: string) => editorButtons(shown).map(({ name }) => name).filter((name) => name.startsWith(`Move ${widget} from `));
  assert.deepEqual(moves(page, "Today"), ["Move Today from the right region to the left region"]);
  assert.deepEqual(moves(page, "Clock"), [
    "Move Clock from the right region to the top region", "Move Clock from the right region to the bottom region",
    "Move Clock from the right region to the left region",
  ]);

  page = await home.step(page, "Set size and options of Clock in the right region", { "right.1.size": "medium", "right.1.option.tapReturnsToToday": "off" });
  page = await home.step(page, "Set size and options of Up next in the right region", { "right.2.size": "large", "right.2.option.lookAhead": "30-days" });
  page = await home.step(page, "Move Clock from the right region to the top region");
  page = await home.step(page, "Move Up next from the right region to the left region");

  const fields = Object.fromEntries(editorFields(page));
  // The clock is small in a row, the one size it has there; Up next keeps large in the other column.
  assert.deepEqual([fields["top.1.type"], fields["top.1.size"], fields["top.1.option.tapReturnsToToday"]], ["clock", "small", "off"]);
  assert.deepEqual([fields["left.1.type"], fields["left.1.size"], fields["left.1.option.lookAhead"]], ["upcoming", "large", "30-days"]);
  assert.deepEqual(regionsShown(page).right.widgets, ["Today"]);
  assert.deepEqual(moves(page, "Clock"), [
    "Move Clock from the top region to the right region", "Move Clock from the top region to the bottom region",
    "Move Clock from the top region to the left region",
  ]);
  page = await home.step(page, "Move Up next from the left region to the bottom region");
  assert.deepEqual([Object.fromEntries(editorFields(page))["bottom.1.size"], Object.fromEntries(editorFields(page))["bottom.1.option.lookAhead"]], ["medium", "30-days"]);

  // A post moving the agenda to a region of a row, which its type does not declare, moves nothing.
  const refused = await home.post(editor, [...editorFields(page), ["action", "move:right:1:top"]], home.admin);
  assert.equal(refused.status, 400);
  const shown = await refused.text();
  assert.match(shown, /Today cannot be placed in the top region\./);
  assert.deepEqual([regionsShown(shown).right.widgets, regionsShown(shown).top.widgets], [["Today"], ["Clock"]]);
  assert.equal(home.storedLayout().revision, "default");
});

test("a widget dragged to a place in a region gives the same draft as the move buttons pressed in turn, and dropped on a region that does not accept its type gives no step", async (t) => {
  const home = await household(t);
  const listed = (page: string, name: string) => {
    const widget = editorWidgets(page).find((each) => each.name === name);
    assert.ok(widget, `Expected the editor to list ${name}`);
    return widget;
  };
  /** The draft after the drop given, posted as the editor's script posts it. */
  async function dropped(page: string, name: string, region: string, before: number) {
    const outcome = dropOutcome(listed(page, name), region, before);
    assert.ok(outcome && "action" in outcome, `Expected dropping ${name} in the ${region} region before ${before} to give a step`);
    const response = await home.post(editor, [...editorFields(page), ["action", outcome.action]], home.admin);
    assert.equal(response.status, 200, outcome.action);
    return response.text();
  }
  async function pressedInTurn(page: string, ...buttons: string[]) {
    for (const button of buttons) page = await home.step(page, button);
    return page;
  }

  const opened = await home.open();
  assert.deepEqual(editorWidgets(opened).map(({ region, name, movesTo }) => [region, name, movesTo]), [
    ["right", "Clock", ["top", "bottom", "left"]], ["right", "Up next", ["top", "bottom", "left"]], ["right", "Today", ["left"]],
  ]);
  const twoRegions = await home.step(opened, "Move Clock from the right region to the left region");
  const drops: { from: string; drop: [string, string, number]; buttons: string[]; shows: Partial<Record<RegionName, string[]>> }[] = [
    { from: opened, drop: ["Today", "right", 0], buttons: ["Move Today earlier in the right region", "Move Today earlier in the right region"],
      shows: { right: ["Today", "Clock", "Up next"] } },
    { from: opened, drop: ["Clock", "right", 3], buttons: ["Move Clock later in the right region", "Move Clock later in the right region"],
      shows: { right: ["Up next", "Today", "Clock"] } },
    { from: opened, drop: ["Clock", "right", 2], buttons: ["Move Clock later in the right region"], shows: { right: ["Up next", "Clock", "Today"] } },
    { from: opened, drop: ["Up next", "left", 0], buttons: ["Move Up next from the right region to the left region"],
      shows: { right: ["Clock", "Today"], left: ["Up next"] } },
    { from: twoRegions, drop: ["Today", "left", 0], buttons: ["Move Today from the right region to the left region", "Move Today earlier in the left region"],
      shows: { right: ["Up next"], left: ["Today", "Clock"] } },
    { from: twoRegions, drop: ["Up next", "left", 1], buttons: ["Move Up next from the right region to the left region"],
      shows: { right: ["Today"], left: ["Clock", "Up next"] } },
  ];
  for (const { from, drop, buttons, shows } of drops) {
    const byDrag = await dropped(from, ...drop);
    const byButtons = await pressedInTurn(from, ...buttons);
    assert.deepEqual(editorFields(byDrag), editorFields(byButtons), drop.join(" "));
    for (const [region, widgets] of Object.entries(shows)) assert.deepEqual(regionsShown(byDrag)[region].widgets, widgets, drop.join(" "));
  }

  // Dropped where it is, a widget asks for nothing.
  for (const before of [1, 2]) assert.equal(dropOutcome(listed(opened, "Up next"), "right", before), undefined);
  // The agenda's type declares no size in a row: dropped on the top region it gives no step, and the editor's own sentence.
  const refused = dropOutcome(listed(opened, "Today"), "top", 0);
  assert.deepEqual(refused, { refusal: "Today cannot be placed in the top region." });
  const byButton = await home.post(editor, [...editorFields(opened), ["action", "move:right:3:top"]], home.admin);
  assert.match(await byButton.text(), /<p class="error" role="alert" id="page-error">Today cannot be placed in the top region\.<\/p>/);
  // A drop step the editor's script never posts is no action the editor has.
  for (const action of ["drop:right:2:right:2", "drop:right:1:right:4", "drop:right:1:left:2", "drop:right:1:left:0", "drop:right:3:top:1"]) {
    const response = await home.post(editor, [...editorFields(opened), ["action", action]], home.admin);
    assert.equal(response.status, 400, action);
  }
  assert.equal(home.storedLayout().revision, "default");
});

// Noon on Thursday, June 10, 2027, in Chicago.
const noon = () => Date.UTC(2027, 5, 10, 17);

/** Events stored directly in the household's native calendar: each a title and its start, for half an hour. */
function events(...starts: [string, number][]) {
  return `INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES ${starts.map(([title, start], index) =>
    `('event-${index}', 'timed', '${new Date(start).toISOString()}', '${new Date(start + 30 * 60_000).toISOString()}', '${title}', '', '', 'America/Chicago')`).join(",")};`;
}

/** The titles of the entries Up next shows on a calendar page. */
function upNextShown(page: string) {
  const widget = page.match(/<section class="widget" data-widget="upcoming"[\s\S]*?<\/section>/)?.[0];
  assert.ok(widget, "Expected the Up next widget");
  return Array.from(widget.matchAll(/<li ([^>]*)>([\s\S]*?)<\/li>/g)).filter(([, attributes]) => !/\shidden(?=[\s>]|$)/.test(` ${attributes}`))
    .map(([, , entry]) => entry.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().replace(/^.* /, ""));
}

/** The values a select of the editor's form offers, in order. */
function sizesOffered(page: string, field: string) {
  const choice = page.match(new RegExp(`<select name="${field.replaceAll(".", "\\.")}">([\\s\\S]*?)</select>`))?.[1] ?? "";
  return Array.from(choice.matchAll(/<option value="([^"]*)"/g), ([, value]) => value);
}

test("the size choice for a widget lists only the sizes its type declares for its region's orientation, and a saved size changes how many entries Up next shows", async (t) => {
  const home = await household(t, { now: noon });
  home.storeEvents(events(...Array.from({ length: 8 }, (_, index): [string, number] => [`Event${index}`, Date.UTC(2027, 5, 10, 18 + index)])));
  let page = await home.open();
  assert.deepEqual(sizesOffered(page, "right.1.size"), ["small", "medium"]);
  assert.deepEqual(sizesOffered(page, "right.2.size"), ["small", "medium", "large"]);
  assert.deepEqual(sizesOffered(page, "right.3.size"), ["medium", "large"]);
  page = await home.step(page, "Move Up next from the right region to the top region");
  assert.deepEqual(sizesOffered(page, "top.1.size"), ["small", "medium"]);
  page = await home.step(page, "Move Clock from the right region to the bottom region");
  assert.deepEqual(sizesOffered(page, "bottom.1.size"), ["small"]);
  assert.deepEqual(upNextShown(await home.calendar()), ["Event0", "Event1", "Event2", "Event3"]);

  const saved = await home.press(await home.open(), "Save wall layout", { "right.2.size": "large" });

  assert.equal(saved.status, 303);
  assert.deepEqual(upNextShown(await home.calendar()), ["Event0", "Event1", "Event2", "Event3", "Event4", "Event5"]);
});

test("a saved look-ahead of “Today only” removes tomorrow's event from Up next, and a saved “Tap returns to today” off renders the clock without a link", async (t) => {
  const home = await household(t, { now: noon });
  home.storeEvents(events(["Swimming", Date.UTC(2027, 5, 10, 20)], ["Dentist", Date.UTC(2027, 5, 11, 14)]));
  const before = await home.calendar();
  assert.deepEqual(upNextShown(before), ["Swimming", "Dentist"]);
  assert.match(before, /<a class="clock" href="\/wall\/calendar" data-clock=/);

  const saved = await home.press(await home.open(), "Save wall layout", { "right.1.option.tapReturnsToToday": "off", "right.2.option.lookAhead": "today" });

  assert.equal(saved.status, 303);
  const after = await home.calendar();
  assert.deepEqual(upNextShown(after), ["Swimming"]);
  assert.match(after, /<div class="clock" data-clock=/);
  assert.doesNotMatch(after, /<a class="clock"/);
});

test("an option value outside its declared choices is refused at Save, and stores nothing", async (t) => {
  const home = await household(t);
  const page = await home.open();

  for (const changes of [{ "right.2.option.lookAhead": "14-days" }, { "right.1.option.tapReturnsToToday": "yes" }] as Record<string, string>[]) {
    const refused = await home.press(page, "Save wall layout", changes);
    assert.equal(refused.status, 400, JSON.stringify(changes));
    assert.match(await refused.text(), /cannot have “(14-days|yes)” for (Look ahead|Tap returns to today)/);
  }
  assert.equal(home.storedLayout().revision, "default");
  assert.deepEqual(home.storedLayout().regions.right.placements.map(({ options }) => options), [{}, {}, {}]);
});

test("applying a layout preset shows its regions and widgets as the draft, the stored layout and its revision are what they were, and Cancel leaves the stored layout as it was", async (t) => {
  const home = await household(t);
  const before = home.storedLayout();
  let page = await home.open();

  page = await home.step(page, "Apply the Top strip preset");
  assert.deepEqual(schematicOf(page), { regions: { top: { size: "medium", widgets: ["Clock", "Up next"] } }, bar: "bottom" });
  assert.deepEqual([regionsShown(page).top.on, regionsShown(page).right.on], [true, false]);
  page = await home.step(page, "Apply the Left agenda preset");
  assert.deepEqual(schematicOf(page), { regions: { left: { size: "wide", widgets: ["Clock", "Today"] } }, bar: "bottom" });
  assert.deepEqual([Object.fromEntries(editorFields(page))["left.1.size"], Object.fromEntries(editorFields(page))["left.2.size"]], ["medium", "large"]);
  assert.deepEqual(home.storedLayout(), before);

  const cancel = page.match(/<a class="cancel" href="([^"]+)">Cancel<\/a>/)?.[1];
  assert.equal(cancel, "/admin");
  assert.equal((await home.send(cancel, home.admin)).status, 200);
  assert.deepEqual(home.storedLayout(), before);
  assert.equal(home.storedLayout().revision, "default");
  assert.deepEqual(schematicOf(await home.open()).regions, { right: { size: "medium", widgets: ["Clock", "Up next", "Today"] } });
  assert.deepEqual(calendarRegions(await home.calendar()), { right: ["clock", "upcoming", "agenda"] });
});

test("applying a layout preset with the navigation bar at the top and calendar-only mode on leaves the bar at the top in the draft and after Save, and calendar-only mode on", async (t) => {
  const home = await household(t);
  assert.equal((await home.post("/wall/calendar-only", { calendarOnly: "on", returnTo: "/wall/calendar" }, home.wall)).status, 303);
  let page = await home.step(await home.open(), "Move the navigation bar", { navigation: "top" });

  page = await home.step(page, "Apply the Left agenda preset");

  assert.equal(schematicOf(page).bar, "top");
  assert.match(page, /<option value="top" selected>Top<\/option>/);
  assert.equal((await home.press(page, "Save wall layout")).status, 303);
  const stored = home.storedLayout();
  assert.equal(stored.navigation, "top");
  assert.deepEqual([stored.regions.left.on, stored.regions.right.on], [true, false]);
  assert.equal(stored.calendarOnly, true);
  const calendar = await home.calendar();
  assert.ok(calendar.indexOf('class="navigation-bar"') < calendar.indexOf("<main"), "Expected the bar before the calendar");
  assert.doesNotMatch(calendar, /<aside/);
});

test("“Restore default” then Save leaves calendar-only mode as it is", async (t) => {
  const home = await household(t);
  assert.equal((await home.post("/wall/calendar-only", { calendarOnly: "on", returnTo: "/wall/calendar" }, home.wall)).status, 303);
  const page = await home.step(await home.step(await home.open(), "Apply the Top strip preset"), "Restore the default layout");

  assert.equal((await home.press(page, "Save wall layout")).status, 303);

  assert.equal(home.storedLayout().calendarOnly, true);
});

test("after applying a layout preset, removing a widget acts on the preset's arrangement, and Save stores the result", async (t) => {
  const home = await household(t);
  let page = await home.step(await home.open(), "Apply the Top strip preset");

  page = await home.step(page, "Remove Clock from the top region");

  assert.deepEqual(schematicOf(page).regions, { top: { size: "medium", widgets: ["Up next"] } });
  assert.equal((await home.press(page, "Save wall layout")).status, 303);
  assert.deepEqual(calendarRegions(await home.calendar()), { top: ["upcoming"] });
  assert.deepEqual(home.storedLayout().regions.top.placements.map(({ type, size }) => [type, size]), [["upcoming", "medium"]]);
});

test("“Restore default” then Save gives a calendar page equal to that of a household that never stored a layout", async (t) => {
  const home = await household(t, { now: noon });
  const never = await household(t, { now: noon });
  const stripped = await home.step(await home.step(await home.open(), "Apply the Top strip preset"), "Move the navigation bar", { navigation: "top" });
  assert.equal((await home.press(stripped, "Save wall layout")).status, 303);
  assert.notDeepEqual(calendarRegions(await home.calendar()), calendarRegions(await never.calendar()));

  const restored = await home.step(await home.open(), "Restore the default layout");
  assert.equal(schematicOf(restored).bar, "bottom");
  assert.equal((await home.press(restored, "Save wall layout")).status, 303);

  // The revision is the stored layout's own, drawn anew by the Save; everything else on the page is the same.
  const withoutRevision = (page: string) => page.replace(/data-calendar-revision="[^"]*"/, 'data-calendar-revision=""');
  assert.equal(withoutRevision(await home.calendar()), withoutRevision(await never.calendar()));
});

test("after a native event is created and each layout preset is saved in turn, the month view still shows the event under every preset", async (t) => {
  const home = await household(t);
  assert.equal((await home.post("/admin/calendar", { visibility: "public", wallEditing: "on" }, home.admin)).status, 303);
  assert.equal((await home.post("/wall/events", {
    requestId: "5d0c8c2e-8b7e-4d3a-9a51-3f1f4f0c2a77", kind: "all-day", date: "2027-06-17", month: "2027-06", title: "Piano recital", notes: "", location: "",
  }, home.wall)).status, 303);

  for (const preset of ["Top strip", "Left agenda", "Right rail"]) {
    const page = await home.step(await home.open(), `Apply the ${preset} preset`);
    assert.equal((await home.press(page, "Save wall layout")).status, 303, preset);
    const month = (await home.calendar()).match(/<main[\s\S]*<\/main>/)?.[0] ?? "";
    assert.match(month, /Piano recital/, preset);
  }
});
