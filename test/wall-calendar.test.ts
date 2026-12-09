// The wall calendar read path: the one place that answers a period, and an event, from a list of calendars and
// applies each calendar's visibility and wall editing permission. Today the native calendar is the list's only
// member in the server; these tests give it a stand-in calendar beside it, as a Google calendar will be.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { householdPeriod } from "../src/event-timing.ts";
import { migrateHouseholdDatabase } from "../src/household-migrations.ts";
import { prepareNativeCalendar, type CalendarSettings, type SavedNativeEvent } from "../src/native-calendar.ts";
import { wallCalendar, type CalendarSource } from "../src/wall-calendar.ts";
import { linksOf, origin, password } from "./series-fixture.ts";

const june = householdPeriod("2027-06-01", "2027-06-30", "America/Chicago");

/** A calendar defined here, holding the events it is given at full details, with settings the test changes. */
function standInCalendar(name: string, events: readonly SavedNativeEvent[], settings: CalendarSettings) {
  const calendar: { settings: CalendarSettings; source: CalendarSource } = {
    settings,
    source: {
      name,
      settings: () => calendar.settings,
      eventsIn: () => events.map(({ id, kind, startsAt, endsAt, title, notes, location }) => ({ id, kind, startsAt, endsAt, title, notes, location })),
      findEvent: (id: string) => events.find((event) => event.id === id),
      findException: () => undefined,
    },
  };
  return calendar;
}

const schoolEvents: SavedNativeEvent[] = [
  { id: "assembly", kind: "timed", startsAt: "2027-06-03T14:00:00.000Z", endsAt: "2027-06-03T15:00:00.000Z", timezone: "America/Chicago", title: "Assembly", notes: "Hall B", location: "School", revision: "1" },
  { id: "sports-day", kind: "all-day", startsAt: "2027-06-10", endsAt: "2027-06-11", timezone: null, title: "Sports day", notes: "", location: "Field", revision: "1" },
  { id: "concert", kind: "timed", startsAt: "2027-06-20T23:00:00.000Z", endsAt: "2027-06-21T00:30:00.000Z", timezone: "America/Chicago", title: "Concert", notes: "", location: "", revision: "1" },
];

test("the wall calendar of a period merges every calendar of the list into one answer in the order the month view shows events, by start and then by id, with a hidden calendar contributing nothing, a busy-only calendar only the time of its events, and a full-details calendar their details", (t) => {
  const database = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  t.after(() => database.close());
  migrateHouseholdDatabase(database);
  const native = prepareNativeCalendar(database);
  for (const event of [
    { id: "dentist", kind: "timed", startsAt: "2027-06-10T15:00:00.000Z", endsAt: "2027-06-10T16:00:00.000Z", timezone: "America/Chicago", title: "Dentist", notes: "Bring the card", location: "Main Street" },
    { id: "picnic", kind: "all-day", startsAt: "2027-06-14", endsAt: "2027-06-15", timezone: null, title: "Picnic", notes: "", location: "" },
  ] as const) assert.ok(native.createEvent(event));
  const school = standInCalendar("School", schoolEvents, { visibility: "busy-only", wallEditing: false });
  const calendars = [native, school.source];

  const busy = (kind: "timed" | "all-day", startsAt: string, endsAt: string) => ({ visibility: "busy-only", kind, startsAt, endsAt });
  const assembly = busy("timed", "2027-06-03T14:00:00.000Z", "2027-06-03T15:00:00.000Z");
  const sportsDay = busy("all-day", "2027-06-10", "2027-06-11");
  const concert = busy("timed", "2027-06-20T23:00:00.000Z", "2027-06-21T00:30:00.000Z");
  const dentist = { visibility: "public", kind: "timed", startsAt: "2027-06-10T15:00:00.000Z", endsAt: "2027-06-10T16:00:00.000Z", id: "dentist", title: "Dentist", notes: "Bring the card", location: "Main Street" };
  const picnic = { visibility: "public", kind: "all-day", startsAt: "2027-06-14", endsAt: "2027-06-15", id: "picnic", title: "Picnic", notes: "", location: "" };

  native.saveSettings({ visibility: "public", wallEditing: true });
  assert.deepEqual(wallCalendar(calendars, june), { canEdit: true, events: [assembly, sportsDay, dentist, picnic, concert] });

  native.saveSettings({ visibility: "hidden", wallEditing: true });
  school.settings = { visibility: "public", wallEditing: false };
  assert.deepEqual(wallCalendar(calendars, june), {
    canEdit: false,
    events: [
      { visibility: "public", kind: "timed", startsAt: "2027-06-03T14:00:00.000Z", endsAt: "2027-06-03T15:00:00.000Z", id: "assembly", title: "Assembly", notes: "Hall B", location: "School" },
      { visibility: "public", kind: "all-day", startsAt: "2027-06-10", endsAt: "2027-06-11", id: "sports-day", title: "Sports day", notes: "", location: "Field" },
      { visibility: "public", kind: "timed", startsAt: "2027-06-20T23:00:00.000Z", endsAt: "2027-06-21T00:30:00.000Z", id: "concert", title: "Concert", notes: "", location: "" },
    ],
  });

  native.saveSettings({ visibility: "busy-only", wallEditing: false });
  school.settings = { visibility: "hidden", wallEditing: true };
  assert.deepEqual(wallCalendar(calendars, june), {
    canEdit: false,
    events: [busy("timed", "2027-06-10T15:00:00.000Z", "2027-06-10T16:00:00.000Z"), busy("all-day", "2027-06-14", "2027-06-15")],
  });

  // The calendar as a whole may be edited at the wall when one of its calendars may.
  native.saveSettings({ visibility: "busy-only", wallEditing: true });
  school.settings = { visibility: "public", wallEditing: true };
  assert.equal(wallCalendar(calendars, june).canEdit, true);
});

/**
 * A household with a paired wall display, whose native calendar holds a dentist appointment and which is opened
 * with a stand-in calendar named "School" beside it.
 */
async function householdWithSchool(t: TestContext, native: CalendarSettings, school: CalendarSettings) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const standIn = standInCalendar("School", schoolEvents, school);
  const app = openAdministration({ directory, origin, now: () => Date.UTC(2027, 5, 1, 12), passwordCost: 1024, calendars: [standIn.source] });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(wall);
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.ok(code);
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
  const setNative = async ({ visibility, wallEditing }: CalendarSettings) => {
    assert.equal((await post("/admin/calendar", { visibility, ...(wallEditing ? { wallEditing: "on" } : {}) }, admin)).status, 303);
  };
  await setNative({ visibility: "public", wallEditing: true });
  const dentist = "6f1d2a4e-3b5c-4d7e-8f90-a1b2c3d4e5f6";
  assert.equal((await post("/wall/events", {
    requestId: dentist, title: "Dentist", kind: "timed", month: "2027-06", timezone: "America/Chicago",
    startsAt: "2027-06-10T10:00", endsAt: "2027-06-10T11:00", location: "", notes: "",
  }, wall)).status, 303);
  await setNative(native);
  const page = async (path: string) => {
    const response = await send(path, wall);
    return { status: response.status, text: await response.text() };
  };
  return { dentist, page };
}

test("an event's details page names the calendar the event belongs to: the stand-in calendar's name for its event, and Native calendar for a native event", async (t) => {
  const visible = { visibility: "public", wallEditing: false } as const;
  const { dentist, page } = await householdWithSchool(t, visible, visible);

  const assembly = await page("/wall/events/view?event=assembly&month=2027-06");
  assert.equal(assembly.status, 200);
  assert.match(assembly.text, /<h1>Assembly<\/h1>/);
  assert.match(assembly.text, /<p>School<\/p>/);
  assert.doesNotMatch(assembly.text, /Native calendar/);

  const native = await page(`/wall/events/view?event=${dentist}&month=2027-06`);
  assert.equal(native.status, 200);
  assert.match(native.text, /<p>Native calendar<\/p>/);
  assert.doesNotMatch(native.text, /School/);
});

test("whether an event can be edited at the wall is decided by its own calendar's settings, not by another calendar's", async (t) => {
  const editable = { visibility: "public", wallEditing: true } as const;
  const readOnly = { visibility: "public", wallEditing: false } as const;
  const actions = (text: string) => linksOf(text).map(({ name }) => name).filter((name) => ["Edit", "Make this repeat", "Delete"].includes(name));

  await t.test("a wall-editable native calendar beside a read-only stand-in calendar", async (t) => {
    const { dentist, page } = await householdWithSchool(t, editable, readOnly);
    assert.deepEqual(actions((await page(`/wall/events/view?event=${dentist}&month=2027-06`)).text), ["Edit", "Make this repeat", "Delete"]);
    assert.equal((await page(`/wall/events/edit?event=${dentist}&month=2027-06`)).status, 200);
    const assembly = await page("/wall/events/view?event=assembly&month=2027-06");
    assert.equal(assembly.status, 200);
    assert.deepEqual(actions(assembly.text), []);
    assert.match(assembly.text, /data-can-edit="false"/);
    assert.equal((await page("/wall/events/edit?event=assembly&month=2027-06")).status, 403);
    assert.equal((await page("/wall/events/delete?event=assembly&month=2027-06")).status, 403);
  });

  await t.test("a read-only native calendar beside a wall-editable stand-in calendar", async (t) => {
    const { dentist, page } = await householdWithSchool(t, readOnly, editable);
    const native = await page(`/wall/events/view?event=${dentist}&month=2027-06`);
    assert.equal(native.status, 200);
    assert.deepEqual(actions(native.text), []);
    assert.equal((await page(`/wall/events/edit?event=${dentist}&month=2027-06`)).status, 403);
    assert.deepEqual(actions((await page("/wall/events/view?event=assembly&month=2027-06")).text), ["Edit", "Make this repeat", "Delete"]);
  });
});
