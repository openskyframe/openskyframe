// The profile filter of a wall display: the filter bar under the toolbar of every calendar view, the posts its buttons
// send, the words that say what is hidden, and the filtered calendar in the month, week, day and agenda views, the Up next and Today widgets and the
// snapshot reply. Requests to the application's handler, as a wall display makes them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openAdministration } from "../src/administration.ts";
import { updateHoldFile } from "../src/updates.ts";
import { recordedDatabase } from "./database-recording.ts";
import { cardOf, cardsOf, householdWith, namesFor, saved, snapshot, unknownProfile } from "./profiles-fixture.ts";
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

/** The fields that put a timed event on a date of the week of June 1, 2027, before the lesson starts, from 9 to 10 AM. */
function onJune(day: number) {
  const date = `2027-06-0${day}`;
  return { date, startsAt: `${date}T09:00`, endsAt: `${date}T10:00` };
}

/**
 * A household of Parent, Teen and Grandparent, with June holding an event for each of the three, one for two of them
 * and one for nobody, each on a date of its own from Tuesday June 1 to Saturday June 5: a date of the month view draws
 * at most three entries, and these are all drawn.
 */
async function filteredHousehold(t: Parameters<typeof householdWith>[0]) {
  const home = await householdWith(t, "Parent", "Teen", "Grandparent");
  await saved(home.add({ title: "Dentist", profiles: home.id("Parent"), ...onJune(1) }));
  await saved(home.add({ title: "Choir", profiles: home.id("Teen"), ...onJune(2) }));
  await saved(home.add({ title: "Bingo", profiles: home.id("Grandparent"), ...onJune(3) }));
  await saved(home.add({ title: "Concert", profiles: [home.id("Parent"), home.id("Teen")], ...onJune(4) }));
  await saved(home.add({ title: "Bins out", ...onJune(5) }));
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
  // The five events of June and the lesson's six occurrences, each a busy entry.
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

/** What each receipt of a page says, in order. */
function receiptsOf(page: string) {
  return Array.from(page.matchAll(/<p class="receipt" role="status">([^<]*)<\/p>/g), ([, says]) => says.replaceAll("&#39;", "'"));
}

test("saving an event whose profiles are all hidden by the display's filter is answered with a month view whose receipt says it is hidden by the filter, and the filter is as it was", async (t) => {
  const home = await filteredHousehold(t);
  await filtered(home, { hide: home.id("Teen") });

  const answer = await home.add({ title: "Choir practice", profiles: home.id("Teen") });
  assert.equal(answer.status, 303);
  const shown = await (await home.send(answer.headers.get("location") ?? "", home.wall)).text();

  // The toolbar, whose height is fixed, says what was done, and the filter bar under it what the filter did.
  assert.deepEqual(receiptsOf(shown), ["Event saved.", "It is hidden by this wall display's profile filter."]);
  assert.match(shown, /<form class="profile-filter"[\s\S]*It is hidden by this wall display&#39;s profile filter\.<\/p>\s*<\/form>/);
  assert.deepEqual(cardsOf(shown, "Choir practice"), []);
  assert.equal(hiddenLine(shown), "Hidden: events for Teen.");

  // An event for a shown profile, or for a hidden one and a shown one, is acknowledged as it always was.
  for (const profiles of [home.id("Parent"), [home.id("Teen"), home.id("Parent")]]) {
    const plain = await home.add({ title: "Rehearsal", profiles });
    const page = await (await home.send(plain.headers.get("location") ?? "", home.wall)).text();
    assert.deepEqual(receiptsOf(page), ["Event saved."]);
  }
});

test("saving one occurrence for a hidden profile alone is acknowledged as hidden by the filter", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await filtered(home, { hide: home.id("Teen") });
  const { path, fields } = await home.open(home.addresses(lesson, "2027-06-14").occurrenceForm);
  const answer = await home.post(path, [...fields.filter(([name]) => name !== "profiles"), ["profiles", home.id("Teen")]], home.wall);
  assert.equal(answer.status, 303);

  const shown = await (await home.send(answer.headers.get("location") ?? "", home.wall)).text();

  assert.deepEqual(receiptsOf(shown), ["Occurrence saved.", "It is hidden by this wall display's profile filter."]);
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

/** A calendar view other than the month view, as the wall display opens it. */
async function viewPage(home: Pick<Poster, "wall"> & { send(path: string, cookie?: string): Promise<Response> }, kind: string, date: string) {
  return (await home.send(`/wall/calendar?view=${kind}&date=${date}`, home.wall)).text();
}

/** The titles, of those given, that a calendar view draws an entry or a block for, in the order given. */
const titlesDrawn = (page: string, titles: string[]) => titles.filter((title) => page.includes(`<span class="event-title">${title}</span>`));

/** The names of the profiles on the entry or the block with the title given, from its title to the next one's. */
function namesOn(page: string, title: string) {
  const start = page.indexOf(`<span class="event-title">${title}</span>`);
  assert.ok(start >= 0, title);
  const next = page.indexOf("<strong>", start);
  return namesFor(page.slice(start, next < 0 ? undefined : next));
}

const calendarRevision = (page: string) => page.match(/data-calendar-revision="([0-9a-f]+)"/)?.[1];

// The week of June 1 holds all five events; June 4 holds Concert alone; the agenda from June 1 lists all five.
const otherViews = [["week", "2027-06-01"], ["day", "2027-06-04"], ["agenda", "2027-06-01"]] as const;

test("the week, day and agenda views leave out what the filter hides, say what is hidden, carry the filter bar, and label each event drawn with who it is for, as the month view does", async (t) => {
  const home = await filteredHousehold(t);
  await filtered(home, { hide: home.id("Teen") });

  const [week, day, agenda] = await Promise.all(otherViews.map(([kind, date]) => viewPage(home, kind, date)));
  assert.deepEqual(titlesDrawn(week, everyTitle), ["Dentist", "Bingo", "Concert", "Bins out"]);
  assert.deepEqual(titlesDrawn(agenda, everyTitle), ["Dentist", "Bingo", "Concert", "Bins out"]);
  assert.deepEqual(titlesDrawn(day, everyTitle), ["Concert"]);
  for (const [name, page] of Object.entries({ week, day, agenda })) {
    assert.equal(hiddenLine(page), "Hidden: events for Teen.", name);
    assert.deepEqual(filterButtons(page).map(({ action, text }) => [action, text]),
      [["hide", "Parent"], ["show", "Teen hidden"], ["hide", "Grandparent"], ["hide", "No profile"], ["show", "Show everyone"]], name);
    // An event shown for a profile that is not hidden keeps every label, the hidden one's too.
    assert.deepEqual(namesOn(page, "Concert"), ["Parent", "Teen"], name);
  }
  assert.deepEqual(namesOn(week, "Dentist"), ["Parent"]);
  assert.equal(namesOn(week, "Bins out"), undefined);
  assert.deepEqual(namesOn(agenda, "Bingo"), ["Grandparent"]);
});

test("a week, day or agenda view whose events the filter hides every one of says that no events are shown, and one with no events says so as before", async (t) => {
  const home = await filteredHousehold(t);
  await filtered(home, { hide: home.id("Teen") });

  assert.match(await viewPage(home, "day", "2027-06-02"), /<p class="empty">No events shown on this day\.<\/p>/);
  assert.match(await viewPage(home, "day", "2027-06-06"), /<p class="empty">No events on this day\.<\/p>/);
  for (const hide of [home.id("Parent"), home.id("Grandparent"), "none"]) await filtered(home, { hide });
  assert.match(await viewPage(home, "week", "2027-06-01"), /<p class="empty">No events shown this week\.<\/p>/);
  assert.match(await viewPage(home, "agenda", "2027-05-31"), /<p class="empty">No events shown in these four weeks\.<\/p>/);
  assert.match(await viewPage(home, "week", "2027-08-01"), /<p class="empty">No events this week\.<\/p>/);
});

test("a filter button pressed on the week, day or agenda view posts that view as a form names its return view, and is answered with that view", async (t) => {
  const home = await filteredHousehold(t);

  for (const [kind, date] of otherViews) {
    const bar = (await viewPage(home, kind, date)).match(/<form class="profile-filter"[\s\S]*?<\/form>/)?.[0] ?? "";
    const posted = Object.fromEntries(Array.from(bar.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]+)">/g), ([, name, value]) => [name, value]));
    assert.deepEqual(posted, { month: date.slice(0, 7), view: kind, viewDate: date }, kind);
    const answer = await postFilter(home, { ...posted, hide: home.id("Parent") });
    assert.equal(answer.status, 303, kind);
    assert.equal(answer.headers.get("location"), `/wall/calendar?view=${kind}&date=${date}`, kind);
    await filtered(home, { show: "all" });
  }
});

test("the calendar revision of the week, day and agenda views changes when the filter changes and when a profile is renamed, and not otherwise", async (t) => {
  const home = await filteredHousehold(t);
  for (const [kind, date] of otherViews) {
    const first = calendarRevision(await viewPage(home, kind, date));
    assert.equal(calendarRevision(await viewPage(home, kind, date)), first, kind);
    await filtered(home, { hide: home.id("Grandparent") });
    const hidden = calendarRevision(await viewPage(home, kind, date));
    assert.notEqual(hidden, first, kind);
    await saved(home.post("/admin/profiles/edit", { profile: home.id("Parent"), name: `Parent ${kind}`, colour: "teal" }, home.admin));
    assert.notEqual(calendarRevision(await viewPage(home, kind, date)), hidden, kind);
    await filtered(home, { show: "all" });
  }
});

test("the snapshot reply of a filtered display's week view holds the filtered week with its labels and the line that says what is hidden", async (t) => {
  const home = await filteredHousehold(t);
  await filtered(home, { hide: home.id("Grandparent") });

  const response = await home.send("/wall/snapshot?view=week&date=2027-06-01", home.wall);
  assert.equal(response.status, 200);
  const { calendarHtml } = await response.json() as { calendarHtml: string };
  assert.deepEqual(titlesDrawn(calendarHtml, everyTitle), ["Dentist", "Choir", "Concert", "Bins out"]);
  assert.equal(hiddenLine(calendarHtml), "Hidden: events for Grandparent.");
  assert.deepEqual(namesOn(calendarHtml, "Choir"), ["Teen"]);
});

/** The fields that put a timed event on January 4, 2027, the household's today on the fixture's clock, from 2 to 3 PM. */
const todayFromTwo = { date: "2027-01-04", startsAt: "2027-01-04T14:00", endsAt: "2027-01-04T15:00" };

/** The section of the widget of the type given, from the default layout's right region. */
function widgetOf(page: string, type: "upcoming" | "agenda") {
  const section = page.match(new RegExp(`<section class="widget" data-widget="${type}"[\\s\\S]*?</section>`))?.[0];
  assert.ok(section, type);
  return section;
}

/** The entry of a calendar widget whose title is the one given, or nothing when the widget lists none. */
function widgetEntry(widget: string, title: string) {
  return Array.from(widget.matchAll(/<li data-entry[\s\S]*?<\/li>(?=<li data-entry|<\/ol>)/g), ([entry]) => entry)
    .find((entry) => entry.includes(`<span class="entry-title">${title}`));
}

/** A household of Parent and Teen with two events today: Choir for Teen alone, and Concert for both. */
async function widgetHousehold(t: Parameters<typeof householdWith>[0]) {
  const home = await householdWith(t, "Parent", "Teen");
  await saved(home.add({ title: "Choir", profiles: home.id("Teen"), ...todayFromTwo }));
  await saved(home.add({ title: "Concert", profiles: [home.id("Parent"), home.id("Teen")], ...todayFromTwo }));
  return home;
}

test("with a profile hidden by the filter, an event for that profile alone is in neither the Up next widget nor the Today widget, and one also for a shown profile is in both", async (t) => {
  const home = await widgetHousehold(t);
  await filtered(home, { hide: home.id("Teen") });

  const page = await home.monthView("2027-01");
  for (const type of ["upcoming", "agenda"] as const) {
    const widget = widgetOf(page, type);
    assert.equal(widgetEntry(widget, "Choir"), undefined, type);
    assert.ok(widgetEntry(widget, "Concert"), type);
  }
});

test("with the filter showing everyone again, the event for the profile that was hidden is in both the Up next widget and the Today widget", async (t) => {
  const home = await widgetHousehold(t);
  await filtered(home, { hide: home.id("Teen") });
  const hidden = await home.monthView("2027-01");
  await filtered(home, { show: "all" });

  const page = await home.monthView("2027-01");
  for (const type of ["upcoming", "agenda"] as const) {
    assert.equal(widgetEntry(widgetOf(hidden, type), "Choir"), undefined, type);
    assert.ok(widgetEntry(widgetOf(page, type), "Choir"), type);
  }
});

test("an entry of the Up next widget and of the Today widget shows the same profile labels as its event shows in the agenda view, while the month's entry shows none", async (t) => {
  const home = await widgetHousehold(t);

  const page = await home.monthView("2027-01");
  // The month's own markup, as the snapshot reply holds it, without the widgets beside it: one line an entry (#134).
  const { calendarHtml: month } = await snapshot(home, "2027-01");
  for (const title of ["Concert", "Choir"]) assert.doesNotMatch(cardOf(month, title), /Parent|Teen|profile/, title);
  // The agenda's own list, without the widgets beside it.
  const agenda = (await home.agendaView("2027-01-04")).match(/<ol class="agenda"[\s\S]*?<\/ol>/)?.[0] ?? "";
  const inTheAgenda = namesFor(cardOf(agenda, "Concert"));
  assert.deepEqual(inTheAgenda, ["Parent", "Teen"]);
  assert.deepEqual(namesFor(cardOf(agenda, "Choir")), ["Teen"]);
  for (const type of ["upcoming", "agenda"] as const) {
    const widget = widgetOf(page, type);
    assert.deepEqual(namesFor(widgetEntry(widget, "Concert") ?? ""), inTheAgenda, type);
    assert.deepEqual(namesFor(widgetEntry(widget, "Choir") ?? ""), ["Teen"], type);
  }
});
