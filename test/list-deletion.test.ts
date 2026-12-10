// Deleting an entire shared list at a wall display with the administrator password (#172): requests to the app's
// handler, on a household that also has a series, so that a list deletion and a series change can be seen sharing
// one wall display's count of wrong passwords. The clock the limit runs on is driven by the test, and no test waits.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { updateHoldFile } from "../src/updates.ts";
import {
  linksOf, minute, password, passwordFieldOf, postedBy, seriesHousehold, storedEvents, lesson, withFields, wrongPassword, type Fields,
} from "./series-fixture.ts";

const lists = "/wall/lists";
const tooManyWrongPasswords = /Too many wrong passwords were entered at this wall display\. Nothing was deleted\. Try again in (\d+) minutes?\./;

/** Every stored list with the texts of its items, in the order stored. */
function storedLists(directory: string) {
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  try {
    return database.prepare("SELECT id, name, revision FROM shared_lists ORDER BY name").all().map(({ id, name, revision }) => ({
      id, name, revision,
      items: database.prepare("SELECT text FROM shared_list_items WHERE list_id = ? ORDER BY position").all(id).map(({ text }) => text),
    }));
  } finally {
    database.close();
  }
}

/** The address of the link with the accessible name given. */
function linkNamed(page: string, name: string) {
  const link = linksOf(page).find((link) => link.name === name);
  assert.ok(link, `Expected a link named ${name}`);
  return link.href;
}

/**
 * The series household with a list, Groceries, of three items, one of them checked, and a second list, Packing, so
 * that the index shows something once Groceries is gone.
 */
async function listHousehold(t: TestContext) {
  const household = await seriesHousehold(t);
  const { post, send, wall, directory } = household;
  async function createList(name: string, items: string[]) {
    const id = randomUUID();
    assert.equal((await post(lists, { requestId: id, name }, wall)).status, 303, name);
    for (const text of items) assert.equal((await post(lists + "/items", { list: id, requestId: randomUUID(), text }, wall)).status, 303, text);
    return id;
  }
  const groceries = await createList("Groceries", ["Milk", "Bread", "Eggs"]);
  await createList("Packing", []);
  const listAddress = `/wall/lists/view?list=${groceries}`;
  const eggs = (await (await send(listAddress, wall)).text()).match(/<form method="post" action="\/wall\/lists\/items\/check">[\s\S]*?name="item" value="([^"]+)"[\s\S]*?aria-label="Check off Eggs"/);
  assert.ok(eggs);
  assert.equal((await post("/wall/lists/items/check", { list: groceries, item: eggs[1] }, wall)).status, 303);

  /** Opens the confirmation from the list page's link, at a wall display. */
  async function openConfirmation(display = wall) {
    const listPage = await (await send(listAddress, display)).text();
    const opened = await send(linkNamed(listPage, "Delete list"), display);
    assert.equal(opened.status, 200);
    const page = await opened.text();
    return { page, ...postedBy(page) };
  }
  const confirmation = await openConfirmation();
  /** Posts the confirmation opened at the start, or another, with a password typed into it. */
  const confirm = (typed: string, display = wall, opened: { path: string; fields: Fields } = confirmation) =>
    post(opened.path, withFields(opened.fields, { password: typed }), display);
  const groceriesStored = () => storedLists(directory).find(({ id }) => id === groceries);
  return { ...household, groceries, listAddress, createList, openConfirmation, confirmation, confirm, groceriesStored };
}

test("the confirmation reached from a list's page names the list and its number of items, asks for the administrator password, and holds the list's revision", async (t) => {
  const { confirmation, groceriesStored, listAddress } = await listHousehold(t);

  assert.match(confirmation.page, /<h1>Delete list<\/h1>/);
  assert.match(confirmation.page, /<p>Delete Groceries\? This removes the list and its 3 items\. None of them can be restored\.<\/p>/);
  assert.match(passwordFieldOf(confirmation.page), /type="password"/);
  assert.doesNotMatch(passwordFieldOf(confirmation.page), /\svalue=/);
  assert.deepEqual(confirmation.fields, [["list", groceriesStored()?.id], ["revision", groceriesStored()?.revision], ["password", ""]]);
  assert.match(confirmation.page, /<button type="submit">Delete list<\/button>/);
  assert.deepEqual(linksOf(confirmation.page), [{ name: "Cancel", href: listAddress }]);
  assert.doesNotMatch(confirmation.page, /<style|\sstyle=/i);
});

test("a list with no items is confirmed as having none", async (t) => {
  const { send, wall, createList } = await listHousehold(t);
  const empty = await createList("Camping", []);

  const page = await (await send(`/wall/lists/delete?list=${empty}`, wall)).text();

  assert.match(page, /<p>Delete Camping\? The list has no items\. It cannot be restored\.<\/p>/);
});

test("the correct password deletes the list and its items and redirects to Lists, which no longer shows it, and sets no cookie", async (t) => {
  const { confirm, send, wall, directory, groceries } = await listHousehold(t);

  const deleted = await confirm(password);

  assert.equal(deleted.status, 303);
  assert.equal(deleted.headers.get("location"), lists);
  assert.equal(deleted.headers.get("set-cookie"), null);
  assert.ok(!(await deleted.text()).includes(password));
  assert.deepEqual(storedLists(directory), [{ id: storedLists(directory)[0].id, name: "Packing", revision: storedLists(directory)[0].revision, items: [] }]);
  const items = new DatabaseSync(join(directory, "household.sqlite3"));
  try {
    assert.equal(items.prepare("SELECT COUNT(*) AS count FROM shared_list_items WHERE list_id = ?").get(groceries)?.count, 0);
  } finally {
    items.close();
  }
  const index = await (await send(lists, wall)).text();
  assert.doesNotMatch(index, /Groceries/);
  assert.match(index, /Packing/);
});

test("a wrong or empty password is answered with status 401, the confirmation again with an empty password field, and the list intact", async (t) => {
  const { confirm, groceriesStored, confirmation } = await listHousehold(t);
  const before = groceriesStored();

  for (const typed of [wrongPassword, ""]) {
    const refused = await confirm(typed);
    assert.equal(refused.status, 401, typed);
    const page = await refused.text();
    assert.match(page, /<p class="error" role="alert" id="page-error">The administrator password is incorrect\. Nothing was deleted\.<\/p>/);
    assert.match(page, /<p>Delete Groceries\? This removes the list and its 3 items\./);
    assert.deepEqual(postedBy(page), { path: confirmation.path, fields: confirmation.fields });
    assert.doesNotMatch(passwordFieldOf(page), /\svalue=/);
    if (typed) assert.ok(!page.includes(typed));
  }
  assert.deepEqual(groceriesStored(), before);
});

test("wrong passwords for a list deletion and for a series change at one wall display add to one count, and the refusal period they start refuses both with status 429 and the wait", async (t) => {
  const { confirm, editSeries, groceriesStored, pass } = await listHousehold(t);

  // Alternating, so that neither kind alone reaches five.
  for (const kind of ["list", "series", "list", "series", "list"]) {
    const refused = kind === "list" ? await confirm(wrongPassword) : await editSeries({ title: "Cello lesson" }, wrongPassword);
    assert.equal(refused.status, 401, kind);
  }

  const listRefused = await confirm(password);
  assert.equal(listRefused.status, 429);
  assert.equal(listRefused.headers.get("retry-after"), "60");
  const page = await listRefused.text();
  assert.equal(page.match(tooManyWrongPasswords)?.[1], "1");
  assert.doesNotMatch(passwordFieldOf(page), /\svalue=/);
  assert.ok(!page.includes(password));
  const seriesRefused = await editSeries({ title: "Cello lesson" }, password);
  assert.equal(seriesRefused.status, 429);
  assert.equal(seriesRefused.headers.get("retry-after"), "60");
  assert.match(await seriesRefused.text(), /Too many wrong passwords were entered at this wall display\. Nothing was changed\. Try again in 1 minute\./);
  assert.ok(groceriesStored());

  pass(minute);
  assert.equal((await confirm(password)).status, 303);
  assert.equal(groceriesStored(), undefined);
});

test("a series change's wrong passwords followed by one for a list deletion start the refusal period at the fifth", async (t) => {
  const { confirm, editSeries, directory } = await listHousehold(t);
  for (let count = 1; count <= 4; count++) assert.equal((await editSeries({ title: "Cello lesson" }, wrongPassword)).status, 401);

  assert.equal((await confirm(wrongPassword)).status, 401);

  assert.equal((await editSeries({ title: "Cello lesson" }, password)).status, 429);
  assert.equal(storedEvents(directory).find(({ id }) => id === lesson)?.title, "Piano lesson");
});

test("the correct password for a list deletion clears that wall display's count: four more wrong passwords start no refusal period", async (t) => {
  const { confirm, editSeries, createList, send, wall, directory } = await listHousehold(t);
  for (let count = 1; count <= 4; count++) assert.equal((await confirm(wrongPassword)).status, 401);
  assert.equal((await confirm(password)).status, 303);

  const camping = await createList("Camping", ["Tent"]);
  const opened = postedBy(await (await send(`/wall/lists/delete?list=${camping}`, wall)).text());
  for (let count = 1; count <= 2; count++) assert.equal((await confirm(wrongPassword, wall, opened)).status, 401);
  for (let count = 1; count <= 2; count++) assert.equal((await editSeries({ title: "Cello lesson" }, wrongPassword)).status, 401);

  assert.equal((await editSeries({ title: "Cello lesson" }, password)).status, 303);
  assert.equal(storedEvents(directory).find(({ id }) => id === lesson)?.title, "Cello lesson");
});

test("wrong passwords for a list deletion leave the sign-in page and every other wall display as they were", async (t) => {
  const { confirm, pairWall, post, send, openConfirmation, groceriesStored } = await listHousehold(t);
  const otherWall = await pairWall();
  const atOtherWall = await openConfirmation(otherWall);
  for (let count = 1; count <= 5; count++) assert.equal((await confirm(wrongPassword)).status, 401);
  assert.equal((await confirm(password)).status, 429);

  const signedIn = await post("/sign-in", { password });
  assert.equal(signedIn.status, 303);
  assert.equal((await send("/admin", signedIn.headers.get("set-cookie")?.split(";")[0] ?? "")).status, 200);
  // Four wrong passwords at the other wall display start no period there: its count began at nothing.
  for (let count = 1; count <= 4; count++) assert.equal((await confirm(wrongPassword, otherWall, atOtherWall)).status, 401);
  assert.equal((await confirm(password, otherWall, atOtherWall)).status, 303);
  assert.equal(groceriesStored(), undefined);
});

test("a confirmation posted with a revision that is not the list's is answered with status 409 and the confirmation as the list is now, and no password is checked or counted", async (t) => {
  const { confirm, post, wall, groceries, groceriesStored, openConfirmation } = await listHousehold(t);
  assert.equal((await post(lists + "/items", { list: groceries, requestId: randomUUID(), text: "Tea" }, wall)).status, 303);
  const before = groceriesStored();

  // More stale posts than the wrong passwords that start a refusal period, with the wrong password and with none.
  for (const typed of [wrongPassword, wrongPassword, wrongPassword, "", "", password]) {
    const refused = await confirm(typed);
    assert.equal(refused.status, 409, typed);
    const page = await refused.text();
    assert.match(page, /<p class="error" role="alert" id="page-error">Another wall display changed this list\. Review it before confirming deletion\.<\/p>/);
    assert.match(page, /<p>Delete Groceries\? This removes the list and its 4 items\./);
    assert.deepEqual(postedBy(page).fields, [["list", groceries], ["revision", before?.revision], ["password", ""]]);
    if (typed) assert.ok(!page.includes(typed));
  }
  assert.deepEqual(groceriesStored(), before);

  // Nothing was counted: four wrong passwords on the current confirmation start no period, and the correct one deletes.
  const current = await openConfirmation();
  for (let count = 1; count <= 4; count++) assert.equal((await confirm(wrongPassword, wall, current)).status, 401);
  assert.equal((await confirm(password, wall, current)).status, 303);
});

test("during a refusal period a stale confirmation is still answered with status 409", async (t) => {
  const { confirm, post, wall, groceries } = await listHousehold(t);
  for (let count = 1; count <= 5; count++) assert.equal((await confirm(wrongPassword)).status, 401);
  assert.equal((await post(lists + "/items", { list: groceries, requestId: randomUUID(), text: "Tea" }, wall)).status, 303);

  assert.equal((await confirm(password)).status, 409);
});

test("a confirmation for a list that no longer exists is answered with status 404 and a link back to Lists, and no password is checked or counted", async (t) => {
  const { confirm, confirmation, createList, send, wall } = await listHousehold(t);
  const camping = await createList("Camping", ["Tent"]);
  const campingConfirmation = postedBy(await (await send(`/wall/lists/delete?list=${camping}`, wall)).text());
  assert.equal((await confirm(password)).status, 303);

  for (const typed of [wrongPassword, wrongPassword, wrongPassword, wrongPassword, wrongPassword, password]) {
    const missing = await confirm(typed, wall, confirmation);
    assert.equal(missing.status, 404, typed);
    const page = await missing.text();
    assert.deepEqual(linksOf(page), [{ name: "Return to Lists", href: lists }]);
    assert.ok(!page.includes(typed || "\u0000"));
  }
  assert.equal((await send(confirmation.path + "?list=" + confirmation.fields[0][1], wall)).status, 404);

  for (let count = 1; count <= 4; count++) assert.equal((await confirm(wrongPassword, wall, campingConfirmation)).status, 401);
  assert.equal((await confirm(password, wall, campingConfirmation)).status, 303);
});

test("Cancel returns to the list's page with nothing changed", async (t) => {
  const { confirmation, send, wall, groceriesStored, listAddress } = await listHousehold(t);
  const before = groceriesStored();

  const cancelled = await send(linkNamed(confirmation.page, "Cancel"), wall);

  assert.equal(cancelled.status, 200);
  assert.equal(linkNamed(confirmation.page, "Cancel"), listAddress);
  assert.match(await cancelled.text(), /<h1 data-stored-content="heading">Groceries<\/h1>/);
  assert.deepEqual(groceriesStored(), before);
});

test("after deletion, the list's page and every change to it or its items is answered with status 404", async (t) => {
  const { confirm, confirmation, send, post, wall, groceries, listAddress } = await listHousehold(t);
  const listPage = await (await send(listAddress, wall)).text();
  const item = listPage.match(/name="item" value="([^"]+)"/)?.[1] ?? "";
  const revision = confirmation.fields.find(([name]) => name === "revision")?.[1] ?? "";
  assert.equal((await confirm(password)).status, 303);

  for (const path of [listAddress, `/wall/lists/rename?list=${groceries}`, `/wall/lists/items/edit?list=${groceries}&item=${item}`,
    `/wall/lists/remove-checked?list=${groceries}`, `/wall/lists/delete?list=${groceries}`]) {
    assert.equal((await send(path, wall)).status, 404, path);
  }
  const changes: [string, Record<string, string>][] = [
    ["/wall/lists/items", { list: groceries, requestId: randomUUID(), text: "Tea" }],
    ["/wall/lists/items/check", { list: groceries, item }],
    ["/wall/lists/items/uncheck", { list: groceries, item }],
    ["/wall/lists/rename", { list: groceries, revision, name: "Market" }],
    ["/wall/lists/items/edit", { list: groceries, item, revision, text: "Oat milk" }],
    ["/wall/lists/items/move-down", { list: groceries, item, revision }],
    ["/wall/lists/items/move-up", { list: groceries, item, revision }],
    ["/wall/lists/items/remove", { list: groceries, item, revision }],
    ["/wall/lists/remove-checked", { list: groceries, revision }],
    ["/wall/lists/delete", { list: groceries, revision, password }],
  ];
  for (const [path, fields] of changes) assert.equal((await post(path, fields, wall)).status, 404, path);
});

test("a confirmation posted while writes are paused is refused with status 503 and from a wall display whose pairing was revoked with status 403, with no password checked or counted and nothing deleted", async (t) => {
  const { confirm, directory, post, admin, groceriesStored, openConfirmation, pairWall } = await listHousehold(t);
  const before = groceriesStored();

  writeFileSync(join(directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });
  for (let count = 1; count <= 5; count++) {
    const paused = await confirm(count === 5 ? password : wrongPassword);
    assert.equal(paused.status, 503);
    assert.ok(!(await paused.text()).includes(password));
  }
  rmSync(join(directory, updateHoldFile));
  assert.deepEqual(groceriesStored(), before);

  const otherWall = await pairWall();
  const atOtherWall = await openConfirmation(otherWall);
  assert.equal((await post("/admin/displays/revoke", { displayId: "2" }, admin)).status, 303);
  const revoked = await confirm(password, otherWall, atOtherWall);
  assert.equal(revoked.status, 403);
  assert.match(await revoked.text(), /data-clear-calendar-snapshot/);
  assert.deepEqual(groceriesStored(), before);

  // None of the posts above was counted.
  for (let count = 1; count <= 4; count++) assert.equal((await confirm(wrongPassword)).status, 401);
  assert.equal((await confirm(password)).status, 303);
});
