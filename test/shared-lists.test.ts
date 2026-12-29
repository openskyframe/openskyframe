import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import {
  carriedCalendarUrl, carriedCalendarView, carryingCalendarView, disconnectedCalendarViewUrl, disconnectedPageReturnView,
} from "../src/browser/wall-addresses.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import { updateHoldFile } from "../src/updates.ts";
import { recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, writeDatabase } from "./recorded-household.ts";
import { linksOf, origin, password, postedBy, withFields, type Fields } from "./series-fixture.ts";

const lists = "/wall/lists";

/** A claimed household with one paired wall display and nothing on its lists. */
async function listsHousehold(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  // The household's clock, which each check of an item moves on by a second unless a test moves it itself.
  let clock = Date.UTC(2027, 5, 10, 17);
  const open = () => openAdministration({ directory, origin, passwordCost: 1024, now: () => clock });
  let app = open();
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | Fields, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(wall);
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.ok(code);
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);

  /** Opens a page with a form and reads what its first form, or the form with the id given, would post. */
  async function open_(path: string, id?: string) {
    const opened = await send(path, wall);
    assert.equal(opened.status, 200, path);
    const page = await opened.text();
    return { page, ...postedBy(page, { id }) };
  }
  /** Fills the index's create form with a name and posts it. */
  async function createList(name: string) {
    const { path, fields } = await open_(lists);
    return post(path, withFields(fields, { name }), wall);
  }
  /** Creates a list and gives its page's address. */
  async function listAddress(name: string) {
    const created = await createList(name);
    assert.equal(created.status, 303, name);
    return created.headers.get("location") ?? "";
  }
  /** Fills a list page's add form with a text and posts it. */
  async function addItem(address: string, text: string) {
    const { path, fields } = await open_(address, "add-item");
    return post(path, withFields(fields, { text }), wall);
  }
  /** Presses the control of a list page that has the accessible name given, such as "Check off Milk", as the browser sends it. */
  async function press(address: string, name: string, page?: string) {
    clock += 1_000;
    const { path, fields } = pressed(page ?? await (await send(address, wall)).text(), name);
    return post(path, fields, wall);
  }

  return {
    directory, admin, wall, send, post, open: open_, createList, listAddress, addItem, press,
    /** Moves the household's clock on by a second. */
    later() {
      clock += 1_000;
    },
    /** Moves the household's clock on by the milliseconds given. */
    advance(milliseconds: number) {
      clock += milliseconds;
    },
    page: async (address: string) => (await send(address, wall)).text(),
    index: async () => (await send(lists, wall)).text(),
    restart() {
      app.close();
      app = open();
    },
  };
}

/** The lists the index shows: each one's name and what it says about its unchecked items. */
function listsShown(page: string) {
  return Array.from(page.matchAll(/<span class="list-name">([^<]*)<\/span> <span class="unchecked-count">([^<]*)<\/span>/g),
    ([, name, count]) => ({ name, count }));
}

/** A list page's unchecked items, in the order shown. */
function itemsShown(page: string) {
  const list = page.match(/<ol class="list-items">([\s\S]*?)<\/ol>/)?.[1] ?? "";
  return Array.from(list.matchAll(/<li><span class="item-text">([^<]*)<\/span>/g), ([, text]) => text);
}

/** A list page's checked items, in the order shown, under the heading of their section. */
function checkedShown(page: string) {
  const list = page.match(/<h2>Checked items<\/h2>\s*<ol class="list-items checked-items">([\s\S]*?)<\/ol>/)?.[1] ?? "";
  return Array.from(list.matchAll(/<li><span class="item-text"><s>([^<]*)<\/s><\/span>/g), ([, text]) => text);
}

/** The form of the control with the accessible name given, and the fields it posts. */
function pressed(page: string, name: string) {
  const form = Array.from(page.matchAll(/<form method="post" action="([^"]+)">([\s\S]*?)<\/form>/g))
    .find(([, , content]) => content.includes(`aria-label="${name}"`));
  assert.ok(form, `Expected a control named ${name}`);
  const fields: Fields = Array.from(form[2].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g), ([, field, value]) => [field, value]);
  return { path: form[1].replaceAll("&amp;", "&"), fields };
}

/** The revision of every stored list, and when each stored item was checked. */
function stored(directory: string) {
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  try {
    return {
      revisions: database.prepare("SELECT id, revision FROM shared_lists ORDER BY id").all().map((row) => ({ ...row })),
      checks: database.prepare("SELECT text, checked_at FROM shared_list_items ORDER BY position").all().map((row) => ({ ...row })),
    };
  } finally {
    database.close();
  }
}

/** The value of the field with a name on a page. */
function fieldValue(page: string, name: string) {
  return page.match(new RegExp(`<input name="${name}"[^>]* value="([^"]*)"`))?.[1];
}

function errorOf(page: string) {
  return page.match(/<p class="error" role="alert" id="page-error"(?: data-mutation-error)?>([^<]*)<\/p>/)?.[1];
}

test("Lists from a paired wall display is the index, which says there are no lists when there are none", async (t) => {
  const home = await listsHousehold(t);

  const response = await home.send(lists, home.wall);
  const page = await response.text();

  assert.equal(response.status, 200);
  assert.match(page, /<h1>Lists<\/h1>/);
  assert.match(page, /The household has no lists yet\./);
  assert.deepEqual(listsShown(page), []);
});

test("a valid name creates a list and redirects to its page, and the index then shows it with no unchecked items", async (t) => {
  const home = await listsHousehold(t);

  const created = await home.createList("  Groceries ");

  assert.equal(created.status, 303);
  const address = created.headers.get("location") ?? "";
  assert.match(address, /^\/wall\/lists\/view\?list=[0-9a-f-]{36}$/);
  const page = await (await home.send(address, home.wall)).text();
  assert.match(page, /<h1 data-stored-content="heading">Groceries<\/h1>/);
  assert.match(page, /This list has no items yet\./);
  assert.deepEqual(listsShown(await home.index()), [{ name: "Groceries", count: "0 unchecked items" }]);
  assert.match(await home.index(), new RegExp(`<a href="${address.replace("?", "\\?")}"><span class="list-name">Groceries</span>`));
});

test("a name that is empty after trimming, longer than 80 characters or another list's name in another case is refused with status 400, the name kept, and no list created", async (t) => {
  const home = await listsHousehold(t);
  await home.listAddress("Groceries");
  const longest = "L".repeat(79) + "é";

  for (const [typed, error] of [
    ["   ", "Enter a list name of 1 to 80 characters."],
    [longest + "x", "Enter a list name of 1 to 80 characters."],
    ["GROCERIES", "Another list is already named Groceries. Choose a name no other list has."],
  ]) {
    const refused = await home.createList(typed);
    const page = await refused.text();
    assert.equal(refused.status, 400, typed);
    assert.equal(fieldValue(page, "name"), typed, typed);
    assert.equal(errorOf(page), error, typed);
  }
  assert.deepEqual(listsShown(await home.index()).map(({ name }) => name), ["Groceries"]);
  // Eighty characters, one of them outside ASCII, is a name a list can have.
  assert.equal((await home.createList(longest)).status, 303);
});

test("the create form posted twice with one request identifier and name creates one list, and with another name is refused with status 409 and the name kept", async (t) => {
  const home = await listsHousehold(t);
  const { path, fields } = await home.open(lists);

  const first = await home.post(path, withFields(fields, { name: "Packing" }), home.wall);
  const second = await home.post(path, withFields(fields, { name: "Packing" }), home.wall);
  const other = await home.post(path, withFields(fields, { name: "Holiday" }), home.wall);

  assert.equal(first.status, 303);
  assert.equal(second.status, 303);
  assert.equal(second.headers.get("location"), first.headers.get("location"));
  assert.equal(other.status, 409);
  const page = await other.text();
  assert.equal(fieldValue(page, "name"), "Holiday");
  assert.equal(errorOf(page), "This form already created a different list. Review the name before creating it again.");
  assert.notEqual(postedBy(page).fields.find(([name]) => name === "requestId")?.[1], fields.find(([name]) => name === "requestId")?.[1]);
  assert.deepEqual(listsShown(await home.index()).map(({ name }) => name), ["Packing"]);
});

test("an item posted to a list is added after every item there, and the list page it redirects to has an empty add field", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");

  for (const text of ["Milk", "Bread", "  Eggs  "]) {
    const added = await home.addItem(address, text);
    assert.equal(added.status, 303, text);
    assert.equal(added.headers.get("location"), address, text);
  }

  const page = await (await home.send(address, home.wall)).text();
  assert.deepEqual(itemsShown(page), ["Milk", "Bread", "Eggs"]);
  assert.equal(fieldValue(page, "text"), "");
  assert.match(page, /3 unchecked items/);
  assert.deepEqual(listsShown(await home.index()), [{ name: "Groceries", count: "3 unchecked items" }]);
});

test("an item that is empty after trimming or longer than 200 characters is refused with status 400, the text kept, and nothing added", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");
  const longest = "m".repeat(199) + "ü";

  for (const typed of [" \t ", longest + "!"]) {
    const refused = await home.addItem(address, typed);
    const page = await refused.text();
    assert.equal(refused.status, 400, typed);
    assert.equal(fieldValue(page, "text"), typed, typed);
    assert.equal(errorOf(page), "Enter an item of 1 to 200 characters.", typed);
    assert.deepEqual(itemsShown(page), []);
  }
  assert.deepEqual(itemsShown(await (await home.send(address, home.wall)).text()), []);
  assert.equal((await home.addItem(address, longest)).status, 303);
});

/** The attributes of the field with a name on a page. */
function fieldTag(page: string, name: string) {
  return page.match(new RegExp(`<input name="${name}"[^>]*>`))?.[0] ?? "";
}

test("a refused item, and a refused list name, marks its field in error, described by the error and focused, so that the error is announced with it; a page without an error marks no field", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");

  for (const [refused, name, help] of [
    [await home.addItem(address, "m".repeat(201)), "text", "item-text-help"],
    [await home.createList("   "), "name", "list-name-help"],
  ] as const) {
    const page = await refused.text();
    assert.equal(refused.status, 400, name);
    assert.match(fieldTag(page, name), new RegExp(` aria-describedby="page-error ${help}" aria-invalid="true" autofocus`), name);
    assert.equal(page.match(/ aria-invalid="true"/g)?.length, 1, name);
  }
  for (const [page, name] of [[await (await home.send(address, home.wall)).text(), "text"], [await home.index(), "name"]] as const) {
    assert.doesNotMatch(fieldTag(page, name), /aria-invalid|autofocus|page-error/, name);
  }
});

test("the add form posted twice with one request identifier and text adds one item, and with another text is refused with status 409 and the text kept", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");
  const { path, fields } = await home.open(address, "add-item");

  const first = await home.post(path, withFields(fields, { text: "Milk" }), home.wall);
  const second = await home.post(path, withFields(fields, { text: "Milk" }), home.wall);
  const other = await home.post(path, withFields(fields, { text: "Cheese" }), home.wall);

  assert.equal(first.status, 303);
  assert.equal(second.status, 303);
  assert.equal(second.headers.get("location"), address);
  assert.equal(other.status, 409);
  const page = await other.text();
  assert.equal(fieldValue(page, "text"), "Cheese");
  assert.equal(errorOf(page), "This form already added a different item. Review the text before adding it again.");
  assert.deepEqual(itemsShown(await (await home.send(address, home.wall)).text()), ["Milk"]);
});

test("the 101st list and the 501st item of a list are refused with status 400 and a message naming the limit", async (t) => {
  const home = await listsHousehold(t);
  // The page with the form is opened once, and each list and item is sent as the form opened anew would send it, with a
  // request id of its own: opening a page that grows with each would take most of the time.
  let address = "";
  const create = await home.open(lists);
  for (let count = 1; count <= 100; count += 1) {
    const created = await home.post(create.path, withFields(create.fields, { requestId: randomUUID(), name: `List ${count}` }), home.wall);
    assert.equal(created.status, 303);
    address = created.headers.get("location") ?? "";
  }
  const add = await home.open(address, "add-item");
  for (let count = 1; count <= 500; count += 1) {
    assert.equal((await home.post(add.path, withFields(add.fields, { requestId: randomUUID(), text: `Item ${count}` }), home.wall)).status, 303);
  }

  const list = await home.createList("List 101");
  const item = await home.addItem(address, "Item 501");

  assert.equal(list.status, 400);
  const listPage = await list.text();
  assert.equal(errorOf(listPage), "The household has the largest number of lists, 100, so no other list can be created.");
  assert.equal(fieldValue(listPage, "name"), "List 101");
  assert.equal(item.status, 400);
  const itemPage = await item.text();
  assert.equal(errorOf(itemPage), "This list has the largest number of items, 500, so no other item can be added.");
  assert.equal(fieldValue(itemPage, "text"), "Item 501");
  assert.equal(listsShown(await home.index()).length, 100);
  assert.equal(itemsShown(await (await home.send(address, home.wall)).text()).length, 500);
});

test("every lists address answers a wall display that is not paired, one whose pairing was revoked, and a household that is not claimed, as the calendar's addresses do", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");
  const create = await home.open(lists);
  const add = await home.open(address, "add-item");
  const requests = () => [
    home.send(lists, home.wall), home.send(address, home.wall),
    home.post(create.path, withFields(create.fields, { name: "Packing" }), home.wall),
    home.post(add.path, withFields(add.fields, { text: "Milk" }), home.wall),
  ];
  const calendar = () => home.send("/wall/calendar", home.wall);
  const answer = async (response: Response | Promise<Response>) => {
    const sent = await response;
    const page = await sent.text();
    return { status: sent.status, location: sent.headers.get("location"), clears: page.includes("data-clear-calendar-snapshot"), groceries: page.includes("Groceries") };
  };

  // Without a wall display's credential at all.
  for (const [path, fields] of [[lists, undefined], [address, undefined], [create.path, create.fields], [add.path, add.fields]] as const) {
    const sent = await answer(fields ? home.post(path, fields) : home.send(path));
    assert.deepEqual(sent, { ...await answer(home.send("/wall/calendar")), groceries: false }, path);
  }
  // A paired display whose pairing is revoked between rendering a form and posting it.
  assert.equal((await home.post("/admin/displays/revoke", { displayId: "1" }, home.admin)).status, 303);
  const revokedCalendar = await answer(calendar());
  assert.deepEqual(revokedCalendar, { status: 303, location: "/wall", clears: false, groceries: false });
  const [index, page, created, added] = await Promise.all(requests().map(answer));
  assert.deepEqual(index, revokedCalendar);
  assert.deepEqual(page, revokedCalendar);
  for (const refused of [created, added]) assert.deepEqual(refused, { status: 403, location: null, clears: true, groceries: false });
  assert.deepEqual(listsShown(await home.index()), []);
});

test("a household that is not claimed answers every lists address as it answers the calendar", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const app = openAdministration({ directory, origin, passwordCost: 1024 });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const answer = async (request: Request) => {
    const sent = await app.handle(request);
    return { status: sent.status, clears: (await sent.text()).includes("data-clear-calendar-snapshot") };
  };
  const calendar = await answer(new Request(origin + "/wall/calendar"));

  assert.deepEqual(calendar, { status: 403, clears: true });
  for (const path of [lists, "/wall/lists/view?list=00000000-0000-4000-8000-000000000000", "/wall/lists/rename?list=00000000-0000-4000-8000-000000000000",
    "/wall/lists/items/edit?list=00000000-0000-4000-8000-000000000000&item=00000000-0000-4000-8000-000000000000"]) {
    assert.deepEqual(await answer(new Request(origin + path)), calendar, path);
  }
  for (const [path, fields] of [[lists, { requestId: "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a", name: "Groceries" }],
    ["/wall/lists/items", { list: "00000000-0000-4000-8000-000000000000", requestId: "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a", text: "Milk" }],
    ["/wall/lists/rename", { list: "00000000-0000-4000-8000-000000000000", revision: "out-of-date", name: "Groceries" }],
    ["/wall/lists/items/edit", { list: "00000000-0000-4000-8000-000000000000", item: "00000000-0000-4000-8000-000000000000", revision: "out-of-date", text: "Milk" }],
  ] as const) {
    assert.deepEqual(await answer(new Request(origin + path, { method: "POST", headers: { Origin: origin }, body: new URLSearchParams(fields) })), calendar, path);
  }
});

test("a list page or an item posted to a list that does not exist is answered with status 404 and a link back to Lists", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");
  const { path, fields } = await home.open(address, "add-item");

  for (const response of [
    await home.send("/wall/lists/view?list=00000000-0000-4000-8000-000000000000", home.wall),
    await home.send("/wall/lists/view", home.wall),
    await home.post(path, withFields(fields, { list: "00000000-0000-4000-8000-000000000000", text: "Milk" }), home.wall),
  ]) {
    assert.equal(response.status, 404);
    const page = await response.text();
    assert.deepEqual(linksOf(page), [{ name: "Return to Lists", href: "/wall/lists" }]);
    assert.doesNotMatch(page, /Groceries/);
  }
  assert.deepEqual(itemsShown(await (await home.send(address, home.wall)).text()), []);
});

test("a list or an item posted while writes are paused is refused with status 503, the draft kept, and nothing stored", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");
  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });

  const list = await home.createList("Packing");
  const item = await home.addItem(address, "Milk");

  assert.equal(list.status, 503);
  assert.equal(fieldValue(await list.text(), "name"), "Packing");
  assert.equal(item.status, 503);
  assert.equal(fieldValue(await item.text(), "text"), "Milk");
  rmSync(join(home.directory, updateHoldFile));
  assert.deepEqual(listsShown(await home.index()), [{ name: "Groceries", count: "0 unchecked items" }]);
});

test("after the store is closed and opened again, the index and a list page are rendered as before", async (t) => {
  const home = await listsHousehold(t);
  const groceries = await home.listAddress("Groceries");
  await home.listAddress("Packing");
  for (const text of ["Milk", "Bread", "Eggs"]) await home.addItem(groceries, text);
  const comparable = (page: string) => page.replace(/(name="requestId" value=")[0-9a-f-]{36}"/, '$1random"');
  const before = { index: comparable(await home.index()), list: comparable(await (await home.send(groceries, home.wall)).text()) };

  home.restart();

  assert.equal(comparable(await home.index()), before.index);
  assert.equal(comparable(await (await home.send(groceries, home.wall)).text()), before.list);
  assert.deepEqual(itemsShown(before.list), ["Milk", "Bread", "Eggs"]);
});

test("a database at the schema version before shared lists is brought forward at start and then shows an empty index", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-16"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  const response = await app.handle(new Request(origin + lists, { headers: { Cookie: recordedWall } }));

  assert.equal(response.status, 200);
  assert.match(await response.text(), /The household has no lists yet\./);
});

test("the recorded database at the schema version of shared lists serves its lists, their unchecked counts and their items in order", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-17"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  const send = async (path: string) => (await app.handle(new Request(origin + path, { headers: { Cookie: recordedWall } }))).text();

  const index = await send(lists);

  assert.deepEqual(listsShown(index), [{ name: "Groceries", count: "2 unchecked items" }, { name: "Packing", count: "0 unchecked items" }]);
  const groceries = index.match(/<a href="([^"]+)"><span class="list-name">Groceries</)?.[1] ?? "";
  assert.deepEqual(itemsShown(await send(groceries)), ["Milk", "Bread"]);
});

test("the month view links to Lists, with the month it shows when its address names one, in its navigation bar, and the lists pages are main screens on which Lists is the current destination", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");
  const bar = (page: string) => page.match(/<nav class="navigation-bar"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";

  assert.match(bar(await (await home.send("/wall/calendar", home.wall)).text()),
    /^<a href="\/wall\/calendar" aria-current="page">Calendar<\/a><a href="\/wall\/chores">Chores<\/a><a href="\/wall\/lists">Lists<\/a><a href="\/wall\/meals">Meals<\/a><a href="\/about">About<\/a><form [^>]*action="\/wall\/calendar-only"/);
  for (const page of [await home.index(), await (await home.send(address, home.wall)).text()]) {
    assert.equal(bar(page), '<a href="/wall/calendar">Calendar</a><a href="/wall/chores">Chores</a><a href="/wall/lists" aria-current="page">Lists</a><a href="/wall/meals">Meals</a>'
      + '<a href="/about">About</a><p class="access">Calendar read-only</p>');
  }
});

test("the lists pages' navigation bar ends by saying whether the display may edit, as the calendar's does", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");
  const state = (page: string) => page.match(/<nav class="navigation-bar"[^>]*>[\s\S]*<p class="access">([^<]*)<\/p><\/nav>/)?.[1];

  for (const page of [await home.index(), await (await home.send(address, home.wall)).text()]) assert.equal(state(page), "Calendar read-only");
  assert.equal((await home.post("/admin/calendar", { visibility: "public", wallEditing: "on" }, home.admin)).status, 303);
  for (const page of [await home.index(), await (await home.send(address, home.wall)).text(), await (await home.send("/wall/calendar", home.wall)).text()]) {
    assert.equal(state(page), "Calendar editing permitted");
  }
});

test("the lists reply's revision changes when whether the display may edit changes, and matches the revision of the page that says it, so an open lists page is replaced with its navigation bar saying it", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");
  const listId = new URL(address, "http://wall.test").searchParams.get("list") ?? "";
  const shown = (page: string) => page.match(new RegExp(`${wallHooks.listsRevision}="([^"]+)"`))?.[1];
  const replied = async (query: string) => (await (await home.send(`/wall/lists/reply${query}`, home.wall)).json()).revision;
  const revisions = async () => ({
    index: { page: shown(await home.index()), reply: await replied("") },
    list: { page: shown(await (await home.send(address, home.wall)).text()), reply: await replied(`?list=${listId}`) },
  });

  const readOnly = await revisions();
  const storedBefore = stored(home.directory).revisions;
  for (const { page, reply } of Object.values(readOnly)) assert.equal(page, reply);
  assert.equal((await home.post("/admin/calendar", { visibility: "public", wallEditing: "on" }, home.admin)).status, 303);
  const permitted = await revisions();
  for (const [name, { page, reply }] of Object.entries(permitted)) {
    assert.equal(page, reply, name);
    assert.notEqual(reply, readOnly[name as keyof typeof readOnly].reply, `${name}: the reply's revision did not change`);
  }
  // The list's stored revision, which a change posted from the page carries, does not change with it.
  assert.deepEqual(stored(home.directory).revisions, storedBefore);
});

test("the lists reply's revision changes when a wall PIN is set and when it is removed, while no list changes, and matches the revision of the page that offers Edit layout or not, so an open lists page is replaced with its navigation bar following it (#315)", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");
  const listId = new URL(address, "http://wall.test").searchParams.get("list") ?? "";
  const shown = (page: string) => page.match(new RegExp(`${wallHooks.listsRevision}="([^"]+)"`))?.[1];
  const offersEditLayout = (page: string) => page.includes('<a href="/wall/layout">Edit layout</a>');
  const replied = async (query: string) => (await (await home.send(`/wall/lists/reply${query}`, home.wall)).json()).revision;
  const revisions = async () => {
    const index = await home.index(), list = await (await home.send(address, home.wall)).text();
    return {
      index: { page: shown(index), reply: await replied(""), offers: offersEditLayout(index) },
      list: { page: shown(list), reply: await replied(`?list=${listId}`), offers: offersEditLayout(list) },
    };
  };
  const storedBefore = stored(home.directory).revisions;
  const withoutPin = await revisions();
  assert.equal((await home.post("/admin/wall-pin", { pin: "2468" }, home.admin)).status, 303);
  const withPin = await revisions();
  assert.equal((await home.post("/admin/wall-pin/remove", {}, home.admin)).status, 303);
  const removed = await revisions();

  for (const [state, shownNow, offers] of [["no PIN", withoutPin, false], ["PIN set", withPin, true], ["PIN removed", removed, false]] as const) {
    for (const [name, { page, reply, offers: offered }] of Object.entries(shownNow)) {
      assert.equal(page, reply, `${state}, ${name}: the page's revision is not the reply's`);
      assert.equal(offered, offers, `${state}, ${name}: Edit layout ${offered ? "offered" : "not offered"}`);
    }
  }
  for (const name of ["index", "list"] as const) {
    assert.notEqual(withPin[name].reply, withoutPin[name].reply, `${name}: the reply's revision did not change when the PIN was set`);
    assert.notEqual(removed[name].reply, withPin[name].reply, `${name}: the reply's revision did not change when the PIN was removed`);
  }
  // No list changed: the stored revisions, which a change posted from the page carries, are as they were.
  assert.deepEqual(stored(home.directory).revisions, storedBefore);
});

test("while a wall PIN is set, the lists pages offer Edit layout in their navigation bar, and never the calendar-only switch", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");
  const bar = (page: string) => page.match(/<nav class="navigation-bar"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
  assert.equal((await home.post("/admin/wall-pin", { pin: "2468" }, home.admin)).status, 303);

  for (const page of [await home.index(), await (await home.send(address, home.wall)).text()]) {
    assert.equal(bar(page),
      '<a href="/wall/calendar">Calendar</a><a href="/wall/chores">Chores</a><a href="/wall/lists" aria-current="page">Lists</a><a href="/wall/meals">Meals</a>'
        + '<a href="/wall/layout">Edit layout</a><a href="/about">About</a><p class="access">Calendar read-only</p>');
  }
});

// The owner's ruling on spec #81's profile filter: the lists pages keep the calendar view the wall showed, and the
// filter, which is the display's and only the calendar's, is neither shown nor changed there.
test("with the display's profile filter hiding a profile, the lists pages show no filter bar and keep the week view the wall showed, their revision is the same whatever the filter hides, and their Calendar link returns to that week, still filtered", async (t) => {
  const home = await listsHousehold(t);
  assert.equal((await home.post("/admin/calendar", { visibility: "public" }, home.admin)).status, 303);
  for (const name of ["Parent", "Teen"]) assert.equal((await home.post("/admin/profiles", { name, colour: "teal" }, home.admin)).status, 303, name);
  const teen = (await (await home.send("/admin/profiles", home.admin)).text()).match(/profile=([0-9a-f-]+)" aria-label="Edit Teen"/)?.[1];
  assert.ok(teen);
  const week = "view=week&date=2027-06-10";
  const address = await home.listAddress("Groceries");
  const listId = new URL(address, "http://wall.test").searchParams.get("list") ?? "";
  const bar = (page: string) => page.match(/<nav class="navigation-bar"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
  const replied = async () => ({
    index: (await (await home.send(`/wall/lists/reply?${week}`, home.wall)).json()).revision,
    list: (await (await home.send(`/wall/lists/reply?list=${listId}&${week}`, home.wall)).json()).revision,
  });

  const before = await replied();
  const hidden = await home.post("/wall/profile-filter", { view: "week", viewDate: "2027-06-10", hide: teen }, home.wall);
  assert.equal(hidden.status, 303);
  assert.equal(hidden.headers.get("location"), `/wall/calendar?${week}`);
  assert.match(await (await home.send(`/wall/calendar?${week}`, home.wall)).text(), /Hidden: events for Teen\./);

  assert.deepEqual(await replied(), before);
  for (const path of [`/wall/lists?${week}`, `/wall/lists/view?list=${listId}&${week}`]) {
    const page = await (await home.send(path, home.wall)).text();
    // What the page shows: its script names every address of the wall display, the filter's among them.
    assert.doesNotMatch(page.replace(/<script>[\s\S]*?<\/script>/g, ""), /profile-filter|Hidden: /, path);
    assert.match(bar(page), new RegExp(`<a href="/wall/calendar\\?view=week&amp;date=2027-06-10">Calendar</a>`), path);
  }
  assert.match(await (await home.send(`/wall/calendar?${week}`, home.wall)).text(), /Hidden: events for Teen\./);
});

test("no lists page has a style element or a style attribute, and each is served with the policy of the wall display's other pages", async (t) => {
  const home = await listsHousehold(t);
  const address = await home.listAddress("Groceries");
  await home.addItem(address, "Milk");
  const policy = (await home.send("/wall/calendar", home.wall)).headers.get("content-security-policy");
  assert.ok(policy);

  for (const response of [
    await home.send(lists, home.wall), await home.send(address, home.wall),
    await home.createList(""), await home.addItem(address, ""),
    await home.send("/wall/lists/view?list=00000000-0000-4000-8000-000000000000", home.wall),
  ]) {
    const page = await response.text();
    assert.doesNotMatch(page, /<style|\sstyle=/i);
    assert.match(page, /<link rel="stylesheet" href="\/styles.css">/);
    assert.equal(response.headers.get("content-security-policy"), policy);
  }
});

/** A list with the items given, added in that order, and its page's address. */
async function listWith(home: Awaited<ReturnType<typeof listsHousehold>>, items: string[]) {
  const address = await home.listAddress("Groceries");
  for (const text of items) assert.equal((await home.addItem(address, text)).status, 303, text);
  return address;
}

test("checking an item off redirects to the list page, where it is in the checked section and absent from the unchecked section", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread"]);

  const checked = await home.press(address, "Check off Milk");

  assert.equal(checked.status, 303);
  assert.equal(checked.headers.get("location"), address);
  const page = await home.page(address);
  assert.deepEqual(itemsShown(page), ["Bread"]);
  assert.deepEqual(checkedShown(page), ["Milk"]);
  assert.match(page, /<p class="access" data-stored-content="count">1 unchecked item<\/p>/);
});

test("the checked section lists items by when they were checked, latest first", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["A", "B", "C"]);

  for (const text of ["C", "A", "B"]) assert.equal((await home.press(address, `Check off ${text}`)).status, 303, text);

  const page = await home.page(address);
  assert.deepEqual(checkedShown(page), ["B", "A", "C"]);
  assert.match(page, /Every item of this list is checked\./);
});

test("unchecking returns an item to its place in the manual order among the unchecked items", async (t) => {
  for (const { items, checks, unchecks, unchecked, checked } of [
    { items: ["A", "B", "C"], checks: ["B"], unchecks: ["B"], unchecked: ["A", "B", "C"], checked: [] },
    { items: ["A", "B", "C", "D"], checks: ["B", "C"], unchecks: ["C"], unchecked: ["A", "C", "D"], checked: ["B"] },
  ]) {
    const home = await listsHousehold(t);
    const address = await listWith(home, items);
    for (const text of checks) assert.equal((await home.press(address, `Check off ${text}`)).status, 303, text);

    for (const text of unchecks) {
      const response = await home.press(address, `Uncheck ${text}`);
      assert.equal(response.status, 303, text);
      assert.equal(response.headers.get("location"), address, text);
    }

    const page = await home.page(address);
    assert.deepEqual({ unchecked: itemsShown(page), checked: checkedShown(page) }, { unchecked, checked }, items.join());
  }
});

test("checking an item that is checked, or unchecking one that is not, stores nothing, keeps the revision, and is answered with the same redirect", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread"]);
  const checkMilk = pressed(await home.page(address), "Check off Milk");
  const sent = async ({ path, fields }: ReturnType<typeof pressed>) => {
    home.later();
    const response = await home.post(path, fields, home.wall);
    return { status: response.status, location: response.headers.get("location") };
  };
  assert.deepEqual(await sent(checkMilk), { status: 303, location: address });
  const checked = stored(home.directory);

  assert.deepEqual(await sent(checkMilk), { status: 303, location: address });

  assert.deepEqual(stored(home.directory), checked);
  const uncheckMilk = pressed(await home.page(address), "Uncheck Milk");
  assert.deepEqual(await sent(uncheckMilk), { status: 303, location: address });
  const unchecked = stored(home.directory);
  assert.notDeepEqual(unchecked.revisions, checked.revisions);

  assert.deepEqual(await sent(uncheckMilk), { status: 303, location: address });

  assert.deepEqual(stored(home.directory), unchecked);
  assert.deepEqual(itemsShown(await home.page(address)), ["Milk", "Bread"]);
});

test("checking an item from a page rendered before another item was added succeeds", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk"]);
  const before = await home.page(address);
  assert.equal((await home.addItem(address, "Bread")).status, 303);

  const checked = await home.press(address, "Check off Milk", before);

  assert.equal(checked.status, 303);
  assert.equal(checked.headers.get("location"), address);
  const page = await home.page(address);
  assert.deepEqual({ unchecked: itemsShown(page), checked: checkedShown(page) }, { unchecked: ["Bread"], checked: ["Milk"] });
});

test("checking or unchecking an item that was removed is answered with status 404 and a link back to the list, and on a list that is gone with a link back to Lists", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread"]);
  assert.equal((await home.press(address, "Check off Bread")).status, 303);
  const page = await home.page(address);
  const check = pressed(page, "Check off Milk");
  const uncheck = pressed(page, "Uncheck Bread");
  const database = new DatabaseSync(join(home.directory, "household.sqlite3"));
  try {
    database.exec("DELETE FROM shared_list_items");
  } finally {
    database.close();
  }

  for (const { path, fields } of [check, uncheck]) {
    const response = await home.post(path, fields, home.wall);
    assert.equal(response.status, 404, path);
    assert.deepEqual(linksOf(await response.text()), [{ name: "Return to the list", href: address }], path);
  }
  for (const { path, fields } of [check, uncheck]) {
    const response = await home.post(path, withFields(fields, { list: "00000000-0000-4000-8000-000000000000" }), home.wall);
    assert.equal(response.status, 404, path);
    assert.deepEqual(linksOf(await response.text()), [{ name: "Return to Lists", href: "/wall/lists" }], path);
  }
});

test("an item of another list is answered as a removed item, and changes nothing on either list", async (t) => {
  const home = await listsHousehold(t);
  const groceries = await listWith(home, ["Milk"]);
  const packing = await home.listAddress("Packing");
  const check = pressed(await home.page(groceries), "Check off Milk");

  const response = await home.post(check.path, withFields(check.fields, { list: new URL(origin + packing).searchParams.get("list") ?? "" }), home.wall);

  assert.equal(response.status, 404);
  assert.deepEqual(linksOf(await response.text()), [{ name: "Return to the list", href: packing }]);
  assert.deepEqual(itemsShown(await home.page(groceries)), ["Milk"]);
});

test("the index's unchecked count for a list falls by one when an item is checked and rises by one when it is unchecked", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread"]);
  assert.deepEqual(listsShown(await home.index()), [{ name: "Groceries", count: "2 unchecked items" }]);

  await home.press(address, "Check off Milk");
  assert.deepEqual(listsShown(await home.index()), [{ name: "Groceries", count: "1 unchecked item" }]);
  await home.press(address, "Uncheck Milk");
  assert.deepEqual(listsShown(await home.index()), [{ name: "Groceries", count: "2 unchecked items" }]);
});

test("checked and unchecked items differ by their section, their struck-through text and their control's words, each control named after its item", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread"]);
  await home.press(address, "Check off Bread");

  const page = await home.page(address);

  const section = (heading: string) => page.slice(page.indexOf(`<h2>${heading}</h2>`)).match(/<ol[^>]*>([\s\S]*?)<\/ol>/)?.[1] ?? "";
  assert.match(section("Unchecked items"), /<li><span class="item-text">Milk<\/span>[\s\S]*?<form[^>]*>[\s\S]*<button type="submit" aria-label="Check off Milk">Check off<\/button>/);
  assert.doesNotMatch(section("Unchecked items"), /<s>|Bread/);
  assert.match(section("Checked items"), /<li><span class="item-text"><s>Bread<\/s><\/span>[\s\S]*?<form[^>]*>[\s\S]*<button type="submit" aria-label="Uncheck Bread">Uncheck<\/button>/);
  assert.doesNotMatch(section("Checked items"), /Milk/);
  assert.doesNotMatch(page, /<style|\sstyle=/i);
});

test("checking or unchecking from a wall display whose pairing was revoked is refused with status 403 and changes nothing, and while writes are paused with status 503", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread"]);
  await home.press(address, "Check off Bread");
  const page = await home.page(address);
  const before = stored(home.directory);

  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });
  for (const name of ["Check off Milk", "Uncheck Bread"]) assert.equal((await home.press(address, name, page)).status, 503, name);
  rmSync(join(home.directory, updateHoldFile));
  assert.equal((await home.post("/admin/displays/revoke", { displayId: "1" }, home.admin)).status, 303);
  for (const name of ["Check off Milk", "Uncheck Bread"]) {
    const response = await home.press(address, name, page);
    assert.equal(response.status, 403, name);
    assert.match(await response.text(), /data-clear-calendar-snapshot/);
  }

  assert.deepEqual(stored(home.directory), before);
});

test("checking or unchecking an item that was removed is answered with status 404 and a link back to the list while writes are paused too, as a move or a removal is", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread"]);
  await home.press(address, "Check off Bread");
  const page = await home.page(address);
  const database = new DatabaseSync(join(home.directory, "household.sqlite3"));
  try {
    database.exec("DELETE FROM shared_list_items");
  } finally {
    database.close();
  }

  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });
  for (const name of ["Check off Milk", "Uncheck Bread", "Remove Milk"]) {
    const response = await home.press(address, name, page);
    assert.equal(response.status, 404, name);
    assert.deepEqual(linksOf(await response.text()), [{ name: "Return to the list", href: address }], name);
  }
});

/** The address of the link on a page with the accessible name given, such as "Rename list" or "Edit Milk". */
function linkNamed(page: string, name: string) {
  const link = Array.from(page.matchAll(/<a([^>]*)>([^<]*)<\/a>/g))
    .find(([, attributes, text]) => (attributes.match(/aria-label="([^"]*)"/)?.[1] ?? text) === name);
  assert.ok(link, `Expected a link named ${name}`);
  return (link[1].match(/href="([^"]*)"/)?.[1] ?? "").replaceAll("&amp;", "&");
}

/** What a page shows for review beside a refused draft: the list or the item as it is now. */
function reviewedOn(page: string) {
  return page.match(/<div data-reviewed-event>([\s\S]*?)<\/div>/)?.[1].replace(/\s+/g, " ").trim();
}

/** A list with the items given, the address of its page, and the forms that rename it and edit its first item, as opened now. */
async function editableList(home: Awaited<ReturnType<typeof listsHousehold>>, items: string[]) {
  const address = await listWith(home, items);
  const page = await home.page(address);
  return {
    address,
    rename: await home.open(linkNamed(page, "Rename list")),
    edit: await home.open(linkNamed(page, `Edit ${items[0]}`)),
  };
}

function revisionIn(fields: Fields) {
  return fields.find(([name]) => name === "revision")?.[1];
}

test("a valid rename redirects to the list page under its new name, and the index shows the new name", async (t) => {
  const home = await listsHousehold(t);
  const { address, rename } = await editableList(home, ["Milk"]);
  assert.match(rename.page, /<h1>Rename list<\/h1>/);
  assert.equal(fieldValue(rename.page, "name"), "Groceries");

  const response = await home.post(rename.path, withFields(rename.fields, { name: "  Saturday   market " }), home.wall);

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), address);
  assert.match(await home.page(address), /<h1 data-stored-content="heading">Saturday market<\/h1>/);
  assert.deepEqual(listsShown(await home.index()), [{ name: "Saturday market", count: "1 unchecked item" }]);
});

test("a valid item edit redirects to the list page, which shows the new text in the same place in the order, and a checked item stays checked", async (t) => {
  const home = await listsHousehold(t);
  const { address } = await editableList(home, ["Milk", "Bread", "Eggs"]);
  await home.press(address, "Check off Eggs");
  const bread = await home.open(linkNamed(await home.page(address), "Edit Bread"));
  assert.match(bread.page, /<h1>Edit item<\/h1>/);
  assert.equal(fieldValue(bread.page, "text"), "Bread");

  const response = await home.post(bread.path, withFields(bread.fields, { text: "Wholemeal bread" }), home.wall);

  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), address);
  assert.deepEqual(itemsShown(await home.page(address)), ["Milk", "Wholemeal bread"]);
  const eggs = await home.open(linkNamed(await home.page(address), "Edit Eggs, checked"));
  assert.equal((await home.post(eggs.path, withFields(eggs.fields, { text: "Free range eggs" }), home.wall)).status, 303);
  assert.deepEqual(checkedShown(await home.page(address)), ["Free range eggs"]);
});

test("a rename posted with a revision that is not the list's is answered with status 409, the typed name, the current name for review and the current revision, and nothing stored; posted again it saves", async (t) => {
  const home = await listsHousehold(t);
  const { address, rename } = await editableList(home, ["Milk"]);
  assert.equal((await home.addItem(address, "Bread")).status, 303);
  const before = stored(home.directory);
  const draft = withFields(rename.fields, { name: "Saturday market" });

  const response = await home.post(rename.path, draft, home.wall);

  assert.equal(response.status, 409);
  const page = await response.text();
  assert.equal(fieldValue(page, "name"), "Saturday market");
  assert.equal(reviewedOn(page), "<h2>Current name</h2> <p>Groceries</p>");
  assert.equal(errorOf(page), "Another wall display changed this list. Review the current name before saving your changes.");
  const resent = postedBy(page);
  assert.equal(revisionIn(resent.fields), before.revisions[0].revision);
  assert.deepEqual(stored(home.directory), before);

  const saved = await home.post(resent.path, resent.fields, home.wall);

  assert.equal(saved.status, 303);
  assert.match(await home.page(address), /<h1 data-stored-content="heading">Saturday market<\/h1>/);
});

test("an item edit posted with a revision that is not the list's is answered with status 409, the typed text, the item's current text for review and the current revision, and nothing stored; posted again it saves", async (t) => {
  const home = await listsHousehold(t);
  const { address, edit, rename } = await editableList(home, ["Milk", "Bread"]);
  assert.equal((await home.post(rename.path, withFields(rename.fields, { name: "Shopping" }), home.wall)).status, 303);
  const changed = await home.open(linkNamed(await home.page(address), "Edit Milk"));
  assert.equal((await home.post(changed.path, withFields(changed.fields, { text: "Oat milk" }), home.wall)).status, 303);
  const before = stored(home.directory);

  const response = await home.post(edit.path, withFields(edit.fields, { text: "2 litres of milk" }), home.wall);

  assert.equal(response.status, 409);
  const page = await response.text();
  assert.equal(fieldValue(page, "text"), "2 litres of milk");
  assert.equal(reviewedOn(page), "<h2>Current item</h2> <p>Oat milk</p>");
  assert.equal(errorOf(page), "Another wall display changed this list. Review the current item before saving your changes.");
  const resent = postedBy(page);
  assert.equal(revisionIn(resent.fields), before.revisions[0].revision);
  assert.deepEqual(stored(home.directory), before);
  assert.deepEqual(itemsShown(await home.page(address)), ["Oat milk", "Bread"]);

  assert.equal((await home.post(resent.path, resent.fields, home.wall)).status, 303);
  assert.deepEqual(itemsShown(await home.page(address)), ["2 litres of milk", "Bread"]);
});

test("a rename or item edit to what is stored already stores nothing, keeps the revision, and redirects as a save does", async (t) => {
  const home = await listsHousehold(t);
  const { address, rename, edit } = await editableList(home, ["Milk"]);
  const before = stored(home.directory);

  for (const [form, changes] of [[rename, { name: " Groceries " }], [edit, { text: "Milk\n" }]] as const) {
    const response = await home.post(form.path, withFields(form.fields, changes), home.wall);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), address);
  }

  assert.deepEqual(stored(home.directory), before);
  // The forms still hold the list's revision, so they save.
  assert.equal((await home.post(edit.path, withFields(edit.fields, { text: "Oat milk" }), home.wall)).status, 303);
});

test("an invalid name or text is refused with status 400 and the draft kept, after the checks for a missing list or item and a stale revision", async (t) => {
  const home = await listsHousehold(t);
  const { address, rename, edit } = await editableList(home, ["Milk"]);
  await home.listAddress("Packing");
  const before = stored(home.directory);
  const tooLong = "x".repeat(201);

  for (const [form, field, typed, error] of [
    [rename, "name", " ", "Enter a list name of 1 to 80 characters."],
    [rename, "name", "packing", "Another list is already named Packing. Choose a name no other list has."],
    [edit, "text", tooLong, "Enter an item of 1 to 200 characters."],
  ] as const) {
    const response = await home.post(form.path, withFields(form.fields, { [field]: typed }), home.wall);
    assert.equal(response.status, 400, typed);
    const page = await response.text();
    assert.equal(fieldValue(page, field), typed);
    assert.equal(errorOf(page), error);
    assert.equal(reviewedOn(page), undefined);
  }
  assert.deepEqual(stored(home.directory), before);

  // Stale and invalid: the stale revision is answered first.
  assert.equal((await home.addItem(address, "Bread")).status, 303);
  for (const [form, field] of [[rename, "name"], [edit, "text"]] as const) {
    assert.equal((await home.post(form.path, withFields(form.fields, { [field]: "" }), home.wall)).status, 409, field);
  }
  // Missing and invalid: the missing list or item is answered first.
  const gone = "00000000-0000-4000-8000-000000000000";
  assert.equal((await home.post(edit.path, withFields(edit.fields, { item: gone, text: "" }), home.wall)).status, 404);
  assert.equal((await home.post(rename.path, withFields(rename.fields, { list: gone, name: "" }), home.wall)).status, 404);
});

test("a rename or item edit refused for what it holds, or because the list changed, marks its field in error, described by the error and focused; one refused while writes are paused, or a form opened without an error, marks no field", async (t) => {
  const home = await listsHousehold(t);
  const { address, rename, edit } = await editableList(home, ["Milk"]);
  await home.listAddress("Packing");
  const marked = (page: string, name: string, help: string) => {
    assert.match(fieldTag(page, name), new RegExp(` aria-describedby="page-error ${help}" aria-invalid="true" autofocus`), name);
    assert.equal(page.match(/aria-invalid/g)?.length, 1, name);
  };
  const unmarked = (page: string, name: string) => assert.doesNotMatch(fieldTag(page, name), /aria-invalid|autofocus|page-error/, name);

  for (const [form, field, help, typed] of [
    [rename, "name", "list-name-help", " "],
    [rename, "name", "list-name-help", "n".repeat(81)],
    [rename, "name", "list-name-help", "packing"],
    [edit, "text", "item-text-help", " "],
    [edit, "text", "item-text-help", "x".repeat(201)],
  ] as const) {
    const response = await home.post(form.path, withFields(form.fields, { [field]: typed }), home.wall);
    assert.equal(response.status, 400, typed);
    marked(await response.text(), field, help);
  }
  for (const [form, name] of [[rename, "name"], [edit, "text"]] as const) unmarked(form.page, name);

  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });
  for (const [form, field] of [[rename, "name"], [edit, "text"]] as const) {
    const response = await home.post(form.path, withFields(form.fields, { [field]: "" }), home.wall);
    assert.equal(response.status, 503, field);
    const page = await response.text();
    unmarked(page, field);
    assert.doesNotMatch(page, /aria-invalid/, field);
  }
  rmSync(join(home.directory, updateHoldFile));

  // The stale answer keeps the draft beside the list or the item as it is now, with its field in error.
  assert.equal((await home.addItem(address, "Bread")).status, 303);
  for (const [form, field, help] of [[rename, "name", "list-name-help"], [edit, "text", "item-text-help"]] as const) {
    const response = await home.post(form.path, withFields(form.fields, { [field]: "Shopping" }), home.wall);
    assert.equal(response.status, 409, field);
    marked(await response.text(), field, help);
  }
});

test("an edit of an item that was removed is answered with status 404 and a link back to the list, and a rename of a deleted list with a link back to Lists", async (t) => {
  const home = await listsHousehold(t);
  const { address, rename, edit } = await editableList(home, ["Milk"]);
  const itemForm = linkNamed(await home.page(address), "Edit Milk");
  const renameForm = linkNamed(await home.page(address), "Rename list");
  const database = new DatabaseSync(join(home.directory, "household.sqlite3"));
  try {
    database.exec("DELETE FROM shared_list_items");
  } finally {
    database.close();
  }

  for (const response of [await home.send(itemForm, home.wall), await home.post(edit.path, withFields(edit.fields, { text: "Oat milk" }), home.wall)]) {
    assert.equal(response.status, 404);
    assert.deepEqual(linksOf(await response.text()), [{ name: "Return to the list", href: address }]);
  }
  const removal = new DatabaseSync(join(home.directory, "household.sqlite3"), { enableForeignKeyConstraints: true });
  try {
    removal.exec("DELETE FROM shared_lists");
  } finally {
    removal.close();
  }
  for (const response of [
    await home.send(renameForm, home.wall), await home.post(rename.path, withFields(rename.fields, { name: "Shopping" }), home.wall),
    await home.send(itemForm, home.wall), await home.post(edit.path, withFields(edit.fields, { text: "Oat milk" }), home.wall),
  ]) {
    assert.equal(response.status, 404);
    assert.deepEqual(linksOf(await response.text()), [{ name: "Return to Lists", href: "/wall/lists" }]);
  }
});

test("a rename or item edit posted while writes are paused is refused with status 503, the draft kept, and from a wall display whose pairing was revoked with status 403; nothing is stored", async (t) => {
  const home = await listsHousehold(t);
  const { rename, edit } = await editableList(home, ["Milk"]);
  const before = stored(home.directory);
  const drafts = [[rename, "name", "Shopping"], [edit, "text", "Oat milk"]] as const;

  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });
  for (const [form, field, typed] of drafts) {
    const response = await home.post(form.path, withFields(form.fields, { [field]: typed }), home.wall);
    assert.equal(response.status, 503, field);
    assert.equal(fieldValue(await response.text(), field), typed);
  }
  rmSync(join(home.directory, updateHoldFile));
  assert.equal((await home.post("/admin/displays/revoke", { displayId: "1" }, home.admin)).status, 303);
  for (const [form, field, typed] of drafts) {
    const response = await home.post(form.path, withFields(form.fields, { [field]: typed }), home.wall);
    assert.equal(response.status, 403, field);
    assert.match(await response.text(), /data-clear-calendar-snapshot/);
    assert.equal((await home.send(form.path + "?" + new URLSearchParams(form.fields.filter(([name]) => name === "list" || name === "item")), home.wall)).headers.get("location"), "/wall");
  }

  assert.deepEqual(stored(home.directory), before);
});

test("the rename form and the item form have no style element or style attribute, and each control is named apart from the others", async (t) => {
  const home = await listsHousehold(t);
  const { address, rename, edit } = await editableList(home, ["Milk", "Bread"]);
  const policy = (await home.send("/wall/calendar", home.wall)).headers.get("content-security-policy");
  const page = await home.page(address);

  assert.deepEqual([linkNamed(page, "Edit Milk"), linkNamed(page, "Edit Bread")].map((link) => new URL(origin + link).pathname), ["/wall/lists/items/edit", "/wall/lists/items/edit"]);
  for (const form of [rename, edit]) {
    assert.doesNotMatch(form.page, /<style|\sstyle=/i);
    assert.match(form.page, /<link rel="stylesheet" href="\/styles.css">/);
    assert.deepEqual(linksOf(form.page), [{ name: "Cancel", href: address }]);
  }
  assert.equal((await home.send(linkNamed(page, "Rename list"), home.wall)).headers.get("content-security-policy"), policy);
});

/** The accessible names of the controls in each row of a list page's section, by the item's text. */
function controlsShown(page: string, heading: string) {
  const section = page.slice(page.indexOf(`<h2>${heading}</h2>`)).match(/<ol[^>]*>([\s\S]*?)<\/ol>/)?.[1] ?? "";
  return Object.fromEntries(Array.from(section.matchAll(/<li><span class="item-text">(?:<s>)?([^<]*)(?:<\/s>)?<\/span>([\s\S]*?)<\/li>/g),
    ([, text, row]) => [text, Array.from(row.matchAll(/aria-label="([^"]*)"/g), ([, name]) => name)]));
}

test("every control of a list page has a name of its own when items share a text: a checked item's controls say it is checked, and items of one section that share a text are named by their place among them, while an item whose text is its own keeps its plain name", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Milk", "Bread", "Milk", "Milk", "Tea"]);
  await home.press(address, "Check off Milk, 4th");
  await home.press(address, "Check off Milk, 3rd");
  await home.press(address, "Check off Tea");

  const page = await home.page(address);
  const names = (heading: string) => {
    const section = page.slice(page.indexOf(`<h2>${heading}</h2>`)).match(/<ol[^>]*>([\s\S]*?)<\/ol>/)?.[1] ?? "";
    return Array.from(section.matchAll(/aria-label="([^"]*)"/g), ([, name]) => name);
  };
  assert.deepEqual(names("Unchecked items"), [
    "Edit Milk, 1st", "Move down Milk, 1st", "Remove Milk, 1st", "Check off Milk, 1st",
    "Edit Milk, 2nd", "Move up Milk, 2nd", "Move down Milk, 2nd", "Remove Milk, 2nd", "Check off Milk, 2nd",
    "Edit Bread", "Move up Bread", "Remove Bread", "Check off Bread",
  ]);
  // Latest checked first: Tea, then the Milk checked second, which was the 3rd, then the 4th.
  assert.deepEqual(names("Checked items"), [
    "Edit Tea, checked", "Remove Tea, checked", "Uncheck Tea",
    "Edit Milk, checked, 1st", "Remove Milk, checked, 1st", "Uncheck Milk, 1st",
    "Edit Milk, checked, 2nd", "Remove Milk, checked, 2nd", "Uncheck Milk, 2nd",
  ]);
  const every = [...names("Unchecked items"), ...names("Checked items")];
  assert.deepEqual(every.filter((name, at) => every.indexOf(name) !== at), []);

  // Each name reaches its own item: removing the checked 2nd Milk leaves the other checked Milk, named alone again.
  assert.equal((await home.press(address, "Remove Milk, checked, 2nd")).status, 303);
  const after = await home.page(address);
  assert.deepEqual(checkedShown(after), ["Tea", "Milk"]);
  assert.match(after, /aria-label="Remove Milk, checked"/);
  assert.deepEqual(itemsShown(after), ["Milk", "Milk", "Bread"]);
});

test("every control of a list page has a name of its own when an item's text spells the words that tell others apart", async (t) => {
  for (const [items, checks] of [
    [["Milk", "Milk", "Milk, 2nd"], []],
    [["Milk", "Milk, checked"], ["Check off Milk"]],
    [["Milk, 2nd", "Milk", "Milk"], ["Check off Milk, 1st", "Check off Milk", "Check off Milk, 2nd"]],
  ] as const) {
    const home = await listsHousehold(t);
    const address = await listWith(home, [...items]);
    for (const check of checks) assert.equal((await home.press(address, check)).status, 303, check);
    const page = await home.page(address);
    const names = Array.from(page.matchAll(/<(?:a|button)[^>]* aria-label="([^"]*)"/g), ([, name]) => name);
    assert.ok(names.length >= items.length * 3, items.join("; "));
    assert.deepEqual(names.filter((name, at) => names.indexOf(name) !== at), [], items.join("; "));
  }
});

const listChanged = "Another wall display changed this list, so nothing was moved or removed. The list is shown as it is now.";

test("moving an item up or down redirects to the list page, where it is before the nearest unchecked item above it or after the nearest below it", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["A", "B", "C", "D"]);

  const up = await home.press(address, "Move up C");
  assert.equal(up.status, 303);
  assert.equal(up.headers.get("location"), address);
  assert.deepEqual(itemsShown(await home.page(address)), ["A", "C", "B", "D"]);
  const down = await home.press(address, "Move down A");
  assert.equal(down.status, 303);
  assert.equal(down.headers.get("location"), address);
  assert.deepEqual(itemsShown(await home.page(address)), ["C", "A", "B", "D"]);
});

test("with A, B, C, D where B is checked, moving C up gives C, A, D, and unchecking B afterwards puts it between A and D", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["A", "B", "C", "D"]);
  assert.equal((await home.press(address, "Check off B")).status, 303);

  assert.equal((await home.press(address, "Move up C")).status, 303);
  assert.deepEqual(itemsShown(await home.page(address)), ["C", "A", "D"]);
  assert.equal((await home.press(address, "Uncheck B")).status, 303);

  assert.deepEqual(itemsShown(await home.page(address)), ["C", "A", "B", "D"]);
});

test("the first unchecked item has no move-up control, the last no move-down control, checked items neither, and every item a remove control, each named after its item", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread", "Eggs", "Tea"]);
  await home.press(address, "Check off Tea");

  const page = await home.page(address);

  assert.deepEqual(controlsShown(page, "Unchecked items"), {
    Milk: ["Edit Milk", "Move down Milk", "Remove Milk", "Check off Milk"],
    Bread: ["Edit Bread", "Move up Bread", "Move down Bread", "Remove Bread", "Check off Bread"],
    Eggs: ["Edit Eggs", "Move up Eggs", "Remove Eggs", "Check off Eggs"],
  });
  assert.deepEqual(controlsShown(page, "Checked items"), { Tea: ["Edit Tea, checked", "Remove Tea, checked", "Uncheck Tea"] });
  assert.doesNotMatch(page, /<style|\sstyle=/i);
});

test("removing an item redirects to the list page without it, and every other item keeps its place in the order", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["A", "B", "C", "D"]);
  await home.press(address, "Check off C");

  const removed = await home.press(address, "Remove B");

  assert.equal(removed.status, 303);
  assert.equal(removed.headers.get("location"), address);
  assert.deepEqual(itemsShown(await home.page(address)), ["A", "D"]);
  await home.press(address, "Uncheck C");
  assert.deepEqual(itemsShown(await home.page(address)), ["A", "C", "D"]);
  assert.equal((await home.press(address, "Remove C")).status, 303);
  assert.deepEqual(itemsShown(await home.page(address)), ["A", "D"]);
});

test("each move and removal replaces the list's revision", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["A", "B", "C"]);
  await home.press(address, "Check off C");
  const seen = [stored(home.directory).revisions[0].revision];

  for (const name of ["Move down A", "Move up A", "Remove C, checked", "Remove B"]) {
    assert.equal((await home.press(address, name)).status, 303, name);
    const { revision } = stored(home.directory).revisions[0];
    assert.ok(!seen.includes(revision), name);
    seen.push(revision);
  }
});

test("the confirmation to remove the checked items states their number, confirming removes exactly those, and Cancel removes nothing", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread", "Eggs"]);
  for (const name of ["Check off Milk", "Check off Eggs"]) await home.press(address, name);
  const before = stored(home.directory);

  const confirmation = await home.open(linkNamed(await home.page(address), "Remove checked items"));

  assert.match(confirmation.page, /<h1>Remove checked items<\/h1>/);
  assert.match(confirmation.page, /<p>Remove the 2 checked items from Groceries\? They cannot be restored\.<\/p>/);
  assert.match(confirmation.page, /<button type="submit">Remove 2 checked items<\/button>/);
  assert.deepEqual(linksOf(confirmation.page), [{ name: "Cancel", href: address }]);
  assert.doesNotMatch(confirmation.page, /<style|\sstyle=/i);
  assert.deepEqual(stored(home.directory), before);
  assert.equal((await home.send(linksOf(confirmation.page)[0].href, home.wall)).status, 200);
  assert.deepEqual(stored(home.directory), before);

  const confirmed = await home.post(confirmation.path, confirmation.fields, home.wall);

  assert.equal(confirmed.status, 303);
  assert.equal(confirmed.headers.get("location"), address);
  const page = await home.page(address);
  assert.deepEqual({ unchecked: itemsShown(page), checked: checkedShown(page) }, { unchecked: ["Bread"], checked: [] });
  assert.doesNotMatch(page, /Remove checked items/);
});

test("a confirmation to remove the checked items opened before another item was checked removes nothing, and opened again states the new number", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread", "Eggs"]);
  await home.press(address, "Check off Milk");
  const confirmation = await home.open(linkNamed(await home.page(address), "Remove checked items"));
  assert.match(confirmation.page, /Remove 1 checked item</);
  await home.press(address, "Check off Eggs");
  const before = stored(home.directory);

  const response = await home.post(confirmation.path, confirmation.fields, home.wall);

  assert.equal(response.status, 409);
  const page = await response.text();
  assert.equal(errorOf(page), listChanged);
  assert.deepEqual(checkedShown(page), ["Eggs", "Milk"]);
  assert.deepEqual(stored(home.directory), before);
  assert.match((await home.open(linkNamed(page, "Remove checked items"))).page, /Remove 2 checked items</);
});

test("a move, a removal or a removal of the checked items posted with a revision that is not the list's is answered with status 409, the list page as it is now, and a message that nothing was moved or removed", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread", "Eggs"]);
  await home.press(address, "Check off Eggs");
  const old = await home.page(address);
  const confirmation = await home.open(linkNamed(old, "Remove checked items"));
  assert.equal((await home.addItem(address, "Tea")).status, 303);
  const before = stored(home.directory);

  for (const { path, fields } of [
    pressed(old, "Move up Bread"), pressed(old, "Move down Milk"), pressed(old, "Remove Milk"), pressed(old, "Remove Eggs, checked"), confirmation,
  ]) {
    const response = await home.post(path, fields, home.wall);
    assert.equal(response.status, 409, path);
    const page = await response.text();
    assert.equal(errorOf(page), listChanged, path);
    assert.deepEqual({ unchecked: itemsShown(page), checked: checkedShown(page) }, { unchecked: ["Milk", "Bread", "Tea"], checked: ["Eggs"] }, path);
    assert.match(page, /<h1 data-stored-content="heading">Groceries<\/h1>/);
    // The message comes under the list's name and before every control of the page, so that it is met first.
    const main = page.slice(page.indexOf("<main"), page.indexOf("</main>"));
    assert.ok(main.indexOf(listChanged) > main.indexOf("</h1>"), path);
    assert.ok(main.indexOf(listChanged) < main.search(/<(?:a|button)\b/), path);
  }

  assert.deepEqual(stored(home.directory), before);
});

test("a move or a removal of an item that no longer exists is answered with status 404 and a link back to the list, and on a list that is gone with a link back to Lists", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread", "Tea"]);
  await home.press(address, "Check off Bread");
  const page = await home.page(address);
  const controls = [pressed(page, "Move down Milk"), pressed(page, "Remove Milk")];
  const confirmation = await home.open(linkNamed(page, "Remove checked items"));
  assert.equal((await home.press(address, "Remove Milk")).status, 303);

  for (const { path, fields } of controls) {
    const response = await home.post(path, fields, home.wall);
    assert.equal(response.status, 404, path);
    assert.deepEqual(linksOf(await response.text()), [{ name: "Return to the list", href: address }], path);
  }
  for (const { path, fields } of [...controls, confirmation]) {
    const response = await home.post(path, withFields(fields, { list: "00000000-0000-4000-8000-000000000000" }), home.wall);
    assert.equal(response.status, 404, path);
    assert.deepEqual(linksOf(await response.text()), [{ name: "Return to Lists", href: "/wall/lists" }], path);
  }
  const missing = await home.send(linkNamed(page, "Remove checked items").replace(/list=[^&]*/, "list=00000000-0000-4000-8000-000000000000"), home.wall);
  assert.equal(missing.status, 404);
});

test("a move or a removal from a wall display whose pairing was revoked is refused with status 403, while writes are paused with status 503, and changes nothing", async (t) => {
  const home = await listsHousehold(t);
  const address = await listWith(home, ["Milk", "Bread", "Tea"]);
  await home.press(address, "Check off Bread");
  const page = await home.page(address);
  const confirmation = await home.open(linkNamed(page, "Remove checked items"));
  const controls = [pressed(page, "Move down Milk"), pressed(page, "Remove Milk"), confirmation];
  const before = stored(home.directory);

  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });
  for (const { path, fields } of controls) assert.equal((await home.post(path, fields, home.wall)).status, 503, path);
  rmSync(join(home.directory, updateHoldFile));
  assert.equal((await home.post("/admin/displays/revoke", { displayId: "1" }, home.admin)).status, 303);
  for (const { path, fields } of controls) {
    const response = await home.post(path, fields, home.wall);
    assert.equal(response.status, 403, path);
    assert.match(await response.text(), /data-clear-calendar-snapshot/);
  }
  assert.equal((await home.send(linkNamed(page, "Remove checked items"), home.wall)).headers.get("location"), "/wall");

  assert.deepEqual(stored(home.directory), before);
});

// --- The calendar view the wall left, which every address of the lists pages carries (owner's ruling on the spec #81 flow-down) ---

const weekQuery = "view=week&date=2027-06-10";
const weekAddress = "/wall/calendar?" + weekQuery;

/** A page's addresses as the browser reads them: every link's and every form's, each with what it leads to. */
function addressesOf(page: string) {
  const unescape = (value: string) => value.replaceAll("&amp;", "&");
  return [
    ...Array.from(page.matchAll(/<a[^>]*\shref="([^"]+)"/g), ([, href]) => unescape(href)),
    ...Array.from(page.matchAll(/<form method="post" action="([^"]+)"/g), ([, action]) => unescape(action)),
  ];
}

/** The navigation bar's links, by what each says. */
function navigationLinks(page: string) {
  const bar = page.match(/<nav class="navigation-bar"[\s\S]*?<\/nav>/)?.[0] ?? "";
  return Object.fromEntries(linksOf(bar).map(({ name, href }) => [name, href]));
}

test("the navigation bar of a week view leads to Lists with that week, and every address of the lists pages carries it, back to the week", async (t) => {
  const household = await listsHousehold(t);
  // Chores (spec #85) and Meals (spec #87) carry the week too, as every destination but the calendar does.
  assert.deepEqual(navigationLinks(await household.page(weekAddress)), {
    Calendar: "/wall/calendar", Chores: "/wall/chores?" + weekQuery, Lists: "/wall/lists?" + weekQuery, Meals: "/wall/meals?" + weekQuery,
    About: "/about?" + weekQuery,
  });

  const index = await household.page("/wall/lists?" + weekQuery);
  assert.equal(navigationLinks(index).Calendar, weekAddress);
  const { path, fields } = postedBy(index);
  assert.equal(path.replaceAll("&amp;", "&"), "/wall/lists?" + weekQuery);
  const created = await household.post("/wall/lists?" + weekQuery, withFields(fields, { name: "Groceries" }), household.wall);
  assert.equal(created.status, 303);
  const listAddress = created.headers.get("location") ?? "";
  assert.match(listAddress, /^\/wall\/lists\/view\?list=[^&]+&view=week&date=2027-06-10$/);
  const added = await household.post("/wall/lists/items?" + weekQuery, withFields(postedBy(await household.page(listAddress), { id: "add-item" }).fields, { text: "Milk" }), household.wall);
  assert.equal(added.headers.get("location"), listAddress);
  await household.post("/wall/lists/items?" + weekQuery, withFields(postedBy(await household.page(listAddress), { id: "add-item" }).fields, { text: "Eggs" }), household.wall);

  // The index, the list's page and every sheet reached from it: each address on it carries the week, and the
  // Calendar link leads back to it.
  const listPage = await household.page(listAddress);
  assert.equal(navigationLinks(listPage).Calendar, weekAddress);
  const checked = await household.press(listAddress, "Check off Eggs", listPage);
  assert.equal(checked.headers.get("location"), listAddress);
  const shown = await household.page(listAddress);
  const sheets = addressesOf(shown).filter((address) => /\/(rename|edit|remove-checked|delete)\?/.test(address));
  assert.equal(sheets.length, 5, sheets.join(" "));
  for (const page of [await household.page("/wall/lists?" + weekQuery), shown, ...await Promise.all(sheets.map((address) => household.page(address)))]) {
    const listsAddresses = addressesOf(page).filter((address) => address.startsWith("/wall/lists"));
    assert.ok(listsAddresses.length > 0);
    for (const address of listsAddresses) assert.ok(address.endsWith(weekQuery), address);
    for (const address of addressesOf(page).filter((each) => each.startsWith("/wall/calendar"))) assert.ok(address === weekAddress || address === "/wall/calendar", address);
  }

  // Deleting the list leaves for Lists with the week.
  const deletion = await household.page(sheets.find((address) => address.includes("/delete?")) ?? "");
  const deleted = await household.post("/wall/lists/delete?" + weekQuery, withFields(postedBy(deletion).fields, { password }), household.wall);
  assert.equal(deleted.headers.get("location"), "/wall/lists?" + weekQuery);
});

test("a lists address that names no calendar view a wall display can show carries none, and its pages lead to the wall calendar alone, on this server", async (t) => {
  const household = await listsHousehold(t);
  for (const [at, query] of [
    "view=week&date=//elsewhere.example", "view=week&date=2027-13-40", "view=../admin&date=2027-06-10", "view=year&date=2027-06-10",
    "month=//elsewhere.example", "month=2027-06%0D%0ALocation:%20https://elsewhere.example", "date=2027-06-10",
    "view=week%0D%0ALocation:%20https://elsewhere.example", "view=week&date=", "view=week%20&date=2027-06-10", "view=WEEK",
  ].entries()) {
    const index = await household.page("/wall/lists?" + query);
    assert.equal(navigationLinks(index).Calendar, "/wall/calendar", query);
    for (const address of addressesOf(index)) assert.ok(!/[?&](view|date|month)=/.test(address), `${query}: ${address}`);
    const created = await household.post("/wall/lists?" + query, withFields(postedBy(index).fields, { name: "List " + at }), household.wall);
    assert.match(created.headers.get("location") ?? "", /^\/wall\/lists\/view\?list=[^&]+$/, query);
  }
});

test("a month view's navigation bar carries its month to Lists, which leads back to that month", async (t) => {
  const household = await listsHousehold(t);
  assert.equal(navigationLinks(await household.page("/wall/calendar?month=2027-08")).Lists, "/wall/lists?month=2027-08");
  assert.equal(navigationLinks(await household.page("/wall/lists?month=2027-08")).Calendar, "/wall/calendar?month=2027-08");
});

// --- A calendar view with no date, which follows today (owner's ruling: follow today) ---

test("on the calendar's default view of today the navigation bar carries only the kind of view, with no date, to Lists, and Lists leads back to that kind of view of today", async (t) => {
  const household = await listsHousehold(t);
  for (const [calendar, query] of [
    ["/wall/calendar", ""], ["/wall/calendar?view=week", "view=week"], ["/wall/calendar?view=day", "view=day"], ["/wall/calendar?view=agenda", "view=agenda"],
  ]) {
    const listsAddress = query === "" ? "/wall/lists" : "/wall/lists?" + query;
    const mealsAddress = query === "" ? "/wall/meals" : "/wall/meals?" + query;
    const choresAddress = query === "" ? "/wall/chores" : "/wall/chores?" + query;
    assert.deepEqual(navigationLinks(await household.page(calendar)), {
      Calendar: "/wall/calendar", Chores: choresAddress, Lists: listsAddress, Meals: mealsAddress,
      About: query === "" ? "/about" : "/about?" + query,
    }, calendar);
    const index = await household.page(listsAddress);
    assert.equal(navigationLinks(index).Calendar, calendar, calendar);
    for (const address of addressesOf(index)) assert.ok(!/[?&](date|month)=/.test(address), `${calendar}: ${address}`);
  }
  // A view the household paged to still carries its date.
  assert.equal(navigationLinks(await household.page(weekAddress)).Lists, "/wall/lists?" + weekQuery);
  assert.equal(navigationLinks(await household.page("/wall/calendar?month=2027-07")).Lists, "/wall/lists?month=2027-07");
});

test("every address of the lists pages carries the week view with no date, back to the week of today", async (t) => {
  const household = await listsHousehold(t);
  const index = await household.page("/wall/lists?view=week");
  const created = await household.post(postedBy(index).path, withFields(postedBy(index).fields, { name: "Groceries" }), household.wall);
  const listAddress = created.headers.get("location") ?? "";
  assert.match(listAddress, /^\/wall\/lists\/view\?list=[^&]+&view=week$/);
  for (const text of ["Milk", "Eggs"]) {
    const added = await household.post(postedBy(await household.page(listAddress), { id: "add-item" }).path,
      withFields(postedBy(await household.page(listAddress), { id: "add-item" }).fields, { text }), household.wall);
    assert.equal(added.headers.get("location"), listAddress);
  }
  assert.equal((await household.press(listAddress, "Check off Eggs")).headers.get("location"), listAddress);

  const shown = await household.page(listAddress);
  const sheets = addressesOf(shown).filter((address) => /\/(rename|edit|remove-checked|delete)\?/.test(address));
  assert.equal(sheets.length, 5, sheets.join(" "));
  for (const page of [await household.page("/wall/lists?view=week"), shown, ...await Promise.all(sheets.map((address) => household.page(address)))]) {
    assert.equal(navigationLinks(page).Calendar ?? "/wall/calendar?view=week", "/wall/calendar?view=week");
    for (const address of addressesOf(page).filter((each) => each.startsWith("/wall/lists"))) assert.ok(address.endsWith("view=week") && !address.includes("date="), address);
    for (const address of addressesOf(page).filter((each) => each.startsWith("/wall/calendar"))) assert.ok(["/wall/calendar?view=week", "/wall/calendar"].includes(address), address);
  }
  // The lists reply's content carries it too.
  const reply = await (await household.send(listAddress.replace("/wall/lists/view?", "/wall/lists/reply?").replace("&view=week", "&content=1&view=week"), household.wall)).json();
  assert.match(JSON.stringify(reply.content), /\/wall\/lists\/items\/check\?view=week/);
  assert.doesNotMatch(JSON.stringify(reply.content), /date=|month=/);
});

test("of repeated calendar parameters on a lists address the first is read, as on the calendar's own address", async (t) => {
  const household = await listsHousehold(t);
  for (const [query, calendar] of [
    ["view=week&view=day", "/wall/calendar?view=week"],
    ["view=day&date=2027-06-12&date=2027-06-30", "/wall/calendar?view=day&date=2027-06-12"],
    ["view=agenda&view=week&date=2027-06-12", "/wall/calendar?view=agenda&date=2027-06-12"],
    ["month=2027-07&month=2027-08", "/wall/calendar?month=2027-07"],
  ]) {
    assert.equal(navigationLinks(await household.page("/wall/lists?" + query)).Calendar, calendar, query);
  }
});

test("the snapshot request of a lists page that carries a view with no date is answered about that kind of view of the household's date when it is asked", async (t) => {
  const household = await listsHousehold(t);
  const asked = async (query: string) => {
    const reply = await (await household.send("/wall/snapshot?" + query, household.wall)).json();
    return { month: reply.month, view: reply.view, date: reply.date };
  };
  assert.deepEqual(await asked("view=week"), { month: undefined, view: "week", date: "2027-06-10" });
  assert.deepEqual(await asked(""), { month: "2027-06", view: undefined, date: undefined });
  // Three weeks later the same requests are about that day's week and month.
  household.advance(21 * 24 * 60 * 60 * 1000);
  assert.deepEqual(await asked("view=week"), { month: undefined, view: "week", date: "2027-07-01" });
  assert.deepEqual(await asked(""), { month: "2027-07", view: undefined, date: undefined });
});

test("a carried calendar view is read from an address's query as a view at its date, a kind of view with no date, or the month of today, which carries nothing, and builds only the wall calendar's addresses", () => {
  for (const [query, carried, calendar, lists] of [
    ["", { kind: "month" }, "/wall/calendar", "/wall/lists"],
    ["?view=week", { kind: "week" }, "/wall/calendar?view=week", "/wall/lists?view=week"],
    ["?view=day", { kind: "day" }, "/wall/calendar?view=day", "/wall/lists?view=day"],
    ["?view=agenda", { kind: "agenda" }, "/wall/calendar?view=agenda", "/wall/lists?view=agenda"],
    ["?view=week&date=2027-06-10", { kind: "week", date: "2027-06-10" }, "/wall/calendar?view=week&date=2027-06-10", "/wall/lists?view=week&date=2027-06-10"],
    ["?month=2027-06", { kind: "month", date: "2027-06-01" }, "/wall/calendar?month=2027-06", "/wall/lists?month=2027-06"],
    // The first of a parameter named twice is read.
    ["?view=day&view=week", { kind: "day" }, "/wall/calendar?view=day", "/wall/lists?view=day"],
    ["?view=week&date=2027-06-10&date=2027-07-01", { kind: "week", date: "2027-06-10" }, "/wall/calendar?view=week&date=2027-06-10", "/wall/lists?view=week&date=2027-06-10"],
    // Anything a wall display cannot show carries nothing: the month of today.
    ["?view=week&date=", { kind: "month" }, "/wall/calendar", "/wall/lists"],
    ["?view=week&date=2027-13-40", { kind: "month" }, "/wall/calendar", "/wall/lists"],
    ["?view=week&date=//elsewhere.example", { kind: "month" }, "/wall/calendar", "/wall/lists"],
    ["?view=week%0D%0ALocation:%20https://elsewhere.example", { kind: "month" }, "/wall/calendar", "/wall/lists"],
    ["?view=//elsewhere.example", { kind: "month" }, "/wall/calendar", "/wall/lists"],
    ["?month=2027-06%0D%0A", { kind: "month" }, "/wall/calendar", "/wall/lists"],
    ["?date=2027-06-10", { kind: "month" }, "/wall/calendar", "/wall/lists"],
  ] as const) {
    const read = carriedCalendarView(query);
    assert.deepEqual(read, carried, query);
    assert.equal(carriedCalendarUrl(read), calendar, query);
    assert.equal(carryingCalendarView("/wall/lists", read), lists, query);
  }
});

test("the disconnected calendar page of a kind of view with no date names the kind alone, and the page reads it back, the month of today on the calendar's and the lists' addresses only", () => {
  assert.equal(disconnectedCalendarViewUrl({ kind: "week" }), "/wall/calendar?disconnected=1&view=week");
  assert.equal(disconnectedCalendarViewUrl({ kind: "month" }), "/wall/calendar?disconnected=1");
  assert.equal(disconnectedCalendarViewUrl({ kind: "day", date: "2027-06-10" }), "/wall/calendar?disconnected=1&view=day&date=2027-06-10");
  for (const [path, query, read] of [
    ["/wall/calendar", "?disconnected=1&view=week", { kind: "week" }],
    ["/wall/calendar", "?disconnected=1", { kind: "month" }],
    ["/wall/calendar", "", { kind: "month" }],
    ["/wall/lists/view", "?list=groceries", { kind: "month" }],
    ["/wall/calendar", "?disconnected=1&view=day&date=2027-06-10", { kind: "day", date: "2027-06-10" }],
    ["/wall/calendar", "?disconnected=1&month=2027-06", { kind: "month", date: "2027-06-01" }],
    // An address that names none of these, or whose own query names nothing of the calendar, returns to the view kept.
    ["/wall/calendar", "?disconnected=1&view=week&date=2027-13-40", undefined],
    ["/wall/calendar", "?disconnected=1&month=bad", undefined],
    ["/wall/layout", "", undefined],
    ["/wall", "", undefined],
  ] as const) {
    assert.deepEqual(disconnectedPageReturnView(path, query), read, path + query);
  }
});
