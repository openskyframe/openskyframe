// An event panel on the wall display's connection module (#353), told through the in-memory adapters: when it closes, what
// becomes of the draft in it, and what the calendar behind it shows. What its form does is told in
// wall-connection-forms.test.ts and wall-connection-event.test.ts.
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { invalidationKey, snapshotKey, snapshotStore, type SnapshotStore } from "../src/browser/calendar-snapshot.ts";
import type { SnapshotEventState } from "../src/browser/snapshot-reply.ts";
import { connectWallDisplay, type EventFormSubject, type WallStorage } from "../src/browser/wall-connection.ts";
import {
  inMemoryClock, inMemoryIdleness, inMemoryNetwork, inMemoryPage, inMemoryStorage, type RenderedView,
} from "../src/browser/wall-connection-memory.ts";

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

/**
 * Another window of the display clears what is kept as it finds the server back, and keeps the calendar of `revision`
 * again half a second later. The panel's page has heard of neither yet.
 */
async function clearedAndKeptAgain({ clock, snapshots }: { clock: ReturnType<typeof inMemoryClock>; snapshots: SnapshotStore }, revision: string) {
  clock.advance(100);
  await snapshots.clearOnReconnect();
  clock.advance(500);
  assert.equal(await snapshots.keep(snapshotReply({ revision, refreshedAt: clock.now() }), clock.now(), true), true);
}

/** What the browser tells the panel's page of that, late: each key that was written or removed, or that all was cleared. */
const lateMessages: [string, (string | null)[]][] = [
  ["each key", [invalidationKey, snapshotKey + ".disconnected", snapshotKey, snapshotKey]],
  ["everything at once", [null]],
];

/**
 * An edit panel whose first snapshot request was answered, with a title typed in it. `draftAfterLostAnswer`: its draft was
 * kept after a save whose answer was lost.
 */
async function openPanel(subject: Partial<EventFormSubject> = {}, action: "Saving" | "Deleting" = "Saving", { draftAfterLostAnswer = false, eventState = "current" as SnapshotEventState } = {}) {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(noon);
  const network = inMemoryNetwork(clock, {});
  const page = inMemoryPage({
    kind: "form", action, address: "/wall/events/edit", calendarBehind: "calendar-1",
    subject: { about: "event", month: "2027-06", event: "event-7", ...subject }, draftAfterLostAnswer,
  });
  connectWallDisplay({ storage, clock, network, page });
  await settled();
  network.requests[0].reply(200, snapshotReply({ eventState }));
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
  assert.equal(restricted.page.panel.discarded, "every draft of the event");
});

test("a revoked pairing has every draft forgotten before the page waits for anything or leaves, and nothing done to the page after that keeps one", async () => {
  const { page, storage, told, nextRequest } = await openPanel();
  const asked = await nextRequest();
  // Another page of the display has the lock on what the display keeps, which the page waits for before it leaves.
  storage.holdLock();
  asked.reply(403, "");
  await settled();
  assert.deepEqual(told(), ["hide"]);
  assert.deepEqual([page.draftsForgotten(), page.panel.keptDraft], [true, undefined]);
  page.dismiss("keeps the draft");
  page.pressSubmit();
  await settled();
  storage.letGoOfLock();
  await settled();
  assert.deepEqual(told(), ["hide", "go to /wall"]);
  assert.equal(page.panel.keptDraft, undefined);
});

test("an event that may not be shown any more takes the panel and the calendar behind it off the screen while the page the household pressed for is arriving, and the display goes to the calendar 30 seconds after a press that came to nothing", async () => {
  const { page, clock, network, told, nextRequest } = await openPanel();
  page.startLeaving();
  (await nextRequest()).reply(200, snapshotReply({ revision: "calendar-2", eventState: "restricted" }));
  await settled();
  assert.deepEqual(told(), ["hide everything"]);
  assert.deepEqual([page.revealed(), page.panel.calendar, page.panel.discarded], [false, undefined, "every draft of the event"]);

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

for (const [about, messages] of lateMessages) {
  for (const [which, revision] of [["the same calendar", "calendar-1"], ["a changed calendar", "calendar-2"]]) {
    test(`another window clears what is kept and keeps ${which} before the panel hears of it, of ${about}: the calendar behind the panel leaves the screen, the lost server is asked at once, and the calendar of that reply is drawn once over the same draft`, async () => {
      const panel = await openPanel();
      const { page, clock, network, storage, told } = panel;
      (await panel.nextRequest()).fail();
      await settled();
      const asked = network.requests.length;
      await clearedAndKeptAgain(panel, revision);
      assert.deepEqual([page.panel.calendar, network.requests.length], ["as rendered", asked]);
      for (const key of messages) storage.changedElsewhere(key);
      assert.equal(page.panel.calendar, undefined);
      await settled();
      assert.equal(network.requests.length, asked + 1);
      for (let replies = 0; replies < 2; replies++) {
        network.requests.at(-1)!.reply(200, snapshotReply({ revision, refreshedAt: clock.now() }));
        await settled();
        assert.equal(page.panel.calendar, "June 2027");
        await panel.nextRequest();
      }
      assert.deepEqual(told().filter((each) => each !== "show nothing behind"), ["show June 2027 behind"]);
      assert.deepEqual(page.form.fields, { title: "Typed" });
    });
  }
}

test("another window clears what is kept and keeps a changed calendar before the panel hears of it, and the server is lost again before the panel is answered: the old calendar is not on screen during that outage", async () => {
  for (const lostBefore of [true, false]) {
    const panel = await openPanel();
    const { page, clock, network, storage } = panel;
    if (lostBefore) {
      (await panel.nextRequest()).fail();
      await settled();
    }
    await clearedAndKeptAgain(panel, "calendar-2");
    for (const key of lateMessages[0][1]) storage.changedElsewhere(key);
    await settled();
    // Until what the other window kept is an hour from its end, no request is answered.
    for (const until = clock.now() + day - 60 * 60_000; clock.now() < until; clock.advance(3_000)) {
      assert.equal(page.panel.calendar, undefined);
      network.requests.at(-1)!.fail();
      await settled();
    }
    assert.ok(panel.snapshots.read());
    assert.deepEqual(page.form.fields, { title: "Typed" });
  }
});

test("the panel's own reply is kept between another window's clearing and the message of it: the calendar that is drawn in the end is that of the panel's latest reply", async () => {
  for (const latest of ["calendar-2", "calendar-3"]) {
    const panel = await openPanel();
    const { page, clock, network, snapshots, storage } = panel;
    const drawn: string[] = [];
    const answer = async (revision: string) => {
      network.requests.at(-1)!.reply(200, snapshotReply({ revision, title: revision, refreshedAt: clock.now() }));
      await settled();
      drawn.push(String(page.panel.calendar));
    };
    (await panel.nextRequest()).fail();
    await settled();
    clock.advance(2_990);
    await snapshots.clearOnReconnect();
    clock.advance(10);
    await settled();
    await answer("calendar-2");
    for (const key of lateMessages[0][1]) storage.changedElsewhere(key);
    await panel.nextRequest();
    await answer(latest);
    assert.deepEqual(drawn, ["calendar-2", latest]);
  }
});

test("the panel is answered between another window's clearing and the message of it, and the server is lost again: its calendar is newer than the clearing and stays through the outage", async () => {
  const panel = await openPanel();
  const { page, clock, network, snapshots, storage } = panel;
  (await panel.nextRequest()).fail();
  await settled();
  clock.advance(2_990);
  await snapshots.clearOnReconnect();
  clock.advance(10);
  await settled();
  network.requests.at(-1)!.reply(200, snapshotReply({ refreshedAt: clock.now() }));
  await settled();
  for (const key of lateMessages[0][1]) storage.changedElsewhere(key);
  let away = 0;
  for (let second = 0; second < 3600; second++) {
    if (page.panel.calendar === undefined) away++;
    clock.advance(1000);
    await settled();
    network.requests.at(-1)!.fail();
    await settled();
  }
  assert.equal(away, 0);
});

test("another window that alone loses the server every 20 seconds, and keeps a calendar again each time: the calendar behind the panel is away only from such a clearing to the panel's own next reply", async () => {
  const { page, clock, network, snapshots, storage } = await openPanel();
  let away = 0;
  for (let second = 1; second <= 120; second++) {
    clock.advance(1000);
    await settled();
    network.requests.at(-1)!.reply(200, snapshotReply({ refreshedAt: clock.now() }));
    await settled();
    if (second % 20 === 0) snapshots.markDisconnected();
    if (second % 20 === 3 && await snapshots.keep(snapshotReply({ refreshedAt: clock.now() }), clock.now(), true)) {
      for (const key of lateMessages[0][1]) storage.changedElsewhere(key);
    }
    const olderThanClearing = network.requests.at(-1)!.sentAt <= Number(storage.getItem(invalidationKey));
    assert.equal(page.panel.calendar === undefined, olderThanClearing, `second ${second}`);
    if (olderThanClearing) away++;
  }
  assert.equal(away, 30);
});

test("a pairing that another window found revoked takes the calendar behind the panel and an event's details away at the first message of it, whichever that is, also when the display was paired again and a calendar kept before that", async () => {
  for (const open of [openPanel, openDetails]) for (const first of [invalidationKey, snapshotKey, null]) for (const pairedAgain of [false, true]) {
    const { page, clock, snapshots, storage } = await open();
    await snapshots.clearDisconnected(true);
    if (pairedAgain) {
      clock.advance(1);
      assert.equal(await snapshots.keep(snapshotReply({ refreshedAt: clock.now() }), clock.now(), true), true);
    }
    storage.changedElsewhere(first);
    assert.equal(page.panel.calendar, undefined, `${first}, paired again: ${pairedAgain}`);
  }
});

/**
 * Pages of one display that share what it keeps and hear of each other's changes to it, as a browser tells them: each
 * change of a value, to every page but the one that made it, a little later.
 */
function displayOfPages(clock: ReturnType<typeof inMemoryClock>) {
  const shared = inMemoryStorage();
  const pages: ((key: string | null, value: string | null) => void)[][] = [];
  function openPage(): WallStorage {
    const own: (typeof pages)[number] = [];
    pages.push(own);
    const changing = (key: string, change: () => void) => {
      const before = shared.entries.get(key);
      change();
      const value = shared.entries.get(key) ?? null;
      if ((before ?? null) === value) return;
      clock.wait(1, () => { for (const page of pages) if (page !== own) for (const listener of page) listener(key, value); });
    };
    return {
      ...shared,
      setItem: (key, value) => changing(key, () => shared.setItem(key, value)),
      removeItem: (key) => changing(key, () => shared.removeItem(key)),
      onChange(listener) { own.push(listener); },
    };
  }
  return {
    openPage,
    /** Everything is cleared for real, the time of the last clearing among it. */
    clearEverything() {
      shared.entries.clear();
      clock.wait(1, () => { for (const page of pages) for (const listener of page) listener(null, null); });
    },
  };
}

const pagesThatStay: Record<string, { rendered: RenderedView; covered?: true }> = {
  "a panel": {
    rendered: { kind: "form", action: "Saving", address: "/wall/events/edit", calendarBehind: "calendar-1", subject: { about: "event", month: "2027-06", event: "event-7" } },
  },
  "an event's details under a picture": {
    rendered: { kind: "event details", month: "2027-06", event: "event-7", revision: "revision-1", canEdit: true, calendarBehind: "calendar-1" }, covered: true,
  },
  "a month under a picture": {
    rendered: {
      kind: "calendar", shows: { kind: "month", date: "2027-06-01" }, title: "June 2027", calendarHtml: "<table></table>", perimeterHtml: "", refreshedAt: noon, requestedAt: noon, revision: "calendar-1",
    }, covered: true,
  },
  "the disconnected calendar": { rendered: { kind: "disconnected", shows: { kind: "month", date: "2027-06-01" } } },
};
const names = Object.keys(pagesThatStay);
for (const pair of names.flatMap((one, at) => names.slice(at).map((other) => [one, other]))) {
  test(`${pair.join(" and ")}, without the server, do not have each other ask it again and again once a third window cleared what is kept and kept it again`, async () => {
    // Kept again at once, a picture goes on. A moment later, it has ended and its page has left.
    for (const [clearing, keptAfter] of [["as the server is back", 0], ["as the server is back", 100], ["everything", 0], ["everything", 100]] as const) {
      const clock = inMemoryClock(noon);
      const display = displayOfPages(clock);
      let answers = true;
      /** Lets time pass in steps of 10 ms, in each of which every request that is on its way is answered, or fails. */
      const pass = async (duration: number) => {
        for (let passed = 0; passed < duration; passed += 10) {
          clock.advance(10);
          await settled();
          for (const { network, answered } of opened) {
            for (; answered.count < network.requests.length; answered.count++) {
              if (answers) network.requests[answered.count].reply(200, snapshotReply({ refreshedAt: clock.now() }));
              else network.requests[answered.count].fail();
            }
          }
          await settled();
        }
      };
      const opened: { network: ReturnType<typeof inMemoryNetwork>; answered: { count: number } }[] = [];
      const open = (name: string) => {
        const { rendered, covered } = pagesThatStay[name];
        const network = inMemoryNetwork(clock, {});
        opened.push({ network, answered: { count: 0 } });
        connectWallDisplay({ storage: display.openPage(), clock, network, page: inMemoryPage(rendered), ...(covered ? { idleness: inMemoryIdleness() } : {}) });
      };
      for (const name of pair) if (name !== "the disconnected calendar") open(name);
      const third = display.openPage();
      const snapshots = snapshotStore({ storage: third, lock: third.lock, now: clock.now });
      await settled();
      assert.equal(await snapshots.keep(snapshotReply({ refreshedAt: clock.now() }), clock.now(), true), true);
      await pass(1_000);
      answers = false;
      await pass(16_000);
      for (const name of pair) if (name === "the disconnected calendar") open(name);
      await pass(1_000);
      const before = opened.map(({ network }) => network.requests.length);
      if (clearing === "everything") display.clearEverything();
      else await snapshots.clearOnReconnect();
      await pass(keptAfter);
      await snapshots.keep(snapshotReply({ refreshedAt: clock.now() }), clock.now(), true);
      await pass(10_000);
      const asked = opened.map(({ network }, at) => network.requests.length - before[at]);
      // Once at the clearing, and every three seconds.
      assert.ok(asked.every((times) => times <= 5), `${clearing}, kept again after ${keptAfter} ms: ${asked} requests`);
    }
  });
}

test("everything that is kept is cleared for real, the time of the clearing among it, and a calendar is kept again before a panel or an event's details hear of it: the calendar leaves, and that of the next reply is drawn", async () => {
  for (const open of [openPanel, openDetails]) {
    const { page, clock, storage, snapshots, nextRequest } = await open();
    clock.advance(100);
    storage.entries.clear();
    assert.equal(await snapshots.keep(snapshotReply({ refreshedAt: clock.now() }), clock.now(), true), true);
    storage.changedElsewhere(null);
    storage.changedElsewhere(snapshotKey);
    assert.equal(page.panel.calendar, undefined);
    (await nextRequest()).reply(200, snapshotReply({ refreshedAt: clock.now() }));
    await settled();
    assert.equal(page.panel.calendar, "June 2027");
  }
});

test("until a panel's first request is answered, its calendar counts as asked for when the browser began to open the page: a clearing since then takes it away, and one before that, or a calendar that is only kept, does not", async () => {
  for (const [when, expected] of [["before", "as rendered"], ["since", undefined], ["never", "as rendered"]] as const) {
    const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
    const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
    if (when === "before") await snapshots.clearDisconnected(true);
    // The server's answer takes a second to come, and only then does the page's script run.
    clock.advance(1000);
    if (when === "since") await snapshots.clearDisconnected(true);
    clock.advance(1);
    const page = inMemoryPage({
      kind: "form", action: "Saving", address: "/wall/events/edit", calendarBehind: "calendar-1", subject: { about: "event", month: "2027-06", event: "event-7" },
    });
    // The browser counts its monotonic time from when it began to open the page.
    const began = noon + 1;
    connectWallDisplay({ storage, clock: { ...clock, monotonic: () => clock.now() - began }, network: inMemoryNetwork(clock, {}), page });
    await settled();
    assert.equal(await snapshots.keep(snapshotReply({ refreshedAt: clock.now() }), clock.now(), true), true);
    for (const key of [invalidationKey, snapshotKey]) storage.changedElsewhere(key);
    assert.equal(page.panel.calendar, expected, when);
  }
});

test("another window that only keeps a newer calendar, and clears nothing, does not take the calendar behind the panel or an event's details away", async () => {
  for (const open of [openPanel, openDetails]) {
    const { page, clock, network, snapshots, storage, told } = await open();
    const asked = network.requests.length;
    clock.advance(100);
    assert.equal(await snapshots.keep(snapshotReply({ revision: "calendar-2", refreshedAt: clock.now() }), clock.now(), true), true);
    storage.changedElsewhere(snapshotKey);
    await settled();
    assert.deepEqual([page.panel.calendar, told(), network.requests.length], ["as rendered", [], asked]);
  }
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

/** Presses Save, and has the snapshot request before the save answered: the save then waits for its answer. */
async function pressSave({ page, network }: Awaited<ReturnType<typeof openPanel>>) {
  page.pressSubmit();
  await settled();
  network.requests[1].reply(200, snapshotReply());
  await settled();
}

test("a draft is kept as one after a lost answer when the panel is left with a save that nobody heard the outcome of, and as any other once a save is answered (#456)", async () => {
  const week = { returnView: { kind: "week", date: "2027-06-09" } } as const;
  const lost = await openPanel(week);
  await pressSave(lost);
  lost.network.requests[2].fail();
  await settled();
  assert.deepEqual([lost.page.panel.keptDraft, lost.page.panel.keptAfterLostAnswer], [{ title: "Typed" }, true]);

  // The browser says that it is offline while the save is on its way: the page leaves without its answer.
  const offline = await openPanel(week);
  await pressSave(offline);
  offline.network.goOffline();
  assert.equal(offline.page.panel.keptAfterLostAnswer, true);

  const answered = await openPanel();
  await pressSave(answered);
  answered.network.requests[2].reply(400, { outcome: "invalid", message: "Enter a title." });
  await settled();
  answered.page.dismiss("keeps the draft");
  assert.equal(answered.page.panel.keptAfterLostAnswer, false);

  // A form the browser sends is left by the page that answers it.
  const series = await openPanel({ occurrence: "2027-06-17", scope: "series" });
  await pressSave(series);
  assert.deepEqual([series.page.panel.keptAsSent, series.page.panel.keptAfterLostAnswer], [true, true]);
});

test("a form that is opened with a draft kept after a lost answer does not say who changed what it is about, and its draft is kept so again until then (#456)", async () => {
  for (const [subject, words] of [
    [{}, "This event has changed since you opened this form."],
    [{ occurrence: "2027-06-17", scope: "occurrence" }, "This occurrence or its series has changed since you opened this form."],
    [{ occurrence: "2027-06-17", scope: "series" }, "This series has changed since you opened this form."],
  ] as const) {
    const { page } = await openPanel(subject, "Saving", { draftAfterLostAnswer: true, eventState: "changed" });
    assert.equal(page.form.shown?.message, words);
    page.dismiss("keeps the draft");
    assert.equal(page.panel.keptAfterLostAnswer, true);
  }
  const { page } = await openPanel({}, "Saving", { eventState: "changed" });
  assert.equal(page.form.shown?.message, "Another wall display changed this event.");
});

test("a deletion whose answer was lost and whose event is there, changed, says that another wall display changed it (#456)", async () => {
  const deletion = await openPanel({}, "Deleting");
  await pressSave(deletion);
  deletion.network.requests[2].fail();
  await settled();
  // The next snapshot request, which was set for 15 seconds after the last reply.
  (await deletion.nextRequest()).reply(200, snapshotReply({ eventState: "changed", refreshedAt: noon + 15_000 }));
  await settled();
  assert.equal(deletion.page.form.shown?.message, "Another wall display changed this event.");
});

/** The details of an event in their panel, whose first snapshot request was answered. */
async function openDetails(shown: { returnView?: { kind: "week"; date: string } } = {}) {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(noon);
  const network = inMemoryNetwork(clock, {});
  const page = inMemoryPage({
    kind: "event details", month: "2027-06", event: "event-7", revision: "revision-1", canEdit: true, calendarBehind: "calendar-1", ...shown,
  });
  connectWallDisplay({ storage, clock, network, page });
  await settled();
  network.requests[0].reply(200, snapshotReply());
  await settled();
  page.panel.keptDraft = { title: "Kept before" };
  const since = page.instructions.length;
  const nextRequest = async () => {
    clock.advance(15_000);
    await settled();
    return network.requests[network.requests.length - 1];
  };
  return {
    storage, clock, page, network, nextRequest, snapshots: snapshotStore({ storage, lock: storage.lock, now: clock.now }),
    told: () => page.instructions.slice(since),
  };
}

test("closing an event's details leaves their calendar on screen and goes to the view they were opened from, and what was typed into a form of the event stays kept", async () => {
  for (const dismissal of ["keeps the draft", "discards the draft"] as const) {
    const { page, told } = await openDetails();
    page.dismiss(dismissal);
    assert.deepEqual(told(), closed);
    assert.equal(page.panel.calendar, "as rendered");
    assert.deepEqual(page.panel.keptDraft, { title: "Kept before" });
    // A second press while the calendar is on its way does nothing more.
    page.dismiss(dismissal);
    assert.deepEqual(told(), closed);
  }
  const week = await openDetails({ returnView: { kind: "week", date: "2027-06-09" } });
  week.page.dismiss("keeps the draft");
  assert.deepEqual(week.told(), ["close panel", "go to /wall/calendar?view=week&date=2027-06-09 and keep its place"]);
});

test("a calendar that changed is drawn again behind an event's details, once, while the event itself is as it was", async () => {
  const { page, nextRequest, told } = await openDetails();
  for (let reply = 0; reply < 2; reply++) {
    (await nextRequest()).reply(200, snapshotReply({ revision: "calendar-2" }));
    await settled();
  }
  assert.deepEqual(told(), ["show June 2027 behind"]);
  assert.equal(page.panel.calendar, "June 2027");
});

test("details that are out of date, and those of an event that is gone or may not be shown any more, leave the screen with their calendar, and the drafts of the last two are discarded", async () => {
  for (const [eventState, instructions, discarded] of [
    ["changed", ["hide", "reload"], undefined],
    ["missing", ["hide", "reload"], "every draft of what is gone"],
    ["restricted", ["hide", "go to /wall/calendar?month=2027-06"], "every draft of the event"],
  ] as const) {
    const { page, nextRequest, told } = await openDetails();
    (await nextRequest()).reply(200, snapshotReply({ revision: "calendar-2", eventState }));
    await settled();
    assert.deepEqual(told(), instructions, eventState);
    assert.equal(page.panel.calendar, undefined, eventState);
    assert.equal(page.panel.discarded, discarded, eventState);
  }
  const revoked = await openDetails();
  (await revoked.nextRequest()).reply(403, "<h1>Display access required</h1>");
  await settled();
  assert.deepEqual(revoked.told(), ["hide", "go to /wall"]);
  assert.equal(revoked.page.panel.calendar, undefined);
});

test("as the server is lost an event's details leave for the disconnected calendar of their view, and a calendar that another page of the display cleared leaves them", async () => {
  const lost = await openDetails({ returnView: { kind: "week", date: "2027-06-09" } });
  (await lost.nextRequest()).fail();
  await settled();
  assert.deepEqual(lost.told(), ["hide", "go to /wall/calendar?disconnected=1&view=week&date=2027-06-09"]);

  const cleared = await openDetails();
  await cleared.snapshots.clearDisconnected(true);
  cleared.storage.changedElsewhere("openskyframe.disconnectedCalendar");
  assert.deepEqual(cleared.told(), ["show nothing behind"]);
  (await cleared.nextRequest()).reply(200, snapshotReply());
  await settled();
  assert.equal(cleared.page.panel.calendar, "June 2027");
});

for (const [about, messages] of lateMessages) {
  test(`another window clears what is kept and keeps the same calendar before an event's details hear of it, of ${about}: the calendar leaves the screen, and that of the reply to their next request, at its usual time, is drawn once`, async () => {
    const details = await openDetails();
    const { page, clock, network, storage, told } = details;
    const asked = network.requests.length;
    await clearedAndKeptAgain(details, "calendar-1");
    for (const key of messages) storage.changedElsewhere(key);
    assert.equal(page.panel.calendar, undefined);
    // 15 seconds after the last request, of which 600 milliseconds are over, and not before.
    clock.advance(14_399);
    await settled();
    assert.equal(network.requests.length, asked);
    clock.advance(1);
    await settled();
    assert.equal(network.requests.length, asked + 1);
    for (let replies = 0; replies < 2; replies++) {
      network.requests.at(-1)!.reply(200, snapshotReply({ refreshedAt: clock.now() }));
      await settled();
      assert.equal(page.panel.calendar, "June 2027");
      await details.nextRequest();
    }
    assert.deepEqual(told().filter((each) => each !== "show nothing behind"), ["show June 2027 behind"]);
  });
}

test("a page in a panel that is held while the display is idle has no calendar drawn behind it, though the event may be shown again meanwhile, and is replaced on wake", async () => {
  const about = { month: "2027-06", event: "event-7" };
  for (const [name, rendered, states] of [
    ["details, editing turned off", { kind: "event details", revision: "revision-1", canEdit: true, ...about }, { canEdit: false }],
    ["details, busy-only", { kind: "event details", revision: "revision-1", canEdit: true, ...about }, { eventState: "restricted" }],
    ["a form, busy-only", { kind: "form", action: "Saving", address: "/wall/events/edit", subject: { about: "event", ...about } }, { eventState: "restricted" }],
  ] as [string, RenderedView, object][]) {
    const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
    const network = inMemoryNetwork(clock, {});
    const idleness = inMemoryIdleness({ covered: false });
    const page = inMemoryPage({ ...rendered, calendarBehind: "calendar-1" } as RenderedView);
    connectWallDisplay({ storage, clock, network, page, idleness });
    await settled();
    network.requests[0].reply(200, snapshotReply());
    await settled();
    idleness.start();
    const answered = async (change: object) => {
      clock.advance(15_000);
      await settled();
      network.requests[network.requests.length - 1].reply(200, { ...snapshotReply(), ...change });
      await settled();
    };
    await answered({ revision: "calendar-2", ...states });
    const since = page.instructions.length;
    assert.equal(page.revealed(), false, name);
    await answered({ revision: "calendar-3" });
    await answered({ revision: "calendar-4", ...states });
    assert.deepEqual(page.instructions.slice(since).filter((each) => each.endsWith("behind")), [], name);
    assert.equal(page.panel.calendar, undefined, name);
    idleness.wake();
    await settled();
    assert.match(page.instructions.at(-1) ?? "", /^(reload|go to \/wall\/calendar\?month=2027-06)$/, name);
  }
});

test("details, and a form, whose event may not be shown any more are off the screen while the page the household pressed for is arriving, and no calendar is drawn behind them until they are replaced, though the event may be shown again meanwhile", async () => {
  for (const [name, opened, states, moves] of [
    ["details, deleted", openDetails, { eventState: "missing" }, "reload"],
    ["details, hidden", openDetails, { eventState: "restricted" }, "go to " + june],
    ["details, changed", openDetails, { eventState: "changed" }, "reload"],
    ["a form, hidden", openPanel, { eventState: "restricted" }, "go to " + june],
  ] as const) {
    for (const last of ["shown again", "as it became"]) {
      const { page, clock, network, told, nextRequest } = await opened();
      page.startLeaving();
      (await nextRequest()).reply(200, snapshotReply({ revision: "calendar-2", ...states }));
      await settled();
      assert.deepEqual(told(), ["hide everything"], name);
      assert.deepEqual([page.revealed(), page.panel.calendar], [false, undefined], name);
      // The press came to nothing, and 30 seconds after it the page is replaced, whatever the answer is then.
      clock.advance(15_000);
      await settled();
      network.requests[network.requests.length - 1].reply(200, snapshotReply({ revision: "calendar-3", ...(last === "shown again" ? {} : states) }));
      await settled();
      assert.deepEqual(told().filter((each) => each.endsWith("behind")), [], name);
      assert.equal(told().at(-1), moves, `${name}, ${last}`);
    }
  }
  const { page, told, nextRequest } = await openDetails();
  page.startLeaving();
  (await nextRequest()).reply(403, "<h1>Display access required</h1>");
  await settled();
  assert.deepEqual(told(), ["hide", "go to /wall"]);
});
