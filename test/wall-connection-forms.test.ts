// The add and edit forms on the wall display's connection module (#35), told through the in-memory adapters.
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { snapshotStore, type KeptSnapshot } from "../src/browser/calendar-snapshot.ts";
import type { ChangeReply } from "../src/browser/change-reply.ts";
import type { SnapshotEventState } from "../src/browser/snapshot-reply.ts";
import { unansweredSeriesPosts } from "../src/browser/wall-connection-form.ts";
import { waitingForAnswer } from "../src/browser/wall-connection-post.ts";
import { connectWallDisplay, type FormState } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);
const june = "<table><tr><td>Dentist</td></tr></table>";
const privateJune = "<table><tr><td>Private appointment</td></tr></table>";
const editAddress = "/wall/events/edit";
const addAddress = "/wall/events";
const editSnapshot = "/wall/snapshot?month=2027-06&event=event-7&revision=";
const typed = { title: "Dentist, moved to 3 pm", notes: "Bring the referral" };

/** What the server answers a form's snapshot request with. */
function snapshotReply(about: { canEdit?: boolean; eventState?: SnapshotEventState } = {}, refreshedAt = noon) {
  return {
    version: 1, title: "June 2027", month: "2027-06", calendarHtml: june, refreshedAt, expiresAt: refreshedAt + day,
    revision: "calendar-1", canEdit: true, ...about,
  };
}

/** A change reply as the server sends it: the in-memory network hands the wall display the same declared values. */
const changeReply = (reply: ChangeReply) => reply;

/** What was true at the moment a page was told something. */
type Moment = {
  told: string;
  at: number;
  kept: KeptSnapshot | undefined;
  markedDisconnected: boolean;
  requests: number;
  /** What the form showed and held just then: its state, its draft, its "Current event" panel and its revision. */
  shown: FormState | undefined;
  fields: Record<string, string>;
  currentEvent: string | undefined;
  revision: string | undefined;
};

/** A wall display with nothing kept, whose clock reads `now`. */
function wallDisplay(now = noon) {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(now);
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
  return { storage, clock, snapshots };
}

/** Opens a form on the display, with a draft already typed into it: the edit form of event-7, or the add form. */
function openForm(
  display = wallDisplay(),
  which: "edit" | "add" = "edit",
  browser: { disconnectedPage?: "ready" | "installing" | "unsupported" } = {},
  occurrence?: string,
  scope: string | undefined = occurrence === undefined ? undefined : "occurrence",
) {
  const network = inMemoryNetwork(display.clock, browser);
  const moments: Moment[] = [];
  const page = inMemoryPage({
    kind: "form",
    action: "Saving",
    subject: {
      about: "event",
      month: "2027-06",
      event: which === "edit" ? "event-7" : undefined,
      ...(occurrence === undefined ? {} : { occurrence }),
      ...(scope === undefined ? {} : { scope }),
    },
    address: which === "edit" ? editAddress : addAddress,
  }, (told) => moments.push({
    told,
    at: display.clock.now(),
    kept: display.snapshots.lastKept(),
    markedDisconnected: display.snapshots.wasDisconnected(),
    requests: network.requests.length,
    shown: page.form.shown,
    fields: { ...page.form.fields },
    currentEvent: page.form.currentEvent,
    revision: page.form.revision,
  }));
  Object.assign(page.form.fields, typed);
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  const snapshotRequests = () => network.requests.filter((request) => request.form === undefined);
  const changeRequests = () => network.requests.filter((request) => request.form !== undefined);
  return { display, network, page, form: page.form, moments, snapshotRequests, changeRequests };
}

/** An open form whose first snapshot request was answered: the event is current and saving is allowed. */
async function connectedForm(which: "edit" | "add" = "edit") {
  const opened = openForm(wallDisplay(), which);
  await settled();
  opened.network.requests[0].reply(200, snapshotReply(which === "edit" ? { eventState: "current" } : {}));
  await settled();
  return opened;
}

/** What the page was last told to do, but for showing its form, which also tells that a post is on its way (#472). */
const lastDone = (page: { instructions: string[] }) => page.instructions.filter((instruction) => instruction !== "show form").at(-1);

const told = (moments: Moment[]) => moments.map((each) => each.told);

test("a form opened after a disconnection is revealed only once the old snapshot and the disconnected mark are gone", async () => {
  const display = wallDisplay(noon - 60_000);
  await display.snapshots.keep({ ...snapshotReply(), calendarHtml: privateJune }, noon - 60_000);
  display.snapshots.markDisconnected();
  display.clock.advance(60_000);

  const { moments, page } = openForm(display);
  assert.deepEqual(told(moments), []);
  await settled();

  assert.equal(moments[0].told, "reveal");
  assert.equal(moments[0].kept, undefined);
  assert.equal(moments[0].markedDisconnected, false);
  assert.equal(page.revealed(), true);
  assert.equal(moments.filter((each) => each.told === "reveal").length, 1);
});

test("an add form and an edit form that open on a display that was not disconnected are shown at once, while another page still holds the lock, and once only", async () => {
  for (const which of ["add", "edit"] as const) {
    const display = wallDisplay();
    display.storage.holdLock();
    await settled();
    const { moments, page, network } = openForm(display, which);
    assert.deepEqual([page.revealUndertaken(), page.revealed()], [true, true], which);
    await settled();
    // The server is asked once the lock was granted, as before.
    assert.deepEqual([told(moments), network.requests.length], [["reveal"], 0], which);
    display.storage.letGoOfLock();
    await settled();
    assert.deepEqual([told(moments), network.requests.length], [["reveal"], 1], which);
  }
});

test("a form that opens on a display that was disconnected stays hidden while another page holds the lock under which what was left behind is cleared", async () => {
  for (const which of ["add", "edit"] as const) {
    const display = wallDisplay(noon - 60_000);
    await display.snapshots.keep({ ...snapshotReply(), calendarHtml: privateJune }, noon - 60_000);
    display.snapshots.markDisconnected();
    display.clock.advance(60_000);
    display.storage.holdLock();
    await settled();
    const { moments, page } = openForm(display, which);
    await settled();
    assert.deepEqual([page.revealUndertaken(), page.revealed()], [true, false], which);
    display.storage.letGoOfLock();
    await settled();
    assert.deepEqual([told(moments), moments[0].kept, moments[0].markedDisconnected], [["reveal"], undefined, false], which);
  }
});

test("a form whose lock another page holds for two minutes shows the connection as lost, as it does when the browser refuses the lock, keeps what was typed, and can be saved again once the lock came and the server answered", async () => {
  const display = wallDisplay();
  display.storage.holdLock();
  await settled();
  const { page, form, network } = openForm(display);
  const asOpened = form.shown;
  display.clock.advance(119_999);
  await settled();
  assert.deepEqual([page.revealed(), form.shown], [true, asOpened]);
  display.clock.advance(1);
  await settled();
  assert.deepEqual([page.revealed(), network.requests.length], [true, 0]);
  assert.deepEqual(form.shown, connectionLost);
  assert.equal(form.fields.title, "Dentist, moved to 3 pm");
  assert.equal(display.snapshots.lastKept(), undefined, "only the lock's holder writes the snapshot");

  display.clock.advance(1_000);
  display.storage.letGoOfLock();
  await settled();
  network.requests[0].reply(200, snapshotReply({ eventState: "current" }, display.clock.now()));
  await settled();
  assert.deepEqual([form.shown.canSubmit, form.fields.title, display.snapshots.wasDisconnected()], [true, "Dentist, moved to 3 pm", false]);
});

test("a form on a display that was disconnected stays hidden for as long as another page holds the lock, and says there that the connection is lost", async () => {
  const display = wallDisplay();
  display.snapshots.markDisconnected();
  display.clock.advance(1_000);
  display.storage.holdLock();
  await settled();
  const { page, form } = openForm(display);
  display.clock.advance(600_000);
  await settled();
  assert.deepEqual([page.revealed(), form.shown], [false, connectionLost]);
});

test("a form that opens just as another page of the display loses the server stays, and leaves the calendar that page kept for the disconnected calendar", async () => {
  const display = wallDisplay(noon - 60_000);
  await display.snapshots.keep(snapshotReply({}, noon - 60_000), noon - 60_000);
  display.clock.advance(60_000);
  display.storage.holdLock();
  await settled();
  const { moments, page, network } = openForm(display);
  display.snapshots.markDisconnected();
  display.storage.letGoOfLock();
  await settled();
  assert.deepEqual([told(moments), page.revealed()], [["reveal"], true]);
  assert.deepEqual([display.snapshots.lastKept()?.calendarHtml, display.snapshots.wasDisconnected()], [june, true]);
  // It finds out for itself, as any page that is open does.
  network.requests[0].fail();
  await settled();
  assert.match(page.form.shown?.message ?? "", /Calendar connection lost/);
  assert.equal(display.snapshots.read()?.calendarHtml, june);
});

test("a form's page is told that it will be revealed as soon as the module has asked to clear the snapshot, and never when the module throws before that", async () => {
  const disconnected = wallDisplay(noon - 60_000);
  disconnected.snapshots.markDisconnected();
  disconnected.clock.advance(60_000);
  const { page } = openForm(disconnected);
  assert.deepEqual([page.revealUndertaken(), page.revealed()], [true, false]);
  await settled();
  assert.equal(page.revealed(), true);

  const { storage, clock } = wallDisplay();
  const network = { ...inMemoryNetwork(clock), whenDisconnectedPageReady() { throw new Error("made to throw"); } };
  const failed = inMemoryPage({ kind: "form", action: "Saving", subject: { about: "event", month: "2027-06", event: "event-7" }, address: editAddress });
  assert.throws(() => connectWallDisplay({ storage, clock, network, page: failed }), /made to throw/);
  await settled();
  assert.deepEqual([failed.revealUndertaken(), failed.revealed()], [false, false]);
});

test("a form's page is not told that it will be revealed when the browser refuses the lock under which the snapshot is cleared", async () => {
  const { storage, clock } = wallDisplay();
  const page = inMemoryPage({ kind: "form", action: "Saving", subject: { about: "event", month: "2027-06", event: "event-7" }, address: editAddress });
  connectWallDisplay({ storage: { ...storage, lock() { throw new Error("made to throw"); } }, clock, network: inMemoryNetwork(clock), page });
  await settled();
  assert.deepEqual([page.revealUndertaken(), page.revealed()], [false, false]);
});

/** A form with nothing in the way of saving. */
const savingAllowed: FormState = {
  message: "", canSubmit: true, awaitsServer: false, isSending: false, buttonReads: undefined, checksRequiredFields: true, offersReturn: false,
  showsDraft: true, showsCurrentEvent: true, error: "", fieldInError: undefined, subjectReplacedBy: "",
};
const connectionLost: FormState = {
  ...savingAllowed, message: "Calendar connection lost. Saving is unavailable.", canSubmit: false, awaitsServer: true, isSending: false, showsCurrentEvent: false,
};

test("an edit form asks about the event and the revision it holds, on opening and 15 seconds after each reply", async () => {
  const { display, network, form } = openForm();
  await settled();

  assert.deepEqual(network.requests.map((request) => [request.url, request.sentAt, request.form]), [
    [editSnapshot + "revision-1", noon, undefined],
  ]);

  network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  form.revision = "revision-2";
  display.clock.advance(14_999);
  await settled();
  assert.equal(network.requests.length, 1);

  display.clock.advance(1);
  await settled();
  assert.deepEqual(network.requests.map((request) => [request.url, request.sentAt]), [
    [editSnapshot + "revision-1", noon],
    [editSnapshot + "revision-2", noon + 15_000],
  ]);
  assert.equal(network.requests[1].timeout, 4_000);
});

test("an add form asks about its month only", async () => {
  const { display, network } = await connectedForm("add");
  display.clock.advance(15_000);
  await settled();

  assert.deepEqual(network.requests.map((request) => [request.url, request.form]), [
    ["/wall/snapshot?month=2027-06", undefined],
    ["/wall/snapshot?month=2027-06", undefined],
  ]);
});

test("a reply that allows saving the current event is kept and shows the form with nothing in the way", async () => {
  const { display, form, moments } = await connectedForm();

  assert.deepEqual(form.shown, savingAllowed);
  assert.deepEqual(form.fields, typed);
  assert.equal(display.snapshots.lastKept()?.calendarHtml, june);
  assert.deepEqual(told(moments), ["reveal", "show form"]);
});

test("a failed snapshot request shows the connection as lost at that moment, keeps the draft, and asks again 3 seconds later", async () => {
  const { display, network, form, moments } = await connectedForm();
  form.currentEvent = "<h2>Dentist</h2>";
  display.clock.advance(15_000);
  await settled();

  network.requests[1].fail();
  await settled();

  assert.deepEqual(form.shown, connectionLost);
  assert.deepEqual(form.fields, typed);
  assert.deepEqual(told(moments), ["reveal", "show form", "show form"]);
  assert.equal(moments[2].at, noon + 15_000);
  assert.equal(moments[2].markedDisconnected, true);

  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 2);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 3);
  assert.equal(network.requests[2].sentAt, noon + 18_000);
  assert.equal(network.requests[2].url, editSnapshot + "revision-1");
  assert.deepEqual(told(moments), ["reveal", "show form", "show form"]);
});

test("a snapshot request with no reply after 4 seconds shows the connection as lost, and the next goes out 3 seconds after that", async () => {
  const { display, network, form, moments } = await connectedForm();
  display.clock.advance(15_000);
  await settled();

  display.clock.advance(3_999);
  await settled();
  assert.deepEqual(form.shown, savingAllowed);

  display.clock.advance(1);
  await settled();
  assert.deepEqual(form.shown, connectionLost);
  assert.deepEqual(form.fields, typed);
  assert.equal(moments[2].at, noon + 19_000);
  assert.equal(moments[2].markedDisconnected, true);
  assert.deepEqual(told(moments), ["reveal", "show form", "show form"]);

  display.clock.advance(3_000);
  await settled();
  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 15_000, noon + 22_000]);
});

test("going offline with a snapshot request in flight disables saving at once, and the late reply allowing it changes nothing", async () => {
  const { display, network, form, moments } = await connectedForm();
  display.clock.advance(15_000);
  await settled();
  const keptBefore = display.snapshots.lastKept();

  network.goOffline();

  // Nothing was awaited and no time has passed since the signal.
  assert.deepEqual(form.shown, connectionLost);
  assert.deepEqual(form.fields, typed);
  assert.equal(display.snapshots.wasDisconnected(), true);
  assert.equal(moments[2].at, noon + 15_000);

  network.requests[1].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  await settled();

  assert.deepEqual(form.shown, connectionLost);
  assert.deepEqual(told(moments), ["reveal", "show form", "show form"]);
  assert.deepEqual(display.snapshots.lastKept(), keptBefore);
  assert.equal(display.snapshots.wasDisconnected(), true);

  // The next request goes out 3 seconds after the one in flight settled, and never beside it.
  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 2);
  display.clock.advance(1);
  await settled();
  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 15_000, noon + 18_000]);
});

test("a server error reply pauses saving with the draft as typed, without marking the display disconnected", async () => {
  const { display, network, form, moments } = await connectedForm();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].reply(503);
  await settled();

  assert.deepEqual(form.shown, {
    ...savingAllowed, message: "The calendar server is unavailable. Saving is paused.", canSubmit: false, awaitsServer: true, isSending: false, showsCurrentEvent: false,
  });
  assert.deepEqual(form.fields, typed);
  assert.equal(moments[2].markedDisconnected, false);
  assert.equal(display.snapshots.wasDisconnected(), false);
  assert.deepEqual(told(moments), ["reveal", "show form", "show form"]);

  display.clock.advance(3_000);
  await settled();
  assert.equal(network.requests.length, 3);
});

const unreadable = "<html>not a snapshot</html>";
const savingPaused: FormState = {
  ...savingAllowed, message: "The calendar server is unavailable. Saving is paused.", canSubmit: false, awaitsServer: true, isSending: false, showsCurrentEvent: false,
};

test("a snapshot reply that cannot be read as JSON pauses saving as a server error does, and the form asks again 3 seconds later", async () => {
  const { display, network, form, moments } = await connectedForm();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].reply(200, unreadable);
  await settled();

  assert.deepEqual(told(moments), ["reveal", "show form", "show form"]);
  assert.deepEqual(form.shown, savingPaused);
  assert.deepEqual(form.fields, typed);
  assert.equal(moments[2].markedDisconnected, false);
  assert.equal(display.snapshots.wasDisconnected(), false);

  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 2);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 3);
  assert.equal(network.requests[2].sentAt, noon + 18_000);

  network.requests[2].reply(200, snapshotReply({ eventState: "current" }, noon + 18_000));
  await settled();

  assert.deepEqual(form.shown, savingAllowed);
  assert.deepEqual(form.fields, typed);
  assert.equal(display.snapshots.wasDisconnected(), false);
});

test("a reply saying wall editing is off makes the form read-only, and a later one allowing it clears that, the draft as typed throughout", async () => {
  const { display, network, form } = await connectedForm();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].reply(200, snapshotReply({ canEdit: false, eventState: "current" }, noon + 15_000));
  await settled();

  assert.deepEqual(form.shown, { ...savingAllowed, message: "Calendar is read-only. Saving is unavailable.", canSubmit: false });
  assert.deepEqual(form.fields, typed);

  display.clock.advance(3_000);
  await settled();
  network.requests[2].reply(200, snapshotReply({ canEdit: true, eventState: "current" }, noon + 18_000));
  await settled();

  assert.deepEqual(form.shown, savingAllowed);
  assert.deepEqual(form.fields, typed);
});

test("a reply saying the pairing is revoked clears the snapshot before the form's display is sent to pairing, and no change is sent", async () => {
  const { display, network, moments, changeRequests } = await connectedForm();
  display.clock.advance(15_000);
  await settled();
  assert.equal(display.snapshots.lastKept()?.calendarHtml, june);

  network.requests[1].reply(403, "<h1>Display access required</h1>");
  await settled();

  assert.deepEqual(told(moments), ["reveal", "show form", "hide", "go to /wall"]);
  assert.equal(moments[3].kept, undefined);
  assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Dentist/);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 2);
  assert.deepEqual(changeRequests(), []);
});

test("a reply saying event details are no longer shown to wall displays sends the form's display to the month view of its month", async () => {
  const { display, network, moments } = await connectedForm();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].reply(200, snapshotReply({ eventState: "restricted" }, noon + 15_000));
  await settled();

  assert.deepEqual(told(moments), ["reveal", "show form", "hide", "go to /wall/calendar?month=2027-06"]);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 2);
});

test("a reply saying another wall display changed the event offers a review in place of saving", async () => {
  const { display, network, form } = await connectedForm();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  await settled();

  assert.deepEqual(form.shown, {
    ...savingAllowed,
    message: "Another wall display changed this event.",
    canSubmit: true,
    buttonReads: "Review current event",
    checksRequiredFields: false,
    showsCurrentEvent: false,
  });
  assert.deepEqual(form.fields, typed);
});

test("a reply saying the event is gone hides the draft and offers the way back, in that state only", async () => {
  const { display, network, form } = await connectedForm();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].reply(200, snapshotReply({ eventState: "missing" }, noon + 15_000));
  await settled();

  const gone: FormState = {
    ...savingAllowed, message: "Event no longer available.", canSubmit: false, offersReturn: true,
    showsDraft: false, showsCurrentEvent: false,
  };
  assert.deepEqual(form.shown, gone);

  display.clock.advance(3_000);
  await settled();
  network.requests[2].reply(200, snapshotReply({ canEdit: false, eventState: "current" }, noon + 18_000));
  await settled();

  assert.equal(form.shown?.offersReturn, false);
  assert.equal(form.shown.message, "Calendar is read-only. Saving is unavailable.");
});

test("a connection lost after the event was found gone leaves the draft hidden and withdraws the way back", async () => {
  const { display, network, form } = await connectedForm();
  display.clock.advance(15_000);
  await settled();
  network.requests[1].reply(200, snapshotReply({ eventState: "missing" }, noon + 15_000));
  await settled();
  assert.equal(form.shown?.showsDraft, false);

  display.clock.advance(3_000);
  await settled();
  network.requests[2].fail();
  await settled();

  assert.deepEqual(form.shown, { ...connectionLost, showsDraft: false });
});

test("a form the browser puts away is hidden, and one restored from the back-forward cache is told to reload", async () => {
  const { page, moments } = await connectedForm();

  page.putAway();
  assert.deepEqual(told(moments), ["reveal", "show form", "hide"]);

  page.restore();
  assert.deepEqual(told(moments), ["reveal", "show form", "hide", "hide", "reload"]);
});

// #56: the browser cancels a page's requests in flight when it starts to leave the page.
test("a snapshot request cancelled as a form is about to leave shows no lost connection, and the form asks again 3 seconds later", async () => {
  const { display, network, page, form, moments } = await connectedForm();
  const connected = form.shown;
  display.clock.advance(15_000);
  await settled();

  page.startLeaving();
  network.requests[1].cancel();
  await settled();

  assert.deepEqual(told(moments), ["reveal", "show form"]);
  assert.deepEqual(form.shown, connected);
  assert.equal(display.snapshots.wasDisconnected(), false);

  // The browser did not leave after all: the form asks again, and a server that still does not answer 30 seconds after the
  // press is a lost connection.
  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 2);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 3);
  for (const [request, wait] of [[2, 15_000], [3, 12_000]] as const) {
    network.requests[request].fail();
    await settled();
    assert.deepEqual(form.shown, connected);
    display.clock.advance(wait);
    await settled();
  }
  network.requests[4].fail();
  await settled();
  assert.deepEqual(form.shown, connectionLost);
});

test("a snapshot reply whose body is cancelled as a form is about to leave shows no lost connection", async () => {
  const { display, network, page, form } = await connectedForm();
  const connected = form.shown;
  display.clock.advance(15_000);
  await settled();

  page.startLeaving();
  network.requests[1].startReply(200);
  await settled();
  network.requests[1].cancel();
  await settled();

  assert.deepEqual(form.shown, connected);
  assert.equal(display.snapshots.wasDisconnected(), false);
  display.clock.advance(3_000);
  await settled();
  assert.equal(network.requests.length, 3);
});

test("the request a press of the button makes, cancelled as the form is about to leave, sends no change and shows no lost connection, and the form asks again 3 seconds later", async () => {
  const { display, page, form, moments, snapshotRequests, changeRequests } = await connectedForm();
  const connected = form.shown;
  page.pressSubmit();
  await settled();
  assert.equal(snapshotRequests().length, 2);

  page.startLeaving();
  snapshotRequests()[1].cancel();
  await settled();

  assert.deepEqual(told(moments), ["reveal", "show form"]);
  assert.deepEqual(form.shown, connected);
  assert.equal(changeRequests().length, 0);
  display.clock.advance(3_000);
  await settled();
  assert.equal(snapshotRequests().length, 3);
});

test("a press of the button after the browser said the form was about to leave, and did not leave, shows a lost connection at once", async () => {
  const { page, form, snapshotRequests, changeRequests } = await connectedForm();
  page.startLeaving();

  page.pressSubmit();
  await settled();
  snapshotRequests()[1].fail();
  await settled();

  assert.deepEqual(form.shown, connectionLost);
  assert.equal(changeRequests().length, 0);
});

// #59: a request in flight can also be answered between the browser saying the page is about to leave and its leaving.
test("a snapshot reply with a changed calendar revision that arrives as a form is about to leave is kept, reloads nothing and takes the form nowhere, and the form asks again 3 seconds later and follows that reply", async () => {
  const { display, network, page, form, moments } = await connectedForm();
  display.clock.advance(15_000);
  await settled();
  const instructed = told(moments).length;

  page.startLeaving();
  network.requests[1].reply(200, { ...snapshotReply({ eventState: "current" }, noon + 15_000), calendarHtml: privateJune, revision: "calendar-2" });
  await settled();

  // The form may be shown again; it is not replaced.
  assert.deepEqual(told(moments).slice(instructed).filter((each) => each !== "show form"), []);
  assert.equal(page.revealed(), true);
  assert.deepEqual(form.shown, savingAllowed);
  assert.equal(display.snapshots.lastKept()?.calendarHtml, privateJune);
  assert.equal(display.snapshots.wasDisconnected(), false);

  // The browser did not leave after all: the form catches up.
  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 2);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 3);
  network.requests[2].reply(200, snapshotReply({ eventState: "changed" }, noon + 18_000));
  await settled();
  assert.equal(form.shown?.message, "Another wall display changed this event.");
});

test("a reply saying the event is restricted that arrives as a form is about to leave takes the form off the screen at once, and sends the display to the calendar 30 seconds after a press that came to nothing", async () => {
  const { display, network, page, moments } = await connectedForm();
  display.clock.advance(15_000);
  await settled();

  page.startLeaving();
  network.requests[1].reply(200, snapshotReply({ eventState: "restricted" }, noon + 15_000));
  await settled();

  assert.equal(told(moments).at(-1), "hide everything");
  assert.equal(page.revealed(), false);

  for (const wait of [3000, 15_000, 12_000]) {
    assert.equal(told(moments).at(-1), "hide everything");
    display.clock.advance(wait);
    await settled();
    network.requests.at(-1)?.reply(200, snapshotReply({ eventState: "restricted" }, display.clock.now()));
    await settled();
  }
  assert.equal(told(moments).at(-1), "go to /wall/calendar?month=2027-06");
});

test("a reply saying the pairing is revoked that arrives as a form is about to leave clears the kept snapshot and sends the display to pairing at once", async () => {
  const { display, network, page, moments } = await connectedForm();
  display.clock.advance(15_000);
  await settled();
  assert.notEqual(display.snapshots.lastKept(), undefined);

  page.startLeaving();
  network.requests[1].reply(403, "<h1>Display access required</h1>");
  await settled();

  assert.deepEqual(told(moments).slice(-2), ["hide", "go to /wall"]);
  assert.equal(moments.at(-1)?.kept, undefined);
});

test("coming online makes a form ask at once", async () => {
  const { display, network, form } = await connectedForm();
  network.goOffline();
  display.clock.advance(2_000);
  await settled();
  assert.equal(network.requests.length, 1);

  network.comeOnline();

  assert.equal(network.requests.length, 2);
  assert.equal(network.requests[1].sentAt, noon + 2_000);
  network.requests[1].reply(200, snapshotReply({ eventState: "current" }, noon + 2_000));
  await settled();
  assert.deepEqual(form.shown, savingAllowed);
  assert.equal(display.snapshots.wasDisconnected(), false);

  // The request the offline signal scheduled was replaced, not left to go out beside this one's successor.
  display.clock.advance(14_999);
  await settled();
  assert.equal(network.requests.length, 2);
  display.clock.advance(1);
  await settled();
  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 2_000, noon + 17_000]);
});

// Pinned as it is today: a browser without a service worker shows the form and leaves saving to the browser.
test("in a browser that can never open the disconnected calendar page a form is shown, never asks, and is sent by the browser", async () => {
  const { display, network, page, form, moments } = openForm(wallDisplay(), "edit", { disconnectedPage: "unsupported" });
  await settled();
  display.clock.advance(60_000);
  await settled();

  page.pressSubmit();
  await settled();

  assert.deepEqual(told(moments), ["reveal"]);
  assert.deepEqual(network.requests, []);
  assert.equal(form.nativeSubmissions, 1);
});

const draftBody = (revision: string) => new URLSearchParams({ month: "2027-06", revision, event: "event-7", ...typed }).toString();

/** An edit form whose save was pressed and confirmed, so that its one change request is on its way. */
async function savingForm() {
  const opened = await connectedForm();
  opened.page.pressSubmit();
  await settled();
  opened.network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  return { ...opened, change: opened.network.requests[2] };
}

test("pressing save asks for one snapshot, and the change is sent only once that reply allows it", async () => {
  const { network, page, changeRequests } = await connectedForm();

  page.pressSubmit();
  await settled();

  assert.deepEqual(network.requests.map((request) => [request.url, request.form]), [
    [editSnapshot + "revision-1", undefined],
    [editSnapshot + "revision-1", undefined],
  ]);

  network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
  await settled();

  assert.equal(network.requests.length, 3);
  assert.deepEqual(changeRequests().map((request) => [request.url, request.form, request.timeout]), [
    [editAddress, draftBody("revision-1"), 4_000],
  ]);
});

test("a save whose snapshot reply says wall editing is off sends no change", async () => {
  const { display, network, page, form, changeRequests } = await connectedForm();
  page.pressSubmit();
  await settled();

  network.requests[1].reply(200, snapshotReply({ canEdit: false, eventState: "current" }));
  await settled();

  assert.equal(form.shown?.message, "Calendar is read-only. Saving is unavailable.");
  assert.deepEqual(form.fields, typed);
  display.clock.advance(3_000);
  await settled();
  assert.deepEqual(changeRequests(), []);
});

test("a save whose snapshot request fails sends no change and shows the connection as lost with the draft as typed", async () => {
  const { display, network, page, form, changeRequests } = await connectedForm();
  page.pressSubmit();
  await settled();

  network.requests[1].fail();
  await settled();

  assert.deepEqual(form.shown, connectionLost);
  assert.deepEqual(form.fields, typed);
  display.clock.advance(60_000);
  await settled();
  assert.deepEqual(changeRequests(), []);
});

test("a save whose snapshot reply cannot be read as JSON sends no change and pauses saving", async () => {
  const { display, network, page, form, changeRequests } = await connectedForm();
  page.pressSubmit();
  await settled();

  network.requests[1].reply(200, unreadable);
  await settled();

  assert.deepEqual(changeRequests(), []);
  assert.deepEqual(form.shown, savingPaused);
  assert.deepEqual(form.fields, typed);
  assert.equal(display.snapshots.wasDisconnected(), false);
  display.clock.advance(60_000);
  await settled();
  assert.deepEqual(changeRequests(), []);
});

test("pressing save while saving is disabled asks nothing", async () => {
  const { network, page } = await connectedForm();
  network.goOffline();

  page.pressSubmit();
  await settled();

  assert.equal(network.requests.length, 1);
});

test("an applied change sends the display to the address the server returned", async () => {
  const { change, moments, display, network } = await savingForm();

  change.reply(200, changeReply({ outcome: "applied", location: "/wall/calendar?month=2027-07&saved=1" }));
  await settled();

  assert.deepEqual(told(moments), ["reveal", "show form", "show form", "hide", "go to /wall/calendar?month=2027-07&saved=1"]);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 3);
});

test("a change refused as invalid shows the server's message and leaves the draft as typed with saving enabled", async () => {
  const { change, form, moments } = await savingForm();

  change.reply(400, changeReply({ outcome: "invalid", message: "The event must end after it starts." }));
  await settled();

  assert.deepEqual(form.shown, { ...savingAllowed, error: "The event must end after it starts." });
  assert.deepEqual(form.fields, typed);
  assert.equal(form.currentEvent, undefined);
  assert.equal(form.revision, "revision-1");
  assert.deepEqual(told(moments), ["reveal", "show form", "show form", "show form"]);
});

test("a change refused because the household is being updated shows the server's message and leaves the draft as typed with saving enabled", async () => {
  const { change, form, moments } = await savingForm();

  change.reply(503, changeReply({ outcome: "paused", message: "The household is being updated. Nothing was changed. Try again in a few minutes." }));
  await settled();

  assert.deepEqual(form.shown, { ...savingAllowed, error: "The household is being updated. Nothing was changed. Try again in a few minutes." });
  assert.deepEqual(form.fields, typed);
  assert.equal(form.currentEvent, undefined);
  assert.equal(form.revision, "revision-1");
  assert.deepEqual(told(moments), ["reveal", "show form", "show form", "show form"]);
});

test("a refusal that carries no message is shown in the display's own words", async () => {
  const { change, form } = await savingForm();

  change.reply(400, {});
  await settled();

  assert.deepEqual(form.shown, { ...savingAllowed, error: "The calendar server did not accept this change." });
});

test("a stale change shows the current event and the server's message, and the form asks and saves with the new revision", async () => {
  const { display, network, page, change, form, changeRequests } = await savingForm();

  change.reply(409, changeReply({
    outcome: "stale",
    message: "Another wall display changed this event. Review it, then save again.",
    currentEventHtml: "<h2>Dentist at 4 pm</h2>",
    revision: "revision-2",
  }));
  await settled();

  assert.equal(form.currentEvent, "<h2>Dentist at 4 pm</h2>");
  assert.deepEqual(form.shown, { ...savingAllowed, error: "Another wall display changed this event. Review it, then save again." });
  assert.deepEqual(form.fields, typed);

  display.clock.advance(15_000);
  await settled();
  assert.equal(network.requests[3].url, editSnapshot + "revision-2");
  network.requests[3].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  await settled();

  page.pressSubmit();
  await settled();
  assert.equal(network.requests[4].url, editSnapshot + "revision-2");
  network.requests[4].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  await settled();

  assert.deepEqual(changeRequests().map((request) => request.form), [draftBody("revision-1"), draftBody("revision-2")]);
});

const mustEndAfterStart = "The event must end after it starts.";

/** An edit form whose change the server has just refused as invalid: saving is enabled and the error line carries the message. */
async function refusedForm() {
  const saving = await savingForm();
  saving.change.reply(400, changeReply({ outcome: "invalid", message: mustEndAfterStart }));
  await settled();
  assert.deepEqual(saving.form.shown, { ...savingAllowed, error: mustEndAfterStart });
  return saving;
}

test("the next press of save empties the error line as its snapshot request goes out, and a second refusal's message takes its place", async () => {
  const { network, page, form, changeRequests } = await refusedForm();

  page.pressSubmit();

  // Nothing was awaited: the snapshot request for this press has gone out and is not answered.
  assert.equal(network.requests.length, 4);
  assert.equal(network.requests[3].form, undefined);
  assert.deepEqual(form.shown, savingAllowed);

  await settled();
  network.requests[3].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  assert.equal(changeRequests().length, 2);
  assert.deepEqual(form.shown, savingAllowed);
  changeRequests()[1].reply(400, changeReply({ outcome: "invalid", message: "The event needs a title." }));
  await settled();

  assert.deepEqual(form.shown, { ...savingAllowed, error: "The event needs a title." });
  assert.deepEqual(form.fields, typed);
});

test("a press while the button is disabled leaves the error line as it was", async () => {
  const { network, page, form, moments } = await refusedForm();
  network.goOffline();
  assert.deepEqual(form.shown, { ...connectionLost, error: mustEndAfterStart });
  const toldBefore = told(moments).length;

  page.pressSubmit();
  await settled();

  assert.deepEqual(form.shown, { ...connectionLost, error: mustEndAfterStart });
  assert.equal(told(moments).length, toldBefore);
  assert.equal(network.requests.length, 3);
});

test("a press while a save is under way leaves the error line as it was", async () => {
  const { network, page, form, moments, changeRequests } = await refusedForm();
  page.pressSubmit();
  await settled();
  network.requests[3].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  assert.equal(changeRequests().length, 2);
  const shownBefore = form.shown;
  const toldBefore = told(moments).length;

  page.pressSubmit();
  await settled();

  assert.equal(form.shown, shownBefore);
  assert.equal(form.shown?.error, "");
  assert.equal(told(moments).length, toldBefore);
  assert.equal(network.requests.length, 5);
});

test("a periodic reply saying the event may still be saved leaves the error line of a form that could be saved throughout", async () => {
  const { display, network, form } = await refusedForm();
  display.clock.advance(15_000);
  await settled();
  assert.equal(network.requests.length, 4);

  network.requests[3].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  await settled();

  assert.deepEqual(form.shown, { ...savingAllowed, error: mustEndAfterStart });
  assert.equal(display.snapshots.lastKept()?.refreshedAt, noon + 15_000);
});

for (const [stopped, stop, reads] of [
  ["the connection is lost", (asked: { reply(status: number, body?: unknown): void; fail(): void }) => asked.fail(), connectionLost],
  ["the server answers with an error", (asked: { reply(status: number, body?: unknown): void }) => asked.reply(503), savingPaused],
  [
    "wall editing is turned off",
    (asked: { reply(status: number, body?: unknown): void }) => asked.reply(200, snapshotReply({ canEdit: false, eventState: "current" }, noon + 15_000)),
    { ...savingAllowed, message: "Calendar is read-only. Saving is unavailable.", canSubmit: false },
  ],
] as const) {
  test(`when ${stopped} after a refusal the form still carries the error line, and the reply that allows saving again empties it`, async () => {
    const { display, network, form } = await refusedForm();
    display.clock.advance(15_000);
    await settled();

    stop(network.requests[3]);
    await settled();

    assert.deepEqual(form.shown, { ...reads, error: mustEndAfterStart });

    display.clock.advance(3_000);
    await settled();
    assert.equal(network.requests.length, 5);
    assert.deepEqual(form.shown, { ...reads, error: mustEndAfterStart });
    network.requests[4].reply(200, snapshotReply({ eventState: "current" }, noon + 18_000));
    await settled();

    assert.deepEqual(form.shown, savingAllowed);
    assert.deepEqual(form.fields, typed);
  });
}

// A choice made with #45: a review is offered, saving has not come back, so the line stays until the press.
test("a reply after a lost connection that offers a review in place of saving leaves the error line", async () => {
  const { display, network, form } = await refusedForm();
  network.goOffline();
  display.clock.advance(3_000);
  await settled();

  network.requests[3].reply(200, snapshotReply({ eventState: "changed" }, noon + 3_000));
  await settled();

  assert.equal(form.shown?.buttonReads, "Review current event");
  assert.equal(form.shown.error, mustEndAfterStart);
});

test("the press of save after a stale change empties the error line as its snapshot request goes out", async () => {
  const { network, page, change, form } = await savingForm();
  change.reply(409, changeReply({
    outcome: "stale",
    message: "Another wall display changed this event. Review it, then save again.",
    currentEventHtml: "<h2>Dentist at 4 pm</h2>",
    revision: "revision-2",
  }));
  await settled();
  assert.deepEqual(form.shown, { ...savingAllowed, error: "Another wall display changed this event. Review it, then save again." });
  assert.equal(form.currentEvent, "<h2>Dentist at 4 pm</h2>");

  page.pressSubmit();

  assert.equal(network.requests.length, 4);
  assert.equal(network.requests[3].url, editSnapshot + "revision-2");
  assert.deepEqual(form.shown, savingAllowed);
  assert.equal(form.currentEvent, "<h2>Dentist at 4 pm</h2>");
});

// What a server may answer that is not a change reply: no JSON, JSON of another shape, an outcome that is not
// declared, and a declared outcome without a key it carries, or with one that is not text.
const notChangeReplies: [string, unknown][] = [
  ["a page", "<h1>Bad gateway</h1>"],
  ["nothing", ""],
  ["JSON that is no object", "null"],
  ["a list", []],
  ["an object without an outcome", { message: "Another wall display changed this event." }],
  ["a location without an outcome", { location: "/wall/calendar?month=2027-07&saved=1" }],
  ["an outcome that is not declared", { outcome: "wrong-password", message: "The administrator password is incorrect." }],
  ["an outcome that names something every object has", { outcome: "toString" }],
  ["applied without a location", { outcome: "applied" }],
  ["invalid without a message", { outcome: "invalid" }],
  ["paused without a message", { outcome: "paused" }],
  ["stale without the current event", { outcome: "stale", message: "Another wall display changed this event.", revision: "revision-2" }],
  ["stale without a revision", { outcome: "stale", message: "Another wall display changed this event.", currentEventHtml: "<h2>Dentist at 4 pm</h2>" }],
  ["stale with a revision that is not text", { outcome: "stale", message: "Another wall display changed this event.", currentEventHtml: "<h2>Dentist at 4 pm</h2>", revision: 2 }],
];

test("a change answered with a body that is not the declared change reply shows \"The calendar server did not accept this change.\" on the error line for a status that says the request was refused, with the draft, the revision and the current-event panel as they were, and asks nothing", async () => {
  for (const status of [400, 403, 404, 409]) {
    for (const [name, body] of notChangeReplies) {
      const { change, form, moments, network } = await savingForm();

      change.reply(status, body);
      await settled();

      const label = `${status} with ${name}`;
      assert.deepEqual(form.shown, { ...savingAllowed, error: "The calendar server did not accept this change." }, label);
      // At the moment the form was told to show that, it held what it held before the reply.
      assert.deepEqual(told(moments), ["reveal", "show form", "show form", "show form"], label);
      assert.deepEqual(moments[3].fields, typed, label);
      assert.equal(moments[3].revision, "revision-1", label);
      assert.equal(moments[3].currentEvent, undefined, label);
      assert.equal(network.requests.length, 3, label);
    }
  }
});

test("a change answered with a body that is not the declared change reply says the calendar server is unavailable for a 2xx status and for a server error: the change may have been applied, so nothing says it was refused", async () => {
  for (const status of [200, 201, 204, 299, 500, 502, 503, 504]) {
    for (const [name, body] of notChangeReplies) {
      const { change, form, moments, network } = await savingForm();

      change.reply(status, body);
      await settled();

      const label = `${status} with ${name}`;
      assert.deepEqual(form.shown, savingPaused, label);
      assert.equal(form.shown.message, "The calendar server is unavailable. Saving is paused.", label);
      assert.deepEqual(told(moments), ["reveal", "show form", "show form", "show form"], label);
      assert.deepEqual(moments[3].fields, typed, label);
      assert.equal(moments[3].revision, "revision-1", label);
      assert.equal(network.requests.length, 3, label);
    }
  }
});

test("at the moment each change reply is applied the form shows what its outcome asks for: the message and the draft as typed for invalid, the message, the current event, the new revision and the draft for stale, and a snapshot request after missing and after not-permitted", async () => {
  const invalid = await savingForm();
  invalid.change.reply(400, changeReply({ outcome: "invalid", message: "The event must end after it starts." }));
  await settled();
  assert.deepEqual(told(invalid.moments).slice(3), ["show form"]);
  assert.deepEqual(invalid.form.shown, { ...savingAllowed, error: "The event must end after it starts." });
  assert.deepEqual(invalid.moments[3].fields, typed);
  assert.equal(invalid.moments[3].revision, "revision-1");
  assert.equal(invalid.moments[3].currentEvent, undefined);
  assert.equal(invalid.network.requests.length, 3);

  const stale = await savingForm();
  const message = "Another wall display changed this event. Review the current event before saving your changes.";
  stale.change.reply(409, changeReply({ outcome: "stale", message, currentEventHtml: "<h2>Current event</h2><p><strong>Dentist at 4 pm</strong></p>", revision: "revision-2" }));
  await settled();
  // The panel and the revision are in the form before it is told to show the panel.
  assert.deepEqual(told(stale.moments).slice(3), ["put current", "show form"]);
  assert.deepEqual(stale.form.shown, { ...savingAllowed, error: message });
  assert.equal(stale.form.shown.showsCurrentEvent, true);
  assert.equal(stale.form.shown.showsDraft, true);
  assert.equal(stale.moments[4].currentEvent, "<h2>Current event</h2><p><strong>Dentist at 4 pm</strong></p>");
  assert.equal(stale.moments[4].revision, "revision-2");
  assert.deepEqual(stale.moments[4].fields, typed);
  // The next press carries the new revision: in its snapshot request, and in the change it then sends.
  stale.page.pressSubmit();
  await settled();
  assert.equal(stale.network.requests[3].url, editSnapshot + "revision-2");
  stale.network.requests[3].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  assert.deepEqual(stale.changeRequests().map((request) => request.form), [draftBody("revision-1"), draftBody("revision-2")]);

  for (const reply of [changeReply({ outcome: "missing" }), changeReply({ outcome: "not-permitted" })]) {
    const refused = await savingForm();
    refused.change.reply(reply.outcome === "missing" ? 404 : 403, reply);
    await settled();
    // Nothing is shown for the reply itself: the snapshot request goes out at once, and its reply decides.
    assert.deepEqual(told(refused.moments).slice(3), [], reply.outcome);
    assert.deepEqual(refused.network.requests.slice(3).map((request) => [request.url, request.form, request.sentAt]),
      [[editSnapshot + "revision-1", undefined, noon]], reply.outcome);
    assert.deepEqual(refused.form.fields, typed, reply.outcome);
  }
});

// --- Asking for the current event without sending the change (#105) ---

const currentEventMessage = "Another wall display changed this event. Review the current event before saving your changes.";
const currentEventOffered: FormState = {
  ...savingAllowed, message: "Another wall display changed this event.", buttonReads: "Review current event",
  checksRequiredFields: false, showsCurrentEvent: false,
};

/**
 * An edit form that a snapshot reply has told another wall display changed the event, on which "Review current
 * event" was then pressed: its request for the current event, the one request the press made, is waiting for its
 * answer.
 */
async function askingForCurrentEvent() {
  const opened = await connectedForm();
  opened.display.clock.advance(15_000);
  await settled();
  opened.network.requests[1].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  await settled();
  assert.deepEqual(opened.form.shown, currentEventOffered);
  const toldBefore = opened.moments.length;
  opened.page.pressSubmit();
  await settled();
  assert.equal(opened.network.requests.length, 3);
  return { ...opened, currentEventRequest: opened.network.requests[2], sinceThePress: () => opened.moments.slice(toldBefore) };
}

test("pressing \"Review current event\" on an edit form makes exactly one request, a GET to the form's own address that asks for JSON, and posts nothing; at the moment its reply is applied the form shows the draft as typed, the current event and the message", async () => {
  const { network, form, currentEventRequest, sinceThePress, changeRequests } = await askingForCurrentEvent();

  // No snapshot is asked for first, and the draft is not sent.
  assert.deepEqual([currentEventRequest.url, currentEventRequest.method, currentEventRequest.asksForJson, currentEventRequest.form, currentEventRequest.timeout], [editAddress, "GET", true, undefined, 4_000]);
  assert.deepEqual(form.reads.filter((field) => field !== "revision"), []);

  currentEventRequest.reply(409, changeReply({ outcome: "stale", message: currentEventMessage, currentEventHtml: "<h2>Current event</h2><p><strong>Dentist at 4 pm</strong></p>", revision: "revision-2" }));
  await settled();

  // The panel and the revision are in the form before it is told to show the panel.
  assert.deepEqual(told(sinceThePress()), ["put current", "show form"]);
  const applied = sinceThePress()[1];
  assert.equal(applied.requests, 3);
  assert.deepEqual(network.requests.map((request) => request.method), ["GET", "GET", "GET"]);
  assert.deepEqual(changeRequests(), []);
  assert.equal(form.nativeSubmissions, 0);
  assert.deepEqual(applied.fields, typed);
  assert.equal(applied.currentEvent, "<h2>Current event</h2><p><strong>Dentist at 4 pm</strong></p>");
  assert.equal(applied.revision, "revision-2");
  // The draft and the current event side by side, the message on the error line, and the button back to "Save".
  assert.deepEqual(applied.shown, { ...savingAllowed, error: currentEventMessage });
  assert.equal(applied.shown.showsDraft, true);
  assert.equal(applied.shown.showsCurrentEvent, true);
  assert.equal(applied.shown.buttonReads, undefined);
});

test("the press after the current event is shown asks for a snapshot and then sends the change with the revision the current-event reply carried", async () => {
  const { network, page, currentEventRequest, changeRequests } = await askingForCurrentEvent();
  currentEventRequest.reply(409, changeReply({ outcome: "stale", message: currentEventMessage, currentEventHtml: "<h2>Dentist at 4 pm</h2>", revision: "revision-2" }));
  await settled();

  page.pressSubmit();
  await settled();
  assert.equal(network.requests[3].url, editSnapshot + "revision-2");
  assert.deepEqual(changeRequests(), []);
  network.requests[3].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  await settled();

  assert.deepEqual(changeRequests().map((request) => [request.url, request.method, request.form]), [[editAddress, "POST", draftBody("revision-2")]]);
});

test("a second press while the request for the current event is on its way asks nothing more", async () => {
  const { network, page } = await askingForCurrentEvent();

  page.pressSubmit();
  await settled();

  assert.equal(network.requests.length, 3);
});

for (const [outcome, status, eventState, canEdit, shows] of [
  ["missing", 404, "missing", true, { ...savingAllowed, message: "Event no longer available.", canSubmit: false, offersReturn: true, showsDraft: false, showsCurrentEvent: false }],
  ["not-permitted", 403, "current", false, { ...savingAllowed, message: "Calendar is read-only. Saving is unavailable.", canSubmit: false }],
] as const) {
  test(`a current-event reply of ${outcome} is followed at once by a snapshot request, and the form then shows what that snapshot reply says`, async () => {
    const { network, form, currentEventRequest, sinceThePress, changeRequests } = await askingForCurrentEvent();

    currentEventRequest.reply(status, changeReply({ outcome }));
    await settled();

    // Nothing is shown for the current-event reply itself: the snapshot request goes out at once, and its reply decides.
    assert.deepEqual(told(sinceThePress()), []);
    assert.deepEqual(network.requests.slice(3).map((request) => [request.url, request.method, request.form, request.sentAt]),
      [[editSnapshot + "revision-1", "GET", undefined, noon + 15_000]]);

    network.requests[3].reply(200, snapshotReply({ eventState, canEdit }, noon + 15_000));
    await settled();

    assert.deepEqual(form.shown, shows);
    assert.deepEqual(form.fields, typed);
    assert.deepEqual(changeRequests(), []);
  });
}

test("a current-event reply of not-permitted from a wall display whose pairing was revoked ends at pairing with the snapshot cleared", async () => {
  const { display, network, currentEventRequest, moments } = await askingForCurrentEvent();

  currentEventRequest.reply(403, changeReply({ outcome: "not-permitted" }));
  await settled();
  network.requests[3].reply(403);
  await settled();

  assert.equal(moments.at(-1)?.told, "go to /wall");
  assert.equal(moments.at(-1)?.kept, undefined);
  assert.equal(display.snapshots.lastKept(), undefined);
});

for (const [failure, fail, lostAt] of [
  ["fails", (opened: Awaited<ReturnType<typeof askingForCurrentEvent>>) => opened.currentEventRequest.fail(), noon + 15_000],
  ["has no reply after 4 seconds", (opened: Awaited<ReturnType<typeof askingForCurrentEvent>>) => opened.display.clock.advance(4_000), noon + 19_000],
] as const) {
  test(`a request for the current event that ${failure} shows the connection as lost at that moment, as a failed change request does, the draft stays as typed, and the current event is not asked for again by the display`, async () => {
    const opened = await askingForCurrentEvent();
    const { display, network, form, sinceThePress, changeRequests } = opened;

    fail(opened);
    await settled();

    assert.deepEqual(told(sinceThePress()), ["show form"]);
    const lost = sinceThePress()[0];
    assert.deepEqual(lost.shown, connectionLost);
    assert.equal(lost.at, lostAt);
    assert.equal(lost.markedDisconnected, true);
    assert.deepEqual(lost.fields, typed);
    assert.equal(lost.revision, "revision-1");
    assert.equal(lost.requests, 3);

    // What a failed change request shows: the same state.
    const saving = await savingForm();
    saving.change.fail();
    await settled();
    assert.deepEqual(saving.form.shown, lost.shown);

    // The display does not ask for the current event again. Its next periodic snapshot request goes out when it
    // was due, 15 seconds after the reply before the press, and the reply offers "Review current event" again.
    display.clock.advance(noon + 30_000 - display.clock.now());
    await settled();
    assert.deepEqual(network.requests.slice(3).map((request) => [request.url, request.asksForJson]), [[editSnapshot + "revision-1", false]]);
    network.requests[3].reply(200, snapshotReply({ eventState: "changed" }, display.clock.now()));
    await settled();
    assert.deepEqual(form.shown, currentEventOffered);
    assert.deepEqual(form.fields, typed);
    assert.deepEqual(changeRequests(), []);
  });
}

test("a current-event reply that is not the declared change reply is shown as a change answered so is: the calendar server did not accept this change for a status that says the request was refused, and the calendar server is unavailable for a server error and for a form page answered 200", async () => {
  const refused = await askingForCurrentEvent();
  refused.currentEventRequest.reply(400, "<html>Bad request</html>");
  await settled();
  assert.deepEqual(refused.form.shown, { ...currentEventOffered, error: "The calendar server did not accept this change." });
  assert.equal(refused.form.currentEvent, undefined);
  assert.equal(refused.form.revision, "revision-1");

  // The review is offered again once the server answers.
  const failed = await askingForCurrentEvent();
  failed.currentEventRequest.reply(502, "<html>Bad gateway</html>");
  await settled();
  assert.deepEqual(failed.form.shown, savingPaused);
  assert.equal(failed.form.revision, "revision-1");
  await nextReply(failed, "changed");
  assert.deepEqual(failed.form.shown, currentEventOffered);

  // A server from before the request for the current event answers the GET with the form page.
  const page = await askingForCurrentEvent();
  page.currentEventRequest.reply(200, "<!doctype html><title>Edit event</title>");
  await settled();
  assert.deepEqual(page.form.shown, { ...savingAllowed, message: "The calendar server is unavailable. Saving is paused.", canSubmit: false, awaitsServer: true, isSending: false, showsCurrentEvent: false });
  assert.deepEqual(page.form.fields, typed);
  assert.equal(page.network.requests.length, 3);
});

test("pressing \"Review current occurrence\" on an occurrence form asks its own address for the occurrence as it is now, sends no change, and the next press saves at the series' new revision", async () => {
  const { display, network, page, form, changeRequests } = await connectedOccurrenceForm();
  display.clock.advance(15_000);
  await settled();
  network.requests[1].reply(200, snapshotReply({ eventState: "changed" }));
  await settled();
  assert.equal(form.shown?.buttonReads, "Review current occurrence");
  assert.deepEqual(changeRequests(), []);

  page.pressSubmit();
  await settled();
  assert.deepEqual(network.requests.slice(2).map(({ url, method, asksForJson, form: posted }) => [url, method, asksForJson, posted]), [[editAddress, "GET", true, undefined]]);
  const message = "Another wall display changed this series. Review the current occurrence before saving your changes.";
  network.requests[2].reply(409, changeReply({ outcome: "stale", message, currentEventHtml: "<h2>Current occurrence</h2>", revision: "revision-2" }));
  await settled();
  assert.deepEqual(form.shown, { ...savingAllowed, error: message });
  assert.equal(form.currentEvent, "<h2>Current occurrence</h2>");
  assert.deepEqual(form.fields, typed);

  page.pressSubmit();
  await settled();
  assert.equal(network.requests[3].url, occurrenceSnapshot("revision-2"));
  network.requests[3].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  assert.deepEqual(changeRequests().map((request) => request.form), [occurrenceBody("revision-2")]);
});

test("a page about an entire series brought back from the back-forward cache is opened at its form's address and never loaded again, which could send its form and the password a second time (#472)", async () => {
  const about = { kind: "form", subject: { about: "event", month: "2027-06", event: "event-7", occurrence: "2027-06-17", scope: "series" } } as const;
  for (const [action, address] of [["Saving", editAddress], ["Deleting", "/wall/events/delete"]] as const) {
    const display = wallDisplay();
    const network = inMemoryNetwork(display.clock);
    const page = inMemoryPage({ ...about, action, address });
    connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
    await settled();

    page.putAway();
    page.restore();

    assert.equal(page.instructions.includes("reload"), false, action);
    assert.equal(page.instructions.at(-1), "go to " + address);
  }
});

/** The series review, reached from the month view or from another, once its first check is answered. */
async function openedReview(returnView?: { kind: "week"; date: string }) {
  const display = wallDisplay();
  const network = inMemoryNetwork(display.clock);
  const page = inMemoryPage({
    kind: "form", action: "Saving", address: editAddress, cancelPosts: true,
    subject: { about: "event", month: "2027-06", event: "event-7", occurrence: "2027-06-17", scope: "series", ...(returnView && { returnView }) },
  });
  page.form.fields.password = "typed at the wall display";
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  await settled();
  network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  return { display, network, page };
}

for (const returnView of [undefined, { kind: "week", date: "2027-06-17" }] as const) {
  test(`a series review reached from the ${returnView?.kind ?? "month"} view whose Cancel got no answer says so, stays with an empty password field, and its Cancel cannot be pressed until the server answers (#472)`, async () => {
    const { display, network, page } = await openedReview(returnView);
    assert.equal(page.form.shown?.awaitsServer, false);

    page.pressCancelPost();
    network.leavePostUnanswered();
    // Said before the server is asked.
    assert.equal(page.form.shown?.message, unansweredSeriesPosts.cancel);
    await settled();
    network.requests[1].fail();
    await settled();
    assert.deepEqual(page.form.shown, { ...connectionLost, message: unansweredSeriesPosts.cancel + " " + connectionLost.message });
    assert.equal(page.revealed(), true);
    assert.equal(page.form.reads.includes("password"), false);
    assert.deepEqual(page.form.fields, {});

    display.clock.advance(3_000);
    await settled();
    network.requests[2].reply(200, snapshotReply({ eventState: "current" }));
    await settled();
    assert.deepEqual(page.form.shown, { ...savingAllowed, message: unansweredSeriesPosts.cancel });
    assert.equal(page.form.nativeSubmissions, 0);
    assert.equal(page.instructions.some((instruction) => instruction.startsWith("go to")), false);
  });
}

test("from the Save of a series review until its answer neither its Save nor its Cancel can be pressed, and it says after a second that it waits; no answer is the Save's, whatever was pressed meanwhile (#472)", async () => {
  const { display, network, page } = await openedReview();
  page.pressSubmit();
  await settled();
  network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  assert.deepEqual(page.form.shown, { ...savingAllowed, isSending: true });

  display.clock.advance(1_000);
  assert.deepEqual(page.form.shown, { ...savingAllowed, isSending: true, message: waitingForAnswer });
  page.pressCancelPost();
  page.pressSubmit();
  await settled();
  assert.equal(page.form.nativeSubmissions, 1);

  network.leavePostUnanswered();
  assert.deepEqual(page.form.shown, { ...savingAllowed, message: unansweredSeriesPosts.save });
});

test("the Save of a series review is not sent when Cancel was pressed while the server was asked (#472)", async () => {
  const { network, page } = await openedReview();
  page.pressSubmit();
  await settled();
  page.pressCancelPost();
  network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
  await settled();

  assert.equal(page.form.nativeSubmissions, 0);
  network.leavePostUnanswered();
  assert.equal(page.form.shown?.message, unansweredSeriesPosts.cancel);
  assert.equal(page.form.cancelledAfterLostAnswer, false);
});

test("after a Save of the series review that got no answer, its Cancel and its next Save tell the server so, as the page that answers would otherwise blame another wall display for a change that may be its own (#456, #472)", async () => {
  for (const then of ["cancel", "save"] as const) {
    const { network, page } = await openedReview();
    page.pressSubmit();
    await settled();
    network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
    await settled();
    assert.equal(page.form.submittedAfterLostAnswer, false);
    network.leavePostUnanswered();
    await settled();
    network.requests[2].reply(200, snapshotReply({ eventState: "changed" }));
    await settled();

    if (then === "cancel") page.pressCancelPost();
    else page.pressSubmit();
    await settled();
    if (then === "save") {
      network.requests[3].reply(200, snapshotReply({ eventState: "changed" }));
      await settled();
      assert.equal(page.form.nativeSubmissions, 2);
    }
    assert.deepEqual([page.form.cancelledAfterLostAnswer, page.form.submittedAfterLostAnswer], [then === "cancel", then === "save"], then);
  }
});

test("a series review whose Save got no answer says that the change may not have been saved, empties the password, and does not blame another wall display for a change that may be its own (#472)", async () => {
  const { network, page } = await openedReview();
  page.pressSubmit();
  await settled();
  network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  assert.equal(page.form.nativeSubmissions, 1);

  network.leavePostUnanswered();
  assert.equal(page.form.shown?.message, unansweredSeriesPosts.save);
  assert.match(unansweredSeriesPosts.save, /The change may not have been saved\. Type the administrator password again/);
  assert.deepEqual(page.form.fields, {});
  await settled();
  network.requests[2].reply(200, snapshotReply({ eventState: "changed" }));
  await settled();

  assert.equal(page.form.shown?.message, unansweredSeriesPosts.save + " This series has changed since you opened this form.");
  assert.equal(page.form.shown?.buttonReads, "Review current series");
  assert.equal(page.form.nativeSubmissions, 1);
});

test("the pages about an entire series send no change by fetch: the series form, the series review and the series deletion confirmation are each handed to the browser after a snapshot request, and the script reads their revision alone", async () => {
  const about = { kind: "form", subject: { about: "event", month: "2027-06", event: "event-7", occurrence: "2027-06-17", scope: "series" } } as const;
  for (const [name, view] of [
    ["the series form", { ...about, action: "Saving", address: editAddress }],
    // The series review is posted to the series form's address, with the password typed on it.
    ["the series review", { ...about, action: "Saving", address: editAddress }],
    ["the series deletion confirmation", { ...about, action: "Deleting", address: "/wall/events/delete" }],
  ] as const) {
    const display = wallDisplay();
    const network = inMemoryNetwork(display.clock);
    const page = inMemoryPage(view);
    page.form.fields.password = "typed at the wall display";
    connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
    await settled();
    network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
    await settled();

    page.pressSubmit();
    await settled();
    assert.equal(page.form.nativeSubmissions, 0, name);
    network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
    await settled();

    assert.equal(page.form.nativeSubmissions, 1, name);
    assert.equal(lastDone(page), "submit natively", name);
    // Every request the page made is a snapshot request: none posts a form.
    assert.equal(network.requests.length, 2, name);
    for (const request of network.requests) {
      assert.equal(request.form, undefined, name);
      assert.match(request.url, /^\/wall\/snapshot\?/, name);
    }
    assert.deepEqual(page.form.reads, ["revision", "revision"], name);
  }
});

test("a change refused because the event is gone is followed at once by a snapshot request, and its reply decides what the form shows", async () => {
  const { network, change, form, changeRequests } = await savingForm();

  change.reply(404, changeReply({ outcome: "missing" }));
  await settled();

  assert.deepEqual(network.requests.map((request) => request.url).slice(3), [editSnapshot + "revision-1"]);
  assert.equal(network.requests[3].sentAt, noon);
  assert.deepEqual(form.shown, savingAllowed);

  network.requests[3].reply(200, snapshotReply({ eventState: "missing" }));
  await settled();

  assert.equal(form.shown?.message, "Event no longer available.");
  assert.equal(form.shown.showsDraft, false);
  assert.equal(form.shown.offersReturn, true);
  assert.equal(form.shown.error, "");
  assert.equal(changeRequests().length, 1);
});

test("a change refused as no longer permitted is followed at once by a snapshot request, and its reply decides what the form shows", async () => {
  const { network, change, form, moments, changeRequests } = await savingForm();

  change.reply(403, changeReply({ outcome: "not-permitted" }));
  await settled();

  assert.equal(network.requests.length, 4);
  assert.equal(network.requests[3].url, editSnapshot + "revision-1");

  network.requests[3].reply(200, snapshotReply({ canEdit: false, eventState: "current" }));
  await settled();

  assert.deepEqual(form.shown, { ...savingAllowed, message: "Calendar is read-only. Saving is unavailable.", canSubmit: false });
  assert.deepEqual(form.fields, typed);
  assert.equal(changeRequests().length, 1);
  assert.deepEqual(told(moments), ["reveal", "show form", "show form", "show form"]);
});

test("a change refused because the pairing was revoked ends at pairing with the snapshot cleared", async () => {
  const { network, change, moments } = await savingForm();

  change.reply(403, changeReply({ outcome: "not-permitted" }));
  await settled();
  network.requests[3].reply(403, "<h1>Display access required</h1>");
  await settled();

  assert.deepEqual(told(moments).slice(3), ["hide", "go to /wall"]);
  assert.equal(moments[4].kept, undefined);
});

test("a change answered 200 with a body that cannot be read as JSON pauses saving, and the next snapshot reply says the event was changed", async () => {
  const { display, network, change, form, moments, changeRequests } = await savingForm();

  change.reply(200, unreadable);
  await settled();

  // The server answered, and may have applied the change: the page stays, and nothing says the change was refused.
  assert.deepEqual(told(moments), ["reveal", "show form", "show form", "show form"]);
  assert.deepEqual(form.shown, savingPaused);
  assert.deepEqual(form.fields, typed);
  assert.equal(moments[3].markedDisconnected, false);
  assert.equal(display.snapshots.wasDisconnected(), false);
  assert.equal(changeRequests().length, 1);

  display.clock.advance(15_000);
  await settled();
  assert.equal(network.requests.length, 4);
  network.requests[3].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  await settled();

  assert.deepEqual(form.shown, {
    ...savingAllowed, message: "This event has changed since you opened this form.", buttonReads: "Review current event",
    checksRequiredFields: false, showsCurrentEvent: false,
  });
  assert.deepEqual(form.fields, typed);
  assert.equal(display.snapshots.wasDisconnected(), false);
  assert.equal(changeRequests().length, 1);
  assert.equal(told(moments).some((instruction) => instruction === "hide" || instruction.startsWith("go to")), false);
});

// #56: the browser cancels a page's requests in flight when it starts to leave the page.
test("a change request cancelled as the form is about to leave shows no lost connection, is never sent again, and the form asks again 3 seconds later", async () => {
  const { display, page, change, form, snapshotRequests, changeRequests } = await savingForm();
  const shownWhileSending = form.shown;
  const asked = snapshotRequests().length;

  page.startLeaving();
  change.cancel();
  await settled();

  assert.deepEqual(form.shown, shownWhileSending);
  assert.deepEqual(form.fields, typed);
  assert.equal(display.snapshots.wasDisconnected(), false);

  // The browser did not leave after all: the next snapshot reply tells the household what became of the event.
  display.clock.advance(2_999);
  await settled();
  assert.equal(snapshotRequests().length, asked);
  display.clock.advance(1);
  await settled();
  assert.equal(snapshotRequests().length, asked + 1);
  assert.equal(changeRequests().length, 1);
});

// #59: the reply to a change the household pressed is about that very change, whenever it arrives.
test("a change applied after the browser said the form was about to leave still takes the display to the receipt", async () => {
  const { page, change, moments } = await savingForm();

  page.startLeaving();
  change.reply(200, changeReply({ outcome: "applied", location: "/wall/calendar?month=2027-07&saved=1" }));
  await settled();

  assert.deepEqual(told(moments).slice(-2), ["hide", "go to /wall/calendar?month=2027-07&saved=1"]);
});

test("a change refused after the browser said the form was about to leave, and did not leave, excuses nothing for longer than the page pressed for is waited for: the first request that fails 30 seconds after the press is a lost connection", async () => {
  const { display, page, change, form, snapshotRequests } = await savingForm();
  page.startLeaving();
  change.reply(400, changeReply({ outcome: "invalid", message: "The event must end after it starts." }));
  await settled();
  const asked = snapshotRequests().length;
  display.clock.advance(15_000);
  await settled();
  assert.equal(snapshotRequests().length, asked + 1);

  snapshotRequests()[asked].fail();
  await settled();
  assert.equal(display.snapshots.wasDisconnected(), false);
  display.clock.advance(15_000);
  await settled();
  snapshotRequests()[asked + 1].fail();
  await settled();

  assert.deepEqual(form.shown, { ...connectionLost, error: "The event must end after it starts." });
  assert.equal(display.snapshots.wasDisconnected(), true);
});

test("a refusal whose body is cancelled as the form is about to leave shows no lost connection", async () => {
  const { display, page, change, form } = await savingForm();
  const shownWhileSending = form.shown;

  page.startLeaving();
  change.startReply(400);
  await settled();
  change.cancel();
  await settled();

  assert.deepEqual(form.shown, shownWhileSending);
  assert.equal(display.snapshots.wasDisconnected(), false);
});

// #45 with #46: the line was set while the form could not be saved, so saving coming back is not what it waited for.
test("a refusal that arrives after the offline signal keeps its error line when saving comes back, until the next press", async () => {
  const { display, network, page, change, form, snapshotRequests } = await savingFormGoneOffline();
  change.reply(400, changeReply({ outcome: "invalid", message: "The event must end after it starts." }));
  await settled();
  assert.deepEqual(form.shown, { ...connectionLost, error: "The event must end after it starts." });

  display.clock.advance(3_000);
  await settled();
  const asked = snapshotRequests();
  asked[asked.length - 1].reply(200, snapshotReply({ eventState: "current" }, noon + 3_000));
  await settled();

  assert.deepEqual(form.shown, { ...savingAllowed, error: "The event must end after it starts." });
  assert.deepEqual(form.fields, typed);

  page.pressSubmit();
  await settled();
  assert.deepEqual(form.shown, savingAllowed);
  assert.equal(network.requests.length > 0, true);
});

test("a change sent as the connection drops is never sent again by the display", async () => {
  const { display, network, change, form, changeRequests } = await savingForm();

  change.fail();
  await settled();

  assert.deepEqual(form.shown, connectionLost);
  assert.deepEqual(form.fields, typed);
  assert.equal(display.snapshots.wasDisconnected(), true);
  assert.equal(changeRequests().length, 1);

  display.clock.advance(1_000);
  network.comeOnline();
  await settled();
  network.requests[3].reply(200, snapshotReply({ eventState: "current" }, noon + 1_000));
  await settled();

  assert.deepEqual(form.shown, savingAllowed);
  assert.equal(display.snapshots.wasDisconnected(), false);
  display.clock.advance(15_000);
  await settled();
  assert.equal(changeRequests().length, 1);
  assert.deepEqual(form.fields, typed);
});

test("a change with no reply after 4 seconds shows the connection as lost and is not sent again", async () => {
  const { display, form, changeRequests } = await savingForm();

  display.clock.advance(4_000);
  await settled();

  assert.deepEqual(form.shown, connectionLost);
  assert.deepEqual(form.fields, typed);
  display.clock.advance(60_000);
  await settled();
  assert.equal(changeRequests().length, 1);
});

test("when a change that reached the server was sent as the connection dropped, the household is asked to review before saving", async () => {
  const { display, network, change, form, changeRequests } = await savingForm();
  change.fail();
  await settled();

  display.clock.advance(1_000);
  network.comeOnline();
  await settled();
  network.requests[3].reply(200, snapshotReply({ eventState: "changed" }, noon + 1_000));
  await settled();

  assert.equal(form.shown?.buttonReads, "Review current event");
  assert.equal(form.shown.canSubmit, true);
  assert.equal(form.shown.message, "This event has changed since you opened this form.");
  assert.deepEqual(form.fields, typed);
  assert.equal(changeRequests().length, 1);
});

// --- After a save whose answer was lost: the change the form is told of next may be its own (#456) ---

/** The edit form of a single event and the form of one occurrence, with what each says of a change. */
const editForms = [
  {
    name: "a single event's edit form", open: () => connectedForm(), review: "Review current event",
    changed: "Another wall display changed this event.",
    error: "Another wall display changed this event. Review the current event before saving your changes.",
    changedAfterLostAnswer: "This event has changed since you opened this form.",
    errorAfterLostAnswer: "This event has changed since you opened this form. Review the current event before saving your changes.",
  },
  {
    name: "the form of one occurrence", open: () => connectedOccurrenceForm(), review: "Review current occurrence",
    changed: "Another wall display changed this occurrence or its series.",
    error: "Another wall display changed this series. Review the current occurrence before saving your changes.",
    changedAfterLostAnswer: "This occurrence or its series has changed since you opened this form.",
    errorAfterLostAnswer: "This series has changed since you opened this form. Review the current occurrence before saving your changes.",
  },
] as const;
type EditForm = typeof editForms[number];
type OpenedForm = Awaited<ReturnType<typeof connectedForm>>;

/** Everything the form says: its status line and its error line. */
const saidBy = ({ form }: OpenedForm) => `${form.shown?.message} ${form.shown?.error}`;
const lastRequest = ({ network }: OpenedForm) => network.requests[network.requests.length - 1];

/** Presses Save and lets the change be sent, which is then waiting for its answer. */
async function pressSave(opened: OpenedForm) {
  opened.page.pressSubmit();
  await settled();
  lastRequest(opened).reply(200, snapshotReply({ eventState: "current" }, opened.display.clock.now()));
  await settled();
  const change = lastRequest(opened);
  assert.equal(change.method, "POST");
  return change;
}

/** The server answers again and says this of the event. */
async function findServer(opened: OpenedForm, eventState: SnapshotEventState) {
  opened.display.clock.advance(1_000);
  opened.network.comeOnline();
  await settled();
  lastRequest(opened).reply(200, snapshotReply({ eventState }, opened.display.clock.now()));
  await settled();
  assert.equal(opened.form.shown?.canSubmit, true);
}

/** The app's stale reply at this revision, to a change or to a request for the current event. */
const staleReply = ({ error, errorAfterLostAnswer }: EditForm, revision: string) => changeReply({
  outcome: "stale", message: error, messageAfterLostAnswer: errorAfterLostAnswer, currentEventHtml: `<h2>Current</h2><p>${revision}</p>`, revision,
});

/** Another 15 seconds pass and the server says this of the event. */
async function nextReply(opened: OpenedForm, eventState: SnapshotEventState) {
  opened.display.clock.advance(15_000);
  await settled();
  lastRequest(opened).reply(200, snapshotReply({ eventState }, opened.display.clock.now()));
  await settled();
}

/** The browser's post of the form gets no answer, which has the page ask the server at once, and this is what it says. */
async function postUnanswered(opened: OpenedForm, eventState: SnapshotEventState) {
  opened.network.leavePostUnanswered();
  await settled();
  lastRequest(opened).reply(200, snapshotReply({ eventState }, opened.display.clock.now()));
  await settled();
}

/** Presses the review button, and has the request for the current event answered at this revision. */
async function review(opened: OpenedForm, form: EditForm, revision: string) {
  assert.equal(opened.form.shown?.buttonReads, form.review);
  opened.page.pressSubmit();
  await settled();
  assert.equal(lastRequest(opened).asksForJson, true);
  lastRequest(opened).reply(409, staleReply(form, revision));
  await settled();
  // The current event beside the draft as typed, and the button saves again.
  assert.deepEqual(opened.form.fields, typed);
  assert.equal(opened.form.currentEvent, `<h2>Current</h2><p>${revision}</p>`);
  assert.deepEqual([opened.form.shown?.showsCurrentEvent, opened.form.shown?.buttonReads, opened.form.shown?.message], [true, undefined, ""]);
}

for (const each of editForms) {
  const { name, open, error, changed, changedAfterLostAnswer, errorAfterLostAnswer } = each;
  test(`${name} that was refused as stale does not say that another wall display changed it when the server is lost and answers again and nothing has changed (#456)`, async () => {
    const opened = await open();
    (await pressSave(opened)).reply(409, staleReply(each, "revision-2"));
    await settled();
    assert.equal(opened.form.shown?.error, error);

    opened.network.goOffline();
    await settled();
    await findServer(opened, "current");
    assert.doesNotMatch(saidBy(opened), /Another wall display/);
  });

  test(`${name} whose save was stored and its answer lost says neither as the server answers again nor after the review that another wall display changed it (#456)`, async () => {
    const opened = await open();
    (await pressSave(opened)).fail();
    await settled();
    await findServer(opened, "changed");
    assert.doesNotMatch(saidBy(opened), /Another wall display/);

    opened.page.pressSubmit();
    await settled();
    lastRequest(opened).reply(409, staleReply(each, "revision-2"));
    await settled();
    assert.doesNotMatch(saidBy(opened), /Another wall display/);
  });

  test(`${name} whose save was stored and its answer lost says that it has changed since the form was opened, and the press after the review saves the draft with the new revision; a change after that is another wall display's again (#456)`, async () => {
    const opened = await open();
    (await pressSave(opened)).fail();
    await settled();
    await findServer(opened, "changed");
    assert.equal(opened.form.shown?.message, changedAfterLostAnswer);
    // It goes on saying so until the household has been shown the current event.
    await nextReply(opened, "changed");
    assert.equal(opened.form.shown?.message, changedAfterLostAnswer);
    await review(opened, each, "revision-2");
    assert.equal(opened.form.shown?.error, errorAfterLostAnswer);

    await nextReply(opened, "changed");
    assert.equal(opened.form.shown?.message, changed);
    await review(opened, each, "revision-3");
    assert.equal(opened.form.shown?.error, error);
    const save = await pressSave(opened);
    assert.equal(new URLSearchParams(save.form).get("revision"), "revision-3");
  });

  test(`${name} whose stale save was reviewed before the save whose answer was lost says that it has changed since the form was opened (#456)`, async () => {
    const opened = await open();
    (await pressSave(opened)).reply(409, staleReply(each, "revision-2"));
    await settled();
    assert.equal(opened.form.shown?.error, error);
    (await pressSave(opened)).fail();
    await settled();
    await findServer(opened, "changed");
    assert.equal(opened.form.shown?.message, changedAfterLostAnswer);
    await review(opened, each, "revision-3");
    assert.equal(opened.form.shown?.error, errorAfterLostAnswer);
  });

  for (const [status, body] of [[200, "<p>Not a change reply</p>"], [502, "<h1>Bad gateway</h1>"]] as const) {
    test(`${name} whose save was answered ${status} with something that is not a change reply says that it has changed since the form was opened, as the save may have been stored (#456)`, async () => {
      const opened = await open();
      (await pressSave(opened)).reply(status, body);
      await settled();
      assert.deepEqual(opened.form.shown, savingPaused);
      assert.deepEqual(opened.form.fields, typed);
      await nextReply(opened, "changed");
      assert.equal(opened.form.shown?.message, changedAfterLostAnswer);
      await review(opened, each, "revision-2");
      assert.equal(opened.form.shown?.error, errorAfterLostAnswer);
    });
  }

  test(`${name} whose later save the server answers says of a change after it that another wall display made it, also when the answer to an earlier save was lost (#456)`, async () => {
    for (const [status, answer] of [
      [400, { outcome: "invalid", message: "Enter a title." }], [503, { outcome: "paused", message: "The household is being updated." }],
    ] as const) {
      const opened = await open();
      (await pressSave(opened)).fail();
      await settled();
      await findServer(opened, "current");
      (await pressSave(opened)).reply(status, changeReply(answer));
      await settled();
      assert.equal(opened.form.shown?.error, answer.message);
      await nextReply(opened, "changed");
      assert.equal(opened.form.shown?.message, changed, answer.outcome);
    }
  });

  test(`${name} whose later save is refused as stale after the answer to an earlier one was lost does not say that another wall display changed it (#456)`, async () => {
    const opened = await open();
    (await pressSave(opened)).fail();
    await settled();
    await findServer(opened, "current");
    (await pressSave(opened)).reply(409, staleReply(each, "revision-2"));
    await settled();
    assert.equal(opened.form.shown?.error, errorAfterLostAnswer);
  });
}

test("the form that makes a single event repeat, whose save the browser sent and nobody heard the outcome of, does not say who made the change it is told of (#456)", async () => {
  const opened = openForm(wallDisplay(), "edit", {}, undefined, "series");
  await settled();
  lastRequest(opened).reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  opened.page.pressSubmit();
  await settled();
  lastRequest(opened).reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  assert.equal(opened.form.nativeSubmissions, 1);
  await postUnanswered(opened, "changed");
  // The save, had it been stored, has made the event a series.
  assert.equal(opened.form.shown?.message, unansweredSeriesPosts.save + " This series has changed since you opened this form.");
});

for (const each of editForms) {
  test(`${each.name} that shows the current event goes on showing it when a snapshot reply that was asked for before the review says that the event was changed, and the next press saves (#456)`, async () => {
    const opened = await each.open();
    (await pressSave(opened)).fail();
    await settled();
    await findServer(opened, "changed");
    opened.display.clock.advance(15_000);
    await settled();
    const late = lastRequest(opened);
    assert.match(late.url, /revision=revision-1/);
    await review(opened, each, "revision-2");
    const reviewed = opened.form.shown;
    assert.equal(reviewed?.error, each.errorAfterLostAnswer);

    late.reply(200, snapshotReply({ eventState: "changed" }, opened.display.clock.now()));
    await settled();
    assert.deepEqual(opened.form.shown, reviewed);
    assert.equal(new URLSearchParams((await pressSave(opened)).form).get("revision"), "revision-2");
  });

  test(`${each.name} that ignored a late snapshot reply says at the next one that another wall display changed the event since the review (#456)`, async () => {
    const opened = await each.open();
    await nextReply(opened, "changed");
    opened.display.clock.advance(15_000);
    await settled();
    const late = lastRequest(opened);
    await review(opened, each, "revision-2");
    late.reply(200, snapshotReply({ eventState: "changed" }, opened.display.clock.now()));
    await settled();
    assert.equal(opened.form.shown?.message, "");

    await nextReply(opened, "changed");
    assert.match(lastRequest(opened).url, /revision=revision-2/);
    assert.equal(opened.form.shown?.message, each.changed);
    await review(opened, each, "revision-3");
  });

  test(`${each.name} whose later save was refused as the calendar was read-only does not say who changed it after the lost answer to an earlier one, since that refusal says nothing of a change (#456)`, async () => {
    const opened = await each.open();
    (await pressSave(opened)).fail();
    await settled();
    await findServer(opened, "current");
    (await pressSave(opened)).reply(403, changeReply({ outcome: "not-permitted" }));
    await settled();
    lastRequest(opened).reply(200, snapshotReply({ eventState: "current", canEdit: false }, opened.display.clock.now()));
    await settled();
    assert.match(opened.form.shown?.message ?? "", /read-only/);
    await nextReply(opened, "changed");
    assert.equal(opened.form.shown?.message, each.changedAfterLostAnswer);
  });

  test(`${each.name} still follows what a late snapshot reply says of an event that is gone and of a calendar that is read-only (#456)`, async () => {
    for (const [about, message] of [[{ eventState: "missing" }, /no longer available\.$/], [{ eventState: "changed", canEdit: false }, /^Calendar is read-only\./]] as const) {
      const opened = await each.open();
      await nextReply(opened, "changed");
      opened.display.clock.advance(15_000);
      await settled();
      const late = lastRequest(opened);
      await review(opened, each, "revision-2");
      late.reply(200, snapshotReply(about, opened.display.clock.now()));
      await settled();
      assert.match(opened.form.shown?.message ?? "", message);
      assert.equal(opened.form.shown?.canSubmit, false);
    }
  });
}

test("a form about an entire series says that the series has changed since it was opened while the answer to its save has not come, and tells the browser's next save so; the review alone does not count as a save (#456)", async () => {
  const saved = await connectedSeriesForm();
  saved.page.pressSubmit();
  await settled();
  saved.network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  assert.deepEqual([saved.form.nativeSubmissions, saved.form.submittedAfterLostAnswer], [1, false]);
  // While its answer may still come, and once it is known that none came.
  await nextReply(saved, "changed");
  assert.equal(saved.form.shown?.message, waitingForAnswer + " This series has changed since you opened this form.");
  await postUnanswered(saved, "changed");
  assert.equal(saved.form.shown?.message, unansweredSeriesPosts.save + " This series has changed since you opened this form.");
  assert.equal(saved.form.shown.buttonReads, "Review current series");
  saved.page.pressSubmit();
  await settled();
  lastRequest(saved).reply(200, snapshotReply({ eventState: "changed" }, saved.display.clock.now()));
  await settled();
  assert.deepEqual([saved.form.nativeSubmissions, saved.form.submittedAfterLostAnswer], [2, true]);

  const reviewed = await connectedSeriesForm();
  await nextReply(reviewed, "changed");
  reviewed.page.pressSubmit();
  await settled();
  lastRequest(reviewed).reply(200, snapshotReply({ eventState: "changed" }, reviewed.display.clock.now()));
  await settled();
  assert.deepEqual([reviewed.form.nativeSubmissions, reviewed.form.submittedAfterLostAnswer], [1, false]);
  await postUnanswered(reviewed, "changed");
  assert.equal(reviewed.form.shown?.message, unansweredSeriesPosts.review + " Another wall display changed this series.");
});

// #46: the reply to a change is the server's answer about that change, and is acted on whenever it arrives.

/** An edit form whose change request is on its way when the browser reports that it went offline. */
async function savingFormGoneOffline() {
  const saving = await savingForm();
  saving.network.goOffline();
  return saving;
}

test("the offline signal with a change in flight at once shows the connection as lost and disables saving", async () => {
  const { display, form, moments, changeRequests } = await savingFormGoneOffline();

  // Nothing was awaited and no time has passed since the signal.
  assert.deepEqual(form.shown, connectionLost);
  assert.equal(form.shown.canSubmit, false);
  assert.equal(moments.at(-1)?.told, "show form");
  assert.equal(moments.at(-1)?.markedDisconnected, true);
  assert.equal(display.snapshots.wasDisconnected(), true);
  assert.equal(changeRequests().length, 1);
});

test("a change answered as applied after the offline signal sends the wall display to the address the server returned", async () => {
  const { display, change, moments, changeRequests } = await savingFormGoneOffline();

  change.reply(200, changeReply({ outcome: "applied", location: "/wall/calendar?month=2027-07&saved=1" }));
  await settled();

  assert.deepEqual(told(moments).slice(-2), ["hide", "go to /wall/calendar?month=2027-07&saved=1"]);
  assert.equal(changeRequests().length, 1);
  display.clock.advance(60_000);
  await settled();
  assert.equal(changeRequests().length, 1);
});

test("a change refused as invalid after the offline signal puts the server's message beside a form that still reads that the connection is lost", async () => {
  const { display, change, form, moments, changeRequests } = await savingFormGoneOffline();

  change.reply(400, changeReply({ outcome: "invalid", message: "The event must end after it starts." }));
  await settled();

  assert.deepEqual(form.shown, { ...connectionLost, error: "The event must end after it starts." });
  assert.deepEqual(form.fields, typed);
  assert.equal(display.snapshots.wasDisconnected(), true);
  assert.equal(told(moments).some((instruction) => instruction === "hide" || instruction.startsWith("go to")), false);
  assert.equal(changeRequests().length, 1);
  display.clock.advance(60_000);
  await settled();
  assert.equal(changeRequests().length, 1);
});

// Recorded as the code leaves it: the stale refusal shows the form with nothing in the way, so "connection lost" is
// gone and the button is enabled, while the display is still marked disconnected.
test("a change refused as stale after the offline signal shows the current event, the server's message and the new revision", async () => {
  const { display, change, form, moments, changeRequests } = await savingFormGoneOffline();

  change.reply(409, changeReply({
    outcome: "stale",
    message: "Another wall display changed this event. Review it, then save again.",
    currentEventHtml: "<h2>Dentist at 4 pm</h2>",
    revision: "revision-2",
  }));
  await settled();

  assert.deepEqual(form.shown, {
    message: "", canSubmit: true, awaitsServer: false, isSending: false, buttonReads: undefined, checksRequiredFields: true, offersReturn: false,
    showsDraft: true, showsCurrentEvent: true,
    error: "Another wall display changed this event. Review it, then save again.", fieldInError: undefined, subjectReplacedBy: "",
  });
  assert.equal(form.currentEvent, "<h2>Dentist at 4 pm</h2>");
  assert.equal(form.revision, "revision-2");
  assert.deepEqual(form.fields, typed);
  assert.equal(moments.at(-1)?.told, "show form");
  assert.equal(moments.at(-1)?.markedDisconnected, true);
  assert.equal(display.snapshots.wasDisconnected(), true);
  assert.equal(changeRequests().length, 1);
});

test("a change refused with 404 after the offline signal is followed at once by a snapshot request", async () => {
  const { network, change, form, changeRequests } = await savingFormGoneOffline();
  assert.equal(network.requests.length, 3);

  change.reply(404, changeReply({ outcome: "missing" }));
  await settled();

  assert.deepEqual(network.requests.slice(3).map((request) => [request.url, request.form, request.sentAt]), [
    [editSnapshot + "revision-1", undefined, noon],
  ]);
  assert.deepEqual(form.shown, connectionLost);
  assert.equal(changeRequests().length, 1);
});

test("a second press while the first is being confirmed asks nothing more", async () => {
  const { network, page, changeRequests } = await connectedForm();
  page.pressSubmit();
  await settled();

  page.pressSubmit();
  await settled();
  assert.equal(network.requests.length, 2);

  network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  page.pressSubmit();
  await settled();

  assert.equal(network.requests.length, 3);
  assert.equal(changeRequests().length, 1);
});

test("a periodic request that falls due during a save is put off until the save is over", async () => {
  const { display, network, page } = await connectedForm();
  display.clock.advance(14_000);
  page.pressSubmit();
  await settled();
  assert.equal(network.requests.length, 2);

  // The periodic request falls due while the save's snapshot is awaited.
  display.clock.advance(1_000);
  await settled();
  assert.equal(network.requests.length, 2);

  network.requests[1].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  await settled();
  assert.equal(network.requests.length, 3);

  // And again while the change is awaited.
  display.clock.advance(3_000);
  await settled();
  assert.equal(network.requests.length, 3);

  network.requests[2].reply(400, changeReply({ outcome: "invalid", message: "The event must end after it starts." }));
  await settled();
  assert.equal(network.requests.length, 3);

  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 3);
  display.clock.advance(1);
  await settled();
  assert.deepEqual(network.requests.map((request) => [request.sentAt, request.form === undefined]), [
    [noon, true],
    [noon + 14_000, true],
    [noon + 15_000, false],
    [noon + 21_000, true],
  ]);
});

test("the reply to a periodic request that was in flight when save was pressed changes nothing once the save's own reply is in", async () => {
  const { display, network, page, form, moments, changeRequests } = await connectedForm();
  display.clock.advance(15_000);
  await settled();
  assert.equal(network.requests.length, 2);

  page.pressSubmit();
  await settled();
  network.requests[2].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  await settled();
  assert.equal(changeRequests().length, 1);
  const keptBefore = display.snapshots.lastKept();
  const toldBefore = told(moments);

  network.requests[1].reply(200, snapshotReply({ canEdit: false, eventState: "missing" }, noon + 15_000));
  await settled();

  assert.deepEqual(form.shown, savingAllowed);
  assert.deepEqual(told(moments), toldBefore);
  assert.deepEqual(display.snapshots.lastKept(), keptBefore);
});

test("pressing save on an add form asks for one snapshot and then has the browser send the form exactly once", async () => {
  const { display, network, page, form, moments } = await connectedForm("add");

  page.pressSubmit();
  await settled();
  assert.deepEqual(network.requests.map((request) => request.url), ["/wall/snapshot?month=2027-06", "/wall/snapshot?month=2027-06"]);
  assert.equal(form.nativeSubmissions, 0);

  network.requests[1].reply(200, snapshotReply());
  await settled();

  assert.equal(form.nativeSubmissions, 1);
  assert.equal(moments.at(-1)?.told, "submit natively");
  assert.equal(moments.at(-1)?.requests, 2);
  assert.deepEqual(form.fields, typed);
  display.clock.advance(3_000);
  await settled();
  assert.equal(form.nativeSubmissions, 1);
  assert.equal(network.requests.every((request) => request.form === undefined), true);
});

test("an add form whose snapshot request fails on save is not sent, and its draft stays as typed", async () => {
  const { display, network, page, form } = await connectedForm("add");
  page.pressSubmit();
  await settled();

  network.requests[1].fail();
  await settled();
  display.clock.advance(60_000);
  await settled();

  assert.equal(form.nativeSubmissions, 0);
  assert.deepEqual(form.fields, typed);
  assert.equal(form.shown?.message, "Calendar connection lost. Saving is unavailable.");
  assert.equal(form.shown.canSubmit, false);
  assert.equal(network.requests.every((request) => request.form === undefined), true);
});

test("a form the browser has just shown, not from the back-forward cache, is left as it is", async () => {
  const { page, moments } = await connectedForm();

  page.show();
  page.changeVisibility();

  assert.deepEqual(told(moments), ["reveal", "show form"]);
});

// --- The occurrence form: one occurrence of a series, which event-7 is here ---

const occurrenceSnapshot = (revision: string) => editSnapshot + revision + "&occurrence=2027-06-17";
const occurrenceBody = (revision: string) => new URLSearchParams({
  month: "2027-06", revision, event: "event-7", occurrence: "2027-06-17", scope: "occurrence", ...typed,
}).toString();

/** An open occurrence form whose first snapshot request was answered: the occurrence is current and saving is allowed. */
async function connectedOccurrenceForm() {
  const opened = openForm(wallDisplay(), "edit", {}, "2027-06-17");
  await settled();
  opened.network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  return opened;
}

test("an open occurrence form sends occurrence with its snapshot request, on opening and with the revision it holds 15 seconds after each reply", async () => {
  const { display, network, form } = openForm(wallDisplay(), "edit", {}, "2027-06-17");
  await settled();

  assert.deepEqual(network.requests.map((request) => [request.url, request.sentAt, request.form]), [
    [occurrenceSnapshot("revision-1"), noon, undefined],
  ]);

  network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  assert.deepEqual(form.shown, savingAllowed);
  form.revision = "revision-2";
  display.clock.advance(15_000);
  await settled();

  assert.deepEqual(network.requests.map((request) => request.url), [occurrenceSnapshot("revision-1"), occurrenceSnapshot("revision-2")]);
});

test("an open occurrence form reacts to a reply saying the series changed, and to one saying the occurrence is missing, as the edit form of a single event does, in messages that name the occurrence and not the event", async () => {
  const changed = await connectedOccurrenceForm();
  const missing = await connectedOccurrenceForm();
  for (const { display } of [changed, missing]) display.clock.advance(15_000);
  await settled();

  // Another occurrence of the same series was changed: the series' one revision is no longer the form's.
  changed.network.requests[1].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  // This occurrence was cancelled.
  missing.network.requests[1].reply(200, snapshotReply({ eventState: "missing" }, noon + 15_000));
  await settled();

  assert.deepEqual(changed.form.shown, {
    ...savingAllowed, message: "Another wall display changed this occurrence or its series.", canSubmit: true,
    buttonReads: "Review current occurrence", checksRequiredFields: false, showsCurrentEvent: false,
  });
  assert.deepEqual(changed.form.fields, typed);
  assert.deepEqual(missing.form.shown, {
    ...savingAllowed, message: "Occurrence no longer available.", canSubmit: false, offersReturn: true,
    showsDraft: false, showsCurrentEvent: false,
  });
  assert.deepEqual(missing.changeRequests(), []);
  for (const { form } of [changed, missing]) assert.doesNotMatch(String(form.shown?.message) + form.shown?.buttonReads, /event/i);

  // The edit form of a single event keeps its wording.
  const single = [await connectedForm(), await connectedForm()];
  for (const { display } of single) display.clock.advance(15_000);
  await settled();
  single[0].network.requests[1].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  single[1].network.requests[1].reply(200, snapshotReply({ eventState: "missing" }, noon + 15_000));
  await settled();
  assert.deepEqual([single[0].form.shown?.message, single[0].form.shown?.buttonReads, single[1].form.shown?.message],
    ["Another wall display changed this event.", "Review current event", "Event no longer available."]);
});

test("the occurrence form is sent by fetch as the edit form of a single event is, its post carries scope and occurrence and no password, and after a stale refusal the form still shows the draft as typed", async () => {
  const { display, network, page, form, changeRequests } = await connectedOccurrenceForm();

  page.pressSubmit();
  await settled();
  assert.equal(network.requests[1].url, occurrenceSnapshot("revision-1"));
  network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
  await settled();

  // Sent by the display's script, once, to the form's address: the browser is not asked to send the form.
  assert.equal(form.nativeSubmissions, 0);
  assert.deepEqual(changeRequests().map((request) => [request.url, request.form, request.timeout]), [
    [editAddress, occurrenceBody("revision-1"), 4_000],
  ]);
  const posted = new URLSearchParams(changeRequests()[0].form);
  assert.equal(posted.has("password"), false);
  assert.equal(posted.get("scope"), "occurrence");
  assert.equal(posted.get("occurrence"), "2027-06-17");

  changeRequests()[0].reply(409, changeReply({
    outcome: "stale",
    message: "Another wall display changed this series. Review the current occurrence before saving your changes.",
    currentEventHtml: "<h2>Current occurrence</h2>",
    revision: "revision-2",
  }));
  await settled();

  // The stale path: the draft as typed and still shown, beside the occurrence as it is now and the server's message.
  assert.deepEqual(form.fields, typed);
  assert.deepEqual(form.shown, {
    ...savingAllowed, error: "Another wall display changed this series. Review the current occurrence before saving your changes.",
  });
  assert.equal(form.shown.showsDraft, true);
  assert.equal(form.currentEvent, "<h2>Current occurrence</h2>");
  assert.equal(changeRequests().length, 1);

  // The reviewed draft is then saved at the series' new revision, about the same occurrence.
  page.pressSubmit();
  await settled();
  assert.equal(network.requests[3].url, occurrenceSnapshot("revision-2"));
  network.requests[3].reply(200, snapshotReply({ eventState: "current" }, noon));
  await settled();
  assert.deepEqual(changeRequests().map((request) => request.form), [occurrenceBody("revision-1"), occurrenceBody("revision-2")]);
  assert.equal(display.snapshots.wasDisconnected(), false);
});

// --- The pages about an entire series: the series form and the review of the recurrence exceptions its edit leaves unmatched ---

// A page about an entire series says so in its snapshot request: it is told about the series, whatever has become
// of the occurrence it was reached from.
const seriesSnapshot = (revision: string) => occurrenceSnapshot(revision) + "&scope=series";

/** An open series form, reached from the occurrence of June 17, whose first snapshot request was answered. */
async function connectedSeriesForm() {
  const opened = openForm(wallDisplay(), "edit", {}, "2027-06-17", "series");
  opened.form.fields.password = "typed at the wall display";
  await settled();
  opened.network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  return opened;
}

test("a form whose scope is the entire series is sent by the browser as an ordinary form, after the server said the display may still make the change: the script sends no change itself, and of the form's fields it reads the revision alone, never the administrator password", async () => {
  const { display, network, page, form, moments, changeRequests, snapshotRequests } = await connectedSeriesForm();
  assert.deepEqual(form.shown, savingAllowed);

  page.pressSubmit();
  await settled();
  // First the snapshot request about the series, at the revision the form holds.
  assert.equal(form.nativeSubmissions, 0);
  assert.deepEqual(snapshotRequests().map((request) => request.url), [seriesSnapshot("revision-1"), seriesSnapshot("revision-1")]);
  network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
  await settled();

  assert.equal(form.nativeSubmissions, 1);
  assert.deepEqual(changeRequests(), []);
  assert.equal(told(moments).filter((instruction) => instruction !== "show form").at(-1), "submit natively");
  // Nothing the display sent, and nothing it keeps, carries what was typed into the password field.
  for (const request of network.requests) assert.doesNotMatch(request.url + String(request.form), /password|typed at the wall display/);
  assert.doesNotMatch(JSON.stringify([display.snapshots.lastKept(), ...display.storage.entries]), /typed at the wall display/);
  // Through two snapshot requests and the press, the one field the script read is the revision.
  assert.deepEqual(form.reads, ["revision", "revision"]);
  assert.equal(form.reads.includes("password"), false);
});

test("an open edit form reads its revision alone for each snapshot request, and every field only to send the change itself", async () => {
  const { display, network, page, form, changeRequests } = await connectedForm();
  display.clock.advance(15_000);
  await settled();
  network.requests[1].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  await settled();
  assert.deepEqual(form.reads, ["revision", "revision"]);

  page.pressSubmit();
  await settled();
  network.requests[2].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  await settled();

  assert.equal(changeRequests().length, 1);
  assert.deepEqual(form.reads, ["revision", "revision", "revision", "month", "revision", "event", "title", "notes"]);
});

test("an open series form reacts to a reply saying the series changed, and to one saying it is missing, in messages that name the series, and its review is fetched by the browser's own post", async () => {
  const changed = await connectedSeriesForm();
  const missing = await connectedSeriesForm();
  for (const { display } of [changed, missing]) display.clock.advance(15_000);
  await settled();

  changed.network.requests[1].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  missing.network.requests[1].reply(200, snapshotReply({ eventState: "missing" }, noon + 15_000));
  await settled();

  assert.deepEqual(changed.form.shown, {
    ...savingAllowed, message: "Another wall display changed this series.", canSubmit: true,
    buttonReads: "Review current series", checksRequiredFields: false, showsCurrentEvent: false,
  });
  assert.deepEqual(missing.form.shown, {
    ...savingAllowed, message: "Series no longer available.", canSubmit: false, offersReturn: true,
    showsDraft: false, showsCurrentEvent: false,
  });
  // "Review current series" has the browser post the form, which the server answers with the series as it is now.
  changed.page.pressSubmit();
  await settled();
  changed.network.requests[2].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  await settled();
  assert.equal(changed.form.nativeSubmissions, 1);
  assert.deepEqual(changed.changeRequests(), []);
  missing.page.pressSubmit();
  await settled();
  assert.equal(missing.form.nativeSubmissions, 0);
  assert.deepEqual(missing.changeRequests(), []);
});

test("an open series form asks about the entire series, not about the occurrence it was reached from, and when another wall display cancels that occurrence the form keeps its draft and offers the review", async () => {
  const { display, network, form, page } = await connectedSeriesForm();
  assert.equal(network.requests[0].url, "/wall/snapshot?month=2027-06&event=event-7&revision=revision-1&occurrence=2027-06-17&scope=series");
  display.clock.advance(15_000);
  await settled();
  assert.equal(network.requests[1].url, seriesSnapshot("revision-1"));

  // The occurrence of June 17 was cancelled elsewhere: the series changed, and it is still there.
  network.requests[1].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  await settled();

  assert.equal(form.shown?.showsDraft, true);
  assert.equal(form.shown?.message, "Another wall display changed this series.");
  assert.equal(form.shown?.buttonReads, "Review current series");
  assert.equal(form.shown?.offersReturn, false);
  assert.deepEqual(form.fields, { ...typed, password: "typed at the wall display" });
  assert.equal(page.revealed(), true);
  // An occurrence form goes on asking about its occurrence alone.
  const occurrenceForm = await connectedOccurrenceForm();
  assert.equal(occurrenceForm.network.requests[0].url, occurrenceSnapshot("revision-1"));
});

// The review page: the series form's address and scope, the drafted edit carried in hidden fields with the dates it
// listed, and the administrator password, which is asked for there.
const reviewed = {
  title: "Cello lesson", kind: "timed", startsAt: "2027-06-10T16:00", endsAt: "2027-06-10T17:00", timezone: "America/Chicago",
  repeats: "weekly", weekdays: "thursday", ends: "never", reviewed: "2027-06-14,2027-06-21", password: "typed on the review page",
};

/** An open review page, reached from the occurrence of June 17, whose first snapshot request was answered. */
async function connectedReviewPage() {
  const opened = openForm(wallDisplay(), "edit", {}, "2027-06-17", "series");
  for (const name of Object.keys(opened.form.fields)) delete opened.form.fields[name];
  Object.assign(opened.form.fields, reviewed);
  await settled();
  opened.network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  return opened;
}

test("the review page is sent by the browser as an ordinary form: through its snapshot requests, the press of its button and a review of the series as it is now, the script sends no change by fetch, and of the page's fields it reads the revision alone, never the administrator password", async () => {
  const saved = await connectedReviewPage();
  const changed = await connectedReviewPage();
  const lost = await connectedReviewPage();
  const readOnly = await connectedReviewPage();
  const all = [saved, changed, lost, readOnly];
  for (const { form } of all) assert.deepEqual(form.shown, savingAllowed);

  // A periodic request, and then the press of "Save series and remove these changes".
  for (const { display } of all) display.clock.advance(15_000);
  await settled();
  saved.network.requests[1].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  changed.network.requests[1].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  lost.network.requests[1].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  readOnly.network.requests[1].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  await settled();
  assert.equal(changed.form.shown?.buttonReads, "Review current series");
  for (const { form, page } of all) {
    assert.equal(form.nativeSubmissions, 0);
    page.pressSubmit();
  }
  await settled();
  for (const { form } of all) assert.equal(form.nativeSubmissions, 0);
  saved.network.requests[2].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
  changed.network.requests[2].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  lost.network.requests[2].fail();
  readOnly.network.requests[2].reply(200, snapshotReply({ eventState: "current", canEdit: false }, noon + 15_000));
  await settled();

  // The browser posts the page where the display may still make the change, and nothing is posted where it may not.
  assert.deepEqual(all.map(({ form }) => form.nativeSubmissions), [1, 1, 0, 0]);
  assert.equal(told(saved.moments).filter((instruction) => instruction !== "show form").at(-1), "submit natively");
  for (const { network, form, changeRequests, snapshotRequests, display } of all) {
    // Every request the script made is a snapshot request about the series: it sent no change, and no field of the page.
    assert.deepEqual(changeRequests(), []);
    assert.equal(snapshotRequests().length, 3);
    for (const request of network.requests) {
      assert.equal(request.url, seriesSnapshot("revision-1"));
      assert.equal(request.form, undefined);
      assert.doesNotMatch(request.url, /password|reviewed|typed on the review page|Cello/);
    }
    assert.deepEqual(form.reads, ["revision", "revision", "revision"]);
    assert.equal(form.shown?.showsDraft, true);
    assert.deepEqual(form.fields, reviewed);
    assert.doesNotMatch(JSON.stringify([display.snapshots.lastKept(), ...display.storage.entries]), /typed on the review page/);
  }
});

test("a series form is not sent while the calendar connection is lost or wall editing is off, and the draft stays as typed", async () => {
  const lost = await connectedSeriesForm();
  const readOnly = await connectedSeriesForm();

  lost.page.pressSubmit();
  readOnly.page.pressSubmit();
  await settled();
  lost.network.requests[1].fail();
  readOnly.network.requests[1].reply(200, snapshotReply({ eventState: "current", canEdit: false }));
  await settled();

  assert.equal(lost.form.shown?.message, "Calendar connection lost. Saving is unavailable.");
  assert.equal(readOnly.form.shown?.message, "Calendar is read-only. Saving is unavailable.");
  for (const { form, changeRequests } of [lost, readOnly]) {
    assert.equal(form.nativeSubmissions, 0);
    assert.deepEqual(changeRequests(), []);
    assert.equal(form.shown?.showsDraft, true);
    assert.deepEqual(form.fields, { ...typed, password: "typed at the wall display" });
  }
});

// --- A form about something else the server stores: it names no event and no month (#166) ---

const storedAddress = "/wall/stored/rename";
const storedDraft = { name: "Groceries for the holiday" };

/** Opens a form whose subject is something the server stores other than an event, with a draft already typed into it. */
function openStoredForm(display = wallDisplay()) {
  const network = inMemoryNetwork(display.clock);
  const moments: Moment[] = [];
  const page = inMemoryPage({ kind: "form", action: "Saving", subject: { about: "stored", name: "List" }, address: storedAddress }, (told) => moments.push({
    told,
    at: display.clock.now(),
    kept: display.snapshots.lastKept(),
    markedDisconnected: display.snapshots.wasDisconnected(),
    requests: network.requests.length,
    shown: page.form.shown,
    fields: { ...page.form.fields },
    currentEvent: page.form.currentEvent,
    revision: page.form.revision,
  }));
  Object.assign(page.form.fields, storedDraft);
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  const changeRequests = () => network.requests.filter((request) => request.form !== undefined);
  return { display, network, page, form: page.form, moments, changeRequests };
}

/** An open form about something stored whose first snapshot request was answered. */
async function connectedStoredForm() {
  const opened = openStoredForm();
  await settled();
  opened.network.requests[0].reply(200, snapshotReply());
  await settled();
  return opened;
}

const storedSavingAllowed: FormState = { ...savingAllowed };
const storedSavingPaused: FormState = {
  ...savingAllowed, message: "Server connection lost. Saving is paused.", canSubmit: false, awaitsServer: true, isSending: false,
  subjectReplacedBy: "Unavailable while disconnected",
};

test("a form that names no event and no month asks for a snapshot that names nothing, and saving is allowed once the server answers", async () => {
  const { network, form } = await connectedStoredForm();

  assert.deepEqual(network.requests.map((request) => [request.url, request.method]), [["/wall/snapshot", "GET"]]);
  assert.deepEqual(form.shown, storedSavingAllowed);
  assert.deepEqual(form.fields, storedDraft);
});

test("a form that names no event and no month keeps its draft and pauses saving at the moment the server is lost, and allows it again at the moment the server answers", async () => {
  const { display, network, page, form, moments } = await connectedStoredForm();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].fail();
  await settled();
  const lost = moments.at(-1);
  assert.equal(lost?.told, "show form");
  assert.equal(lost?.at, noon + 15_000);
  assert.deepEqual(lost?.fields, storedDraft);
  assert.deepEqual(lost?.shown, storedSavingPaused);

  // A press while saving is paused sends nothing, and the household goes on typing.
  page.pressSubmit();
  await settled();
  assert.equal(network.requests.length, 2);
  form.fields.name = "Groceries for the long weekend";
  const typedWhilePaused = { ...form.fields };

  display.clock.advance(3_000);
  await settled();
  assert.equal(network.requests.length, 3);
  // The calendar's permissions play no part in a form about something else the server stores.
  network.requests[2].reply(200, snapshotReply({ canEdit: false }));
  await settled();
  const restored = moments.at(-1);
  assert.equal(restored?.told, "show form");
  assert.equal(restored?.at, noon + 18_000);
  assert.deepEqual(restored?.fields, typedWhilePaused);
  assert.deepEqual(restored?.shown, storedSavingAllowed);
  assert.equal(network.requests[2].url, "/wall/snapshot");
});

test("a form that names no event and no month pauses saving at the offline signal, with its draft kept", async () => {
  const { network, moments } = await connectedStoredForm();

  network.goOffline();
  await settled();

  assert.equal(moments.at(-1)?.told, "show form");
  assert.deepEqual(moments.at(-1)?.fields, storedDraft);
  assert.deepEqual(moments.at(-1)?.shown, storedSavingPaused);
});

test("a form that names no event and no month is posted by the module, and when the server refuses it with status 409 the draft stays as typed and the refusal's message is shown", async () => {
  const { network, page, form, moments, changeRequests } = await connectedStoredForm();

  page.pressSubmit();
  await settled();
  assert.equal(network.requests[1].url, "/wall/snapshot");
  network.requests[1].reply(200, snapshotReply());
  await settled();
  assert.deepEqual(changeRequests().map((request) => [request.url, request.method, request.form, request.asksForJson]), [
    [storedAddress, "POST", new URLSearchParams({ revision: "revision-1", ...storedDraft }).toString(), true],
  ]);
  assert.equal(form.nativeSubmissions, 0);

  const message = "Another wall display changed this list. Your draft is kept.";
  changeRequests()[0].reply(409, changeReply({
    outcome: "stale", message, currentEventHtml: "<h2>Groceries</h2>", revision: "revision-2",
  }));
  await settled();

  const refused = moments.at(-1);
  assert.equal(refused?.told, "show form");
  assert.deepEqual(refused?.fields, storedDraft);
  assert.deepEqual(refused?.shown, { ...storedSavingAllowed, error: message });
  assert.equal(refused?.revision, "revision-2");
  assert.equal(refused?.currentEvent, "<h2>Groceries</h2>");
});

test("a form that names no event and no month, whose change is answered as missing, keeps its draft and says the thing it changes is no longer available", async () => {
  const { network, page, form, changeRequests } = await connectedStoredForm();

  page.pressSubmit();
  await settled();
  network.requests[1].reply(200, snapshotReply());
  await settled();
  changeRequests()[0].reply(404, changeReply({ outcome: "missing" }));
  await settled();

  assert.deepEqual(form.shown, { ...storedSavingAllowed, error: "List no longer available." });
  assert.deepEqual(form.fields, storedDraft);
  assert.equal(network.requests.length, 3);
});

test("a form that names no event and no month says the server, not the calendar server, is unavailable or did not accept the change", async () => {
  const { display, network, page, form, changeRequests } = await connectedStoredForm();
  display.clock.advance(15_000);
  await settled();
  network.requests[1].reply(500, "Internal error");
  await settled();
  assert.deepEqual(form.shown, {
    ...storedSavingAllowed, message: "The server is unavailable. Saving is paused.", canSubmit: false, awaitsServer: true, isSending: false, showsCurrentEvent: false,
  });

  display.clock.advance(3_000);
  await settled();
  network.requests[2].reply(200, snapshotReply());
  await settled();
  page.pressSubmit();
  await settled();
  network.requests[3].reply(200, snapshotReply());
  await settled();
  changeRequests()[0].reply(400, "Bad request");
  await settled();

  assert.deepEqual(form.shown, { ...storedSavingAllowed, error: "The server did not accept this change." });
  assert.deepEqual(form.fields, storedDraft);
});
