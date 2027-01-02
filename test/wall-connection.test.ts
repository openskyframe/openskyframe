import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { linkBrowserScript } from "../src/browser-script.ts";
import type { Appearance } from "../src/browser/appearance.ts";
import { defaultIdleSettings, type IdleSettings } from "../src/browser/idle-settings.ts";
import { invalidationKey, snapshotKey, snapshotStore, type KeptSnapshot } from "../src/browser/calendar-snapshot.ts";
import { calendarViewNamed, type CalendarViewAddress } from "../src/browser/wall-addresses.ts";
import { connectWallDisplay, type CalendarView, type DisconnectedScreen, type WallClock } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryIdleness, inMemoryNetwork, inMemoryPage, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);
const june = "<table><tr><td>Dentist</td></tr></table>";
const juneWithSwimming = "<table><tr><td>Dentist</td><td>Swimming</td></tr></table>";
const privateJune = "<table><tr><td>Private appointment</td></tr></table>";
const darkAndReduced: Appearance = { theme: "dark", effects: "reduced" };
const lightAndFull: Appearance = { theme: "light", effects: "full" };
const darkAfterAnHour: IdleSettings = { whenIdle: "dark", screensaverAfterMinutes: 5, darkAfterMinutes: 60 };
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

/**
 * A wall display with nothing kept, whose clock reads `now`. Every page opened on it shares its storage and its
 * clock, unless the test gives a disconnected calendar page a clock that reads differently.
 */
function wallDisplay(now = noon) {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(now);
  const displayClock = clock;
  // What any page of this display, or a test, sees in storage.
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });

  /** Opens the June 2027 month view the server rendered a moment ago, unless the test says otherwise. */
  function openMonthView(
    rendered: Partial<CalendarView> = {},
    browser: { disconnectedPage?: "ready" | "installing" | "unsupported" } = {},
    appearance?: Appearance,
    idleSettings?: IdleSettings,
  ) {
    const network = inMemoryNetwork(clock, browser);
    const moments: Moment[] = [];
    const page = inMemoryPage({
      kind: "calendar",
      shows: { kind: "month", date: "2027-06-01" },
      title: "June 2027",
      calendarHtml: june,
      refreshedAt: clock.now() - 20,
      revision: "revision-1",
      requestedAt: clock.now() - 30,
      perimeterHtml: "",
      ...rendered,
    }, (told) => moments.push({
      told,
      at: clock.now(),
      kept: snapshots.lastKept(),
      markedDisconnected: snapshots.wasDisconnected(),
      requests: network.requests.length,
    }), appearance, { idleSettings });
    // What was kept as each request was sent.
    const keptAtRequest: (KeptSnapshot | undefined)[] = [];
    connectWallDisplay({ storage, clock, page, network: { ...network, request: (asked) => {
      keptAtRequest.push(snapshots.lastKept());
      return network.request(asked);
    } } });
    const moment = (told: string) => moments.filter((each) => each.told === told);
    return { network, page, moments, moment, keptAtRequest };
  }

  // #34: the disconnected calendar page.
  /**
   * Opens the disconnected calendar page at the address for `month`, or for the calendar view `address` names, with
   * the server not answering until the test says so.
   */
  function openDisconnectedPage(address: string | null | CalendarViewAddress = "2027-06", clock: WallClock = displayClock) {
    const network = inMemoryNetwork(clock);
    const moments: (Moment & { screen: DisconnectedScreen | undefined; appearance: Appearance | undefined })[] = [];
    const shows = typeof address === "object" && address !== null ? address : calendarViewNamed({ month: address });
    const page = inMemoryPage({ kind: "disconnected", shows }, (told) => moments.push({
      told,
      at: clock.now(),
      kept: snapshots.lastKept(),
      markedDisconnected: snapshots.wasDisconnected(),
      requests: network.requests.length,
      screen: page.screen(),
      appearance: page.appearance(),
    }));
    connectWallDisplay({ storage, clock, network, page });
    return { network, page, moments };
  }

  /** Opens a page shown to a display without access: connect, pairing code, or "Display access required". */
  function openPageWithoutAccess() {
    const page = inMemoryPage({ kind: "without access" });
    connectWallDisplay({ storage, clock, network: inMemoryNetwork(clock), page });
    return page;
  }

  return { storage, clock, snapshots, openMonthView, openDisconnectedPage, openPageWithoutAccess };
}

/** An opened month view whose first snapshot request has been answered with the calendar it already shows. */
async function refreshedMonthView(display = wallDisplay()) {
  const view = display.openMonthView();
  await settled();
  view.network.requests[0].reply(200, snapshotReply(june, display.clock.now()));
  await settled();
  return { display, ...view };
}

test("a month view that opens on a display that was not disconnected is shown at once, while another page still holds the lock, and has kept its own calendar, without links, by the time it asks the server", async () => {
  const display = wallDisplay();
  display.storage.holdLock();
  await settled();

  const { moments, page, network, keptAtRequest } = display.openMonthView();
  assert.deepEqual([page.revealUndertaken(), page.revealed()], [true, true]);
  await settled();
  assert.deepEqual([display.snapshots.lastKept(), network.requests.length], [undefined, 0]);
  display.storage.letGoOfLock();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
  assert.equal(network.requests.length, 1);
  const [kept] = keptAtRequest;
  assert.equal(kept?.month, "2027-06");
  assert.equal(kept?.title, "June 2027");
  assert.equal(kept?.calendarHtml, june);
  assert.doesNotMatch(kept.calendarHtml, /<a\b/);
  assert.equal(kept.requestedAt, noon - 30);
  assert.equal(kept.expiresAt, noon - 20 + day);
  assert.equal(page.revealed(), true);
});

test("a month view that opens just as another page of the display loses the server leaves the screen and goes to the disconnected calendar of what was kept", async () => {
  const display = wallDisplay(noon - 60_000);
  await display.snapshots.keep(snapshotReply(privateJune, noon - 60_000), noon - 60_000);
  display.clock.advance(60_000);
  display.storage.holdLock();
  await settled();
  const { moments, page, network } = display.openMonthView();
  display.snapshots.markDisconnected();
  display.storage.letGoOfLock();
  await settled();
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedJune]);
  assert.deepEqual([page.revealed(), network.requests.length], [false, 0]);
  assert.deepEqual([display.snapshots.lastKept()?.calendarHtml, display.snapshots.wasDisconnected()], [privateJune, true]);
});

test("a live calendar view of kind month keeps itself as the snapshot, reloads on a changed revision, and goes to the disconnected page of its month", async () => {
  const march = "<table><tr><td>Recital</td></tr></table>";
  const marchReply = (revision: string) => ({ ...snapshotReply(march, noon, revision), title: "March 2027", month: "2027-03" });

  const reloading = wallDisplay();
  const shown = reloading.openMonthView({ shows: { kind: "month", date: "2027-03-01" }, title: "March 2027", calendarHtml: march });
  await settled();
  const kept = reloading.snapshots.lastKept();
  assert.deepEqual([kept?.month, kept?.title, kept?.calendarHtml], ["2027-03", "March 2027", march]);
  assert.equal(shown.network.requests[0].url, "/wall/snapshot?month=2027-03");
  shown.network.requests[0].reply(200, marchReply("revision-1"));
  await settled();
  reloading.clock.advance(15_000);
  await settled();
  assert.equal(shown.network.requests[1].url, "/wall/snapshot?month=2027-03");
  shown.network.requests[1].reply(200, marchReply("revision-2"));
  await settled();
  assert.deepEqual(shown.moments.map((each) => each.told), ["reveal", "hide", "reload"]);

  const disconnecting = wallDisplay();
  const lost = disconnecting.openMonthView({ shows: { kind: "month", date: "2027-03-01" }, title: "March 2027", calendarHtml: march });
  await settled();
  lost.network.requests[0].fail();
  await settled();
  assert.deepEqual(lost.moments.map((each) => each.told), ["reveal", "hide", "go to /wall/calendar?disconnected=1&month=2027-03"]);
  assert.equal(disconnecting.snapshots.lastKept()?.month, "2027-03");
});

test("a live agenda view sends its view and date with its snapshot request, stays on a reply with its own revision and reloads on another", async () => {
  const agenda = "<ol class=\"agenda\"><li><h2>Thursday, June 10</h2></li></ol>";
  const agendaReply = (revision: string) => ({
    version: 1, title: "June 10 – July 7, 2027", view: "agenda", date: "2027-06-10", calendarHtml: agenda,
    refreshedAt: noon, expiresAt: noon + day, canEdit: true, revision,
  });
  const display = wallDisplay();
  const shown = display.openMonthView({ shows: { kind: "agenda", date: "2027-06-10" }, title: "June 10 – July 7, 2027", calendarHtml: agenda });
  await settled();
  assert.equal(shown.network.requests[0].url, "/wall/snapshot?view=agenda&date=2027-06-10");
  shown.network.requests[0].reply(200, agendaReply("revision-1"));
  await settled();
  display.clock.advance(15_000);
  await settled();
  assert.deepEqual(shown.moments.map((each) => each.told), ["reveal"]);
  assert.equal(shown.network.requests[1].url, "/wall/snapshot?view=agenda&date=2027-06-10");
  shown.network.requests[1].reply(200, agendaReply("revision-2"));
  await settled();
  assert.deepEqual(shown.moments.map((each) => each.told), ["reveal", "hide", "reload"]);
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

test("a calendar view's page is told that it will be shown as soon as the module has asked to keep its calendar, also when it then leaves for the disconnected calendar, and never when the module throws before that", async () => {
  const display = wallDisplay(noon - 60_000);
  const shown = display.openMonthView().page;
  assert.deepEqual([shown.revealUndertaken(), shown.revealed()], [true, true]);
  await settled();
  assert.equal(shown.revealed(), true);

  display.clock.advance(60_000);
  display.snapshots.markDisconnected();
  const older = display.openMonthView({ requestedAt: noon - 45_000 });
  assert.deepEqual([older.page.revealUndertaken(), older.page.revealed()], [true, false]);

  const rendered: CalendarView = {
    kind: "calendar", shows: { kind: "month", date: "2027-06-01" }, title: "June 2027", calendarHtml: privateJune, householdTimezone: "America/Chicago",
    refreshedAt: noon, revision: "revision-1", requestedAt: noon, perimeterHtml: "",
  };
  const { storage, clock } = display;
  const page = inMemoryPage(rendered);
  const whenDisconnectedPageReady = () => { throw new Error("made to throw"); };
  assert.throws(() => connectWallDisplay({ storage, clock, network: { ...inMemoryNetwork(clock), whenDisconnectedPageReady }, page }), /made to throw/);
  await settled();
  assert.deepEqual([page.revealUndertaken(), page.revealed()], [false, false]);
});

test("a calendar view says that its calendar is not shown when the browser refuses the lock under which it is kept, whether it is on screen by then or waits, as on a display that was disconnected, and asks for nothing", async () => {
  for (const { name, disconnected } of [
    { name: "on screen by then", disconnected: false },
    { name: "older than a disconnection", disconnected: true },
  ]) {
    const { storage, clock, snapshots } = wallDisplay();
    const requestedAt = clock.now();
    clock.advance(1_000);
    if (disconnected) snapshots.markDisconnected();
    // As the browser does: the promise of a request that it refuses is rejected.
    storage.refuseLocks();
    const network = inMemoryNetwork(clock);
    const page = inMemoryPage({
      kind: "calendar", shows: { kind: "month", date: "2027-06-01" }, title: "June 2027", calendarHtml: privateJune, householdTimezone: "America/Chicago",
      refreshedAt: noon, revision: "revision-1", requestedAt, perimeterHtml: "",
    });
    connectWallDisplay({ storage, clock, network, page });
    await settled();
    assert.deepEqual([page.saysNotShown(), page.revealed()], [true, false], name);
    clock.advance(60_000);
    await settled();
    assert.deepEqual([network.requests.length, page.saysNotShown(), snapshots.wasDisconnected()], [0, true, disconnected], name);
  }
});

/** Two minutes awake, after which a page has waited long enough for the lock, and all of it but a moment. */
const lockWait = 120_000;

for (const disconnected of [false, true]) {
  test(`a month view on a display that was ${disconnected ? "" : "not "}disconnected says that its calendar is not shown once another page has held the lock for two minutes, and no sooner, and neither shows it nor asks for anything when the lock comes after that`, async () => {
    const display = wallDisplay();
    if (disconnected) display.snapshots.markDisconnected();
    display.clock.advance(1_000);
    display.storage.holdLock();
    await settled();
    const { page, moments, network } = display.openMonthView();
    display.clock.advance(lockWait - 1);
    await settled();
    assert.deepEqual([page.revealed(), page.saysNotShown(), network.requests.length], [!disconnected, false, 0]);
    display.clock.advance(1);
    await settled();
    assert.deepEqual([page.revealed(), page.saysNotShown(), display.clock.waiting()], [false, true, 0]);
    assert.equal(display.snapshots.lastKept(), undefined, "only the lock's holder writes the snapshot");

    display.storage.letGoOfLock();
    await settled();
    display.clock.advance(60_000);
    await settled();
    assert.deepEqual([page.revealed(), page.saysNotShown(), network.requests.length], [false, true, 0]);
    assert.deepEqual(moments.map((each) => each.told), disconnected ? ["say not shown"] : ["reveal", "say not shown"]);
  });
}

test("a month view that is granted the lock within two minutes goes on as any does, with no timer left of that wait", async () => {
  const display = wallDisplay();
  display.storage.holdLock();
  await settled();
  const { page, network } = display.openMonthView();
  display.clock.advance(lockWait - 1);
  await settled();
  display.storage.letGoOfLock();
  await settled();
  // The request's own timeout is the only one.
  assert.deepEqual([network.requests.length, display.clock.waiting()], [1, 1]);
  network.requests[0].reply(200, snapshotReply(june, display.clock.now()));
  await settled();
  display.clock.advance(14_999);
  await settled();
  assert.deepEqual([page.revealed(), page.saysNotShown(), network.requests.length], [true, false, 1]);
});

test("time that the display sleeps, or by which its clock is set, does not count as waiting for the lock", async () => {
  const display = wallDisplay();
  display.storage.holdLock();
  await settled();
  const { page } = display.openMonthView();
  display.clock.advance(20_000);
  display.clock.setBack(-2 * day);
  display.clock.sleep(2 * day);
  // As it wakes, the timer that came due meanwhile runs.
  display.clock.advance(60_000);
  await settled();
  assert.deepEqual([page.revealed(), page.saysNotShown()], [true, false]);
  display.clock.advance(lockWait);
  await settled();
  assert.deepEqual([page.revealed(), page.saysNotShown()], [false, true]);
});

test("a month view that is being left for the page the household pressed for does not say that its calendar is not shown while that page may still be arriving", async () => {
  const display = wallDisplay();
  display.storage.holdLock();
  await settled();
  const { page } = display.openMonthView();
  display.clock.advance(lockWait - 5_000);
  page.startLeaving();
  display.clock.advance(20_000);
  await settled();
  assert.equal(page.saysNotShown(), false);
  display.clock.advance(30_000);
  await settled();
  assert.equal(page.saysNotShown(), true);
});

for (const [what, view] of Object.entries({
  "an event's details": { kind: "event details", month: "2027-06", event: "event-7", revision: "revision-1", canEdit: true },
  "the meal plan": { kind: "meal plan", replyUrl: "/wall/meals/reply", revision: "1" },
  "the chores page": { kind: "chores" },
  "a list's page": { kind: "lists confirmation" },
} as unknown as Record<string, Parameters<typeof inMemoryPage>[0]>)) {
  test(`${what} goes to the disconnected calendar once another page has held the lock for two minutes, as when the browser refuses the lock`, async () => {
    const { storage, clock } = wallDisplay();
    storage.holdLock();
    await settled();
    const network = inMemoryNetwork(clock);
    const page = inMemoryPage(view);
    connectWallDisplay({ storage, clock, network, page });
    clock.advance(lockWait - 1);
    await settled();
    assert.deepEqual([page.instructions, network.requests.length], [["reveal"], 0]);
    clock.advance(1);
    await settled();
    assert.deepEqual([page.instructions.slice(0, 2), network.requests.length, clock.waiting()], [["reveal", "hide"], 0, 0]);
    assert.match(page.instructions[2], /^go to \/wall\/calendar\?disconnected=1/);
  });
}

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

// A profile filter set from another page of the same wall display, or a profile renamed, recoloured, added, moved or
// deleted in administration, changes the calendar revision the server answers with. This is the path by which the
// change reaches a month view that is already open: no other branch of the connection module is involved.
test("a month view whose snapshot reply carries another calendar revision, as after its display's profile filter or a profile changed elsewhere, reloads and keeps the filtered calendar", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  const filteredJune = '<p class="profile-filter-status">Hidden: events for Teen.</p><table><tr><td>Dentist</td></tr></table>';

  network.requests[1].reply(200, snapshotReply(filteredJune, noon + 15_000, "revision-filtered"));
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", "reload"]);
  assert.equal(display.snapshots.lastKept()?.calendarHtml, filteredJune);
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

test("a snapshot reply whose revision differs only because the navigation bar moved, with the calendar the same, reloads the address the month view is on", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();

  // The calendar is the one the page shows; only the revision, which covers the layout too, has changed.
  network.requests[1].reply(200, snapshotReply(june, noon + 15_000, "revision-after-the-navigation-bar-moved"));
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", "reload"]);
  assert.equal(moments[2].kept?.calendarHtml, june);
});

test("a month view of a month other than the current one reloads its own month's address when the reply's revision differs because the layout changed", async () => {
  const display = wallDisplay();
  const september = "<table><tr><td>School starts</td></tr></table>";
  const { network, moments } = display.openMonthView({ shows: { kind: "month", date: "2027-09-01" }, title: "September 2027", calendarHtml: september });
  await settled();
  network.requests[0].reply(200, { ...snapshotReply(september, display.clock.now()), month: "2027-09", title: "September 2027" });
  await settled();
  display.clock.advance(15_000);
  await settled();

  // A layout preset was saved: the calendar is the one the page shows, and only the revision has changed.
  network.requests[1].reply(200, { ...snapshotReply(september, noon + 15_000, "revision-after-a-layout-preset-was-saved"), month: "2027-09", title: "September 2027" });
  await settled();

  assert.deepEqual(network.requests.map(({ url }) => url), ["/wall/snapshot?month=2027-09", "/wall/snapshot?month=2027-09"]);
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", "reload"]);
  assert.equal(moments[2].kept?.month, "2027-09");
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

test("a month view that goes offline with no snapshot request in flight leaves for the disconnected calendar and leaves no timer waiting", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(5_000);
  await settled();

  network.goOffline();

  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedJune]);
  assert.equal(display.clock.waiting(), 0);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 1);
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
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", "hide", "reload"]);
});

// #56: the browser cancels a page's requests in flight when it starts to leave the page.
test("a snapshot request cancelled as the month view is about to leave is not a lost connection, and the navigation is left alone", async () => {
  const { display, network, page, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();

  page.startLeaving();
  network.requests[1].cancel();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
  assert.equal(page.revealed(), true);
  assert.equal(display.snapshots.wasDisconnected(), false);
});

test("a month view the browser did not leave after all asks again 3 seconds after the cancelled request and stays current", async () => {
  const { display, network, page, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  page.startLeaving();
  network.requests[1].cancel();
  await settled();

  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 2);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 3);

  // 30 seconds after the press the page is as live as before: a calendar that changed replaces it.
  network.requests[2].reply(200, snapshotReply(june, display.clock.now()));
  await settled();
  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
  display.clock.advance(15_000);
  await settled();
  assert.equal(network.requests.length, 4);
  network.requests[3].reply(200, snapshotReply(june, display.clock.now()));
  await settled();
  display.clock.advance(12_000);
  await settled();
  assert.equal(network.requests.length, 5);
  network.requests[4].reply(200, snapshotReply(juneWithSwimming, display.clock.now(), "revision-2"));
  await settled();
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", "reload"]);
});

// #59: a request in flight can also be answered between the browser saying the page is about to leave and its leaving.
test("a snapshot reply with a changed calendar revision that arrives as the month view is about to leave is shown for reading only, and neither reloads the page nor takes it anywhere", async () => {
  const { display, network, page, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();

  page.startLeaving();
  network.requests[1].reply(200, snapshotReply(juneWithSwimming, display.clock.now(), "revision-2"));
  await settled();

  // The navigation the household started is left alone.
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "show read-only June 2027"]);
  assert.equal(page.readOnly()?.calendarHtml, juneWithSwimming);
});

test("a snapshot reply that arrives as the month view is about to leave is kept, and the page asks again 3 seconds later, and follows such a reply from 30 seconds after the press", async () => {
  const { display, network, page, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  page.startLeaving();
  network.requests[1].reply(200, snapshotReply(juneWithSwimming, display.clock.now(), "revision-2"));
  await settled();

  assert.equal(display.snapshots.lastKept()?.calendarHtml, juneWithSwimming);
  assert.equal(display.snapshots.wasDisconnected(), false);

  // The browser did not leave after all: the page asks, and catches up once the page pressed for is not waited for any more.
  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 2);
  display.clock.advance(1);
  await settled();
  assert.equal(network.requests.length, 3);
  for (const [request, wait] of [[2, 15_000], [3, 12_000]] as const) {
    network.requests[request].reply(200, snapshotReply(juneWithSwimming, display.clock.now(), "revision-2"));
    await settled();
    assert.deepEqual(moments.map((each) => each.told), ["reveal", "show read-only June 2027"]);
    display.clock.advance(wait);
    await settled();
  }
  network.requests[4].reply(200, snapshotReply(juneWithSwimming, display.clock.now(), "revision-2"));
  await settled();
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "show read-only June 2027", "reload"]);
});

test("a reply saying the pairing is revoked that arrives as the month view is about to leave clears the kept snapshot and sends the display to pairing at once", async () => {
  const { display, network, page, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  assert.notEqual(display.snapshots.lastKept(), undefined);

  page.startLeaving();
  network.requests[1].reply(403, "<h1>Display access required</h1>");
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", "go to /wall"]);
  assert.equal(moments[2].kept, undefined);
  assert.equal(display.storage.entries.has(snapshotKey), false);
});

test("a month view about to leave for a page the server never answers with drops to the disconnected calendar with the first request that fails 30 seconds after the press", async () => {
  for (const serverIs of ["unreachable", "silent"] as const) {
    const { display, network, page, moments } = await refreshedMonthView();
    display.clock.advance(15_000);
    await settled();
    page.startLeaving();
    network.requests[1].cancel();
    await settled();

    let seconds = 0;
    for (; moments.length === 1 && seconds < 60; seconds++) {
      const asked = network.requests.length;
      display.clock.advance(1000);
      await settled();
      if (serverIs === "unreachable" && network.requests.length > asked) network.requests[asked].fail();
      await settled();
    }

    assert.equal(seconds, serverIs === "unreachable" ? 30 : 34, serverIs);
    assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedJune], serverIs);
    assert.equal(display.snapshots.wasDisconnected(), true, serverIs);
  }
});

/** A month view on which the household has pressed a link just after a check. The page it opens arrives slowly. */
async function leavingMonthView() {
  const left = await refreshedMonthView();
  left.page.startLeaving();
  /** Time passes, and the server is asked if it is time to. How many requests were sent by then. */
  const pass = async (time: number) => {
    left.display.clock.advance(time);
    await settled();
    return left.network.requests.length;
  };
  return { ...left, pass };
}

test("a check while the page the household pressed for is arriving replaces nothing with a changed calendar, and one 30 seconds after the press does", async () => {
  const { display, network, moments, pass } = await leavingMonthView();
  const changed = () => snapshotReply(juneWithSwimming, display.clock.now(), "revision-2");

  assert.equal(await pass(15_000), 2);
  network.requests[1].reply(200, changed());
  await settled();
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "show read-only June 2027"]);

  // The browser did not leave after all.
  assert.equal(await pass(14_999), 2);
  assert.equal(await pass(1), 3);
  network.requests[2].reply(200, changed());
  await settled();
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "show read-only June 2027", "reload"]);
});

test("a check that fails or is late while the page the household pressed for is arriving is not a lost connection, and one 30 seconds after the press is", async () => {
  for (const check of ["fails", "is late"] as const) {
    const { display, network, moments, pass } = await leavingMonthView();
    const goesWrong = async (request: number) => {
      if (check === "fails") network.requests[request].fail();
      else display.clock.advance(4_000);
      await settled();
    };

    assert.equal(await pass(15_000), 2, check);
    await goesWrong(1);
    assert.deepEqual(moments.map((each) => each.told), ["reveal"], check);
    assert.equal(display.snapshots.wasDisconnected(), false, check);

    assert.equal(await pass(15_000), 3, check);
    await goesWrong(2);
    assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedJune], check);
  }
});

test("what a check finds may no longer be shown is off the screen at once while the page the household pressed for is arriving, and the page is replaced 30 seconds after a press that came to nothing", async () => {
  const [busyOnly, empty] = ["<table><tr><td>Busy</td></tr></table>", "<table><tr><td></td></tr></table>"];
  for (const [what, calendarHtml] of [["the calendar is busy-only", busyOnly], ["the calendar is hidden", empty], ["a person is hidden", empty]]) {
    // The last answer: the calendar as it became, or as it was before.
    for (const last of [snapshotReply(calendarHtml, noon, "revision-2"), snapshotReply(june, noon)]) {
      const { network, page, moments, pass } = await leavingMonthView();
      await pass(15_000);
      network.requests[1].reply(200, snapshotReply(calendarHtml, noon + 15_000, "revision-2"));
      await settled();
      assert.equal(page.revealed(), false, what);
      assert.equal(page.readOnly()?.calendarHtml, calendarHtml, what);

      // The page pressed for can still come until then.
      assert.equal(await pass(14_999), 2, what);
      assert.deepEqual(moments.map((each) => each.told), ["reveal", "show read-only June 2027"], what);

      assert.equal(await pass(1), 3, what);
      network.requests[2].reply(200, last);
      await settled();
      assert.equal(moments.at(-1)?.told, "reload", what);
    }
  }
});

test("further presses do not put off a changed calendar or a lost server for longer than 30 seconds after the first", async () => {
  for (const every of [3, 10, 29]) {
    for (const [what, last] of [["changed", "reload"], ["lost", disconnectedJune]]) {
      const { display, network, page, moments, pass } = await leavingMonthView();
      let seconds = 0;
      while (seconds < 120 && moments.at(-1)?.told !== last) {
        const asked = network.requests.length;
        await pass(1000);
        seconds++;
        if (network.requests.length > asked) {
          if (what === "lost") network.requests[asked].fail();
          else network.requests[asked].reply(200, snapshotReply(juneWithSwimming, display.clock.now(), "revision-2"));
          await settled();
        }
        if (seconds % every === 0) page.startLeaving();
      }
      assert.equal(seconds, 30, `${what}, a press every ${every} seconds`);
    }
  }
});

test("a press after a check was followed has 30 seconds of its own", async () => {
  const { network, page, moments, pass } = await leavingMonthView();
  for (const [request, wait] of [[1, 15_000], [2, 15_000]] as const) {
    await pass(wait);
    network.requests[request].reply(200, snapshotReply(june, noon));
    await settled();
  }
  page.startLeaving();
  await pass(15_000);
  network.requests[3].fail();
  await settled();
  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
});

test("a check that finds the pairing revoked while the page the household pressed for is arriving takes the calendar away at once", async () => {
  const { display, network, moments, pass } = await leavingMonthView();
  assert.equal(await pass(15_000), 2);

  network.requests[1].reply(403, "<h1>Display access required</h1>");
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", "go to /wall"]);
  assert.equal(display.storage.entries.has(snapshotKey), false);
});

test("a snapshot reply whose body is cancelled as the month view is about to leave is not a lost connection, whichever the page hears of first", async () => {
  for (const first of ["about to leave", "the reply starts"] as const) {
    const { display, network, page, moments } = await refreshedMonthView();
    display.clock.advance(15_000);
    await settled();

    if (first === "about to leave") page.startLeaving();
    network.requests[1].startReply(200);
    await settled();
    if (first === "the reply starts") page.startLeaving();
    network.requests[1].cancel();
    await settled();

    assert.deepEqual(moments.map((each) => each.told), ["reveal"], first);
    assert.equal(display.snapshots.wasDisconnected(), false, first);
    display.clock.advance(3_000);
    await settled();
    assert.equal(network.requests.length, 3, first);
  }
});

test("a snapshot reply whose body stops arriving with the month view not about to leave is a lost connection", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();

  network.requests[1].startReply(200);
  await settled();
  network.requests[1].fail();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedJune]);
});

test("a request that fails with the month view not about to leave is a lost connection, as is one after the browser reports it is offline", async () => {
  const failed = await refreshedMonthView();
  failed.display.clock.advance(15_000);
  await settled();
  failed.network.requests[1].cancel();
  await settled();
  assert.deepEqual(failed.moments.map((each) => each.told), ["reveal", "hide", disconnectedJune]);

  const offline = await refreshedMonthView();
  offline.page.startLeaving();
  offline.network.goOffline();
  await settled();
  assert.deepEqual(offline.moments.map((each) => each.told), ["reveal", "hide", disconnectedJune]);
});

// #42: the server answered, so this is a server error and not a lost connection.
test("a snapshot reply that cannot be read as JSON leaves the month view as it is and the next request goes out 15 seconds later", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  const keptBefore = display.snapshots.lastKept();
  display.clock.advance(1_000);

  network.requests[1].reply(200, "<html>not a snapshot</html>");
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
  assert.equal(network.requests[2].sentAt, noon + 31_000);
  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
  assert.equal(display.snapshots.wasDisconnected(), false);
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

// #34: the disconnected calendar page.

const juneScreen = {
  title: "June 2027",
  tabTitle: "June 2027 \u00b7 OpenSkyframe",
  message: "Disconnected \u00b7 Calendar read-only",
  calendar: { refreshedAt: noon - 5_000, displayTimeAtRefresh: noon - 6_000, html: june, perimeterHtml: "", shows: { kind: "month", date: "2027-06-01" }, householdTimezone: undefined },
  canRetry: true,
};
const connectionLost = {
  title: "Connection lost",
  tabTitle: "Connection lost \u00b7 OpenSkyframe",
  message: "The local server is unreachable.",
  calendar: undefined,
  canRetry: true,
};
const reconnecting = { title: "Reconnecting", tabTitle: undefined, message: "Checking calendar access\u2026", calendar: undefined, canRetry: false };
const showJune = "show June 2027: Disconnected \u00b7 Calendar read-only";
const showConnectionLost = "show Connection lost: The local server is unreachable.";
const showReconnecting = "show Reconnecting: Checking calendar access\u2026";

/** A wall display that kept June's snapshot, requested 6 seconds before `now` and refreshed by the server's clock at `refreshedAt`. */
async function displayWithSnapshot(now = noon, refreshedAt = now - 5_000) {
  const display = wallDisplay(now);
  await display.snapshots.keep(snapshotReply(june, refreshedAt), now - 6_000);
  return display;
}

test("a disconnected calendar page opened with a usable snapshot and no reachable server shows it read-only and marks the display disconnected", async () => {
  const display = await displayWithSnapshot();

  const { moments, page, network } = display.openDisconnectedPage();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showJune]);
  assert.deepEqual(moments[0].screen, juneScreen);
  assert.equal(moments[0].markedDisconnected, true);
  network.requests[0].fail();
  await settled();
  assert.deepEqual(page.screen(), juneScreen);
});

test("a disconnected calendar page opened with nothing kept shows the connection-loss screen and no calendar", async () => {
  const display = wallDisplay();

  const { moments, page } = display.openDisconnectedPage();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showConnectionLost]);
  assert.deepEqual(page.screen(), connectionLost);
  assert.equal(moments[0].markedDisconnected, true);
});

test("a disconnected calendar page opened with a corrupt snapshot shows the connection-loss screen and removes what was kept", async () => {
  const display = await displayWithSnapshot();
  display.storage.setItem(snapshotKey, display.storage.getItem(snapshotKey)?.slice(0, -10) ?? "");

  const { moments, page } = display.openDisconnectedPage();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showConnectionLost]);
  assert.deepEqual(page.screen(), connectionLost);
  assert.equal(display.storage.entries.has(snapshotKey), false);
});

test("a disconnected calendar page opened in a browser that refuses storage shows the connection-loss screen and no calendar", async () => {
  const display = await displayWithSnapshot();
  display.storage.refuse();

  const { moments, page } = display.openDisconnectedPage();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showConnectionLost]);
  assert.deepEqual(page.screen(), connectionLost);
});

test("a disconnected calendar snapshot is shown until 24 hours after it was requested, then removed for the connection-loss screen", async () => {
  const display = await displayWithSnapshot();
  const { moments, page } = display.openDisconnectedPage();
  await settled();

  // Requested 6 seconds before the page opened.
  for (let passed = 0; passed < day - 6_001; passed += 60_000) {
    display.clock.advance(Math.min(60_000, day - 6_001 - passed));
    await settled();
  }

  assert.equal(display.clock.now(), noon - 6_000 + day - 1);
  assert.deepEqual(page.screen(), juneScreen);
  assert.equal(display.snapshots.lastKept()?.calendarHtml, june);

  display.clock.advance(1);
  await settled();

  assert.deepEqual(page.screen(), connectionLost);
  assert.deepEqual(moments.map((each) => each.told), [showJune, showConnectionLost]);
  assert.equal(moments[1].at, noon - 6_000 + day);
  assert.equal(display.storage.entries.has(snapshotKey), false);
});

for (const [serverClock, ahead] of [["an hour ahead of", 3_600_000], ["an hour behind", -3_600_000]] as const) {
  test(`a disconnected calendar snapshot from a server whose clock is ${serverClock} the wall display's lasts the same 24 hours on the display's clock`, async () => {
    const display = await displayWithSnapshot(noon, noon + ahead);
    const { moments, page } = display.openDisconnectedPage();
    await settled();
    assert.equal(page.screen()?.calendar?.refreshedAt, noon + ahead);

    for (let passed = 0; passed < day - 6_001; passed += 60_000) {
      display.clock.advance(Math.min(60_000, day - 6_001 - passed));
      await settled();
    }

    assert.equal(display.clock.now(), noon - 6_000 + day - 1);
    assert.equal(page.screen()?.calendar?.html, june);

    display.clock.advance(1);
    await settled();

    assert.deepEqual(page.screen(), connectionLost);
    assert.equal(moments.at(-1)?.at, noon - 6_000 + day);
    assert.equal(display.storage.entries.has(snapshotKey), false);
  });
}

test("a disconnected calendar page finds the wall display's clock set back at its next check, shows the connection-loss screen and removes the snapshot", async () => {
  const display = await displayWithSnapshot();
  const { moments, page } = display.openDisconnectedPage();
  await settled();
  display.clock.advance(10_000);

  // The clock still reads later than at the last check, so only the time that has really passed gives this away.
  display.clock.setBack(1_001);
  await settled();
  assert.deepEqual(page.screen(), juneScreen);
  display.clock.advance(50_000);
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showJune, showConnectionLost]);
  assert.deepEqual(page.screen(), connectionLost);
  assert.equal(display.storage.entries.has(snapshotKey), false);
});

test("a disconnected calendar page does not treat its clock set back by one second as set back", async () => {
  const display = await displayWithSnapshot();
  const { moments, page } = display.openDisconnectedPage();
  await settled();
  display.clock.advance(10_000);

  display.clock.setBack(1_000);
  display.clock.advance(50_000);
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showJune]);
  assert.deepEqual(page.screen(), juneScreen);
});

test("two disconnected calendar pages of one wall display whose clocks differ by a millisecond both show the snapshot after each has checked it", async () => {
  const display = await displayWithSnapshot();
  const first = display.openDisconnectedPage();
  await settled();
  assert.equal(display.snapshots.lastKept()?.checkedAt, noon);

  // The second page's clock reads a millisecond before the check the first page has just recorded.
  const second = display.openDisconnectedPage("2027-06", display.clock.readingBehind(1));
  await settled();

  assert.deepEqual(second.moments.map((each) => each.told), [showJune]);
  assert.deepEqual(second.page.screen(), juneScreen);
  assert.equal(display.snapshots.lastKept()?.checkedAt, noon);

  display.clock.advance(60_000);
  await settled();
  assert.deepEqual(first.moments.map((each) => each.told), [showJune]);
  assert.deepEqual(first.page.screen(), juneScreen);
  assert.deepEqual(second.moments.map((each) => each.told), [showJune]);
  assert.deepEqual(second.page.screen(), juneScreen);
  assert.equal(display.snapshots.lastKept()?.checkedAt, noon + 60_000);
});

test("each check of a disconnected calendar snapshot records when it looked, so a clock set back while no page was open loses the snapshot", async () => {
  const display = await displayWithSnapshot();
  const first = display.openDisconnectedPage();
  await settled();
  display.clock.advance(60_000);
  await settled();
  assert.equal(display.snapshots.lastKept()?.checkedAt, noon + 60_000);
  assert.equal(display.snapshots.lastKept()?.requestedAt, noon - 6_000);
  assert.deepEqual(first.moments.map((each) => each.told), [showJune]);

  display.clock.setBack(30_000);
  const reopened = display.openDisconnectedPage();
  await settled();

  assert.deepEqual(reopened.page.screen(), connectionLost);
  assert.equal(display.storage.entries.has(snapshotKey), false);
});

test("when the server answers that the wall display is paired, the disconnected calendar is taken off the screen, then the snapshot is cleared, then the display goes to the live calendar for the snapshot's month", async () => {
  const display = await displayWithSnapshot();
  const { moments, network, page } = display.openDisconnectedPage("2027-03");
  await settled();
  assert.deepEqual(network.requests.map((request) => [request.url, request.timeout]), [["/wall/pairing-status", 4000]]);

  network.requests[0].reply(200);
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showJune, showReconnecting, "go to /wall/calendar?month=2027-06"]);
  assert.deepEqual(moments[1].screen, reconnecting);
  assert.equal(moments[1].kept?.calendarHtml, june);
  assert.equal(moments[2].kept, undefined);
  assert.equal(moments[2].markedDisconnected, false);
  assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Dentist/);
  assert.deepEqual(page.screen(), reconnecting);
  display.clock.advance(60_000);
  await settled();
  assert.equal(network.requests.length, 1);
  assert.equal(display.clock.waiting(), 0);
});

test("a paired wall display whose snapshot is gone reconnects to the month in the page's address, or to the calendar when that is no month", async () => {
  const display = wallDisplay();
  const march = display.openDisconnectedPage("2027-03");
  const unreadable = display.openDisconnectedPage("2027-3\"><script>");
  const unnamed = display.openDisconnectedPage(null);
  await settled();

  for (const { network } of [march, unreadable, unnamed]) network.requests[0].reply(200);
  await settled();

  assert.equal(march.moments.at(-1)?.told, "go to /wall/calendar?month=2027-03");
  assert.equal(unreadable.moments.at(-1)?.told, "go to /wall/calendar");
  assert.equal(unnamed.moments.at(-1)?.told, "go to /wall/calendar");
});

// #411: the server lost again just after it returned.

/** A disconnected calendar page that was answered that the wall display is paired, and has cleared up to leave. */
async function reconnectedDisplay() {
  const display = await displayWithSnapshot();
  const { network } = display.openDisconnectedPage();
  await settled();
  network.requests[0].reply(200);
  await settled();
  return display;
}

test("the live calendar a reconnect returns to, started in the same millisecond as the clearing, has kept its own calendar before its first request is answered", async () => {
  const display = await reconnectedDisplay();

  const { network } = display.openMonthView({ calendarHtml: juneWithSwimming, requestedAt: display.clock.now() });
  await settled();

  const kept = display.snapshots.lastKept();
  assert.equal(kept?.calendarHtml, juneWithSwimming);
  assert.equal(network.requests[0].url, "/wall/snapshot?month=2027-06");
});

// Firefox gives both of its clocks to the whole millisecond, so a page's start read from them can come out a few
// milliseconds earlier than it was: in a run of eight returns, as much as one before the clearing.
test("the live calendar a reconnect returns to keeps its own calendar when its start reads 3 milliseconds before the clearing", async () => {
  const display = await reconnectedDisplay();

  display.openMonthView({ calendarHtml: juneWithSwimming, requestedAt: display.clock.now() - 3 });
  await settled();

  assert.equal(display.snapshots.lastKept()?.calendarHtml, juneWithSwimming);
});

test("a wall display that loses the server again before the returning live calendar's first request is answered shows that calendar on the disconnected calendar page", async () => {
  const display = await reconnectedDisplay();
  const live = display.openMonthView({ calendarHtml: juneWithSwimming, requestedAt: display.clock.now() });
  await settled();

  live.network.requests[0].fail();
  await settled();
  assert.equal(live.moments.at(-1)?.told, disconnectedJune);
  const { page } = display.openDisconnectedPage();
  await settled();

  assert.equal(page.screen()?.title, "June 2027");
  assert.equal(page.screen()?.calendar?.html, juneWithSwimming);
});

test("after a reconnect, a calendar asked for before it, while the server was lost, is neither kept nor shown", async () => {
  const display = await reconnectedDisplay();
  const asked = display.clock.now() - 1_000;

  assert.equal(await display.snapshots.keep(snapshotReply(privateJune, asked), asked, true), false);
  const { moment } = display.openMonthView({ calendarHtml: privateJune, requestedAt: asked });
  await settled();

  assert.equal(moment("reveal")[0]?.kept, undefined);
  assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Private appointment/);
});

test("after a revoked pairing, a calendar asked for in the same millisecond as the clearing, or earlier, is refused", async () => {
  const display = await displayWithSnapshot();
  const { network } = display.openDisconnectedPage();
  await settled();
  network.requests[0].reply(410);
  await settled();
  const now = display.clock.now();

  for (const asked of [now, now - 1]) {
    assert.equal(await display.snapshots.keep(snapshotReply(privateJune, asked), asked, true), false, String(asked - now));
  }
  assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Private appointment/);
});

// #129: the disconnected calendar snapshot of whichever calendar view the wall display last showed.

const agenda = "<ol class=\"agenda\"><li><h2><time datetime=\"2027-06-10\">Thursday, June 10</time></h2></li></ol>";
const agendaShown = { kind: "agenda", date: "2027-06-10" } as const;
const agendaTitle = "June 10 – July 7, 2027";
const disconnectedAgenda = "go to /wall/calendar?disconnected=1&view=agenda&date=2027-06-10";
const showAgenda = `show ${agendaTitle}: Disconnected · Calendar read-only`;

/** What the server answers a snapshot request for the agenda of the 28 dates from June 10 with. */
function agendaReply(refreshedAt: number, revision = "revision-1") {
  return {
    version: 1, title: agendaTitle, view: "agenda", date: "2027-06-10", calendarHtml: agenda,
    refreshedAt, expiresAt: refreshedAt + day, canEdit: true, revision,
  };
}

/** A wall display that kept the agenda's snapshot, requested 6 seconds before `now` and refreshed 5 seconds before it. */
async function displayWithAgenda(now = noon) {
  const display = wallDisplay(now);
  assert.equal(await display.snapshots.keep(agendaReply(now - 5_000), now - 6_000), true);
  return display;
}

test("a live agenda view has kept its own calendar, without links, with its view and date as it asks the server for the first time, and a lost connection sends the display to the disconnected page of that agenda", async () => {
  const display = wallDisplay();
  const { moments, moment, network, keptAtRequest } = display.openMonthView({ shows: agendaShown, title: agendaTitle, calendarHtml: agenda });
  await settled();

  const [kept] = keptAtRequest;
  assert.equal(kept?.view, "agenda");
  assert.equal(kept?.date, "2027-06-10");
  assert.equal(kept?.month, undefined);
  assert.equal(kept?.title, agendaTitle);
  assert.equal(kept?.calendarHtml, agenda);
  assert.doesNotMatch(kept.calendarHtml, /<a\b/);

  network.requests[0].fail();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedAgenda]);
  assert.equal(moment(disconnectedAgenda)[0].markedDisconnected, true);
  assert.equal(moment(disconnectedAgenda)[0].kept?.view, "agenda");
});

test("a disconnected calendar page shows the kept agenda with its title, refresh time and \"Disconnected · Calendar read-only\", until 24 hours after the request that fetched it", async () => {
  const display = await displayWithAgenda();
  const { moments, page } = display.openDisconnectedPage(agendaShown);
  await settled();

  const agendaScreen = {
    title: agendaTitle,
    tabTitle: agendaTitle + " · OpenSkyframe",
    message: "Disconnected · Calendar read-only",
    calendar: { refreshedAt: noon - 5_000, displayTimeAtRefresh: noon - 6_000, html: agenda, perimeterHtml: "", shows: agendaShown, householdTimezone: undefined },
    canRetry: true,
  };
  assert.deepEqual(moments.map((each) => each.told), [showAgenda]);
  assert.deepEqual(page.screen(), agendaScreen);

  // Requested 6 seconds before the page opened.
  for (let passed = 0; passed < day - 6_001; passed += 60_000) {
    display.clock.advance(Math.min(60_000, day - 6_001 - passed));
    await settled();
  }
  assert.deepEqual(page.screen(), agendaScreen);

  display.clock.advance(1);
  await settled();

  assert.deepEqual(page.screen(), connectionLost);
  assert.deepEqual(moments.map((each) => each.told), [showAgenda, showConnectionLost]);
  assert.equal(moments[1].at, noon - 6_000 + day);
  assert.equal(display.storage.entries.has(snapshotKey), false);
});

test("when the server answers that the wall display is paired, the snapshot of the agenda is cleared and the display goes to the live agenda at the kept date", async () => {
  // The page's own address names another view: the kept snapshot decides where the display goes.
  for (const address of [agendaShown, "2027-03"] as const) {
    const display = await displayWithAgenda();
    const { moments, network } = display.openDisconnectedPage(address);
    await settled();

    network.requests[0].reply(200);
    await settled();

    const toAgenda = "go to /wall/calendar?view=agenda&date=2027-06-10";
    assert.deepEqual(moments.map((each) => each.told), [showAgenda, showReconnecting, toAgenda], String(address));
    assert.equal(moments[1].kept?.calendarHtml, agenda);
    assert.equal(moments[2].kept, undefined);
    assert.equal(moments[2].markedDisconnected, false);
    assert.equal(display.storage.entries.has(snapshotKey), false);
  }
});

for (const [answer, status] of [
  ["that pairing is still pending", 204], ["that the display is not paired", 410], ["that the display has no access", 403],
] as const) {
  test(`when the server answers ${answer}, the snapshot of the agenda is cleared and the display goes to pairing`, async () => {
    const display = await displayWithAgenda();
    const { moments, network, page } = display.openDisconnectedPage(agendaShown);
    await settled();

    network.requests[0].reply(status);
    await settled();

    assert.equal(page.draftsForgotten(), true);
    assert.deepEqual(moments.map((each) => each.told), [showAgenda, showReconnecting, "go to /wall"]);
    assert.equal(moments[2].kept, undefined);
    assert.equal(display.storage.entries.has(snapshotKey), false);
  });
}

/** A snapshot as a wall display stores it, requested 6 seconds before noon, with `naming` in place of `month`. */
function storedSnapshot(naming: Record<string, unknown>) {
  const { month: _, ...rest } = snapshotReply(june, noon - 5_000);
  const { canEdit: _canEdit, revision: _revision, ...kept } = rest;
  return JSON.stringify({ ...kept, ...naming, requestedAt: noon - 6_000, checkedAt: noon - 6_000 });
}

test("a snapshot kept before calendar views were named, with a month and no view, is shown and reconnected as that month's view", async () => {
  const display = wallDisplay();
  display.storage.setItem(snapshotKey, storedSnapshot({ month: "2027-06" }));
  const { moments, network, page } = display.openDisconnectedPage(agendaShown);
  await settled();

  assert.deepEqual(page.screen(), juneScreen);
  network.requests[0].reply(200);
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showJune, showReconnecting, "go to /wall/calendar?month=2027-06"]);
});

for (const [kept, naming] of [
  ["whose view is no known kind", { view: "fortnight", date: "2027-06-10" }],
  ["whose view is not text", { view: ["agenda"], date: "2027-06-10" }],
  ["whose date is no calendar date", { view: "agenda", date: "2027-06-31" }],
  ["whose date is written another way", { view: "agenda", date: "2027-6-10" }],
  ["whose date lies outside the years a wall display can show", { view: "agenda", date: "0999-12-31" }],
  ["with a view and no date", { view: "agenda" }],
  ["with a date and no view", { date: "2027-06-10" }],
  ["with a view and a month", { view: "agenda", date: "2027-06-10", month: "2027-06" }],
] as const) {
  test(`a kept snapshot ${kept} is not shown: the disconnected calendar page shows the connection-loss screen`, async () => {
    const display = wallDisplay();
    display.storage.setItem(snapshotKey, storedSnapshot(naming));
    const { moments, page } = display.openDisconnectedPage(agendaShown);
    await settled();

    assert.deepEqual(moments.map((each) => each.told), [showConnectionLost]);
    assert.deepEqual(page.screen(), connectionLost);
    assert.equal(display.storage.entries.has(snapshotKey), false);
    // Nor is a reply that names a view so kept.
    const { view: _view, date: _date, ...unnamed } = agendaReply(noon);
    assert.equal(await wallDisplay().snapshots.keep({ ...unnamed, ...naming }, noon - 1), false);
  });
}

// #48: a 403 means the wall display has no access, as a 410 does.
for (const [answer, status] of [
  ["that pairing is still pending", 204], ["that the display is not paired", 410], ["that the display has no access", 403],
] as const) {
  test(`when the server answers ${answer}, the disconnected calendar is taken off the screen, then the snapshot is cleared, then the display goes to pairing`, async () => {
    const display = await displayWithSnapshot();
    const { moments, network, page } = display.openDisconnectedPage();
    await settled();

    network.requests[0].reply(status);
    await settled();

    assert.deepEqual(moments.map((each) => each.told), [showJune, showReconnecting, "go to /wall"]);
    assert.deepEqual(moments[1].screen, reconnecting);
    assert.equal(moments[1].kept?.calendarHtml, june);
    assert.equal(moments[2].kept, undefined);
    assert.equal(moments[2].markedDisconnected, false);
    assert.equal(display.storage.entries.has(snapshotKey), false);
    assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Dentist/);
    assert.deepEqual(page.screen(), reconnecting);
    // No further attempt is made and no retry is left waiting.
    assert.equal(display.clock.waiting(), 0);
    display.clock.advance(60_000);
    await settled();
    assert.equal(network.requests.length, 1);
    assert.equal(display.clock.waiting(), 0);
    assert.equal(moments.length, 3);
  });
}

// #48: only 200, 204, 403 and 410 answer the question. Any other status keeps the snapshot.
for (const status of [500, 404]) {
  test(`when the server answers the pairing-status request with ${status}, the disconnected calendar snapshot stays on screen, nothing is cleared, and the next attempt is made 3 seconds later`, async () => {
    const display = await displayWithSnapshot();
    const { moments, network, page } = display.openDisconnectedPage();
    await settled();
    const kept = display.storage.getItem(snapshotKey);

    network.requests[0].reply(status, "<h1>Something went wrong</h1>");
    await settled();

    assert.deepEqual(moments.map((each) => each.told), [showJune]);
    assert.deepEqual(page.screen(), juneScreen);
    assert.equal(display.storage.getItem(snapshotKey), kept);
    assert.equal(display.snapshots.wasDisconnected(), true);
    display.clock.advance(2_999);
    await settled();
    assert.equal(network.requests.length, 1);
    display.clock.advance(1);
    await settled();
    assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 3_000]);
  });
}

test("while the server does not answer, the disconnected calendar snapshot stays on screen and the next attempt is made 3 seconds after each failure", async () => {
  const display = await displayWithSnapshot();
  const { moments, network, page } = display.openDisconnectedPage();
  await settled();

  network.requests[0].fail();
  await settled();
  assert.deepEqual(page.screen(), juneScreen);
  display.clock.advance(2_999);
  await settled();
  assert.equal(network.requests.length, 1);
  display.clock.advance(1);
  await settled();
  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 3_000]);

  // No reply at all: the attempt is given up after 4 seconds, and the next follows 3 seconds after that.
  display.clock.advance(3_999);
  await settled();
  assert.equal(network.requests.length, 2);
  display.clock.advance(1);
  await settled();
  display.clock.advance(3_000);
  await settled();
  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 3_000, noon + 10_000]);

  network.requests[2].reply(500, "<h1>Something went wrong</h1>");
  await settled();
  assert.deepEqual(page.screen(), juneScreen);
  display.clock.advance(3_000);
  await settled();
  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 3_000, noon + 10_000, noon + 13_000]);

  assert.deepEqual(moments.map((each) => each.told), [showJune]);
  assert.equal(display.snapshots.lastKept()?.calendarHtml, june);
  assert.equal(display.snapshots.wasDisconnected(), true);
});

test("the browser reporting that it is online makes the disconnected calendar page look for the server at once", async () => {
  const display = await displayWithSnapshot();
  const { network } = display.openDisconnectedPage();
  await settled();
  network.requests[0].fail();
  await settled();
  display.clock.advance(1_000);

  network.comeOnline();

  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 1_000]);
  assert.equal(network.requests[1].url, "/wall/pairing-status");
});

test("pressing \"Try again\" makes the disconnected calendar page look for the server at once", async () => {
  const display = await displayWithSnapshot();
  const { network, page } = display.openDisconnectedPage();
  await settled();
  network.requests[0].fail();
  await settled();
  display.clock.advance(1_000);

  page.pressTryAgain();

  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 1_000]);
  assert.equal(network.requests[1].url, "/wall/pairing-status");
});

test("the disconnected calendar page never has more than one attempt to reach the server in flight, and one retry pending after it", async () => {
  const display = await displayWithSnapshot();
  const { network, page } = display.openDisconnectedPage();
  await settled();

  network.comeOnline();
  page.pressTryAgain();
  display.clock.advance(3_500);
  await settled();
  assert.equal(network.requests.length, 1);

  network.requests[0].fail();
  await settled();
  display.clock.advance(1_000);
  page.pressTryAgain();
  await settled();
  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon + 0, noon + 4_500]);

  // The retry that was waiting when "Try again" was pressed does not go out beside this attempt.
  display.clock.advance(3_900);
  await settled();
  assert.equal(network.requests.length, 2);
  network.requests[1].fail();
  await settled();
  display.clock.advance(3_000);
  await settled();
  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon + 0, noon + 4_500, noon + 11_400]);
  // The attempt in flight and the next look at the snapshot's expiry: no second retry is waiting.
  assert.equal(display.clock.waiting(), 2);
});

// #47: an attempt the household asked for with "Try again" is shown from the press until it has its outcome.

const checkingAccess = "Checking calendar access…";
const juneWhileAsked = { ...juneScreen, message: checkingAccess, canRetry: false };
const connectionLostWhileAsked = { ...connectionLost, message: checkingAccess, canRetry: false };
const showJuneWhileAsked = "show June 2027: Checking calendar access…";
const showConnectionLostWhileAsked = "show Connection lost: Checking calendar access…";

test("a disconnected calendar page whose first attempt is in flight, with no press, reads \"Disconnected · Calendar read-only\" and \"Try again\" can be pressed", async () => {
  const display = await displayWithSnapshot();

  const { moments, network, page } = display.openDisconnectedPage();
  await settled();

  assert.equal(network.requests.length, 1);
  assert.deepEqual(moments.map((each) => each.told), [showJune]);
  assert.equal(page.screen()?.message, "Disconnected · Calendar read-only");
  assert.equal(page.screen()?.canRetry, true);
});

test("\"Try again\" pressed while an attempt is in flight sends no second request, and from the press the snapshot's title and calendar stay, the message is \"Checking calendar access…\" and \"Try again\" cannot be pressed", async () => {
  const display = await displayWithSnapshot();
  const { moments, network, page } = display.openDisconnectedPage();
  await settled();
  display.clock.advance(1_000);

  page.pressTryAgain();

  assert.equal(network.requests.length, 1);
  assert.deepEqual(moments.map((each) => each.told), [showJune, showJuneWhileAsked]);
  assert.deepEqual(moments[1].screen, juneWhileAsked);
  assert.equal(moments[1].at, noon + 1_000);
  await settled();
  assert.equal(network.requests.length, 1);
  assert.deepEqual(page.screen(), juneWhileAsked);
});

test("\"Try again\" pressed while no attempt is in flight sends one request at once, and from the press the snapshot's title and calendar stay, the message is \"Checking calendar access…\" and \"Try again\" cannot be pressed", async () => {
  const display = await displayWithSnapshot();
  const { moments, network, page } = display.openDisconnectedPage();
  await settled();
  network.requests[0].fail();
  await settled();
  display.clock.advance(1_000);

  page.pressTryAgain();

  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 1_000]);
  assert.deepEqual(moments.map((each) => each.told), [showJune, showJuneWhileAsked]);
  assert.deepEqual(moments[1].screen, juneWhileAsked);
  assert.equal(moments[1].at, noon + 1_000);
  await settled();
  assert.equal(network.requests.length, 2);
  assert.deepEqual(page.screen(), juneWhileAsked);
});

for (const [when, inFlight] of [["an attempt was in flight at the first press", true], ["the first press started the attempt", false]] as const) {
  test(`a second press of "Try again" while it cannot be pressed sends nothing and changes nothing, when ${when}`, async () => {
    const display = await displayWithSnapshot();
    const { moments, network, page } = display.openDisconnectedPage();
    await settled();
    if (!inFlight) {
      network.requests[0].fail();
      await settled();
      display.clock.advance(1_000);
    }
    page.pressTryAgain();
    await settled();
    const requests = network.requests.length;
    const waiting = display.clock.waiting();
    assert.equal(page.screen()?.canRetry, false);

    page.pressTryAgain();
    await settled();

    assert.equal(network.requests.length, requests);
    assert.equal(display.clock.waiting(), waiting);
    assert.deepEqual(moments.map((each) => each.told), [showJune, showJuneWhileAsked]);
    assert.deepEqual(page.screen(), juneWhileAsked);
  });
}

/** The ways an attempt ends that keep the snapshot, each with how long the attempt took. */
const keepsSnapshot: [string, (opened: { display: ReturnType<typeof wallDisplay>; request: { reply(status: number, body?: unknown): void; fail(): void } }) => number][] = [
  ["fails", ({ request }) => { request.fail(); return 0; }],
  ["has no reply after 4 seconds", ({ display }) => { display.clock.advance(4_000); return 4_000; }],
  ["is answered 500", ({ request }) => { request.reply(500, "<h1>Something went wrong</h1>"); return 0; }],
];

for (const [outcome, end] of keepsSnapshot) {
  test(`when the attempt "Try again" asked for ${outcome}, at that moment the page reads "Disconnected · Calendar read-only" with the calendar and its refresh time, "Try again" can be pressed, and the next attempt goes out 3 seconds later`, async () => {
    const display = await displayWithSnapshot();
    const { moments, network, page } = display.openDisconnectedPage();
    await settled();
    network.requests[0].fail();
    await settled();
    display.clock.advance(1_000);
    page.pressTryAgain();
    await settled();

    const took = end({ display, request: network.requests[1] });
    await settled();

    assert.deepEqual(moments.map((each) => each.told), [showJune, showJuneWhileAsked, showJune]);
    assert.deepEqual(moments[2].screen, juneScreen);
    assert.equal(moments[2].at, noon + 1_000 + took);
    assert.deepEqual(page.screen(), juneScreen);
    assert.equal(display.snapshots.lastKept()?.calendarHtml, june);
    display.clock.advance(2_999);
    await settled();
    assert.equal(network.requests.length, 2);
    display.clock.advance(1);
    await settled();
    assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 1_000, noon + 4_000 + took]);
    // That attempt is one nobody asked for.
    assert.deepEqual(page.screen(), juneScreen);
  });

  test(`on a disconnected calendar page with no usable snapshot, the attempt "Try again" asked for is shown under "Connection lost" as "Checking calendar access…", and when it ${outcome} the message is "The local server is unreachable."`, async () => {
    const display = wallDisplay();
    const { moments, network, page } = display.openDisconnectedPage();
    await settled();
    network.requests[0].fail();
    await settled();
    display.clock.advance(1_000);

    page.pressTryAgain();

    assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 1_000]);
    assert.deepEqual(moments.map((each) => each.told), [showConnectionLost, showConnectionLostWhileAsked]);
    assert.deepEqual(moments[1].screen, connectionLostWhileAsked);
    await settled();
    page.pressTryAgain();
    await settled();
    assert.equal(network.requests.length, 2);
    assert.deepEqual(page.screen(), connectionLostWhileAsked);

    const took = end({ display, request: network.requests[1] });
    await settled();

    assert.deepEqual(moments.map((each) => each.told), [showConnectionLost, showConnectionLostWhileAsked, showConnectionLost]);
    assert.deepEqual(moments[2].screen, connectionLost);
    assert.equal(moments[2].at, noon + 1_000 + took);
    display.clock.advance(3_000);
    await settled();
    assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 1_000, noon + 4_000 + took]);
  });
}

test("when the attempt \"Try again\" asked for is answered that the wall display is paired, the calendar is removed for \"Reconnecting\", then the snapshot is cleared, then the display goes to the live calendar, and \"Try again\" cannot be pressed from the press onwards", async () => {
  const display = await displayWithSnapshot();
  const { moments, network, page } = display.openDisconnectedPage();
  await settled();
  page.pressTryAgain();
  await settled();

  network.requests[0].reply(200);
  await settled();
  page.pressTryAgain();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showJune, showJuneWhileAsked, showReconnecting, "go to /wall/calendar?month=2027-06"]);
  assert.deepEqual(moments[2].screen, reconnecting);
  assert.equal(moments[2].kept?.calendarHtml, june);
  assert.equal(moments[3].kept, undefined);
  assert.equal(moments[3].markedDisconnected, false);
  assert.deepEqual(moments.slice(1).map((each) => each.screen?.canRetry), [false, false, false]);
  assert.deepEqual(page.screen(), reconnecting);
  assert.equal(network.requests.length, 1);
  assert.equal(display.clock.waiting(), 0);
});

test("an attempt made on the online signal, and the one made every 3 seconds, do not change the disconnected calendar page while they are in flight", async () => {
  const display = await displayWithSnapshot();
  const { moments, network, page } = display.openDisconnectedPage();
  await settled();
  network.requests[0].fail();
  await settled();
  display.clock.advance(1_000);

  network.comeOnline();
  await settled();
  assert.equal(network.requests.length, 2);
  assert.deepEqual(page.screen(), juneScreen);
  display.clock.advance(3_999);
  await settled();
  assert.deepEqual(page.screen(), juneScreen);
  network.requests[1].fail();
  await settled();

  display.clock.advance(3_000);
  await settled();
  assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 1_000, noon + 7_999]);
  assert.deepEqual(page.screen(), juneScreen);
  display.clock.advance(3_999);
  await settled();
  assert.deepEqual(page.screen(), juneScreen);
  assert.deepEqual(moments.map((each) => each.told), [showJune]);
});

for (const [ending, end] of [
  ["its 24 hours run out", (display) => display.clock.advance(2_000)],
  ["another page of the wall display clears it", (display) => { display.clock.advance(2_000); display.storage.clearedElsewhere(); }],
] as [string, (display: ReturnType<typeof wallDisplay>) => void][]) {
  test(`a disconnected calendar snapshot is taken off the screen at the moment ${ending} during an attempt "Try again" asked for, and "Try again" still cannot be pressed until the attempt has its outcome`, async () => {
    const display = wallDisplay();
    // Requested 24 hours less 2 seconds ago, or a minute ago for the snapshot another page clears.
    const requestedAt = ending.startsWith("its 24 hours") ? noon - day + 2_000 : noon - 60_000;
    await display.snapshots.keep(snapshotReply(june, noon - 5_000), requestedAt);
    const { moments, network, page } = display.openDisconnectedPage();
    await settled();
    page.pressTryAgain();
    await settled();
    assert.deepEqual(page.screen(), { ...juneWhileAsked, calendar: { ...juneScreen.calendar, displayTimeAtRefresh: requestedAt } });

    end(display);
    await settled();

    assert.deepEqual(moments.map((each) => each.told), [showJune, showJuneWhileAsked, showConnectionLostWhileAsked]);
    assert.deepEqual(moments[2].screen, connectionLostWhileAsked);
    assert.equal(moments[2].at, noon + 2_000);
    assert.equal(display.storage.entries.has(snapshotKey), false);
    page.pressTryAgain();
    await settled();
    assert.equal(network.requests.length, 1);
    assert.deepEqual(page.screen(), connectionLostWhileAsked);

    network.requests[0].fail();
    await settled();
    assert.deepEqual(page.screen(), connectionLost);
    assert.equal(moments.at(-1)?.at, noon + 2_000);
  });
}

test("once reconnecting has begun, neither an expiry check nor a storage change, of one key or of all, redraws the disconnected calendar page", async () => {
  const display = await displayWithSnapshot();
  const { moments, network, page } = display.openDisconnectedPage();
  await settled();

  // The reply and a check that the page was shown both arrive before the page gets to clear the snapshot.
  network.requests[0].reply(200);
  page.show();
  await settled();
  page.changeVisibility();
  display.storage.changedElsewhere(invalidationKey);
  display.storage.changedElsewhere(snapshotKey);
  display.storage.clearedElsewhere();
  network.comeOnline();
  page.pressTryAgain();
  display.clock.advance(day);
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showJune, showReconnecting, "go to /wall/calendar?month=2027-06"]);
  assert.deepEqual(page.screen(), reconnecting);
  assert.equal(network.requests.length, 1);
});

test("a disconnected calendar page stops showing the snapshot when another page of the wall display clears it", async () => {
  const display = await displayWithSnapshot();
  const { moments, page } = display.openDisconnectedPage();
  await settled();
  display.clock.advance(1_000);

  display.openPageWithoutAccess();
  await settled();
  assert.deepEqual(page.screen(), juneScreen);
  display.storage.changedElsewhere(invalidationKey);
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showJune, showConnectionLost]);
  assert.equal(moments[1].at, noon + 1_000);
  assert.deepEqual(page.screen(), connectionLost);
});

test("a disconnected calendar page shows the connection-loss screen at the moment another page of the wall display clears all storage", async () => {
  const display = await displayWithSnapshot();
  const { moments, page } = display.openDisconnectedPage();
  await settled();
  display.clock.advance(1_000);
  assert.deepEqual(page.screen(), juneScreen);

  display.storage.clearedElsewhere();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showJune, showConnectionLost]);
  assert.equal(moments[1].at, noon + 1_000);
  assert.deepEqual(page.screen(), connectionLost);
});

test("a disconnected calendar page does not look at its snapshot when another page changes an unrelated key", async () => {
  const display = await displayWithSnapshot();
  const { moments, page } = display.openDisconnectedPage();
  await settled();
  // Past its 24 hours with no timer run: a check now would take the calendar off the screen.
  display.clock.setBack(-day);

  display.storage.setItem("something-else", "1");
  display.storage.changedElsewhere("something-else");
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showJune]);
  assert.deepEqual(page.screen(), juneScreen);
});

test("opening a page shown to a wall display without access clears the snapshot, and a reply to a request a live page made before that stores nothing", async () => {
  const { display, network, moments } = await refreshedMonthView();
  display.clock.advance(15_000);
  await settled();
  assert.equal(display.snapshots.lastKept()?.calendarHtml, june);
  display.clock.advance(100);

  const page = display.openPageWithoutAccess();
  await settled();

  assert.equal(display.snapshots.lastKept(), undefined);
  assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Dentist/);
  assert.deepEqual(page.instructions, []);

  display.clock.advance(100);
  network.requests[1].reply(200, snapshotReply(juneWithSwimming, noon + 15_000, "revision-2"));
  await settled();

  assert.equal(display.snapshots.lastKept(), undefined);
  assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Dentist|Swimming/);
  assert.deepEqual(moments.map((each) => each.told), ["reveal"]);
});

test("a page shown to a wall display without access clears a snapshot the display was never marked disconnected with, and one it was", async () => {
  const connected = await displayWithSnapshot();
  const disconnected = await displayWithSnapshot();
  disconnected.snapshots.markDisconnected();

  connected.openPageWithoutAccess();
  disconnected.openPageWithoutAccess();
  await settled();

  assert.equal(connected.storage.entries.has(snapshotKey), false);
  assert.equal(disconnected.storage.entries.has(snapshotKey), false);
  assert.equal(disconnected.snapshots.wasDisconnected(), false);
});

test("a disconnected calendar page looks at its snapshot again when the browser has shown it and when its visibility changes", async () => {
  for (const happen of ["show", "changeVisibility"] as const) {
    const display = await displayWithSnapshot();
    const { moments, page } = display.openDisconnectedPage();
    await settled();
    // Past its 24 hours with no timer run, as on a wall display that slept.
    display.clock.setBack(-day);

    page[happen]();
    await settled();

    assert.deepEqual(moments.map((each) => each.told), [showJune, showConnectionLost], happen);
    assert.equal(display.storage.entries.has(snapshotKey), false, happen);
  }
});

// #56: only a live wall page acts on it. The snapshot is looked at again when the page is shown or its timer comes due.
test("a disconnected calendar page about to leave draws nothing and asks nothing, shown or put away", async () => {
  for (const putAway of [false, true]) {
    const display = await displayWithSnapshot();
    const { moments, page, network } = display.openDisconnectedPage();
    await settled();
    if (putAway) page.putAway();
    const told = moments.length;
    const asked = network.requests.length;
    // Past its 24 hours with no timer run: looking at the snapshot now would blank the calendar.
    display.clock.setBack(-day);

    page.startLeaving();
    await settled();

    assert.equal(moments.length, told);
    assert.equal(network.requests.length, asked);
    assert.equal(display.storage.entries.has(snapshotKey), true);
  }
});

test("a disconnected calendar page the browser puts away hides its calendar, and one restored from the back-forward cache is told to reload", async () => {
  const display = await displayWithSnapshot();
  const { moments, page } = display.openDisconnectedPage();
  await settled();

  page.putAway();
  page.restore();

  assert.deepEqual(moments.map((each) => each.told), [showJune, "hide", "reload"]);
});

for (const [later, happen] of [
  ["its next expiry check comes due", ({ display }) => display.clock.advance(60_000)],
  ["another page changes what is kept", ({ display }) => display.storage.changedElsewhere(invalidationKey)],
  ["another page clears all storage", ({ display }) => display.storage.clearedElsewhere()],
  ["its visibility changes", ({ page }) => page.changeVisibility()],
  ["the browser shows it", ({ page }) => page.show()],
] as [string, (opened: { display: ReturnType<typeof wallDisplay>; page: ReturnType<typeof inMemoryPage> }) => void][]) {
  test(`a disconnected calendar page that was put away keeps its calendar hidden and draws nothing when ${later}`, async () => {
    const display = await displayWithSnapshot();
    const { moments, page } = display.openDisconnectedPage();
    await settled();
    page.putAway();

    happen({ display, page });
    await settled();

    assert.deepEqual(moments.map((each) => each.told), [showJune, "hide"]);
    assert.equal(page.revealed(), false);
    assert.deepEqual(page.screen(), juneScreen);
  });
}

// Firefox freezes a page it keeps in its back-forward cache, right after telling it that it was put away and that its
// visibility changed. A lock given to the page then stays taken, and the next live page waits for it, hidden.
/** Counts how often a page of the display asks for a lock from now on. */
function locksAskedFor({ storage }: ReturnType<typeof wallDisplay>) {
  const asked = { times: 0 };
  const { lock } = storage;
  storage.lock = (name, action) => {
    asked.times++;
    return lock(name, action);
  };
  return asked;
}

test("a disconnected calendar page asks for no lock from when it is put away until it is restored, whatever happens meanwhile", async () => {
  const display = await displayWithSnapshot();
  const asked = locksAskedFor(display);
  const { page } = display.openDisconnectedPage();
  await settled();
  page.changeVisibility();
  await settled();
  assert.ok(asked.times > 0, "it asks for the lock while it is shown");

  page.putAway();
  asked.times = 0;
  page.changeVisibility();
  display.storage.changedElsewhere(invalidationKey);
  await settled();
  assert.equal(asked.times, 0);

  page.restore();
  page.changeVisibility();
  await settled();
  assert.ok(asked.times > 0, "it asks again once it is restored");
});

test("a live page asks for no lock when the reply to its snapshot request arrives once it is put away", async () => {
  const display = wallDisplay();
  const asked = locksAskedFor(display);
  const { page, network } = display.openMonthView();
  await settled();
  assert.equal(network.requests.length, 1);

  page.putAway();
  asked.times = 0;
  network.requests[0].reply(200, snapshotReply(june, display.clock.now()));
  await settled();

  assert.equal(asked.times, 0);
});

// #58: a page that was put away stops looking for the server.

test("a disconnected calendar page that was put away sends no pairing-status request and leaves no retry waiting, at that moment and 3 seconds later, whatever happens meanwhile", async () => {
  const display = await displayWithSnapshot();
  const { moments, network, page } = display.openDisconnectedPage();
  await settled();
  network.requests[0].fail();
  await settled();
  display.clock.advance(1_000);

  page.putAway();

  assert.equal(network.requests.length, 1);
  assert.equal(display.clock.waiting(), 0);
  display.clock.advance(3_000);
  await settled();
  assert.equal(network.requests.length, 1);
  assert.equal(display.clock.waiting(), 0);
  network.comeOnline();
  page.pressTryAgain();
  await settled();
  assert.equal(network.requests.length, 1);
  assert.equal(display.clock.waiting(), 0);
  assert.deepEqual(moments.map((each) => each.told), [showJune, "hide"]);
});

for (const [outcome, end] of [
  ["a reply that the wall display is paired", (request) => request.reply(200)],
  ["a reply that the display is not paired", (request) => request.reply(410)],
  ["a server error reply", (request) => request.reply(500)],
  ["a failure", (request) => request.fail()],
] as [string, (request: { reply(status: number): void; fail(): void }) => void][]) {
  for (const asked of [false, true]) {
    test(`${outcome} to a request ${asked ? "\"Try again\" asked for" : "nobody asked for"} that was in flight when the disconnected calendar page was put away draws nothing, clears nothing, navigates nowhere and leaves no retry waiting`, async () => {
      const display = await displayWithSnapshot();
      const { moments, network, page } = display.openDisconnectedPage();
      await settled();
      if (asked) page.pressTryAgain();
      const kept = display.storage.getItem(snapshotKey);
      const told = asked ? [showJune, showJuneWhileAsked, "hide"] : [showJune, "hide"];
      page.putAway();
      assert.equal(network.requests.length, 1);

      end(network.requests[0]);
      await settled();

      assert.deepEqual(moments.map((each) => each.told), told);
      assert.equal(display.storage.getItem(snapshotKey), kept);
      assert.equal(display.snapshots.wasDisconnected(), true);
      assert.equal(display.clock.waiting(), 0);
      display.clock.advance(3_000);
      await settled();
      assert.equal(network.requests.length, 1);
      assert.equal(display.clock.waiting(), 0);
      assert.deepEqual(moments.map((each) => each.told), told);
      // A restored page behaves as it does today.
      page.restore();
      assert.deepEqual(moments.map((each) => each.told), [...told, "reload"]);
    });
  }
}

test("a disconnected calendar page put away while it clears the snapshot for a server that answered navigates nowhere", async () => {
  const display = await displayWithSnapshot();
  const { moments, network, page } = display.openDisconnectedPage();
  await settled();

  network.requests[0].reply(200);
  // The reply is read and "Reconnecting" shown, and the snapshot is still being cleared.
  for (let turn = 0; turn < 3 && moments.length < 2; turn++) await undefined;
  assert.deepEqual(moments.map((each) => each.told), [showJune, showReconnecting]);
  page.putAway();
  await settled();

  assert.deepEqual(moments.map((each) => each.told), [showJune, showReconnecting, "hide"]);
  assert.equal(display.clock.waiting(), 0);
});

// Every kind of page the connection module has a part in, with what it tells the page and asks the server when the
// first request is answered and the one 15 seconds later is not.
const everyView: { view: object; told: string[]; requests: string[] }[] = [
  {
    view: { kind: "calendar", shows: { kind: "month", date: "2027-06-01" }, title: "June 2027", calendarHtml: june, refreshedAt: noon - 20, revision: "revision-1", requestedAt: noon - 30 },
    told: ["reveal", "hide", disconnectedJune],
    requests: ["/wall/snapshot?month=2027-06", "/wall/snapshot?month=2027-06"],
  },
  {
    view: { kind: "event details", month: "2027-06", event: "event-7", revision: "revision-1", canEdit: true },
    told: ["reveal", "hide", disconnectedJune],
    requests: ["/wall/snapshot?month=2027-06&event=event-7&revision=revision-1", "/wall/snapshot?month=2027-06&event=event-7&revision=revision-1"],
  },
  {
    view: { kind: "form", action: "Saving", address: "/wall/events/edit", subject: { about: "event", month: "2027-06", event: "event-7" } },
    told: ["reveal", "show form", "show form"],
    requests: ["/wall/snapshot?month=2027-06&event=event-7&revision=revision-1", "/wall/snapshot?month=2027-06&event=event-7&revision=revision-1"],
  },
  {
    view: { kind: "disconnected", shows: { kind: "month", date: "2027-06-01" } },
    told: [showConnectionLost, showReconnecting, "go to /wall/calendar?month=2027-06"],
    requests: ["/wall/pairing-status"],
  },
  { view: { kind: "without access" }, told: [], requests: [] },
];

for (const { view, told, requests } of everyView) {
  test(`on a page of kind "${(view as { kind: string }).kind}" the connection module reaches storage, time, the network and the page only through its adapters`, async () => {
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
      const page = inMemoryPage(${JSON.stringify(view)});
      connectWallDisplay({ storage, clock, network, page });
      (async () => {
        for (let turn = 0; turn < 50; turn++) await undefined;
        if (network.requests[0]) network.requests[0].reply(200, ${JSON.stringify({ ...snapshotReply(june, noon), eventState: "current" })});
        for (let turn = 0; turn < 50; turn++) await undefined;
        clock.advance(15000);
        for (let turn = 0; turn < 50; turn++) await undefined;
        clock.advance(4000);
        for (let turn = 0; turn < 50; turn++) await undefined;
        return JSON.stringify({
          told: page.instructions, requests: network.requests.map((request) => request.url), kept: [...storage.entries.keys()],
          globals: Object.keys(globalThis),
        });
      })()`;

    const outcome = JSON.parse(await runInNewContext(linkBrowserScript("bare-display.ts", source) + sequence, { URLSearchParams }));

    for (const name of ["document", "localStorage", "navigator", "fetch", "setTimeout", "performance", "location", "addEventListener"]) {
      assert.equal(outcome.globals.includes(name), false, `${name} exists where the module ran`);
    }
    assert.deepEqual(outcome.told, told);
    assert.deepEqual(outcome.requests, requests);
    // What the module kept went to the storage adapter, which is the only storage there was.
    assert.equal(outcome.kept.includes(snapshotKey), told.includes(disconnectedJune) || told.includes("show form"));
  });
}

// The kinds that stay current by asking for snapshots: the month view, event details and the forms.
const livePages = everyView.filter(({ requests }) => requests[0]?.startsWith("/wall/snapshot"));
/** A snapshot reply that would change a live page of any kind, were it applied. */
const changedReply = { ...snapshotReply(juneWithSwimming, noon + 15_000, "revision-2"), canEdit: false, eventState: "changed" };

/** Opens a live page on a new wall display and answers its first snapshot request with what the page already shows. */
async function connectedLivePage(view: object) {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(noon);
  const network = inMemoryNetwork(clock);
  const page = inMemoryPage(view as Parameters<typeof inMemoryPage>[0]);
  connectWallDisplay({ storage, clock, network, page });
  await settled();
  network.requests[0].reply(200, { ...snapshotReply(june, noon), eventState: "current" });
  await settled();
  return { storage, clock, network, page };
}

// #124: the wall display's appearance.
for (const { view } of livePages) {
  const kind = (view as { kind: string }).kind;

  test(`a page of kind "${kind}" is drawn in the appearance a snapshot reply carries, and in the one a later reply carries instead, and stays open`, async () => {
    const storage = inMemoryStorage();
    const clock = inMemoryClock(noon);
    const network = inMemoryNetwork(clock);
    const page = inMemoryPage(view as Parameters<typeof inMemoryPage>[0], undefined, lightAndFull);
    connectWallDisplay({ storage, clock, network, page });
    await settled();
    const seen: (Appearance | undefined)[] = [page.appearance()];
    const sameCalendar = { ...snapshotReply(june, noon), eventState: "current" };
    for (const [index, appearance] of [darkAndReduced, { theme: "light", effects: "reduced" }].entries()) {
      network.requests[index].reply(200, { ...sameCalendar, appearance });
      await settled();
      seen.push(page.appearance());
      clock.advance(15_000);
      await settled();
    }

    assert.deepEqual(seen, [lightAndFull, darkAndReduced, { theme: "light", effects: "reduced" }]);
    assert.equal(page.revealed(), true);
    assert.deepEqual(page.instructions.filter((told) => told !== "show form"), ["reveal"]);
  });
}

// The lists pages take part in the appearance too (#173, #172): a form on a list's page, a stored form with the page's
// revision, which asks for the lists reply after each snapshot reply, and a confirmation about a list.
const listsReplyAddress = "/wall/lists/reply?list=groceries";
const listPageForm = {
  kind: "form", action: "Saving", address: "/wall/lists/items",
  subject: { about: "stored", name: "Item", page: { list: "groceries", revision: "list-1" } },
  pageContent: { title: "Groceries · OpenSkyframe", parts: { heading: "<h1>Groceries</h1>", items: "<li>Milk</li>", checked: "" } },
} as const;
const listsPages = [
  { name: "a form on a list's page", view: listPageForm, listsReply: listsReplyAddress },
  { name: "a confirmation about a list", view: { kind: "lists confirmation" }, listsReply: undefined },
] as const;

/** Opens a lists page on a new wall display, drawn light with full effects as the server stated it. */
function openListsPage(view: (typeof listsPages)[number]["view"]) {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(noon);
  const network = inMemoryNetwork(clock);
  const page = inMemoryPage(view, undefined, lightAndFull);
  connectWallDisplay({ storage, clock, network, page });
  return { clock, network, page, latest: () => network.requests.at(-1)! };
}

for (const { name, view, listsReply } of listsPages) {
  test(`${name} is drawn in the appearance a snapshot reply carries, before it shows what the reply means, and in the one a later reply carries instead, and stays open`, async () => {
    const { clock, page, latest } = openListsPage(view);
    await settled();
    const seen: (Appearance | undefined)[] = [page.appearance()];
    for (const appearance of [darkAndReduced, { theme: "light", effects: "reduced" }] as const) {
      latest().reply(200, { ...snapshotReply(june, noon), appearance });
      await settled();
      // The lists reply has yet to arrive, so the page has yet to show what the snapshot reply means for it.
      if (listsReply !== undefined) assert.equal(latest().url, listsReply);
      seen.push(page.appearance());
      if (listsReply !== undefined) {
        latest().reply(200, { revision: "list-1" });
        await settled();
      }
      clock.advance(15_000);
      await settled();
    }

    assert.deepEqual(seen, [lightAndFull, darkAndReduced, { theme: "light", effects: "reduced" }]);
    assert.equal(page.revealed(), true);
    assert.deepEqual(page.instructions.filter((told) => told !== "show form"), ["reveal"]);
  });
}

for (const [outcome, answerLists] of [
  ["a server error", (request: { reply(status: number, body?: unknown): void }) => request.reply(500, "Internal Server Error")],
  ["a dropped connection", (request: { fail(): void }) => request.fail()],
] as const) {
  test(`a form on a list's page whose lists request meets ${outcome} is still drawn in the appearance of the snapshot reply before it, applied before the page was told what the reply means`, async () => {
    const { page, latest } = openListsPage(listPageForm);
    await settled();
    latest().reply(200, { ...snapshotReply(june, noon), appearance: darkAndReduced });
    await settled();
    const listsRequest = latest() as Parameters<typeof answerLists>[0] & { url: string };
    assert.equal(listsRequest.url, listsReplyAddress);
    assert.deepEqual(page.appearance(), darkAndReduced);
    const toldBefore = page.instructions.length;

    answerLists(listsRequest as never);
    await settled();

    assert.deepEqual(page.appearance(), darkAndReduced);
    // What the snapshot reply means for the page was never shown: the lists reply it waits for did not come.
    assert.ok(!page.instructions.slice(toldBefore).includes("put page"), page.instructions.join(", "));
  });
}

test("a snapshot reply's appearance is kept with the snapshot, and the one a later reply carries replaces it", async () => {
  const display = wallDisplay();
  const { network } = display.openMonthView();
  await settled();
  network.requests[0].reply(200, { ...snapshotReply(june, noon), appearance: darkAndReduced });
  await settled();
  assert.deepEqual(display.snapshots.lastKept()?.appearance, darkAndReduced);

  display.clock.advance(15_000);
  await settled();
  network.requests[1].reply(200, { ...snapshotReply(june, noon + 15_000), appearance: lightAndFull });
  await settled();
  assert.deepEqual(display.snapshots.lastKept()?.appearance, lightAndFull);
});

test("an opened month view has kept the appearance it states as it asks the server for the first time, so a display that loses the server before its first reply is still drawn in it", async () => {
  const display = wallDisplay();

  const { keptAtRequest } = display.openMonthView({}, {}, darkAndReduced);
  await settled();

  assert.deepEqual(keptAtRequest.map((kept) => kept?.appearance), [darkAndReduced]);
});

test("a snapshot reply that is not kept changes no appearance, and one without an appearance leaves the page as it is", async () => {
  const display = wallDisplay();
  const { network, page } = display.openMonthView({}, {}, darkAndReduced);
  await settled();
  network.requests[0].reply(200, snapshotReply(june, noon));
  await settled();
  assert.deepEqual(page.appearance(), darkAndReduced);

  display.clock.advance(15_000);
  await settled();
  // The connection is lost with a request in flight: its late reply is not applied.
  network.goOffline();
  network.requests[1].reply(200, { ...snapshotReply(june, noon + 15_000), appearance: lightAndFull });
  await settled();
  assert.deepEqual(page.appearance(), darkAndReduced);
});

for (const [what, appearance] of [["theme", { theme: "sepia", effects: "full" }], ["effects", { theme: "dark", effects: "none" }], ["shape", "dark"], ["absence", null]] as const) {
  test(`a snapshot reply whose appearance has an unknown ${what} is neither kept nor applied`, async () => {
    const display = wallDisplay();
    const { network, page } = display.openMonthView({}, {}, darkAndReduced);
    await settled();

    network.requests[0].reply(200, { ...snapshotReply(juneWithSwimming, noon, "revision-2"), appearance });
    await settled();

    assert.deepEqual(page.appearance(), darkAndReduced);
    assert.equal(display.snapshots.lastKept()?.calendarHtml, june);
  });
}

for (const [what, kept, expected] of [
  ["the kept appearance", darkAndReduced, darkAndReduced],
  ["the light theme and full effects when the kept snapshot has no appearance", undefined, lightAndFull],
] as const) {
  test(`a disconnected calendar page shows the kept calendar from its opening, before it has waited for anything, in ${what}`, async () => {
    const display = wallDisplay();
    await display.snapshots.keep({ ...snapshotReply(june, noon), appearance: kept }, noon);

    const { moments, page } = display.openDisconnectedPage();
    // Nothing was awaited: the page before this one showed a calendar, and the wall is not blank between the two.
    assert.equal(moments.length, 1);
    assert.deepEqual(page.appearance(), expected);
    await settled();

    assert.equal(moments.length, 1);
    assert.equal(moments[0].screen?.calendar?.html, june);
    assert.deepEqual(moments[0].appearance, expected);
    assert.deepEqual(page.appearance(), expected);
  });
}

test("a disconnected calendar page with nothing kept states no appearance, and follows the browser's preference", async () => {
  const { page } = wallDisplay().openDisconnectedPage();
  await settled();

  assert.equal(page.screen()?.title, "Connection lost");
  assert.equal(page.appearance(), undefined);
});

for (const ending of ["its 24 hours are up", "another page clears it", "the display's clock is found set back"]) {
  test(`a disconnected calendar page states no appearance any more once ${ending}, and its calendar is off the screen`, async () => {
    const display = wallDisplay();
    await display.snapshots.keep({ ...snapshotReply(june, noon), appearance: darkAndReduced }, noon);
    const { page } = display.openDisconnectedPage();
    await settled();
    assert.deepEqual(page.appearance(), darkAndReduced);

    if (ending.startsWith("its")) display.clock.advance(day);
    else if (ending.startsWith("another")) display.storage.clearedElsewhere();
    else {
      display.clock.setBack(60 * 60 * 1000);
      display.clock.advance(60_000);
    }
    await settled();

    assert.equal(page.screen()?.calendar, undefined);
    assert.equal(page.appearance(), undefined);
  });
}

// #366: the wall display's idle settings, which travel as its appearance does.
for (const { view } of livePages) {
  const kind = (view as { kind: string }).kind;

  test(`a page of kind "${kind}" states the idle settings a snapshot reply carries, and then those a later reply carries, tells what is idle of each, and stays open`, async () => {
    const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
    const network = inMemoryNetwork(clock);
    const idleness = inMemoryIdleness({ covered: false });
    const page = inMemoryPage(view as Parameters<typeof inMemoryPage>[0], undefined, lightAndFull, { idleSettings: defaultIdleSettings });
    connectWallDisplay({ storage, clock, network, page, idleness });
    await settled();
    const seen = [page.idleSettings()];
    const later: IdleSettings = { whenIdle: "screensaver", screensaverAfterMinutes: 1440, darkAfterMinutes: 1 };
    for (const [index, idleSettings] of [darkAfterAnHour, later].entries()) {
      network.requests[index].reply(200, { ...snapshotReply(june, noon), eventState: "current", idleSettings });
      await settled();
      seen.push(page.idleSettings());
      assert.equal(idleness.timesSettingsChanged(), index + 1);
      clock.advance(15_000);
      await settled();
    }

    assert.deepEqual(seen, [defaultIdleSettings, darkAfterAnHour, later]);
    assert.equal(page.revealed(), true);
    assert.deepEqual(page.instructions.filter((told) => told !== "show form"), ["reveal"]);
  });
}

test("a snapshot reply's idle settings are kept with the snapshot, and an opened month view has kept those it states as it asks the server for the first time", async () => {
  const display = wallDisplay();
  const { network, keptAtRequest } = display.openMonthView({}, {}, lightAndFull, darkAfterAnHour);
  await settled();
  assert.deepEqual(keptAtRequest.map((kept) => kept?.idleSettings), [darkAfterAnHour]);

  network.requests[0].reply(200, { ...snapshotReply(june, noon), idleSettings: defaultIdleSettings });
  await settled();
  assert.deepEqual(display.snapshots.lastKept()?.idleSettings, defaultIdleSettings);
});

for (const [what, idleSettings] of [
  ["an unknown choice", { ...darkAfterAnHour, whenIdle: "never" }],
  ["no choice", { screensaverAfterMinutes: 10, darkAfterMinutes: 360 }],
  ["a time of 0 minutes", { ...darkAfterAnHour, screensaverAfterMinutes: 0 }],
  ["a time of 1,441 minutes", { ...darkAfterAnHour, darkAfterMinutes: 1441 }],
  ["a time that is no whole number", { ...darkAfterAnHour, darkAfterMinutes: 60.5 }],
  ["a time written as text", { ...darkAfterAnHour, darkAfterMinutes: "60" }],
  ["a time left out", { whenIdle: "both", screensaverAfterMinutes: 10 }],
  ["dark no later than the screensaver in the choice of both", { whenIdle: "both", screensaverAfterMinutes: 60, darkAfterMinutes: 60 }],
  ["another shape", "dark"],
  ["nothing in it", null],
] as const) {
  test(`a snapshot reply whose idle settings have ${what} is neither kept nor applied`, async () => {
    const display = wallDisplay();
    const { network, page } = display.openMonthView({}, {}, lightAndFull, darkAfterAnHour);
    await settled();

    network.requests[0].reply(200, { ...snapshotReply(juneWithSwimming, noon, "revision-2"), idleSettings });
    await settled();

    assert.deepEqual(page.idleSettings(), darkAfterAnHour);
    assert.equal(display.snapshots.lastKept()?.calendarHtml, june);
  });
}

for (const [what, kept, expected] of [
  ["the kept idle settings", darkAfterAnHour, darkAfterAnHour],
  ["the default ones when the kept snapshot has none", undefined, defaultIdleSettings],
] as const) {
  test(`a disconnected calendar page has ${what} from its opening, before it has waited for anything, and goes on with them once its snapshot's 24 hours are up`, async () => {
    const display = wallDisplay();
    await display.snapshots.keep({ ...snapshotReply(june, noon), idleSettings: kept }, noon);

    const { page } = display.openDisconnectedPage();
    assert.deepEqual(page.idleSettings(), expected);
    display.clock.advance(day);
    await settled();
    assert.equal(page.screen()?.title, "Connection lost");
    assert.deepEqual(page.idleSettings(), expected);
  });
}

test("a disconnected calendar page stays in its appearance while it reconnects, so that a dark wall display does not turn bright on its way to the live calendar", async () => {
  const display = wallDisplay();
  await display.snapshots.keep({ ...snapshotReply(june, noon), appearance: darkAndReduced }, noon);
  const { network, page } = display.openDisconnectedPage();
  await settled();

  network.requests[0].reply(200);
  await settled();

  assert.equal(page.screen()?.title, "Reconnecting");
  assert.deepEqual(page.appearance(), darkAndReduced);
  assert.equal(page.instructions.at(-1), "go to /wall/calendar?month=2027-06");
});

// The agenda, day and week views keep and draw the appearance as the month view does: what a live view keeps as it
// opens carries the appearance it states, and the disconnected page of that view is drawn in it.
for (const [shows, title] of [
  [{ kind: "agenda", date: "2027-06-10" }, "June 10 – July 7, 2027"],
  [{ kind: "day", date: "2027-06-10" }, "Thursday, June 10, 2027"],
  [{ kind: "week", date: "2027-06-10" }, "June 6 – 12, 2027"],
] as const) {
  const calendarHtml = `<div class="${shows.kind}">${title}</div>`;

  test(`an opened ${shows.kind} view has kept the appearance it states as it asks the server for the first time`, async () => {
    const display = wallDisplay();
    const { keptAtRequest } = display.openMonthView({ shows, title, calendarHtml }, {}, darkAndReduced);
    await settled();

    const [kept] = keptAtRequest;
    assert.equal(kept?.view, shows.kind);
    assert.deepEqual(kept?.appearance, darkAndReduced);
  });

  test(`the disconnected ${shows.kind} view is drawn in the kept appearance from its opening, and shows its kept calendar in it`, async () => {
    const display = wallDisplay();
    const reply = {
      version: 1, title, view: shows.kind, date: shows.date, calendarHtml,
      refreshedAt: noon, expiresAt: noon + day, canEdit: true, revision: "revision-1", appearance: darkAndReduced,
    };
    assert.equal(await display.snapshots.keep(reply, noon), true);

    const { moments, page } = display.openDisconnectedPage(shows);
    assert.deepEqual(page.appearance(), darkAndReduced);
    await settled();

    assert.equal(moments[0].screen?.calendar?.html, calendarHtml);
    assert.deepEqual(moments[0].appearance, darkAndReduced);
    assert.deepEqual(page.appearance(), darkAndReduced);
  });
}

for (const { view } of livePages) {
  const kind = (view as { kind: string }).kind;

  test(`a page of kind "${kind}" restored from the back-forward cache with no snapshot request in flight leaves no timer waiting and asks nothing more`, async () => {
    const { clock, network, page } = await connectedLivePage(view);
    clock.advance(5_000);
    await settled();

    page.putAway();
    page.restore();

    assert.deepEqual(page.instructions.slice(-3), ["hide", "hide", "reload"]);
    assert.equal(clock.waiting(), 0);
    clock.advance(60_000);
    await settled();
    assert.equal(network.requests.length, 1);
  });

  test(`a reply that arrives after a page of kind "${kind}" was restored from the back-forward cache changes neither storage nor the page, and nothing more is asked`, async () => {
    const { storage, clock, network, page } = await connectedLivePage(view);
    clock.advance(15_000);
    await settled();
    page.putAway();
    page.restore();
    const storedOnRestore = new Map(storage.entries);
    const toldOnRestore = [...page.instructions];
    const shownOnRestore = page.form.shown;
    assert.deepEqual(toldOnRestore.slice(-3), ["hide", "hide", "reload"]);

    network.requests[1].reply(200, changedReply);
    await settled();
    assert.equal(clock.waiting(), 0);
    clock.advance(60_000);
    await settled();

    assert.deepEqual(storage.entries, storedOnRestore);
    assert.deepEqual(page.instructions, toldOnRestore);
    assert.deepEqual(page.form.shown, shownOnRestore);
    assert.equal(network.requests.length, 2);
  });
}

// The forms stay on screen through a lost connection. The delete confirmation is a form with another word.
for (const [name, action, address] of [
  ["an edit form", "Saving", "/wall/events/edit"],
  ["a delete confirmation", "Deleting", "/wall/events/delete"],
] as const) {
  test(`${name} that goes offline with no snapshot request in flight asks 3 seconds after the signal and 3 seconds after each failure, until a reply enables ${action.toLowerCase()}`, async () => {
    const { clock, network, page } = await connectedLivePage({ kind: "form", action, address, subject: { about: "event", month: "2027-06", event: "event-7" } });
    const allowed = page.form.shown;
    assert.equal(allowed?.canSubmit, true);
    const connectionLost = {
      ...allowed, message: `Calendar connection lost. ${action} is unavailable.`, canSubmit: false, awaitsServer: true, showsCurrentEvent: false,
    };
    clock.advance(5_000);
    await settled();

    network.goOffline();
    assert.deepEqual(page.form.shown, connectionLost);

    clock.advance(2_999);
    await settled();
    assert.equal(network.requests.length, 1);
    clock.advance(1);
    await settled();
    assert.equal(network.requests.length, 2);
    network.requests[1].fail();
    await settled();
    clock.advance(3_000);
    await settled();
    assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 8_000, noon + 11_000]);
    assert.deepEqual(page.form.shown, connectionLost);

    network.requests[2].reply(200, { ...snapshotReply(june, noon + 11_000), eventState: "current" });
    await settled();
    assert.deepEqual(page.form.shown, allowed);

    // With the button enabled again the form is back to asking every 15 seconds.
    clock.advance(14_999);
    await settled();
    assert.equal(network.requests.length, 3);
    clock.advance(1);
    await settled();
    assert.deepEqual(network.requests.map((request) => request.sentAt), [noon, noon + 8_000, noon + 11_000, noon + 26_000]);
  });
}

// #131: the day view keeps itself, drops to its own disconnected page and returns to itself, as every calendar view does.

test("a live day view keeps its own calendar, goes to its own disconnected address when the connection is lost, and reconnects to its own live address", async () => {
  const dayHtml = "<div class=\"day-view\"><h2><time datetime=\"2027-06-14\">Monday, June 14</time></h2></div>";
  const dayShown = { kind: "day", date: "2027-06-14" } as const;
  const dayTitle = "Monday, June 14, 2027";
  const live = wallDisplay();
  const { moments, network } = live.openMonthView({ shows: dayShown, title: dayTitle, calendarHtml: dayHtml });
  await settled();

  const kept = live.snapshots.lastKept();
  assert.deepEqual([kept?.view, kept?.date, kept?.month, kept?.calendarHtml], ["day", "2027-06-14", undefined, dayHtml]);
  assert.equal(network.requests[0].url, "/wall/snapshot?view=day&date=2027-06-14");
  network.requests[0].fail();
  await settled();
  const disconnectedDay = "go to /wall/calendar?disconnected=1&view=day&date=2027-06-14";
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", disconnectedDay]);

  const display = wallDisplay();
  const reply = { version: 1, title: dayTitle, view: "day", date: "2027-06-14", calendarHtml: dayHtml, refreshedAt: noon - 5_000, expiresAt: noon - 5_000 + day, canEdit: true, revision: "revision-1" };
  assert.equal(await display.snapshots.keep(reply, noon - 6_000), true);
  const disconnected = display.openDisconnectedPage(dayShown);
  await settled();
  assert.deepEqual(disconnected.moments.map((each) => each.told), [`show ${dayTitle}: Disconnected · Calendar read-only`]);

  disconnected.network.requests[0].reply(200);
  await settled();

  assert.deepEqual(disconnected.moments.map((each) => each.told),
    [`show ${dayTitle}: Disconnected · Calendar read-only`, showReconnecting, "go to /wall/calendar?view=day&date=2027-06-14"]);
});

// #132: the week view keeps itself, drops to its own disconnected page and returns to itself, as every calendar view does.

test("a live week view keeps its own calendar, goes to its own disconnected address when the connection is lost, and reconnects to its own live address", async () => {
  const weekHtml = "<div class=\"week-view\" data-lanes=\"0\"><ol class=\"week\"><li><h2><time datetime=\"2027-06-13\">Sunday, June 13</time></h2></li></ol></div>";
  const weekShown = { kind: "week", date: "2027-06-16" } as const;
  const weekTitle = "June 13 – 19, 2027";
  const live = wallDisplay();
  const { moments, network } = live.openMonthView({ shows: weekShown, title: weekTitle, calendarHtml: weekHtml });
  await settled();

  const kept = live.snapshots.lastKept();
  assert.deepEqual([kept?.view, kept?.date, kept?.month, kept?.calendarHtml], ["week", "2027-06-16", undefined, weekHtml]);
  assert.equal(network.requests[0].url, "/wall/snapshot?view=week&date=2027-06-16");
  network.requests[0].fail();
  await settled();
  assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", "go to /wall/calendar?disconnected=1&view=week&date=2027-06-16"]);

  const display = wallDisplay();
  const reply = { version: 1, title: weekTitle, view: "week", date: "2027-06-16", calendarHtml: weekHtml, refreshedAt: noon - 5_000, expiresAt: noon - 5_000 + day, canEdit: true, revision: "revision-1" };
  assert.equal(await display.snapshots.keep(reply, noon - 6_000), true);
  const disconnected = display.openDisconnectedPage(weekShown);
  await settled();
  assert.deepEqual(disconnected.moments.map((each) => each.told), [`show ${weekTitle}: Disconnected · Calendar read-only`]);

  disconnected.network.requests[0].reply(200);
  await settled();

  assert.deepEqual(disconnected.moments.map((each) => each.told),
    [`show ${weekTitle}: Disconnected · Calendar read-only`, showReconnecting, "go to /wall/calendar?view=week&date=2027-06-16"]);
});

// #142: the regions in the disconnected calendar snapshot.

/** The default right region as the disconnected calendar page shows it: nothing in it can be tapped. */
const rightRegion = '<aside class="region" data-region="right" data-region-size="medium" aria-label="Right region">'
  + '<section class="widget" data-widget="clock" data-widget-kept="" data-widget-units="1" data-widget-state="ready" aria-labelledby="widget-right-1">'
  + '<p class="widget-title" id="widget-right-1">Clock</p><span class="clock" data-clock="America/Chicago" data-clock-shows="date"><time class="clock-time" data-clock-time="" hidden=""></time>'
  + '<time class="clock-date" data-clock-date="" datetime="2027-06-01">Tuesday, June 1</time></span></section></aside>';

test("a snapshot reply with perimeterHtml is kept with it, and the disconnected calendar page is given the regions with the calendar and the clock the reply was learned on", async () => {
  const display = wallDisplay();
  const { network } = display.openMonthView();
  await settled();
  // The server's clock is an hour ahead of the wall display's.
  network.requests[0].reply(200, { ...snapshotReply(june, noon + 3_600_000), perimeterHtml: rightRegion, householdTimezone: "America/Chicago" });
  await settled();

  assert.equal(display.snapshots.lastKept()?.perimeterHtml, rightRegion);
  display.clock.advance(1_000);
  const { page } = display.openDisconnectedPage();
  await settled();

  assert.deepEqual(page.screen()?.calendar, { refreshedAt: noon + 3_600_000, displayTimeAtRefresh: noon, html: june, perimeterHtml: rightRegion,
    shows: { kind: "month", date: "2027-06-01" }, householdTimezone: "America/Chicago" });
});

test("an opened month view has kept its own regions, without links, with its calendar as it asks the server for the first time", async () => {
  const display = wallDisplay();

  const { keptAtRequest } = display.openMonthView({ perimeterHtml: rightRegion });
  await settled();

  const [kept] = keptAtRequest;
  assert.equal(kept?.perimeterHtml, rightRegion);
  assert.doesNotMatch(kept.perimeterHtml, /<a\b|href=/);
  assert.equal(kept.calendarHtml, june);
});

test("a kept snapshot without perimeterHtml is shown with its calendar and no regions, and is not taken for an invalid one", async () => {
  const display = wallDisplay();
  await display.snapshots.keep(snapshotReply(june, noon - 5_000), noon - 6_000);
  assert.equal("perimeterHtml" in (display.snapshots.lastKept() ?? {}), false);

  const { page } = display.openDisconnectedPage();
  await settled();

  assert.deepEqual(page.screen(), juneScreen);
  assert.equal(display.snapshots.lastKept()?.calendarHtml, june);
});

test("a kept snapshot whose perimeterHtml is not text is taken for an invalid one, and the connection-loss screen is shown", async () => {
  const display = wallDisplay();
  await display.snapshots.keep({ ...snapshotReply(june, noon - 5_000), perimeterHtml: 1 }, noon - 6_000);

  const { page } = display.openDisconnectedPage();
  await settled();

  assert.deepEqual(page.screen(), connectionLost);
});

test("when a snapshot with regions expires, or is cleared as the wall display's access is revoked, the disconnected calendar page shows the connection-loss screen with no region", async () => {
  for (const ending of ["expires", "revoked"] as const) {
    const display = wallDisplay();
    await display.snapshots.keep({ ...snapshotReply(june, noon - 5_000), perimeterHtml: rightRegion }, noon - 6_000);
    const { page } = display.openDisconnectedPage();
    await settled();
    assert.equal(page.screen()?.calendar?.perimeterHtml, rightRegion, ending);

    if (ending === "expires") {
      for (let passed = 0; passed < day; passed += 60_000) display.clock.advance(60_000);
    } else {
      display.openPageWithoutAccess();
      await settled();
      display.storage.changedElsewhere(invalidationKey);
    }
    await settled();

    assert.deepEqual(page.screen(), connectionLost, ending);
    assert.doesNotMatch(JSON.stringify([...display.storage.entries]), /Right region/, ending);
  }
});

// The owner's ruling, follow today: a live view whose address names no date drops to the disconnected page of its kind
// with no date, which returns to that kind's view of whatever date it is then.

test("a live week view whose address names no date goes to the disconnected week with no date when the connection is lost, and a month view whose address names nothing to the disconnected calendar with no month", async () => {
  const weekShown = { kind: "week", date: "2027-06-16" } as const;
  for (const [rendered, dropsTo] of [
    [{ shows: weekShown, title: "June 13 – 19, 2027", followsToday: true }, "go to /wall/calendar?disconnected=1&view=week"],
    [{ followsToday: true }, "go to /wall/calendar?disconnected=1"],
    [{ shows: weekShown, title: "June 13 – 19, 2027", followsToday: false }, "go to /wall/calendar?disconnected=1&view=week&date=2027-06-16"],
  ] as const) {
    const live = wallDisplay();
    const { moments, network } = live.openMonthView(rendered);
    await settled();
    network.requests[0].fail();
    await settled();
    assert.deepEqual(moments.map((each) => each.told), ["reveal", "hide", dropsTo]);
  }
});

// A widget's links carry the calendar view the page's address names, as the lists widget's do, and a page that follows
// today names only its kind, so that its snapshot reply, whose widgets carry what its address names, has the page's
// revision: asked by its month or its date, every reply differed from the page and the page reloaded at every refresh.
test("a live calendar view that follows today asks for the snapshot of its kind alone, as it drops to its kind's disconnected page, and one at a date asks for that date", async () => {
  const asked: Record<string, string> = {};
  for (const [name, rendered] of [
    ["month of today", { followsToday: true }],
    ["week of today", { shows: { kind: "week", date: "2027-06-10" }, title: "Week", followsToday: true }],
    ["named month", { followsToday: false }],
    ["named week", { shows: { kind: "week", date: "2027-06-10" }, title: "Week", followsToday: false }],
  ] as const) {
    const view = wallDisplay().openMonthView(rendered as Partial<CalendarView>);
    await settled();
    asked[name] = view.network.requests[0]?.url ?? "";
  }
  assert.deepEqual(asked, {
    "month of today": "/wall/snapshot",
    "week of today": "/wall/snapshot?view=week",
    "named month": "/wall/snapshot?month=2027-06",
    "named week": "/wall/snapshot?view=week&date=2027-06-10",
  });
});
