// A single event's ordinary edit form where the clocks go back and show an hour twice (#73): requests to the app's
// handler. The occurrence form's and the series form's tests of the same hour are in test/administration.test.ts
// and test/series-editing.test.ts.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fieldValues, seriesHousehold, storedEvents, withFields } from "./series-fixture.ts";

const watch = "77777777-7777-4777-8777-777777777773";

/**
 * A household in America/Chicago with a timed single event whose stored start and end are set directly, as an
 * event from elsewhere would arrive: no wall display form stores a start or end in the second of the two instants.
 * The clocks there go back at 2:00 AM on November 7, 2027, so the hour from 1:00 to 2:00 happens twice on that date.
 */
async function householdWithEventAt(t: TestContext, startsAt: string, endsAt: string) {
  const household = await seriesHousehold(t);
  const { post, wall, open, directory } = household;
  assert.equal((await post("/wall/events", {
    requestId: watch, title: "Night watch", kind: "timed", month: "2027-11", timezone: "America/Chicago",
    startsAt: "2027-11-06T01:30", endsAt: "2027-11-06T02:15", location: "", notes: "", repeats: "none",
  }, wall)).status, 303);
  const database = new DatabaseSync(join(directory, "household.sqlite3"));
  database.prepare("UPDATE native_calendar_events SET starts_at = ?, ends_at = ? WHERE id = ?").run(startsAt, endsAt, watch);
  database.close();
  const stored = () => {
    const row = storedEvents(directory).find(({ id }) => id === watch);
    return { title: row?.title, startsAt: row?.starts_at, endsAt: row?.ends_at };
  };
  /** The event's ordinary edit form, which names no scope. */
  const openEditForm = () => open(`/wall/events/edit?event=${watch}&month=2027-11`);
  return { ...household, stored, openEditForm };
}

for (const { name, startsAt, endsAt, shown } of [
  { name: "runs from the first 1:30 AM to the second 1:15 AM", startsAt: "2027-11-07T06:30:00.000Z", endsAt: "2027-11-07T07:15:00.000Z",
    shown: ["2027-11-07T01:30", "2027-11-07T01:15"] },
  { name: "runs from the second 1:10 AM to the second 1:40 AM", startsAt: "2027-11-07T07:10:00.000Z", endsAt: "2027-11-07T07:40:00.000Z",
    shown: ["2027-11-07T01:10", "2027-11-07T01:40"] },
]) {
  test(`a single event that ${name} where the clocks go back is saved from its edit form with only its title changed, and keeps its start and end`, async (t) => {
    const { post, wall, stored, openEditForm } = await householdWithEventAt(t, startsAt, endsAt);
    const { path, fields } = await openEditForm();
    assert.deepEqual([fieldValues(fields, "startsAt"), fieldValues(fields, "endsAt")], [[shown[0]], [shown[1]]]);

    const saved = await post(path, withFields(fields, { title: "Night watch, renamed" }), wall);

    assert.equal(saved.status, 303);
    assert.deepEqual(stored(), { title: "Night watch, renamed", startsAt, endsAt });
  });
}

test("a start changed on the edit form of a single event in the second of the two hours is stored as the clock time typed, and the untouched end keeps its instant", async (t) => {
  // From the second 1:10 AM to the second 1:40 AM.
  const { post, wall, stored, openEditForm } = await householdWithEventAt(t, "2027-11-07T07:10:00.000Z", "2027-11-07T07:40:00.000Z");
  const { path, fields } = await openEditForm();

  // 12:50 AM happens once that night, at 05:50Z.
  const saved = await post(path, withFields(fields, { startsAt: "2027-11-07T00:50" }), wall);

  assert.equal(saved.status, 303);
  assert.deepEqual(stored(), { title: "Night watch", startsAt: "2027-11-07T05:50:00.000Z", endsAt: "2027-11-07T07:40:00.000Z" });
});

test("a start typed in the repeated hour on a single event's edit form is read as the first of its two instants, as on the add form", async (t) => {
  const { post, wall, stored, openEditForm } = await householdWithEventAt(t, "2027-11-07T07:10:00.000Z", "2027-11-07T07:40:00.000Z");
  const { path, fields } = await openEditForm();

  const saved = await post(path, withFields(fields, { startsAt: "2027-11-07T01:20" }), wall);

  assert.equal(saved.status, 303);
  assert.deepEqual(stored(), { title: "Night watch", startsAt: "2027-11-07T06:20:00.000Z", endsAt: "2027-11-07T07:40:00.000Z" });
});

test("a start that the clocks skip is still refused on a single event's edit form and nothing is stored, and a start beside the skipped hour is still stored as typed", async (t) => {
  // The clocks in America/Chicago go forward at 2:00 AM on March 12, 2028: there is no 2:30 AM that day. The event
  // runs from 1:30 AM to 3:30 AM, across the hour that is skipped: 07:30Z to 08:30Z.
  const before = { title: "Night watch", startsAt: "2028-03-12T07:30:00.000Z", endsAt: "2028-03-12T08:30:00.000Z" };
  const { post, wall, stored, openEditForm } = await householdWithEventAt(t, before.startsAt, before.endsAt);
  const { path, fields } = await openEditForm();
  assert.deepEqual([fieldValues(fields, "startsAt"), fieldValues(fields, "endsAt")], [["2028-03-12T01:30"], ["2028-03-12T03:30"]]);

  const skipped = await post(path, withFields(fields, { startsAt: "2028-03-12T02:30" }), wall);

  assert.equal(skipped.status, 400);
  assert.match(await skipped.text(), /<p class="error" role="alert" id="page-error" data-mutation-error>Choose a valid start and end in the selected timezone\.<\/p>/);
  assert.deepEqual(stored(), before);

  // Posted with only its title changed, it keeps its start and end; with its start moved, the start is as typed.
  assert.equal((await post(path, withFields(fields, { title: "Night watch, renamed" }), wall)).status, 303);
  assert.deepEqual(stored(), { ...before, title: "Night watch, renamed" });
  const reopened = await openEditForm();
  assert.equal((await post(reopened.path, withFields(reopened.fields, { startsAt: "2028-03-12T01:45" }), wall)).status, 303);
  assert.deepEqual(stored(), { title: "Night watch, renamed", startsAt: "2028-03-12T07:45:00.000Z", endsAt: "2028-03-12T08:30:00.000Z" });
});
