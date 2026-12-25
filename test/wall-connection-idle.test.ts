// The connection module while a picture covers an idle wall display (#360): the page is held under the picture and
// replaced once the display wakes, and a revoked pairing is followed at once. First with an idleness that a test sets,
// then with the idle module itself, which says when the display wakes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { startIdleDisplay } from "../src/browser/idle-display.ts";
import { inMemoryInputs, inMemoryLayer, inMemoryPage as inMemoryIdlePage, inMemoryScreensaver } from "../src/browser/idle-display-memory.ts";
import { seeded } from "../src/browser/falling-motion.ts";
import { snapshotStore } from "../src/browser/calendar-snapshot.ts";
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

test("a changed calendar hides an idle page and does not reload it; on wake it reloads once, however often the calendar changed", async () => {
  const { page, idleness, snapshots, clock, nextCheck } = await openMonthView();

  await nextCheck(200, reply({ calendarHtml: withSwimming, revision: "revision-2" }));
  assert.deepEqual(page.instructions, ["reveal", "hide everything"]);
  assert.equal(page.revealed(), false);
  assert.equal(snapshots.lastKept()?.calendarHtml, withSwimming);
  for (const revision of ["revision-3", "revision-4", "revision-4", "revision-5"]) await nextCheck(200, reply({ revision }));
  assert.deepEqual(page.instructions, ["reveal", "hide everything"]);

  idleness.wake();
  assert.deepEqual(page.instructions, ["reveal", "hide everything", "hide", "reload"]);
  idleness.wake();
  clock.advance(60_000);
  await settled();
  assert.equal(page.instructions.filter((told) => told === "reload").length, 1);
  assert.equal(clock.waiting(), 0);
});

test("a page whose calendar is changed and then changed back while it is idle is replaced on wake all the same", async () => {
  const { page, idleness, nextCheck } = await openMonthView();
  await nextCheck(200, reply({ revision: "revision-2" }));
  await nextCheck(200, reply());
  idleness.wake();
  assert.deepEqual(page.instructions, ["reveal", "hide everything", "hide", "reload"]);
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
  assert.deepEqual(page.instructions, ["reveal", "hide everything", "hide", "reload"]);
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
  assert.deepEqual(page.instructions, ["reveal", "hide everything"]);

  // The browser did not leave after all.
  const asked = network.requests.length;
  clock.advance(3000);
  await settled();
  assert.equal(network.requests.length, asked + 1);
  network.requests[asked].reply(200, reply({ revision: "revision-2" }));
  await settled();
  assert.equal(page.instructions.at(-1), "reload");
});

test("a hidden page that the browser did not leave after all is replaced on the next answer, whatever that says", async () => {
  for (const [name, status, body] of [
    ["the calendar has changed back", 200, reply()], ["a server error", 500, "<h1>Error</h1>"], ["no snapshot", 200, "<h1>Sign in to the network</h1>"],
    ["a snapshot that cannot be kept", 200, { version: 1 }],
  ] as const) {
    const { page, idleness, network, clock, nextCheck } = await openMonthView();
    await nextCheck(200, reply({ revision: "revision-2" }));
    page.startLeaving();
    idleness.wake();
    assert.deepEqual(page.instructions, ["reveal", "hide everything"], name);
    clock.advance(3000);
    await settled();
    network.requests.at(-1)?.reply(status, body);
    await settled();
    assert.deepEqual(page.instructions.slice(2), ["hide", "reload"], name);
  }
});

test("whatever the server answers and whenever the display is touched or left, a page that is hidden is never left so: once nobody is idle or leaving, one answer replaces it", async () => {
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
    assert.ok(page.revealed() || replaced(), `hidden for good after ${steps.join(", ")}`);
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

/** A month view whose picture has just started, with the idle module and the connection module on one page. */
async function idleDisplay() {
  const [storage, clock] = [inMemoryStorage(), inMemoryClock(noon)];
  const [network, inputs, layer, screensaver] = [inMemoryNetwork(clock), inMemoryInputs(), inMemoryLayer(), inMemoryScreensaver()];
  const idlePage = inMemoryIdlePage();
  const seen: string[] = [];
  const page = inMemoryPage(monthView, (told) => {
    if (told.startsWith("hide")) idlePage.hideCalendar();
    seen.push(`${told} under ${layer.over()}`);
  });
  const idleness = startIdleDisplay({ clock, storage, inputs, page: idlePage, layer, screensaver });
  connectWallDisplay({ storage, clock, network, page, idleness });
  await settled();
  const answered = async (status: number, body?: unknown) => {
    network.requests.at(-1)?.reply(status, body);
    await settled();
  };
  await answered(200, reply());
  for (let check = 0; check < 40; check++) {
    clock.advance(15_000);
    await settled();
    await answered(200, reply({ calendarHtml: "[]" }));
  }
  assert.deepEqual([layer.over(), seen], ["picture", ["reveal under nothing"]]);
  seen.length = 0;
  return {
    clock, inputs, layer, page, seen, told: screensaver.told,
    /** Time passes, and the server is asked if it is time to. */
    async pass(time: number) { clock.advance(time); await settled(); },
    answered,
  };
}

test("a picture takes three changes, and a touch then reaches nothing and has the page loaded once, after its click", async () => {
  const { inputs, seen, told, pass, answered } = await idleDisplay();
  for (const [index, titles] of [["Dentist"], ["Dentist", "Swimming"], ["Swimming"]].entries()) {
    await pass(15_000);
    await answered(200, reply({ calendarHtml: calendarWith(...titles), revision: `revision-${index + 2}` }));
  }
  assert.deepEqual(told.filter((each) => each.startsWith("update")), ["update June 2027: Dentist", "update June 2027: Dentist, Swimming", "update June 2027: Swimming"]);
  assert.equal(told.filter((each) => each.startsWith("start")).length, 1);
  assert.deepEqual(seen, ["hide everything under picture"]);

  const touch = inputs.press();
  await pass(100);
  assert.deepEqual(seen, ["hide everything under picture"]);
  touch.lift();
  assert.equal(touch.reachedPage(), false);
  await pass(300);
  assert.deepEqual(seen.slice(1), ["hide under nothing", "reload under nothing"]);
  await pass(minute);
  assert.equal(seen.length, 3);
});

test("a change that arrives while the waking touch is still down hides the page at once, and it is loaded when that touch is over", async () => {
  const { inputs, seen, layer, pass, answered } = await idleDisplay();
  await pass(15_000);
  const touch = inputs.press();
  await answered(200, reply({ calendarHtml: calendarWith("Swimming"), revision: "revision-2" }));
  assert.deepEqual(seen, ["hide everything under clear layer"]);
  await pass(5000);
  assert.equal(seen.length, 1);
  touch.lift();
  assert.equal(touch.reachedPage(), false);
  await pass(1000);
  assert.deepEqual(seen.slice(1), ["hide under nothing", "reload under nothing"]);
  assert.equal(layer.over(), "nothing");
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
