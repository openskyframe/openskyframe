// The profile filter of a wall display: the filter bar above the month view, the posts its buttons send, the words
// that say what is hidden, and the filtered calendar in the month view and the snapshot reply. Requests to the
// application's handler, as a wall display makes them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openAdministration } from "../src/administration.ts";
import { updateHoldFile } from "../src/updates.ts";
import { recordedDatabase } from "./database-recording.ts";
import { cardsOf, householdWith, namesFor, saved, snapshot, unknownProfile } from "./profiles-fixture.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, writeDatabase } from "./recorded-household.ts";
import { lesson, origin, recital } from "./series-fixture.ts";

const filterPath = "/wall/profile-filter";

/** The buttons of the filter bar, in order: what each posts, its accessible name, its pressed state and its visible text. */
function filterButtons(page: string) {
  const bar = page.match(/<form class="profile-filter"[\s\S]*?<\/form>/)?.[0] ?? "";
  return Array.from(bar.matchAll(/<button type="submit" name="(hide|show)" value="([^"]+)"(?: aria-pressed="(true|false)")?(?: aria-label="([^"]+)")?>([\s\S]*?)<\/button>/g),
    ([, action, value, pressed, name, content]) => ({
      action, value, pressed: pressed === undefined ? undefined : pressed === "true",
      name: name ?? content.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
      text: content.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
    }));
}

function hasFilterBar(page: string) {
  return /<form class="profile-filter"/.test(page);
}

/** The status line that says in words what the calendar hides, or nothing when there is none. */
function hiddenLine(markup: string) {
  return markup.match(/<p class="profile-filter-status">([^<]*)<\/p>/)?.[1];
}

/** Who posts to the filter: a wall display's cookie, and the way to post. */
interface Poster {
  wall: string;
  post(path: string, fields: Record<string, string>, cookie?: string): Promise<Response>;
}

async function postFilter(home: Poster, fields: Record<string, string>, display = home.wall) {
  return home.post(filterPath, fields, display);
}

async function filtered(home: Poster, fields: Record<string, string>, display = home.wall) {
  const answer = await postFilter(home, { month: "2027-06", ...fields }, display);
  assert.equal(answer.status, 303);
  return answer;
}

/** A household of Parent, Teen and Grandparent, with June holding an event for each of the three, one for two of them and one for nobody. */
async function filteredHousehold(t: Parameters<typeof householdWith>[0]) {
  const home = await householdWith(t, "Parent", "Teen", "Grandparent");
  await saved(home.add({ title: "Dentist", profiles: home.id("Parent") }));
  await saved(home.add({ title: "Choir", profiles: home.id("Teen") }));
  await saved(home.add({ title: "Bingo", profiles: home.id("Grandparent") }));
  await saved(home.add({ title: "Concert", profiles: [home.id("Parent"), home.id("Teen")] }));
  await saved(home.add({ title: "Bins out" }));
  return home;
}

const titlesShown = (page: string, titles: string[]) => titles.filter((title) => cardsOf(page, title).length > 0);
const everyTitle = ["Dentist", "Choir", "Bingo", "Concert", "Bins out"];

test("with no profiles stored, the month view has no filter bar", async (t) => {
  const home = await householdWith(t);
  assert.equal(hasFilterBar(await home.monthView()), false);
});

test("with profiles stored on a busy-only calendar, the month view has no filter bar", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await home.setAccess("busy-only", false);
  assert.equal(hasFilterBar(await home.monthView()), false);
});

test("with profiles stored on a full-detail calendar, the filter bar has one button for each profile in the household's order, one for events with no profile, and no Show everyone", async (t) => {
  const home = await householdWith(t, "Parent", "Teen & co", "Grandparent");
  const page = await home.monthView();

  assert.deepEqual(filterButtons(page), [
    { action: "hide", value: home.id("Parent"), pressed: true, name: "Hide events for Parent", text: "Parent" },
    { action: "hide", value: home.id("Teen &amp; co"), pressed: true, name: "Hide events for Teen &amp; co", text: "Teen &amp; co" },
    { action: "hide", value: home.id("Grandparent"), pressed: true, name: "Hide events for Grandparent", text: "Grandparent" },
    { action: "hide", value: "none", pressed: true, name: "Hide events with no profile", text: "No profile" },
  ]);
  assert.equal(hiddenLine(page), undefined);
});

test("hiding a profile is answered with a redirect to the posted month, whose view leaves out the events for that profile alone, keeps one for it and a shown profile, and says what is hidden with a Show everyone button", async (t) => {
  const home = await filteredHousehold(t);

  const answer = await postFilter(home, { month: "2027-07", hide: home.id("Teen") });

  assert.equal(answer.status, 303);
  assert.equal(answer.headers.get("location"), "/wall/calendar?month=2027-07");
  const june = await home.monthView();
  assert.deepEqual(titlesShown(june, everyTitle), ["Dentist", "Bingo", "Concert", "Bins out"]);
  assert.equal(hiddenLine(june), "Hidden: events for Teen.");
  assert.deepEqual(filterButtons(june).at(-1), { action: "show", value: "all", pressed: undefined, name: "Show everyone", text: "Show everyone" });
});

test("each filter button's accessible name says whether it hides or shows and for whom, its pressed state says whether those events are shown, and its text names the profile and says hidden when it is", async (t) => {
  const home = await filteredHousehold(t);
  await filtered(home, { hide: home.id("Teen") });
  await filtered(home, { hide: "none" });

  assert.deepEqual(filterButtons(await home.monthView()), [
    { action: "hide", value: home.id("Parent"), pressed: true, name: "Hide events for Parent", text: "Parent" },
    { action: "show", value: home.id("Teen"), pressed: false, name: "Teen hidden, show events for Teen", text: "Teen hidden" },
    { action: "hide", value: home.id("Grandparent"), pressed: true, name: "Hide events for Grandparent", text: "Grandparent" },
    { action: "show", value: "none", pressed: false, name: "No profile hidden, show events with no profile", text: "No profile hidden" },
    { action: "show", value: "all", pressed: undefined, name: "Show everyone", text: "Show everyone" },
  ]);
});

test("each filter button's accessible name contains the words it shows, whether its events are shown or hidden", async (t) => {
  const home = await filteredHousehold(t);
  const unfiltered = filterButtons(await home.monthView());
  await filtered(home, { hide: home.id("Teen") });
  await filtered(home, { hide: "none" });
  const hiding = filterButtons(await home.monthView());

  for (const { name, text } of [...unfiltered, ...hiding]) {
    assert.ok(name.toLowerCase().includes(text.toLowerCase()), `${name} contains ${text}`);
  }
});

test("hiding events with no profile leaves out their cards and says so; showing everyone brings back every card and removes the line", async (t) => {
  const home = await filteredHousehold(t);

  await filtered(home, { hide: "none" });
  const hidingNone = await home.monthView();
  assert.deepEqual(titlesShown(hidingNone, everyTitle), ["Dentist", "Choir", "Bingo", "Concert"]);
  assert.equal(hiddenLine(hidingNone), "Hidden: events with no profile.");

  await filtered(home, { hide: home.id("Grandparent") });
  await filtered(home, { hide: home.id("Parent") });
  assert.equal(hiddenLine(await home.monthView()), "Hidden: events for Parent; events for Grandparent; events with no profile.");

  await filtered(home, { show: "all" });
  const everyone = await home.monthView();
  assert.deepEqual(titlesShown(everyone, everyTitle), everyTitle);
  assert.equal(hiddenLine(everyone), undefined);
  assert.equal(filterButtons(everyone).some(({ value }) => value === "all"), false);
});

test("showing one profile or events with no profile again brings back their cards", async (t) => {
  const home = await filteredHousehold(t);
  await filtered(home, { hide: home.id("Teen") });
  await filtered(home, { hide: "none" });

  await filtered(home, { show: home.id("Teen") });
  assert.deepEqual(titlesShown(await home.monthView(), everyTitle), ["Dentist", "Choir", "Bingo", "Concert"]);
  await filtered(home, { show: "none" });
  assert.deepEqual(titlesShown(await home.monthView(), everyTitle), everyTitle);
  assert.equal(hiddenLine(await home.monthView()), undefined);
});

test("with every button hidden on a month that has events, the month view says no events are shown this month", async (t) => {
  const home = await filteredHousehold(t);
  for (const name of ["Parent", "Teen", "Grandparent"]) await filtered(home, { hide: home.id(name) });
  await filtered(home, { hide: "none" });

  const june = await home.monthView();

  assert.deepEqual(titlesShown(june, [...everyTitle, "Piano lesson"]), []);
  assert.match(june, /<p class="empty">No events shown this month\.<\/p>/);
  assert.doesNotMatch(june, /No events this month\./);
  // A month with no events at all still says so.
  assert.match(await home.monthView("2027-09"), /<p class="empty">No events this month\.<\/p>/);
});

test("the filter stays on the next and previous months, after saving an event and after the server restarts", async (t) => {
  const home = await filteredHousehold(t);
  await saved(home.add({ title: "July choir", profiles: home.id("Teen"), date: "2027-07-02", startsAt: "2027-07-02T10:00", endsAt: "2027-07-02T11:00", month: "2027-07" }));
  await saved(home.add({ title: "May choir", profiles: home.id("Teen"), date: "2027-05-03", startsAt: "2027-05-03T10:00", endsAt: "2027-05-03T11:00", month: "2027-05" }));
  await filtered(home, { hide: home.id("Teen") });

  const july = await home.monthView("2027-07");
  assert.deepEqual(cardsOf(july, "July choir"), []);
  assert.equal(hiddenLine(july), "Hidden: events for Teen.");
  assert.deepEqual(cardsOf(await home.monthView("2027-05"), "May choir"), []);

  const afterSave = await home.add({ title: "Picnic lunch" });
  assert.equal(afterSave.status, 303);
  const shownAfterSave = await (await home.send(afterSave.headers.get("location") ?? "", home.wall)).text();
  assert.deepEqual(titlesShown(shownAfterSave, everyTitle), ["Dentist", "Bingo", "Concert", "Bins out"]);
  assert.equal(hiddenLine(shownAfterSave), "Hidden: events for Teen.");

  home.restart();
  const restarted = await home.monthView();
  assert.deepEqual(titlesShown(restarted, everyTitle), ["Dentist", "Bingo", "Concert", "Bins out"]);
  assert.equal(hiddenLine(restarted), "Hidden: events for Teen.");
});

test("a second paired wall display's month view is unfiltered while the first display's is filtered", async (t) => {
  const home = await filteredHousehold(t);
  const second = await home.pairWall();

  await filtered(home, { hide: home.id("Teen") });

  assert.deepEqual(titlesShown(await home.monthView(), everyTitle), ["Dentist", "Bingo", "Concert", "Bins out"]);
  const other = await home.monthView("2027-06", second);
  assert.deepEqual(titlesShown(other, everyTitle), everyTitle);
  assert.equal(hiddenLine(other), undefined);
});

test("a profile added in administration after a filter was set has its events shown on the filtered display, and its button reads as shown", async (t) => {
  const home = await filteredHousehold(t);
  await filtered(home, { hide: home.id("Teen") });
  await filtered(home, { hide: "none" });

  assert.equal((await home.post("/admin/profiles", { name: "Lodger", colour: "sky" }, home.admin)).status, 303);
  const page = await (await home.send("/admin/profiles", home.admin)).text();
  const lodger = page.match(/profile=([0-9a-f-]+)" aria-label="Edit Lodger"/)?.[1] ?? "";
  await saved(home.add({ title: "Lodger's rent", profiles: lodger }));

  const june = await home.monthView();
  assert.equal(cardsOf(june, "Lodger&#39;s rent").length + cardsOf(june, "Lodger's rent").length, 1);
  assert.deepEqual(filterButtons(june).find(({ value }) => value === lodger),
    { action: "hide", value: lodger, pressed: true, name: "Hide events for Lodger", text: "Lodger" });
});

test("a changed occurrence whose own profiles are all hidden is not shown while the other occurrences of its series are, and the reverse", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  // The lesson is for Parent, and its occurrence of June 14 is held as a recital for Teen.
  await saved(home.editSeries({ profiles: home.id("Parent") }));
  await home.changeOccurrence("2027-06-14", { ...recital, profiles: home.id("Teen") });
  const lessonCards = (page: string) => cardsOf(page, "Piano lesson").length;

  await filtered(home, { hide: home.id("Teen") });
  const hidingTeen = await home.monthView();
  assert.deepEqual(cardsOf(hidingTeen, "Recital"), []);
  assert.equal(lessonCards(hidingTeen), 5);

  await filtered(home, { show: "all" });
  await filtered(home, { hide: home.id("Parent") });
  const hidingParent = await home.monthView();
  assert.equal(cardsOf(hidingParent, "Recital").length, 1);
  assert.equal(lessonCards(hidingParent), 0);
});

test("with the calendar switched to busy-only while a filter is stored, every event is shown as busy and the bar is absent; switched back, the filter applies again", async (t) => {
  const home = await filteredHousehold(t);
  await filtered(home, { hide: home.id("Teen") });
  await filtered(home, { hide: "none" });

  await home.setAccess("busy-only", true);
  const busy = await home.monthView();
  assert.equal(hasFilterBar(busy), false);
  assert.equal(hiddenLine(busy), undefined);
  // The five events of June and the lesson's six occurrences, each a busy card.
  assert.equal(busy.match(/<strong><span class="event-title">Busy<\/span><\/strong>/g)?.length, 11);
  assert.equal(namesFor(busy), undefined);

  await home.setAccess("public", true);
  const again = await home.monthView();
  assert.deepEqual(titlesShown(again, everyTitle), ["Dentist", "Bingo", "Concert"]);
  assert.equal(hiddenLine(again), "Hidden: events for Teen; events with no profile.");
});

test("the snapshot reply of a filtered display holds the filtered calendar and the line that says what is hidden, with the keys and version it has today, and another revision", async (t) => {
  const home = await filteredHousehold(t);
  const before = await snapshot(home);

  await filtered(home, { hide: home.id("Teen") });
  const after = await snapshot(home);

  assert.deepEqual(Object.keys(after), Object.keys(before));
  assert.equal(after.version, 1);
  assert.deepEqual(titlesShown(after.calendarHtml, everyTitle), ["Dentist", "Bingo", "Concert", "Bins out"]);
  assert.equal(hiddenLine(after.calendarHtml), "Hidden: events for Teen.");
  assert.equal(hasFilterBar(after.calendarHtml), false);
  assert.notEqual(after.revision, before.revision);
});

test("the calendar revision of a filtered display changes when the filter changes, when a profile is renamed, and not when nothing changes", async (t) => {
  const home = await filteredHousehold(t);
  await filtered(home, { hide: home.id("Teen") });
  const first = (await snapshot(home)).revision;
  assert.equal((await snapshot(home)).revision, first);

  await filtered(home, { hide: "none" });
  const second = (await snapshot(home)).revision;
  assert.notEqual(second, first);

  assert.equal((await home.post("/admin/profiles/edit", { profile: home.id("Teen"), name: "Teenager", colour: "rose" }, home.admin)).status, 303);
  const renamed = await snapshot(home);
  assert.notEqual(renamed.revision, second);
  assert.equal(hiddenLine(renamed.calendarHtml), "Hidden: events for Teenager; events with no profile.");
});

test("the calendar revision of a filtered display changes when an event its filter hides is added to a month that had none, which then says no events are shown", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await filtered(home, { hide: home.id("Teen") });
  const empty = await snapshot(home, "2027-09");
  assert.match(empty.calendarHtml, /<p class="empty">No events this month\.<\/p>/);

  await saved(home.add({ title: "September choir", profiles: home.id("Teen"), date: "2027-09-02", startsAt: "2027-09-02T10:00", endsAt: "2027-09-02T11:00", month: "2027-09" }));

  const hidden = await snapshot(home, "2027-09");
  assert.match(hidden.calendarHtml, /<p class="empty">No events shown this month\.<\/p>/);
  assert.notEqual(hidden.revision, empty.revision);
});

test("saving an event whose profiles are all hidden by the display's filter is answered with a month view whose receipt says it is hidden by the filter, and the filter is as it was", async (t) => {
  const home = await filteredHousehold(t);
  await filtered(home, { hide: home.id("Teen") });

  const answer = await home.add({ title: "Choir practice", profiles: home.id("Teen") });
  assert.equal(answer.status, 303);
  const shown = await (await home.send(answer.headers.get("location") ?? "", home.wall)).text();

  assert.match(shown, /<p class="receipt" role="status">Event saved\. It is hidden by this wall display&#39;s profile filter\.<\/p>/);
  assert.deepEqual(cardsOf(shown, "Choir practice"), []);
  assert.equal(hiddenLine(shown), "Hidden: events for Teen.");

  // An event for a shown profile, or for a hidden one and a shown one, is acknowledged as it always was.
  for (const profiles of [home.id("Parent"), [home.id("Teen"), home.id("Parent")]]) {
    const plain = await home.add({ title: "Rehearsal", profiles });
    const page = await (await home.send(plain.headers.get("location") ?? "", home.wall)).text();
    assert.match(page, /<p class="receipt" role="status">Event saved\.<\/p>/);
  }
});

test("saving one occurrence for a hidden profile alone is acknowledged as hidden by the filter", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await filtered(home, { hide: home.id("Teen") });
  const { path, fields } = await home.open(home.addresses(lesson, "2027-06-14").occurrenceForm);
  const answer = await home.post(path, [...fields.filter(([name]) => name !== "profiles"), ["profiles", home.id("Teen")]], home.wall);
  assert.equal(answer.status, 303);

  const shown = await (await home.send(answer.headers.get("location") ?? "", home.wall)).text();

  assert.match(shown, /<p class="receipt" role="status">Occurrence saved\. It is hidden by this wall display&#39;s profile filter\.<\/p>/);
});

test("a filter post from an unpaired display is answered as the calendar is for one and stores nothing", async (t) => {
  const home = await filteredHousehold(t);
  const unpaired = (await home.post("/wall/connect", { serverUrl: "https://192.168.50.20:8443" })).headers.get("set-cookie")?.split(";")[0] ?? "";

  for (const display of ["", unpaired]) {
    const answer = await postFilter(home, { month: "2027-06", hide: home.id("Teen") }, display);
    const calendar = await home.send("/wall/calendar?month=2027-06", display);
    assert.equal(answer.status, 403);
    assert.equal(await answer.text(), await calendar.text());
  }
  assert.deepEqual(titlesShown(await home.monthView(), everyTitle), everyTitle);
});

test("a filter post from a paired display whose calendar is not wall-editable is accepted", async (t) => {
  const home = await filteredHousehold(t);
  await home.setAccess("public", false);

  await filtered(home, { hide: home.id("Teen") });

  assert.deepEqual(titlesShown(await home.monthView(), everyTitle), ["Dentist", "Bingo", "Concert", "Bins out"]);
});

test("a filter post that names a profile the household does not have, or no change, stores nothing and is answered with the same redirect", async (t) => {
  const home = await filteredHousehold(t);
  const before = (await snapshot(home)).revision;

  const posts: Record<string, string>[] = [{ hide: unknownProfile }, { show: unknownProfile }, { hide: "all" }, {}, { hide: "none", show: "all" }];
  for (const fields of posts) {
    const answer = await postFilter(home, { month: "2027-06", ...fields });
    assert.equal(answer.status, 303, JSON.stringify(fields));
    assert.equal(answer.headers.get("location"), "/wall/calendar?month=2027-06");
  }

  assert.equal((await snapshot(home)).revision, before);
  assert.equal(hiddenLine(await home.monthView()), undefined);
});

test("a filter post while the household has no profiles stores nothing and is answered with the same redirect, so a profile added afterwards hides nothing", async (t) => {
  const home = await householdWith(t);
  await saved(home.add({ title: "Bins out" }));

  const posts: Record<string, string>[] = [{ show: "all" }, { show: "none" }, { hide: "none" }];
  for (const fields of posts) {
    const answer = await postFilter(home, { month: "2027-06", ...fields });
    assert.equal(answer.status, 303, JSON.stringify(fields));
    assert.equal(answer.headers.get("location"), "/wall/calendar?month=2027-06");
  }
  assert.equal((await home.post("/admin/profiles", { name: "Parent", colour: "teal" }, home.admin)).status, 303);

  const june = await home.monthView();
  assert.equal(hiddenLine(june), undefined);
  assert.deepEqual(titlesShown(june, ["Bins out"]), ["Bins out"]);
  assert.deepEqual(filterButtons(june).map(({ name }) => name), ["Hide events for Parent", "Hide events with no profile"]);
});

test("after a wall display is revoked and a display is paired again, its month view is unfiltered", async (t) => {
  const home = await filteredHousehold(t);
  await filtered(home, { hide: home.id("Teen") });
  const admin = await (await home.send("/admin", home.admin)).text();
  const displayId = admin.match(/name="displayId" value="(\d+)"/)?.[1];
  assert.ok(displayId);

  assert.equal((await home.post("/admin/displays/revoke", { displayId }, home.admin)).status, 303);
  const paired = await home.pairWall();

  const june = await home.monthView("2027-06", paired);
  assert.deepEqual(titlesShown(june, everyTitle), everyTitle);
  assert.equal(hiddenLine(june), undefined);
});

test("a database from before profile filters is brought forward at start by a numbered migration, with its paired wall display unfiltered, and that display's filter can then be set", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-9"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  const home = {
    wall: recordedWall,
    post: (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
      method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
    })),
  };
  const june = async () => (await app.handle(new Request(origin + "/wall/calendar?month=2027-06", { headers: { Cookie: recordedWall } }))).text();

  const before = await june();
  assert.equal(hiddenLine(before), undefined);
  assert.equal(cardsOf(before, "Recital").length, 1);
  const teen = filterButtons(before).find(({ text }) => text === "Teen");
  assert.deepEqual(teen && { action: teen.action, pressed: teen.pressed }, { action: "hide", pressed: true });

  await filtered(home, { hide: teen?.value ?? "" });

  const after = await june();
  assert.deepEqual(cardsOf(after, "Recital"), []);
  assert.equal(hiddenLine(after), "Hidden: events for Teen.");
});

test("a filter post while an update holds writes is refused with the words every paused write is refused with, and the filter is as it was", async (t) => {
  const home = await filteredHousehold(t);
  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });

  const refused = await postFilter(home, { month: "2027-06", hide: home.id("Teen") });

  assert.equal(refused.status, 503);
  assert.match(await refused.text(), /The household is being updated\. Nothing was changed\./);
  rmSync(join(home.directory, updateHoldFile));
  assert.deepEqual(titlesShown(await home.monthView(), everyTitle), everyTitle);
});
