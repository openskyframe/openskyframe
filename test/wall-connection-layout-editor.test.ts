// The layout editor at the wall display on the wall display's connection module (#146), told through the in-memory
// adapters: what it does when the server is lost, with no draft open and with one, and what it keeps of a Save.
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { snapshotStore } from "../src/browser/calendar-snapshot.ts";
import { connectWallDisplay } from "../src/browser/wall-connection.ts";
import { layoutEditorMessages, unansweredLayoutPosts } from "../src/browser/wall-connection-layout-editor.ts";
import { waitingForAnswer } from "../src/browser/wall-connection-post.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);
const june = "<table><tr><td>Dentist</td></tr></table>";
const disconnectedJune = "go to /wall/calendar?disconnected=1&month=2027-06";
const pin = "86420975";

/** What the server answers a snapshot request with. */
function snapshotReply(refreshedAt: number) {
  return { version: 1, title: "June 2027", month: "2027-06", calendarHtml: june, refreshedAt, expiresAt: refreshedAt + day, canEdit: true, revision: "revision-1" };
}

/** A wall display with nothing kept, whose clock reads noon on June 1, 2027. Every page opened on it shares its storage. */
function wallDisplay() {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(noon);
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
  /** Opens the wall layout editor, holding a draft that differs from the stored layout or not. */
  function openEditor(draftChanged: boolean) {
    const network = inMemoryNetwork(clock);
    const page = inMemoryPage({ kind: "layout editor", month: "2027-06", draftChanged });
    connectWallDisplay({ storage, clock, network, page });
    return { network, page };
  }
  /** Opens the disconnected calendar page at the address given. */
  function openDisconnectedPage(month: string) {
    const network = inMemoryNetwork(clock);
    const page = inMemoryPage({ kind: "disconnected", shows: { kind: "month", date: month + "-01" } });
    connectWallDisplay({ storage, clock, network, page });
    return { network, page };
  }
  return { storage, clock, snapshots, openEditor, openDisconnectedPage };
}

/** An editor whose first snapshot request was answered: the server is there, and Save can be pressed. */
async function connectedEditor(draftChanged: boolean, display = wallDisplay()) {
  const editor = display.openEditor(draftChanged);
  await settled();
  assert.equal(editor.network.requests[0].url, "/wall/snapshot?month=2027-06");
  editor.network.requests[0].reply(200, snapshotReply(display.clock.now()));
  await settled();
  assert.deepEqual(editor.page.editor.shown, { message: "", canPost: true });
  return { display, ...editor };
}

test("a wall editor with no draft open leaves for the disconnected calendar when the server is lost", async () => {
  const { display, network, page } = await connectedEditor(false);
  display.clock.advance(15_000);
  await settled();

  network.requests[1].fail();
  await settled();

  assert.deepEqual(page.instructions, ["reveal", "show editor", "hide", disconnectedJune]);
  assert.equal(display.snapshots.wasDisconnected(), true);
});

test("a wall editor with no draft open that goes offline leaves for the disconnected calendar at once", async () => {
  const { network, page } = await connectedEditor(false);

  network.goOffline();
  await settled();

  assert.equal(page.instructions.at(-1), disconnectedJune);
});

test("a wall editor holding a draft that differs from the stored layout stays when the server is lost, with the draft kept and Save paused until the server answers again", async () => {
  const { display, network, page } = await connectedEditor(true);
  Object.assign(page.form.fields, { "right.1.size": "medium", pin });
  display.clock.advance(15_000);
  await settled();

  network.requests[1].fail();
  await settled();

  assert.deepEqual(page.editor.shown, { message: layoutEditorMessages.connectionLost, canPost: false });
  assert.equal(page.instructions.some((instruction) => instruction.startsWith("go to") || instruction === "reload" || instruction === "hide"), false);
  assert.deepEqual(page.form.fields, { "right.1.size": "medium", pin });
  assert.deepEqual(page.form.reads, []);

  // It asks again soon, and the first answer brings Save back.
  display.clock.advance(5_000);
  await settled();
  network.requests[2].fail();
  await settled();
  assert.equal(page.editor.shown?.canPost, false);
  display.clock.advance(5_000);
  await settled();
  network.requests[3].reply(200, snapshotReply(display.clock.now()));
  await settled();
  assert.deepEqual(page.editor.shown, { message: "", canPost: true });
  assert.equal(page.instructions.some((instruction) => instruction.startsWith("go to")), false);
});

test("a wall editor holding a draft that goes offline stays with Save paused, and Save comes back when the server answers", async () => {
  const { display, network, page } = await connectedEditor(true);

  network.goOffline();
  await settled();
  assert.deepEqual(page.editor.shown, { message: layoutEditorMessages.connectionLost, canPost: false });

  display.clock.advance(1_000);
  network.comeOnline();
  await settled();
  network.requests.at(-1)?.reply(200, snapshotReply(display.clock.now()));
  await settled();
  assert.deepEqual(page.editor.shown, { message: "", canPost: true });
  assert.equal(page.instructions.some((instruction) => instruction.startsWith("go to")), false);
});

test("a wall editor whose step got no answer asks the server at once, though the browser said that it was about to leave, and stays with its draft and nothing that can be pressed until the server answers (#472)", async () => {
  const { display, network, page } = await connectedEditor(true);
  Object.assign(page.form.fields, { "right.1.size": "medium", pin });

  // The browser sends the step, and the service worker has it stay on the page.
  page.pressEditor("step");
  await settled();
  assert.equal(network.requests.length, 1);
  network.leavePostUnanswered();
  await settled();
  assert.equal(network.requests.length, 2);
  network.requests[1].fail();
  await settled();

  assert.deepEqual(page.editor.shown, { message: unansweredLayoutPosts.step + " " + layoutEditorMessages.connectionLost, canPost: false });
  assert.equal(page.instructions.some((instruction) => instruction.startsWith("go to") || instruction === "reload" || instruction === "hide"), false);
  // The wall PIN is gone from its field, and nothing else.
  assert.deepEqual(page.form.fields, { "right.1.size": "medium" });
  assert.equal(page.editor.saveUnanswered, false);
  assert.deepEqual(page.form.reads, []);

  display.clock.advance(3_000);
  await settled();
  network.requests[2].reply(200, snapshotReply(display.clock.now()));
  await settled();
  assert.deepEqual(page.editor.shown, { message: unansweredLayoutPosts.step, canPost: true });
  assert.equal(page.form.nativeSubmissions, 0);
  assert.deepEqual(network.requests.map(({ method }) => method), ["GET", "GET", "GET"]);
});

test("a wall editor whose step got no answer while it was asking the server asks again 3 seconds after that request, which the browser cancelled, has ended (#472)", async () => {
  const { display, network, page } = await connectedEditor(true);
  display.clock.advance(15_000);
  await settled();

  page.pressEditor("step");
  network.leavePostUnanswered();
  network.requests[1].cancel();
  await settled();
  // Said before the server is asked.
  assert.deepEqual(page.editor.shown, { message: unansweredLayoutPosts.step, canPost: true });
  display.clock.advance(3_000);
  await settled();
  network.requests[2].fail();
  await settled();

  assert.deepEqual(page.editor.shown, { message: unansweredLayoutPosts.step + " " + layoutEditorMessages.connectionLost, canPost: false });
});

test("a wall editor whose Save got no answer says that the change may not have been saved though the server answers its check, empties the wall PIN, marks the draft, and stops saying so at the next press (#472)", async () => {
  // A Save can post what was chosen since the page came, on an editor that the server rendered with no draft open.
  for (const draftChanged of [true, false]) {
    const { display, network, page } = await connectedEditor(draftChanged);
    page.form.fields.pin = pin;

    page.pressEditor("save");
    network.leavePostUnanswered();
    assert.deepEqual(page.editor.shown, { message: unansweredLayoutPosts.save, canPost: true });
    assert.match(unansweredLayoutPosts.save, /The change may not have been saved\. Type the wall PIN again/);
    assert.deepEqual(page.form.fields, {});
    assert.equal(page.editor.saveUnanswered, true);
    await settled();
    network.requests[1].reply(200, snapshotReply(display.clock.now()));
    await settled();
    assert.deepEqual(page.editor.shown, { message: unansweredLayoutPosts.save, canPost: true });

    page.pressEditor("step");
    assert.deepEqual(page.editor.shown, { message: "", canPost: false });
    network.leavePostUnanswered();
    assert.deepEqual(page.editor.shown, { message: unansweredLayoutPosts.step, canPost: true });
    await settled();
    network.requests[2].fail();
    await settled();
    assert.deepEqual(page.editor.shown, { message: unansweredLayoutPosts.step + " " + layoutEditorMessages.connectionLost, canPost: false });
    assert.equal(page.instructions.some((instruction) => instruction.startsWith("go to")), false);
  }
});

test("from a Save until its answer nothing else can be posted from the wall editor, which says after a second that it waits; no answer is the Save's, whatever was pressed meanwhile or the server answered to a check (#472)", async () => {
  // The service worker says that no answer came, or nothing does and the browser has not left the page for 30 seconds.
  for (const told of [true, false]) {
    const { display, network, page } = await connectedEditor(true);
    page.form.fields.pin = pin;

    page.pressEditor("save");
    assert.deepEqual(page.editor.shown, { message: "", canPost: false });
    display.clock.advance(999);
    assert.deepEqual(page.editor.shown, { message: "", canPost: false });
    display.clock.advance(1);
    assert.deepEqual(page.editor.shown, { message: waitingForAnswer, canPost: false });
    page.pressEditor("step");

    // The server answers a check, and does not give the buttons back.
    display.clock.advance(14_000);
    await settled();
    network.requests[1].reply(200, snapshotReply(display.clock.now()));
    await settled();
    assert.deepEqual(page.editor.shown, { message: waitingForAnswer, canPost: false });
    assert.deepEqual(page.form.fields, { pin });

    if (told) network.leavePostUnanswered();
    else display.clock.advance(15_000);
    assert.deepEqual(page.editor.shown, { message: unansweredLayoutPosts.save, canPost: true });
    assert.equal(page.editor.saveUnanswered, true);
    assert.deepEqual(page.form.fields, {});
  }
});

test("a wall editor with no draft open stays for the answer to a post when the browser goes offline (#472)", async () => {
  const { network, page } = await connectedEditor(false);

  page.pressEditor("save");
  network.goOffline();

  assert.deepEqual(page.editor.shown, { message: layoutEditorMessages.connectionLost, canPost: false });
  assert.equal(page.instructions.some((instruction) => instruction.startsWith("go to")), false);
});

test("a wall editor that posted nothing says nothing of a post that another page of the display left without an answer (#472)", async () => {
  const { display, network, page } = await connectedEditor(true);
  page.form.fields.pin = pin;

  network.leavePostUnanswered();
  await settled();
  network.requests[1].reply(200, snapshotReply(display.clock.now()));
  await settled();

  assert.deepEqual(page.editor.shown, { message: "", canPost: true });
  assert.deepEqual(page.form.fields, { pin });
});

test("a wall editor brought back from the back-forward cache is opened at its own address and never loaded again, which could send a step or a Save a second time (#472)", async () => {
  const { page } = await connectedEditor(true);

  page.putAway();
  page.restore();

  assert.equal(page.instructions.includes("reload"), false);
  assert.equal(page.instructions.at(-1), "go to /wall/layout");
});

test("after the wall editor has left for the disconnected calendar, the wall display is on the calendar when the server answers again, and not on the editor", async () => {
  const { display, network, page } = await connectedEditor(false);
  network.goOffline();
  await settled();
  const left = page.instructions.at(-1) ?? "";
  assert.equal(left, disconnectedJune);

  const disconnected = display.openDisconnectedPage(new URL(left.slice("go to ".length), "https://wall.invalid").searchParams.get("month") ?? "");
  await settled();
  const lookedFor = disconnected.network.requests.at(-1);
  assert.ok(lookedFor);
  lookedFor.reply(200);
  await settled();

  assert.equal(disconnected.page.instructions.at(-1), "go to /wall/calendar?month=2027-06");
  assert.equal(disconnected.page.instructions.some((instruction) => instruction.includes("/wall/layout")), false);
});

test("after a wall Save, no kept snapshot and no kept draft holds the wall PIN: the editor never reads its form, and the browser sends it", async () => {
  const { display, network, page } = await connectedEditor(true);
  Object.assign(page.form.fields, { "right.1.size": "medium", pin });

  page.pressSubmit();
  page.startLeaving();
  for (const request of network.requests.slice(1)) request.cancel();
  page.putAway();
  await settled();

  assert.equal(page.form.nativeSubmissions, 1);
  assert.deepEqual(page.form.reads, []);
  // The calendar the Save is answered with keeps its own snapshot.
  const calendar = inMemoryPage({
    kind: "calendar", shows: { kind: "month", date: "2027-06-01" }, title: "June 2027", calendarHtml: june, refreshedAt: display.clock.now(), revision: "revision-2",
    requestedAt: display.clock.now(), perimeterHtml: "",
  });
  const calendarNetwork = inMemoryNetwork(display.clock);
  connectWallDisplay({ storage: display.storage, clock: display.clock, network: calendarNetwork, page: calendar });
  await settled();
  calendarNetwork.requests[0].reply(200, snapshotReply(display.clock.now()));
  await settled();

  assert.ok(display.storage.entries.size > 0, "Expected the calendar's snapshot to be kept");
  for (const [key, value] of display.storage.entries) assert.equal(`${key}=${value}`.includes(pin), false, key);
});
