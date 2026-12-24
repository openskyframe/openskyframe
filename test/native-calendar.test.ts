import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { householdPeriod, occurrencesIn, type Period, type RecurrenceRule } from "../src/event-timing.ts";
import { householdMigrations, migrateHouseholdDatabase } from "../src/household-migrations.ts";
import { prepareNativeCalendar, type NativeEvent, type NativeRecurrenceException } from "../src/native-calendar.ts";
import { benchmarkSeed, benchmarkTimezone } from "../src/benchmark-household.ts";
import { openHouseholdStore } from "../src/household-store.ts";
import { benchmarkHousehold, benchmarkHouseholdFromCommand, generateBenchmarkHousehold } from "./benchmark-fixture.ts";

function nativeCalendarFixture(t: TestContext) {
  // Opened as the household store opens the household's database: with foreign keys enforced.
  const database = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  t.after(() => database.close());
  migrateHouseholdDatabase(database);
  const nativeCalendar = prepareNativeCalendar(database);
  function store(id: string, kind: NativeEvent["kind"], startsAt: string, endsAt: string, recurrence?: RecurrenceRule, eventTimezone = "America/Chicago") {
    const timezone = kind === "timed" ? eventTimezone : null;
    assert.ok(nativeCalendar.createEvent({
      id, kind, startsAt, endsAt, title: id, notes: "", location: "", timezone, ...(recurrence ? { recurrence } : {}),
    }));
  }
  /** Runs a change as the household store runs every change: inside a transaction. */
  function inTransaction<Result>(change: () => Result) {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = change();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
  return { database, nativeCalendar, store, inTransaction };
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

function rule(frequency: RecurrenceRule["frequency"], end: { endDate: string } | { count: number } | undefined = undefined, weekdays: RecurrenceRule["weekdays"] = []): RecurrenceRule {
  return { frequency, weekdays, endDate: null, count: null, ...end };
}

test("the native calendar stores a series as the same event with its recurrence rule, and reads a single event back with none", (t) => {
  const { nativeCalendar, store } = nativeCalendarFixture(t);
  store("lesson", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z", rule("weekly", { endDate: "2027-12-23" }, ["monday", "thursday"]));
  store("birthday", "all-day", "2027-06-21", "2027-06-22", rule("yearly"));
  store("rent", "timed", "2027-06-15T14:00:00.000Z", "2027-06-15T15:00:00.000Z", rule("monthly", { count: 12 }));
  store("walk", "all-day", "2027-06-01", "2027-06-02", rule("daily"));
  store("dentist", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z");

  assert.deepEqual(nativeCalendar.findEvent("lesson")?.recurrence, rule("weekly", { endDate: "2027-12-23" }, ["monday", "thursday"]));
  assert.deepEqual(nativeCalendar.findEvent("birthday")?.recurrence, rule("yearly"));
  assert.deepEqual(nativeCalendar.findEvent("rent")?.recurrence, rule("monthly", { count: 12 }));
  assert.deepEqual(nativeCalendar.findEvent("walk")?.recurrence, rule("daily"));
  const { revision, ...dentist } = nativeCalendar.findEvent("dentist") ?? {};
  assert.deepEqual(dentist, {
    id: "dentist", kind: "timed", startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z",
    title: "dentist", notes: "", location: "", timezone: "America/Chicago",
  });
});

test("a repeat of the request that created a series is the same series, and the same request with another recurrence rule is not", (t) => {
  const { nativeCalendar } = nativeCalendarFixture(t);
  const walk: NativeEvent = {
    id: "walk", kind: "all-day", startsAt: "2027-06-01", endsAt: "2027-06-02", title: "Walk", notes: "", location: "", timezone: null,
    recurrence: rule("weekly", { count: 10 }, ["tuesday", "friday"]),
  };

  assert.equal(nativeCalendar.createEvent(walk), true);
  assert.equal(nativeCalendar.createEvent(walk), true);
  assert.equal(nativeCalendar.createEvent({ ...walk, recurrence: rule("weekly", { count: 11 }, ["tuesday", "friday"]) }), false);
  assert.equal(nativeCalendar.createEvent({ ...walk, recurrence: rule("weekly", { count: 10 }, ["tuesday"]) }), false);
  assert.equal(nativeCalendar.createEvent({ ...walk, recurrence: undefined }), false);
  assert.deepEqual(nativeCalendar.findEvent("walk")?.recurrence, rule("weekly", { count: 10 }, ["tuesday", "friday"]));
});

test("events stored before series existed are read back unchanged, as single events", (t) => {
  // The events table as it was before this work: no column of a recurrence rule. A database from before schema
  // versions is known by its household table.
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  database.exec(`
    CREATE TABLE household (singleton INTEGER PRIMARY KEY CHECK (singleton = 1)) STRICT;
    CREATE TABLE native_calendar_events (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('timed', 'all-day')),
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      timezone TEXT,
      revision TEXT NOT NULL DEFAULT 'initial'
    ) STRICT;
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, revision)
    VALUES ('dentist', 'timed', '2027-06-10T19:00:00.000Z', '2027-06-10T20:00:00.000Z', 'Dentist', 'Bring forms', 'Main Street', 'America/Chicago', 'r1'),
           ('old-timed', 'timed', '2027-06-11T19:00:00.000Z', '2027-06-11T20:00:00.000Z', 'Before event timezones', '', '', NULL, 'initial'),
           ('holiday', 'all-day', '2027-06-21', '2027-06-22', 'School holiday', '', '', NULL, 'r2');
  `);
  const before = database.prepare("SELECT id, kind, starts_at, ends_at, title, notes, location, timezone, revision FROM native_calendar_events ORDER BY id").all();

  migrateHouseholdDatabase(database);
  const nativeCalendar = prepareNativeCalendar(database);
  // Opening the same household again changes nothing more.
  migrateHouseholdDatabase(database);

  assert.deepEqual(database.prepare("SELECT id, kind, starts_at, ends_at, title, notes, location, timezone, revision FROM native_calendar_events ORDER BY id").all(), before);
  assert.deepEqual(nativeCalendar.findEvent("dentist"), {
    id: "dentist", kind: "timed", startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z",
    title: "Dentist", notes: "Bring forms", location: "Main Street", timezone: "America/Chicago", revision: "r1",
  });
  assert.deepEqual(nativeCalendar.findEvent("old-timed"), {
    id: "old-timed", kind: "timed", startsAt: "2027-06-11T19:00:00.000Z", endsAt: "2027-06-11T20:00:00.000Z",
    title: "Before event timezones", notes: "", location: "", timezone: null, revision: "initial",
  });
  assert.deepEqual(nativeCalendar.wallView(householdPeriod("2027-06-01", "2027-06-30", "America/Chicago")).events, [
    { visibility: "public", id: "dentist", kind: "timed", startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z", title: "Dentist", notes: "Bring forms", location: "Main Street" },
    { visibility: "public", id: "old-timed", kind: "timed", startsAt: "2027-06-11T19:00:00.000Z", endsAt: "2027-06-11T20:00:00.000Z", title: "Before event timezones", notes: "", location: "" },
    { visibility: "public", id: "holiday", kind: "all-day", startsAt: "2027-06-21", endsAt: "2027-06-22", title: "School holiday", notes: "", location: "" },
  ]);
});

test("the native calendar answers a period with the single events that overlap it and every series that starts before it ends and has not ended before it begins, and with no other event", (t) => {
  const fixture = nativeCalendarFixture(t);
  const { store } = fixture;
  storeEventsAroundJune(fixture);
  // Each timed series is from 2:00 PM to 3:00 PM in America/Chicago unless it says otherwise.
  store("series-with-no-end-from-2020", "timed", "2020-01-06T20:00:00.000Z", "2020-01-06T21:00:00.000Z", rule("weekly"));
  // It has no occurrence in June, and is part of the answer all the same: it has started and has not ended.
  store("series-yearly-in-december", "timed", "2020-12-01T20:00:00.000Z", "2020-12-01T21:00:00.000Z", rule("yearly"));
  store("series-ended-on-may-31", "timed", "2027-05-01T19:00:00.000Z", "2027-05-01T20:00:00.000Z", rule("daily", { endDate: "2027-05-31" }));
  store("series-ending-on-june-1", "timed", "2027-05-01T19:00:00.000Z", "2027-05-01T20:00:00.000Z", rule("daily", { endDate: "2027-06-01" }));
  // 11:00 PM to 1:00 AM: the occurrence of May 31 is still going when June begins.
  store("series-ended-on-may-31-running-into-june", "timed", "2027-05-02T04:00:00.000Z", "2027-05-02T06:00:00.000Z", rule("daily", { endDate: "2027-05-31" }));
  store("series-of-3-ended-in-may", "timed", "2027-05-01T19:00:00.000Z", "2027-05-01T20:00:00.000Z", rule("daily", { count: 3 }));
  store("series-of-5-ending-in-june", "timed", "2027-05-30T19:00:00.000Z", "2027-05-30T20:00:00.000Z", rule("daily", { count: 5 }));
  store("series-starting-late-on-june-30", "timed", "2027-07-01T04:30:00.000Z", "2027-07-01T04:45:00.000Z", rule("daily"));
  store("series-starting-as-june-ends", "timed", "2027-07-01T05:00:00.000Z", "2027-07-01T06:00:00.000Z", rule("daily"));
  store("series-all-day-ended-on-may-31", "all-day", "2027-05-01", "2027-05-02", rule("weekly", { endDate: "2027-05-31" }));
  store("series-all-day-ending-on-june-1", "all-day", "2027-05-01", "2027-05-02", rule("weekly", { endDate: "2027-06-01" }));
  store("series-all-day-of-1-ended-in-may", "all-day", "2027-05-01", "2027-05-02", rule("monthly", { count: 1 }));
  store("series-all-day-starting-june-30", "all-day", "2027-06-30", "2027-07-01", rule("monthly"));
  store("series-all-day-starting-july-1", "all-day", "2027-07-01", "2027-07-02", rule("monthly"));

  const { events } = fixture.nativeCalendar.wallView(householdPeriod("2027-06-01", "2027-06-30", "America/Chicago"));

  assert.deepEqual(events.map((event) => event.visibility === "public" && event.id).sort(), [
    ...overlappingJune,
    "series-with-no-end-from-2020",
    "series-yearly-in-december",
    "series-ending-on-june-1",
    "series-ended-on-may-31-running-into-june",
    "series-of-5-ending-in-june",
    "series-starting-late-on-june-30",
    "series-all-day-ending-on-june-1",
    "series-all-day-starting-june-30",
  ].sort());
});

test("a busy-only native calendar answers a period with a series' timing and recurrence rule and none of its details", (t) => {
  const { nativeCalendar, store } = nativeCalendarFixture(t);
  store("lesson", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z", rule("weekly"));
  nativeCalendar.saveSettings({ visibility: "busy-only", wallEditing: true });

  const { events } = nativeCalendar.wallView(householdPeriod("2027-06-01", "2027-06-30", "America/Chicago"));

  assert.deepEqual(events, [{
    visibility: "busy-only", kind: "timed", startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z",
    timezone: "America/Chicago", recurrence: rule("weekly"),
  }]);
});

// The PRD's benchmark, held as a period query: the benchmark household's 2,100 events, of which 580 are series, asked
// for June 2027, the month of its "today". It asserts what is returned and sets no time limit.
test("the native calendar and the event timing module answer one month of the benchmark household, series and recurrence exceptions among them, with exactly its occurrences", async (t) => {
  const generated = await benchmarkHousehold();
  const store = openedBenchmark(t, generated);
  const { groups } = generated;
  const groupOf = new Map(Object.entries(groups).flatMap(([group, ids]) => ids.map((id) => [id, group])));
  const june = householdPeriod("2027-06-01", "2027-06-30", benchmarkTimezone);

  const { events } = store.nativeCalendar.wallView(june);
  const occurrences = occurrencesIn(events, june);

  const startsByGroup: Record<string, Set<string>> = {};
  const countByEvent: Record<string, number> = {};
  for (const { event, startsAt } of occurrences) {
    assert.ok(event.visibility === "public");
    const group = groupOf.get(event.id);
    assert.ok(group, event.id);
    (startsByGroup[group] ??= new Set()).add(startsAt);
    countByEvent[event.id] = (countByEvent[event.id] ?? 0) + 1;
  }
  const june2027 = (days: number[], time = "") => days.map((dayOfMonth) => `2027-06-${String(dayOfMonth).padStart(2, "0")}${time}`);
  const everyDay = Array.from({ length: 30 }, (_, index) => index + 1);
  assert.deepEqual(Object.fromEntries(Object.entries(startsByGroup).map(([group, starts]) => [group, [...starts].sort()])), {
    "noon": june2027(everyDay, "T12:00:00.000Z"),
    "trip": june2027([18]),
    "weekly": june2027([7, 14, 21, 28], "T08:00:00.000Z"),
    "twice-weekly": june2027([3, 7, 10, 14, 17]),
    "five": june2027([1, 2, 3, 4, 5], "T10:00:00.000Z"),
    "daily": june2027([21, 22, 23, 24, 25, 26, 27, 28, 29, 30]),
    "monthly-15th": june2027([15], "T08:00:00.000Z"),
    "monthly-first": june2027([1]),
    "yearly": june2027([10]),
    "yearly-ended": june2027([20], "T10:00:00.000Z"),
    // 6:00 PM in the household timezone on the Wednesdays, with June 9 cancelled and June 16 moved to June 17.
    "changed": june2027([2, 17, 23, 30], "T23:00:00.000Z"),
  });
  // Each single event once, and each series of a group as often as its group: 30 + 1 + 50 * (4 + 5 + 5 + 10 + 1 + 1) + 10 * (1 + 1 + 4).
  assert.equal(occurrences.length, 30 + 1 + 50 * 26 + 10 * 6);
  for (const [group, count] of Object.entries({
    "noon": 1, "trip": 1, "weekly": 4, "twice-weekly": 5, "five": 5, "daily": 10, "monthly-15th": 1, "monthly-first": 1, "yearly": 1,
    "yearly-ended": 1, "changed": 4,
  })) {
    const counts = Object.entries(countByEvent).filter(([id]) => groupOf.get(id) === group).map(([, occurrenceCount]) => occurrenceCount);
    assert.deepEqual([...new Set(counts)], [count], group);
    assert.equal(counts.length, { noon: 30, trip: 1, "monthly-first": 10, "yearly-ended": 10, changed: 10 }[group] ?? 50, group);
  }
});

test("a stored series whose recurrence rule or event timezone cannot be read is left out of the answer, and the rest of the calendar is still answered", (t) => {
  const { database, nativeCalendar, store } = nativeCalendarFixture(t);
  store("lesson", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z", rule("weekly"));
  store("dentist", "timed", "2027-06-11T19:00:00.000Z", "2027-06-11T20:00:00.000Z");
  const insert = database.prepare(`
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, timezone, recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count)
    VALUES (?, 'timed', '2027-06-01T19:00:00.000Z', '2027-06-01T20:00:00.000Z', 'Unreadable', ?, ?, ?, ?, ?)
  `);
  insert.run("unknown-timezone", "Mars/Olympus_Mons", "daily", null, null, null);
  insert.run("no-event-timezone", null, "daily", null, null, null);
  insert.run("unknown-weekday", "America/Chicago", "weekly", "monday,someday", null, null);
  insert.run("end-date-not-a-date", "America/Chicago", "daily", null, "2027-06-31", null);
  insert.run("count-of-none", "America/Chicago", "daily", null, null, 0);
  insert.run("count-past-the-most", "America/Chicago", "daily", null, null, 1000);

  const { events } = nativeCalendar.wallView(householdPeriod("2027-06-01", "2027-06-30", "America/Chicago"));

  assert.deepEqual(events.map((event) => event.visibility === "public" && event.id), ["lesson", "dentist"]);
  for (const id of ["unknown-timezone", "no-event-timezone", "unknown-weekday", "end-date-not-a-date", "count-of-none", "count-past-the-most"]) {
    assert.equal(nativeCalendar.findEvent(id), undefined, id);
  }
});

// --- Recurrence exceptions (#63) ---

/** Changes or cancels one occurrence of a stored series at the revision the series has now. */
function storeException(
  { nativeCalendar, inTransaction }: ReturnType<typeof nativeCalendarFixture>, seriesId: string, occurrenceDate: string,
  replacement?: { startsAt: string; endsAt: string; title?: string },
) {
  const revision = nativeCalendar.findEvent(seriesId)?.revision;
  assert.ok(revision, seriesId);
  assert.equal(inTransaction(() => nativeCalendar.saveException(seriesId, revision, {
    occurrenceDate,
    ...(replacement ? { replacement: { title: `${seriesId} changed`, notes: "", location: "", ...replacement } } : {}),
  })), true, `${seriesId} on ${occurrenceDate}`);
}

function publicIds(events: ReturnType<ReturnType<typeof prepareNativeCalendar>["wallView"]>["events"]) {
  return events.map((event) => event.visibility === "public" && event.id);
}

test("a period lying wholly outside a series' span is answered with that series when one of its changed occurrences has its replacement start and end in the period, and is not answered with it otherwise", (t) => {
  const fixture = nativeCalendarFixture(t);
  const { nativeCalendar, store } = fixture;
  // Daily at 2:00 PM in America/Chicago from May 1 until May 31: its last occurrence is moved to July 14.
  store("ended-in-may", "timed", "2027-05-01T19:00:00.000Z", "2027-05-01T20:00:00.000Z", rule("daily", { endDate: "2027-05-31" }));
  storeException(fixture, "ended-in-may", "2027-05-31", { startsAt: "2027-07-14T19:00:00.000Z", endsAt: "2027-07-14T20:00:00.000Z" });
  // Weekly from September 2: its first occurrence is moved to July 20.
  store("starting-in-september", "timed", "2027-09-02T19:00:00.000Z", "2027-09-02T20:00:00.000Z", rule("weekly"));
  storeException(fixture, "starting-in-september", "2027-09-02", { startsAt: "2027-07-20T19:00:00.000Z", endsAt: "2027-07-20T20:00:00.000Z" });
  // All day, three occurrences in May: the second is moved to July 4.
  store("all-day-ended-in-may", "all-day", "2027-05-03", "2027-05-04", rule("daily", { count: 3 }));
  storeException(fixture, "all-day-ended-in-may", "2027-05-04", { startsAt: "2027-07-04", endsAt: "2027-07-05" });
  // Its replacement begins at 11:00 PM on June 30 and ends at 1:00 AM on July 1: it overlaps July, and June.
  store("moved-across-the-start-of-july", "timed", "2027-05-01T15:00:00.000Z", "2027-05-01T16:00:00.000Z", rule("daily", { count: 2 }));
  storeException(fixture, "moved-across-the-start-of-july", "2027-05-02", { startsAt: "2027-07-01T04:00:00.000Z", endsAt: "2027-07-01T06:00:00.000Z" });
  // Its replacement ends as July begins, and another series' begins as July ends.
  store("moved-to-the-end-of-june", "timed", "2027-05-01T15:00:00.000Z", "2027-05-01T16:00:00.000Z", rule("daily", { count: 2 }));
  storeException(fixture, "moved-to-the-end-of-june", "2027-05-02", { startsAt: "2027-07-01T04:00:00.000Z", endsAt: "2027-07-01T05:00:00.000Z" });
  store("moved-to-the-start-of-august", "timed", "2027-05-01T15:00:00.000Z", "2027-05-01T16:00:00.000Z", rule("daily", { count: 2 }));
  storeException(fixture, "moved-to-the-start-of-august", "2027-05-02", { startsAt: "2027-08-01T05:00:00.000Z", endsAt: "2027-08-01T06:00:00.000Z" });
  store("all-day-moved-to-august-1", "all-day", "2027-05-03", "2027-05-04", rule("daily", { count: 3 }));
  storeException(fixture, "all-day-moved-to-august-1", "2027-05-04", { startsAt: "2027-08-01", endsAt: "2027-08-02" });
  // A cancelled occurrence is nowhere, and an occurrence changed within May stays there.
  store("ended-in-may-with-a-cancelled-occurrence", "timed", "2027-05-01T19:00:00.000Z", "2027-05-01T20:00:00.000Z", rule("daily", { endDate: "2027-05-31" }));
  storeException(fixture, "ended-in-may-with-a-cancelled-occurrence", "2027-05-31");
  store("ended-in-may-changed-in-may", "timed", "2027-05-01T19:00:00.000Z", "2027-05-01T20:00:00.000Z", rule("daily", { endDate: "2027-05-31" }));
  storeException(fixture, "ended-in-may-changed-in-may", "2027-05-31", { startsAt: "2027-05-30T22:00:00.000Z", endsAt: "2027-05-30T23:00:00.000Z" });
  store("single-in-july", "timed", "2027-07-15T19:00:00.000Z", "2027-07-15T20:00:00.000Z");
  const month = (name: string) => householdPeriod(`2027-${name}-01`, name === "06" ? "2027-06-30" : `2027-${name}-31`, "America/Chicago");

  const july = nativeCalendar.wallView(month("07"));
  const june = nativeCalendar.wallView(month("06"));
  const august = nativeCalendar.wallView(month("08"));

  // In the order of the series' own starts, as every event is.
  assert.deepEqual(publicIds(july.events), [
    "moved-across-the-start-of-july", "ended-in-may", "all-day-ended-in-may", "single-in-july", "starting-in-september",
  ]);
  assert.deepEqual(publicIds(june.events), ["moved-across-the-start-of-july", "moved-to-the-end-of-june"]);
  assert.deepEqual(publicIds(august.events), ["moved-to-the-start-of-august", "all-day-moved-to-august-1"]);
  // The timing module then shows each one where its replacement is.
  assert.deepEqual(occurrencesIn(july.events, month("07")).map(({ event, startsAt, occurrenceDate }) => [event.visibility === "public" && event.id, startsAt, occurrenceDate]), [
    ["moved-across-the-start-of-july", "2027-07-01T04:00:00.000Z", "2027-05-02"],
    ["ended-in-may", "2027-07-14T19:00:00.000Z", "2027-05-31"],
    ["all-day-ended-in-may", "2027-07-04", "2027-05-04"],
    ["single-in-july", "2027-07-15T19:00:00.000Z", undefined],
    ["starting-in-september", "2027-07-20T19:00:00.000Z", "2027-09-02"],
  ]);
});

test("a series is answered with the recurrence exceptions that the period can show or leave out, each a complete replacement or a cancellation, and with no other", (t) => {
  const fixture = nativeCalendarFixture(t);
  const { nativeCalendar, store } = fixture;
  store("lesson", "timed", "2027-01-07T20:00:00.000Z", "2027-01-07T21:00:00.000Z", rule("weekly"));
  storeException(fixture, "lesson", "2027-01-14");
  storeException(fixture, "lesson", "2027-03-04", { startsAt: "2027-06-11T19:00:00.000Z", endsAt: "2027-06-11T20:00:00.000Z", title: "Recital" });
  storeException(fixture, "lesson", "2027-06-10");
  storeException(fixture, "lesson", "2027-06-17", { startsAt: "2027-06-18T21:00:00.000Z", endsAt: "2027-06-18T22:30:00.000Z" });
  storeException(fixture, "lesson", "2027-06-24", { startsAt: "2027-08-05T15:00:00.000Z", endsAt: "2027-08-05T16:00:00.000Z" });
  storeException(fixture, "lesson", "2027-07-08");
  storeException(fixture, "lesson", "2027-09-02", { startsAt: "2027-09-03T19:00:00.000Z", endsAt: "2027-09-03T20:00:00.000Z" });
  store("plain", "timed", "2027-01-07T20:00:00.000Z", "2027-01-07T21:00:00.000Z", rule("weekly"));
  store("dentist", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z");

  const [lesson, plain, dentist] = nativeCalendar.wallView(householdPeriod("2027-06-01", "2027-06-30", "America/Chicago")).events;

  assert.equal(Object.hasOwn(plain, "exceptions"), false);
  assert.equal(Object.hasOwn(dentist, "exceptions"), false);
  assert.deepEqual(lesson.exceptions, [
    // Moved into June from March.
    { occurrenceDate: "2027-03-04", replacement: { startsAt: "2027-06-11T19:00:00.000Z", endsAt: "2027-06-11T20:00:00.000Z", title: "Recital", notes: "", location: "" } },
    { occurrenceDate: "2027-06-10" },
    { occurrenceDate: "2027-06-17", replacement: { startsAt: "2027-06-18T21:00:00.000Z", endsAt: "2027-06-18T22:30:00.000Z", title: "lesson changed", notes: "", location: "" } },
    // Moved out of June: the date it left is empty.
    { occurrenceDate: "2027-06-24", replacement: { startsAt: "2027-08-05T15:00:00.000Z", endsAt: "2027-08-05T16:00:00.000Z", title: "lesson changed", notes: "", location: "" } },
  ]);
});

test("a series with an exception on each of 2,000 occurrences is answered for a month far on with the exceptions of that month only", (t) => {
  const fixture = nativeCalendarFixture(t);
  const { nativeCalendar, store, database } = fixture;
  store("daily", "all-day", "2027-01-01", "2027-01-02", rule("daily"));
  const insert = database.prepare(`
    INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled, starts_at, ends_at, title, notes, location)
    VALUES ('daily', ?, ?, ?, ?, ?, ?, ?)
  `);
  const dayAfter = (date: string, days: number) => new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
  // Every third occurrence is cancelled, and the others are renamed where they are.
  for (let index = 0; index < 2000; index++) {
    const date = dayAfter("2027-01-01", index);
    if (index % 3 === 0) insert.run(date, 1, null, null, null, null, null);
    else insert.run(date, 0, date, dayAfter(date, 1), `Day ${index}`, "", "");
  }
  // June 1, 2032 is 1,978 days after January 1, 2027, so the last of the exceptions is on June 22.
  const june2032 = householdPeriod("2032-06-01", "2032-06-30", "America/Chicago");
  const july2040 = householdPeriod("2040-07-01", "2040-07-31", "America/Chicago");

  const [inJune] = nativeCalendar.wallView(june2032).events;
  const [inJuly] = nativeCalendar.wallView(july2040).events;

  // An all-day occurrence that overlaps June is identified by a date from May 31 on.
  assert.deepEqual(inJune.exceptions?.map(({ occurrenceDate }) => occurrenceDate),
    Array.from({ length: 23 }, (_, index) => dayAfter("2032-05-31", index)));
  assert.deepEqual(occurrencesIn([inJune], june2032).map(({ startsAt, replacement }) => [startsAt, replacement && "title" in replacement ? replacement.title : undefined]), [
    // Every third day from June 3, which is day 1,980, is cancelled.
    ...[1, 2, 4, 5, 7, 8, 10, 11, 13, 14, 16, 17, 19, 20, 22].map((dayOfMonth) => [`2032-06-${String(dayOfMonth).padStart(2, "0")}`, `Day ${dayOfMonth + 1977}`]),
    ...[23, 24, 25, 26, 27, 28, 29, 30].map((dayOfMonth) => [`2032-06-${dayOfMonth}`, undefined]),
  ]);
  assert.equal(Object.hasOwn(inJuly, "exceptions"), false);
  assert.equal(occurrencesIn([inJuly], july2040).length, 31);
});

test("changing or cancelling an occurrence changes the series' one revision, and is refused at any other revision, for a single event and for no event", (t) => {
  const fixture = nativeCalendarFixture(t);
  const { nativeCalendar, store } = fixture;
  const saveException = (...change: Parameters<typeof nativeCalendar.saveException>) =>
    fixture.inTransaction(() => nativeCalendar.saveException(...change));
  store("lesson", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z", rule("weekly"));
  store("dentist", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z");
  const lesson = nativeCalendar.findEvent("lesson");
  const dentist = nativeCalendar.findEvent("dentist");
  assert.ok(lesson && dentist);
  const recital = { startsAt: "2027-06-18T21:00:00.000Z", endsAt: "2027-06-18T22:30:00.000Z", title: "Recital", notes: "Bring music", location: "Hall" };

  assert.equal(saveException("lesson", "another-revision", { occurrenceDate: "2027-06-17", replacement: recital }), false);
  assert.equal(saveException("dentist", dentist.revision, { occurrenceDate: "2027-06-10" }), false);
  assert.equal(saveException("nothing", "initial", { occurrenceDate: "2027-06-10" }), false);
  assert.equal(nativeCalendar.findException("lesson", "2027-06-17"), undefined);
  assert.deepEqual([nativeCalendar.findEvent("lesson"), nativeCalendar.findEvent("dentist")], [lesson, dentist]);

  assert.equal(saveException("lesson", lesson.revision, { occurrenceDate: "2027-06-17", replacement: recital }), true);
  const afterChange = nativeCalendar.findEvent("lesson");
  assert.ok(afterChange);
  assert.notEqual(afterChange.revision, lesson.revision);
  // The series itself is as it was: its timing, its details, its event timezone and its recurrence rule.
  assert.deepEqual({ ...afterChange, revision: lesson.revision }, lesson);
  assert.deepEqual(nativeCalendar.findException("lesson", "2027-06-17"), { occurrenceDate: "2027-06-17", replacement: recital });

  // A second change at the first revision is refused, and at the new one a cancellation of another occurrence changes it again.
  assert.equal(saveException("lesson", lesson.revision, { occurrenceDate: "2027-06-24" }), false);
  assert.equal(saveException("lesson", afterChange.revision, { occurrenceDate: "2027-06-24" }), true);
  const afterCancellation = nativeCalendar.findEvent("lesson");
  assert.ok(afterCancellation);
  assert.notEqual(afterCancellation.revision, afterChange.revision);
  assert.deepEqual(nativeCalendar.findException("lesson", "2027-06-24"), { occurrenceDate: "2027-06-24" });
  // A changed occurrence is changed again, and then cancelled: one exception for the date throughout.
  assert.equal(saveException("lesson", afterCancellation.revision, { occurrenceDate: "2027-06-17", replacement: { ...recital, title: "Concert" } }), true);
  assert.equal(nativeCalendar.findException("lesson", "2027-06-17")?.replacement?.title, "Concert");
  assert.equal(saveException("lesson", nativeCalendar.findEvent("lesson")?.revision ?? "", { occurrenceDate: "2027-06-17" }), true);
  assert.deepEqual(nativeCalendar.findException("lesson", "2027-06-17"), { occurrenceDate: "2027-06-17" });
  assert.equal(fixture.database.prepare("SELECT count(*) AS stored FROM native_calendar_recurrence_exceptions").get()?.stored, 2);
});

test("a busy-only native calendar answers a period with a changed occurrence's start and end and none of its details", (t) => {
  const fixture = nativeCalendarFixture(t);
  const { nativeCalendar, store } = fixture;
  store("lesson", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z", rule("weekly"));
  storeException(fixture, "lesson", "2027-06-17", { startsAt: "2027-06-18T21:00:00.000Z", endsAt: "2027-06-18T22:30:00.000Z", title: "Recital" });
  storeException(fixture, "lesson", "2027-06-24");
  nativeCalendar.saveSettings({ visibility: "busy-only", wallEditing: true });

  const { events } = nativeCalendar.wallView(householdPeriod("2027-06-01", "2027-06-30", "America/Chicago"));

  assert.deepEqual(events, [{
    visibility: "busy-only", kind: "timed", startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z",
    timezone: "America/Chicago", recurrence: rule("weekly"),
    exceptions: [
      { occurrenceDate: "2027-06-17", replacement: { startsAt: "2027-06-18T21:00:00.000Z", endsAt: "2027-06-18T22:30:00.000Z" } },
      { occurrenceDate: "2027-06-24" },
    ],
  }]);
  assert.doesNotMatch(JSON.stringify(events), /Recital/);
});

test("a household stored before recurrence exceptions existed is opened with its series as they were, and none has an exception", (t) => {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  // The household as the first migration alone leaves it, which the shape from before schema versions is close to.
  migrateHouseholdDatabase(database, householdMigrations.slice(0, 1));
  database.exec(`
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, timezone, revision, recurrence_frequency)
    VALUES ('lesson', 'timed', '2027-06-10T19:00:00.000Z', '2027-06-10T20:00:00.000Z', 'Lesson', 'America/Chicago', 'stored before', 'weekly')
  `);
  // As it was then: without the table, and from before schema versions.
  database.exec("DROP TABLE native_calendar_recurrence_exceptions; PRAGMA user_version = 0; PRAGMA application_id = 0");
  const stored = {
    id: "lesson", kind: "timed", startsAt: "2027-06-10T19:00:00.000Z", endsAt: "2027-06-10T20:00:00.000Z", title: "Lesson", notes: "", location: "",
    timezone: "America/Chicago", recurrence: rule("weekly"), revision: "stored before",
  };

  migrateHouseholdDatabase(database);
  const nativeCalendar = prepareNativeCalendar(database);
  // Opening the same household again changes nothing more.
  migrateHouseholdDatabase(database);

  assert.deepEqual(nativeCalendar.findEvent("lesson"), stored);
  assert.equal(nativeCalendar.findException("lesson", "2027-06-17"), undefined);
  assert.equal(occurrencesIn(nativeCalendar.wallView(householdPeriod("2027-06-01", "2027-06-30", "America/Chicago")).events,
    householdPeriod("2027-06-01", "2027-06-30", "America/Chicago")).length, 3);
});

test("deleting a series' stored event removes its recurrence exceptions, and leaves those of every other series", (t) => {
  const fixture = nativeCalendarFixture(t);
  const { nativeCalendar, store, database } = fixture;
  store("lesson", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z", rule("weekly"));
  store("swimming", "all-day", "2027-06-11", "2027-06-12", rule("weekly"));
  storeException(fixture, "lesson", "2027-06-17", { startsAt: "2027-06-18T21:00:00.000Z", endsAt: "2027-06-18T22:30:00.000Z" });
  storeException(fixture, "lesson", "2027-06-24");
  storeException(fixture, "swimming", "2027-06-18");
  const storedExceptions = () => database.prepare(
    "SELECT series_id, original_date FROM native_calendar_recurrence_exceptions ORDER BY series_id, original_date",
  ).all().map((row) => ({ ...row }));
  assert.equal(storedExceptions().length, 3);
  const revision = nativeCalendar.findEvent("lesson")?.revision;
  assert.ok(revision);

  // At another revision nothing is deleted, and the exceptions stay.
  assert.equal(fixture.inTransaction(() => nativeCalendar.deleteEvent("lesson", "another-revision")), false);
  assert.equal(storedExceptions().length, 3);
  assert.equal(fixture.inTransaction(() => nativeCalendar.deleteEvent("lesson", revision)), true);

  assert.equal(nativeCalendar.findEvent("lesson"), undefined);
  assert.equal(nativeCalendar.findException("lesson", "2027-06-17"), undefined);
  assert.deepEqual(storedExceptions(), [{ series_id: "swimming", original_date: "2027-06-18" }]);
  assert.deepEqual(nativeCalendar.findException("swimming", "2027-06-18"), { occurrenceDate: "2027-06-18" });
});

test("an event is not deleted outside a transaction: the call is refused, the event and a series' recurrence exceptions are what they were, and no deletion is remembered", (t) => {
  const { nativeCalendar, store, database, inTransaction } = nativeCalendarFixture(t);
  store("picnic", "all-day", "2027-06-19", "2027-06-20");
  store("lesson", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z", rule("weekly"));
  assert.ok(inTransaction(() => nativeCalendar.saveException("lesson", nativeCalendar.findEvent("lesson")?.revision ?? "", { occurrenceDate: "2027-06-17" })));
  const picnic = nativeCalendar.findEvent("picnic");
  const lesson = nativeCalendar.findEvent("lesson");
  assert.ok(picnic && lesson);
  const remembered = () => database.prepare("SELECT count(*) AS remembered FROM native_calendar_deleted_events").get()?.remembered;

  assert.throws(() => nativeCalendar.deleteEvent("picnic", picnic.revision), /inside a transaction/);
  assert.throws(() => nativeCalendar.deleteEvent("lesson", lesson.revision), /inside a transaction/);
  // Refused whatever the revision: it is refused before anything is read or written.
  assert.throws(() => nativeCalendar.deleteEvent("picnic", "another-revision"), /inside a transaction/);

  assert.deepEqual(nativeCalendar.findEvent("picnic"), picnic);
  assert.deepEqual(nativeCalendar.findEvent("lesson"), lesson);
  assert.deepEqual(nativeCalendar.findExceptions("lesson"), [{ occurrenceDate: "2027-06-17" }]);
  assert.equal(remembered(), 0);
  assert.equal(database.isTransaction, false);

  // Inside one it is deleted, and a transaction that is rolled back takes the deletion and its record with it.
  database.exec("BEGIN IMMEDIATE");
  assert.equal(nativeCalendar.deleteEvent("picnic", picnic.revision), true);
  assert.equal(nativeCalendar.findEvent("picnic"), undefined);
  database.exec("ROLLBACK");
  assert.deepEqual(nativeCalendar.findEvent("picnic"), picnic);
  assert.equal(remembered(), 0);
  assert.equal(inTransaction(() => nativeCalendar.deleteEvent("picnic", picnic.revision)), true);
  assert.equal(nativeCalendar.findEvent("picnic"), undefined);
  assert.equal(remembered(), 1);
});

test("a recurrence exception is not saved outside a transaction: the call is refused, nothing is stored and the series' revision is what it was", (t) => {
  const { nativeCalendar, store, database } = nativeCalendarFixture(t);
  store("lesson", "timed", "2027-06-10T19:00:00.000Z", "2027-06-10T20:00:00.000Z", rule("weekly"));
  const lesson = nativeCalendar.findEvent("lesson");
  assert.ok(lesson);
  const recital = { startsAt: "2027-06-18T21:00:00.000Z", endsAt: "2027-06-18T22:30:00.000Z", title: "Recital", notes: "", location: "" };

  assert.throws(() => nativeCalendar.saveException("lesson", lesson.revision, { occurrenceDate: "2027-06-17" }), /inside a transaction/);
  assert.throws(() => nativeCalendar.saveException("lesson", lesson.revision, { occurrenceDate: "2027-06-17", replacement: recital }), /inside a transaction/);
  // Refused whatever the revision: it is refused before anything is read or written.
  assert.throws(() => nativeCalendar.saveException("lesson", "another-revision", { occurrenceDate: "2027-06-17" }), /inside a transaction/);

  assert.deepEqual(nativeCalendar.findEvent("lesson"), lesson);
  assert.equal(database.prepare("SELECT count(*) AS stored FROM native_calendar_recurrence_exceptions").get()?.stored, 0);
  assert.equal(database.isTransaction, false);

  // Inside one it is saved, and a transaction that is rolled back takes the exception and the new revision with it.
  database.exec("BEGIN IMMEDIATE");
  assert.equal(nativeCalendar.saveException("lesson", lesson.revision, { occurrenceDate: "2027-06-17", replacement: recital }), true);
  assert.notEqual(nativeCalendar.findEvent("lesson")?.revision, lesson.revision);
  database.exec("ROLLBACK");
  assert.deepEqual(nativeCalendar.findEvent("lesson"), lesson);
  assert.equal(nativeCalendar.findException("lesson", "2027-06-17"), undefined);
});

test("a series edit stores the event's timing, details and recurrence rule under the id it had, changes its revision, removes the recurrence exceptions on the dates given and keeps every other", (t) => {
  const { nativeCalendar, store, inTransaction } = nativeCalendarFixture(t);
  const weekly: RecurrenceRule = { frequency: "weekly", weekdays: ["monday", "thursday"], endDate: "2027-06-30", count: null };
  store("lesson", "timed", "2027-06-10T21:00:00.000Z", "2027-06-10T22:00:00.000Z", weekly);
  store("club", "timed", "2027-06-10T21:00:00.000Z", "2027-06-10T22:00:00.000Z", weekly);
  const replacement = { startsAt: "2027-06-15T23:30:00.000Z", endsAt: "2027-06-16T01:00:00.000Z", title: "Recital", notes: "", location: "Town hall" };
  for (const series of ["lesson", "club"]) {
    for (const exception of [{ occurrenceDate: "2027-06-14", replacement }, { occurrenceDate: "2027-06-17" }, { occurrenceDate: "2027-06-21" }]) {
      assert.ok(inTransaction(() => nativeCalendar.saveException(series, nativeCalendar.findEvent(series)?.revision ?? "", exception)));
    }
  }
  assert.deepEqual(nativeCalendar.findExceptions("lesson"), [{ occurrenceDate: "2027-06-14", replacement }, { occurrenceDate: "2027-06-17" }, { occurrenceDate: "2027-06-21" }]);
  const before = nativeCalendar.findEvent("lesson");
  assert.ok(before);
  const edited: NativeEvent = {
    id: "lesson", kind: "timed", startsAt: "2027-06-10T22:00:00.000Z", endsAt: "2027-06-10T23:30:00.000Z", title: "Cello lesson",
    notes: "Bring the bow", location: "Room 4", timezone: "America/Denver",
    recurrence: { frequency: "weekly", weekdays: ["thursday"], endDate: null, count: 12 },
  };

  assert.equal(inTransaction(() => nativeCalendar.saveSeriesEdit(edited, "another revision", ["2027-06-14", "2027-06-21"])), false);
  assert.deepEqual(nativeCalendar.findEvent("lesson"), before);
  assert.equal(nativeCalendar.findExceptions("lesson").length, 3);
  assert.equal(inTransaction(() => nativeCalendar.saveSeriesEdit(edited, before.revision, ["2027-06-14", "2027-06-21"])), true);

  const after = nativeCalendar.findEvent("lesson");
  assert.ok(after && after.revision !== before.revision);
  assert.deepEqual(after, { ...edited, revision: after.revision });
  assert.deepEqual(nativeCalendar.findExceptions("lesson"), [{ occurrenceDate: "2027-06-17" }]);
  assert.equal(nativeCalendar.findExceptions("club").length, 3);
  assert.deepEqual(nativeCalendar.findExceptions("no such event"), []);
});

test("a series edit that removes the recurrence rule leaves a single event with the same id and none of its recurrence exceptions, and one that adds a rule makes a single event a series", (t) => {
  const { database, nativeCalendar, store, inTransaction } = nativeCalendarFixture(t);
  const daily: RecurrenceRule = { frequency: "daily", weekdays: [], endDate: null, count: 5 };
  store("lesson", "timed", "2027-06-10T21:00:00.000Z", "2027-06-10T22:00:00.000Z", daily);
  store("picnic", "all-day", "2027-06-19", "2027-06-20");
  assert.ok(inTransaction(() => nativeCalendar.saveException("lesson", nativeCalendar.findEvent("lesson")?.revision ?? "", { occurrenceDate: "2027-06-11" })));
  assert.ok(inTransaction(() => nativeCalendar.saveException("lesson", nativeCalendar.findEvent("lesson")?.revision ?? "", { occurrenceDate: "2027-06-12" })));
  const lesson = nativeCalendar.findEvent("lesson");
  const picnic = nativeCalendar.findEvent("picnic");
  assert.ok(lesson && picnic);
  const { revision: _lessonRevision, recurrence: _rule, ...single } = lesson;
  const { revision: _picnicRevision, ...picnicEvent } = picnic;

  // No date is named: an event that no longer repeats keeps no exception at all.
  assert.ok(inTransaction(() => nativeCalendar.saveSeriesEdit(single, lesson.revision, [])));
  assert.ok(inTransaction(() => nativeCalendar.saveSeriesEdit({ ...picnicEvent, recurrence: { frequency: "yearly", weekdays: [], endDate: null, count: null } }, picnic.revision, [])));

  const stored = nativeCalendar.findEvent("lesson");
  assert.deepEqual(stored, { ...single, revision: stored?.revision });
  assert.equal(stored?.recurrence, undefined);
  assert.deepEqual(database.prepare("SELECT * FROM native_calendar_recurrence_exceptions").all(), []);
  assert.deepEqual(nativeCalendar.findEvent("picnic")?.recurrence, { frequency: "yearly", weekdays: [], endDate: null, count: null });
});

test("a series edit is not saved outside a transaction: the call is refused, and the series and its recurrence exceptions are what they were", (t) => {
  const { nativeCalendar, store, inTransaction } = nativeCalendarFixture(t);
  store("lesson", "timed", "2027-06-10T21:00:00.000Z", "2027-06-10T22:00:00.000Z", { frequency: "daily", weekdays: [], endDate: null, count: 5 });
  assert.ok(inTransaction(() => nativeCalendar.saveException("lesson", nativeCalendar.findEvent("lesson")?.revision ?? "", { occurrenceDate: "2027-06-11" })));
  const before = nativeCalendar.findEvent("lesson");
  assert.ok(before);
  const { revision, recurrence: _rule, ...single } = before;

  assert.throws(() => nativeCalendar.saveSeriesEdit(single, revision, ["2027-06-11"]), /inside a transaction/);

  assert.deepEqual(nativeCalendar.findEvent("lesson"), before);
  assert.deepEqual(nativeCalendar.findExceptions("lesson"), [{ occurrenceDate: "2027-06-11" }]);
});

/** The household store opened on a benchmark household's data directory, for reading it. */
function openedBenchmark(t: TestContext, { directory }: { directory: string }) {
  const store = openHouseholdStore(directory);
  t.after(() => store.close());
  return store;
}

/**
 * What a data directory's household holds, read through the household store: its timezone, its profiles in their
 * order, and every event and series with its recurrence exceptions, each event's profiles named, as the identities a
 * profile is given are drawn when it is added.
 */
function storedHousehold(store: ReturnType<typeof openHouseholdStore>) {
  const household = store.household();
  assert.ok(household);
  const profiles = store.profiles.list();
  const named = (ids: readonly string[] = []) => ids.map((id) => profiles.find((profile) => profile.id === id)?.name ?? id).sort();
  const { events } = store.nativeCalendar.wallView(householdPeriod("1000-01-01", "9999-12-31", household.timezone));
  return {
    timezone: household.timezone,
    profiles: profiles.map(({ name, colour }) => ({ name, colour })),
    events: events.map((event) => {
      assert.ok(event.visibility === "public");
      return {
        ...event, profiles: named(event.profiles),
        exceptions: ((event.exceptions ?? []) as readonly NativeRecurrenceException[]).map(({ occurrenceDate, replacement }): NativeRecurrenceException =>
          replacement ? { occurrenceDate, replacement: { ...replacement, profiles: named(replacement.profiles) } } : { occurrenceDate }),
      };
    }).sort((one, other) => (one.id < other.id ? -1 : 1)),
  };
}

test("two benchmark households generated from the same seed store the same household, event for event, and another seed stores another", async (t) => {
  const first = storedHousehold(openedBenchmark(t, await benchmarkHousehold()));
  const second = storedHousehold(openedBenchmark(t, await generateBenchmarkHousehold(benchmarkSeed)));
  const otherSeed = storedHousehold(openedBenchmark(t, await benchmarkHouseholdFromCommand()));

  assert.ok(first.events.length >= 2000);
  assert.deepEqual(second, first);
  assert.notDeepEqual(otherSeed.events, first.events);
});

test("the benchmark household stores six household profiles and at least 2,000 events, with every kind of event, series and recurrence exception among them", async (t) => {
  const store = openedBenchmark(t, await benchmarkHousehold());
  const { timezone, profiles, events } = storedHousehold(store);
  const days = (event: (typeof events)[number]) => (Date.parse(event.endsAt) - Date.parse(event.startsAt)) / 86_400_000;
  const series = (frequency: RecurrenceRule["frequency"], ends: boolean) => events.filter(({ recurrence }) =>
    recurrence?.frequency === frequency && (recurrence.endDate !== null || recurrence.count !== null) === ends);
  const exceptions = events.flatMap((event) => event.exceptions);

  assert.equal(profiles.length, 6);
  assert.deepEqual(store.displays.list(), [], "the wall display the events were stored through is no longer paired");
  assert.ok(events.length >= 2000, `${events.length} events`);
  const kinds = {
    "single timed": events.filter((event) => event.kind === "timed" && !event.recurrence),
    "single all-day": events.filter((event) => event.kind === "all-day" && !event.recurrence && days(event) === 1),
    "all-day over several days": events.filter((event) => event.kind === "all-day" && !event.recurrence && days(event) > 1),
    ...Object.fromEntries((["daily", "weekly", "monthly", "yearly"] as const).flatMap((frequency) => [
      [`${frequency} with an end`, series(frequency, true)], [`${frequency} without an end`, series(frequency, false)],
    ])),
    "cancelled occurrence": exceptions.filter((exception) => !exception.replacement),
    "changed occurrence": exceptions.filter((exception) => exception.replacement),
    "event timezone other than the household timezone": events.filter((event) => event.kind === "timed" && event.timezone !== timezone),
    "for household profiles": events.filter((event) => event.profiles.length),
  };
  for (const [kind, found] of Object.entries(kinds)) assert.ok(found.length >= 1, `no ${kind}`);
});
