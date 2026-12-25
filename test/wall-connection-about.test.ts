// The About page on the wall display's connection module (#251), told through the in-memory adapters. Opened at a
// paired wall display it is a wall page that is not the calendar and holds no draft: it leaves for the disconnected
// calendar when the server is lost, and when the server answers again the wall display is on the calendar, not on the
// About page. Opened with no display pairing it is a page the module has no part in, and it stays (owner's rulings).
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { connectWallDisplay } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage, type InMemoryRequest } from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 10, 12);

function snapshotReply() {
  return {
    version: 1, title: "June 2027", month: "2027-06", calendarHtml: "<table><tr><td>Dentist</td></tr></table>",
    refreshedAt: noon, expiresAt: noon + day, revision: "calendar-1", canEdit: true,
  };
}

/** A wall display with nothing kept, whose clock reads noon. */
function wallDisplay() {
  return { storage: inMemoryStorage(), clock: inMemoryClock(noon) };
}

test("the About page opened at a paired wall display leaves for the disconnected calendar when the server is lost, and when the server answers again the wall display shows the calendar, not the About page", async () => {
  const display = wallDisplay();
  const network = inMemoryNetwork(display.clock);
  const about = inMemoryPage({ kind: "about" });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page: about });
  await settled();
  const latest = () => network.requests.at(-1) as InMemoryRequest;
  assert.equal(about.revealed(), true);
  assert.equal(latest().url, "/wall/snapshot");
  latest().reply(200, snapshotReply());
  await settled();
  assert.deepEqual(about.instructions, ["reveal"]);

  display.clock.advance(15_000);
  await settled();
  latest().fail();
  await settled();

  assert.deepEqual(about.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1"]);
  const disconnectedNetwork = inMemoryNetwork(display.clock);
  const disconnected = inMemoryPage({ kind: "disconnected", shows: undefined });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network: disconnectedNetwork, page: disconnected });
  await settled();
  assert.equal(disconnected.screen()?.title, "June 2027");
  disconnectedNetwork.requests[0].reply(200);
  await settled();
  // The month the display kept: the calendar, and never the About page it left.
  assert.equal(disconnected.instructions.at(-1), "go to /wall/calendar?month=2027-06");
});

test("the About page opened at a paired wall display from a week view asks for that week's snapshot and leaves for the disconnected week", async () => {
  const display = wallDisplay();
  const network = inMemoryNetwork(display.clock);
  const about = inMemoryPage({ kind: "about", returnView: { kind: "week", date: "2027-06-10" } });
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page: about });
  await settled();

  assert.equal(network.requests.at(-1)?.url, "/wall/snapshot?view=week&date=2027-06-10");
  network.goOffline();
  await settled();

  assert.deepEqual(about.instructions.slice(-2), ["hide", "go to /wall/calendar?disconnected=1&view=week&date=2027-06-10"]);
});

test("the About page opened with no display pairing, where the connection module has no part, is still shown after the server is lost", async () => {
  const display = wallDisplay();
  const network = inMemoryNetwork(display.clock);
  const about = inMemoryPage(undefined);
  connectWallDisplay({ storage: display.storage, clock: display.clock, network, page: about });
  await settled();

  network.goOffline();
  display.clock.advance(60_000);
  await settled();

  assert.deepEqual(about.instructions, []);
  assert.deepEqual(network.requests, []);
});
