// The lists forms with a draft and the lists pages on the wall display's connection module when the server is lost
// and answers again (#173), told through the in-memory adapters.
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { snapshotStore } from "../src/browser/calendar-snapshot.ts";
import { changeReplyStatus, type ChangeReply } from "../src/browser/change-reply.ts";
import type { ListsContent, ListsReply } from "../src/browser/lists-reply.ts";
import { connectWallDisplay, type FormSubject } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage, type InMemoryRequest } from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);
const unavailable = "Unavailable while disconnected";
const paused = "Server connection lost. Saving is paused.";

/** What the server answers a snapshot request with: the calendar only, which says nothing of a list. */
function snapshotReply() {
  return {
    version: 1, title: "June 2027", month: "2027-06", calendarHtml: "<table><tr><td>Dentist</td></tr></table>",
    refreshedAt: noon, expiresAt: noon + day, revision: "calendar-1", canEdit: true,
  };
}

const changeReply = (reply: ChangeReply) => reply;
const listsReply = (reply: ListsReply) => reply;

/** What the household's list looks like on its page, by part, as the server rendered it, and as it is after it changed. */
const groceries: ListsContent = {
  title: "Groceries · OpenSkyframe",
  parts: { heading: "<h1>Groceries</h1><p>2 unchecked items</p>", items: "<li>Milk</li><li>Bread</li>", checked: "<li>Eggs</li>" },
};
const changedGroceries: ListsContent = {
  title: "Groceries · OpenSkyframe",
  parts: { heading: "<h1>Groceries</h1><p>3 unchecked items</p>", items: "<li>Milk</li><li>Bread</li><li>Tea</li>", checked: "" },
};
const index: ListsContent = { title: "Lists · OpenSkyframe", parts: { lists: "<li>Groceries 2 unchecked items</li><li>Packing</li>" } };
/** The words of the household's lists, none of which may be kept or shown while the server is lost. */
const listWords = ["Groceries", "Packing", "Milk", "Bread", "Eggs", "Tea", "unchecked", "Oat"];

/**
 * The four lists forms with a draft, as the server renders each, and what the household typed into each. The rename
 * and item forms are rendered holding the list's name and the item's text, and stay when the server is lost only once
 * they hold a draft: something other than what they were rendered with.
 */
const forms = {
  "create list": {
    subject: { about: "stored", name: "List", page: { list: undefined, revision: "index-1" } },
    address: "/wall/lists", pageContent: index, typed: { name: "Holiday packing" }, listsReply: "/wall/lists/reply",
  },
  "add item": {
    subject: { about: "stored", name: "Item", page: { list: "groceries", revision: "list-1" } },
    address: "/wall/lists/items", pageContent: groceries, typed: { text: "Oat milk" }, listsReply: "/wall/lists/reply?list=groceries",
  },
  rename: {
    subject: { about: "stored", name: "List", staysOnlyWithDraft: true, draftField: "name" },
    address: "/wall/lists/rename?list=groceries", pageContent: undefined, typed: { name: "Weekly groceries" }, listsReply: undefined,
  },
  "edit item": {
    subject: { about: "stored", name: "Item", staysOnlyWithDraft: true, draftField: "text" },
    address: "/wall/lists/items/edit?list=groceries&item=milk", pageContent: undefined, typed: { text: "Oat milk" }, listsReply: undefined,
  },
} satisfies Record<string, {
  subject: FormSubject; address: string; pageContent: ListsContent | undefined; typed: Record<string, string>; listsReply: string | undefined;
}>;
type FormName = keyof typeof forms;

/** A wall display with nothing kept, whose clock reads noon. */
function wallDisplay() {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(noon);
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
  return { storage, clock, snapshots };
}

/**
 * Opens one of the four forms on a display, with `typed` typed into it, which is the form's own draft unless told
 * otherwise. `rendered` is the error it was rendered with. `moments` holds what the household saw at the moment of each instruction.
 */
function openForm(name: FormName, { typed, display = wallDisplay(), rendered = {} }: {
  typed?: Record<string, string>; display?: ReturnType<typeof wallDisplay>;
  rendered?: { renderedError?: string; renderedFieldInError?: string };
} = {}) {
  const shape = forms[name];
  const network = inMemoryNetwork(display.clock);
  const moments: { told: string; seen: ReturnType<typeof page.seen>; revealed: boolean }[] = [];
  const page = inMemoryPage({
    kind: "form", action: "Saving", subject: shape.subject, address: shape.address,
    ...(shape.pageContent === undefined ? {} : { pageContent: shape.pageContent }), ...rendered,
  }, (told) => moments.push({ told, seen: page.seen(), revealed: page.revealed() }));
  Object.assign(page.form.fields, typed ?? shape.typed);
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  const latest = () => network.requests.at(-1) as InMemoryRequest;
  return { display, network, page, form: page.form, moments, latest, shape };
}

type Opened = ReturnType<typeof openForm>;

/** Answers the snapshot request just sent and, on the index or a list's page, the lists reply that follows it. */
async function answer({ network, latest, shape }: Opened, revision?: string) {
  latest().reply(200, snapshotReply());
  await settled();
  if (shape.listsReply === undefined) return;
  assert.equal(latest().url, shape.listsReply);
  latest().reply(200, listsReply({ revision: revision ?? (shape.subject as { page: { revision: string } }).page.revision }));
  await settled();
  assert.ok(network.requests.length > 0);
}

/** One of the four forms, open with its draft, whose first requests were answered: saving is allowed. */
async function connected(name: FormName, options: Parameters<typeof openForm>[1] = {}) {
  const opened = openForm(name, options);
  await settled();
  await answer(opened);
  return opened;
}

/** The server is lost: the snapshot request 15 seconds later fails. */
async function loseServer({ display, latest }: Opened) {
  display.clock.advance(15_000);
  await settled();
  latest().fail();
  await settled();
}

/** Nothing the display keeps holds a word of a list or an item. */
function assertNoListKept(display: ReturnType<typeof wallDisplay>) {
  const kept = JSON.stringify([...display.storage.entries]);
  for (const word of listWords) assert.ok(!kept.includes(word), `${word} is kept: ${kept}`);
}

/** Nothing the household sees holds a word of a list or an item, other than the draft it typed. */
function assertNoListShown(seen: ReturnType<Opened["page"]["seen"]>) {
  const { fields: _draft, ...shown } = seen;
  const text = JSON.stringify(shown);
  for (const word of listWords) assert.ok(!text.includes(word), `${word} is shown: ${text}`);
}

/** A stale save through the module of the rename or item form: the panel then holds the list or the item as it is now. */
async function afterStaleSave(name: "rename" | "edit item", current: string) {
  const opened = await connected(name);
  opened.page.pressSubmit();
  await settled();
  opened.latest().reply(200, snapshotReply());
  await settled();
  assert.equal(opened.latest().method, "POST");
  opened.latest().reply(409, changeReply({
    outcome: "stale", message: "Another wall display changed this list.", currentEventHtml: current, revision: "list-2",
  }));
  await settled();
  assert.equal(opened.page.seen().currentEvent, current);
  return opened;
}

for (const name of Object.keys(forms) as FormName[]) {
  test(`the ${name} form keeps the typed text unchanged, disables its button and says saving is paused at the moment the server is lost, and at the moment the server answers again the button is enabled with the text unchanged`, async () => {
    const opened = await connected(name);
    const { display, form, moments, latest } = opened;

    await loseServer(opened);
    const lost = moments.at(-1);
    assert.equal(lost?.told, "show form");
    assert.deepEqual(lost?.seen.fields, opened.shape.typed);
    assert.equal(lost?.seen.canSubmit, false);
    assert.equal(lost?.seen.message, paused);
    assert.equal(form.shown?.subjectReplacedBy, unavailable);
    assertNoListKept(display);

    display.clock.advance(3_000);
    await settled();
    await answer(opened);
    const restored = moments.find((moment, at) => at > moments.indexOf(lost) && moment.told === "show form");
    assert.deepEqual(restored?.seen.fields, opened.shape.typed);
    assert.equal(restored?.seen.canSubmit, true);
    assert.equal(restored?.seen.message, "");
    assert.equal(latest().method, "GET");
    assertNoListKept(display);
  });
}

for (const [name, current, text] of [["rename", "<h2>Current name</h2><p>Groceries</p>", "Weekly groceries"], ["edit item", "<h2>Current item</h2><p>Milk</p>", "Oat milk"]] as const) {
  test(`the ${name} form posted through the module and refused with status 409 shows the server's message and the current state with the draft unchanged`, async () => {
    const { form, network } = await afterStaleSave(name, current);

    assert.equal(form.shown?.error, "Another wall display changed this list.");
    assert.equal(form.currentEvent, current);
    assert.equal(form.shown?.showsCurrentEvent, true);
    assert.equal(form.revision, "list-2");
    assert.ok(Object.values(form.fields).includes(text));
    assert.equal(network.requests.filter((request) => request.method === "POST").length, 1);
  });

  test(`the ${name} form after a stale save shows the draft unchanged and "${unavailable}" where the current state was at the moment the server is lost, and the current state around the unchanged draft at the moment the server answers again`, async () => {
    const opened = await afterStaleSave(name, current);
    const { display, page, moments, latest, network } = opened;

    await loseServer(opened);
    const lost = page.seen();
    assert.deepEqual(lost.fields, opened.shape.typed);
    assert.equal(lost.currentEvent, unavailable);
    assert.equal(lost.message, paused);
    assertNoListShown(lost);

    display.clock.advance(3_000);
    await settled();
    latest().reply(200, snapshotReply());
    await settled();
    // The current state is asked for again at the form's own address, as "Review current event" does: no change is sent.
    const asked = latest();
    assert.deepEqual([asked.url, asked.method, asked.asksForJson], [opened.shape.address, "GET", true]);
    assert.equal(page.seen().currentEvent, unavailable);
    const now = name === "rename" ? "<h2>Current name</h2><p>Groceries for the week</p>" : "<h2>Current item</h2><p>Milk, 2 litres</p>";
    asked.reply(409, changeReply({ outcome: "stale", message: "Another wall display changed this list.", currentEventHtml: now, revision: "list-3" }));
    await settled();
    const restored = moments.at(-1);
    assert.equal(restored?.told, "show form");
    assert.equal(restored?.seen.currentEvent, now);
    assert.deepEqual(restored?.seen.fields, opened.shape.typed);
    assert.equal(restored?.seen.canSubmit, true);
    assert.equal(page.form.revision, "list-3");
    assert.equal(network.requests.filter((request) => request.method === "POST").length, 1);
    assertNoListKept(display);
  });

  test(`the ${name} form pressed after an outage before what it changes is told as it is now saves nothing over a change that is told meanwhile, shows that change for review with the draft unchanged, and saves at the next press`, async () => {
    const opened = await afterStaleSave(name, current);
    const { display, page, form, latest, network } = opened;
    const saves = () => network.requests.filter((request) => request.method === "POST");
    await loseServer(opened);
    display.clock.advance(3_000);
    await settled();
    latest().reply(200, snapshotReply());
    await settled();
    const asked = latest();
    assert.equal(asked.asksForJson, true);

    page.pressSubmit();
    await settled();
    const now = current.replace(/<p>.*<\/p>/, "<p>Saturday market</p>");
    asked.reply(409, changeReply({ outcome: "stale", message: "Another wall display changed this list.", currentEventHtml: now, revision: "list-3" }));
    await settled();
    // Whatever the press asked is answered after that.
    for (const request of network.requests.slice(network.requests.indexOf(asked) + 1)) request.reply(200, snapshotReply());
    await settled();
    assert.equal(saves().length, 1);
    assert.equal(form.shown?.error, "Another wall display changed this list.");
    assert.equal(page.seen().currentEvent, now);
    assert.deepEqual(page.seen().fields, opened.shape.typed);
    assert.equal(page.seen().canSubmit, true);

    page.pressSubmit();
    await settled();
    latest().reply(200, snapshotReply());
    await settled();
    assert.equal(saves().length, 2);
    assert.equal(new URLSearchParams(saves()[1].form).get("revision"), "list-3");
  });
}

test("a list's page with an empty add field leaves for the disconnected calendar when the server is lost, and when the server answers again the wall display goes to the calendar, not to the list's page", async () => {
  const opened = await connected("add item", { typed: { text: "" } });
  const { display, page, moments } = opened;

  await loseServer(opened);
  assert.deepEqual(page.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1"]);
  assert.equal(moments.at(-1)?.revealed, false);
  assertNoListKept(display);

  // The disconnected calendar page the browser opens there: the server answers its next look.
  const network = inMemoryNetwork(display.clock);
  // Its address names no view: the month view of today, which the browser reads as the month with no date.
  const disconnected = inMemoryPage({ kind: "disconnected", shows: { kind: "month" } });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page: disconnected });
  await settled();
  assert.match(disconnected.screen()?.calendar?.html ?? "", /Dentist/);
  assertNoListShown({ fields: {}, ...disconnected.screen() } as never);
  network.requests[0].reply(200);
  await settled();
  // The calendar's own address, the month of whatever date it is then: the wall follows today (owner's ruling).
  assert.equal(disconnected.instructions.at(-1), "go to /wall/calendar");
  assertNoListKept(display);
});

/** What the server answers a refused save with, by its outcome. */
const refusedSaves = {
  invalid: { outcome: "invalid", message: "Enter fewer characters." },
  stale: { outcome: "stale", message: "Another wall display changed this list.", currentEventHtml: "<h2>Current</h2>", revision: "list-2" },
} satisfies Record<string, ChangeReply>;

/** Presses the form's button, and answers the snapshot request that goes before the save. The save is then the latest request. */
async function pressSave({ page, latest }: Opened) {
  page.pressSubmit();
  await settled();
  latest().reply(200, snapshotReply());
  await settled();
  assert.equal(latest().method, "POST");
}

for (const [name, field] of [["rename", "name"], ["edit item", "text"]] as const) {
  for (const outcome of ["invalid", "stale"] as const) {
    test(`the ${name} form posted through the module and answered "${outcome}" is told to mark ${field} in error, and then to move focus to it once, which no later snapshot reply does again (#412)`, async () => {
      const opened = await connected(name);
      assert.equal(opened.form.shown?.fieldInError, undefined);
      await pressSave(opened);
      const before = opened.page.instructions.length;
      opened.latest().reply(changeReplyStatus[outcome], refusedSaves[outcome]);
      await settled();

      assert.equal(opened.form.shown?.error, refusedSaves[outcome].message);
      assert.equal(opened.form.shown?.fieldInError, field);
      assert.deepEqual(opened.page.instructions.slice(before).slice(-2), ["show form", `focus ${field}`]);

      // The form is shown again with each snapshot reply: the field stays in error, and focus stays where the household put it.
      opened.display.clock.advance(15_000);
      await settled();
      await answer(opened);
      assert.equal(opened.form.shown?.fieldInError, field);
      assert.equal(opened.page.instructions.filter((told) => told.startsWith("focus")).length, 1);
    });
  }

  test(`the ${name} form's field is no longer marked from the press that sends the draft again, and stays unmarked when that save is stored or refused for something other than the draft (#412)`, async () => {
    for (const [status, reply, error] of [
      [200, { outcome: "applied", location: "/wall/lists/view?list=groceries" }, ""],
      [503, { outcome: "paused", message: "The household is being updated." }, "The household is being updated."],
      [404, { outcome: "missing", message: "List no longer available." }, "List no longer available."],
    ] as const) {
      const opened = await connected(name);
      await pressSave(opened);
      opened.latest().reply(400, refusedSaves.invalid);
      await settled();
      assert.equal(opened.form.shown?.fieldInError, field);

      await pressSave(opened);
      assert.deepEqual([opened.form.shown?.error, opened.form.shown?.fieldInError], ["", undefined], reply.outcome);
      opened.latest().reply(status, changeReply(reply));
      await settled();
      assert.deepEqual([opened.form.shown?.error, opened.form.shown?.fieldInError], [error, undefined], reply.outcome);
    }
  });

  test(`the ${name} form's field, marked by a stale save, stays marked while the server is lost, is unmarked with the error line when the server answers again, and is not marked again when the module asks for the current state itself and it is as the form holds it (#412, #453)`, async () => {
    const opened = await connected(name);
    await pressSave(opened);
    opened.latest().reply(409, refusedSaves.stale);
    await settled();
    await loseServer(opened);
    assert.deepEqual([opened.form.shown?.error, opened.form.shown?.fieldInError], [refusedSaves.stale.message, field]);

    opened.display.clock.advance(3_000);
    await settled();
    opened.latest().reply(200, snapshotReply());
    await settled();
    assert.deepEqual([opened.form.shown?.error, opened.form.shown?.fieldInError], ["", undefined]);

    assert.equal(opened.latest().asksForJson, true);
    opened.latest().reply(409, refusedSaves.stale);
    await settled();
    assert.deepEqual([opened.form.shown?.error, opened.form.shown?.fieldInError], ["", undefined]);
    assert.equal(opened.page.instructions.filter((told) => told.startsWith("focus")).length, 1);
  });

  test(`the ${name} form the server rendered with its field in error keeps it marked until the draft is sent again (#412)`, async () => {
    const opened = await connected(name, { rendered: { renderedError: "Enter fewer characters.", renderedFieldInError: field } });
    assert.deepEqual([opened.form.shown?.error, opened.form.shown?.fieldInError], ["Enter fewer characters.", field]);
    assert.ok(!opened.page.instructions.some((told) => told.startsWith("focus")));

    await pressSave(opened);
    assert.deepEqual([opened.form.shown?.error, opened.form.shown?.fieldInError], ["", undefined]);
  });

  test(`the ${name} form is not told to mark a field in error when an update pauses writes, when the connection is lost while saving, or when the server's answer is not about the draft (#412)`, async () => {
    for (const [label, respond] of [
      ["paused", (save: InMemoryRequest) => save.reply(503, changeReply({ outcome: "paused", message: "The household is being updated." }))],
      ["lost", (save: InMemoryRequest) => save.fail()],
      ["missing", (save: InMemoryRequest) => save.reply(404, changeReply({ outcome: "missing" }))],
      ["not a change reply", (save: InMemoryRequest) => save.reply(500, "Internal error")],
    ] as const) {
      const opened = await connected(name);
      await pressSave(opened);
      respond(opened.latest());
      await settled();

      assert.notEqual((opened.form.shown?.error ?? "") + (opened.form.shown?.message ?? ""), "", label);
      assert.equal(opened.form.shown?.fieldInError, undefined, label);
      assert.ok(!opened.page.instructions.some((told) => told.startsWith("focus")), label);
    }
  });
}

test("an item form posted through the module and answered missing says the item is no longer available, and the list when the reply says the list is gone, with the draft kept", async () => {
  for (const [reply, words] of [
    [{ outcome: "missing" }, "Item no longer available."],
    [{ outcome: "missing", message: "List no longer available." }, "List no longer available."],
  ] as const) {
    const opened = await connected("edit item");
    opened.page.pressSubmit();
    await settled();
    opened.latest().reply(200, snapshotReply());
    await settled();
    assert.equal(opened.latest().method, "POST");
    opened.latest().reply(404, changeReply(reply));
    await settled();

    assert.equal(opened.form.shown?.error, words);
    assert.deepEqual(opened.page.seen().fields, { text: "Oat milk" });
  }
});

for (const name of ["rename", "edit item"] as const) {
  test(`the ${name} form untouched since the server rendered it leaves for the disconnected calendar, hidden first, when the server is lost, and keeps nothing of the list`, async () => {
    const opened = await connected(name, { typed: {} });

    await loseServer(opened);

    assert.deepEqual(opened.page.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1"]);
    assert.equal(opened.moments.at(-1)?.revealed, false);
    assertNoListKept(opened.display);
  });

  test(`the ${name} form untouched since the server rendered it leaves for the disconnected calendar when the browser goes offline`, async () => {
    const { network, page } = await connected(name, { typed: {} });

    network.goOffline();
    await settled();

    assert.equal(page.instructions.at(-1), "go to /wall/calendar?disconnected=1");
  });

  test(`the ${name} form whose field was emptied holds a draft and stays when the server is lost, with saving paused`, async () => {
    const field = Object.keys(forms[name].typed)[0];
    const opened = await connected(name, { typed: { [field]: "" } });

    await loseServer(opened);

    assert.ok(!opened.page.instructions.some((instruction) => instruction.startsWith("go to")), opened.page.instructions.join());
    assert.equal(opened.page.seen().message, paused);
    assert.deepEqual(opened.page.seen().fields, { [field]: "" });
  });

  test(`the ${name} form the server rendered with a refused draft stays when the server is lost, though nothing has been typed into it since`, async () => {
    const display = wallDisplay();
    const network = inMemoryNetwork(display.clock);
    const page = inMemoryPage({
      kind: "form", action: "Saving", subject: forms[name].subject, address: forms[name].address,
      renderedError: "Another wall display changed this list.",
    });
    connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
    const latest = () => network.requests.at(-1) as InMemoryRequest;
    await settled();
    latest().reply(200, snapshotReply());
    await settled();

    display.clock.advance(15_000);
    await settled();
    latest().fail();
    await settled();

    assert.ok(!page.instructions.some((instruction) => instruction.startsWith("go to")), page.instructions.join());
    assert.equal(page.seen().message, paused);
  });
}

test("the index with an empty create field leaves for the disconnected calendar when the browser goes offline", async () => {
  const { network, page } = await connected("create list", { typed: { name: "   " } });

  network.goOffline();
  await settled();

  assert.equal(page.instructions.at(-1), "go to /wall/calendar?disconnected=1");
});

test(`a list's page with text typed in the add field stays when the server is lost, with that text, saving paused and "${unavailable}" where the list was, and no list name, item text or count on the page`, async () => {
  const opened = await connected("add item");
  const { display, page, moments } = opened;

  await loseServer(opened);
  const lost = moments.at(-1);
  assert.equal(lost?.told, "show form");
  assert.equal(lost?.revealed, true);
  assert.deepEqual(lost?.seen.fields, { text: "Oat milk" });
  assert.equal(lost?.seen.message, paused);
  assert.equal(lost?.seen.canSubmit, false);
  assert.deepEqual(lost?.seen.pageContent, {
    title: unavailable, parts: { heading: unavailable, items: unavailable, checked: unavailable },
  });
  assertNoListShown(lost?.seen ?? page.seen());
  assert.ok(!page.instructions.some((instruction) => instruction.startsWith("go to")));
  assertNoListKept(display);
});

test("a list's page that stayed for its draft is asked for afresh around the unchanged draft when the server answers again, and shows the list as it is now at that moment", async () => {
  const opened = await connected("add item");
  const { display, page, moments, latest, form } = opened;
  await loseServer(opened);
  form.fields.text = "Oat milk, 2 litres";

  display.clock.advance(3_000);
  await settled();
  await answer(opened, "list-2");
  assert.equal(page.seen().pageContent?.parts.items, unavailable);
  assert.equal(latest().url, "/wall/lists/reply?list=groceries&content=1");
  latest().reply(200, listsReply({ revision: "list-2", content: changedGroceries }));
  await settled();

  assert.deepEqual(moments.at(-2)?.told, "put page");
  const restored = moments.at(-1);
  assert.equal(restored?.told, "show form");
  assert.deepEqual(restored?.seen.pageContent, changedGroceries);
  assert.deepEqual(restored?.seen.fields, { text: "Oat milk, 2 litres" });
  assert.equal(restored?.seen.canSubmit, true);
  assert.ok(!page.instructions.includes("reload"));
  assertNoListKept(display);

  // What the page shows is now at the revision it was asked for at: the next lists reply at that revision leaves it.
  form.fields.text = "";
  display.clock.advance(15_000);
  await settled();
  await answer(opened, "list-2");
  assert.ok(!page.instructions.includes("reload"));
});

test("the index that stayed for its draft is asked for afresh when the server answers again", async () => {
  const opened = await connected("create list");
  const { display, latest, page } = opened;
  await loseServer(opened);
  assert.deepEqual(page.seen().pageContent, { title: unavailable, parts: { lists: unavailable } });

  display.clock.advance(3_000);
  await settled();
  await answer(opened, "index-2");
  assert.equal(latest().url, "/wall/lists/reply?content=1");
  const afresh = { title: "Lists · OpenSkyframe", parts: { lists: "<li>Groceries 3 unchecked items</li>" } };
  latest().reply(200, listsReply({ revision: "index-2", content: afresh }));
  await settled();

  assert.deepEqual(page.seen().pageContent, afresh);
  assert.deepEqual(page.seen().fields, { name: "Holiday packing" });
});

test("a list's page with no draft is replaced by the list as it is now when the list changed at the server, and with a draft in progress it is not", async () => {
  const empty = await connected("add item", { typed: { text: "" } });
  empty.display.clock.advance(15_000);
  await settled();
  await answer(empty, "list-2");
  assert.deepEqual(empty.page.instructions.slice(-2), ["hide", "go to /wall/lists/view?list=groceries and keep its place"]);

  const typing = await connected("add item");
  typing.display.clock.advance(15_000);
  await settled();
  await answer(typing, "list-2");
  assert.ok(!typing.page.instructions.includes("reload"));
  assert.deepEqual(typing.page.seen().pageContent, groceries);
  assert.equal(typing.page.seen().canSubmit, true);

  // White space alone is no draft.
  const blank = await connected("create list", { typed: { name: "  " } });
  blank.display.clock.advance(15_000);
  await settled();
  await answer(blank, "index-2");
  assert.equal(blank.page.instructions.at(-1), "go to /wall/lists and keep its place");
});

test("a list's page with no draft whose list is gone is replaced by the server's answer, and one with a draft that stayed through a loss says the list is no longer available and offers the way back to Lists, with the draft kept", async () => {
  const empty = await connected("add item", { typed: { text: "" } });
  empty.display.clock.advance(15_000);
  await settled();
  empty.latest().reply(200, snapshotReply());
  await settled();
  empty.latest().reply(404);
  await settled();
  assert.equal(empty.page.instructions.at(-1), "go to /wall/lists/view?list=groceries and keep its place");

  const typing = await connected("add item");
  await loseServer(typing);
  typing.display.clock.advance(3_000);
  await settled();
  typing.latest().reply(200, snapshotReply());
  await settled();
  typing.latest().reply(404);
  await settled();
  const seen = typing.page.seen();
  assert.equal(seen.message, "List no longer available.");
  assert.equal(typing.form.shown?.offersReturn, true);
  assert.equal(seen.canSubmit, false);
  assert.equal(typing.form.shown?.error, "");
  assert.deepEqual(seen.fields, { text: "Oat milk" });
  assert.equal(seen.pageContent?.parts.items, unavailable);
  assert.equal(typing.network.requests.at(-1)?.url, "/wall/lists/reply?list=groceries");

  // The next answer says so again, and the page stays for the draft.
  typing.display.clock.advance(3_000);
  await settled();
  typing.latest().reply(200, snapshotReply());
  await settled();
  typing.latest().reply(404);
  await settled();
  assert.equal(typing.page.seen().message, "List no longer available.");
  assert.equal(typing.form.shown?.offersReturn, true);
  assert.ok(!typing.page.instructions.includes("reload"));
});

test("a lists reply that is a server error, or a body that is not a lists reply, pauses saving as a server error does, and the page stays", async () => {
  for (const [status, body] of [[500, "Internal error"], [200, "not json"], [200, "[]"], [200, { revision: 7 }], [200, null]] as const) {
    const opened = await connected("add item");
    opened.display.clock.advance(15_000);
    await settled();
    opened.latest().reply(200, snapshotReply());
    await settled();
    opened.latest().reply(status, body);
    await settled();
    assert.deepEqual([opened.form.shown?.message, opened.form.shown?.canSubmit], ["The server is unavailable. Saving is paused.", false],
      JSON.stringify(body));
    assert.ok(!opened.page.instructions.includes("reload"));
  }
});

test("a lists reply whose content is not the declared shape, or one that answers the request for content with an error, keeps the words in place of the list and pauses saving", async () => {
  for (const [status, body] of [
    [200, { revision: "list-2" }], [200, { revision: "list-2", content: "page" }], [200, { revision: "list-2", content: { title: "Groceries", parts: { items: 3 } } }],
    [200, { revision: "list-2", content: { title: 3, parts: {} } }], [503, ""],
  ] as const) {
    const opened = await connected("add item");
    await loseServer(opened);
    opened.display.clock.advance(3_000);
    await settled();
    await answer(opened, "list-2");
    opened.latest().reply(status, body);
    await settled();
    const seen = opened.page.seen();
    assert.equal(seen.message, "The server is unavailable. Saving is paused.", JSON.stringify(body));
    assert.equal(seen.pageContent?.parts.items, unavailable);
    assertNoListShown(seen);
  }
});

test("a request for the list afresh that fails loses the connection again, and one answered after another loss is not shown", async () => {
  const failing = await connected("add item");
  await loseServer(failing);
  failing.display.clock.advance(3_000);
  await settled();
  await answer(failing, "list-2");
  failing.latest().fail();
  await settled();
  assert.equal(failing.page.seen().message, paused);
  assert.equal(failing.page.seen().pageContent?.parts.items, unavailable);

  const late = await connected("add item");
  await loseServer(late);
  late.display.clock.advance(3_000);
  await settled();
  await answer(late, "list-2");
  const asked = late.latest();
  late.network.goOffline();
  await settled();
  asked.reply(200, listsReply({ revision: "list-2", content: changedGroceries }));
  await settled();
  assert.deepEqual(late.form.pagesPut, []);
  assert.equal(late.page.seen().pageContent?.parts.items, unavailable);

  // Failing after another loss, it loses nothing more.
  const failedLate = await connected("add item");
  await loseServer(failedLate);
  failedLate.display.clock.advance(3_000);
  await settled();
  await answer(failedLate, "list-2");
  const failed = failedLate.latest();
  failedLate.network.goOffline();
  await settled();
  const shown = failedLate.page.instructions.length;
  failed.fail();
  await settled();
  assert.equal(failedLate.page.instructions.length, shown);
});

test("a request for the list afresh answered after the page left for pairing is not shown", async () => {
  const opened = await connected("add item");
  await loseServer(opened);
  opened.display.clock.advance(3_000);
  await settled();
  await answer(opened, "list-2");
  const asked = opened.latest();
  // The browser reports going online, and the snapshot request that makes finds the pairing revoked.
  opened.network.comeOnline();
  await settled();
  opened.latest().reply(403);
  await settled();
  await settled();
  assert.equal(opened.page.instructions.at(-1), "go to /wall");
  asked.reply(200, listsReply({ revision: "list-2", content: changedGroceries }));
  await settled();

  assert.deepEqual(opened.form.pagesPut, []);
  assert.equal(opened.page.instructions.at(-1), "go to /wall");
});

test("a list's page whose draft was cleared while the server was lost is replaced by the server's answer when the server answers again", async () => {
  const opened = await connected("add item");
  await loseServer(opened);
  opened.form.fields.text = "";
  opened.display.clock.advance(3_000);
  await settled();
  await answer(opened);

  assert.deepEqual(opened.page.instructions.slice(-2), ["hide", "go to /wall/lists/view?list=groceries and keep its place"]);
});

test("a rename form that showed nothing of the list but the draft shows it again when the server answers, asking for nothing more", async () => {
  const opened = await connected("rename");
  await loseServer(opened);
  assert.equal(opened.page.seen().currentEvent, undefined);
  opened.display.clock.advance(3_000);
  await settled();
  opened.latest().reply(200, snapshotReply());
  await settled();

  assert.equal(opened.form.shown?.subjectReplacedBy, "");
  assert.equal(opened.form.shown?.canSubmit, true);
  assert.equal(opened.network.requests.at(-1)?.url, "/wall/snapshot");
});

test("an item form the server rendered after a stale save asks for the item as it is now when the server answers again", async () => {
  const display = wallDisplay();
  const network = inMemoryNetwork(display.clock);
  const page = inMemoryPage({
    kind: "form", action: "Saving", subject: { about: "stored", name: "Item" }, address: forms["edit item"].address,
    renderedCurrent: true, currentEvent: "<h2>Current item</h2><p>Milk</p>",
  });
  page.form.fields.text = "Oat milk";
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  await settled();
  network.requests[0].reply(200, snapshotReply());
  await settled();
  network.goOffline();
  await settled();
  assert.equal(page.seen().currentEvent, unavailable);
  display.clock.advance(1_000);
  network.comeOnline();
  await settled();
  network.requests.at(-1)?.reply(200, snapshotReply());
  await settled();

  assert.deepEqual([network.requests.at(-1)?.url, network.requests.at(-1)?.asksForJson], [forms["edit item"].address, true]);
  network.requests.at(-1)?.reply(404, changeReply({ outcome: "missing" }));
  await settled();
  assert.equal(page.form.shown?.error, "Item no longer available.");
  assert.equal(page.seen().currentEvent, unavailable);
  assert.deepEqual(page.seen().fields, { text: "Oat milk" });
});

test("on reconnect a wall display whose pairing was revoked is sent to pairing, with the page hidden and nothing of the list kept", async () => {
  const bySnapshot = await connected("add item");
  await loseServer(bySnapshot);
  bySnapshot.display.clock.advance(3_000);
  await settled();
  bySnapshot.latest().reply(403);
  await settled();
  await settled();
  assert.deepEqual(bySnapshot.page.instructions.slice(-2), ["hide", "go to /wall"]);
  assert.equal(bySnapshot.page.revealed(), false);
  assert.equal(bySnapshot.display.snapshots.lastKept(), undefined);
  assertNoListKept(bySnapshot.display);

  // The lists reply says so too.
  const byLists = await connected("add item");
  await loseServer(byLists);
  byLists.display.clock.advance(3_000);
  await settled();
  byLists.latest().reply(200, snapshotReply());
  await settled();
  byLists.latest().reply(403);
  await settled();
  await settled();
  assert.deepEqual(byLists.page.instructions.slice(-2), ["hide", "go to /wall"]);
  assert.equal(byLists.page.revealed(), false);
  assertNoListKept(byLists.display);
});

test("a lists reply that arrives after the browser reported going offline is not applied", async () => {
  const opened = await connected("add item", { typed: { text: "" } });
  opened.display.clock.advance(15_000);
  await settled();
  opened.latest().reply(200, snapshotReply());
  await settled();
  const lists = opened.latest();
  opened.network.goOffline();
  await settled();
  const instructions = opened.page.instructions.length;
  lists.reply(200, listsReply({ revision: "list-2" }));
  await settled();

  assert.equal(opened.page.instructions.length, instructions);
  assert.equal(opened.page.instructions.at(-1), "go to /wall/calendar?disconnected=1");
});

test("the add form of a list's page is sent by the browser once the server and the lists reply answer, and never by the module", async () => {
  const opened = await connected("add item");
  opened.page.pressSubmit();
  await settled();
  // The list changed meanwhile: the page with a draft stays, and the draft is sent.
  await answer(opened, "list-2");

  assert.equal(opened.form.nativeSubmissions, 1);
  assert.deepEqual(opened.network.requests.filter((request) => request.method === "POST"), []);
  assert.ok(!opened.page.instructions.includes("reload"));
});

/** A confirmation about a list, open on a display: the one that removes the checked items, or the one that deletes the list. */
async function openConfirmation(display = wallDisplay()) {
  const network = inMemoryNetwork(display.clock);
  const page = inMemoryPage({ kind: "lists confirmation" });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  await settled();
  const latest = () => network.requests.at(-1) as InMemoryRequest;
  return { display, network, page, latest };
}

test("a confirmation about a list is shown, asks the server every 15 seconds whether it answers, naming no month, no event and no list, and stays while it does (#172)", async () => {
  const { display, page, latest, network } = await openConfirmation();
  assert.equal(page.revealed(), true);
  assert.equal(latest().url, "/wall/snapshot");
  latest().reply(200, snapshotReply());
  await settled();
  display.clock.advance(15_000);
  await settled();
  assert.equal(network.requests.length, 2);
  assert.equal(latest().url, "/wall/snapshot");
  latest().reply(200, snapshotReply());
  await settled();
  assert.deepEqual(page.instructions, ["reveal"]);
});

test("a confirmation about a list leaves for the disconnected calendar, hidden first, when the server is lost, and keeps nothing of the list (#172)", async () => {
  const { display, page, latest } = await openConfirmation();
  latest().reply(200, snapshotReply());
  await settled();
  display.clock.advance(15_000);
  await settled();
  latest().fail();
  await settled();
  assert.deepEqual(page.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1"]);
  assert.equal(page.revealed(), false);
  assertNoListKept(display);
});

test("a confirmation about a list leaves for the disconnected calendar when the browser goes offline (#172)", async () => {
  const { network, page, latest } = await openConfirmation();
  latest().reply(200, snapshotReply());
  await settled();
  network.goOffline();
  await settled();
  assert.deepEqual(page.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1"]);
});

test("a confirmation about a list that the browser is sending stays for the answer when the browser cancels the request in flight (#172)", async () => {
  const { display, page, latest } = await openConfirmation();
  latest().reply(200, snapshotReply());
  await settled();
  display.clock.advance(15_000);
  await settled();
  // Confirm is pressed, so the browser starts to leave for the server's answer and cancels the snapshot request.
  page.startLeaving();
  latest().cancel();
  await settled();
  assert.ok(!page.instructions.some((instruction) => instruction.startsWith("go to")));
});

// --- The calendar view the wall left, which a lists page's address carries (owner's ruling on the spec #81 flow-down) ---

const weekOfJune10 = { kind: "week", date: "2027-06-10" } as const;
const dayOfJune10 = { kind: "day", date: "2027-06-10" } as const;

/** What the server answers a snapshot request about a calendar view other than the month view with. */
function viewSnapshotReply(view: { kind: string; date: string }) {
  const { month: _month, ...reply } = snapshotReply();
  return { ...reply, title: "A view of June 2027", view: view.kind, date: view.date };
}

/** The view of the snapshot the display keeps, as the snapshot names it. */
function keptView(display: ReturnType<typeof wallDisplay>) {
  const kept = display.snapshots.lastKept();
  return { month: kept?.month, view: kept?.view, date: kept?.date };
}

for (const name of Object.keys(forms) as FormName[]) {
  test(`the ${name} form, its address carrying a week view, asks for that week's snapshot and keeps it, and with no draft leaves for the disconnected week`, async () => {
    const display = wallDisplay();
    const shape = forms[name];
    const network = inMemoryNetwork(display.clock);
    const page = inMemoryPage({
      kind: "form", action: "Saving", subject: { ...shape.subject, returnView: weekOfJune10 }, address: shape.address,
      ...(shape.pageContent === undefined ? {} : { pageContent: shape.pageContent }),
    });
    connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
    await settled();
    const latest = () => network.requests.at(-1) as InMemoryRequest;

    assert.equal(latest().url, "/wall/snapshot?view=week&date=2027-06-10");
    latest().reply(200, viewSnapshotReply(weekOfJune10));
    await settled();
    if (shape.listsReply !== undefined) {
      assert.equal(latest().url, shape.listsReply);
      latest().reply(200, listsReply({ revision: (shape.subject as { page: { revision: string } }).page.revision }));
      await settled();
    }
    assert.deepEqual(keptView(display), { month: undefined, view: "week", date: "2027-06-10" });

    display.clock.advance(15_000);
    await settled();
    assert.equal(latest().url, "/wall/snapshot?view=week&date=2027-06-10");
    latest().fail();
    await settled();
    assert.deepEqual(page.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1&view=week&date=2027-06-10"]);
    assertNoListKept(display);
  });
}

test("a list's page carrying a week view asks the lists reply for its content with that view when the server answers again, so that its links go on carrying it", async () => {
  const display = wallDisplay();
  const network = inMemoryNetwork(display.clock);
  const page = inMemoryPage({
    kind: "form", action: "Saving", address: "/wall/lists/items?view=week&date=2027-06-10", pageContent: groceries,
    subject: { ...forms["add item"].subject, returnView: weekOfJune10 },
  });
  Object.assign(page.form.fields, { text: "Oat milk" });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  await settled();
  const latest = () => network.requests.at(-1) as InMemoryRequest;
  latest().reply(200, viewSnapshotReply(weekOfJune10));
  await settled();
  latest().reply(200, listsReply({ revision: "list-1" }));
  await settled();

  display.clock.advance(15_000);
  await settled();
  latest().fail();
  await settled();
  assert.equal(page.form.shown?.subjectReplacedBy, unavailable);
  display.clock.advance(3_000);
  await settled();
  latest().reply(200, viewSnapshotReply(weekOfJune10));
  await settled();
  latest().reply(200, listsReply({ revision: "list-1" }));
  await settled();

  assert.equal(latest().url, "/wall/lists/reply?list=groceries&content=1&view=week&date=2027-06-10");
});

test("a confirmation about a list, its address carrying a day view, asks for that day's snapshot and keeps it, and leaves for the disconnected day when the server is lost", async () => {
  const display = wallDisplay();
  const network = inMemoryNetwork(display.clock);
  const page = inMemoryPage({ kind: "lists confirmation", returnView: dayOfJune10 });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  await settled();
  const latest = () => network.requests.at(-1) as InMemoryRequest;

  assert.equal(latest().url, "/wall/snapshot?view=day&date=2027-06-10");
  latest().reply(200, viewSnapshotReply(dayOfJune10));
  await settled();
  assert.deepEqual(keptView(display), { month: undefined, view: "day", date: "2027-06-10" });

  network.goOffline();
  await settled();
  assert.deepEqual(page.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1&view=day&date=2027-06-10"]);
  assertNoListKept(display);
});

// --- A calendar view with no date, which follows today (owner's ruling: follow today) ---

const weekWithNoDate = { kind: "week" } as const;

for (const name of Object.keys(forms) as FormName[]) {
  test(`the ${name} form, its address carrying the week view with no date, asks for the snapshot of the week with no date, and with no draft leaves for the disconnected week with no date`, async () => {
    const display = wallDisplay();
    const shape = forms[name];
    const network = inMemoryNetwork(display.clock);
    const page = inMemoryPage({
      kind: "form", action: "Saving", subject: { ...shape.subject, returnView: weekWithNoDate }, address: shape.address,
      ...(shape.pageContent === undefined ? {} : { pageContent: shape.pageContent }),
    });
    connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
    await settled();
    const latest = () => network.requests.at(-1) as InMemoryRequest;

    // The server answers about the week of its current date, which the display keeps as it names it.
    assert.equal(latest().url, "/wall/snapshot?view=week");
    latest().reply(200, viewSnapshotReply(weekOfJune10));
    await settled();
    if (shape.listsReply !== undefined) {
      latest().reply(200, listsReply({ revision: (shape.subject as { page: { revision: string } }).page.revision }));
      await settled();
    }
    assert.deepEqual(keptView(display), { month: undefined, view: "week", date: "2027-06-10" });

    display.clock.advance(15_000);
    await settled();
    assert.equal(latest().url, "/wall/snapshot?view=week");
    latest().fail();
    await settled();
    assert.deepEqual(page.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1&view=week"]);
    assertNoListKept(display);
  });
}

test("a list's page carrying the week view with no date asks the lists reply for its content with the week and no date", async () => {
  const display = wallDisplay();
  const network = inMemoryNetwork(display.clock);
  const page = inMemoryPage({
    kind: "form", action: "Saving", address: "/wall/lists/items?view=week", pageContent: groceries,
    subject: { ...forms["add item"].subject, returnView: weekWithNoDate },
  });
  Object.assign(page.form.fields, { text: "Oat milk" });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  await settled();
  const latest = () => network.requests.at(-1) as InMemoryRequest;
  latest().reply(200, viewSnapshotReply(weekOfJune10));
  await settled();
  latest().reply(200, listsReply({ revision: "list-1" }));
  await settled();
  display.clock.advance(15_000);
  await settled();
  latest().fail();
  await settled();
  display.clock.advance(3_000);
  await settled();
  latest().reply(200, viewSnapshotReply(weekOfJune10));
  await settled();
  latest().reply(200, listsReply({ revision: "list-1" }));
  await settled();

  assert.equal(latest().url, "/wall/lists/reply?list=groceries&content=1&view=week");
});

test("a confirmation about a list carrying the day view with no date asks for the snapshot of the day with no date, and leaves for the disconnected day with no date", async () => {
  const display = wallDisplay();
  const network = inMemoryNetwork(display.clock);
  const page = inMemoryPage({ kind: "lists confirmation", returnView: { kind: "day" } });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  await settled();
  const latest = () => network.requests.at(-1) as InMemoryRequest;

  assert.equal(latest().url, "/wall/snapshot?view=day");
  latest().reply(200, viewSnapshotReply(dayOfJune10));
  await settled();
  assert.deepEqual(keptView(display), { month: undefined, view: "day", date: "2027-06-10" });

  network.goOffline();
  await settled();
  assert.deepEqual(page.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1&view=day"]);
});

test("the disconnected page of the week with no date shows the week the display kept, from a request the day before, and when the server answers again goes to the week with no date, not to the week it kept", async () => {
  const display = wallDisplay();
  const network = inMemoryNetwork(display.clock);
  const confirmation = inMemoryPage({ kind: "lists confirmation", returnView: weekWithNoDate });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page: confirmation });
  await settled();
  network.requests.at(-1)?.reply(200, { ...viewSnapshotReply(weekOfJune10), title: "June 6 – 12, 2027" });
  await settled();
  network.goOffline();
  await settled();
  assert.equal(confirmation.instructions.at(-1), "go to /wall/calendar?disconnected=1&view=week");

  // Into the next day, and the next week, within the snapshot's 24 hours.
  display.clock.advance(20 * 60 * 60 * 1000);
  const disconnectedNetwork = inMemoryNetwork(display.clock);
  const disconnected = inMemoryPage({ kind: "disconnected", shows: weekWithNoDate });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network: disconnectedNetwork, page: disconnected });
  await settled();
  assert.equal(disconnected.screen()?.title, "June 6 – 12, 2027");
  disconnectedNetwork.requests[0].reply(200);
  await settled();
  assert.equal(disconnected.instructions.at(-1), "go to /wall/calendar?view=week");
});

test("the disconnected page of a week with its date still goes back to the week the display kept", async () => {
  const display = wallDisplay();
  const network = inMemoryNetwork(display.clock);
  const confirmation = inMemoryPage({ kind: "lists confirmation", returnView: weekOfJune10 });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page: confirmation });
  await settled();
  network.requests.at(-1)?.reply(200, viewSnapshotReply(weekOfJune10));
  await settled();

  const disconnectedNetwork = inMemoryNetwork(display.clock);
  const disconnected = inMemoryPage({ kind: "disconnected", shows: weekOfJune10 });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network: disconnectedNetwork, page: disconnected });
  await settled();
  disconnectedNetwork.requests[0].reply(200);
  await settled();
  assert.equal(disconnected.instructions.at(-1), "go to /wall/calendar?view=week&date=2027-06-10");
});

test("the index and a list's page open their own address, with the calendar view they carry, when what they show changed, and are never loaded again: each can be the answer to a form, with an error the script reads or with one it does not", async () => {
  for (const [subject, address, opens] of [
    [{ about: "stored", name: "List", page: { list: undefined, revision: "index-1" } }, "/wall/lists", "/wall/lists"],
    [{ about: "stored", name: "Item", page: { list: "groceries", revision: "list-1" } }, "/wall/lists/items", "/wall/lists/view?list=groceries"],
  ] as [Extract<FormSubject, { about: "stored" }>, string, string][]) {
    for (const [returnView, query] of [[undefined, ""], [{ kind: "week", date: "2027-06-07" }, "view=week&date=2027-06-07"]] as const) {
      for (const renderedError of ["", "The server did not accept that."]) {
        const { storage, clock } = wallDisplay();
        const network = inMemoryNetwork(clock);
        const page = inMemoryPage({ kind: "form", action: "Saving", subject: { ...subject, returnView }, address, renderedError });
        connectWallDisplay({ storage, clock, network, page });
        await settled();
        network.requests[0].reply(200, snapshotReply());
        await settled();
        network.requests[1].reply(200, listsReply({ revision: "changed" }));
        await settled();
        const expected = query === "" ? opens : opens + (opens.includes("?") ? "&" : "?") + query;
        assert.deepEqual(page.instructions.slice(-2), ["hide", "go to " + expected + " and keep its place"]);
      }
    }
  }
});
