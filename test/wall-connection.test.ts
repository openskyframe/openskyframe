import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { linkBrowserScript } from "../src/browser-script.ts";
import { snapshotStore, type KeptSnapshot } from "../src/browser/calendar-snapshot.ts";
import { connectWallDisplay, type MonthView } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);
const june = "<table><tr><td>Dentist</td></tr></table>";
const juneWithSwimming = "<table><tr><td>Dentist</td><td>Swimming</td></tr></table>";
const privateJune = "<table><tr><td>Private appointment</td></tr></table>";
const disconnectedJune = "go to /wall/calendar?disconnected=1&month=2027-06";

/** What the server answers a snapshot request with. */
function snapshotReply(calendarHtml: string, refreshedAt: number, revision = "revision-1") {
  return { version: 1, title: "June 2027", month: "2027-06", calendarHtml, refreshedAt, expiresAt: refreshedAt + day, canEdit: true, revision };
}

/** What was true at the moment a page was told something. */
type Moment = {
  told: string;
  at: number;
  kept: KeptSnapshot | undefined;
  markedDisconnected: boolean;
  requests: number;
};

/** A wall display with nothing kept, whose clock reads `now`. Every page opened on it shares its storage and clock. */
function wallDisplay(now = noon) {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(now);
  // What any page of this display, or a test, sees in storage.
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });

  /** Opens the June 2027 month view the server rendered a moment ago, unless the test says otherwise. */
  function openMonthView(
    rendered: Partial<MonthView> = {},
    browser: { disconnectedPage?: "ready" | "installing" | "unsupported" } = {},
  ) {
    const network = inMemoryNetwork(clock, browser);
    const moments: Moment[] = [];
    const page = inMemoryPage({
      kind: "month",
      month: "2027-06",
      title: "June 2027",
      calendarHtml: june,
      refreshedAt: clock.now() - 20,
      revision: "revision-1",
      requestedAt: clock.now() - 30,
      ...rendered,
    }, (told) => moments.push({
      told,
      at: clock.now(),
      kept: snapshots.lastKept(),
      markedDisconnected: snapshots.wasDisconnected(),
      requests: network.requests.length,
    }));
    connectWallDisplay({ storage, clock, network, page });
    const moment = (told: string) => moments.filter((each) => each.told === told);
    return { network, page, moments, moment };
  }

  return { storage, clock, snapshots, openMonthView };
}

/** An opened month view whose first snapshot request has been answered with the calendar it already shows. */
async function refreshedMonthView(display = wallDisplay()) {
  const view = display.openMonthView();
  await settled();
  view.network.requests[0].reply(200, snapshotReply(june, display.clock.now()));
  await settled();
  return { display, ...view };
}

test("an opened month view has kept its own calendar, without links, by the time it is revealed", async () => {
  const display = wallDisplay();

  const { moment, page } = display.openMonthView();
  await settled();

  const [revealed, ...others] = moment("reveal");
  assert.deepEqual(others, []);
  assert.equal(revealed.kept?.month, "2027-06");
  assert.equal(revealed.kept?.title, "June 2027");
  assert.equal(revealed.kept?.calendarHtml, june);
  assert.doesNotMatch(revealed.kept.calendarHtml, /<a\b/);
  assert.equal(revealed.kept.requestedAt, noon - 30);
  assert.equal(revealed.kept.expiresAt, noon - 20 + day);
  assert.equal(page.revealed(), true);
});

test("a month view newer than the disconnection replaces the old snapshot and the disconnected mark before it is revealed", async () => {
  const display = wallDisplay(noon - 60_000);
  await display.snapshots.keep(snapshotReply(privateJune, noon - 60_000), noon - 60_000);
  display.clock.advance(30_000);
  display.snapshots.markDisconnected();
  display.clock.advance(30_000);

  const { moment } = display.openMonthView({ calendarHtml: june, requestedAt: noon - 30 });
  await settled();

  const [revealed, ...others] = moment("reveal");
  assert.deepEqual(others, []);
  assert.equal(revealed.kept?.calendarHtml, june);
  assert.equal(revealed.kept.requestedAt, noon - 30);
  assert.equal(revealed.markedDisconnected, false);
  assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Private appointment/);
});

test("a month view older than the disconnection is never revealed and goes to the disconnected calendar without asking the server", async () => {
  const display = wallDisplay(noon - 60_000);
  await display.snapshots.keep(snapshotReply(privateJune, noon - 60_000), noon - 60_000);
  display.clock.advance(30_000);
  display.snapshots.markDisconnected();
  display.clock.advance(30_000);

  const { moments, network, page } = display.openMonthView({ requestedAt: noon - 45_000 });
  await settled();
  display.clock.advance(60_000);
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [disconnectedJune]);
  assert.equal(page.revealed(), false);
  assert.deepEqual(network.requests, []);
  assert.equal(display.snapshots.lastKept()?.calendarHtml, privateJune);
  assert.equal(display.snapshots.wasDisconnected(), true);
});

test("a month view starts asking only when the browser can open the disconnected calendar page without the server", async () => {
  const display = wallDisplay();
  const { network, page } = display.openMonthView({}, { disconnectedPage: "installing" });
  await settled();
  display.clock.advance(60_000);
  await settled();

  assert.equal(page.revealed(), true);
  assert.equal(network.requests.length, 0);

  network.installed();
  await settled();

  assert.deepEqual(network.requests.map((request) => request.url), ["/wall/snapshot?month=2027-06"]);
});

test("a browser that can never open the disconnected calendar page shows the month view, keeps nothing and never asks", async () => {
  const display = wallDisplay(noon - 60_000);
  await display.snapshots.keep(snapshotReply(privateJune, noon - 60_000), noon - 60_000);
  display.snapshots.markDisconnected();
  display.clock.advance(60_000);

  const { moments, network } = display.openMonthView({}, { disconnectedPage: "unsupported" });
  await settled();
  network.goOffline();
  display.clock.advance(60_000);
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
  assert.equal(moments[0].kept, undefined);
  assert.equal(moments[0].markedDisconnected, false);
  assert.deepEqual(network.requests, []);
});

// The ticket words this as "15 seconds after opening". Today the first request goes out as soon as the view is
// open and the service worker is active, and each later one 15 seconds after the reply before it.
test("a connected month view asks for a snapshot of its month on opening and again 15 seconds after each reply", async () => {
  const display = wallDisplay();
  const { network } = display.openMonthView();
  await settled();

  assert.deepEqual(network.requests.map((request) => [request.url, request.sentAt]), [["/wall/snapshot?month=2027-06", noon]]);

  display.clock.advance(1_000);
  network.requests[0].reply(200, snapshotReply(june, noon + 900));
  await settled();
  display.clock.advance(14_999);
  await settled();
  assert.equal(network.requests.length, 1);

  display.clock.advance(1);
  await settled();
  assert.deepEqual(network.requests.map((request) => [request.url, request.sentAt]), [
    ["/wall/snapshot?month=2027-06", noon],
    ["/wall/snapshot?month=2027-06", noon + 16_000],
  ]);
});

test("a snapshot reply with the calendar already shown is kept and the month view stays", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].reply(200, snapshotReply(juneWithSwimming, noon + 15_000, "revision-1"));
  await settled();

  assert.equal(display.snapshots.lastKept()?.calendarHtml, juneWithSwimming);
  assert.equal(display.snapshots.lastKept()?.requestedAt, noon + 15_000);
  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
});

test("a snapshot reply with a different calendar is kept and the month view is hidden and told to reload", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].reply(200, snapshotReply(juneWithSwimming, noon + 15_000, "revision-2"));
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", "reload"]);
  assert.equal(moments[2].kept?.calendarHtml, juneWithSwimming);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 2);
});

test("a failed snapshot request marks the display disconnected and sends it once to the disconnected calendar for its month", async () => {
  const { display, network, moments, moment } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].fail();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedJune]);
  assert.equal(moment(disconnectedJune)[0].markedDisconnected, true);
  assert.equal(moment(disconnectedJune)[0].at, noon + 15_000);
  network.comeOnline();
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 2);
  assert.equal(moment(disconnectedJune).length, 1);
});

test("a month view that has left for the disconnected calendar leaves no timer waiting", async () => {
  const { display, network } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].fail();
  await settled();

  assert.equal(display.clock.waiting(), 0);
});

test("a snapshot request with no reply after 4 seconds marks the display disconnected and sends it once to the disconnected calendar", async () => {
  const { display, network, moments, moment } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  assert.equal(network.requests[1].timeout, 4_000);

  display.clock.advance(3_999);
  await settled();
  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
  assert.equal(display.snapshots.wasDisconnected(), false);

  display.clock.advance(1);
  await settled();
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedJune]);
  assert.equal(moment(disconnectedJune)[0].markedDisconnected, true);
  assert.equal(moment(disconnectedJune)[0].at, noon + 19_000);

  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 2);
  assert.equal(moment(disconnectedJune).length, 1);
});

test("going offline with a snapshot request in flight leaves for the disconnected calendar at once, and the late reply changes nothing", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  const keptBefore = display.snapshots.lastKept();

  network.goOffline();

  // Nothing was awaited and no time has passed since the signal.
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedJune]);
  assert.equal(moments[2].markedDisconnected, true);
  assert.equal(moments[2].at, noon + 15_000);

  network.requests[1].reply(200, snapshotReply(juneWithSwimming, noon + 15_000, "revision-2"));
  await settled();
  display.clock.advance(60_000);
  await settled();

  assert.deepEqual(display.snapshots.lastKept(), keptBefore);
  assert.equal(display.snapshots.wasDisconnected(), true);
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedJune]);
  assert.equal(network.requests.length, 2);
});

test("a reply that arrives after the month view has started to leave changes neither storage nor the page", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  network.goOffline();
  const storedOnLeaving = new Map(display.storage.entries);

  network.requests[1].reply(403);
  await settled();

  assert.deepEqual(display.storage.entries, storedOnLeaving);
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedJune]);
});

test("a reply to a request sent before another page marked the display disconnected is neither kept nor applied", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  const keptBefore = display.snapshots.lastKept();
  display.clock.advance(1_000);
  display.snapshots.markDisconnected();
  display.clock.advance(1_000);

  network.requests[1].reply(200, snapshotReply(juneWithSwimming, noon + 15_000, "revision-2"));
  await settled();

  assert.deepEqual(display.snapshots.lastKept(), keptBefore);
  assert.equal(display.snapshots.wasDisconnected(), true);
  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
});

test("a reply to a request sent after another page marked the display disconnected replaces the snapshot and the mark", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(14_000);
  display.snapshots.markDisconnected();
  display.clock.advance(1_000);
  await settled();

  network.requests[1].reply(200, snapshotReply(juneWithSwimming, noon + 15_000, "revision-1"));
  await settled();

  assert.equal(display.snapshots.lastKept()?.calendarHtml, juneWithSwimming);
  assert.equal(display.snapshots.wasDisconnected(), false);
  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
});

test("a reply to a request sent before a pairing page cleared the snapshot does not bring the snapshot back", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  display.clock.advance(100);
  await display.snapshots.clearDisconnected(true);

  display.clock.advance(100);
  network.requests[1].reply(200, snapshotReply(juneWithSwimming, noon + 15_000, "revision-2"));
  await settled();

  assert.equal(display.snapshots.lastKept(), undefined);
  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
});

test("a reply saying the pairing is revoked clears the snapshot before the display is sent to pairing", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  assert.equal(display.snapshots.lastKept()?.calendarHtml, june);

  network.requests[1].reply(403, "<h1>Display access required</h1>");
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", "go to /wall"]);
  assert.equal(moments[2].kept, undefined);
  assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Dentist/);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 2);
});

test("a server error reply leaves the month view as it is and the next request goes out 15 seconds later", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  const keptBefore = display.snapshots.lastKept();

  network.requests[1].reply(503);
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
  assert.equal(display.snapshots.wasDisconnected(), false);
  assert.deepEqual(display.snapshots.lastKept(), keptBefore);

  display.clock.advance(14_999);
  await settled();
  assert.equal(network.requests.length, 2);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 3);
  assert.equal(network.requests[2].sentAt, noon + 30_000);
});

test("coming online makes a connected month view ask at once instead of waiting for the interval", async () => {
  const { display, network } = await refreshedMonthView();
  display.clock.advance(5_000);
  await settled();
  assert.equal(network.requests.length, 1);

  network.comeOnline();

  assert.equal(network.requests.length, 2);
  assert.equal(network.requests[1].sentAt, noon + 5_000);
  assert.equal(network.requests[1].url, "/wall/snapshot?month=2027-06");

  // The interval starts again from this request's reply, and a second signal while it is in flight asks nothing.
  network.comeOnline();
  display.clock.advance(15_000 - 5_000);
  await settled();
  assert.equal(network.requests.length, 2);
});

test("a month view the browser puts away is hidden, and one restored from the back-forward cache is told to reload", async () => {
  const { page, moments } = await refreshedMonthView();

  page.putAway();
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide"]);

  page.restore();
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", "reload"]);
});

// Pinned as it is today, though the server did answer: see the ticket report.
test("a snapshot reply that cannot be read is treated as a lost connection", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].reply(200, "<html>not a snapshot</html>");
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedJune]);
  assert.equal(display.snapshots.wasDisconnected(), true);
});

// Pinned as it is today: the offline signal is only listened for once the view has started asking.
test("going offline before the browser can open the disconnected calendar page changes nothing", async () => {
  const display = wallDisplay();
  const { network, moments } = display.openMonthView({}, { disconnectedPage: "installing" });
  await settled();

  network.goOffline();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
  assert.equal(display.snapshots.wasDisconnected(), false);
});

test("the connection module reaches storage, time, the network and the page only through its adapters", async () => {
  // The module and the in-memory adapters, linked as they would be for a browser, run where nothing but the
  // language itself exists: no document, storage, navigator, fetch or timers, and a Date that refuses to tell the time.
  const source = (file: string) => file === "bare-display.ts"
    ? 'import { connectWallDisplay } from "./wall-connection.ts";\n'
      + 'import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage } from "./wall-connection-memory.ts";\n'
    : readFileSync(new URL("../src/browser/" + file, import.meta.url), "utf8");
  const sequence = `
    Date.now = () => { throw new Error("The module read the time without its clock adapter"); };
    const storage = inMemoryStorage();
    const clock = inMemoryClock(${noon});
    const network = inMemoryNetwork(clock);
    const told = [];
    const page = inMemoryPage({
      kind: "month", month: "2027-06", title: "June 2027", calendarHtml: ${JSON.stringify(june)},
      refreshedAt: ${noon - 20}, revision: "revision-1", requestedAt: ${noon - 30},
    }, (instruction) => told.push(instruction + " with " + (storage.entries.size === 0 ? "nothing" : "a snapshot") + " kept"));
    connectWallDisplay({ storage, clock, network, page });
    (async () => {
      for (let turn = 0; turn < 50; turn++) await undefined;
      network.requests[0].reply(200, ${JSON.stringify(snapshotReply(june, noon))});
      for (let turn = 0; turn < 50; turn++) await undefined;
      clock.advance(15000);
      for (let turn = 0; turn < 50; turn++) await undefined;
      clock.advance(4000);
      for (let turn = 0; turn < 50; turn++) await undefined;
      return JSON.stringify({ told, requests: network.requests.map((request) => request.url), globals: Object.keys(globalThis) });
    })()`;

  const outcome = JSON.parse(await runInNewContext(linkBrowserScript("bare-display.ts", source) + sequence, { URLSearchParams }));

  for (const name of ["document", "localStorage", "navigator", "fetch", "setTimeout", "performance", "location", "addEventListener"]) {
    assert.equal(outcome.globals.includes(name), false, `${name} exists where the module ran`);
  }
  assert.deepEqual(outcome.told, [
    "reveal with a snapshot kept",
    "hide with a snapshot kept",
    disconnectedJune + " with a snapshot kept",
  ]);
  assert.deepEqual(outcome.requests, ["/wall/snapshot?month=2027-06", "/wall/snapshot?month=2027-06"]);
});
