// The requests the wall display's script sends about the lists (#173): the lists reply, which tells an open index or
// list page whether what it shows has changed and gives it afresh, and the rename and item forms sent asking for JSON.
// Nothing of a list reaches the snapshot reply or the disconnected calendar page.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { readListsReply } from "../src/browser/lists-reply.ts";
import { origin, password, postedBy, withFields } from "./series-fixture.ts";

/** A claimed household with one paired wall display and the list Groceries, holding Milk. */
async function householdWithGroceries(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const app = openAdministration({ directory, origin, passwordCost: 1024 });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie: string, headers: Record<string, string> = {}) =>
    app.handle(new Request(origin + path, { headers: { Cookie: cookie, ...headers } }));
  const post = (path: string, fields: Record<string, string> | [string, string][], cookie: string, headers: Record<string, string> = {}) =>
    app.handle(new Request(origin + path, { method: "POST", headers: { Origin: origin, Cookie: cookie, ...headers }, body: new URLSearchParams(fields) }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" }, "");
  const admin = (await post("/sign-in", { password }, "")).headers.get("set-cookie")?.split(";")[0] ?? "";
  const wall = (await post("/wall/connect", { serverUrl: origin }, "")).headers.get("set-cookie")?.split(";")[0] ?? "";
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "";
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);

  const page = async (path: string) => {
    const opened = await send(path, wall);
    assert.equal(opened.status, 200, path);
    return opened.text();
  };
  /** Posts the form of a page, the first or the one with the id given, with fields typed into it. */
  const submit = async (path: string, typed: Record<string, string>, id?: string) => {
    const { path: action, fields } = postedBy(await page(path), { id });
    return post(action, withFields(fields, typed), wall);
  };
  const created = await submit("/wall/lists", { name: "Groceries" });
  const list = created.headers.get("location") ?? "";
  assert.equal((await submit(list, { text: "Milk" }, "add-item")).status, 303);
  const listId = new URL(origin + list).searchParams.get("list") ?? "";
  const milk = (await page(list)).match(/item=([0-9a-f-]{36})" aria-label="Edit Milk"/)?.[1] ?? "";
  assert.ok(milk);
  return { app, admin, wall, send, post, page, submit, list, listId, milk };
}

/** What a lists reply says, read as the wall display's script reads it. */
async function listsReplyOf(response: Response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.equal(response.headers.get("cache-control"), "no-store");
  const reply = readListsReply(await response.text());
  assert.ok(reply);
  return reply;
}

/** The value of a hook attribute on a page. */
const listsRevisionOf = (page: string) => page.match(/data-lists-revision="([^"]+)"/)?.[1];
/** The list's own revision, which a change posted from its page carries in its controls' forms. */
const storedRevisionOf = (page: string) => page.match(/name="revision" value="([^"]+)"/)?.[1];
/** Each part of a page that shows the lists, by its name, as the page renders it. */
const partsOf = (page: string) => Object.fromEntries([
  // A list's heading and its count of unchecked items, each in an element of its own.
  ...page.matchAll(/<(h1|p)(?: class="[^"]*")? data-stored-content="([a-z]+)">([^<]*)<\/\1>/g),
  ...page.matchAll(/<(div|section) data-stored-content="([a-z]+)">([\s\S]*?)<\/\1>(?=\s*(?:<nav|<h2>Add|<h2>Create|<\/section>))/g),
].map(([, , name, content]) => [name, content]));

test("the lists reply gives the revision of what a list's page shows, the same one its add form carries, and a change to the list replaces it", async (t) => {
  const { wall, send, page, submit, list, listId } = await householdWithGroceries(t);
  const before = await listsReplyOf(await send("/wall/lists/reply?list=" + listId, wall));

  assert.deepEqual(Object.keys(before), ["revision"]);
  assert.equal(before.revision, listsRevisionOf(await page(list)));

  assert.equal((await submit(list, { text: "Bread" }, "add-item")).status, 303);
  const after = await listsReplyOf(await send("/wall/lists/reply?list=" + listId, wall));
  assert.notEqual(after.revision, before.revision);
  assert.equal(after.revision, listsRevisionOf(await page(list)));
});

test("the lists reply about the index changes when a list's name or count of unchecked items does, as the index's create form says", async (t) => {
  const { wall, send, page, submit, list } = await householdWithGroceries(t);
  const revision = async () => (await listsReplyOf(await send("/wall/lists/reply", wall))).revision;
  const first = await revision();
  assert.equal(first, listsRevisionOf(await page("/wall/lists")));

  assert.equal((await submit(list, { text: "Bread" }, "add-item")).status, 303);
  const second = await revision();
  assert.notEqual(second, first);
  assert.equal(second, listsRevisionOf(await page("/wall/lists")));
  assert.equal((await submit("/wall/lists", { name: "Packing" })).status, 303);
  assert.notEqual(await revision(), second);
});

test("asked with the content parameter, the lists reply gives the tab's title and every part of the page as the page renders it", async (t) => {
  const { wall, send, page, list, listId } = await householdWithGroceries(t);

  const aboutList = await listsReplyOf(await send(`/wall/lists/reply?list=${listId}&content=1`, wall));
  const listPage = await page(list);
  assert.equal(aboutList.revision, listsRevisionOf(listPage));
  assert.equal(aboutList.content?.title, "Groceries · OpenSkyframe");
  assert.deepEqual(aboutList.content?.parts, partsOf(listPage));
  assert.deepEqual(Object.keys(aboutList.content?.parts ?? {}), ["heading", "count", "items", "checked"]);
  assert.match(aboutList.content?.parts.items ?? "", /Milk/);

  const aboutIndex = await listsReplyOf(await send("/wall/lists/reply?content=1", wall));
  assert.equal(aboutIndex.content?.title, "Lists · OpenSkyframe");
  assert.deepEqual(aboutIndex.content?.parts, partsOf(await page("/wall/lists")));
  assert.match(aboutIndex.content?.parts.lists ?? "", /Groceries/);
});

test("the lists reply about a list that is not there is status 404, and to a display that is not paired it is status 403 and never a redirect", async (t) => {
  const { app, admin, wall, send, post, listId } = await householdWithGroceries(t);
  assert.equal((await send("/wall/lists/reply?list=00000000-0000-4000-8000-000000000000", wall)).status, 404);

  const management = await (await send("/admin", admin)).text();
  const displayId = management.match(/name="displayId" value="(\d+)"/)?.[1] ?? "";
  assert.equal((await post("/admin/displays/revoke", { displayId }, admin)).status, 303);
  for (const path of ["/wall/lists/reply", "/wall/lists/reply?list=" + listId]) {
    const refused = await send(path, wall);
    assert.equal(refused.status, 403, path);
    assert.equal(refused.headers.get("location"), null, path);
  }
  // A page is still redirected to pairing, as before.
  assert.equal((await send("/wall/lists", wall)).headers.get("location"), "/wall");
  assert.ok(app);
});

test("the rename and item forms sent asking for JSON are answered with change replies, and their own addresses asked for JSON give the list or the item as it is now", async (t) => {
  const { wall, send, post, page, list, listId, milk } = await householdWithGroceries(t);
  const json = { Accept: "application/json" };
  const renameAddress = "/wall/lists/rename?list=" + listId;
  const itemAddress = `/wall/lists/items/edit?list=${listId}&item=${milk}`;

  const current = await send(renameAddress, wall, json);
  assert.equal(current.status, 409);
  const { revision, currentEventHtml, outcome } = await current.json() as { revision: string; currentEventHtml: string; outcome: string };
  assert.equal(outcome, "stale");
  assert.match(currentEventHtml, /Current name<\/h2>\s*<p>Groceries<\/p>/);
  assert.equal(revision, storedRevisionOf(await page(list)));

  const stale = await post(itemAddress, { list: listId, item: milk, revision: "out-of-date", text: "Oat milk" }, wall, json);
  assert.equal(stale.status, 409);
  assert.match((await stale.json()).currentEventHtml, /Current item<\/h2>\s*<p>Milk<\/p>/);

  const saved = await post(itemAddress, { list: listId, item: milk, revision, text: "Oat milk" }, wall, json);
  assert.deepEqual([saved.status, await saved.json()], [200, { outcome: "applied", location: list }]);
  assert.match(await page(list), /Oat milk/);

  const gone = await post(`/wall/lists/items/edit?list=${listId}&item=${listId}`, { list: listId, item: listId, revision, text: "Tea" }, wall, json);
  assert.deepEqual([gone.status, await gone.json()], [404, { outcome: "missing" }]);
  const goneItem = await send(`/wall/lists/items/edit?list=${listId}&item=${listId}`, wall, json);
  assert.deepEqual([goneItem.status, await goneItem.json()], [404, { outcome: "missing" }]);
});

test("an item form or a rename form sent asking for JSON about a list that was deleted is answered missing with the words that the list is no longer available, and one about a removed item of a list still there without them", async (t) => {
  const { wall, send, post, page, list, listId, milk } = await householdWithGroceries(t);
  const json = { Accept: "application/json" };
  const revision = storedRevisionOf(await page(list)) ?? "";
  const itemAddress = `/wall/lists/items/edit?list=${listId}&item=${milk}`;
  const itemGone = `/wall/lists/items/edit?list=${listId}&item=${listId}`;
  const removedItem = await post(itemGone, { list: listId, item: listId, revision, text: "Tea" }, wall, json);
  assert.deepEqual([removedItem.status, await removedItem.json()], [404, { outcome: "missing" }]);

  const deletion = postedBy(await page(`/wall/lists/delete?list=${listId}`));
  assert.equal((await post(deletion.path, withFields(deletion.fields, { password }), wall)).status, 303);

  const listGone = { outcome: "missing", message: "List no longer available." };
  const item = await post(itemAddress, { list: listId, item: milk, revision, text: "Oat milk" }, wall, json);
  assert.deepEqual([item.status, await item.json()], [404, listGone]);
  const itemAsked = await send(itemAddress, wall, json);
  assert.deepEqual([itemAsked.status, await itemAsked.json()], [404, listGone]);
  const rename = await post("/wall/lists/rename?list=" + listId, { list: listId, revision, name: "Weekly groceries" }, wall, json);
  assert.deepEqual([rename.status, await rename.json()], [404, listGone]);
});

test("a rename or item form sent asking for JSON by a display that is not paired is answered as not permitted", async (t) => {
  const { admin, wall, send, post, listId, milk } = await householdWithGroceries(t);
  const management = await (await send("/admin", admin)).text();
  const displayId = management.match(/name="displayId" value="(\d+)"/)?.[1] ?? "";
  assert.equal((await post("/admin/displays/revoke", { displayId }, admin)).status, 303);
  const json = { Accept: "application/json" };

  for (const response of [
    await post("/wall/lists/rename?list=" + listId, { list: listId, revision: "any", name: "Weekly groceries" }, wall, json),
    await send(`/wall/lists/items/edit?list=${listId}&item=${milk}`, wall, json),
  ]) {
    assert.deepEqual([response.status, await response.json()], [403, { outcome: "not-permitted" }]);
  }
});

test("neither the snapshot reply nor the disconnected calendar page the service worker delivers holds anything of a list", async (t) => {
  const { wall, send, submit, list } = await householdWithGroceries(t);
  assert.equal((await submit(list, { text: "Bread" }, "add-item")).status, 303);

  const snapshot = await (await send("/wall/snapshot?month=2027-06", wall)).text();
  const worker = await (await send("/wall/snapshot-worker.js", wall)).text();
  for (const [name, text] of Object.entries({ snapshot, worker })) {
    for (const word of ["Groceries", "Milk", "Bread"]) assert.ok(!text.includes(word), `${word} in the ${name}`);
  }
  assert.deepEqual(Object.keys(JSON.parse(snapshot)).sort(),
    ["appearance", "calendarHtml", "canEdit", "expiresAt", "householdTimezone", "idleSettings", "month", "perimeterHtml", "refreshedAt", "revision", "title", "version"]);
});
