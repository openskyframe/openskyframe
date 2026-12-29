// Moving household profiles earlier or later and deleting them, in administration, and what the wall display shows
// after it: the profiles page, the form checkboxes, the labels, the filter bar and the words that say what is hidden.
// Requests to the application's handler, as the administrator's browser and a wall display make them.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { HouseholdProfile } from "../src/household-profiles.ts";
import { updateHoldFile } from "../src/updates.ts";
import {
  cardOf, checkboxes, errorOf, householdOpenedWith, householdWith, namesFor, newEvent, revisionOf, saved, snapshot, ticked, unknownProfile,
} from "./profiles-fixture.ts";
import { lesson, password, postedBy, storedEvents, storedExceptions, withFields } from "./series-fixture.ts";

const profilesPath = "/admin/profiles";
const movePath = "/admin/profiles/move";
const deletePath = "/admin/profiles/delete";
const filterPath = "/wall/profile-filter";
const differs = "<p>This occurrence was changed and differs from the series.</p>";

type Home = Awaited<ReturnType<typeof householdWith>>;

/** The names of the profiles on a profiles page, in order. */
function listed(page: string) {
  const list = page.match(/<ul class="profiles">([\s\S]*?)<\/ul>/)?.[1] ?? "";
  return Array.from(list.matchAll(/<span class="profile-label profile-[a-z]+">([^<]*)<\/span>/g), ([, name]) => name);
}

/** Every control of the profiles page's list by its accessible name, in order. */
function listControls(page: string) {
  const list = page.match(/<ul class="profiles">([\s\S]*?)<\/ul>/)?.[1] ?? "";
  return Array.from(list.matchAll(/<(?:a|button)\b[^>]* aria-label="([^"]+)"/g), ([, name]) => name);
}

/** Every control of the profiles page's list: its accessible name and the words it shows. */
function listControlTexts(page: string) {
  const list = page.match(/<ul class="profiles">([\s\S]*?)<\/ul>/)?.[1] ?? "";
  return Array.from(list.matchAll(/<(a|button)\b[^>]* aria-label="([^"]+)"[^>]*>([^<]*)<\/\1>/g), ([, , name, text]) => ({ name, text }));
}

/** The names on the filter bar's profile buttons, in order. */
function filterNames(page: string) {
  const bar = page.match(/<form class="profile-filter"[\s\S]*?<\/form>/)?.[0] ?? "";
  return Array.from(bar.matchAll(/<button type="submit" name="(?:hide|show)" value="([^"]+)"[^>]* aria-label="([^"]+)"/g), ([, value, name]) => ({ value, name }))
    .filter(({ value }) => value !== "none" && value !== "all").map(({ name }) => name.replace(/^(?:.* hidden, )?(?:Hide|show) events for /, ""));
}

function hiddenLine(markup: string) {
  return markup.match(/<p class="profile-filter-status">([^<]*)<\/p>/)?.[1];
}

function hasShowEveryone(page: string) {
  return /<button type="submit" name="show" value="all"/.test(page);
}

const calendarRevision = (page: string) => page.match(/data-calendar-revision="([^"]+)"/)?.[1];

async function profilesPage(home: Pick<Home, "send" | "admin">) {
  const response = await home.send(profilesPath, home.admin);
  assert.equal(response.status, 200);
  return response.text();
}

const move = (home: Home, profile: string, direction: string, cookie = home.admin) => home.post(movePath, { profile, direction }, cookie);
const confirmation = (home: Home, profile: string, cookie = home.admin) => home.send(`${deletePath}?profile=${encodeURIComponent(profile)}`, cookie);
const confirmDeletion = (home: Home, profile: string, cookie = home.admin) => home.post(deletePath, { profile }, cookie);

/** The sentence of a deletion confirmation that says what the profile is assigned to. */
function assignedSentence(page: string) {
  return page.match(/<p>([^<]*) is assigned to ([^<]*)\.<\/p>/)?.slice(1);
}

/**
 * Parent, Teen and Grandparent. Teen is on two single events (Dentist, and Concert with Parent), on the lesson's series,
 * and on its changed occurrences of June 17, which is for Teen and Parent, and of June 24, which is for Teen and
 * Grandparent, which differs from the series by Grandparent alone.
 */
async function assignedHousehold(t: TestContext, options: Parameters<typeof householdOpenedWith>[1] = {}) {
  const home = await householdOpenedWith(t, options, "Parent", "Teen", "Grandparent");
  await saved(home.add({ title: "Dentist", profiles: home.id("Teen") }));
  await saved(home.add({ title: "Concert", profiles: [home.id("Parent"), home.id("Teen")] }));
  await saved(home.add({ title: "Bins out" }));
  assert.equal((await home.editSeries({ profiles: home.id("Teen") })).status, 303);
  await home.changeOccurrence("2027-06-17", { profiles: [home.id("Teen"), home.id("Parent")] });
  await home.changeOccurrence("2027-06-24", { profiles: [home.id("Teen"), home.id("Grandparent")] });
  return home;
}

/**
 * What a deletion could change: the profiles, the stored events and exceptions, the filter bar of the wall display
 * on its month, and the labels on the agenda's cards, which a month entry no longer carries (#134).
 */
async function everythingAsItIs(home: Home) {
  return {
    profiles: listed(await profilesPage(home)),
    events: storedEvents(home.directory),
    exceptions: storedExceptions(home.directory),
    month: await home.monthView(),
    agenda: await home.agendaView(),
  };
}

test("Move earlier on the second profile makes it first on the profiles page, in the add form's checkboxes, in the labels of an event for both in the agenda and in its details, and in the filter bar", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");
  await saved(home.add({ title: "Concert", profiles: [home.id("Parent"), home.id("Teen")] }));

  const moved = await move(home, home.id("Teen"), "earlier");

  assert.equal(moved.status, 303);
  assert.equal(moved.headers.get("location"), profilesPath);
  assert.deepEqual(listed(await profilesPage(home)), ["Teen", "Parent"]);
  assert.deepEqual(checkboxes((await home.open(newEvent)).page).map(({ name }) => name), ["Teen", "Parent"]);
  assert.deepEqual(namesFor(cardOf(await home.agendaView(), "Concert")), ["Teen", "Parent"]);
  assert.deepEqual(namesFor(await home.details("Concert")), ["Teen", "Parent"]);
  assert.deepEqual(filterNames(await home.monthView()), ["Teen", "Parent"]);

  assert.equal((await move(home, home.id("Teen"), "later")).status, 303);
  assert.deepEqual(listed(await profilesPage(home)), ["Parent", "Teen"]);
});

test("Move later on a profile in the middle swaps it with the next one, and the words that say what is hidden follow the order", async (t) => {
  const home = await householdWith(t, "Parent", "Teen", "Grandparent");
  for (const name of ["Parent", "Grandparent"]) {
    assert.equal((await home.post(filterPath, { month: "2027-06", hide: home.id(name) }, home.wall)).status, 303);
  }
  assert.equal(hiddenLine(await home.monthView()), "Hidden: events for Parent; events for Grandparent.");

  assert.equal((await move(home, home.id("Teen"), "later")).status, 303);
  assert.equal((await move(home, home.id("Parent"), "later")).status, 303);

  assert.deepEqual(listed(await profilesPage(home)), ["Grandparent", "Parent", "Teen"]);
  assert.equal(hiddenLine(await home.monthView()), "Hidden: events for Grandparent; events for Parent.");
});

test("Move earlier on the first profile and Move later on the last change nothing", async (t) => {
  const home = await householdWith(t, "Parent", "Teen", "Grandparent");

  for (const [name, direction] of [["Parent", "earlier"], ["Grandparent", "later"]]) {
    const moved = await move(home, home.id(name), direction);
    assert.equal(moved.status, 303, name);
    assert.deepEqual(listed(await profilesPage(home)), ["Parent", "Teen", "Grandparent"], name);
  }
});

test("the order is the same after the server restarts", async (t) => {
  const home = await householdWith(t, "Parent", "Teen", "Grandparent");
  await saved(move(home, home.id("Grandparent"), "earlier"));
  await saved(move(home, home.id("Grandparent"), "earlier"));

  home.restart();

  // A session does not outlast the server, so the administrator signs in again.
  const admin = (await home.post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);
  assert.deepEqual(listed(await profilesPage({ ...home, admin })), ["Grandparent", "Parent", "Teen"]);
  assert.deepEqual(filterNames(await home.monthView()), ["Grandparent", "Parent", "Teen"]);
});

test("each Edit, Move and Delete control has an accessible name that begins with the words it shows and includes its profile's name, and the first has no Move earlier and the last no Move later", async (t) => {
  const home = await householdWith(t, "Parent", "Teen", "Grandparent");
  const page = await profilesPage(home);

  assert.deepEqual(listControls(page), [
    "Edit Parent", "Move later: Parent", "Delete Parent",
    "Edit Teen", "Move earlier: Teen", "Move later: Teen", "Delete Teen",
    "Edit Grandparent", "Move earlier: Grandparent", "Delete Grandparent",
  ]);
  assert.equal(listControlTexts(page).length, 10);
  for (const { name, text } of listControlTexts(page)) assert.ok(name.startsWith(text), `${name} begins with ${text}`);
});

test("a move, a deletion confirmation and a deletion without an administrator session are refused as calendar settings are, and change nothing", async (t) => {
  const home = await assignedHousehold(t);
  const refusal = await (await home.post("/admin/calendar", { visibility: "hidden" }, home.wall)).text();
  const before = await everythingAsItIs(home);

  for (const cookie of ["", home.wall]) {
    for (const response of [
      await move(home, home.id("Teen"), "earlier", cookie),
      await confirmation(home, home.id("Teen"), cookie),
      await confirmDeletion(home, home.id("Teen"), cookie),
    ]) {
      assert.equal(response.status, 403);
      assert.equal(await response.text(), refusal);
    }
  }
  assert.deepEqual(await everythingAsItIs(home), before);
});

test("a move or a deletion while an update holds writes is refused with the words every paused write is refused with, and changes nothing", async (t) => {
  const home = await assignedHousehold(t);
  const before = await everythingAsItIs(home);
  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });

  for (const response of [await move(home, home.id("Teen"), "earlier"), await confirmDeletion(home, home.id("Teen"))]) {
    assert.equal(response.status, 503);
    assert.match(await response.text(), /The household is being updated\. Nothing was changed\./);
  }
  rmSync(join(home.directory, updateHoldFile));
  assert.deepEqual(await everythingAsItIs(home), before);
});

test("a move or a deletion that names a profile the household does not have is answered as missing", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");

  for (const response of [
    await move(home, unknownProfile, "earlier"),
    await confirmation(home, unknownProfile),
    await confirmDeletion(home, unknownProfile),
  ]) {
    assert.equal(response.status, 404);
    assert.match(await response.text(), /<p>That profile is no longer in the household\.<\/p>/);
  }
  assert.deepEqual(listed(await profilesPage(home)), ["Parent", "Teen"]);
});

test("a move that is neither earlier nor later is refused with Invalid move, which leads back to the profiles page, and changes nothing", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");

  const refused = await move(home, home.id("Parent"), "sideways");

  assert.equal(refused.status, 400);
  const page = await refused.text();
  assert.match(page, /<h1>Invalid move<\/h1>/);
  assert.match(page, new RegExp(`<p class="actions"><a href="${profilesPath}">Return to household profiles</a></p>`));
  assert.deepEqual(listed(await profilesPage(home)), ["Parent", "Teen"]);
});

test("the deletion confirmation names the profile and says how many single events, series and changed occurrences it is assigned to", async (t) => {
  const home = await assignedHousehold(t);

  const response = await confirmation(home, home.id("Teen"));

  assert.equal(response.status, 200);
  const page = await response.text();
  assert.match(page, /<title>Delete Teen · OpenSkyframe<\/title>/);
  assert.match(page, /<h1>Delete Teen<\/h1>/);
  assert.deepEqual(assignedSentence(page), ["Teen", "2 single events, 1 series and 2 changed occurrences"]);
  assert.match(page, /<button class="delete-profile" type="submit">Delete Teen<\/button>/);
  assert.match(page, new RegExp(`<a class="cancel" href="${profilesPath}">Cancel</a>`));
  assert.deepEqual(assignedSentence(await (await confirmation(home, home.id("Parent"))).text()),
    ["Parent", "1 single event, 0 series and 1 changed occurrence"]);
});

test("the deletion confirmation of a profile assigned to nothing says it is assigned to none of them", async (t) => {
  const home = await householdWith(t, "Parent", "Teen");

  const page = await (await confirmation(home, home.id("Teen"))).text();

  assert.deepEqual(assignedSentence(page), ["Teen", "0 single events, 0 series and 0 changed occurrences"]);
});

test("Cancel on the deletion confirmation returns to the profiles page, with the profile and its assignments unchanged", async (t) => {
  const home = await assignedHousehold(t);
  const before = await everythingAsItIs(home);
  const page = await (await confirmation(home, home.id("Teen"))).text();
  const cancel = page.match(/<a class="cancel" href="([^"]+)">Cancel<\/a>/)?.[1];
  assert.equal(cancel, profilesPath);

  const returned = await home.send(cancel, home.admin);

  assert.equal(returned.status, 200);
  assert.match(await returned.text(), /<h1>Household profiles<\/h1>/);
  assert.deepEqual(await everythingAsItIs(home), before);
});

test("confirming a deletion removes the profile from the profiles page, the form checkboxes and the filter bar, and keeps every event, series and changed occurrence it was on, shown without it, each at the revision it had", async (t) => {
  const home = await assignedHousehold(t);
  const revisions = {
    dentist: revisionOf((await home.openEditForm("Dentist")).fields),
    concert: revisionOf((await home.openEditForm("Concert")).fields),
    lesson: revisionOf((await home.openSeriesForm()).fields),
  };
  const exceptions = storedExceptions(home.directory);
  const events = storedEvents(home.directory);

  const deleted = await confirmDeletion(home, home.id("Teen"));

  assert.equal(deleted.status, 303);
  assert.equal(deleted.headers.get("location"), profilesPath);
  assert.deepEqual(listed(await profilesPage(home)), ["Parent", "Grandparent"]);
  assert.deepEqual(checkboxes((await home.open(newEvent)).page).map(({ name }) => name), ["Parent", "Grandparent"]);
  const month = await home.monthView();
  assert.deepEqual(filterNames(month), ["Parent", "Grandparent"]);
  assert.doesNotMatch(month, />Teen</);
  // The events' cards in the agenda carry their labels, which a month entry does not (#134).
  const agenda = await home.agendaView();
  assert.doesNotMatch(agenda, />Teen</);
  assert.equal(namesFor(cardOf(agenda, "Dentist")), undefined);
  assert.deepEqual(namesFor(cardOf(agenda, "Concert")), ["Parent"]);
  assert.deepEqual(namesFor(await (await home.send(home.addresses(lesson, "2027-06-17").details, home.wall)).text()), ["Parent"]);
  assert.equal(namesFor(await (await home.send(home.addresses(lesson, "2027-06-10").details, home.wall)).text()), undefined);
  assert.deepEqual(storedEvents(home.directory), events);
  assert.deepEqual(storedExceptions(home.directory), exceptions);
  assert.deepEqual({
    dentist: revisionOf((await home.openEditForm("Dentist")).fields),
    concert: revisionOf((await home.openEditForm("Concert")).fields),
    lesson: revisionOf((await home.openSeriesForm()).fields),
  }, revisions);
});

test("a changed occurrence that differed from its series only by the deleted profile is still shown as differing from the series", async (t) => {
  const home = await assignedHousehold(t);

  await saved(confirmDeletion(home, home.id("Grandparent")));

  const details = await (await home.send(home.addresses(lesson, "2027-06-24").details, home.wall)).text();
  assert.deepEqual(namesFor(details), ["Teen"]);
  assert.ok(details.includes(differs));
  assert.deepEqual(storedExceptions(home.directory).map(({ original_date: date }) => date), ["2027-06-17", "2027-06-24"]);
});

test("a wall display hiding the deleted profile no longer names it in the status line; when it was the only thing hidden, the line and Show everyone are gone", async (t) => {
  const home = await householdWith(t, "Parent", "Teen", "Grandparent");
  for (const fields of [{ hide: home.id("Teen") }, { hide: home.id("Grandparent") }]) {
    assert.equal((await home.post(filterPath, { month: "2027-06", ...fields }, home.wall)).status, 303);
  }
  assert.equal(hiddenLine(await home.monthView()), "Hidden: events for Teen; events for Grandparent.");

  await saved(confirmDeletion(home, home.id("Teen")));
  const month = await home.monthView();
  assert.equal(hiddenLine(month), "Hidden: events for Grandparent.");
  assert.ok(hasShowEveryone(month));

  await saved(confirmDeletion(home, home.id("Grandparent")));
  const unfiltered = await home.monthView();
  assert.equal(hiddenLine(unfiltered), undefined);
  assert.ok(!hasShowEveryone(unfiltered));
  assert.deepEqual(filterNames(unfiltered), ["Parent"]);
});

test("deleting the last profile forgets every wall display's hidden No profile, so a profile added afterwards hides nothing", async (t) => {
  const home = await householdWith(t, "Parent");
  const second = await home.pairWall();
  await saved(home.add({ title: "Bins out" }));
  for (const display of [home.wall, second]) {
    assert.equal((await home.post(filterPath, { month: "2027-06", hide: "none" }, display)).status, 303);
    assert.equal(hiddenLine(await home.monthView("2027-06", display)), "Hidden: events with no profile.");
  }

  await saved(confirmDeletion(home, home.id("Parent")));
  assert.equal((await home.post(profilesPath, { name: "Teen", colour: "rose" }, home.admin)).status, 303);

  for (const display of [home.wall, second]) {
    const month = await home.monthView("2027-06", display);
    assert.equal(hiddenLine(month), undefined);
    assert.ok(!hasShowEveryone(month));
    cardOf(month, "Bins out");
    assert.match(month, /aria-label="Hide events with no profile">No profile<\/button>/);
  }
});

test("a month view rendered before a deletion or a move gets another revision from its next snapshot request, on a display that hides the profile and on one that hides nothing", async (t) => {
  const home = await householdWith(t, "Parent", "Teen", "Grandparent");
  const second = await home.pairWall();
  assert.equal((await home.post(filterPath, { month: "2027-06", hide: home.id("Grandparent") }, home.wall)).status, 303);

  for (const [what, act] of [
    ["moved", () => saved(move(home, home.id("Grandparent"), "earlier"))],
    ["deleted", () => saved(confirmDeletion(home, home.id("Grandparent")))],
  ] as const) {
    const before = [calendarRevision(await home.monthView()), calendarRevision(await home.monthView("2027-06", second))];
    assert.deepEqual([(await snapshot(home)).revision, (await snapshot({ ...home, wall: second })).revision], before, what);
    await act();
    const after = [(await snapshot(home)).revision, (await snapshot({ ...home, wall: second })).revision];
    assert.notEqual(after[0], before[0], what);
    assert.notEqual(after[1], before[1], what);
  }
});

test("an edit form opened before a deletion and posted after it with the deleted profile ticked is refused with the draft kept and the message that a profile was removed; posted again without it, it saves", async (t) => {
  const home = await assignedHousehold(t);
  const { path, fields } = await home.openEditForm("Concert");
  await saved(confirmDeletion(home, home.id("Teen")));

  const refused = await home.post(path, withFields(fields, { title: "Concert in the park" }), home.wall);

  assert.equal(refused.status, 400);
  const page = await refused.text();
  assert.match(errorOf(page), /A profile ticked on this form was removed from the household, so nothing was saved\. The profiles are now: Parent, Grandparent\./);
  assert.match(page, /<input name="title"[^>]* value="Concert in the park">/);
  assert.deepEqual(checkboxes(page).map(({ name }) => name), ["Parent", "Grandparent"]);
  assert.deepEqual(ticked(page), ["Parent"]);
  assert.ok(cardOf(await home.monthView(), "Concert"));

  const again = await home.post(postedBy(page).path, postedBy(page).fields, home.wall);

  assert.equal(again.status, 303);
  assert.deepEqual(namesFor(cardOf(await home.agendaView(), "Concert in the park")), ["Parent"]);
});

test("a series form whose profile is deleted while its password is being checked is refused as one posted with a removed profile, with the draft kept, and the series is as it was", async (t) => {
  // The sign-in's password is checked first, so the series form's check waits its turn: while it waits, Teen is deleted.
  let waiting = () => {};
  const reachedItsWait = new Promise<void>((resolve) => { waiting = resolve; });
  const home = await householdOpenedWith(t, {
    passwordWaitTimer: () => {
      waiting();
      return () => {};
    },
  }, "Parent", "Teen");
  const before = storedEvents(home.directory);
  const { path, fields } = await home.openSeriesForm();

  const signedIn = home.post("/sign-in", { password });
  const answered = home.post(path, withFields(fields, { title: "Cello lesson", profiles: [home.id("Parent"), home.id("Teen")], password }), home.wall);
  await reachedItsWait;
  const deleted = await confirmDeletion(home, home.id("Teen"));
  assert.equal(deleted.status, 303);
  assert.equal((await signedIn).status, 303);

  const refused = await answered;
  assert.equal(refused.status, 400);
  const page = await refused.text();
  assert.match(page, /<h1>Edit entire series<\/h1>/);
  assert.match(errorOf(page), /A profile ticked on this form was removed from the household, so nothing was saved\. The profiles are now: Parent\./);
  assert.match(page, /<input name="title"[^>]* value="Cello lesson">/);
  assert.deepEqual(checkboxes(page).map(({ name }) => name), ["Parent"]);
  assert.deepEqual(ticked(page), ["Parent"]);
  assert.match(page, /<fieldset class="profile-choices" aria-describedby="page-error">/);
  assert.deepEqual(storedEvents(home.directory), before);

  const again = await home.post(postedBy(page).path, withFields(postedBy(page).fields, { password }), home.wall);
  assert.equal(again.status, 303);
  assert.equal(storedEvents(home.directory).find(({ id }) => id === lesson)?.title, "Cello lesson");
});

test("after a deletion, a profile can be added with the deleted profile's name, and it is assigned to nothing", async (t) => {
  const home = await assignedHousehold(t);
  await saved(confirmDeletion(home, home.id("Teen")));

  await saved(home.post(profilesPath, { name: "Teen", colour: "rose" }, home.admin));

  const page = await profilesPage(home);
  assert.deepEqual(listed(page), ["Parent", "Grandparent", "Teen"]);
  const teen = page.match(/profile=([0-9a-f-]+)" aria-label="Edit Teen"/)?.[1];
  assert.ok(teen);
  assert.deepEqual(assignedSentence(await (await confirmation(home, teen)).text()), ["Teen", "0 single events, 0 series and 0 changed occurrences"]);
  const agenda = await home.agendaView();
  assert.equal(namesFor(cardOf(agenda, "Dentist")), undefined);
  assert.deepEqual(namesFor(cardOf(agenda, "Concert")), ["Parent"]);
});

/** A stand-in for a component that may refuse a deletion: the profiles it was asked about, and the reasons it gives now. */
function standInCheck() {
  const asked: string[] = [];
  const reasons = new Map<string, string>();
  return {
    asked,
    reasons,
    check(profile: HouseholdProfile) {
      asked.push(profile.name);
      return reasons.get(profile.name);
    },
  };
}

/** Asserts a deletion refused with the reasons given: the confirmation's reasons, and nothing that confirms. */
function assertRefusedWith(page: string, reasons: string[]) {
  const listedReasons = page.match(/<ul class="refusals"[^>]*>([\s\S]*?)<\/ul>/)?.[1] ?? "";
  assert.deepEqual(Array.from(listedReasons.matchAll(/<li>([^<]*)<\/li>/g), ([, reason]) => reason), reasons);
  assert.doesNotMatch(page, /<button/);
  assert.doesNotMatch(page, new RegExp(`<form method="post" action="${deletePath}"`));
}

test("with a stand-in check that refuses, the confirmation shows the reason and has no control that confirms, and a confirming post is refused with the reason: the profile, its assignments and every wall display's filter are as they were", async (t) => {
  const stand = standInCheck();
  stand.reasons.set("Teen", "Teen has a chore that is not archived.");
  const home = await assignedHousehold(t, { profileDeletionChecks: [stand.check] });
  assert.equal((await home.post(filterPath, { month: "2027-06", hide: home.id("Teen") }, home.wall)).status, 303);
  const before = await everythingAsItIs(home);

  const shown = await confirmation(home, home.id("Teen"));
  assert.equal(shown.status, 200);
  const page = await shown.text();
  assertRefusedWith(page, ["Teen has a chore that is not archived."]);
  assert.deepEqual(assignedSentence(page), ["Teen", "2 single events, 1 series and 2 changed occurrences"]);

  const refused = await confirmDeletion(home, home.id("Teen"));
  assert.equal(refused.status, 409);
  const refusal = await refused.text();
  assert.match(errorOf(refusal), /^Teen was not deleted\.$/);
  assertRefusedWith(refusal, ["Teen has a chore that is not archived."]);
  assert.deepEqual(await everythingAsItIs(home), before);
  assert.equal(hiddenLine(before.month), "Hidden: events for Teen.");
});

test("with a stand-in check that begins to refuse after the confirmation was shown, the confirming post is refused with the reason and changes nothing", async (t) => {
  const stand = standInCheck();
  const home = await assignedHousehold(t, { profileDeletionChecks: [stand.check] });
  const page = await (await confirmation(home, home.id("Teen"))).text();
  assert.match(page, /<button class="delete-profile" type="submit">Delete Teen<\/button>/);
  const before = await everythingAsItIs(home);

  stand.reasons.set("Teen", "Teen was just given a chore.");
  const refused = await confirmDeletion(home, home.id("Teen"));

  assert.equal(refused.status, 409);
  assertRefusedWith(await refused.text(), ["Teen was just given a chore."]);
  assert.deepEqual(await everythingAsItIs(home), before);
});

test("with two stand-in checks that both refuse, both reasons are shown; with a check that does not refuse, the deletion proceeds", async (t) => {
  const first = standInCheck();
  const second = standInCheck();
  const passing = standInCheck();
  first.reasons.set("Teen", "Teen has a chore that is not archived.");
  second.reasons.set("Teen", "Teen is on the meal plan.");
  const home = await assignedHousehold(t, { profileDeletionChecks: [first.check, second.check, passing.check] });

  assertRefusedWith(await (await confirmation(home, home.id("Teen"))).text(), ["Teen has a chore that is not archived.", "Teen is on the meal plan."]);
  const refused = await confirmDeletion(home, home.id("Teen"));
  assert.equal(refused.status, 409);
  assertRefusedWith(await refused.text(), ["Teen has a chore that is not archived.", "Teen is on the meal plan."]);

  first.reasons.clear();
  second.reasons.clear();
  await saved(confirmDeletion(home, home.id("Teen")));
  assert.deepEqual(listed(await profilesPage(home)), ["Parent", "Grandparent"]);
});

test("a stand-in check is asked about the profile being deleted and no other, and a profile it does not refuse can be deleted while it refuses another", async (t) => {
  const stand = standInCheck();
  stand.reasons.set("Teen", "Teen has a chore that is not archived.");
  const home = await assignedHousehold(t, { profileDeletionChecks: [stand.check] });

  await confirmation(home, home.id("Grandparent"));
  await saved(confirmDeletion(home, home.id("Grandparent")));

  assert.ok(stand.asked.length > 0);
  assert.deepEqual([...new Set(stand.asked)], ["Grandparent"]);
  assert.deepEqual(listed(await profilesPage(home)), ["Parent", "Teen"]);
  assert.equal((await confirmDeletion(home, home.id("Teen"))).status, 409);
  assert.deepEqual([...new Set(stand.asked)], ["Grandparent", "Teen"]);
});
