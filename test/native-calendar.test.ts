import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { householdPeriod } from "../src/event-timing.ts";
import { prepareNativeCalendar, type NativeEvent } from "../src/native-calendar.ts";

function nativeCalendarFixture(t: TestContext) {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const nativeCalendar = prepareNativeCalendar(database);
  function store(id: string, kind: NativeEvent["kind"], startsAt: string, endsAt: string) {
    const timezone = kind === "timed" ? "America/Chicago" : null;
    assert.ok(nativeCalendar.createEvent({ id, kind, startsAt, endsAt, title: id, notes: "", location: "", timezone }));
  }
  return { nativeCalendar, store };
}

// June 2027 in America/Chicago runs from 05:00 UTC on June 1 to 05:00 UTC on July 1.
function storeEventsAroundJune({ store }: ReturnType<typeof nativeCalendarFixture>) {
  store("timed-in-may", "timed", "2027-05-10T19:00:00.000Z", "2027-05-10T20:00:00.000Z");
  store("timed-ending-as-june-begins", "timed", "2027-06-01T03:00:00.000Z", "2027-06-01T05:00:00.000Z");
  store("timed-ending-just-inside-june", "timed", "2027-06-01T03:30:00.000Z", "2027-06-01T05:00:00.001Z");
  store("timed-in-june", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z");
  store("timed-from-may-to-july", "timed", "2027-05-20T12:00:00.000Z", "2027-07-04T12:00:00.000Z");
  store("timed-starting-late-on-june-30", "timed", "2027-07-01T04:59:59.999Z", "2027-07-01T06:00:00.000Z");
  store("timed-starting-as-june-ends", "timed", "2027-07-01T05:00:00.000Z", "2027-07-01T06:00:00.000Z");
  store("timed-in-july", "timed", "2027-07-10T19:00:00.000Z", "2027-07-10T20:00:00.000Z");
  store("all-day-may-31", "all-day", "2027-05-31", "2027-06-01");
  store("all-day-may-30-to-june-1", "all-day", "2027-05-30", "2027-06-02");
  store("all-day-june-21", "all-day", "2027-06-21", "2027-06-22");
  store("all-day-june-30", "all-day", "2027-06-30", "2027-07-01");
  store("all-day-july-1", "all-day", "2027-07-01", "2027-07-02");
}

const overlappingJune = [
  "timed-from-may-to-july",
  "all-day-may-30-to-june-1",
  "timed-ending-just-inside-june",
  "timed-in-june",
  "all-day-june-21",
  "all-day-june-30",
  "timed-starting-late-on-june-30",
];

test("the native calendar answers a period with exactly the single events that overlap it, in the order of their starts", (t) => {
  const fixture = nativeCalendarFixture(t);
  storeEventsAroundJune(fixture);

  const { events } = fixture.nativeCalendar.wallView(householdPeriod("2027-06-01", "2027-06-30", "America/Chicago"));

  assert.deepEqual(events.map((event) => event.visibility === "public" && event.id), overlappingJune);
});

test("the native calendar answers a period with no event that ends before it begins or starts after it ends", (t) => {
  const fixture = nativeCalendarFixture(t);
  storeEventsAroundJune(fixture);
  const june = householdPeriod("2027-06-01", "2027-06-30", "America/Chicago");

  const { events } = fixture.nativeCalendar.wallView(june);

  for (const event of events) {
    const [periodStart, periodEnd] = event.kind === "timed" ? [june.startsAt, june.endsAt] : ["2027-06-01", "2027-07-01"];
    assert.ok(event.endsAt > periodStart, `${event.endsAt} is not after the period begins`);
    assert.ok(event.startsAt < periodEnd, `${event.startsAt} is not before the period ends`);
  }
  assert.equal(events.length, overlappingJune.length);
});

test("the same stored events answer a period in another household timezone by that timezone's midnights", (t) => {
  const fixture = nativeCalendarFixture(t);
  // 8:00 AM on June 1 in Australia/Sydney, which is still May 31 in UTC and in America/Chicago.
  fixture.store("sydney-morning", "timed", "2027-05-31T22:00:00.000Z", "2027-05-31T23:00:00.000Z");
  fixture.store("all-day-june-1", "all-day", "2027-06-01", "2027-06-02");
  const ids = (householdTimezone: string) =>
    fixture.nativeCalendar.wallView(householdPeriod("2027-06-01", "2027-06-30", householdTimezone)).events
      .map((event) => event.visibility === "public" && event.id);

  assert.deepEqual(ids("Australia/Sydney"), ["sydney-morning", "all-day-june-1"]);
  assert.deepEqual(ids("America/Chicago"), ["all-day-june-1"]);
});

test("a busy-only native calendar answers a period with the same events without their details, and a hidden one with none", (t) => {
  const fixture = nativeCalendarFixture(t);
  storeEventsAroundJune(fixture);
  const june = householdPeriod("2027-06-01", "2027-06-30", "America/Chicago");

  fixture.nativeCalendar.saveSettings({ visibility: "busy-only", wallEditing: true });
  const busy = fixture.nativeCalendar.wallView(june).events;
  fixture.nativeCalendar.saveSettings({ visibility: "hidden", wallEditing: true });
  const hidden = fixture.nativeCalendar.wallView(june).events;

  assert.equal(busy.length, overlappingJune.length);
  assert.deepEqual(busy[3], { visibility: "busy-only", kind: "timed", startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z" });
  assert.deepEqual(hidden, []);
});

test("the native calendar answers the first and the last month a wall display can show with the events in them", (t) => {
  const { nativeCalendar, store } = nativeCalendarFixture(t);
  store("all-day-last-of-999", "all-day", "0999-12-31", "1000-01-01");
  // 8:00 PM UTC on the last date of the year 999 is already January 1 in Asia/Kolkata.
  store("timed-late-on-last-of-999", "timed", "0999-12-31T20:00:00.000Z", "0999-12-31T21:00:00.000Z");
  store("all-day-first-of-1000", "all-day", "1000-01-01", "1000-01-02");
  store("timed-first-of-1000", "timed", "1000-01-01T10:00:00.000Z", "1000-01-01T11:00:00.000Z");
  store("all-day-december-30-of-9999", "all-day", "9999-12-30", "9999-12-31");
  store("timed-last-of-9999", "timed", "9999-12-31T10:00:00.000Z", "9999-12-31T11:00:00.000Z");
  // 6:00 PM UTC on the last date of the year 9999 is in the year 10000 in Australia/Sydney.
  store("timed-late-on-last-of-9999", "timed", "9999-12-31T18:00:00.000Z", "9999-12-31T23:59:59.999Z");
  const ids = (firstDate: string, lastDate: string, householdTimezone: string) =>
    nativeCalendar.wallView(householdPeriod(firstDate, lastDate, householdTimezone)).events
      .map((event) => event.visibility === "public" && event.id);

  assert.deepEqual(ids("1000-01-01", "1000-01-31", "UTC"), ["all-day-first-of-1000", "timed-first-of-1000"]);
  assert.deepEqual(ids("1000-01-01", "1000-01-31", "Asia/Kolkata"),
    ["timed-late-on-last-of-999", "all-day-first-of-1000", "timed-first-of-1000"]);
  assert.deepEqual(ids("9999-12-01", "9999-12-31", "UTC"),
    ["all-day-december-30-of-9999", "timed-last-of-9999", "timed-late-on-last-of-9999"]);
  assert.deepEqual(ids("9999-12-01", "9999-12-31", "America/Chicago"),
    ["all-day-december-30-of-9999", "timed-last-of-9999", "timed-late-on-last-of-9999"]);
  assert.deepEqual(ids("9999-12-01", "9999-12-31", "Australia/Sydney"), ["all-day-december-30-of-9999", "timed-last-of-9999"]);
});
