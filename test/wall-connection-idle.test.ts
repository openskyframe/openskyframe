// The connection module while a picture covers an idle wall display (#360): the page is held under the picture and
// replaced once the display wakes, and a revoked pairing is followed at once. A held calendar view shows the calendar of
// the last reply, for reading only, until it is replaced (#383), and any other page nothing. First with an idleness that a test sets,
// then with the idle module itself, which says when the display wakes. A display that has gone dark (#364) holds its page
// in the same way, and a lost server does not light it either.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { startIdleDisplay } from "../src/browser/idle-display.ts";
import { inMemoryInputs, inMemoryLayer, inMemoryPage as inMemoryIdlePage, inMemoryScreensaver } from "../src/browser/idle-display-memory.ts";
import { seeded } from "../src/browser/falling-motion.ts";
import { snapshotKey, snapshotStore } from "../src/browser/calendar-snapshot.ts";
import { markReplacements } from "../src/browser/last-touch.ts";
import type { SnapshotReply } from "../src/browser/snapshot-reply.ts";
import { connectWallDisplay } from "../src/browser/wall-connection.ts";
import {
  inMemoryClock, inMemoryIdleness, inMemoryNetwork, inMemoryPage, inMemoryStorage, type RenderedView,
} from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);
const june = "<table><tr><td>Dentist</td></tr></table>";
const withSwimming = "<table><tr><td>Dentist</td><td>Swimming</td></tr></table>";

function reply(change: Partial<SnapshotReply> = {}) {
  return {
    version: 1, title: "June 2027", month: "2027-06", calendarHtml: june, refreshedAt: noon, expiresAt: noon + day, canEdit: true,
    revision: "revision-1", ...change,
  };
}

const monthView: RenderedView = {
  kind: "calendar", shows: { kind: "month", date: "2027-06-01" }, title: "June 2027", calendarHtml: june, perimeterHtml: "",
  refreshedAt: noon - 20, revision: "revision-1", requestedAt: noon - 30,
};
const eventDetails: RenderedView = { kind: "event details", month: "2027-06", event: "event-7", revision: "revision-1", canEdit: true };

/** A live page whose first request was answered with what it shows, and then a picture over it unless `covered` is false. */
async function open(rendered: RenderedView, { covered = true, first = reply() } = {}) {
  const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
  const network = inMemoryNetwork(clock);
  const idleness = inMemoryIdleness({ covered: false });
  const keptWhenTold: (string | undefined)[] = [];
  const page = inMemoryPage(rendered, () => keptWhenTold.push(snapshots.lastKept()?.calendarHtml));
  connectWallDisplay({ storage, clock, network, page, idleness });
  await settled();
  network.requests[0].reply(200, first);
  await settled();
  assert.equal(page.revealed(), true);
  if (covered) idleness.start();
  return {
    storage, clock, snapshots, network, idleness, page, keptWhenTold,
    /** The next check with the server, 15 seconds on, and its answer. */
    async nextCheck(status: number, body?: unknown) {
      const before = network.requests.length;
      clock.advance(15_000);
      await settled();
      assert.equal(network.requests.length, before + 1);
      network.requests[before].reply(status, body);
      await settled();
    },
  };
}
const openMonthView = () => open(monthView);

test("an idle page takes the calendar of every reply that changed it, for reading only, and is not reloaded; on wake it reloads once, and that calendar stays on screen until then", async () => {
  const { page, idleness, snapshots, clock, nextCheck } = await openMonthView();

  await nextCheck(200, reply({ calendarHtml: withSwimming, revision: "revision-2" }));
  assert.deepEqual(page.instructions, ["reveal", "show read-only June 2027"]);
  assert.equal(page.readOnly()?.calendarHtml, withSwimming);
  assert.equal(snapshots.lastKept()?.calendarHtml, withSwimming);
  for (const revision of ["revision-3", "revision-4", "revision-4", "revision-5"]) await nextCheck(200, reply({ revision, calendarHtml: revision }));
  assert.deepEqual(page.instructions, ["reveal", ...Array(4).fill("show read-only June 2027")]);

  idleness.wake();
  assert.deepEqual(page.instructions.slice(5), ["reload"]);
  assert.deepEqual(page.readOnly(), { shows: { kind: "month", date: "2027-06-01" }, title: "June 2027", calendarHtml: "revision-5", perimeterHtml: undefined, refreshedAt: noon, displayTimeAtRefresh: clock.now() });
  idleness.wake();
  clock.advance(29_999);
  await settled();
  assert.equal(page.instructions.filter((told) => told === "reload").length, 1);
});

test("a held page that the browser does not leave as it is told to asks again after half a minute, and the answer replaces it, or a lost server does", async () => {
  for (const [answers, goesTo] of [[true, "reload"], [false, "go to /wall/calendar?disconnected=1&month=2027-06"]] as const) {
    const { page, idleness, clock, network, nextCheck } = await openMonthView();
    await nextCheck(200, reply({ revision: "revision-2" }));
    idleness.wake();
    for (let time = 0; time < 3; time++) {
      const [asked, told] = [network.requests.length, page.instructions.length];
      clock.advance(30_000);
      await settled();
      assert.equal(network.requests.length, asked + 1);
      if (answers) network.requests[asked].reply(200, reply({ revision: "revision-2" }));
      else network.requests[asked].fail();
      await settled();
      assert.deepEqual(page.instructions.slice(told), [goesTo]);
    }
    assert.equal(clock.waiting(), 1);
  }
});

test("a page whose calendar is changed and then changed back while it is idle shows it as it is now, and is replaced on wake all the same", async () => {
  const { page, idleness, nextCheck } = await openMonthView();
  await nextCheck(200, reply({ revision: "revision-2" }));
  await nextCheck(200, reply());
  assert.equal(page.readOnly()?.calendarHtml, june);
  idleness.wake();
  assert.deepEqual(page.instructions, ["reveal", "show read-only June 2027", "show read-only June 2027", "reload"]);
});

test("an idle page whose calendar has not changed is neither hidden nor reloaded, during the picture or on wake, and goes on asking", async () => {
  const { page, idleness, network, clock, nextCheck } = await openMonthView();
  const waiting = clock.waiting();
  for (let check = 0; check < 200; check++) await nextCheck(200, reply());
  assert.equal(clock.waiting(), waiting);
  idleness.wake();
  assert.deepEqual(page.instructions, ["reveal"]);
  await nextCheck(200, reply());
  assert.equal(network.requests.length, 202);
});

test("a held page goes on asking for days with one timer, and holds one move", async () => {
  const { page, clock, idleness, nextCheck } = await openMonthView();
  const waiting = clock.waiting();
  for (let check = 0; check < 200; check++) await nextCheck(200, reply({ revision: `revision-${check + 2}` }));
  assert.equal(clock.waiting(), waiting);
  idleness.wake();
  assert.equal(page.instructions.at(-1), "reload");
  assert.equal(page.instructions.filter((told) => told === "reload").length, 1);
});

test("the picture is given the calendar of every reply, and nothing of a page that nobody left idle is held", async () => {
  const { page, idleness, nextCheck } = await open(monthView, { covered: false });
  await nextCheck(200, reply({ calendarHtml: withSwimming, revision: "revision-2" }));
  assert.deepEqual(page.instructions, ["reveal", "hide", "reload"]);
  assert.deepEqual(idleness.calendars.map(({ calendarHtml }) => calendarHtml), [june, withSwimming]);
});

test("a pairing revoked while the display is idle ends the picture, clears the kept snapshot and leaves for pairing at once, with nothing of the page left on screen", async () => {
  for (const changedBefore of [false, true]) {
    const { page, idleness, storage, keptWhenTold, nextCheck } = await openMonthView();
    if (changedBefore) await nextCheck(200, reply({ calendarHtml: withSwimming, revision: "revision-2" }));

    await nextCheck(403, "<h1>Display access required</h1>");
    assert.equal(idleness.ended(), true);
    assert.equal(page.revealed(), false);
    assert.equal(page.readOnly(), undefined);
    assert.ok(page.instructions.includes("hide everything"));
    assert.equal(page.instructions.at(-1), "go to /wall");
    assert.equal(keptWhenTold.at(-1), undefined);
    assert.doesNotMatch(JSON.stringify([...storage.entries]), /Dentist/);

    const told = page.instructions.length;
    idleness.wake();
    assert.equal(page.instructions.length, told);
  }
});

test("an event that may no longer be shown leaves an idle page at once, and on wake the display goes to the calendar without showing it", async () => {
  const { page, idleness, nextCheck } = await open(eventDetails, { first: reply({ eventState: "current" }) });

  await nextCheck(200, reply({ eventState: "restricted", canEdit: false }));
  assert.deepEqual(page.instructions, ["reveal", "hide everything"]);

  idleness.wake();
  assert.deepEqual(page.instructions, ["reveal", "hide everything", "hide", "go to /wall/calendar?month=2027-06"]);
});

test("a server lost while the display is idle is followed at once, whether or not a move was held", async () => {
  for (const changedBefore of [false, true]) {
    const { page, idleness, snapshots, network, nextCheck } = await openMonthView();
    if (changedBefore) await nextCheck(200, reply({ revision: "revision-2" }));
    network.goOffline();
    assert.equal(page.instructions.at(-1), "go to /wall/calendar?disconnected=1&month=2027-06");
    assert.equal(snapshots.wasDisconnected(), true);
    idleness.wake();
    assert.equal(page.instructions.filter((told) => told === "reload").length, 0);
  }
});

test("a held calendar is on screen no longer than a snapshot may be: with none kept any more, or 24 hours after it was asked for, the page is hidden", async () => {
  for (const ends of ["the kept snapshot is gone", "24 hours have passed"]) {
    const { page, storage, clock, network, nextCheck } = await openMonthView();
    await nextCheck(200, reply({ calendarHtml: withSwimming, revision: "revision-2" }));
    assert.ok(page.readOnly(), ends);
    if (ends === "24 hours have passed") clock.advance(day - 15_000);
    else storage.entries.clear();
    clock.advance(15_000);
    await settled();
    network.requests.at(-1)?.fail();
    await settled();
    assert.equal(page.readOnly(), undefined, ends);
    assert.equal(page.revealed(), false, ends);
    assert.ok(page.instructions.includes("hide everything"), ends);
  }
});

test("a held calendar that another window's page has cleared since, as one that learns of a revoked pairing does, is not on screen on wake, nor while the page waits to be replaced, also when that window keeps a new one", async () => {
  const cleared = ({ snapshots, storage }: Pick<Awaited<ReturnType<typeof openMonthView>>, "snapshots" | "storage">, told: boolean) => {
    const done = snapshots.clearDisconnected(true);
    return done.then(() => { if (told) storage.changedElsewhere(snapshotKey); });
  };
  // The browser may tell of the change only after the touch: the page looks as it wakes.
  for (const told of [false, true]) {
    const display = await openMonthView();
    await display.nextCheck(200, reply({ calendarHtml: withSwimming, revision: "revision-2" }));
    await cleared(display, told);
    assert.equal(display.page.readOnly() === undefined, told);
    display.idleness.wake();
    assert.deepEqual(display.page.instructions.slice(2), ["hide everything", "hide", "reload"]);
    assert.deepEqual([display.page.readOnly(), display.page.revealed()], [undefined, false]);
  }

  // Another window cleared all that is kept, which the browser tells of without saying what.
  const emptied = await openMonthView();
  await emptied.nextCheck(200, reply({ calendarHtml: withSwimming, revision: "revision-2" }));
  emptied.storage.clearedElsewhere();
  assert.deepEqual([emptied.page.readOnly(), emptied.page.instructions.at(-1)], [undefined, "hide everything"]);

  // On its way to the next page, which is slow to come.
  const leaving = await openMonthView();
  await leaving.nextCheck(200, reply({ calendarHtml: withSwimming, revision: "revision-2" }));
  leaving.idleness.wake();
  assert.ok(leaving.page.readOnly());
  await cleared(leaving, true);
  assert.deepEqual([leaving.page.readOnly(), leaving.page.instructions.at(-1)], [undefined, "hide everything"]);

  // The display was paired again there. What this page was told before that is not shown, and what it is told next is.
  const again = await openMonthView();
  await again.nextCheck(200, reply({ calendarHtml: withSwimming, revision: "revision-2" }));
  await cleared(again, true);
  again.clock.advance(1);
  assert.equal(await again.snapshots.keep(reply({ calendarHtml: june }), again.clock.now(), true), true);
  again.storage.changedElsewhere(snapshotKey);
  assert.equal(again.page.readOnly(), undefined);
  await again.nextCheck(200, reply({ calendarHtml: june, revision: "revision-3" }));
  assert.equal(again.page.readOnly()?.calendarHtml, june);
});

test("a held page that the browser puts away keeps nothing of the calendar, its regions among that", async () => {
  const { page, nextCheck } = await openMonthView();
  await nextCheck(200, reply({ calendarHtml: withSwimming, revision: "revision-2" }));
  page.putAway();
  assert.deepEqual([page.instructions.at(-1), page.readOnly()], ["hide everything", undefined]);
});

test("a calendar view that comes in place of one that showed it for reading only is on screen before it has kept its snapshot, unless the display was disconnected", async () => {
  for (const [followsReadOnly, disconnected, atOnce] of [[true, false, true], [false, false, false], [true, true, false]]) {
    const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
    const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
    if (disconnected) snapshots.markDisconnected();
    const page = inMemoryPage(monthView, undefined, undefined, { followsReadOnly });
    connectWallDisplay({ storage, clock, network: inMemoryNetwork(clock), page, idleness: inMemoryIdleness({ covered: false }) });
    assert.equal(page.revealed(), atOnce, `${followsReadOnly} ${disconnected}`);
  }
});

test("a draft on a form stays through a picture and a wake, whatever the server says of its event", async () => {
  const form: RenderedView = {
    kind: "form", action: "Saving", address: "/wall/events/event-7/edit",
    subject: { about: "event", month: "2027-06", event: "event-7" },
  };
  const { page, idleness, nextCheck } = await open(form, { first: reply({ eventState: "current" }) });
  page.form.fields.title = "Dentist, moved";
  await nextCheck(200, reply({ eventState: "changed", revision: "revision-2" }));
  idleness.wake();
  assert.equal(page.revealed(), true);
  assert.equal(page.seen().fields.title, "Dentist, moved");
  assert.match(page.seen().message, /Another wall display changed this event/);
  assert.ok(!page.instructions.some((told) => /reload|go to|hide/.test(told)));
});

test("a page the household is leaving as the display is let go is not reloaded in place of where it goes, and asks again soon", async () => {
  const { page, idleness, network, clock, nextCheck } = await openMonthView();
  await nextCheck(200, reply({ revision: "revision-2" }));
  page.startLeaving();
  idleness.wake();
  assert.deepEqual(page.instructions, ["reveal", "show read-only June 2027"]);

  // The browser did not leave after all.
  const asked = network.requests.length;
  clock.advance(3000);
  await settled();
  assert.equal(network.requests.length, asked + 1);
  network.requests[asked].reply(200, reply({ revision: "revision-2" }));
  await settled();
  assert.equal(page.instructions.at(-1), "reload");
});

test("a held page that the browser did not leave after all is replaced on the next answer, whatever that says", async () => {
  for (const [name, status, body] of [
    ["the calendar has changed back", 200, reply()], ["a server error", 500, "<h1>Error</h1>"], ["no snapshot", 200, "<h1>Sign in to the network</h1>"],
    ["a snapshot that cannot be kept", 200, { version: 1 }],
  ] as const) {
    const { page, idleness, network, clock, nextCheck } = await openMonthView();
    await nextCheck(200, reply({ revision: "revision-2" }));
    page.startLeaving();
    idleness.wake();
    assert.deepEqual(page.instructions, ["reveal", "show read-only June 2027"], name);
    clock.advance(3000);
    await settled();
    network.requests.at(-1)?.reply(status, body);
    await settled();
    assert.deepEqual(page.instructions.slice(2).filter((told) => !told.startsWith("show read-only")), ["reload"], name);
    assert.ok(page.readOnly(), name);
  }
});

test("whatever the server answers and whenever the display is touched or left, a page that is held is never left so: once nobody is idle or leaving, one answer replaces it", async () => {
  const outcomes = { shown: 0, replaced: 0 };
  for (let run = 0; run < 400; run++) {
    const next = seeded(run + 1);
    const { page, idleness, network, clock } = await openMonthView();
    const steps: string[] = [];
    const replaced = () => page.instructions.some((told) => /^(reload|go to)/.test(told));
    const answers: [string, number, unknown][] = [
      ["unchanged", 200, reply()], ["unchanged", 200, reply()], ["changed", 200, reply({ revision: "revision-2" })],
      ["changed again", 200, reply({ revision: "revision-3" })], ["error", 500, ""], ["nonsense", 200, "<h1>Hello</h1>"],
    ];
    const answer = async ([name, status, body]: (typeof answers)[number]) => {
      steps.push(name);
      const request = network.requests.at(-1);
      request?.reply(status, body);
      await settled();
    };
    for (let step = 0; step < 2 + run % 13 && !replaced(); step++) {
      const does = Math.floor(next() * 9);
      if (does < 2) { steps.push("wake"); idleness.wake(); }
      else if (does < 4) { steps.push("idle"); idleness.start(); }
      else if (does < 5) { steps.push("about to leave"); page.startLeaving(); }
      else {
        steps.push("time");
        clock.advance(15_000);
        await settled();
        // Now and then the server is slow, and what happens next happens before its answer.
        if (does < 8) await answer(answers[Math.floor(next() * answers.length)]);
      }
    }
    idleness.wake();
    // What is in flight is answered, and then one more check, with nothing that by itself replaces a page.
    await answer(answers[0]);
    for (let check = 0; check < 2 && !replaced(); check++) {
      clock.advance(15_000);
      await settled();
      await answer(answers[0]);
    }
    assert.ok(page.revealed() || replaced(), `held for good after ${steps.join(", ")}`);
    outcomes[page.revealed() ? "shown" : "replaced"]++;
  }
  // The runs reach both ends.
  assert.ok(outcomes.shown > 20 && outcomes.replaced > 20, JSON.stringify(outcomes));
});

const minute = 60_000;
/** The calendar of a reply with one date that holds these entries, as the idle module's in-memory page reads it. */
const calendarWith = (...titles: string[]) => JSON.stringify([{
  date: "2027-06-01", day: 1, heading: "1", weekend: false, today: true, more: 0,
  events: titles.map((title) => ({ id: title, title, time: "All day", allDay: true, from: null, to: null, profiles: [] })),
}]);

/** A page whose picture has just started, with the idle module and the connection module on it: a month view unless it is given another. */
async function idleDisplay({ rendered = monthView, ...given }: { rendered?: RenderedView } & Partial<SnapshotReply> = {}) {
  const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
  const [network, inputs, layer, screensaver] = [inMemoryNetwork(clock), inMemoryInputs(), inMemoryLayer(), inMemoryScreensaver()];
  const idlePage = inMemoryIdlePage();
  const seen: string[] = [];
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
  const page = inMemoryPage(rendered, (told) => {
    if (told.startsWith("hide")) idlePage.hideCalendar();
    // A form is shown in its state anew with every reply.
    if (told !== "show form") seen.push(`${told} under ${layer.over()}`);
  });
  const idleness = startIdleDisplay({ clock, storage, session: inMemoryStorage(), inputs, page: idlePage, layer, screensaver });
  connectWallDisplay({ storage, clock, network, page, idleness });
  await settled();
  const answered = async (status: number, body?: unknown) => {
    network.requests.at(-1)?.reply(status, body);
    await settled();
    // The index of the lists asks this too, which stays as it was.
    if (!network.requests.at(-1)?.url.startsWith("/wall/lists/reply")) return;
    network.requests.at(-1)?.reply(200, { revision: "lists-1" });
    await settled();
  };
  await answered(200, reply(given));
  /** Checks with the server 15 seconds apart, each answered so. */
  const checks = async (times: number, body = reply({ calendarHtml: "[]", ...given })) => {
    for (let check = 0; check < times; check++) {
      clock.advance(15_000);
      await settled();
      await answered(200, body);
    }
  };
  await checks(40);
  assert.deepEqual([layer.over(), seen], ["picture", ["reveal under nothing"]]);
  seen.length = 0;
  return {
    clock, inputs, layer, page, seen, told: screensaver.told, storage, snapshots, network, checks, idlePage,
    /** Time passes, and the server is asked if it is time to. */
    async pass(time: number) { clock.advance(time); await settled(); },
    answered,
  };
}

test("a picture takes three changes, and a touch then reaches nothing and has the page loaded once, after its click", async () => {
  const { inputs, seen, told, page, pass, answered } = await idleDisplay();
  for (const [index, titles] of [["Dentist"], ["Dentist", "Swimming"], ["Swimming"]].entries()) {
    await pass(15_000);
    await answered(200, reply({ calendarHtml: calendarWith(...titles), revision: `revision-${index + 2}` }));
  }
  assert.deepEqual(told.filter((each) => each.startsWith("update")), ["update June 2027: Dentist", "update June 2027: Dentist, Swimming", "update June 2027: Swimming"]);
  assert.equal(told.filter((each) => each.startsWith("start")).length, 1);
  assert.deepEqual(seen, Array(3).fill("show read-only June 2027 under picture"));

  const touch = inputs.press();
  await pass(100);
  assert.equal(page.readOnly()?.calendarHtml, calendarWith("Swimming"));
  assert.equal(seen.length, 3);
  touch.lift();
  assert.equal(touch.reachedPage(), false);
  await pass(300);
  assert.deepEqual(seen.slice(3), ["reload under clear layer"]);
  await pass(20_000);
  assert.equal(seen.length, 4);
});

test("a change that arrives while the waking touch is still down is on screen at once, and the page is loaded when that touch is over", async () => {
  const { inputs, seen, layer, pass, answered } = await idleDisplay();
  await pass(15_000);
  const touch = inputs.press();
  await answered(200, reply({ calendarHtml: calendarWith("Swimming"), revision: "revision-2" }));
  assert.deepEqual(seen, ["show read-only June 2027 under clear layer"]);
  await pass(5000);
  assert.equal(seen.length, 1);
  touch.lift();
  assert.equal(touch.reachedPage(), false);
  await pass(1000);
  assert.deepEqual(seen.slice(1), ["reload under clear layer"]);
  // Until the next page is there nothing reaches this one.
  assert.equal(layer.over(), "clear layer");
});

test("a pairing revoked as the picture runs, or while the waking touch is down, leaves for pairing without waiting for the touch, which reaches nothing", async () => {
  for (const touching of [false, true]) {
    const { inputs, seen, told, layer, pass, answered } = await idleDisplay();
    await pass(15_000);
    const touch = touching ? inputs.press() : undefined;
    await answered(403);
    assert.deepEqual(seen.map((each) => each.split(" under ")[0]), ["hide everything", "hide", "go to /wall"]);
    assert.equal(told.at(-1), "stop");
    assert.notEqual(layer.over(), "picture");
    const late = touch ?? inputs.press();
    late.lift();
    assert.equal(late.reachedPage(), false);
    await pass(20 * minute);
    assert.equal(seen.length, 3);
  }
});

test("a held calendar that may no longer be shown is gone in the moment a finger or a key wakes the display, and not only once it is lifted", async () => {
  for (const wakes of ["a finger", "a key"]) {
    const { inputs, seen, page, layer, snapshots, checks } = await idleDisplay();
    await checks(1, reply({ calendarHtml: calendarWith("Dentist"), revision: "revision-2" }));
    assert.ok(page.readOnly());
    // By another window, of which this one has not been told yet.
    await snapshots.clearDisconnected(true);
    if (wakes === "a finger") inputs.press();
    else inputs.does({ kind: "key down", key: "Enter", repeats: false });
    assert.deepEqual([page.readOnly(), page.revealed(), layer.over()], [undefined, false, "clear layer"], wakes);
    assert.deepEqual(seen.slice(1), ["hide everything under clear layer"]);
  }
});

/** The same, 360 minutes after the last touch. */
async function darkDisplay(options: Parameters<typeof idleDisplay>[0] = {}) {
  const display = await idleDisplay(options);
  await display.checks(4 * 350);
  assert.deepEqual([display.layer.over(), display.layer.isDrawing(), display.seen], ["black", false, []]);
  return {
    ...display,
    /** A tap, and what the page was told to do until a second after it. */
    async tap() {
      const before = display.seen.length;
      const touch = display.inputs.press();
      touch.lift();
      assert.equal(touch.reachedPage(), false);
      await display.pass(1000);
      return display.seen.slice(before);
    },
  };
}

test("a dark display stays dark through hours of changed calendars, another appearance and midnight, draws none of it, and a touch then has the page loaded once", async () => {
  const { layer, seen, told, checks, tap, clock } = await darkDisplay();
  const [before, waiting] = [told.length, clock.waiting()];
  await checks(200);
  assert.deepEqual(seen, []);
  await checks(200, reply({ calendarHtml: calendarWith("Dentist"), revision: "revision-2" }));
  await checks(200, reply({ calendarHtml: calendarWith("Dentist"), revision: "revision-2", appearance: { theme: "dark", effects: "reduced" } }));
  // The day ends, and with it the month.
  await checks(200, reply({ calendarHtml: calendarWith("Swimming"), title: "July 2027", month: "2027-07", revision: "revision-3" }));
  assert.deepEqual([layer.over(), layer.isDrawing(), clock.waiting()], ["black", false, waiting]);
  assert.deepEqual(seen, ["show read-only June 2027 under black", "show read-only July 2027 under black"]);
  assert.equal(told.length, before);
  assert.deepEqual(await tap(), ["reload under clear layer"]);
});

test("an unchanged calendar is on screen again as a dark display is touched, and is not loaded anew", async () => {
  const { layer, checks, tap } = await darkDisplay();
  await checks(400);
  assert.deepEqual(await tap(), []);
  assert.equal(layer.over(), "nothing");
});

test("a dark display that is hidden with a changed calendar under it has the page loaded then, so that it is there when the display is shown again", async () => {
  const { layer, seen, checks, idlePage } = await darkDisplay();
  await checks(1, reply({ revision: "revision-2" }));
  idlePage.hide();
  assert.deepEqual(seen.slice(1), ["reload under clear layer"]);
  assert.equal(layer.over(), "clear layer");
});

test("an event that may no longer be shown leaves the page of a dark display at once, and is not seen on wake", async () => {
  const { seen, checks, tap, page } = await darkDisplay({ rendered: eventDetails, eventState: "current" });
  await checks(1, reply({ eventState: "restricted", canEdit: false }));
  assert.deepEqual(seen, ["hide everything under black"]);
  assert.equal(page.revealed(), false);
  assert.deepEqual(await tap(), ["hide under clear layer", "go to /wall/calendar?month=2027-06 under clear layer"]);
});

test("a pairing revoked while the display is dark clears the kept snapshot and leaves for pairing at once, without a touch, whether or not the server was lost before", async () => {
  for (const lostBefore of [false, true]) {
    const { seen, network, pass, answered, storage, page } = await darkDisplay();
    if (lostBefore) {
      await pass(15_000);
      network.requests.at(-1)?.fail();
      await pass(0);
    }
    await pass(15_000);
    await answered(403);
    assert.equal(page.revealed(), false);
    assert.equal(seen.at(-1)?.split(" under ")[0], "go to /wall");
    assert.equal(page.readOnly(), undefined);
    assert.equal(seen.at(-3)?.split(" under ")[0], "hide everything");
    assert.doesNotMatch(JSON.stringify([...storage.entries]), /calendarHtml/);
  }
});

test("a server lost while the display is dark does not light it: a touch then goes to the disconnected calendar", async () => {
  const { layer, seen, network, snapshots, pass, tap } = await darkDisplay();
  await pass(15_000);
  network.requests.at(-1)?.fail();
  await pass(0);
  assert.equal(snapshots.wasDisconnected(), true);
  for (let check = 0; check < 400; check++) {
    await pass(15_000);
    network.requests.at(-1)?.fail();
    await pass(0);
  }
  assert.deepEqual([layer.over(), seen], ["black", ["show read-only June 2027 under black"]]);
  assert.deepEqual(await tap(), ["go to /wall/calendar?disconnected=1&month=2027-06 under clear layer"]);
  assert.ok(snapshots.read());
});

test("a browser that says it went offline does not light a dark display either", async () => {
  const { layer, seen, network, tap } = await darkDisplay();
  network.goOffline();
  assert.deepEqual([layer.over(), seen], ["black", ["show read-only June 2027 under black"]]);
  assert.deepEqual(await tap(), ["go to /wall/calendar?disconnected=1&month=2027-06 under clear layer"]);
});

test("a server that is lost and back while the display is dark leaves it dark, and a touch then opens the live calendar and not the disconnected one, with no page loaded again, whether or not the calendar changed", async () => {
  for (const revision of ["revision-1", "revision-2"]) {
    const { layer, network, snapshots, pass, checks, tap } = await darkDisplay();
    await pass(15_000);
    network.requests.at(-1)?.fail();
    await pass(0);
    await checks(20, reply({ revision }));
    assert.equal(layer.over(), "black");
    assert.equal(snapshots.wasDisconnected(), false);
    assert.deepEqual(await tap(), ["go to /wall/calendar?month=2027-06 under clear layer"]);
  }
});

test("whichever page a dark display was left on, one that a lost server would replace leaves for the live calendar it leads back to once the server has been back, and is never loaded again", async () => {
  const week = { kind: "week", date: "2027-06-07" } as const;
  const listsPage = { about: "stored", name: "List", returnView: week, page: { list: undefined, revision: "lists-1" } } as const;
  for (const [name, rendered, goesTo] of [
    ["the calendar's own address", { ...monthView, followsToday: true }, "/wall/calendar"],
    ["event details", eventDetails, "/wall/calendar?month=2027-06"],
    ["a refused deletion of a list", { kind: "lists confirmation", returnView: week }, "/wall/calendar?view=week&date=2027-06-07"],
    ["the chores of a display that shows today's week", { kind: "chores", returnView: { kind: "week" } }, "/wall/calendar?view=week"],
    ["a refused new list with nothing typed", { kind: "form", action: "Saving", address: "/wall/lists", subject: listsPage, renderedError: "Enter a list name." },
      "/wall/calendar?view=week&date=2027-06-07"],
  ] as [string, RenderedView, string][]) {
    const { network, pass, tap, answered, layer } = await darkDisplay({ rendered, eventState: "current" });
    await pass(15_000);
    network.requests.at(-1)?.fail();
    await pass(0);
    for (let check = 0; check < 3; check++) {
      await pass(15_000);
      await answered(200, reply({ revision: "revision-2" }));
    }
    assert.equal(layer.over(), "black", name);
    assert.deepEqual(await tap(), [...rendered.kind === "calendar" ? [] : ["hide under clear layer"], `go to ${goesTo} under clear layer`], name);
  }
});

test("a server found lost while the touch that ends dark is still down is followed when that touch is over, whatever was held before", async () => {
  for (const before of ["nothing", "a change", "a lost server"]) {
    const { inputs, seen, network, pass, checks } = await darkDisplay();
    if (before === "a change") await checks(1, reply({ revision: "revision-2" }));
    if (before === "a lost server") {
      await pass(15_000);
      network.requests.at(-1)?.fail();
      await pass(0);
    }
    const touch = inputs.press();
    await pass(15_000);
    network.requests.at(-1)?.fail();
    await pass(0);
    assert.deepEqual(seen.map((each) => each.split(" under ")[0]), ["show read-only June 2027"], before);
    touch.lift();
    assert.equal(touch.reachedPage(), false);
    await pass(1000);
    assert.deepEqual(seen.slice(1), ["go to /wall/calendar?disconnected=1&month=2027-06 under clear layer"], before);
  }
});

test("a dark display that has lost the server keeps the calendar for 24 hours and no longer", async () => {
  const { layer, network, snapshots, storage, pass } = await darkDisplay();
  const failedChecks = async (times: number) => {
    for (let check = 0; check < times; check++) {
      await pass(15_000);
      network.requests.at(-1)?.fail();
      await pass(0);
    }
  };
  await failedChecks(4 * 60 * 24 - 2);
  assert.ok(snapshots.read());
  await failedChecks(4);
  assert.equal(layer.over(), "black");
  assert.doesNotMatch(JSON.stringify([...storage.entries]), /calendarHtml/);
});

test("a clock set back while a dark display has lost the server does not keep the calendar for longer", async () => {
  const { clock, network, snapshots, storage, pass } = await darkDisplay();
  for (let check = 0; check < 4 * 60; check++) {
    await pass(15_000);
    network.requests.at(-1)?.fail();
    await pass(0);
  }
  assert.ok(snapshots.read());
  clock.setBack(30 * minute);
  await pass(15_000);
  network.requests.at(-1)?.fail();
  await pass(0);
  assert.doesNotMatch(JSON.stringify([...storage.entries]), /calendarHtml/);
});

test("a form with a draft on a dark display that loses the server is on wake as it was left", async () => {
  const form: RenderedView = {
    kind: "form", action: "Saving", address: "/wall/events/event-7/edit",
    subject: { about: "event", month: "2027-06", event: "event-7" },
  };
  const { page, network, pass, tap, seen } = await darkDisplay({ rendered: form, eventState: "current" });
  page.form.fields.title = "Dentist, moved";
  await pass(15_000);
  network.requests.at(-1)?.fail();
  await pass(0);
  await tap();
  assert.equal(page.revealed(), true);
  assert.equal(page.seen().fields.title, "Dentist, moved");
  assert.ok(!seen.some((told) => /reload|go to|hide/.test(told)), seen.join(", "));
});

test("whatever has a page replaced by itself, the time since the last touch goes on in the page that comes, and the display is dark there six hours after that touch", async () => {
  const disconnected: RenderedView = { kind: "disconnected", shows: { kind: "month", date: "2027-06-01" } };
  const today: RenderedView = { ...monthView, followsToday: true };
  type Answer = (network: ReturnType<typeof inMemoryNetwork>) => void;
  const answers = (body: unknown): Answer => (network) => network.requests.at(-1)?.reply(200, body);
  for (const [name, rendered, answer, told] of [
    ["a changed calendar", monthView, answers(reply({ revision: "revision-2" })), "reload"],
    ["midnight", today, answers(reply({ title: "July 2027", month: "2027-07", revision: "revision-2" })), "reload"],
    ["a server that is lost", monthView, (network) => network.requests.at(-1)?.fail(), "go to /wall/calendar?disconnected=1&month=2027-06"],
    ["a server that is back", disconnected, answers(undefined), "go to /wall/calendar?month=2027-06"],
  ] as [string, RenderedView, Answer, string][]) {
    const [storage, session, clock] = [inMemoryStorage(), inMemoryStorage(), inMemoryClock(noon)];
    const network = inMemoryNetwork(clock);
    /** The idle module of a page of this display with nothing on it that a picture can draw, so that none holds the page. */
    const openIdle = () => {
      const [idlePage, layer] = [inMemoryIdlePage({ calendar: "none" }), inMemoryLayer()];
      const idleness = startIdleDisplay({ clock, storage, session, inputs: inMemoryInputs(), page: idlePage, layer, screensaver: inMemoryScreensaver() });
      return { idleness, layer };
    };
    const { idleness } = openIdle();
    clock.advance(200 * minute);
    const page = inMemoryPage(rendered);
    connectWallDisplay({ storage, clock, network, page: markReplacements(page, () => false, { clock, session }), idleness: rendered === disconnected ? undefined : idleness });
    for (let step = 0; step < 6 && !page.instructions.includes(told); step++) {
      await settled();
      answer(network);
      await settled();
      if (!page.instructions.includes(told)) clock.advance(15_000);
    }
    assert.ok(page.instructions.includes(told), `${name}: ${page.instructions.join(", ")}`);
    const since = clock.now() - noon;
    const { layer } = openIdle();
    clock.advance(360 * minute - since - 1);
    assert.equal(layer.over(), "nothing", name);
    clock.advance(1);
    assert.equal(layer.over(), "black", name);
  }
});

test("a list's page held while the display is dark opens its own address on wake and keeps its place, and does so again when the browser does not leave it", async () => {
  const listsPage: RenderedView = { kind: "form", action: "Saving", address: "/wall/lists/items/remove", subject: { about: "stored", name: "Item", page: { list: "list-1", revision: "as rendered" } } };
  const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
  const [network, inputs, layer] = [inMemoryNetwork(clock), inMemoryInputs(), inMemoryLayer()];
  const page = inMemoryPage(listsPage);
  const idleness = startIdleDisplay({ clock, storage, session: inMemoryStorage(), inputs, page: inMemoryIdlePage({ calendar: "none" }), layer, screensaver: inMemoryScreensaver() });
  clock.advance(360 * minute);
  connectWallDisplay({ storage, clock, network, page, idleness });
  const answered = async () => {
    await settled();
    network.requests.at(-1)?.reply(200, reply());
    await settled();
    network.requests.at(-1)?.reply(200, { revision: "changed" });
    await settled();
  };
  await answered();
  assert.deepEqual([layer.over(), page.instructions.at(-1)], ["black", "hide everything"]);
  const opens = "go to /wall/lists/view?list=list-1 and keep its place";
  inputs.press().lift();
  clock.advance(1000);
  assert.deepEqual(page.instructions.slice(-2), ["hide", opens]);
  for (let time = 2; time < 4; time++) {
    clock.advance(30_000);
    await answered();
    assert.equal(page.instructions.filter((told) => told === opens).length, time);
  }
  assert.equal(page.instructions.includes("reload"), false);
});
