// Household profiles on a series and on one occurrence: the series form, the form that makes a single event repeat,
// the occurrence form and the series review, and what the agenda view and the details show of a changed occurrence's
// own profiles, which a month entry no longer carries (#134). Requests to the application's handler with the series fixture, as a wall display makes them; the
// assignment rows are read only where a criterion is about what stays stored.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { recordedDatabase } from "./database-recording.ts";
import { errorOf, householdWith, namesFor, revisionOf, ticked, unknownProfile } from "./profiles-fixture.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import {
  fieldValues, lesson, lessonDates, origin, password, picnic, postedBy, storedEvents, storedExceptions, withFields, wrongPassword,
} from "./series-fixture.ts";

/** The lesson's series, its changed occurrence of June 14 and the picnic, each for one profile, in a household with three. */
async function assignedHousehold(t: TestContext) {
  const home = await householdWith(t, "Parent", "Teen", "Grandparent");
  assert.equal((await home.editSeries({ profiles: home.id("Parent") })).status, 303);
  await home.changeOccurrence("2027-06-14", { profiles: home.id("Teen") });
  const { path, fields } = await home.open(`/wall/events/edit?event=${picnic}&month=2027-05`);
  assert.equal((await home.post(path, withFields(fields, { profiles: home.id("Grandparent") }), home.wall)).status, 303);
  return home;
}

/** Each card of an agenda view by the date of its day and its title: the card's markup, up to the next card. */
function cardsOn(page: string, title: string) {
  // A day's list of cards ends where the next day starts, or the agenda does: a card's profile list ends in a list's end too.
  const cells = page.matchAll(/<h2>(?:<a[^>]*>)?<time datetime="([^"]+)">[^<]*<\/time>(?:<\/a>)?<\/h2>\s*<ul class="events">(.*?)<\/ul><\/li>\s*(?=<li><h2>|<\/ol>)/gs);
  return Object.fromEntries(Array.from(cells, ([, date, cards]) => [date, cards.split("<li>").slice(1).find((card) => card.includes(`>${title}<`))])
    .filter((cell): cell is [string, string] => cell[1] !== undefined));
}

/** The names on each of an agenda view's cards with the title given, by date: none for a card with no profile list. */
function namesByDate(page: string, title: string) {
  return Object.fromEntries(Object.entries(cardsOn(page, title)).map(([date, card]) => [date, namesFor(card) ?? []]));
}

/** What the lesson's cards in the agenda from June 1, which covers every occurrence, are for, by date, when every occurrence but those given follows the series. */
function followingSeries(names: string[], except: string[] = []) {
  return Object.fromEntries(lessonDates.filter((date) => !except.includes(date)).map((date) => [date, names]));
}

function exceptionProfileRows(directory: string) {
  return withDatabase(directory, (database) => database.prepare(`
    SELECT series_id, original_date, profile_id FROM native_calendar_exception_profiles ORDER BY series_id, original_date, profile_id
  `).all().map((row) => ({ ...row })));
}

function eventProfileRows(directory: string) {
  return withDatabase(directory, (database) => database.prepare(`
    SELECT event_id, profile_id FROM native_calendar_event_profiles ORDER BY event_id, profile_id
  `).all().map((row) => ({ ...row })));
}

const differs = "<p>This occurrence was changed and differs from the series.</p>";

test("the series form, the form that makes a single event repeat and the occurrence form each have the profile checkboxes, ticked as the series, the event and the occurrence are assigned", async (t) => {
  const home = await assignedHousehold(t);
  const { addresses } = home;

  assert.deepEqual(ticked((await home.openSeriesForm("2027-06-17")).page), ["Parent"]);
  assert.deepEqual(ticked((await home.open(addresses(picnic, undefined, "2027-05").seriesForm)).page), ["Grandparent"]);
  const occurrenceForm = (await home.open(addresses(lesson, "2027-06-17").occurrenceForm)).page;
  assert.deepEqual(ticked(occurrenceForm), ["Parent"]);
  for (const page of [(await home.openSeriesForm("2027-06-17")).page, occurrenceForm]) {
    assert.match(page, /<fieldset class="profile-choices">\s*<legend>For<\/legend>/);
    assert.deepEqual(page.match(/name="profiles" value="[^"]+"/g), ["Parent", "Teen", "Grandparent"].map((name) => `name="profiles" value="${home.id(name)}"`));
  }
});

test("an occurrence form opened for an occurrence that was changed before is ticked with that occurrence's profiles, not the series'", async (t) => {
  const home = await assignedHousehold(t);

  assert.deepEqual(ticked((await home.open(home.addresses(lesson, "2027-06-14").occurrenceForm)).page), ["Teen"]);
});

test("a series form whose only change is its profiles, posted with the password, stores them, and every occurrence that follows the series shows them", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  const before = storedEvents(home.directory);

  const answered = await home.editSeries({ profiles: [home.id("Teen"), home.id("Parent")] });

  assert.equal(answered.status, 303);
  assert.deepEqual(storedEvents(home.directory), before);
  assert.deepEqual(namesByDate(await home.agendaView(), "Piano lesson"), followingSeries(["Parent", "Teen"]));
  assert.deepEqual(ticked((await home.openSeriesForm()).page), ["Parent", "Teen"]);
});

test("a series form whose only change is its profiles, posted with no password or a wrong one, stores nothing, keeps the ticks, and counts toward the refusal period", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  const { path, fields } = await home.openSeriesForm();
  const draft = withFields(fields, { profiles: home.id("Teen") });

  for (const typed of [undefined, wrongPassword, wrongPassword, wrongPassword, wrongPassword]) {
    const refused = await home.post(path, withFields(draft, { password: typed }), home.wall);
    assert.equal(refused.status, 401, `typed ${typed}`);
    const page = await refused.text();
    assert.match(errorOf(page), /The administrator password is incorrect/);
    assert.deepEqual(ticked(page), ["Teen"]);
  }

  assert.equal(eventProfileRows(home.directory).length, 0);
  assert.deepEqual(namesByDate(await home.agendaView(), "Piano lesson"), followingSeries([]));
  // The fifth wrong password started a refusal period: the correct one is refused now.
  assert.equal((await home.post(path, withFields(draft, { password }), home.wall)).status, 429);
});

test("a series form posted with the same profiles and nothing else changed stores nothing, asks for no password, and leaves the series' revision as it was", async (t) => {
  const home = await assignedHousehold(t);
  const opened = await home.openSeriesForm();
  const before = { events: storedEvents(home.directory), rows: eventProfileRows(home.directory) };

  // The same profiles, posted in another order.
  const answered = await home.post(opened.path, withFields(opened.fields, { profiles: [home.id("Parent")], password: undefined }), home.wall);

  assert.equal(answered.status, 303);
  assert.deepEqual({ events: storedEvents(home.directory), rows: eventProfileRows(home.directory) }, before);
  assert.equal(revisionOf((await home.openSeriesForm()).fields), revisionOf(opened.fields));
});

test("a series form whose only change is its profiles, for a series with changed and cancelled occurrences, is answered without a series review and keeps every recurrence exception", async (t) => {
  const home = await assignedHousehold(t);
  await home.cancelOccurrence("2027-06-21");
  const exceptions = storedExceptions(home.directory);
  const occurrenceRows = exceptionProfileRows(home.directory);

  const answered = await home.editSeries({ profiles: [home.id("Grandparent")] });

  assert.equal(answered.status, 303);
  assert.deepEqual(storedExceptions(home.directory), exceptions);
  assert.deepEqual(exceptionProfileRows(home.directory), occurrenceRows);
});

test("an occurrence form whose only change is its profiles, posted with no password, stores a recurrence exception: that occurrence's card and details show its profiles and say that it differs, and the others show the series'", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  assert.equal((await home.editSeries({ profiles: home.id("Parent") })).status, 303);
  const { path, fields } = await home.open(home.addresses(lesson, "2027-06-17").occurrenceForm);

  const answered = await home.post(path, withFields(fields, { profiles: [home.id("Teen"), home.id("Parent")] }), home.wall);

  assert.equal(answered.status, 303);
  assert.deepEqual(storedExceptions(home.directory).map(({ original_date: date, cancelled }) => [date, cancelled]), [["2027-06-17", 0]]);
  assert.deepEqual(namesByDate(await home.agendaView(), "Piano lesson"), { ...followingSeries(["Parent"]), "2027-06-17": ["Parent", "Teen"] });
  const details = await (await home.send(home.addresses(lesson, "2027-06-17").details, home.wall)).text();
  assert.deepEqual(namesFor(details), ["Parent", "Teen"]);
  assert.ok(details.includes(differs));
  const unchanged = await (await home.send(home.addresses(lesson, "2027-06-24").details, home.wall)).text();
  assert.deepEqual(namesFor(unchanged), ["Parent"]);
  assert.ok(!unchanged.includes(differs));
});

test("an occurrence form posted with its profiles and everything else as they are stores nothing, and the occurrence still follows a later series edit", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  assert.equal((await home.editSeries({ profiles: home.id("Parent") })).status, 303);
  const { path, fields } = await home.open(home.addresses(lesson, "2027-06-17").occurrenceForm);
  const revision = revisionOf((await home.openSeriesForm()).fields);

  assert.equal((await home.post(path, fields, home.wall)).status, 303);

  assert.deepEqual(storedExceptions(home.directory), []);
  assert.equal(revisionOf((await home.openSeriesForm()).fields), revision);
  assert.equal((await home.editSeries({ profiles: home.id("Teen") })).status, 303);
  assert.deepEqual(namesByDate(await home.agendaView(), "Piano lesson")["2027-06-17"], ["Teen"]);
});

test("after a series' profiles are changed, an occurrence that was changed before still shows its own", async (t) => {
  const home = await assignedHousehold(t);

  assert.equal((await home.editSeries({ profiles: home.id("Grandparent") })).status, 303);

  assert.deepEqual(namesByDate(await home.agendaView(), "Piano lesson"), { ...followingSeries(["Grandparent"]), "2027-06-14": ["Teen"] });
  assert.deepEqual(namesFor(await (await home.send(home.addresses(lesson, "2027-06-14").details, home.wall)).text()), ["Teen"]);
});

test("a series edit that leaves a changed occurrence unmatched is answered with a series review that names its profiles; saving from the review stores the drafted profiles, and Cancel returns the series form with them ticked", async (t) => {
  const home = await assignedHousehold(t);
  const { path, fields } = await home.openSeriesForm("2027-06-17");
  // Thursday only: the occurrence of Monday June 14, changed and for Teen, loses its date.
  const draft = withFields(fields, { weekdays: ["thursday"], profiles: [home.id("Grandparent")], password: undefined });

  const answered = await home.post(path, draft, home.wall);

  assert.equal(answered.status, 428);
  const page = await answered.text();
  const listed = page.match(/<ul class="unmatched">([\s\S]*?)<\/ul>\s*<p>Saving/)?.[1] ?? "";
  assert.match(listed, /Monday, June 14, 2027/);
  assert.deepEqual(namesFor(listed), ["Teen"]);
  const review = postedBy(page);
  assert.deepEqual(fieldValues(review.fields, "profiles"), [home.id("Grandparent")]);

  const cancel = postedBy(page, { id: "back-to-series-form" });
  assert.deepEqual(fieldValues(cancel.fields, "profiles"), [home.id("Grandparent")]);
  const back = await home.post(cancel.path, cancel.fields, home.wall);
  assert.equal(back.status, 200);
  assert.deepEqual(ticked(await back.text()), ["Grandparent"]);

  // A wrong password on the review keeps the drafted profiles there too.
  const wrong = await home.post(review.path, withFields(review.fields, { password: wrongPassword }), home.wall);
  assert.equal(wrong.status, 401);
  assert.deepEqual(fieldValues(postedBy(await wrong.text()).fields, "profiles"), [home.id("Grandparent")]);

  assert.equal((await home.post(review.path, withFields(review.fields, { password }), home.wall)).status, 303);
  assert.deepEqual(namesByDate(await home.agendaView(), "Piano lesson"), { "2027-06-10": ["Grandparent"], "2027-06-17": ["Grandparent"], "2027-06-24": ["Grandparent"] });
  assert.deepEqual(exceptionProfileRows(home.directory), []);
});

test("a series whose recurrence rule is removed is a single event with the profiles the series had, and a single event made to repeat is a series with the profiles the event had", async (t) => {
  const home = await householdWith(t, "Parent", "Grandparent");
  assert.equal((await home.editSeries({ profiles: home.id("Parent") })).status, 303);
  const single = await home.open(`/wall/events/edit?event=${picnic}&month=2027-05`);
  assert.equal((await home.post(single.path, withFields(single.fields, { profiles: home.id("Grandparent") }), home.wall)).status, 303);

  assert.equal((await home.editSeries({ repeats: "none" })).status, 303);
  assert.deepEqual(namesByDate(await home.agendaView(), "Piano lesson"), { "2027-06-10": ["Parent"] });

  const { path, fields } = await home.open(home.addresses(picnic, undefined, "2027-05").seriesForm);
  assert.equal((await home.post(path, withFields(fields, { repeats: "weekly", ends: "after-count", count: "3", password }), home.wall)).status, 303);
  assert.deepEqual(namesByDate(await home.agendaView("2027-05-01"), "Family picnic"),
    { "2027-05-14": ["Grandparent"], "2027-05-21": ["Grandparent"], "2027-05-28": ["Grandparent"] });
});

test("cancelling an occurrence that had its own profiles leaves a cancelled exception and no assignment rows for it", async (t) => {
  const home = await assignedHousehold(t);
  assert.equal(exceptionProfileRows(home.directory).length, 1);

  await home.cancelOccurrence("2027-06-14");

  assert.deepEqual(storedExceptions(home.directory).map(({ original_date: date, cancelled }) => [date, cancelled]), [["2027-06-14", 1]]);
  assert.deepEqual(exceptionProfileRows(home.directory), []);
});

test("a series form and an occurrence form posted with a profile the household does not have are refused as invalid with the draft kept, before any password is checked", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  const before = { events: storedEvents(home.directory), exceptions: storedExceptions(home.directory) };
  const series = await home.openSeriesForm();
  const occurrence = await home.open(home.addresses(lesson, "2027-06-17").occurrenceForm);

  // A wrong password six times over: none of them is checked, so none starts a refusal period.
  for (let count = 1; count <= 6; count++) {
    const refused = await home.post(series.path, withFields(series.fields, {
      title: "Cello lesson", profiles: [home.id("Teen"), unknownProfile], password: wrongPassword,
    }), home.wall);
    assert.equal(refused.status, 400);
    const page = await refused.text();
    assert.match(errorOf(page), /A profile ticked on this form was removed from the household, so nothing was saved\./);
    assert.match(page, /<input name="title"[^>]* value="Cello lesson">/);
    assert.deepEqual(ticked(page), ["Teen"]);
    assert.match(page, /<fieldset class="profile-choices" aria-describedby="page-error">/);
    assert.match(page, /<p class="error" role="alert" id="page-error"/);
  }
  const refused = await home.post(occurrence.path, withFields(occurrence.fields, { title: "Recital", profiles: unknownProfile }), home.wall);
  assert.equal(refused.status, 400);
  const page = await refused.text();
  assert.match(errorOf(page), /A profile ticked on this form was removed from the household/);
  assert.match(page, /<input name="title"[^>]* value="Recital">/);
  assert.match(page, /<fieldset class="profile-choices" aria-describedby="page-error">/);

  assert.deepEqual({ events: storedEvents(home.directory), exceptions: storedExceptions(home.directory) }, before);
  assert.equal((await home.editSeries({ title: "Cello lesson" })).status, 303);
});

test("a database from before occurrences had profiles is brought forward at start, and its recurrence exceptions are read back as changed occurrences with no profiles, with everything else as it was", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-8"));
  // Months before the series, so that no widget beside the agenda shows it too.
  const now = () => Date.parse("2027-01-14T18:00:00Z");
  const before = storedExceptions(directory);
  const app = openAdministration({ directory, origin, now, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  const send = async (path: string) => (await app.handle(new Request(origin + path, { headers: { Cookie: recordedWall } }))).text();

  assert.deepEqual(storedExceptions(directory), before);
  assert.deepEqual(exceptionProfileRows(directory), []);
  const agenda = await send("/wall/calendar?view=agenda&date=2027-06-01");
  // The series is for Parent; the recital, its changed occurrence of June 14, is for no one, and June 21 is cancelled.
  assert.deepEqual(namesByDate(agenda, "Recital"), { "2027-06-18": [] });
  assert.deepEqual(namesByDate(agenda, "Piano lesson"), Object.fromEntries(lessonDates.filter((date) => date !== "2027-06-14" && date !== "2027-06-21")
    .map((date) => [date, ["Parent"]])));
  const details = await send(`/wall/events/view?event=${lesson}&month=2027-06&occurrence=2027-06-14`);
  assert.match(details, /<h1>Recital<\/h1>/);
  assert.equal(namesFor(details), undefined);
  assert.ok(details.includes(differs));
  const form = await send(`/wall/events/edit?event=${lesson}&month=2027-06&occurrence=2027-06-14&scope=occurrence`);
  assert.deepEqual(ticked(form), []);
});

test("on a busy-only calendar no occurrence card carries a profile name, on the month or in the agenda", async (t) => {
  const home = await assignedHousehold(t);

  await home.setAccess("busy-only", false);

  // The page's script is the same on every page and holds nothing of the household.
  for (const [view, page] of [["month", await home.monthView()], ["agenda", await home.agendaView()]]) {
    const markup = page.replace(/<script>[\s\S]*?<\/script>/g, "");
    for (const name of ["Parent", "Teen", "profile-label"]) assert.ok(!markup.includes(name), `${name} in the ${view}`);
  }
});

test("the assignments of a series and of its changed occurrences are read back unchanged after the server restarts, and deleting the series leaves none", async (t) => {
  const home = await assignedHousehold(t);
  const agenda = await home.agendaView();

  home.restart();

  assert.equal(await home.agendaView(), agenda);
  assert.deepEqual(namesByDate(agenda, "Piano lesson"), { ...followingSeries(["Parent"]), "2027-06-14": ["Teen"] });
  const { path, fields } = await home.open(home.addresses(lesson, "2027-06-17").seriesDeletion);
  assert.equal((await home.post(path, withFields(fields, { password }), home.wall)).status, 303);
  assert.deepEqual(exceptionProfileRows(home.directory), []);
  assert.deepEqual(eventProfileRows(home.directory).map(({ event_id: event }) => event), [picnic]);
});
