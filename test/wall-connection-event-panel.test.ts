// An event panel on the wall display's connection module (#353), told through the in-memory adapters: when it closes, what
// becomes of the draft in it, and what the calendar behind it shows. What its form does is told in
// wall-connection-forms.test.ts and wall-connection-event.test.ts.
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { snapshotStore } from "../src/browser/calendar-snapshot.ts";
import type { SnapshotEventState } from "../src/browser/snapshot-reply.ts";
import { connectWallDisplay, type EventFormSubject } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);
const june = "/wall/calendar?month=2027-06";
const closed = ["close panel", `go to ${june} and keep its place`];

function snapshotReply(about: { revision?: string; title?: string; eventState?: SnapshotEventState; refreshedAt?: number } = {}) {
  const refreshedAt = about.refreshedAt ?? noon;
  return {
    version: 1, title: "June 2027", month: "2027-06", calendarHtml: "<table></table>", expiresAt: refreshedAt + day,
    revision: "calendar-1", canEdit: true, eventState: "current", ...about, refreshedAt,
  };
}

/** An edit panel whose first snapshot request was answered, with a title typed in it. */
async function openPanel(subject: Partial<EventFormSubject> = {}, action: "Saving" | "Deleting" = "Saving") {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(noon);
  const network = inMemoryNetwork(clock, {});
  const page = inMemoryPage({
    kind: "form", action, address: "/wall/events/edit", calendarBehind: "calendar-1",
    subject: { about: "event", month: "2027-06", event: "event-7", ...subject },
  });
  connectWallDisplay({ storage, clock, network, page });
  await settled();
  network.requests[0].reply(200, snapshotReply());
  await settled();
  page.form.fields.title = "Typed";
  // One that was kept before is there until something takes it away.
  page.panel.keptDraft = { title: "Kept before" };
  const since = page.instructions.length;
  /** Lets the next snapshot request be sent, 15 seconds on. */
  const nextRequest = async () => {
    clock.advance(15_000);
    await settled();
    return network.requests[network.requests.length - 1];
  };
  return {
    storage, clock, network, page, nextRequest, snapshots: snapshotStore({ storage, lock: storage.lock, now: clock.now }),
    told: () => page.instructions.slice(since).filter((each) => each !== "show form"),
  };
}

test("closing the panel leaves its calendar on screen and goes to the view it leads back to; Cancel alone discards the draft", async () => {
  const kept = await openPanel();
  kept.page.dismiss("keeps the draft");
  assert.deepEqual(kept.told(), closed);
  assert.deepEqual(kept.page.panel.keptDraft, { title: "Typed" });
  assert.equal(kept.page.panel.calendar, "as rendered");

  const discarded = await openPanel();
  discarded.page.dismiss("discards the draft");
  assert.deepEqual(discarded.told(), closed);
  assert.deepEqual([discarded.page.panel.keptDraft, discarded.page.panel.discarded], [undefined, "this draft"]);

  const week = await openPanel({ returnView: { kind: "week", date: "2027-06-09" } });
  week.page.dismiss("keeps the draft");
  assert.deepEqual(week.told(), ["close panel", "go to /wall/calendar?view=week&date=2027-06-09 and keep its place"]);
});

test("a change that is on its way is not closed over, and once it is saved the panel closes on the calendar", async () => {
  const { page, network, told } = await openPanel();
  page.pressSubmit();
  await settled();
  page.dismiss("keeps the draft");
  network.requests[1].reply(200, snapshotReply());
  await settled();
  page.dismiss("discards the draft");
  assert.deepEqual(told(), []);
  network.requests[2].reply(200, { outcome: "applied", location: june + "&saved=1" });
  await settled();
  assert.deepEqual(told(), ["close panel", `go to ${june}&saved=1 and keep its place`]);
  assert.equal(page.panel.discarded, "this draft");
});

test("a deletion that is confirmed, and an event that is reported gone, take every draft about it away, and closing the panel then keeps none", async () => {
  const deleted = await openPanel({}, "Deleting");
  deleted.page.pressSubmit();
  await settled();
  deleted.network.requests[1].reply(200, snapshotReply());
  await settled();
  assert.equal(deleted.page.panel.discarded, undefined);
  deleted.network.requests[2].reply(200, { outcome: "applied", location: june + "&deleted=1" });
  await settled();
  assert.equal(deleted.page.panel.discarded, "every draft of what is gone");

  const missing = await openPanel();
  (await missing.nextRequest()).reply(200, snapshotReply({ eventState: "missing" }));
  await settled();
  assert.equal(missing.page.panel.discarded, "every draft of what is gone");
});

test("a form the browser sends keeps its draft until a calendar says it was saved, and closes only once the server has said something else", async () => {
  const { page, network, told, nextRequest } = await openPanel({ event: undefined });
  page.pressSubmit();
  await settled();
  network.requests[1].reply(200, snapshotReply());
  await settled();
  assert.deepEqual(told(), ["submit natively"]);
  assert.deepEqual([page.panel.keptDraft, page.panel.keptAsSent], [{ title: "Typed" }, true]);
  page.dismiss("keeps the draft");
  assert.deepEqual(told(), ["submit natively"]);
  (await nextRequest()).reply(200, snapshotReply());
  await settled();
  page.dismiss("keeps the draft");
  assert.deepEqual(told(), ["submit natively", ...closed]);
  assert.equal(page.panel.keptAsSent, false);
});

test("a calendar that changed, as one whose titles are hidden now, is shown behind the panel at the next reply, once, and the draft stays", async () => {
  const { page, told, nextRequest } = await openPanel();
  (await nextRequest()).reply(200, snapshotReply());
  await settled();
  assert.deepEqual(told(), []);
  for (let times = 0; times < 2; times++) {
    (await nextRequest()).reply(200, snapshotReply({ revision: "calendar-2", title: "Busy only" }));
    await settled();
  }
  assert.deepEqual(told(), ["show Busy only behind"]);
  assert.deepEqual(page.form.fields, { title: "Typed" });
});

test("a revoked pairing takes the panel and the calendar behind it off the screen, and so does an event that may not be shown any more, whose draft is discarded", async () => {
  const revoked = await openPanel();
  (await revoked.nextRequest()).reply(403, "");
  await settled();
  assert.deepEqual(revoked.told(), ["hide", "go to /wall"]);
  assert.equal(revoked.page.panel.calendar, undefined);

  const restricted = await openPanel();
  (await restricted.nextRequest()).reply(200, snapshotReply({ revision: "calendar-2", eventState: "restricted" }));
  await settled();
  assert.deepEqual(restricted.told(), ["hide", "go to " + june]);
  assert.equal(restricted.page.panel.calendar, undefined);
  assert.equal(restricted.page.panel.discarded, "every draft of what is gone");
});

test("an event that may not be shown any more takes the panel and the calendar behind it off the screen while the page the household pressed for is arriving, and the display goes to the calendar 30 seconds after a press that came to nothing", async () => {
  const { page, clock, network, told, nextRequest } = await openPanel();
  page.startLeaving();
  (await nextRequest()).reply(200, snapshotReply({ revision: "calendar-2", eventState: "restricted" }));
  await settled();
  assert.deepEqual(told(), ["hide everything"]);
  assert.deepEqual([page.revealed(), page.panel.calendar, page.panel.discarded], [false, undefined, "every draft of what is gone"]);

  clock.advance(14_999);
  await settled();
  assert.deepEqual(told(), ["hide everything"]);
  clock.advance(1);
  await settled();
  network.requests[network.requests.length - 1].reply(200, snapshotReply({ revision: "calendar-2", eventState: "restricted" }));
  await settled();
  assert.deepEqual(told().slice(-1), ["go to " + june]);
  assert.equal(page.panel.calendar, undefined);
});

test("while the server is lost the calendar stays behind the panel for no longer than it may be kept, and is there again with the server", async () => {
  const { page, clock, told, nextRequest, network } = await openPanel();
  (await nextRequest()).fail();
  await settled();
  assert.deepEqual(told(), []);
  assert.equal(page.panel.calendar, "as rendered");
  clock.advance(day - 60_000);
  await settled();
  assert.equal(page.panel.calendar, "as rendered");
  clock.advance(60_000);
  await settled();
  assert.equal(page.panel.calendar, undefined);
  assert.deepEqual(page.form.fields, { title: "Typed" });
  for (const request of network.requests.slice(2)) request.fail();
  await settled();
  clock.advance(3_000);
  await settled();
  network.requests[network.requests.length - 1].reply(200, snapshotReply({ refreshedAt: clock.now() }));
  await settled();
  assert.equal(page.panel.calendar, "June 2027");
});

test("another page of the display that finds the server back clears what is kept, and the panel stays with its draft over the calendar of its own next reply", async () => {
  const { page, clock, network, nextRequest, snapshots, storage, told } = await openPanel();
  (await nextRequest()).fail();
  await settled();
  const asked = network.requests.length;
  await snapshots.clearOnReconnect();
  storage.changedElsewhere("openskyframe.disconnectedCalendar");
  await settled();
  assert.equal(page.panel.calendar, undefined);
  // The server is asked at once, not at the next retry.
  assert.equal(network.requests.length, asked + 1);
  network.requests[asked].reply(200, snapshotReply({ refreshedAt: clock.now() }));
  await settled();
  assert.equal(page.panel.calendar, "June 2027");
  assert.deepEqual(page.form.fields, { title: "Typed" });
  // One calendar was drawn, and nothing led away from the panel.
  assert.deepEqual(told(), ["show nothing behind", "show June 2027 behind"]);
});

test("a calendar that another page of the display cleared leaves the panel, and a page that leaves as the server is lost keeps the draft", async () => {
  const { page, snapshots, storage } = await openPanel();
  await snapshots.clearDisconnected(true);
  storage.changedElsewhere("openskyframe.disconnectedCalendar");
  assert.equal(page.panel.calendar, undefined);

  const week = await openPanel({ returnView: { kind: "week", date: "2027-06-09" } });
  (await week.nextRequest()).fail();
  await settled();
  assert.deepEqual(week.page.panel.keptDraft, { title: "Typed" });
  assert.deepEqual(week.told(), ["hide", "go to /wall/calendar?disconnected=1&view=week&date=2027-06-09"]);
});
