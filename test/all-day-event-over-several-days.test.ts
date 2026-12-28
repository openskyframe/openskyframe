// Request-level tests of adding an all-day event with a first day and a last day at a wall-editable calendar.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { wallFormFields } from "../src/browser/wall-markup.ts";
import { datesShowing, linksOf, seriesHousehold, storedEvents, withFields, type SeriesHousehold } from "./series-fixture.ts";

const trip = "c0ffee00-1111-4222-8333-444444444441";
// A camping trip from Tuesday June 29 to Friday July 2, 2027: two days of June and two of July.
const tripDates = { june: ["2027-06-29", "2027-06-30"], july: ["2027-07-01", "2027-07-02"] };

/** What the add form posts for an all-day event: the form as the server sent it, with its all-day fields in place of its timed ones. */
async function allDayDraft({ open }: SeriesHousehold, changes: Record<string, string | string[] | undefined>) {
  const { path, fields } = await open("/wall/events/new?month=2027-06");
  assert.equal(path, "/wall/events");
  return {
    path,
    fields: withFields(fields, { kind: "all-day", startsAt: undefined, endsAt: undefined, timezone: undefined, requestId: trip, ...changes }),
  };
}

async function addTrip(household: SeriesHousehold, changes: Record<string, string | string[] | undefined> = {}) {
  const { path, fields } = await allDayDraft(household, {
    title: "Camping trip", date: "2027-06-29", lastDate: "2027-07-02", location: "Lake shore", notes: "Bring the tent", ...changes,
  });
  return household.post(path, fields, household.wall);
}

function storedTrip({ directory }: SeriesHousehold) {
  return storedEvents(directory).filter(({ id }) => id === trip).map(({ kind, starts_at, ends_at, recurrence_frequency }) =>
    ({ kind, starts_at, ends_at, recurrence_frequency }));
}

async function household(t: TestContext) {
  const fixture = await seriesHousehold(t);
  return { ...fixture, before: storedEvents(fixture.directory) };
}

test("the add form's all-day fields are \"First day\", which keeps the name date, and \"Last day\", which starts out equal to the first day", async (t) => {
  const { send, wall } = await household(t);

  const page = await (await send("/wall/events/new?month=2027-06", wall)).text();

  assert.match(page, /<label>First day<input type="date" name="date" required value="2027-06-01"><\/label>\s*<label>Last day<input type="date" name="lastDate" required value="2027-06-01"><\/label>/);
  assert.equal(wallFormFields.lastDate, "lastDate");
});

test("an all-day event added with a first day in one month and a last day in the next is stored with the day after its last day as its end, and the month view of each month shows it on each of its days and on no other", async (t) => {
  const fixture = await household(t);

  const saved = await addTrip(fixture);

  assert.equal(saved.status, 303);
  // The receipt is shown in the month of the first day.
  assert.match(saved.headers.get("location") ?? "", /^\/wall\/calendar\?month=2027-06&saved=/);
  assert.deepEqual(storedTrip(fixture), [{ kind: "all-day", starts_at: "2027-06-29", ends_at: "2027-07-03", recurrence_frequency: null }]);
  assert.deepEqual(datesShowing(await fixture.monthView("2027-06"), "Camping trip"), tripDates.june);
  assert.deepEqual(datesShowing(await fixture.monthView("2027-07"), "Camping trip"), tripDates.july);
  assert.deepEqual(datesShowing(await fixture.monthView("2027-05"), "Camping trip"), []);
  assert.deepEqual(datesShowing(await fixture.monthView("2027-08"), "Camping trip"), []);
});

// Intl writes the dash of a range of dates between thin spaces on some runtimes and plain spaces on others.
const dateRange = /<p>June 29\s–\sJuly 2, 2027 · All day<\/p>/;

test("the details page and the deletion confirmation of an all-day event over several days show its date range", async (t) => {
  const fixture = await household(t);
  assert.equal((await addTrip(fixture)).status, 303);
  const { details } = fixture.addresses(trip);

  const detailsPage = await (await fixture.send(details, fixture.wall)).text();
  const deletion = linksOf(detailsPage).find(({ name }) => name === "Delete")?.href;
  assert.ok(deletion);
  const confirmation = await fixture.send(deletion, fixture.wall);

  assert.match(detailsPage, dateRange);
  assert.equal(confirmation.status, 200);
  const confirmationPage = await confirmation.text();
  assert.match(confirmationPage, /<h1>Delete event<\/h1>/);
  assert.match(confirmationPage, dateRange);
});

test("an all-day event over several days is still shown on each of its days after the server restarts", async (t) => {
  const fixture = await household(t);
  assert.equal((await addTrip(fixture)).status, 303);

  fixture.restart();

  assert.deepEqual(datesShowing(await fixture.monthView("2027-06"), "Camping trip"), tripDates.june);
  assert.deepEqual(datesShowing(await fixture.monthView("2027-07"), "Camping trip"), tripDates.july);
});

test("the add form posted without a last day stores an all-day event on one day, as before", async (t) => {
  const fixture = await household(t);

  const saved = await addTrip(fixture, { lastDate: undefined });

  assert.equal(saved.status, 303);
  assert.deepEqual(storedTrip(fixture), [{ kind: "all-day", starts_at: "2027-06-29", ends_at: "2027-06-30", recurrence_frequency: null }]);
  assert.deepEqual(datesShowing(await fixture.monthView("2027-06"), "Camping trip"), ["2027-06-29"]);
  assert.deepEqual(datesShowing(await fixture.monthView("2027-07"), "Camping trip"), []);
});

/** Asserts that a refused add form shows every value of the draft again. */
function assertDraftShown(page: string, { date, lastDate, repeats = "none" }: { date: string; lastDate: string; repeats?: string }, message: string) {
  assert.match(page, /name="title" required maxlength="\d+" value="Camping trip"/, message);
  assert.match(page, /<option value="all-day" selected>All day<\/option>/, message);
  assert.match(page, new RegExp(`<label>First day<input type="date" name="date" required value="${date}">`), message);
  assert.match(page, new RegExp(`<label>Last day<input type="date" name="lastDate" required value="${lastDate}">`), message);
  assert.match(page, new RegExp(`<option value="${repeats}" selected>`), message);
  assert.match(page, /name="location" maxlength="\d+" value="Lake shore"/, message);
  assert.match(page, /<textarea name="notes"[^>]*>\nBring the tent<\/textarea>/, message);
  assert.match(page, new RegExp(`name="requestId" value="${trip}"`), message);
  assert.match(page, /name="month" value="2027-06"/, message);
}

test("a last day before the first day is refused with status 400 and its message, every drafted value is shown again, and nothing is stored", async (t) => {
  const fixture = await household(t);

  const refused = await addTrip(fixture, { date: "2027-06-29", lastDate: "2027-06-28" });

  assert.equal(refused.status, 400);
  const page = await refused.text();
  assert.match(page, /<p class="error" role="alert" id="page-error">The last day cannot be before the first day\.<\/p>/);
  assertDraftShown(page, { date: "2027-06-29", lastDate: "2027-06-28" }, "the draft");
  assert.deepEqual(storedEvents(fixture.directory), fixture.before);
});

test("a last day that is no calendar date, and one beyond the range the calendar can store, are refused as validation errors, and nothing is stored", async (t) => {
  const fixture = await household(t);
  const rows = [
    { name: "a date the calendar does not have", date: "2027-06-29", lastDate: "2027-06-31" },
    { name: "text that is no date", date: "2027-06-29", lastDate: "next Friday" },
    { name: "an empty last day", date: "2027-06-29", lastDate: "" },
    // The stored end is the date after the last day, and no date after December 31, 9999 can be stored.
    { name: "the last date of the year 9999", date: "9999-12-29", lastDate: "9999-12-31" },
    { name: "a date in the year 10000", date: "9999-12-29", lastDate: "10000-01-01" },
  ];

  for (const row of rows) {
    const refused = await addTrip(fixture, { date: row.date, lastDate: row.lastDate });

    assert.equal(refused.status, 400, row.name);
    const page = await refused.text();
    assert.match(page, /<p class="error" role="alert" id="page-error">Choose a valid last day for the all-day event\.<\/p>/, row.name);
    assertDraftShown(page, row, row.name);
    assert.deepEqual(storedEvents(fixture.directory), fixture.before, row.name);
  }
});

test("an all-day event over several days posted with each Repeats value other than \"Does not repeat\" is refused with status 400 and the message that an all-day event that repeats is on a single day, and nothing is stored", async (t) => {
  const fixture = await household(t);

  for (const repeats of ["daily", "weekly", "monthly", "yearly"]) {
    const refused = await addTrip(fixture, { repeats, ends: "never" });

    assert.equal(refused.status, 400, repeats);
    const page = await refused.text();
    assert.match(page, /<p class="error" role="alert" id="page-error">An all-day event that repeats is on a single day\. Set the last day to the first day, or choose Does not repeat\.<\/p>/, repeats);
    assertDraftShown(page, { date: "2027-06-29", lastDate: "2027-07-02", repeats }, repeats);
    assert.deepEqual(storedEvents(fixture.directory), fixture.before, repeats);
  }

  // With the last day set to the first day, the same draft is saved as an all-day series on a single date.
  const saved = await addTrip(fixture, { repeats: "weekly", ends: "never", lastDate: "2027-06-29" });
  assert.equal(saved.status, 303);
  assert.deepEqual(storedTrip(fixture), [{ kind: "all-day", starts_at: "2027-06-29", ends_at: "2027-06-30", recurrence_frequency: "weekly" }]);
});

test("the snapshot reply for a month that holds an all-day event over several days carries it on each of its days, with the keys and the version the reply had", async (t) => {
  const fixture = await household(t);
  const ask = async (month: string) => JSON.parse(await (await fixture.send(`/wall/snapshot?month=${month}`, fixture.wall)).text());
  const before = await ask("2027-06");
  assert.equal((await addTrip(fixture)).status, 303);

  const [june, july] = [await ask("2027-06"), await ask("2027-07")];

  assert.deepEqual(datesShowing(june.calendarHtml, "Camping trip"), tripDates.june);
  assert.deepEqual(datesShowing(july.calendarHtml, "Camping trip"), tripDates.july);
  for (const reply of [june, july]) {
    assert.deepEqual(Object.keys(reply), ["version", "title", "month", "calendarHtml", "refreshedAt", "expiresAt", "householdTimezone", "canEdit", "revision", "appearance", "idleSettings", "perimeterHtml"]);
    assert.deepEqual(Object.keys(reply), Object.keys(before));
    assert.equal(reply.version, 1);
    assert.equal(reply.version, before.version);
  }
});
