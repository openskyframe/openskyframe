// Household profiles on events: the forms that assign them to a new event, a new series and a single event, and the
// agenda view, the event details and the month and snapshot reply that, since a month entry is one line (#134), do
// not. Requests to the application's handler, as a wall display makes them; the assignment rows are read only where
// a criterion is about what stays stored.
import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutCalendarBehind } from "./panel-markup.ts";
import { openAdministration } from "../src/administration.ts";
import { recordedDatabase } from "./database-recording.ts";
import { dentist, privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import {
  assignmentRows, cardOf, cardsOf, checkboxes, currentEvent, errorOf, householdWith, namesFor, newEvent, revisionOf, saved, snapshot, ticked,
  unknownProfile,
} from "./profiles-fixture.ts";
import { fieldValues, origin, password, picnic, postedBy, storedEvents, withFields } from "./series-fixture.ts";

test("with profiles stored, the add form and a single event's edit form have one checkbox for each, in the household's order and named after it, in a group named For", async (t) => {
  const home = await householdWith(t, "Parent", "Teen & co", "Grandparent");
  const expected = ["Parent", "Teen &amp; co", "Grandparent"].map((name) => ({ value: home.id(name), name, ticked: false }));

  for (const page of [(await home.open(newEvent)).page, (await home.open(`/wall/events/edit?event=${picnic}&month=2027-05`)).page]) {
    assert.deepEqual(checkboxes(page), expected);
    assert.match(page, /<fieldset class="profile-choices">\s*<legend>For<\/legend>/);
  }
});

test("with no profiles stored, neither form has a profile control", async (t) => {
  const none = await householdWith(t);
  for (const path of [newEvent, `/wall/events/edit?event=${picnic}&month=2027-05`]) {
    assert.doesNotMatch(withoutCalendarBehind((await none.open(path)).page), /profile|<legend>For</);
  }
});

test("an event added for two profiles has both names as text on its card in the agenda, in a list named For, in the household's order whatever order they were posted in, and in its details, while its entry on the month has none", async (t) => {
  const home = await householdWith(t, "Parent", "Teen", "Grandparent");

  await saved(home.add({ title: "Choir", profiles: [home.id("Grandparent"), home.id("Parent"), home.id("Grandparent")] }));

  assert.deepEqual(namesFor(cardOf(await home.agendaView(), "Choir")), ["Parent", "Grandparent"]);
  // A month entry is one line, with the event's time and title only (#134).
  assert.doesNotMatch(cardOf(await home.monthView(), "Choir"), /Parent|Grandparent|profile/);
  assert.deepEqual(namesFor(await home.details("Choir")), ["Parent", "Grandparent"]);
  assert.deepEqual(ticked((await home.openEditForm("Choir")).page), ["Parent", "Grandparent"]);
});

test("the agenda's card lists the profiles after its timing, and a profile's name is escaped there", async (t) => {
  const home = await householdWith(t, "Teen & co");
  await saved(home.add({ title: "Choir", location: "Town hall", profiles: home.id("Teen &amp; co") }));

  const card = cardOf(await home.agendaView(), "Choir");

  assert.deepEqual(namesFor(card), ["Teen &amp; co"]);
  assert.ok(card.indexOf('class="event-timing"') < card.indexOf('class="profile-labels"'));
});

test("an event added with no profile ticked has no profile list on its card in the agenda or in its details", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");

  await saved(home.add({ title: "Choir" }));

  assert.equal(namesFor(cardOf(await home.agendaView(), "Choir")), undefined);
  assert.equal(namesFor(await home.details("Choir")), undefined);
  assert.equal(assignmentRows(home), 0);
});

test("saving the edit form with other profiles changes the agenda's card, the details and the event's revision, and asks for no password; with none ticked the event is for nobody", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await saved(home.add({ title: "Choir", profiles: home.id("Parent") }));
  const { path, fields, page } = await home.openEditForm("Choir");
  assert.doesNotMatch(page, /type="password"/);

  await saved(home.post(path, withFields(fields, { profiles: home.id("Teen") }), home.wall));

  assert.deepEqual(namesFor(cardOf(await home.agendaView(), "Choir")), ["Teen"]);
  assert.deepEqual(namesFor(await home.details("Choir")), ["Teen"]);
  const after = await home.openEditForm("Choir");
  assert.notEqual(revisionOf(after.fields), revisionOf(fields));

  await saved(home.post(path, withFields(after.fields, { profiles: undefined }), home.wall));
  assert.equal(namesFor(cardOf(await home.agendaView(), "Choir")), undefined);
});

test("a second edit form opened before a change of profiles and posted after it is out of date: its own ticks are kept and the event's current profiles are shown, on the page and in the reply to the wall display's script", async (t) => {
  const home = await householdWith(t, "Parent", "Teen", "Grandparent");
  await saved(home.add({ title: "Choir", profiles: home.id("Parent") }));
  const { path, fields } = await home.openEditForm("Choir");
  await saved(home.post(path, withFields(fields, { profiles: home.id("Teen") }), home.wall));
  const second = withFields(fields, { profiles: [home.id("Parent"), home.id("Grandparent")] });

  const stale = await home.post(path, second, home.wall);

  assert.equal(stale.status, 409);
  const page = await stale.text();
  assert.deepEqual(ticked(page), ["Parent", "Grandparent"]);
  assert.deepEqual(namesFor(currentEvent(page)), ["Teen"]);
  const reply = await (await home.app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: home.wall, Accept: "application/json" }, body: new URLSearchParams(second),
  }))).json() as { outcome: string; currentEventHtml: string };
  assert.equal(reply.outcome, "stale");
  assert.deepEqual(namesFor(reply.currentEventHtml), ["Teen"]);
  assert.deepEqual(namesFor(await home.details("Choir")), ["Teen"]);
});

test("the add form and the edit form refused for an empty title keep the ticked profiles", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await saved(home.add({ title: "Choir", profiles: home.id("Parent") }));
  const { path, fields } = await home.openEditForm("Choir");

  for (const refused of [
    await home.add({ title: " ", profiles: home.id("Teen") }),
    await home.post(path, withFields(fields, { title: " ", profiles: home.id("Teen") }), home.wall),
  ]) {
    assert.equal(refused.status, 400);
    const page = await refused.text();
    assert.deepEqual(ticked(page), ["Teen"]);
    assert.doesNotMatch(page, /<fieldset class="profile-choices" aria-describedby/);
  }
});

test("a form posted with a profile the household does not have is refused as invalid: nothing is stored, the rest of the draft and its other ticks are kept, and the message, which the profile group is described by, says that a profile was removed", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await saved(home.add({ title: "Choir", profiles: home.id("Parent") }));
  const { path, fields } = await home.openEditForm("Choir");
  const before = storedEvents(home.directory);

  for (const refused of [
    await home.add({ title: "Rehearsal", location: "Town hall", profiles: [unknownProfile, home.id("Teen")] }),
    await home.post(path, withFields(fields, { title: "Rehearsal", location: "Town hall", profiles: [home.id("Teen"), unknownProfile] }), home.wall),
    // A removed profile is said before anything else that is wrong: the page shown no longer has its tick.
    await home.add({ title: " ", location: "Town hall", profiles: [unknownProfile, home.id("Teen")] }),
  ]) {
    assert.equal(refused.status, 400);
    const page = await refused.text();
    assert.match(errorOf(page), /profile.* was removed from the household/);
    assert.deepEqual(ticked(page), ["Teen"]);
    assert.deepEqual(checkboxes(page).map(({ name }) => name), ["Parent", "Teen"]);
    assert.equal(fieldValues(postedBy(page).fields, "location")[0], "Town hall");
    const described = page.match(/<fieldset class="profile-choices" aria-describedby="([^"]+)">/)?.[1];
    assert.ok(described);
    assert.match(page, new RegExp(`<p class="error" role="alert" id="${described}"`));
  }
  assert.deepEqual(storedEvents(home.directory), before);
  assert.deepEqual(namesFor(await home.details("Choir")), ["Parent"]);
  assert.equal(revisionOf((await home.openEditForm("Choir")).fields), revisionOf(fields));
});

test("the wall display's script is told that a profile was removed as an invalid change, with the profiles there are now", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await saved(home.add({ title: "Choir" }));
  const { path, fields } = await home.openEditForm("Choir");

  const response = await home.app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: home.wall, Accept: "application/json" },
    body: new URLSearchParams(withFields(fields, { profiles: unknownProfile })),
  }));

  assert.equal(response.status, 400);
  const reply = await response.json() as { outcome: string; message: string };
  assert.equal(reply.outcome, "invalid");
  assert.match(reply.message, /was removed from the household.*Parent, Teen/);
});

test("a household without profiles refuses a posted profile too, and its form has nothing for the message to describe", async (t) => {
  const home = await householdWith(t);

  const refused = await home.add({ title: "Choir", profiles: unknownProfile });

  assert.equal(refused.status, 400);
  const page = await refused.text();
  assert.match(errorOf(page), /was removed from the household/);
  assert.doesNotMatch(page, /profile-choices/);
});

test("a series added for a profile has an entry for every occurrence in that month and a later one, carries the profile's name on every occurrence's card in the agendas that cover them and in an occurrence's details, and an edit of the series or the form that makes an event repeat keeps the profiles", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await saved(home.add({
    title: "Choir", startsAt: "2027-06-02T18:00", endsAt: "2027-06-02T19:00", repeats: "weekly", weekdays: "wednesday", profiles: home.id("Teen"),
  }));

  for (const [month, count] of [["2027-06", 5], ["2027-07", 4]] as const) {
    assert.equal(cardsOf(await home.monthView(month), "Choir").length, count, month);
  }
  // Each agenda covers 28 days, so three of them cover June and July: June 2 to 23, June 30 to July 21, and July 28
  // with the three Wednesdays of August after it.
  for (const date of ["2027-06-01", "2027-06-29", "2027-07-27"]) {
    const cards = cardsOf(await home.agendaView(date), "Choir");
    assert.equal(cards.length, 4, date);
    for (const card of cards) assert.deepEqual(namesFor(card), ["Teen"], date);
  }
  assert.deepEqual(namesFor(await home.details("Choir")), ["Teen"]);

  const { editForm } = await home.addressesOf("Choir");
  const series = await home.open(`${editForm}&scope=series`);
  assert.deepEqual(ticked(series.page), ["Teen"]);
  await saved(home.post(series.path, withFields(series.fields, { title: "Chorus", password }), home.wall));
  const renamed = cardsOf(await home.agendaView(), "Chorus");
  assert.equal(renamed.length, 4);
  for (const card of renamed) assert.deepEqual(namesFor(card), ["Teen"]);

  await saved(home.add({ title: "Swim", profiles: home.id("Parent") }));
  const repeat = await home.open(`${(await home.addressesOf("Swim")).editForm}&scope=series`);
  await saved(home.post(repeat.path, withFields(repeat.fields, { repeats: "daily", ends: "after-count", count: "2", password }), home.wall));
  assert.equal(cardsOf(await home.monthView(), "Swim").length, 2);
  const cards = cardsOf(await home.agendaView(), "Swim");
  assert.equal(cards.length, 2);
  for (const card of cards) assert.deepEqual(namesFor(card), ["Parent"]);
});

test("a changed occurrence of a series with profiles is a complete replacement, which holds the profiles its form was saved with, and the other occurrences show the series' profiles", async (t) => {
  const home = await householdWith(t, "Parent");
  await saved(home.add({ title: "Choir", repeats: "daily", ends: "after-count", count: "2", profiles: home.id("Parent") }));
  const { path, fields } = await home.open(`${(await home.addressesOf("Choir")).editForm}&scope=occurrence`);

  await saved(home.post(path, withFields(fields, { title: "Recital" }), home.wall));

  const agenda = await home.agendaView();
  assert.deepEqual(namesFor(cardOf(agenda, "Recital")), ["Parent"]);
  assert.deepEqual(namesFor(await home.details("Recital")), ["Parent"]);
  assert.deepEqual(namesFor(cardOf(agenda, "Choir")), ["Parent"]);
});

test("on a busy-only calendar neither the month view, the agenda view nor the snapshot reply's calendar contains a profile's name, and a profile renamed there does not change the calendar's revision", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await saved(home.add({ title: "Choir", profiles: [home.id("Parent"), home.id("Teen")] }));
  await home.setAccess("busy-only", false);

  const before = await snapshot(home);
  // The page's script is the same on every page and holds nothing of the household.
  const withoutScript = (page: string) => page.replace(/<script>[\s\S]*?<\/script>/g, "");
  for (const markup of [withoutScript(await home.monthView()), before.calendarHtml]) {
    assert.match(markup, /<strong><span class="event-title">Busy<\/span><\/strong>/);
    assert.doesNotMatch(markup, /Parent|Teen|profile/);
  }
  const agenda = withoutScript(await home.agendaView());
  assert.match(agenda, /<strong><span class="event-title">Busy<\/span><\/strong>/);
  assert.doesNotMatch(agenda, /Parent|Teen|profile/);
  await saved(home.post("/admin/profiles/edit", { profile: home.id("Teen"), name: "Student", colour: "rose" }, home.admin));
  assert.equal((await snapshot(home)).revision, before.revision);
});

test("the snapshot reply's calendar is the month, whose entry for an event with a profile carries no profile labels (#134), and the reply has the keys and the version it has without profiles", async (t) => {
  const home = await householdWith(t, "Parent");
  const without = await snapshot(home);
  await saved(home.add({ title: "Choir", profiles: home.id("Parent") }));

  const reply = await snapshot(home);

  assert.doesNotMatch(cardOf(reply.calendarHtml, "Choir"), /Parent|profile/);
  assert.deepEqual(namesFor(cardOf(await home.agendaView(), "Choir")), ["Parent"]);
  assert.deepEqual(Object.keys(reply), Object.keys(without));
  assert.equal(reply.version, 1);
});

test("a profile renamed, recoloured or added gives a month another revision than the month view rendered before it, the event's card in the agenda shows the new name, and the event's own revision stays", async (t) => {
  const home = await householdWith(t, "Parent");
  await saved(home.add({ title: "Choir", profiles: home.id("Parent") }));
  const revision = revisionOf((await home.openEditForm("Choir")).fields);
  const rendered = async () => (await home.monthView()).match(/data-calendar-revision="([^"]+)"/)?.[1];
  const change = async (name: string, colour: string) => saved(home.post("/admin/profiles/edit", { profile: home.id("Parent"), name, colour }, home.admin));

  for (const [what, act] of [
    ["renamed", () => change("Guardian", "teal")],
    ["recoloured", () => change("Guardian", "clay")],
    ["added", async () => saved(home.post("/admin/profiles", { name: "Teen", colour: "sky" }, home.admin))],
  ] as const) {
    const before = await rendered();
    assert.equal((await snapshot(home)).revision, before, what);
    await act();
    assert.notEqual((await snapshot(home)).revision, before, what);
  }
  const card = cardOf(await home.agendaView(), "Choir");
  assert.deepEqual(namesFor(card), ["Guardian"]);
  assert.match(card, /profile-clay/);
  assert.equal(revisionOf((await home.openEditForm("Choir")).fields), revision);
});

test("assignments are read back unchanged after the server restarts", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await saved(home.add({ title: "Choir", profiles: [home.id("Teen"), home.id("Parent")] }));
  await saved(home.add({ title: "Swim", profiles: home.id("Teen") }));
  const before = await home.agendaView();

  home.restart();

  const after = await home.agendaView();
  for (const page of [before, after]) {
    assert.deepEqual(namesFor(cardOf(page, "Choir")), ["Parent", "Teen"]);
    assert.deepEqual(namesFor(cardOf(page, "Swim")), ["Teen"]);
  }
});

test("a repeated create request for an event with profiles is answered as saved, and one with other profiles as a different event", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  const { fields } = await home.open(newEvent);
  const request = withFields(fields, { title: "Choir", profiles: home.id("Parent") });
  await saved(home.post("/wall/events", request, home.wall));

  await saved(home.post("/wall/events", request, home.wall));
  const different = await home.post("/wall/events", withFields(request, { profiles: home.id("Teen") }), home.wall);

  assert.equal(different.status, 409);
  assert.deepEqual(ticked(await different.text()), ["Teen"]);
  assert.deepEqual(namesFor(cardOf(await home.agendaView(), "Choir")), ["Parent"]);
});

test("deleting an event leaves no assignment rows, and an event added afterwards with the same profiles has them", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  const profiles = [home.id("Parent"), home.id("Teen")];
  await saved(home.add({ title: "Choir", profiles }));
  assert.equal(assignmentRows(home), 2);
  const deletion = await home.open((await home.addressesOf("Choir")).details.replace("/view?", "/delete?"));
  assert.deepEqual(namesFor(currentEvent(deletion.page)), ["Parent", "Teen"]);

  await saved(home.post(deletion.path, deletion.fields, home.wall));

  assert.equal(assignmentRows(home), 0);
  await saved(home.add({ title: "Swim", profiles }));
  assert.deepEqual(namesFor(cardOf(await home.agendaView(), "Swim")), ["Parent", "Teen"]);
});

test("a wall display whose calendar is not wall-editable is shown an event's profiles and cannot change them", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await saved(home.add({ title: "Choir", profiles: home.id("Parent") }));
  const { path, fields } = await home.openEditForm("Choir");
  await home.setAccess("public", false);

  const refused = await home.post(path, withFields(fields, { profiles: home.id("Teen") }), home.wall);

  assert.equal(refused.status, 403);
  assert.deepEqual(namesFor(await home.details("Choir")), ["Parent"]);
});

test("a database from before profiles could be assigned is brought forward with its events and profiles as they were and no event assigned, and an event can then be assigned", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-7"));
  // Months before the household's events, so that no widget beside the agenda shows one too.
  const now = () => Date.parse("2027-01-14T18:00:00Z");
  const rows = () => withDatabase(directory, (database) => ["native_calendar_events", "household_profiles"].map((table) =>
    database.prepare(`SELECT * FROM ${table} ORDER BY id`).all()));
  const before = rows();
  const app = openAdministration({ directory, origin, now, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  const send = async (path: string) => (await app.handle(new Request(origin + path, { headers: { Cookie: recordedWall } }))).text();

  assert.deepEqual(rows(), before);
  assert.equal(assignmentRows({ directory }), 0);
  // Three agendas cover the household's events in May and June, each 28 days from its date.
  for (const date of ["2027-05-01", "2027-05-29", "2027-06-26"]) {
    assert.doesNotMatch(await send(`/wall/calendar?view=agenda&date=${date}`), /profile-labels/, date);
  }

  const editForm = `/wall/events/edit?event=${dentist}&month=2027-06`;
  const page = await send(editForm);
  assert.deepEqual(checkboxes(page).map(({ name, ticked }) => [name, ticked]), [["Parent", false], ["Teen", false]]);
  const { path, fields } = postedBy(page);
  await saved(app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: recordedWall },
    body: new URLSearchParams(withFields(fields, { profiles: checkboxes(page)[1].value })),
  })));
  assert.deepEqual(namesFor(cardOf(await send("/wall/calendar?view=agenda&date=2027-06-01"), "Dentist")), ["Teen"]);
});
