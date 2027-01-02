// The delete confirmation and the event details page on the wall display's connection module (#36), told through
// the in-memory adapters. The delete confirmation is the form view of #35 with another word and nothing to type.
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { snapshotStore, type KeptSnapshot } from "../src/browser/calendar-snapshot.ts";
import type { ChangeReply } from "../src/browser/change-reply.ts";
import type { SnapshotEventState } from "../src/browser/snapshot-reply.ts";
import { connectWallDisplay, type FormState } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);
const june = "<table><tr><td>Dentist</td></tr></table>";
const privateJune = "<table><tr><td>Private appointment</td></tr></table>";
const deleteAddress = "/wall/events/delete";
const eventSnapshot = "/wall/snapshot?month=2027-06&event=event-7&revision=";
const disconnectedJune = "go to /wall/calendar?disconnected=1&month=2027-06";
const monthViewOfJune = "go to /wall/calendar?month=2027-06";
const dentist = "<h2>Dentist</h2>";
const accessRequired = "<h1>Display access required</h1>";

/** What the server answers a snapshot request about event-7 with. */
function snapshotReply(about: { canEdit?: boolean; eventState?: SnapshotEventState } = {}, refreshedAt = noon) {
  return {
    version: 1, title: "June 2027", month: "2027-06", calendarHtml: june, refreshedAt, expiresAt: refreshedAt + day,
    revision: "calendar-1", canEdit: true, eventState: "current", ...about,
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
  /** What the delete confirmation showed just then. */
  shown: FormState | undefined;
};

/** A wall display with nothing kept, whose clock reads `now`. */
function wallDisplay(now = noon) {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(now);
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
  return { storage, clock, snapshots };
}

type Browser = { disconnectedPage?: "ready" | "installing" | "unsupported" };

/** Opens a page about event-7 on the display and records the moment of everything it is told. */
function openPage(display: ReturnType<typeof wallDisplay>, view: Parameters<typeof inMemoryPage>[0], browser: Browser) {
  const network = inMemoryNetwork(display.clock, browser);
  const moments: Moment[] = [];
  const page = inMemoryPage(view, (told) => moments.push({
    told,
    at: display.clock.now(),
    kept: display.snapshots.lastKept(),
    markedDisconnected: display.snapshots.wasDisconnected(),
    requests: network.requests.length,
    shown: page.form.shown,
  }));
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page });
  const snapshotRequests = () => network.requests.filter((request) => request.form === undefined);
  const deletionRequests = () => network.requests.filter((request) => request.form !== undefined);
  return { display, network, page, form: page.form, moments, snapshotRequests, deletionRequests };
}

const told = (moments: Moment[]) => moments.map((each) => each.told);

// --- The delete confirmation ---

/** Opens the delete confirmation of event-7, which the server rendered with the event shown for review. */
function openDeleteConfirmation(display = wallDisplay(), browser: Browser = {}) {
  const opened = openPage(display, {
    kind: "form", action: "Deleting", address: deleteAddress, subject: { about: "event", month: "2027-06", event: "event-7" },
  }, browser);
  opened.form.currentEvent = dentist;
  return opened;
}

/** An open delete confirmation whose first snapshot request was answered: the event is current and deleting is allowed. */
async function connectedDeleteConfirmation() {
  const opened = openDeleteConfirmation();
  await settled();
  opened.network.requests[0].reply(200, snapshotReply());
  await settled();
  return opened;
}

/** A connected delete confirmation whose next snapshot request, 15 seconds on, is waiting for its answer. */
async function askingDeleteConfirmation() {
  const opened = await connectedDeleteConfirmation();
  opened.display.clock.advance(15_000);
  await settled();
  return { ...opened, asked: opened.network.requests[1] };
}

/** A connected delete confirmation on which delete was pressed and allowed: the deletion request is waiting for its answer. */
async function deletingConfirmation() {
  const opened = await connectedDeleteConfirmation();
  opened.page.pressSubmit();
  await settled();
  opened.network.requests[1].reply(200, snapshotReply());
  await settled();
  return { ...opened, deletion: opened.network.requests[2] };
}

const deletionOf = (revision: string) => "month=2027-06&revision=" + revision + "&event=event-7";

/** A delete confirmation with nothing in the way: the reviewed event shown, the button enabled and reading "Delete event". */
const deletingAllowed: FormState = {
  message: "", canSubmit: true, awaitsServer: false, isSending: false, buttonReads: undefined, checksRequiredFields: true, offersReturn: false,
  showsDraft: true, showsCurrentEvent: true, error: "", fieldInError: undefined, subjectReplacedBy: "",
};
const connectionLost: FormState = {
  ...deletingAllowed, message: "Calendar connection lost. Deleting is unavailable.", canSubmit: false, awaitsServer: true, isSending: false, showsCurrentEvent: false,
};
const eventGone: FormState = {
  ...deletingAllowed, message: "Event no longer available.", canSubmit: false, offersReturn: true,
  showsDraft: false, showsCurrentEvent: false,
};

test("a delete confirmation opened after a disconnection is revealed only once the old snapshot and the disconnected mark are gone", async () => {
  const display = wallDisplay(noon - 60_000);
  await display.snapshots.keep({ ...snapshotReply(), calendarHtml: privateJune }, noon - 60_000);
  display.snapshots.markDisconnected();
  display.clock.advance(60_000);

  const { moments } = openDeleteConfirmation(display);
  await settled();

  assert.equal(moments[0].told, "reveal");
  assert.equal(moments[0].kept, undefined);
  assert.equal(moments[0].markedDisconnected, false);
});

test("a delete confirmation asks about the event and the revision it shows for review, on opening and 15 seconds after each reply", async () => {
  const { display, network } = openDeleteConfirmation();
  await settled();
  network.requests[0].reply(200, snapshotReply());
  await settled();
  display.clock.advance(15_000);
  await settled();

  assert.deepEqual(network.requests.map((request) => [request.url, request.sentAt, request.form]), [
    [eventSnapshot + "revision-1", noon, undefined],
    [eventSnapshot + "revision-1", noon + 15_000, undefined],
  ]);
});

for (const [loss, lose, lostAt] of [
  ["its snapshot request fails", (opened: Awaited<ReturnType<typeof askingDeleteConfirmation>>) => opened.asked.fail(), noon + 15_000],
  ["its snapshot request has no reply after 4 seconds", (opened: Awaited<ReturnType<typeof askingDeleteConfirmation>>) => opened.display.clock.advance(4_000), noon + 19_000],
] as const) {
  test(`when ${loss}, the delete confirmation at that moment says the connection is lost, disables deleting and hides the reviewed event`, async () => {
    const opened = await askingDeleteConfirmation();
    const { display, network, form, moments } = opened;
    assert.deepEqual(form.shown, deletingAllowed);

    lose(opened);
    await settled();

    assert.deepEqual(told(moments), ["reveal", "show form", "show form"]);
    assert.deepEqual(moments[2].shown, connectionLost);
    assert.equal(moments[2].at, lostAt);
    assert.equal(moments[2].markedDisconnected, true);

    // It asks again 3 seconds later, and only the server saying the event is current brings the event back.
    display.clock.advance(3_000);
    await settled();
    assert.equal(network.requests.length, 3);
    assert.deepEqual(form.shown, connectionLost);
    network.requests[2].reply(200, snapshotReply({}, lostAt + 3_000));
    await settled();

    assert.deepEqual(form.shown, deletingAllowed);
    assert.equal(display.snapshots.wasDisconnected(), false);
  });
}

test("the offline signal at once disables deleting and hides the reviewed event, a late reply changes nothing, and a reply after the online signal shows the event again", async () => {
  const { display, network, form, asked, moments } = await askingDeleteConfirmation();

  network.goOffline();

  // Nothing was awaited and no time has passed since the signal.
  assert.deepEqual(form.shown, connectionLost);
  assert.equal(display.snapshots.wasDisconnected(), true);
  assert.equal(moments[2].at, noon + 15_000);

  asked.reply(200, snapshotReply({}, noon + 15_000));
  await settled();
  assert.deepEqual(form.shown, connectionLost);
  assert.deepEqual(told(moments), ["reveal", "show form", "show form"]);

  display.clock.advance(1_000);
  network.comeOnline();
  await settled();
  assert.equal(network.requests.length, 3);
  assert.deepEqual(form.shown, connectionLost);
  network.requests[2].reply(200, snapshotReply({}, noon + 16_000));
  await settled();

  assert.deepEqual(form.shown, deletingAllowed);
});

test("a server error reply pauses deleting and hides the reviewed event, without marking the display disconnected", async () => {
  const { display, form, asked, moments } = await askingDeleteConfirmation();

  asked.reply(503);
  await settled();

  assert.deepEqual(told(moments), ["reveal", "show form", "show form"]);
  assert.deepEqual(moments[2].shown, {
    ...deletingAllowed, message: "The calendar server is unavailable. Deleting is paused.", canSubmit: false, awaitsServer: true, isSending: false, showsCurrentEvent: false,
  });
  assert.equal(moments[2].markedDisconnected, false);
  assert.equal(form.shown, moments[2].shown);
  assert.equal(display.snapshots.wasDisconnected(), false);
});

const unreadable = "<html>not a snapshot</html>";
const deletingPaused: FormState = {
  ...deletingAllowed, message: "The calendar server is unavailable. Deleting is paused.", canSubmit: false, awaitsServer: true, isSending: false, showsCurrentEvent: false,
};

test("a snapshot reply that cannot be read as JSON pauses deleting as a server error does, and the confirmation asks again 3 seconds later", async () => {
  const { display, network, form, asked, moments } = await askingDeleteConfirmation();

  asked.reply(200, unreadable);
  await settled();

  assert.deepEqual(told(moments), ["reveal", "show form", "show form"]);
  assert.deepEqual(moments[2].shown, deletingPaused);
  assert.equal(moments[2].markedDisconnected, false);
  assert.equal(form.shown, moments[2].shown);
  assert.equal(display.snapshots.wasDisconnected(), false);

  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 2);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 3);
  assert.equal(network.requests[2].sentAt, noon + 18_000);

  network.requests[2].reply(200, snapshotReply({}, noon + 18_000));
  await settled();

  assert.deepEqual(form.shown, deletingAllowed);
  assert.equal(display.snapshots.wasDisconnected(), false);
});

test("a reply saying wall editing is off makes the delete confirmation read-only with deleting disabled", async () => {
  const { form, asked } = await askingDeleteConfirmation();

  asked.reply(200, snapshotReply({ canEdit: false }, noon + 15_000));
  await settled();

  assert.deepEqual(form.shown, { ...deletingAllowed, message: "Calendar is read-only. Deleting is unavailable.", canSubmit: false });
});

test("a reply saying another wall display changed the event hides the reviewed event and offers a review in place of deleting", async () => {
  const { form, asked } = await askingDeleteConfirmation();

  asked.reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  await settled();

  assert.deepEqual(form.shown, {
    ...deletingAllowed, message: "Another wall display changed this event.", canSubmit: true,
    buttonReads: "Review current event", checksRequiredFields: false, showsCurrentEvent: false,
  });
});

test("pressing \"Review current event\" on a delete confirmation makes exactly one request, a GET, and posts nothing; at the moment its reply is applied the confirmation shows the current event and the server's message, and the press after it sends the deletion with the revision the current-event reply carried (#105)", async () => {
  const { display, network, page, form, asked, moments, deletionRequests } = await askingDeleteConfirmation();
  asked.reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  await settled();
  assert.equal(form.shown?.buttonReads, "Review current event");

  // The press makes one request, the request for the current event: a GET to the confirmation's own address that asks for JSON.
  // No snapshot is asked for first, and no deletion is sent.
  page.pressSubmit();
  await settled();
  assert.deepEqual(network.requests.slice(2).map(({ url, method, asksForJson, form: posted, timeout }) => [url, method, asksForJson, posted, timeout]),
    [[deleteAddress, "GET", true, undefined, 4_000]]);
  const toldBefore = moments.length;
  network.requests[2].reply(409, changeReply({
    outcome: "stale",
    message: "Another wall display changed this event. Review it before deleting.",
    currentEventHtml: "<h2>Dentist at 4 pm</h2>",
    revision: "revision-2",
  }));
  await settled();

  // At the moment the current-event reply is applied: the event as it is now, the server's message, and the button back
  // to "Delete event". That one GET is all that was sent, and nothing was posted.
  assert.deepEqual(told(moments).slice(toldBefore), ["put current", "show form"]);
  const applied = moments[toldBefore + 1];
  assert.deepEqual(applied.shown, { ...deletingAllowed, error: "Another wall display changed this event. Review it before deleting." });
  assert.equal(applied.requests, 3);
  assert.deepEqual(network.requests.map((request) => request.method), ["GET", "GET", "GET"]);
  assert.deepEqual(deletionRequests(), []);
  assert.equal(form.currentEvent, "<h2>Dentist at 4 pm</h2>");
  assert.equal(form.revision, "revision-2");
  assert.equal(form.nativeSubmissions, 0);

  // The press after the current event is shown sends the deletion, with the revision the current-event reply carried.
  page.pressSubmit();
  await settled();
  assert.equal(network.requests[3].url, eventSnapshot + "revision-2");
  network.requests[3].reply(200, snapshotReply({}, noon + 15_000));
  await settled();

  assert.deepEqual(deletionRequests().map((request) => [request.url, request.method, request.form]), [[deleteAddress, "POST", deletionOf("revision-2")]]);
  assert.equal(display.snapshots.wasDisconnected(), false);
});

test("pressing \"Review current occurrence\" on an occurrence cancellation asks its own address for the occurrence as it is now and sends no cancellation", async () => {
  const opened = openPage(wallDisplay(), {
    kind: "form", action: "Deleting", address: deleteAddress, subject: { about: "event", month: "2027-06", event: "event-7", occurrence: "2027-06-17", scope: "occurrence" },
  }, {});
  const { network, page, form, deletionRequests } = opened;
  await settled();
  network.requests[0].reply(200, snapshotReply({ eventState: "changed" }));
  await settled();
  assert.equal(form.shown?.buttonReads, "Review current occurrence");

  page.pressSubmit();
  await settled();
  assert.deepEqual(network.requests.slice(1).map(({ url, method, asksForJson }) => [url, method, asksForJson]), [[deleteAddress, "GET", true]]);
  const message = "Another wall display changed this series. Review the current occurrence before confirming deletion.";
  network.requests[1].reply(409, changeReply({ outcome: "stale", message, currentEventHtml: "<h2>Piano lesson</h2>", revision: "revision-2" }));
  await settled();

  assert.deepEqual(form.shown, { ...deletingAllowed, error: message });
  assert.equal(form.currentEvent, "<h2>Piano lesson</h2>");
  assert.equal(form.revision, "revision-2");
  assert.deepEqual(deletionRequests(), []);
});

for (const { name, about, changed, stale, gone } of [
  {
    name: "a delete confirmation", about: {}, changed: "Another wall display changed this event.",
    stale: "Another wall display changed this event. Review the current event before confirming deletion.", gone: "Event no longer available.",
  },
  {
    name: "an occurrence cancellation", about: { occurrence: "2027-06-17", scope: "occurrence" }, changed: "Another wall display changed this occurrence or its series.",
    stale: "Another wall display changed this series. Review the current occurrence before confirming deletion.", gone: "Occurrence no longer available.",
  },
]) {
  /**
   * The confirmation after a review, which shows the event at revision 2, with the reply to a snapshot request from before
   * the review, at revision 1, still to come. `answer` answers the last request as the server does whose event is at the
   * revision given: a deletion at any other is refused and deletes nothing.
   */
  async function reviewedWithLateReply() {
    const { display, network, page, form, deletionRequests } = openPage(wallDisplay(), {
      kind: "form", action: "Deleting", address: deleteAddress, subject: { about: "event", month: "2027-06", event: "event-7", ...about },
    }, {});
    let deletions = 0;
    const last = () => network.requests[network.requests.length - 1];
    async function answer(stored: string) {
      const request = last();
      const asked = new URL(request.url, "https://wall.test").searchParams.get("revision");
      if (request.method === "GET" && !request.asksForJson) {
        request.reply(200, snapshotReply({ eventState: asked === stored ? "current" : "changed" }, display.clock.now()));
      } else if (request.form !== undefined && new URLSearchParams(request.form).get("revision") === stored) {
        deletions++;
        request.reply(200, changeReply({ outcome: "applied", location: "/wall/calendar?month=2027-06&deleted=1" }));
      } else request.reply(409, changeReply({ outcome: "stale", message: stale, currentEventHtml: `<h2>${stored}</h2>`, revision: stored }));
      await settled();
    }
    const wait = async () => {
      display.clock.advance(15_000);
      await settled();
    };
    const press = async () => {
      page.pressSubmit();
      await settled();
    };
    await settled();
    await answer("revision-1");
    await wait();
    await answer("revision-2");
    assert.equal(form.shown?.message, changed);
    await wait();
    const late = last();
    assert.match(late.url, /revision=revision-1/);
    await press();
    await answer("revision-2");
    assert.deepEqual([form.shown, form.currentEvent], [{ ...deletingAllowed, error: stale }, "<h2>revision-2</h2>"]);
    return {
      form, answer, wait, press, deletionRequests, deletions: () => deletions,
      async answerLate(eventState: SnapshotEventState) {
        late.reply(200, snapshotReply({ eventState }, display.clock.now()));
        await settled();
      },
    };
  }

  test(`${name} that was reviewed goes on showing the event when a snapshot reply that was asked for before the review says that it was changed, and the next press deletes it (#456)`, async () => {
    const { form, answer, press, answerLate, deletions } = await reviewedWithLateReply();
    await answerLate("changed");
    assert.deepEqual([form.shown, form.currentEvent], [{ ...deletingAllowed, error: stale }, "<h2>revision-2</h2>"]);
    await press();
    await answer("revision-2");
    await answer("revision-2");
    assert.equal(deletions(), 1);
  });

  test(`${name} that ignored a late snapshot reply deletes nothing that another wall display changed after the review, and shows that change for review (#456)`, async () => {
    // The change is met by a press before the next snapshot request, and then by that request.
    const { form, answer, wait, press, answerLate, deletions, deletionRequests } = await reviewedWithLateReply();
    await answerLate("changed");
    await press();
    await answer("revision-3");
    await answer("revision-3");
    assert.deepEqual(deletionRequests().map((request) => new URLSearchParams(request.form).get("revision")), ["revision-2"]);
    assert.equal(deletions(), 0);
    assert.deepEqual([form.shown, form.currentEvent], [{ ...deletingAllowed, error: stale }, "<h2>revision-3</h2>"]);

    await wait();
    await answer("revision-4");
    assert.deepEqual([form.shown?.message, form.shown?.showsCurrentEvent], [changed, false]);
    await press();
    await answer("revision-4");
    assert.equal(form.currentEvent, "<h2>revision-4</h2>");
    assert.equal(deletions(), 0);
  });

  test(`${name} that was reviewed cannot be pressed once a late snapshot reply says that the event is gone (#456)`, async () => {
    const { form, press, answerLate, deletionRequests } = await reviewedWithLateReply();
    await answerLate("missing");
    assert.deepEqual([form.shown?.message, form.shown?.canSubmit, form.shown?.showsCurrentEvent], [gone, false, false]);
    await press();
    assert.deepEqual(deletionRequests(), []);
  });
}

test("a reply saying the event is gone disables deleting, hides the reviewed event and offers the way back to the calendar", async () => {
  const { page, network, form, asked, deletionRequests } = await askingDeleteConfirmation();

  asked.reply(200, snapshotReply({ eventState: "missing" }, noon + 15_000));
  await settled();

  assert.deepEqual(form.shown, eventGone);

  page.pressSubmit();
  await settled();
  assert.equal(network.requests.length, 2);
  assert.deepEqual(deletionRequests(), []);
});

test("a reply saying event details are no longer shown to wall displays sends the delete confirmation's display to the month view of its month", async () => {
  const { asked, moments, deletionRequests } = await askingDeleteConfirmation();

  asked.reply(200, snapshotReply({ eventState: "restricted" }, noon + 15_000));
  await settled();

  assert.deepEqual(told(moments), ["reveal", "show form", "hide", monthViewOfJune]);
  assert.deepEqual(deletionRequests(), []);
});

test("pressing delete asks for one snapshot, and the deletion is sent only once that reply allows it, with the revision shown for review", async () => {
  const { network, page, snapshotRequests, deletionRequests } = await connectedDeleteConfirmation();

  page.pressSubmit();
  await settled();

  assert.equal(snapshotRequests().length, 2);
  assert.equal(network.requests[1].url, eventSnapshot + "revision-1");
  assert.deepEqual(deletionRequests(), []);

  network.requests[1].reply(200, snapshotReply());
  await settled();

  assert.equal(snapshotRequests().length, 2);
  assert.deepEqual(deletionRequests().map((request) => [request.url, request.form, request.timeout]), [
    [deleteAddress, deletionOf("revision-1"), 4_000],
  ]);
});

for (const [refusal, answer, shows] of [
  ["says wall editing is off", (asked: { reply(status: number, body?: unknown): void }) => asked.reply(200, snapshotReply({ canEdit: false })), "Calendar is read-only. Deleting is unavailable."],
  ["says another wall display changed the event and wall editing is off", (asked: { reply(status: number, body?: unknown): void }) => asked.reply(200, snapshotReply({ canEdit: false, eventState: "changed" })), "Calendar is read-only. Deleting is unavailable."],
  ["says the event is gone", (asked: { reply(status: number, body?: unknown): void }) => asked.reply(200, snapshotReply({ eventState: "missing" })), "Event no longer available."],
  ["is a server error", (asked: { reply(status: number, body?: unknown): void }) => asked.reply(503), "The calendar server is unavailable. Deleting is paused."],
  ["never comes because the request fails", (asked: { fail(): void }) => asked.fail(), "Calendar connection lost. Deleting is unavailable."],
] as const) {
  test(`a press of delete whose snapshot reply ${refusal} sends no deletion`, async () => {
    const { display, network, page, form, deletionRequests } = await connectedDeleteConfirmation();
    page.pressSubmit();
    await settled();

    answer(network.requests[1]);
    await settled();

    assert.deepEqual(deletionRequests(), []);
    assert.equal(form.shown?.message, shows);
    assert.equal(form.shown.canSubmit, false);
    display.clock.advance(60_000);
    await settled();
    assert.deepEqual(deletionRequests(), []);
  });
}

test("an applied deletion sends the display to the address the server returned", async () => {
  const { display, network, deletion, moments, deletionRequests } = await deletingConfirmation();

  deletion.reply(200, changeReply({ outcome: "applied", location: "/wall/calendar?month=2027-06&deleted=1" }));
  await settled();

  assert.deepEqual(told(moments).slice(3), ["hide", "go to /wall/calendar?month=2027-06&deleted=1"]);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 3);
  assert.equal(deletionRequests().length, 1);
});

test("a deletion answered 200 with a body that cannot be read as JSON pauses deleting, and the next snapshot reply says the event is gone", async () => {
  const { display, network, deletion, form, moments, deletionRequests } = await deletingConfirmation();

  deletion.reply(200, unreadable);
  await settled();

  assert.deepEqual(told(moments).slice(3), ["show form"]);
  assert.deepEqual(moments[3].shown, deletingPaused);
  assert.equal(moments[3].markedDisconnected, false);
  assert.equal(form.shown, moments[3].shown);
  assert.equal(display.snapshots.wasDisconnected(), false);
  assert.equal(deletionRequests().length, 1);

  display.clock.advance(15_000);
  await settled();
  assert.equal(network.requests.length, 4);
  network.requests[3].reply(200, snapshotReply({ eventState: "missing" }, noon + 15_000));
  await settled();

  assert.deepEqual(form.shown, eventGone);
  assert.equal(display.snapshots.wasDisconnected(), false);
  assert.equal(deletionRequests().length, 1);
});

const cannotDeleteNow = "This event cannot be deleted right now.";

/** A delete confirmation whose deletion the server has just refused: deleting is enabled and the error line carries the message. */
async function refusedDeletion() {
  const deleting = await deletingConfirmation();
  deleting.deletion.reply(400, changeReply({ outcome: "invalid", message: cannotDeleteNow }));
  await settled();
  assert.deepEqual(deleting.form.shown, { ...deletingAllowed, error: cannotDeleteNow });
  return deleting;
}

test("the next press of delete empties a refused deletion's message as its snapshot request goes out", async () => {
  const { network, page, form, snapshotRequests } = await refusedDeletion();

  page.pressSubmit();

  // Nothing was awaited: the snapshot request for this press has gone out and is not answered.
  assert.equal(snapshotRequests().length, 3);
  assert.equal(network.requests.length, 4);
  assert.deepEqual(form.shown, deletingAllowed);
});

test("a refused deletion's message stays while the connection is lost and is emptied by the reply that allows deleting again", async () => {
  const { display, network, form } = await refusedDeletion();
  display.clock.advance(15_000);
  await settled();

  network.requests[3].fail();
  await settled();

  assert.deepEqual(form.shown, { ...connectionLost, error: cannotDeleteNow });

  display.clock.advance(3_000);
  await settled();
  network.requests[4].reply(200, snapshotReply({}, noon + 18_000));
  await settled();

  assert.deepEqual(form.shown, deletingAllowed);
});

// #46: the reply to a deletion is acted on whenever it arrives, also after the offline signal.
test("a deletion answered as applied after the offline signal sends the wall display to the address the server returned", async () => {
  const { display, network, deletion, form, moments, deletionRequests } = await deletingConfirmation();

  network.goOffline();

  // Nothing was awaited and no time has passed since the signal.
  assert.deepEqual(form.shown, connectionLost);
  assert.equal(moments.at(-1)?.told, "show form");
  assert.equal(moments.at(-1)?.markedDisconnected, true);

  deletion.reply(200, changeReply({ outcome: "applied", location: "/wall/calendar?month=2027-06&deleted=1" }));
  await settled();

  assert.deepEqual(told(moments).slice(-2), ["hide", "go to /wall/calendar?month=2027-06&deleted=1"]);
  assert.equal(deletionRequests().length, 1);
  display.clock.advance(60_000);
  await settled();
  assert.equal(deletionRequests().length, 1);
});

test("a deletion sent as the connection drops shows the connection as lost and is never sent again by the display", async () => {
  const { display, network, deletion, form, moments, deletionRequests } = await deletingConfirmation();

  deletion.fail();
  await settled();

  assert.deepEqual(form.shown, connectionLost);
  assert.equal(moments.at(-1)?.told, "show form");
  assert.equal(moments.at(-1)?.markedDisconnected, true);
  assert.equal(deletionRequests().length, 1);

  display.clock.advance(1_000);
  network.comeOnline();
  await settled();
  network.requests[3].reply(200, snapshotReply({}, noon + 1_000));
  await settled();

  // The deletion did not reach the server: the event is still there, and deleting it is the household's to press again.
  assert.deepEqual(form.shown, deletingAllowed);
  assert.equal(deletionRequests().length, 1);
  display.clock.advance(60_000);
  await settled();
  assert.equal(deletionRequests().length, 1);
});

test("when a deletion that reached the server was sent as the connection dropped, the confirmation reads that the event is no longer available", async () => {
  const { display, network, deletion, form, deletionRequests } = await deletingConfirmation();
  deletion.fail();
  await settled();
  assert.equal(deletionRequests().length, 1);

  display.clock.advance(1_000);
  network.comeOnline();
  await settled();
  network.requests[3].reply(200, snapshotReply({ eventState: "missing" }, noon + 1_000));
  await settled();

  assert.deepEqual(form.shown, eventGone);
  assert.equal(deletionRequests().length, 1);
});

test("a deletion that was stored and answered with a server error by something in front of the server pauses deleting, does not say that it was refused, and the next reply says that the event is gone (#456)", async () => {
  for (const status of [500, 502, 504]) {
    const { display, network, deletion, form, deletionRequests } = await deletingConfirmation();
    deletion.reply(status, "<h1>Bad gateway</h1>");
    await settled();
    assert.deepEqual(form.shown, { ...deletingAllowed, message: "The calendar server is unavailable. Deleting is paused.", canSubmit: false, awaitsServer: true, showsCurrentEvent: false });

    display.clock.advance(15_000);
    await settled();
    network.requests[3].reply(200, snapshotReply({ eventState: "missing" }, noon + 15_000));
    await settled();
    assert.deepEqual(form.shown, eventGone);
    assert.equal(deletionRequests().length, 1);
  }
});

test("a deletion with no reply after 4 seconds shows the connection as lost and is not sent again", async () => {
  const { display, form, deletionRequests } = await deletingConfirmation();

  display.clock.advance(4_000);
  await settled();

  assert.deepEqual(form.shown, connectionLost);
  display.clock.advance(60_000);
  await settled();
  assert.equal(deletionRequests().length, 1);
});

test("a reply saying the pairing is revoked clears the snapshot before the open delete confirmation's display is sent to pairing", async () => {
  const { display, network, asked, moments, deletionRequests } = await askingDeleteConfirmation();
  assert.equal(display.snapshots.lastKept()?.calendarHtml, june);

  asked.reply(403, accessRequired);
  await settled();

  assert.deepEqual(told(moments), ["reveal", "show form", "hide", "go to /wall"]);
  assert.equal(moments[3].kept, undefined);
  assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Dentist/);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 2);
  assert.deepEqual(deletionRequests(), []);
});

test("pressing delete on a wall display whose pairing was revoked clears the snapshot, sends it to pairing and deletes nothing", async () => {
  const { display, network, page, moments, deletionRequests } = await connectedDeleteConfirmation();
  page.pressSubmit();
  await settled();

  network.requests[1].reply(403, accessRequired);
  await settled();

  assert.deepEqual(told(moments), ["reveal", "show form", "hide", "go to /wall"]);
  assert.equal(moments[3].kept, undefined);
  assert.deepEqual(deletionRequests(), []);
  assert.equal(display.clock.waiting(), 0);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 2);
});

test("in a browser that can never open the disconnected calendar page a delete confirmation is shown, never asks, and is sent by the browser", async () => {
  const { display, network, page, form } = openDeleteConfirmation(wallDisplay(), { disconnectedPage: "unsupported" });
  await settled();
  page.pressSubmit();
  display.clock.advance(60_000);
  await settled();

  assert.equal(page.revealed(), true);
  assert.equal(network.requests.length, 0);
  assert.equal(form.nativeSubmissions, 1);
});

// --- The event details page ---

/** Opens the details of event-7 at revision-1, rendered for a display that may edit it unless the test says otherwise. */
function openEventDetails(display = wallDisplay(), rendered: { canEdit?: boolean; occurrence?: string } = {}, browser: Browser = {}) {
  return openPage(display, {
    kind: "event details", month: "2027-06", event: "event-7", revision: "revision-1", canEdit: true, ...rendered,
  }, browser);
}

/** An open event details page whose first snapshot request is waiting for its answer. */
async function askingEventDetails(rendered: { canEdit?: boolean } = {}) {
  const opened = openEventDetails(wallDisplay(), rendered);
  await settled();
  return { ...opened, asked: opened.network.requests[0] };
}

test("an event details page asks about the event and the revision it shows, on opening and 15 seconds after each reply", async () => {
  const { display, network } = openEventDetails();
  await settled();

  assert.deepEqual(network.requests.map((request) => [request.url, request.sentAt, request.timeout, request.form]), [
    [eventSnapshot + "revision-1", noon, 4_000, undefined],
  ]);

  network.requests[0].reply(200, snapshotReply());
  await settled();
  display.clock.advance(14_999);
  await settled();
  assert.equal(network.requests.length, 1);

  display.clock.advance(1);
  await settled();
  network.requests[1].reply(200, snapshotReply({}, noon + 15_000));
  await settled();
  display.clock.advance(15_000);
  await settled();
  assert.deepEqual(network.requests.map((request) => [request.url, request.sentAt]), [
    [eventSnapshot + "revision-1", noon],
    [eventSnapshot + "revision-1", noon + 15_000],
    [eventSnapshot + "revision-1", noon + 30_000],
  ]);
});

// --- The occurrence cancellation: the delete confirmation of one occurrence of a series, which event-7 is here ---

const occurrenceSnapshot = (revision: string) => eventSnapshot + revision + "&occurrence=2027-06-17";
const cancellationOf = (revision: string) => deletionOf(revision) + "&occurrence=2027-06-17&scope=occurrence";

/** An open occurrence cancellation whose first snapshot request was answered: the occurrence is current and deleting is allowed. */
async function connectedOccurrenceCancellation() {
  const opened = openPage(wallDisplay(), {
    kind: "form", action: "Deleting", address: deleteAddress, subject: { about: "event", month: "2027-06", event: "event-7", occurrence: "2027-06-17", scope: "occurrence" },
  }, {});
  opened.form.currentEvent = dentist;
  await settled();
  opened.network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  return opened;
}

test("the occurrence cancellation is sent by fetch as the delete confirmation of a single event is, asks about its occurrence, and its post carries scope and occurrence and no password", async () => {
  const { network, page, form, snapshotRequests, deletionRequests } = await connectedOccurrenceCancellation();
  assert.deepEqual(form.shown, deletingAllowed);

  page.pressSubmit();
  await settled();
  network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
  await settled();

  assert.deepEqual(snapshotRequests().map((request) => request.url), [occurrenceSnapshot("revision-1"), occurrenceSnapshot("revision-1")]);
  assert.equal(form.nativeSubmissions, 0);
  assert.deepEqual(deletionRequests().map((request) => [request.url, request.form, request.timeout]), [
    [deleteAddress, cancellationOf("revision-1"), 4_000],
  ]);
  assert.equal(new URLSearchParams(deletionRequests()[0].form).has("password"), false);

  // A stale refusal shows the occurrence as it is now, and the next cancellation carries the series' new revision.
  deletionRequests()[0].reply(409, changeReply({
    outcome: "stale",
    message: "Another wall display changed this series. Review the current occurrence before confirming deletion.",
    currentEventHtml: "<h2>Dentist at 4 pm</h2>",
    revision: "revision-2",
  }));
  await settled();
  assert.equal(form.currentEvent, "<h2>Dentist at 4 pm</h2>");
  assert.deepEqual(form.shown, {
    ...deletingAllowed, error: "Another wall display changed this series. Review the current occurrence before confirming deletion.",
  });
  page.pressSubmit();
  await settled();
  assert.equal(network.requests[3].url, occurrenceSnapshot("revision-2"));
  network.requests[3].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  assert.deepEqual(deletionRequests().map((request) => request.form), [cancellationOf("revision-1"), cancellationOf("revision-2")]);
});

test("an open occurrence cancellation reacts to a reply saying the series changed, and to one saying the occurrence is missing, as the delete confirmation of a single event does, in messages that name the occurrence and not the event", async () => {
  const changed = await connectedOccurrenceCancellation();
  const missing = await connectedOccurrenceCancellation();
  for (const { display } of [changed, missing]) display.clock.advance(15_000);
  await settled();

  changed.network.requests[1].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  missing.network.requests[1].reply(200, snapshotReply({ eventState: "missing" }, noon + 15_000));
  await settled();

  assert.deepEqual(changed.form.shown, {
    ...deletingAllowed, message: "Another wall display changed this occurrence or its series.", canSubmit: true,
    buttonReads: "Review current occurrence", checksRequiredFields: false, showsCurrentEvent: false,
  });
  assert.deepEqual(missing.form.shown, { ...eventGone, message: "Occurrence no longer available." });
  for (const { form } of [changed, missing]) assert.doesNotMatch(String(form.shown?.message) + form.shown?.buttonReads, /event/i);
  missing.page.pressSubmit();
  await settled();
  assert.deepEqual(missing.deletionRequests(), []);
});

test("the series deletion confirmation is sent by the browser as an ordinary form, after the server said the display may still delete, and its messages name the series: the script sends no deletion by fetch, and of the confirmation's fields it reads the revision alone, never the administrator password", async () => {
  const open = async () => {
    const opened = openPage(wallDisplay(), {
      kind: "form", action: "Deleting", address: deleteAddress, subject: { about: "event", month: "2027-06", event: "event-7", occurrence: "2027-06-17", scope: "series" },
    }, {});
    opened.form.fields.password = "typed at the wall display";
    await settled();
    opened.network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
    await settled();
    return opened;
  };
  const current = await open();
  const changed = await open();
  const missing = await open();

  current.page.pressSubmit();
  await settled();
  assert.equal(current.form.nativeSubmissions, 0);
  current.network.requests[1].reply(200, snapshotReply({ eventState: "current" }));
  await settled();

  assert.equal(current.form.nativeSubmissions, 1);
  assert.deepEqual(current.deletionRequests(), []);
  // It asks about the entire series: the occurrence it was reached from may be cancelled, and the series still be there.
  const seriesSnapshot = occurrenceSnapshot("revision-1") + "&scope=series";
  assert.deepEqual(current.snapshotRequests().map((request) => request.url), [seriesSnapshot, seriesSnapshot]);
  for (const request of current.network.requests) assert.doesNotMatch(request.url + String(request.form), /password|typed at the wall display/);
  assert.doesNotMatch(JSON.stringify([current.display.snapshots.lastKept(), ...current.display.storage.entries]), /typed at the wall display/);

  for (const { display } of [changed, missing]) display.clock.advance(15_000);
  await settled();
  changed.network.requests[1].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  missing.network.requests[1].reply(200, snapshotReply({ eventState: "missing" }, noon + 15_000));
  await settled();
  assert.deepEqual(changed.form.shown, {
    ...deletingAllowed, message: "Another wall display changed this series.", canSubmit: true,
    buttonReads: "Review current series", checksRequiredFields: false, showsCurrentEvent: false,
  });
  assert.deepEqual(missing.form.shown, { ...eventGone, message: "Series no longer available." });

  // "Review current series" has the browser post the confirmation too, and a series that is gone is not posted.
  changed.page.pressSubmit();
  missing.page.pressSubmit();
  await settled();
  changed.network.requests[2].reply(200, snapshotReply({ eventState: "changed" }, noon + 15_000));
  await settled();
  assert.deepEqual([current, changed, missing].map(({ form }) => form.nativeSubmissions), [1, 1, 0]);
  for (const { network, form, deletionRequests } of [current, changed, missing]) {
    // Every request the script made is a snapshot request about the series: it sent no deletion by fetch, and of
    // the confirmation's fields it read the revision alone, never the administrator password.
    assert.deepEqual(deletionRequests(), []);
    for (const request of network.requests) {
      assert.equal(request.url, seriesSnapshot);
      assert.equal(request.form, undefined);
    }
    assert.deepEqual([...new Set(form.reads)], ["revision"]);
    assert.equal(form.reads.length, network.requests.length);
    assert.deepEqual(form.fields, { password: "typed at the wall display" });
  }
});

const wrongPassword = "The administrator password is incorrect. Nothing was changed.";
const refusalPeriod = "Too many wrong passwords were entered at this wall display. Nothing was changed. Try again in 5 minutes.";
const passwordBeingChecked = "Another password is being checked. Nothing was changed. Try again.";

/** Opens the series deletion confirmation as the server rendered it after refusing a deletion, with that error line. */
function openRefusedSeriesDeletion(renderedError: string) {
  return openPage(wallDisplay(), {
    kind: "form", action: "Deleting", address: deleteAddress, subject: { about: "event", month: "2027-06", event: "event-7", occurrence: "2027-06-17", scope: "series" }, renderedError,
  }, {});
}

for (const [said, renderedError] of [
  ["the administrator password is wrong", wrongPassword],
  ["the refusal period is running", refusalPeriod],
  ["another password is being checked", passwordBeingChecked],
]) {
  test(`a series deletion confirmation the server rendered with an error line saying ${said} keeps that line after snapshot replies saying the series is current and may be deleted, and loses it on the next press of the button (#92)`, async () => {
    const { display, network, page, form } = openRefusedSeriesDeletion(renderedError);
    await settled();
    // Until the first reply the page shows what the server rendered: the script has shown nothing of its own.
    assert.equal(form.shown, undefined);

    network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
    await settled();
    assert.deepEqual(form.shown, { ...deletingAllowed, error: renderedError });

    display.clock.advance(15_000);
    await settled();
    network.requests[1].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
    await settled();
    assert.deepEqual(form.shown, { ...deletingAllowed, error: renderedError });

    page.pressSubmit();
    // Nothing was awaited: the snapshot request for this press has gone out and is not answered.
    assert.equal(network.requests.length, 3);
    assert.deepEqual(form.shown, deletingAllowed);
    await settled();
    network.requests[2].reply(200, snapshotReply({ eventState: "current" }, noon + 15_000));
    await settled();
    assert.equal(form.nativeSubmissions, 1);
    assert.deepEqual(form.shown, deletingAllowed);
  });
}

test("the error line the server rendered stays beside the script's own connection message, and goes when deleting comes back, as one from a change the script sent does (#92)", async () => {
  const { display, network, form } = openRefusedSeriesDeletion(wrongPassword);
  await settled();

  // The first snapshot request fails: the script's first message is about the connection.
  network.requests[0].fail();
  await settled();
  assert.deepEqual(form.shown, { ...connectionLost, error: wrongPassword });

  display.clock.advance(3_000);
  await settled();
  network.requests[1].reply(200, snapshotReply({ eventState: "current" }, noon + 3_000));
  await settled();
  assert.deepEqual(form.shown, deletingAllowed);
});

test("a form the server rendered without an error line shows none after its first snapshot reply", async () => {
  const { network, form } = openRefusedSeriesDeletion("");
  await settled();
  network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
  await settled();

  assert.deepEqual(form.shown, deletingAllowed);
});

test("an open occurrence details page reacts to a reply saying the series changed, and to one saying the occurrence is missing, as the details page of a single event does: the server's current answer replaces it", async () => {
  for (const eventState of ["changed", "missing"] as const) {
    const occurrence = openEventDetails(wallDisplay(), { occurrence: "2027-06-14" });
    const single = openEventDetails();
    await settled();
    assert.deepEqual(occurrence.network.requests.map((request) => request.url), [eventSnapshot + "revision-1&occurrence=2027-06-14"]);

    occurrence.network.requests[0].reply(200, snapshotReply({ eventState }));
    single.network.requests[0].reply(200, snapshotReply({ eventState }));
    await settled();

    assert.deepEqual(told(occurrence.moments), told(single.moments), eventState);
    assert.deepEqual(told(occurrence.moments).filter((each) => each === "reload"), ["reload"], eventState);
  }
  // While nothing changed the page stays.
  const current = openEventDetails(wallDisplay(), { occurrence: "2027-06-14" });
  await settled();
  current.network.requests[0].reply(200, snapshotReply({ eventState: "current" }));
  await settled();
  assert.deepEqual(told(current.moments).filter((each) => each === "reload"), []);
});

test("the details page of an occurrence of a series asks about that occurrence, and the details page of a single event names none", async () => {
  const occurrence = openEventDetails(wallDisplay(), { occurrence: "2027-06-14" });
  const single = openEventDetails();
  await settled();

  assert.deepEqual(occurrence.network.requests.map((request) => request.url), [eventSnapshot + "revision-1&occurrence=2027-06-14"]);
  assert.deepEqual(single.network.requests.map((request) => request.url), [eventSnapshot + "revision-1"]);

  // An occurrence the series no longer has is answered as missing: the page is replaced by the server's answer.
  occurrence.network.requests[0].reply(200, snapshotReply({ eventState: "missing" }));
  await settled();
  assert.deepEqual(told(occurrence.moments).filter((each) => each === "reload"), ["reload"]);
});

test("an event details page opened after a disconnection is revealed only once the old snapshot and the disconnected mark are gone", async () => {
  const display = wallDisplay(noon - 60_000);
  await display.snapshots.keep({ ...snapshotReply(), calendarHtml: privateJune }, noon - 60_000);
  display.snapshots.markDisconnected();
  display.clock.advance(60_000);

  const { moments, page } = openEventDetails(display);
  assert.deepEqual(told(moments), []);
  await settled();

  assert.deepEqual(told(moments), ["reveal"]);
  assert.equal(moments[0].kept, undefined);
  assert.equal(moments[0].markedDisconnected, false);
  assert.equal(page.revealed(), true);
});

for (const [loss, lose, lostAt] of [
  ["its snapshot request fails", (opened: Awaited<ReturnType<typeof askingEventDetails>>) => opened.asked.fail(), noon],
  ["its snapshot request has no reply after 4 seconds", (opened: Awaited<ReturnType<typeof askingEventDetails>>) => opened.display.clock.advance(4_000), noon + 4_000],
] as const) {
  test(`when ${loss}, the event details page marks the display disconnected and sends it once to the disconnected calendar for its month`, async () => {
    const opened = await askingEventDetails();
    const { display, network, moments } = opened;

    lose(opened);
    await settled();

    assert.deepEqual(told(moments), ["reveal", "hide", disconnectedJune]);
    assert.equal(moments[2].at, lostAt);
    assert.equal(moments[2].markedDisconnected, true);
    assert.equal(moments[2].requests, 1);
    display.clock.advance(60_000);
    await settled();
    assert.equal(network.requests.length, 1);
    assert.equal(display.clock.waiting(), 0);
  });
}

test("the offline signal sends the event details page's display to the disconnected calendar at once, and the late reply changes nothing", async () => {
  const { display, network, asked, moments } = await askingEventDetails();

  network.goOffline();

  // Nothing was awaited and no time has passed since the signal.
  assert.deepEqual(told(moments), ["reveal", "hide", disconnectedJune]);
  assert.equal(moments[2].markedDisconnected, true);
  assert.equal(moments[2].at, noon);

  asked.reply(200, snapshotReply({ eventState: "changed" }));
  await settled();

  assert.deepEqual(told(moments), ["reveal", "hide", disconnectedJune]);
  assert.equal(display.snapshots.lastKept(), undefined);
  assert.equal(display.snapshots.wasDisconnected(), true);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 1);
});

test("an event details page that goes offline with no snapshot request in flight leaves for the disconnected calendar and leaves no timer waiting", async () => {
  const { display, network, asked, moments } = await askingEventDetails();
  asked.reply(200, snapshotReply());
  await settled();
  display.clock.advance(5_000);
  await settled();

  network.goOffline();

  assert.deepEqual(told(moments), ["reveal", "hide", disconnectedJune]);
  assert.equal(display.clock.waiting(), 0);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 1);
});

test("a reply that matches what the event details page shows is kept and changes nothing on the page", async () => {
  const { display, asked, moments } = await askingEventDetails();

  asked.reply(200, snapshotReply());
  await settled();

  assert.deepEqual(told(moments), ["reveal"]);
  assert.equal(display.snapshots.lastKept()?.calendarHtml, june);
});

for (const [difference, rendered, reply] of [
  ["the event changed", {}, { eventState: "changed" }],
  ["the event is gone", {}, { eventState: "missing" }],
  ["wall editing was turned off", { canEdit: true }, { canEdit: false }],
  ["wall editing was turned on", { canEdit: false }, { canEdit: true }],
] as const) {
  test(`a reply saying ${difference} since the event details page was rendered hides the page and tells it to reload`, async () => {
    const { display, network, asked, moments } = await askingEventDetails(rendered);

    asked.reply(200, snapshotReply(reply));
    await settled();

    assert.deepEqual(told(moments), ["reveal", "hide", "reload"]);
    assert.equal(moments[2].kept?.calendarHtml, june);
    assert.equal(moments[2].markedDisconnected, false);
    display.clock.advance(60_000);
    await settled();
    assert.equal(network.requests.length, 1);
  });
}

test("an event details page rendered for a wall display that may not edit stays as it is while the server still says so", async () => {
  const { asked, moments } = await askingEventDetails({ canEdit: false });

  asked.reply(200, snapshotReply({ canEdit: false }));
  await settled();

  assert.deepEqual(told(moments), ["reveal"]);
});

test("a reply saying event details are no longer shown to wall displays sends the event details page's display to the month view of its month", async () => {
  const { display, network, asked, moments } = await askingEventDetails();

  asked.reply(200, snapshotReply({ eventState: "restricted" }));
  await settled();

  assert.deepEqual(told(moments), ["reveal", "hide", monthViewOfJune]);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 1);
});

test("a reply saying the pairing is revoked clears the snapshot before the event details page's display is sent to pairing", async () => {
  const { display, network, moments } = await askingEventDetails();
  network.requests[0].reply(200, snapshotReply());
  await settled();
  display.clock.advance(15_000);
  await settled();
  assert.equal(display.snapshots.lastKept()?.calendarHtml, june);

  network.requests[1].reply(403, accessRequired);
  await settled();

  assert.deepEqual(told(moments), ["reveal", "hide", "go to /wall"]);
  assert.equal(moments[1].kept?.calendarHtml, june);
  assert.equal(moments[2].kept, undefined);
  assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Dentist/);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 2);
});

test("a server error reply leaves the event details page as it is and the next request goes out 15 seconds later", async () => {
  const { display, network, asked, moments } = await askingEventDetails();

  asked.reply(503);
  await settled();

  assert.deepEqual(told(moments), ["reveal"]);
  assert.equal(display.snapshots.lastKept(), undefined);
  assert.equal(display.snapshots.wasDisconnected(), false);
  display.clock.advance(14_999);
  await settled();
  assert.equal(network.requests.length, 1);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 2);
});

test("a snapshot reply that cannot be read as JSON leaves the event details page as it is and the next request goes out 15 seconds later", async () => {
  const { display, network, asked, moments } = await askingEventDetails();
  display.clock.advance(1_000);

  asked.reply(200, "<html>not a snapshot</html>");
  await settled();

  assert.deepEqual(told(moments), ["reveal"]);
  assert.equal(display.snapshots.lastKept(), undefined);
  assert.equal(display.snapshots.wasDisconnected(), false);
  display.clock.advance(14_999);
  await settled();
  assert.equal(network.requests.length, 1);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 2);
  assert.equal(network.requests[1].sentAt, noon + 16_000);
  assert.deepEqual(told(moments), ["reveal"]);
  assert.equal(display.snapshots.wasDisconnected(), false);
});

test("an event details page the browser puts away is hidden, and one restored from the back-forward cache is told to reload", async () => {
  const { page, asked, moments } = await askingEventDetails();
  asked.reply(200, snapshotReply());
  await settled();

  page.show();
  assert.deepEqual(told(moments), ["reveal"]);
  page.putAway();
  assert.deepEqual(told(moments), ["reveal", "hide"]);
  page.restore();
  assert.deepEqual(told(moments), ["reveal", "hide", "hide", "reload"]);
});

// #56: the browser cancels a page's requests in flight when it starts to leave the page.
test("a snapshot request cancelled as the event details page is about to leave is not a lost connection, and the page asks again 3 seconds later", async () => {
  const { display, network, page, asked, moments } = await askingEventDetails();

  page.startLeaving();
  asked.cancel();
  await settled();

  assert.deepEqual(told(moments), ["reveal"]);
  assert.equal(page.revealed(), true);
  assert.equal(display.snapshots.wasDisconnected(), false);

  // The browser did not leave after all: the page asks again, and a server that still does not answer 30 seconds after the
  // press is a lost connection.
  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 1);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 2);
  for (const [request, wait] of [[1, 15_000], [2, 12_000]] as const) {
    network.requests[request].fail();
    await settled();
    assert.deepEqual(told(moments), ["reveal"]);
    display.clock.advance(wait);
    await settled();
  }
  network.requests[3].fail();
  await settled();
  assert.deepEqual(told(moments), ["reveal", "hide", disconnectedJune]);
});

test("a snapshot reply whose body is cancelled as the event details page is about to leave is not a lost connection", async () => {
  const { display, network, page, asked, moments } = await askingEventDetails();

  page.startLeaving();
  asked.startReply(200);
  await settled();
  asked.cancel();
  await settled();

  assert.deepEqual(told(moments), ["reveal"]);
  assert.equal(display.snapshots.wasDisconnected(), false);
  display.clock.advance(3_000);
  await settled();
  assert.equal(network.requests.length, 2);
});

// #59: a request in flight can also be answered between the browser saying the page is about to leave and its leaving.
const juneWithSwimming = "<table><tr><td>Dentist</td><td>Swimming</td></tr></table>";
/** A reply saying another wall display changed event-7, and with it the calendar and its revision. */
const eventChangedReply = { ...snapshotReply({ eventState: "changed" }), calendarHtml: juneWithSwimming, revision: "calendar-2" };

test("a snapshot reply saying the event changed that arrives as the event details page is about to leave takes the details off the screen, and neither reloads the page nor takes it anywhere", async () => {
  const { page, asked, moments } = await askingEventDetails();

  page.startLeaving();
  asked.reply(200, eventChangedReply);
  await settled();

  assert.deepEqual(told(moments), ["reveal", "hide everything"]);
  assert.equal(page.revealed(), false);
});

test("a snapshot reply that arrives as the event details page is about to leave is kept, and the page asks again 3 seconds later, and follows such a reply from 30 seconds after the press", async () => {
  const { display, network, page, asked, moments } = await askingEventDetails();
  page.startLeaving();
  asked.reply(200, eventChangedReply);
  await settled();

  assert.equal(display.snapshots.lastKept()?.calendarHtml, juneWithSwimming);
  assert.equal(display.snapshots.wasDisconnected(), false);

  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 1);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 2);
  for (const [request, wait] of [[1, 15_000], [2, 12_000]] as const) {
    network.requests[request].reply(200, eventChangedReply);
    await settled();
    assert.deepEqual(told(moments), ["reveal", "hide everything"]);
    display.clock.advance(wait);
    await settled();
  }
  network.requests[3].reply(200, eventChangedReply);
  await settled();
  assert.deepEqual(told(moments), ["reveal", "hide everything", "hide", "reload"]);
});

test("an event that is deleted, restricted or changed goes off its details page with the reply that says so while the page the household pressed for is arriving, and the display moves on 30 seconds after a press that came to nothing", async () => {
  for (const [eventState, movesOn] of [["missing", "reload"], ["restricted", monthViewOfJune], ["changed", "reload"]] as const) {
    const { display, network, page, asked, moments } = await askingEventDetails();
    asked.reply(200, snapshotReply());
    await settled();
    page.startLeaving();
    display.clock.advance(15_000);
    await settled();
    network.requests[1].reply(200, snapshotReply({ eventState }));
    await settled();
    assert.deepEqual(told(moments), ["reveal", "hide everything"], eventState);

    // The page pressed for can still come until then.
    display.clock.advance(14_999);
    await settled();
    assert.deepEqual(told(moments), ["reveal", "hide everything"], eventState);
    display.clock.advance(1);
    await settled();
    network.requests[2].reply(200, snapshotReply({ eventState }));
    await settled();
    assert.deepEqual(told(moments), ["reveal", "hide everything", "hide", movesOn], eventState);
  }
});

test("a reply saying the pairing is revoked that arrives as the event details page is about to leave sends the display to pairing at once", async () => {
  const { display, page, asked, moments } = await askingEventDetails();

  page.startLeaving();
  asked.reply(403, accessRequired);
  await settled();

  assert.deepEqual(told(moments), ["reveal", "hide", "go to /wall"]);
  assert.equal(display.snapshots.lastKept(), undefined);
});

test("coming online makes an event details page ask at once instead of waiting for the interval", async () => {
  const { display, network, asked } = await askingEventDetails();
  asked.reply(200, snapshotReply());
  await settled();

  display.clock.advance(5_000);
  network.comeOnline();
  await settled();

  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 5_000]);
});

test("an event details page starts asking only when the browser can open the disconnected calendar page without the server", async () => {
  const { display, network, page, moments } = openEventDetails(wallDisplay(), {}, { disconnectedPage: "installing" });
  await settled();
  network.goOffline();
  display.clock.advance(60_000);
  await settled();

  assert.equal(page.revealed(), true);
  assert.deepEqual(told(moments), ["reveal"]);
  assert.equal(network.requests.length, 0);

  network.installed();
  await settled();
  assert.equal(network.requests.length, 1);
});

test("in a browser that can never open the disconnected calendar page the event details are shown, cleared of an old disconnection, and never ask", async () => {
  const display = wallDisplay(noon - 60_000);
  await display.snapshots.keep({ ...snapshotReply(), calendarHtml: privateJune }, noon - 60_000);
  display.snapshots.markDisconnected();
  display.clock.advance(60_000);

  const { network, page, moments } = openEventDetails(display, {}, { disconnectedPage: "unsupported" });
  await settled();
  network.goOffline();
  display.clock.advance(60_000);
  await settled();

  assert.deepEqual(told(moments), ["reveal"]);
  assert.equal(moments[0].kept, undefined);
  page.putAway();
  page.restore();
  assert.deepEqual(told(moments), ["reveal", "hide", "hide", "reload"]);
  assert.equal(network.requests.length, 0);
});

// --- Pages reached from the agenda (#130) ---

const agendaOfJune20 = { kind: "agenda", date: "2027-06-20" } as const;

/** What the server answers a snapshot request about event-7 from the agenda of June 20 with. */
function agendaSnapshotReply(about: { eventState?: SnapshotEventState } = {}) {
  const { month: _month, ...reply } = snapshotReply(about);
  return { ...reply, title: "June 20 – July 17, 2027", view: "agenda", date: "2027-06-20" };
}

for (const [name, rendered] of [
  ["an event details page", { kind: "event details", month: "2027-06", returnView: agendaOfJune20, event: "event-7", revision: "revision-1", canEdit: true }],
  ["a delete confirmation", { kind: "form", action: "Deleting", address: deleteAddress, subject: { about: "event", month: "2027-06", returnView: agendaOfJune20, event: "event-7" } }],
] as const) {
  test(`${name} reached from the agenda asks for the agenda's snapshot with its event, and keeps that agenda`, async () => {
    const { network, display } = openPage(wallDisplay(), rendered, {});
    await settled();

    assert.equal(network.requests[0].url, "/wall/snapshot?view=agenda&date=2027-06-20&event=event-7&revision=revision-1");
    network.requests[0].reply(200, agendaSnapshotReply());
    await settled();
    assert.deepEqual([display.snapshots.lastKept()?.view, display.snapshots.lastKept()?.date, display.snapshots.lastKept()?.month], ["agenda", "2027-06-20", undefined]);
  });

  test(`${name} reached from the agenda goes to the live agenda at its date when the event becomes restricted`, async () => {
    const { network, moments } = openPage(wallDisplay(), rendered, {});
    await settled();

    network.requests[0].reply(200, agendaSnapshotReply({ eventState: "restricted" }));
    await settled();

    assert.deepEqual(told(moments).slice(-1), ["go to /wall/calendar?view=agenda&date=2027-06-20"]);
  });
}

const agendaPages = [
  ["an event details page", { kind: "event details", month: "2027-06", returnView: agendaOfJune20, event: "event-7", revision: "revision-1", canEdit: true }],
  ["a delete confirmation", { kind: "form", action: "Deleting", address: deleteAddress, subject: { about: "event", month: "2027-06", returnView: agendaOfJune20, event: "event-7" } }],
  ["an add form", { kind: "form", action: "Saving", address: "/wall/events", subject: { about: "event", month: "2027-06", returnView: agendaOfJune20, event: undefined } }],
] as const;

for (const [name, rendered] of agendaPages) {
  for (const [loss, lose] of [
    ["its snapshot request fails", (opened: ReturnType<typeof openPage>) => opened.network.requests[0].fail()],
    ["the offline signal arrives", (opened: ReturnType<typeof openPage>) => opened.network.goOffline()],
  ] as const) {
    test(`when ${loss}, ${name} reached from the agenda marks the display disconnected and goes once to the disconnected agenda at its date`, async () => {
      const opened = openPage(wallDisplay(), rendered, {});
      await settled();

      lose(opened);
      await settled();

      assert.deepEqual(told(opened.moments).filter((each) => each !== "show form"), [
        "reveal", "hide", "go to /wall/calendar?disconnected=1&view=agenda&date=2027-06-20",
      ]);
      assert.equal(opened.moments.at(-1)?.markedDisconnected, true);
      opened.display.clock.advance(60_000);
      await settled();
      assert.equal(opened.network.requests.length, 1);
    });
  }
}
