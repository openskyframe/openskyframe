// The chores page on the wall display's connection module, told through the in-memory adapters: as a lists page, it
// keeps the snapshot of the calendar view its address carries current while the server answers, and leaves for that
// view's disconnected page when the server is lost (owner's ruling on spec #81's flow-down into spec #85).
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { snapshotKey, snapshotStore } from "../src/browser/calendar-snapshot.ts";
import { connectWallDisplay } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage, type InMemoryRequest } from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);

/** What the server answers a snapshot request about a view with: the calendar only, which says nothing of a chore. */
function snapshotReply(view?: { kind: string; date: string }) {
  const reply = {
    version: 1, title: "June 2027", calendarHtml: "<table><tr><td>Dentist</td></tr></table>",
    refreshedAt: noon, expiresAt: noon + day, revision: "calendar-1", canEdit: true,
  };
  return view === undefined ? { ...reply, month: "2027-06" } : { ...reply, title: "A view of June 2027", view: view.kind, date: view.date };
}

function openChoresPage(returnView?: { kind: "week" | "day" | "agenda" | "month"; date?: string }) {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(noon);
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
  const network = inMemoryNetwork(clock);
  const page = inMemoryPage({ kind: "chores", returnView });
  connectWallDisplay({ storage, clock, network, page });
  return { storage, clock, snapshots, network, page, latest: () => network.requests.at(-1) as InMemoryRequest };
}

test("the chores page is shown, asks the server every 15 seconds whether it answers, naming no month and no event, and stays while it does", async () => {
  const { clock, network, page, latest } = openChoresPage();
  await settled();
  assert.equal(page.revealed(), true);
  assert.equal(latest().url, "/wall/snapshot");
  latest().reply(200, snapshotReply());
  await settled();
  clock.advance(15_000);
  await settled();
  assert.equal(network.requests.length, 2);
  assert.equal(latest().url, "/wall/snapshot");
  latest().reply(200, snapshotReply());
  await settled();
  assert.deepEqual(page.instructions, ["reveal"]);
});

test("the chores page leaves for the disconnected month, hidden first, when the server is lost", async () => {
  const { clock, page, latest } = openChoresPage();
  await settled();
  latest().reply(200, snapshotReply());
  await settled();
  clock.advance(15_000);
  await settled();
  latest().fail();
  await settled();
  assert.deepEqual(page.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1"]);
  assert.equal(page.revealed(), false);
});

test("the chores page, its address carrying a day view, asks for that day's snapshot and keeps it, and leaves for the disconnected day when the server is lost", async () => {
  const dayOfJune10 = { kind: "day", date: "2027-06-10" } as const;
  const { snapshots, network, page, latest } = openChoresPage(dayOfJune10);
  await settled();

  assert.equal(latest().url, "/wall/snapshot?view=day&date=2027-06-10");
  latest().reply(200, snapshotReply(dayOfJune10));
  await settled();
  const kept = snapshots.lastKept();
  assert.deepEqual({ month: kept?.month, view: kept?.view, date: kept?.date }, { month: undefined, view: "day", date: "2027-06-10" });

  network.goOffline();
  await settled();
  assert.deepEqual(page.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1&view=day&date=2027-06-10"]);
});

test("the chores page, its address carrying the week view with no date, asks for the snapshot of the week of today and leaves for the disconnected week with no date", async () => {
  const { network, page, latest } = openChoresPage({ kind: "week" });
  await settled();
  assert.equal(latest().url, "/wall/snapshot?view=week");
  network.goOffline();
  await settled();
  assert.deepEqual(page.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1&view=week"]);
});

/**
 * The disconnected calendar page the browser opens when a chore's Complete or Undo cannot reach the server: the
 * service worker answers that post with it, at the completion address, which carries the view the chores page did.
 */
function openPageAnsweringAChorePress(storage: ReturnType<typeof inMemoryStorage>, clock: ReturnType<typeof inMemoryClock>, shows?: { kind: "week" | "day" | "agenda" | "month"; date?: string }) {
  const network = inMemoryNetwork(clock);
  const page = inMemoryPage({ kind: "disconnected", shows: shows ?? { kind: "month" }, unansweredPress: "The change may not have been saved." });
  connectWallDisplay({ storage, clock, network, page });
  return { network, page };
}

test("a chore's Complete or Undo that cannot reach the server lands on the disconnected calendar, which says that the change may not have been saved beside the kept calendar", async () => {
  const { storage, clock, latest } = openChoresPage();
  await settled();
  latest().reply(200, snapshotReply());
  await settled();

  const { page } = openPageAnsweringAChorePress(storage, clock);
  await settled();
  assert.equal(page.screen()?.message, "Disconnected \u00b7 Calendar read-only. The change may not have been saved.");
  assert.match(page.screen()?.calendar?.html ?? "", /Dentist/);
});

test("with no calendar kept, the disconnected calendar that answers a chore's Complete or Undo says that the server is unreachable and that the change may not have been saved", async () => {
  const storage = inMemoryStorage();
  const { page } = openPageAnsweringAChorePress(storage, inMemoryClock(noon));
  await settled();
  assert.equal(page.screen()?.message, "The local server is unreachable. The change may not have been saved.");
  assert.equal(page.screen()?.calendar, undefined);
});

test("the disconnected calendar that answers a chore's Complete or Undo, brought back from the back-forward cache, opens the disconnected page's own address and never loads itself again, which would send the press", async () => {
  for (const [shows, address] of [
    [undefined, "/wall/calendar?disconnected=1"],
    [{ kind: "day", date: "2027-06-10" }, "/wall/calendar?disconnected=1&view=day&date=2027-06-10"],
  ] as const) {
    const { page } = openPageAnsweringAChorePress(inMemoryStorage(), inMemoryClock(noon), shows);
    await settled();
    page.putAway();
    page.restore();
    await settled();
    assert.equal(page.instructions.includes("reload"), false);
    assert.equal(page.instructions.at(-1), "go to " + address);
  }
});

test("when the server answers again, the disconnected calendar that answered a chore's Complete or Undo goes to the calendar view the chores page carried, not to the chores page, and the press is never sent", async () => {
  const { storage, clock, latest } = openChoresPage({ kind: "week" });
  await settled();
  latest().reply(200, snapshotReply({ kind: "week", date: "2027-05-30" }));
  await settled();

  const { network, page } = openPageAnsweringAChorePress(storage, clock, { kind: "week" });
  await settled();
  network.requests[0].reply(200);
  await settled();
  assert.equal(page.instructions.at(-1), "go to /wall/calendar?view=week");
  assert.deepEqual(network.requests.map(({ method, url }) => method + " " + url), ["GET /wall/pairing-status"]);
});

test("when the server answers again that the display's pairing was revoked, the disconnected calendar that answered a chore's Complete or Undo goes to pairing, and nothing of the calendar is kept", async () => {
  for (const status of [403, 410]) {
    const { storage, clock, snapshots, latest } = openChoresPage();
    await settled();
    latest().reply(200, snapshotReply());
    await settled();

    const { network, page } = openPageAnsweringAChorePress(storage, clock);
    await settled();
    network.requests[0].reply(status);
    await settled();
    assert.equal(page.instructions.at(-1), "go to /wall");
    assert.equal(snapshots.lastKept(), undefined);
  }
});

test("nothing of chores is written to the display's storage after a refresh, a loss and a reconnect: only the calendar's snapshot, which says nothing of a chore, and then nothing of it", async () => {
  const { storage, clock, latest } = openChoresPage();
  await settled();
  latest().reply(200, snapshotReply());
  await settled();
  // What a chores page keeps is the snapshot reply's calendar, the one key the disconnected calendar reads.
  assert.deepEqual([...storage.entries.keys()], [snapshotKey]);
  assert.equal(JSON.parse(storage.entries.get(snapshotKey) ?? "{}").calendarHtml, snapshotReply().calendarHtml);

  clock.advance(15_000);
  await settled();
  latest().fail();
  await settled();
  const { network, page } = openPageAnsweringAChorePress(storage, clock);
  await settled();
  // Beside it, only the calendar snapshot's own marks: that the display is disconnected, and when it was last invalidated.
  assert.deepEqual([...storage.entries.keys()].filter((key) => key !== snapshotKey && !key.startsWith(snapshotKey + ".")), []);
  assert.equal(JSON.parse(storage.entries.get(snapshotKey) ?? "{}").calendarHtml, snapshotReply().calendarHtml);
  network.requests[0].reply(200);
  await settled();
  assert.equal(page.instructions.at(-1), "go to /wall/calendar");
  assert.equal(storage.entries.get(snapshotKey), undefined);
});
