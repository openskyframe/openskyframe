// The chores page on the wall display's connection module, told through the in-memory adapters: as a lists page, it
// keeps the snapshot of the calendar view its address carries current while the server answers, and leaves for that
// view's disconnected page when the server is lost (owner's ruling on spec #81's flow-down into spec #85).
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { snapshotStore } from "../src/browser/calendar-snapshot.ts";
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
