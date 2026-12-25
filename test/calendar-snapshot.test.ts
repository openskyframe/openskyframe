import assert from "node:assert/strict";
import { test } from "node:test";
import { snapshotLifetime, snapshotStore } from "../src/browser/calendar-snapshot.ts";

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const noon = Date.UTC(2027, 5, 1, 12);

function wallDisplay(now: number) {
  const clock = { now };
  const stored = new Map<string, string>();
  const store = snapshotStore({
    storage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => { stored.set(key, value); },
      removeItem: (key) => { stored.delete(key); },
    },
    lock: (_name, action) => Promise.resolve().then(action),
    now: () => clock.now,
  });
  return { clock, store };
}

function snapshot(calendarHtml: string, refreshedAt: number) {
  return {
    version: 1,
    title: "June 2027",
    month: "2027-06",
    calendarHtml,
    refreshedAt,
    expiresAt: refreshedAt + day,
  };
}

test("a disconnected calendar snapshot kept now is read back with the same title, month and calendar", async () => {
  const { store } = wallDisplay(noon);

  assert.equal(await store.keep(snapshot("<table>Dentist</table>", noon), noon - 50), true);

  const read = store.read();
  assert.equal(read?.title, "June 2027");
  assert.equal(read?.month, "2027-06");
  assert.equal(read?.calendarHtml, "<table>Dentist</table>");
});

// #129: the snapshot names the calendar view it shows.
test("a snapshot of the agenda is read back with its view and date, and a month's is stored with its month and nothing else naming it", async () => {
  const { store } = wallDisplay(noon);
  const { month: _, ...unnamed } = snapshot("<ol>Dentist</ol>", noon);

  assert.equal(await store.keep({ ...unnamed, title: "June 10 – July 7, 2027", view: "agenda", date: "2027-06-10" }, noon - 50), true);
  assert.deepEqual([store.read()?.view, store.read()?.date, store.read()?.month], ["agenda", "2027-06-10", undefined]);

  store.clear();
  assert.equal(await store.keep(snapshot("<table>Dentist</table>", noon), noon - 40), true);
  const read = store.read();
  assert.deepEqual([read?.month, Object.hasOwn(read ?? {}, "view"), Object.hasOwn(read ?? {}, "date")], ["2027-06", false, false]);
});

for (const [direction, serverAhead] of [["behind", hour], ["ahead", -hour]] as const) {
  test(`a wall display whose clock is an hour ${direction} the server's still keeps and reads the snapshot`, async () => {
    const { clock, store } = wallDisplay(noon);

    assert.equal(await store.keep(snapshot("<table>Dentist</table>", noon + serverAhead), noon - 50), true);
    clock.now = noon + 60_000;

    assert.equal(store.read()?.calendarHtml, "<table>Dentist</table>");
    assert.equal(store.read()?.refreshedAt, noon + serverAhead);
  });
}

test("a snapshot can be read until 24 hours have passed on the wall display's clock since its request", async () => {
  const { clock, store } = wallDisplay(noon + 10);
  await store.keep(snapshot("<table>Dentist</table>", noon - hour), noon);

  clock.now = noon + day - 1;
  assert.equal(store.read()?.calendarHtml, "<table>Dentist</table>");

  clock.now = noon + day;
  assert.equal(store.read(), undefined);
});

test("a snapshot whose request is already 24 hours old is not stored", async () => {
  const { clock, store } = wallDisplay(noon + day);

  assert.equal(await store.keep(snapshot("<table>Dentist</table>", noon), noon), false);
  assert.equal(store.lastKept(), undefined);

  clock.now = noon + day - 1;
  assert.equal(await store.keep(snapshot("<table>Dentist</table>", noon), noon), true);
  assert.equal(store.lastKept()?.calendarHtml, "<table>Dentist</table>");
});

test("a snapshot requested at or before the moment the snapshot was cleared is not stored", async () => {
  const { clock, store } = wallDisplay(noon);
  await store.keep(snapshot("<table>Dentist</table>", noon), noon - 50);
  clock.now = noon + 100;
  await store.clearDisconnected(true);
  assert.equal(store.read(), undefined);

  clock.now = noon + 200;
  assert.equal(await store.keep(snapshot("<table>Dentist</table>", noon), noon + 99), false);
  assert.equal(await store.keep(snapshot("<table>Dentist</table>", noon), noon + 100), false);
  assert.equal(store.read(), undefined);

  assert.equal(await store.keep(snapshot("<table>Busy</table>", noon), noon + 101), true);
  assert.equal(store.read()?.calendarHtml, "<table>Busy</table>");
});

test("a snapshot from an older request does not replace one from a newer request", async () => {
  const { clock, store } = wallDisplay(noon + 300);
  await store.keep(snapshot("<table>Newer</table>", noon), noon + 200);

  clock.now = noon + 400;
  assert.equal(await store.keep(snapshot("<table>Older</table>", noon), noon + 100), false);

  assert.equal(store.read()?.calendarHtml, "<table>Newer</table>");
});

for (const behind of [1, 1_000]) {
  test(`a snapshot last checked ${behind} ms after what the wall display's clock now reads is still read`, async () => {
    const { clock, store } = wallDisplay(noon);
    await store.keep(snapshot("<table>Dentist</table>", noon), noon - 50);

    // Another page of the display, whose clock reads a moment earlier, or a clock set back by no more than the tolerance.
    clock.now = noon - behind;

    assert.equal(store.read()?.calendarHtml, "<table>Dentist</table>");
  });

  test(`a newer snapshot is kept when the last check was ${behind} ms after what the wall display's clock now reads`, async () => {
    const { clock, store } = wallDisplay(noon);
    await store.keep(snapshot("<table>Dentist</table>", noon), noon - 2_000);

    clock.now = noon - behind;
    assert.equal(await store.keep(snapshot("<table>Busy</table>", noon), noon - 1_500), true);

    assert.equal(store.read()?.calendarHtml, "<table>Busy</table>");
    // The latest check stays on record, so that a clock set back a little at a time is still found out.
    assert.equal(store.lastKept()?.checkedAt, noon);
  });
}

test("a snapshot last checked more than a second after what the wall display's clock now reads is not read", async () => {
  const { clock, store } = wallDisplay(noon);
  await store.keep(snapshot("<table>Dentist</table>", noon), noon - 50);

  clock.now = noon - 1_001;

  assert.equal(store.read(), undefined);
});

test("when the clock has gone back more than a second since the last check, the stored snapshot is cleared and nothing is stored", async () => {
  const { clock, store } = wallDisplay(noon);
  await store.keep(snapshot("<table>Dentist</table>", noon), noon - 2_000);

  clock.now = noon - 1_001;
  assert.equal(await store.keep(snapshot("<table>Busy</table>", noon), noon - 1_500), false);

  assert.equal(store.lastKept(), undefined);
  clock.now = noon + 1_000;
  assert.equal(store.read(), undefined);
});

test("a disconnected wall display keeps only an authorized refresh requested after the disconnection", async () => {
  const { clock, store } = wallDisplay(noon + 110);
  await store.keep(snapshot("<table>Private appointment</table>", noon), noon + 100);
  clock.now = noon + 200;
  store.markDisconnected();
  clock.now = noon + 300;

  assert.equal(await store.keep(snapshot("<table>Busy</table>", noon), noon + 250), false);
  assert.equal(await store.keep(snapshot("<table>Busy</table>", noon), noon + 200, true), false);
  assert.equal(await store.keep(snapshot("<table>Busy</table>", noon), noon + 150, true), false);
  assert.equal(store.read()?.calendarHtml, "<table>Private appointment</table>");
  assert.equal(store.wasDisconnected(), true);

  assert.equal(await store.keep(snapshot("<table>Busy</table>", noon), noon + 250, true), true);
  assert.equal(store.read()?.calendarHtml, "<table>Busy</table>");
  assert.equal(store.wasDisconnected(), false);

  // The earlier snapshot went in the same step: nothing requested before the refresh can come back.
  assert.equal(await store.keep(snapshot("<table>Private appointment</table>", noon), noon + 249, true), false);
  assert.equal(store.read()?.calendarHtml, "<table>Busy</table>");
});

test("the snapshot lifetime is 24 hours", () => {
  assert.equal(snapshotLifetime, day);
});
