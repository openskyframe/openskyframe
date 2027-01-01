// A live wall page whose checks with the server have stopped (#556), told through the in-memory adapters: one whose check
// waits for the lock on what the display keeps, which another page does not let go of, and one whose browser has no service
// worker ready, or refuses it. None of them stands there as current for longer than two minutes.
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { snapshotKey, snapshotStore } from "../src/browser/calendar-snapshot.ts";
import { connectWallDisplay } from "../src/browser/wall-connection.ts";
import {
  inMemoryClock, inMemoryIdleness, inMemoryNetwork, inMemoryPage, inMemoryStorage, type InMemoryRequest, type RenderedView,
} from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);
const twoMinutes = 120_000;
const june = "<table><tr><td>Dentist</td></tr></table>";
const withSwimming = "<table><tr><td>Dentist</td><td>Swimming</td></tr></table>";
const disconnected = "/wall/calendar?disconnected=1";

const monthView: RenderedView = {
  kind: "calendar", shows: { kind: "month", date: "2027-06-01" }, title: "June 2027", calendarHtml: june, perimeterHtml: "",
  refreshedAt: noon - 20, revision: "revision-1", requestedAt: noon - 30,
};
const week = { kind: "week", date: "2027-06-06" } as const;
/** The edit form of an event, opened from the month, which stays when the server is lost. */
const eventForm: RenderedView = {
  kind: "form", action: "Saving", address: "/wall/events/edit?event=event-7&month=2027-06", subject: { about: "event", month: "2027-06", event: "event-7" },
};

/**
 * Every page that leaves for the disconnected calendar when the server is lost, with where it goes, and how it is opened
 * again where there is no such page: by its own address where the page can be the answer to a form.
 */
const leavingPages: Record<string, { view: RenderedView; goes: string; opensAgain: string }> = {
  "an event's details": {
    view: { kind: "event details", month: "2027-06", event: "event-7", revision: "revision-1", canEdit: true }, goes: `${disconnected}&month=2027-06`, opensAgain: "reload",
  },
  "the lists": {
    view: { kind: "form", action: "Saving", address: "/wall/lists", subject: { about: "stored", name: "List", page: { list: undefined, revision: "1" } } },
    goes: disconnected, opensAgain: "go to /wall/lists",
  },
  "a list's page": {
    view: { kind: "form", action: "Saving", address: "/wall/lists/items", subject: { about: "stored", name: "Item", returnView: week, page: { list: "groceries", revision: "1" } } },
    goes: `${disconnected}&view=week&date=2027-06-06`, opensAgain: "go to /wall/lists/view?list=groceries&view=week&date=2027-06-06",
  },
  "the form of a meal slot with no draft": {
    view: { kind: "form", action: "Saving", address: "/wall/meals/slot?meal-date=2027-06-09&slot=dinner", subject: { about: "stored", name: "Meal slot", staysOnlyWithDraft: true } },
    goes: disconnected, opensAgain: "go to /wall/meals/slot?meal-date=2027-06-09&slot=dinner",
  },
  "the confirmation to delete a list": {
    view: { kind: "lists confirmation", address: "/wall/lists/delete?list=groceries" }, goes: disconnected, opensAgain: "go to /wall/lists/delete?list=groceries",
  },
  "the meal plan": { view: { kind: "meal plan", week: null, revision: "1" }, goes: disconnected, opensAgain: "reload" },
  "the chores page": { view: { kind: "chores" }, goes: disconnected, opensAgain: "reload" },
  "the layout editor with no draft": {
    view: { kind: "layout editor", month: "2027-06", draftChanged: false }, goes: `${disconnected}&month=2027-06`, opensAgain: "go to /wall/layout",
  },
  "the edit form of an event opened from the week": {
    view: {
      kind: "form", action: "Saving", address: "/wall/events/edit?event=event-7&month=2027-06&view=week&date=2027-06-06",
      subject: { about: "event", month: "2027-06", returnView: week, event: "event-7" },
    },
    goes: `${disconnected}&view=week&date=2027-06-06`, opensAgain: "go to /wall/events/edit?event=event-7&month=2027-06&view=week&date=2027-06-06",
  },
  "the add form of an event opened from the week": {
    view: { kind: "form", action: "Saving", address: "/wall/events", subject: { about: "event", month: "2027-06", returnView: week, event: undefined } },
    goes: `${disconnected}&view=week&date=2027-06-06`, opensAgain: "go to /wall/events/new?month=2027-06&view=week&date=2027-06-06",
  },
};
const pages = { "a month view": monthView, "an open form": eventForm, ...Object.fromEntries(Object.entries(leavingPages).map(([what, { view }]) => [what, view])) };

/** Opens a page on a display with nothing kept, whose clock reads noon. */
function open(view: RenderedView, { worker = "ready", covered = false }: { worker?: "ready" | "installing"; covered?: boolean } = {}) {
  const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
  const network = inMemoryNetwork(clock, { disconnectedPage: worker });
  const idleness = inMemoryIdleness({ covered });
  const page = inMemoryPage(view);
  connectWallDisplay({ storage, clock, network, page, idleness });
  /** The server answers a request with what the page shows, unless told otherwise. */
  const answer = async (request: InMemoryRequest, change: Record<string, unknown> = {}) => {
    request.reply(200, request.url.includes("/reply") ? { revision: "1" } : {
      version: 1, title: "June 2027", month: "2027-06", calendarHtml: june, refreshedAt: clock.now(), expiresAt: clock.now() + day, canEdit: true,
      revision: "revision-1", ...(request.url.includes("event=") ? { eventState: "current" } : {}), ...change,
    });
    await settled();
  };
  /** Answers every request that has not been yet, the ones that an answer leads to among them. */
  let answered = 0;
  const answerAll = async () => {
    while (answered < network.requests.length) await answer(network.requests[answered++]);
  };
  const pass = async (duration: number) => {
    clock.advance(duration);
    await settled();
  };
  return { storage, clock, snapshots, network, idleness, page, answer, answerAll, pass, goesTo: () => page.instructions.filter((told) => /^go to |^reload/.test(told)) };
}

/** A page with another page of the display holding the lock since the first check was sent, which the server then answered. */
async function stuck(view: RenderedView, { covered = false, change = {} }: { covered?: boolean; change?: Record<string, unknown> } = {}) {
  const wall = open(view);
  await settled();
  assert.equal(wall.network.requests.length, 1);
  wall.storage.holdLock();
  await wall.pass(1_000);
  if (covered) wall.idleness.start();
  await wall.answer(wall.network.requests[0], change);
  return wall;
}

test("a month view whose check waits for the lock says that its calendar is not shown two minutes after the answer came, and no sooner, and a picture over it ends", async () => {
  for (const covered of [false, true]) {
    const { page, idleness, network, storage, snapshots, clock, pass } = await stuck(monthView, { covered, change: { calendarHtml: withSwimming, revision: "revision-2" } });
    const kept = storage.entries.get(snapshotKey);
    await pass(twoMinutes - 1);
    assert.deepEqual([page.instructions, idleness.holdsPage()], [["reveal"], covered]);
    await pass(1);
    assert.deepEqual([page.instructions, idleness.holdsPage(), clock.waiting()], [["reveal", "say not shown"], false, 0]);

    // The lock comes later: the page opens its calendar again by itself, and the old answer is neither shown nor kept.
    assert.equal(storage.entries.get(snapshotKey), kept, "only the lock's holder writes the snapshot");
    storage.letGoOfLock();
    await pass(60_000);
    network.goOffline();
    network.comeOnline();
    storage.changedElsewhere(snapshotKey);
    await pass(60_000);
    assert.deepEqual([page.instructions, network.requests.length, idleness.calendars], [["reveal", "say not shown"], 1, []]);
    assert.equal(snapshots.lastKept()?.calendarHtml, june);
  }
});

test("a month view held under a picture with a changed calendar says that its calendar is not shown, and nothing else, once a later check has waited two minutes for the lock, and its button can be pressed", async () => {
  const wall = open(monthView);
  await settled();
  wall.idleness.start();
  await wall.answer(wall.network.requests[0], { calendarHtml: withSwimming, revision: "revision-2" });
  assert.deepEqual([wall.page.instructions, wall.idleness.keepsTouches()], [["reveal", "show read-only June 2027"], true]);
  await wall.pass(15_000);
  wall.storage.holdLock();
  await settled();
  await wall.answer(wall.network.requests[1]);
  await wall.pass(twoMinutes);
  assert.deepEqual(wall.page.instructions, ["reveal", "show read-only June 2027", "say not shown"]);
  assert.deepEqual([wall.idleness.holdsPage(), wall.idleness.keepsTouches(), wall.clock.waiting()], [false, false, 0]);
  wall.idleness.start();
  wall.idleness.wake();
  wall.storage.clearedElsewhere();
  await wall.pass(60_000);
  assert.equal(wall.page.instructions.at(-1), "say not shown");
});

for (const [what, { view, goes }] of Object.entries(leavingPages)) {
  test(`${what} goes to the disconnected calendar two minutes after the answer came whose check waits for the lock, and no sooner`, async () => {
    const { page, network, snapshots, storage, clock, pass, goesTo } = await stuck(view);
    await pass(twoMinutes - 1);
    assert.deepEqual([goesTo(), page.revealed()], [[], true]);
    await pass(1);
    assert.deepEqual([goesTo(), page.revealed(), clock.waiting()], [[`go to ${goes}`], false, 0]);
    assert.deepEqual([snapshots.lastKept(), snapshots.wasDisconnected()], [undefined, true]);
    storage.letGoOfLock();
    await pass(60_000);
    assert.deepEqual([goesTo().length, network.requests.length, snapshots.lastKept()], [1, 1, undefined]);
  });
}

test("an open form whose check waits for the lock says two minutes after the answer came that the connection is lost and keeps what was typed, and can be saved once the lock is free and the server answered a new check", async () => {
  const { page, network, storage, snapshots, answer, pass } = await stuck(eventForm);
  page.form.fields.title = "Dentist, moved to 3 pm";
  await pass(twoMinutes - 1);
  assert.equal(page.form.shown, undefined);
  await pass(1);
  const lost = () => assert.deepEqual(
    [page.seen().message, page.seen().canSubmit, page.revealed(), page.form.fields.title],
    ["Calendar connection lost. Saving is unavailable.", false, true, "Dentist, moved to 3 pm"]);
  lost();
  await pass(600_000);
  assert.equal(network.requests.length, 1, "nothing is asked while the lock is taken");

  storage.letGoOfLock();
  await settled();
  lost();
  assert.equal(snapshots.lastKept(), undefined, "the old answer is not kept");
  await pass(3_000);
  assert.equal(network.requests.length, 2);
  lost();
  await answer(network.requests[1]);
  assert.deepEqual([page.seen().message, page.seen().canSubmit, page.form.fields.title, snapshots.wasDisconnected()], ["", true, "Dentist, moved to 3 pm", false]);
  await pass(15_000);
  assert.equal(network.requests.length, 3);
});

test("a form that says already that the connection is lost says nothing anew when its check waits too long for the lock, nor when the browser then refuses it", async () => {
  const { page, network, storage, answer, pass } = await stuck(eventForm);
  storage.letGoOfLock();
  await settled();
  network.goOffline();
  await settled();
  const told = page.instructions.length;
  await pass(3_000);
  storage.holdLock();
  await settled();
  await answer(network.requests[1]);
  await pass(twoMinutes);
  storage.refuseWaiting();
  await settled();
  assert.deepEqual([page.instructions.length, page.seen().message], [told, "Calendar connection lost. Saving is unavailable."]);
  await pass(3_000);
  assert.equal(network.requests.length, 3);

  const late = await stuck(eventForm);
  await late.pass(twoMinutes);
  const toldOnce = late.page.instructions.length;
  late.storage.refuseWaiting();
  await settled();
  assert.equal(late.page.instructions.length, toldOnce);
});

test("a second check of a form, for a press of its button, is waited for as long when yet another page takes the lock between the two", async () => {
  const { page, network, storage, answer, pass } = await stuck(eventForm);
  const letGo = storage.letGoOfLock;
  let release = (): void => undefined;
  void storage.lock(snapshotKey, () => new Promise<void>((resolve) => { release = resolve; }));
  page.pressSubmit();
  await settled();
  await answer(network.requests[1]);
  await pass(60_000);
  letGo();
  await settled();
  await pass(twoMinutes - 1);
  assert.equal(page.seen().message, "");
  await pass(1);
  assert.match(page.seen().message, /connection lost/);
  release();
});

test("a page that was to be replaced while its check waits for the lock, and that the browser does not leave, is waited with for two minutes more", async () => {
  const wall = open(monthView);
  await settled();
  wall.idleness.start();
  await wall.answer(wall.network.requests[0], { calendarHtml: withSwimming, revision: "revision-2" });
  await wall.pass(15_000);
  wall.storage.holdLock();
  await settled();
  await wall.answer(wall.network.requests[1]);
  wall.idleness.wake();
  assert.deepEqual(wall.goesTo(), ["reload"]);
  await wall.pass(30_000 + twoMinutes - 1);
  assert.equal(wall.page.saysNotShown(), false);
  await wall.pass(1);
  assert.equal(wall.page.saysNotShown(), true);
});

test("a form whose own check, for a press of its button, waits for the lock says after two minutes that the connection is lost and sends nothing, also once the lock is free", async () => {
  const wall = open(eventForm);
  await settled();
  await wall.answer(wall.network.requests[0]);
  await wall.pass(5_000);
  wall.storage.holdLock();
  await settled();
  wall.page.pressSubmit();
  await settled();
  await wall.answer(wall.network.requests[1]);
  await wall.pass(twoMinutes - 1);
  assert.equal(wall.page.seen().message, "");
  await wall.pass(1);
  assert.match(wall.page.seen().message, /connection lost/);
  wall.storage.letGoOfLock();
  await settled();
  await wall.pass(3_000);
  await wall.answer(wall.network.requests[2]);
  assert.deepEqual([wall.page.seen().canSubmit, wall.network.requests.filter(({ method }) => method === "POST")], [true, []]);
});

test("a lock that comes just before the two minutes are over changes nothing: the answer is kept, and the next check follows 15 seconds later", async () => {
  for (const view of [monthView, eventForm]) {
    const { page, network, storage, snapshots, clock, pass } = await stuck(view);
    await pass(twoMinutes - 1);
    storage.letGoOfLock();
    await settled();
    assert.deepEqual([snapshots.lastKept()?.refreshedAt, clock.waiting()], [noon + 1_000, 1]);
    await pass(14_999);
    assert.equal(network.requests.length, 1);
    await pass(1);
    assert.deepEqual([network.requests.length, page.revealed(), page.saysNotShown(), snapshots.wasDisconnected()], [2, true, false, false]);
  }
});

test("neither two days of sleep nor a clock set forward or back ends a check's wait for the lock", async () => {
  const { page, clock, pass } = await stuck(monthView);
  await pass(20_000);
  clock.setBack(-2 * day);
  clock.sleep(2 * day);
  await pass(20_000);
  clock.setBack(4 * day);
  await pass(20_000);
  assert.equal(page.saysNotShown(), false);
  await pass(twoMinutes);
  assert.equal(page.saysNotShown(), true);
});

test("a page that the household pressed to leave does not say so while the page it pressed for may still be arriving", async () => {
  const { page, pass } = await stuck(monthView);
  await pass(twoMinutes - 5_000);
  page.startLeaving();
  await pass(20_000);
  assert.equal(page.saysNotShown(), false);
  await pass(30_000);
  assert.equal(page.saysNotShown(), true);
});

test("a lock that the browser refuses after the two minutes has the month view say nothing again, whether it waited as it opened or for a check", async () => {
  const opening = open(monthView);
  opening.storage.refuseWaiting();
  await settled();
  assert.deepEqual(opening.page.instructions, ["reveal", "say not shown"], "the browser can refuse a lock that is waited for");

  const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
  storage.holdLock();
  await settled();
  const page = inMemoryPage(monthView);
  connectWallDisplay({ storage, clock, network: inMemoryNetwork(clock), page });
  clock.advance(twoMinutes);
  await settled();
  assert.deepEqual(page.instructions, ["reveal", "say not shown"]);
  storage.refuseWaiting();
  await settled();
  assert.deepEqual(page.instructions, ["reveal", "say not shown"]);

  const checking = await stuck(monthView);
  await checking.pass(twoMinutes);
  checking.storage.refuseWaiting();
  await checking.pass(60_000);
  assert.deepEqual(checking.page.instructions, ["reveal", "say not shown"]);
});

test("a month view that says that its calendar is not shown goes on saying so until it leaves for the disconnected calendar, when another page lost the server before the lock came", async () => {
  const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
  const page = inMemoryPage(monthView);
  storage.holdLock();
  await settled();
  connectWallDisplay({ storage, clock, network: inMemoryNetwork(clock), page });
  await settled();
  clock.advance(twoMinutes);
  await settled();
  assert.deepEqual(page.instructions, ["reveal", "say not shown"]);
  snapshots.markDisconnected();
  storage.letGoOfLock();
  await settled();
  // It is never hidden between the two, which would leave the screen empty.
  assert.deepEqual(page.instructions, ["reveal", "say not shown", `go to ${disconnected}&month=2027-06`]);
});

test("a page that leaves by itself while it waits for the lock leaves no timer of that wait behind, whether it waits as it opens or for a check", async () => {
  for (const view of Object.values(pages)) {
    const opening = open(view);
    opening.page.restore();
    assert.equal(opening.clock.waiting(), 0);

    const checking = await stuck(view);
    assert.equal(checking.clock.waiting(), 1);
    checking.page.restore();
    assert.equal(checking.clock.waiting(), 0);
  }
});

for (const [what, view] of Object.entries(pages)) {
  test(`${what} whose service worker is never ready sends its first check after two minutes, and then one every 15 seconds, and stays on screen`, async () => {
    const { page, network, answerAll, pass } = open(view, { worker: "installing" });
    await pass(twoMinutes - 1);
    assert.equal(network.requests.length, 0);
    const checks = () => network.requests.filter(({ url }) => url.startsWith("/wall/snapshot")).map(({ sentAt }) => sentAt - noon);
    await pass(1);
    assert.deepEqual(checks(), [twoMinutes]);
    await answerAll();
    for (const _ of [1, 2]) {
      await pass(15_000);
      await answerAll();
    }
    assert.deepEqual([checks(), page.revealed()], [[twoMinutes, twoMinutes + 15_000, twoMinutes + 30_000], true]);
  });

  test(`${what} whose service worker is refused checks with the server after two minutes at the latest`, async () => {
    const { page, network, answerAll, pass } = open(view, { worker: "installing" });
    await pass(1_000);
    network.refuseInstallation();
    await pass(twoMinutes - 1_000);
    assert.notEqual(network.requests.length, 0);
    await answerAll();
    const before = network.requests.length;
    await pass(15_000);
    assert.deepEqual([network.requests.length > before, page.revealed()], [true, true]);
  });
}

test("a service worker that is ready within the two minutes starts the checks at that moment, and they are not started twice", async () => {
  const { network, clock, answerAll, pass } = open(monthView, { worker: "installing" });
  await pass(100_000);
  network.installed();
  await settled();
  assert.deepEqual(network.requests.map(({ sentAt }) => sentAt - noon), [100_000]);
  await answerAll();
  assert.equal(clock.waiting(), 1);
  await pass(15_000);
  await pass(4_999 - 4_000);
  assert.equal(network.requests.length, 2);
  // One that is ready only after the checks have begun does not begin them again.
  const late = open(monthView, { worker: "installing" });
  await settled();
  await late.pass(twoMinutes);
  late.network.installed();
  await late.pass(1_000);
  assert.equal(late.network.requests.length, 1);
});

test("a changed calendar replaces a month view whose service worker is never ready or is refused", async () => {
  for (const refused of [false, true]) {
    const { page, network, answer, pass } = open(monthView, { worker: "installing" });
    await settled();
    if (refused) network.refuseInstallation();
    await pass(twoMinutes);
    await answer(network.requests.at(-1)!, { calendarHtml: withSwimming, revision: "revision-2" });
    assert.deepEqual(page.instructions, ["reveal", "hide", "reload"]);
  }
});

test("time asleep and a page that may still be arriving do not count as waiting for the service worker", async () => {
  const { page, clock, network, pass } = open(monthView, { worker: "installing" });
  await pass(20_000);
  clock.sleep(2 * day);
  await pass(twoMinutes - 50_000);
  page.startLeaving();
  await pass(30_000);
  assert.equal(network.requests.length, 0);
  await pass(60_000);
  assert.equal(network.requests.length, 1);
});

/** A page whose checks go on with no service worker. */
async function withoutWorker(view: RenderedView, refused: boolean) {
  const wall = open(view, { worker: "installing" });
  // It has been granted the lock as it opened.
  await settled();
  if (refused) wall.network.refuseInstallation();
  await wall.pass(twoMinutes);
  await wall.answerAll();
  return wall;
}

test("a month view that loses the server with no service worker says that its calendar is not shown, and never goes to the disconnected calendar", async () => {
  for (const refused of [false, true]) {
    for (const lose of ["a check fails", "offline"]) {
      const { page, network, clock, pass, goesTo } = await withoutWorker(monthView, refused);
      if (lose === "offline") network.goOffline();
      else {
        await pass(15_000);
        network.requests.at(-1)!.fail();
      }
      await settled();
      // It opens its calendar again by itself from then on.
      assert.deepEqual([page.instructions, clock.waiting(), goesTo()], [["reveal", "say not shown"], 0, []], lose);
    }
  }
});

test("a month view older than a disconnection, which would open the disconnected calendar, waits for the service worker to go there, and says that its calendar is not shown when there is none", async () => {
  for (const worker of ["ready in time", "never ready", "refused"]) {
    const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
    const network = inMemoryNetwork(clock, { disconnectedPage: "installing" });
    const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
    snapshots.markDisconnected();
    clock.advance(1_000);
    const page = inMemoryPage(monthView);
    connectWallDisplay({ storage, clock, network, page });
    await settled();
    assert.deepEqual([page.instructions, page.revealed()], [[], false], worker);
    if (worker === "ready in time") network.installed();
    else if (worker === "refused") network.refuseInstallation();
    else clock.advance(twoMinutes);
    await settled();
    assert.deepEqual(page.instructions, [worker === "ready in time" ? `go to ${disconnected}&month=2027-06` : "say not shown"], worker);
    assert.deepEqual([clock.waiting(), network.requests.length], [0, 0], worker);
  }
});

for (const [what, { view, opensAgain }] of Object.entries(leavingPages)) {
  test(`${what} that loses the server with no service worker says that the connection is lost in place of its content, and opens again once the server answers`, async () => {
    for (const refused of [false, true]) {
      const { page, network, snapshots, answerAll, answer, pass, goesTo } = await withoutWorker(view, refused);
      await pass(15_000);
      network.requests.at(-1)!.fail();
      await settled();
      const lost = () => {
        assert.deepEqual([page.saysConnectionLost(), page.revealed(), goesTo()], [true, false, []]);
        assert.equal(page.instructions.filter((told) => told === "say connection lost").length, 1);
      };
      lost();
      assert.equal(snapshots.wasDisconnected(), true);
      // Neither another failure nor an error of the server is an answer, and closing a panel leads to no page either.
      await pass(3_000);
      network.requests.at(-1)!.fail();
      await settled();
      await pass(3_000);
      network.requests.at(-1)!.reply(500);
      await settled();
      page.dismiss("keeps the draft");
      page.pressSubmit();
      await settled();
      lost();
      await pass(3_000);
      // The calendar, and then the page's own content on a page that asks for it.
      for (let request = network.requests.length - 1, answers = 0; request < network.requests.length && goesTo().length === 0; request++) {
        assert.ok(++answers <= 3, "Expected the page to open again after at most three answers");
        await answer(network.requests[request]);
      }
      assert.deepEqual(goesTo(), [opensAgain]);
      await answerAll();
      assert.equal(goesTo().length, 1);
    }
  });
}

test("a form that stays when the server is lost does so with no service worker too, and can be saved once the server answers", async () => {
  const { page, network, answer, pass, goesTo } = await withoutWorker(eventForm, true);
  page.form.fields.title = "Dentist, moved to 3 pm";
  await pass(15_000);
  network.requests.at(-1)!.fail();
  await settled();
  assert.deepEqual([page.seen().message, page.revealed(), page.saysConnectionLost()], ["Calendar connection lost. Saving is unavailable.", true, false]);
  await pass(3_000);
  await answer(network.requests.at(-1)!);
  assert.deepEqual([page.seen().canSubmit, page.form.fields.title, goesTo()], [true, "Dentist, moved to 3 pm", []]);
});

test("the draft of a form that is taken off the screen with no service worker is kept for when it opens again", async () => {
  const wall = open({ ...leavingPages["the edit form of an event opened from the week"].view, calendarBehind: "revision-1" } as RenderedView, { worker: "installing" });
  wall.network.refuseInstallation();
  await settled();
  await wall.answerAll();
  wall.page.form.fields.title = "Dentist, moved to 3 pm";
  await wall.pass(15_000);
  wall.network.requests.at(-1)!.fail();
  await settled();
  assert.deepEqual([wall.page.saysConnectionLost(), wall.page.panel.calendar, wall.page.panel.keptDraft], [true, undefined, { title: "Dentist, moved to 3 pm" }]);
  // Nothing closes the panel that is not there, which would lead to a calendar that cannot be opened.
  wall.page.dismiss("discards the draft");
  assert.deepEqual([wall.goesTo(), wall.page.panel.keptDraft], [[], { title: "Dentist, moved to 3 pm" }]);
  await wall.pass(3_000);
  await wall.answer(wall.network.requests.at(-1)!, { calendarHtml: withSwimming, revision: "revision-2" });
  assert.deepEqual([wall.page.instructions.includes("show June 2027 behind"), wall.page.panel.keptDraft, wall.goesTo().length], [false, { title: "Dentist, moved to 3 pm" }, 1]);
});

test("a page that said that the connection is lost goes to the disconnected calendar once its service worker is ready and the server still does not answer", async () => {
  const wall = open(leavingPages["the add form of an event opened from the week"].view, { worker: "installing" });
  await settled();
  // A press asks the server before the checks have begun.
  wall.page.pressSubmit();
  await settled();
  wall.network.requests[0].fail();
  await settled();
  assert.deepEqual([wall.page.saysConnectionLost(), wall.goesTo()], [true, []]);
  wall.network.installed();
  await settled();
  wall.network.requests[1].fail();
  await settled();
  assert.deepEqual(wall.goesTo(), [`go to ${disconnected}&view=week&date=2027-06-06`]);
});

test("an event's details whose lock is taken and whose service worker is never ready says after two minutes that the connection is lost, and opens again once the lock is free and the server answers", async () => {
  const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
  storage.holdLock();
  await settled();
  const network = inMemoryNetwork(clock, { disconnectedPage: "installing" });
  const page = inMemoryPage(leavingPages["an event's details"].view);
  connectWallDisplay({ storage, clock, network, page });
  clock.advance(twoMinutes);
  await settled();
  assert.deepEqual(page.instructions, ["reveal", "say connection lost"]);
  clock.advance(60_000);
  await settled();
  storage.letGoOfLock();
  await settled();
  network.requests.at(-1)!.reply(200, {
    version: 1, title: "June 2027", month: "2027-06", calendarHtml: june, refreshedAt: clock.now(), expiresAt: clock.now() + day, canEdit: true, revision: "revision-1", eventState: "current",
  });
  await settled();
  assert.deepEqual(page.instructions, ["reveal", "say connection lost", "hide", "reload"]);
});

test("a picture goes on over a lost server with no service worker, and the touch that ends it shows what the page says then, which can be pressed", async () => {
  for (const [view, says] of [[monthView, "say not shown"], [leavingPages["the meal plan"].view, "say connection lost"]] as const) {
    const { page, network, idleness, pass, goesTo } = await withoutWorker(view, true);
    idleness.start();
    await pass(15_000);
    network.requests.at(-1)!.fail();
    await settled();
    assert.deepEqual([idleness.saysServerLost(), page.instructions.includes(says)], [true, false]);
    idleness.wake();
    await settled();
    assert.deepEqual([page.instructions.at(-1), goesTo(), idleness.keepsTouches()], [says, [], false]);
  }
});

test("a picture that begins over a page that says that the connection is lost ends with the 24 hours of the calendar it shows", async () => {
  const { network, clock, idleness, pass } = await withoutWorker(leavingPages["the meal plan"].view, true);
  await pass(15_000);
  network.requests.at(-1)!.fail();
  await settled();
  idleness.start();
  for (const [asleep, covered] of [[0, true], [day, false]] as const) {
    clock.sleep(asleep);
    await pass(3_000);
    network.requests.at(-1)!.fail();
    await settled();
    assert.equal(idleness.holdsPage(), covered);
  }
});

test("a page that says that the connection is lost stays under a picture that begins over it, and opens again with the touch that ends it once the server has answered", async () => {
  const { page, network, idleness, answerAll, answer, pass, goesTo } = await withoutWorker(leavingPages["an event's details"].view, true);
  await pass(15_000);
  network.requests.at(-1)!.fail();
  await settled();
  idleness.start();
  await pass(3_000);
  network.requests.at(-1)!.fail();
  await settled();
  await pass(3_000);
  assert.deepEqual([idleness.holdsPage(), page.instructions.at(-1)], [true, "say connection lost"]);
  await answer(network.requests.at(-1)!);
  assert.deepEqual(goesTo(), []);
  idleness.wake();
  await settled();
  assert.deepEqual(goesTo(), ["reload"]);
  await answerAll();
});
