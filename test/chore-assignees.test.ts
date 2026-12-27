// Chores assigned to household profiles (#161): the chore form's assignment, the chores page grouped by assignee and
// filtered to one profile, the deletion of a household profile refused while a chore that is not archived is assigned
// to it, and the profile's name kept as text on what is left of its chores once it is deleted.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mock, test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { prepareChores } from "../src/chores.ts";
import { householdMigrations, migrateHouseholdDatabase } from "../src/household-migrations.ts";
import { recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

const chores = "/wall/chores";
const completion = "/wall/chores/completion";
const definitionsPage = "/admin/chores";
// Thursday, June 10, 2027, at noon in America/Chicago.
const thursdayNoon = Date.UTC(2027, 5, 10, 17);
const day = 24 * 60 * 60 * 1000;

/**
 * A claimed household in America/Chicago with one paired wall display and the household profiles named, added in
 * that order, on a clock the test moves. The names are chosen so that their order is not the order of the alphabet.
 */
async function profiledHousehold(t: TestContext, ...names: string[]) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const clock = { now: thursdayNoon };
  const open = () => openAdministration({ directory, origin, passwordCost: 1024, now: () => clock.now });
  let app = open();
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | [string, string][], cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const signIn = async () => {
    const session = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(session);
    return session;
  };
  let admin = await signIn();
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(wall);
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.ok(code);
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
  for (const [index, name] of names.entries()) {
    assert.equal((await post("/admin/profiles", { name, colour: ["teal", "rose", "moss"][index % 3] }, admin)).status, 303, name);
  }
  const profileIds = Object.fromEntries(withDatabase(directory, (database) =>
    database.prepare("SELECT name, id FROM household_profiles").all().map(({ name, id }) => [String(name), String(id)])));
  /** The identity of the profile with the name given, as it was added. */
  const id = (name: string) => {
    assert.ok(profileIds[name], name);
    return profileIds[name];
  };

  return {
    directory, wall, clock, send, post, id,
    get admin() { return admin; },
    /** Moves the clock on by whole days, and signs the administrator in again, as after the session ran out. */
    async nextDays(count = 1) {
      clock.now += count * day;
      admin = await signIn();
    },
    /** Adds a daily chore assigned to the profile named, or to the household, and gives its identity. */
    async create(title: string, assignee?: string) {
      const created = await post(definitionsPage, {
        title, notes: "", schedule: "daily", assignee: assignee === undefined ? "household" : id(assignee),
      }, admin);
      assert.equal(created.status, 303, title);
      return withDatabase(directory, (database) => String(database.prepare("SELECT id FROM chore_definitions WHERE title = ? ORDER BY rowid DESC").get(title)?.id));
    },
    /** Posts the edit form of a chore, as opened now, with its assignment changed to the profile named or the household. */
    async reassign(chore: string, assignee?: string) {
      const form = await (await send(`/admin/chores/edit?chore=${chore}`, admin)).text();
      const revision = form.match(/name="revision" value="([^"]+)"/)?.[1] ?? "";
      const title = form.match(/<input name="title"[^>]* value="([^"]*)"/)?.[1] ?? "";
      const edited = await post("/admin/chores/edit", {
        chore, revision, title, notes: "", schedule: "daily", assignee: assignee === undefined ? "household" : id(assignee),
      }, admin);
      assert.equal(edited.status, 303, `reassign ${title}`);
    },
    async archive(chore: string) {
      assert.equal((await post("/admin/chores/archive", { chore }, admin)).status, 303);
    },
    page: async (path = chores) => (await send(path, wall)).text(),
    complete: (chore: string, date: string, path = completion) => post(path, { chore, date, state: "completed" }, wall),
    deletionConfirmation: async (name: string) => (await send(`/admin/profiles/delete?profile=${id(name)}`, admin)).text(),
    deleteProfile: (name: string) => post("/admin/profiles/delete", { profile: id(name) }, admin),
    rename: (name: string, to: string) => post("/admin/profiles/edit", { profile: id(name), name: to, colour: "teal" }, admin),
    restart() {
      app.close();
      app = open();
    },
  };
}

interface ShownOccurrence {
  title: string;
  assignee: string;
  state: string;
  control: string;
}

function occurrencesIn(list: string): ShownOccurrence[] {
  return Array.from(list.matchAll(/<li class="chore-occurrence[^"]*">([\s\S]*?)<\/li>/g), ([, item]) => ({
    title: item.match(/<p class="chore-title">([^<]*)<\/p>/)?.[1] ?? "",
    assignee: item.match(/<p class="chore-assignee">([^<]*)<\/p>/)?.[1] ?? "",
    state: item.match(/<p class="chore-state">([\s\S]*?)<\/p>/)?.[1].replace(/<[^>]+>/g, "") ?? "",
    control: item.match(/<button type="submit"[^>]* aria-label="([^"]+)">/)?.[1] ?? "",
  }));
}

/** The groups of a section of the chores page, today's or the overdue one: each heading, and the occurrences listed under it. */
function groupsIn(page: string, section: "today" | "overdue") {
  const shown = page.match(new RegExp(`<section class="chores"[^>]* aria-labelledby="chores-${section}">([\\s\\S]*?)</section>`))?.[1] ?? "";
  return Array.from(shown.matchAll(/<h3 id="([^"]+)">([^<]*)<\/h3>\s*<ul class="chore-occurrences" aria-labelledby="([^"]+)">([\s\S]*?)<\/ul>/g),
    ([, heading, name, labelledBy, list]) => {
      assert.equal(labelledBy, heading, `Expected the list under ${name} to be labelled by its heading`);
      return { heading: name, occurrences: occurrencesIn(list) };
    });
}

/** The headings of today's section of the chores page, each with the titles of the occurrences under it. */
function todayByAssignee(page: string) {
  return groupsIn(page, "today").map(({ heading, occurrences }) => [heading, occurrences.map(({ title }) => title)]);
}

/** The chores page's profile filter: the names it offers, the one it says is shown, and its way back to everyone. */
function filterOf(page: string) {
  const filter = page.match(/<nav class="chore-filter" aria-label="Chores of one profile">([\s\S]*?)<\/nav>/)?.[1];
  if (filter === undefined) return undefined;
  const links = Array.from(filter.matchAll(/<a href="([^"]+)"([^>]*)>([^<]*)<\/a>/g), ([, href, attributes, text]) => ({
    href: href.replaceAll("&amp;", "&"), text, current: attributes.includes('aria-current="true"'), name: attributes.match(/aria-label="([^"]+)"/)?.[1] ?? text,
  }));
  return {
    offered: links.filter(({ text }) => text !== "Show everyone").map(({ text }) => text),
    links,
    status: page.match(/<p class="chore-filter-status">([^<]*)<\/p>/)?.[1],
    everyone: links.find(({ text }) => text === "Show everyone")?.href,
  };
}

/** The assignment control of a chore form: each option's value and words, and the one chosen. */
function assignmentChoices(page: string) {
  const select = page.match(/<select name="assignee"[^>]*>([\s\S]*?)<\/select>/)?.[1];
  assert.ok(select, "Expected the chore form to offer an assignment");
  return Array.from(select.matchAll(/<option value="([^"]*)"( selected)?>([^<]*)<\/option>/g), ([, value, selected, words]) => ({
    value, words, ...(selected ? { selected: true } : {}),
  }));
}

/** The current and the archived chore definitions as the chores page of administration lists them: title and assignment. */
function listedAssignments(page: string, heading: "chores-current" | "chores-archived") {
  const list = page.match(new RegExp(`<ul class="chore-definitions" aria-labelledby="${heading}">([\\s\\S]*?)</ul>`))?.[1] ?? "";
  return Array.from(list.matchAll(/<li>([\s\S]*?)<\/li>/g), ([, item]) => [
    item.match(/<span class="chore-title">([^<]*)<\/span>/)?.[1], item.match(/<span class="chore-assignment">([^<]*)<\/span>/)?.[1],
  ]);
}

function errorOf(page: string) {
  return page.match(/<p class="error" role="alert"[^>]*>([^<]*)<\/p>/)?.[1];
}

function refusalsOf(page: string) {
  const listed = page.match(/<ul class="refusals"[^>]*>([\s\S]*?)<\/ul>/)?.[1] ?? "";
  return Array.from(listed.matchAll(/<li>([^<]*)<\/li>/g), ([, reason]) => reason);
}

function profilesListed(page: string) {
  return Array.from(page.matchAll(/aria-label="Edit ([^"]+)">Edit<\/a>/g), ([, name]) => name);
}

/** The assignee each stored occurrence of a chore holds: the profile it refers to, and the name kept as text. */
function storedAssignees(directory: string, title: string) {
  return withDatabase(directory, (database) => database.prepare(`
    SELECT occurrence.due_date, occurrence.profile_id, occurrence.deleted_profile_name
    FROM chore_occurrences AS occurrence JOIN chore_definitions AS definition ON definition.id = occurrence.definition_id
    WHERE definition.title = ? ORDER BY occurrence.due_date
  `).all(title).map((row) => ({ ...row })));
}

test("the chore form lists every household profile and Household; a chore saved with a profile shows that profile's name as its assignment in the definition list; a post naming a profile that does not exist is refused", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");

  const form = await (await home.send(definitionsPage, home.admin)).text();
  assert.deepEqual(assignmentChoices(form), [
    { value: "household", words: "Household", selected: true }, { value: home.id("Sam"), words: "Sam" }, { value: home.id("Alex"), words: "Alex" },
  ]);

  await home.create("Feed the cat", "Alex");
  await home.create("Water the plants");
  assert.deepEqual(listedAssignments(await (await home.send(definitionsPage, home.admin)).text(), "chores-current"), [
    ["Feed the cat", "Alex"], ["Water the plants", "Household"],
  ]);

  const refused = await home.post(definitionsPage, { title: "Take the bins out", notes: "", schedule: "daily", assignee: "00000000-0000-4000-8000-000000000000" }, home.admin);
  assert.equal(refused.status, 400);
  const page = await refused.text();
  assert.equal(errorOf(page), "Choose a household profile or the household.");
  assert.match(page, /<input name="title"[^>]* value="Take the bins out"/);
  assert.match(page, /<select name="assignee"[^>]* aria-invalid="true"/);
  assert.equal(withDatabase(home.directory, (database) => database.prepare("SELECT COUNT(*) AS count FROM chore_definitions").get()?.count), 2);
});

test("the edit form offers the same assignment with the chore's own chosen, and an edit naming a profile that does not exist is refused and stores nothing", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");
  const chore = await home.create("Feed the cat", "Alex");

  const form = await (await home.send(`/admin/chores/edit?chore=${chore}`, home.admin)).text();
  assert.deepEqual(assignmentChoices(form), [{ value: "household", words: "Household" }, { value: home.id("Sam"), words: "Sam" }, { value: home.id("Alex"), words: "Alex", selected: true }]);

  const revision = form.match(/name="revision" value="([^"]+)"/)?.[1] ?? "";
  const refused = await home.post("/admin/chores/edit", { chore, revision, title: "Feed the cat", notes: "", schedule: "daily", assignee: "not-a-profile" }, home.admin);
  assert.equal(refused.status, 400);
  assert.equal(errorOf(await refused.text()), "Choose a household profile or the household.");
  assert.deepEqual(listedAssignments(await (await home.send(definitionsPage, home.admin)).text(), "chores-current"), [["Feed the cat", "Alex"]]);
});

test("the chores page shows occurrences under a heading for each assignee, in the order profiles are listed, with shared chores under a heading for the household; each names its assignee in words", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");
  await home.create("Water the plants");
  await home.create("Feed the cat", "Alex");
  await home.create("Take the bins out", "Sam");
  await home.create("Make the bed", "Sam");

  const page = await home.page();
  assert.deepEqual(todayByAssignee(page), [
    ["Sam", ["Make the bed", "Take the bins out"]], ["Alex", ["Feed the cat"]], ["Household", ["Water the plants"]],
  ]);
  assert.deepEqual(groupsIn(page, "today").flatMap(({ occurrences }) => occurrences.map(({ assignee }) => assignee)), ["Sam", "Sam", "Alex", "Household"]);

  // Alex moved earlier: the headings follow the order profiles are listed in.
  assert.equal((await home.post("/admin/profiles/move", { profile: home.id("Alex"), direction: "earlier" }, home.admin)).status, 303);
  assert.deepEqual(todayByAssignee(await home.page()).map(([heading]) => heading), ["Alex", "Sam", "Household"]);
});

test("overdue occurrences are grouped by assignee under the overdue heading as today's are under today's", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");
  await home.create("Water the plants");
  await home.create("Feed the cat", "Alex");
  await home.create("Take the bins out", "Sam");
  await home.nextDays();

  assert.deepEqual(groupsIn(await home.page(), "overdue").map(({ heading, occurrences }) => [heading, occurrences.map(({ title, state }) => [title, state])]), [
    ["Sam", [["Take the bins out", "Overdue"]]], ["Alex", [["Feed the cat", "Overdue"]]], ["Household", [["Water the plants", "Overdue"]]],
  ]);
});

test("the chores page requested with a profile filter shows only that profile's occurrences, says which profile is shown, and offers a way back to everyone; a completion post from the filtered page returns to the filtered page", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");
  await home.create("Water the plants");
  const alexs = await home.create("Feed the cat", "Alex");
  await home.create("Take the bins out", "Sam");

  const everyone = await home.page();
  const offered = filterOf(everyone);
  assert.ok(offered);
  assert.deepEqual(offered.offered, ["Sam", "Alex"]);
  assert.equal(offered.status, undefined);
  assert.equal(offered.everyone, undefined);
  const alexAddress = offered.links.find(({ text }) => text === "Alex")?.href ?? "";
  assert.equal(alexAddress, `${chores}?profile=${home.id("Alex")}`);

  const filtered = await home.page(alexAddress);
  assert.deepEqual(todayByAssignee(filtered), [["Alex", ["Feed the cat"]]]);
  const filter = filterOf(filtered);
  assert.equal(filter?.status, "Showing the chores of Alex.");
  assert.deepEqual(filter?.links.filter(({ current }) => current).map(({ text }) => text), ["Alex"]);
  assert.equal(filter?.everyone, chores);
  assert.deepEqual(todayByAssignee(await home.page(filter?.everyone)).map(([heading]) => heading), ["Sam", "Alex", "Household"]);

  const action = filtered.match(/<form method="post" action="([^"]+)"/)?.[1].replaceAll("&amp;", "&") ?? "";
  assert.equal(action, `${completion}?profile=${home.id("Alex")}`);
  const completed = await home.complete(alexs, "2027-06-10", action);
  assert.equal(completed.status, 303);
  assert.equal(completed.headers.get("location"), alexAddress);
  assert.match(groupsIn(await home.page(alexAddress), "today")[0].occurrences[0].state, /^Completed at /);
});

test("the profile filter keeps the calendar view the chores page carries, and leads back to everyone with it", async (t) => {
  const home = await profiledHousehold(t, "Sam");
  await home.create("Take the bins out", "Sam");
  const weekQuery = "view=week&date=2027-06-10";

  const filter = filterOf(await home.page(`${chores}?${weekQuery}`));
  const samAddress = filter?.links.find(({ text }) => text === "Sam")?.href ?? "";
  assert.equal(samAddress, `${chores}?profile=${home.id("Sam")}&${weekQuery}`);
  const filtered = await home.page(samAddress);
  assert.equal(filterOf(filtered)?.everyone, `${chores}?${weekQuery}`);
  const action = filtered.match(/<form method="post" action="([^"]+)"/)?.[1].replaceAll("&amp;", "&");
  assert.equal(action, `${completion}?profile=${home.id("Sam")}&${weekQuery}`);
});

test("a household without profiles is offered no profile filter on its chores page", async (t) => {
  const home = await profiledHousehold(t);
  await home.create("Water the plants");

  const page = await home.page();
  assert.equal(filterOf(page), undefined);
  assert.deepEqual(todayByAssignee(page), [["Household", ["Water the plants"]]]);
});

test("the accessible name of each completion control contains the chore's title and the assignee's name, so two chores of the same title for two profiles have distinct names", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");
  await home.create("Make the bed", "Sam");
  await home.create("Make the bed", "Alex");
  await home.create("Make the bed");

  const controls = groupsIn(await home.page(), "today").flatMap(({ occurrences }) => occurrences.map(({ control }) => control));
  assert.deepEqual(controls, ["Complete Make the bed, Sam", "Complete Make the bed, Alex", "Complete Make the bed, Household"]);
  assert.equal(new Set(controls).size, 3);
  const names = filterOf(await home.page())?.links.map(({ name }) => name);
  assert.deepEqual(names, ["Show the chores of Sam", "Show the chores of Alex"]);
});

test("two definitions of the same title assigned to two profiles are completed independently: completing one leaves the other open", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");
  const sams = await home.create("Make the bed", "Sam");
  await home.create("Make the bed", "Alex");

  assert.equal((await home.complete(sams, "2027-06-10")).status, 303);

  assert.deepEqual(groupsIn(await home.page(), "today").map(({ heading, occurrences }) => [heading, occurrences.map(({ state }) => state)]), [
    ["Sam", ["Completed at 12:00 PM"]], ["Alex", ["Due today"]],
  ]);
});

test("each occurrence keeps the assignee it had on its date: a chore reassigned today keeps today's occurrence under its old assignee, and tomorrow's is under the new one", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");
  const chore = await home.create("Feed the cat", "Sam");

  await home.reassign(chore, "Alex");
  assert.deepEqual(todayByAssignee(await home.page()), [["Sam", ["Feed the cat"]]]);
  assert.deepEqual(listedAssignments(await (await home.send(definitionsPage, home.admin)).text(), "chores-current"), [["Feed the cat", "Alex"]]);

  await home.nextDays();
  const page = await home.page();
  assert.deepEqual(todayByAssignee(page), [["Alex", ["Feed the cat"]]]);
  assert.deepEqual(groupsIn(page, "overdue").map(({ heading }) => heading), ["Sam"]);
});

test("after a profile is renamed, today's and earlier occurrences show the new name", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");
  await home.create("Feed the cat", "Sam");
  await home.nextDays();
  assert.equal((await home.rename("Sam", "Samantha")).status, 303);

  const page = await home.page();
  assert.deepEqual(groupsIn(page, "today").map(({ heading, occurrences }) => [heading, occurrences.map(({ assignee, control }) => [assignee, control])]), [
    ["Samantha", [["Samantha", "Complete Feed the cat, Samantha"]]],
  ]);
  assert.deepEqual(groupsIn(page, "overdue").map(({ heading, occurrences }) => [heading, occurrences.map(({ assignee }) => assignee)]), [
    ["Samantha", ["Samantha"]],
  ]);
  assert.deepEqual(filterOf(page)?.offered, ["Samantha", "Alex"]);
});

test("the chore module, asked about a profile, answers with its unarchived definitions, and with none for a profile whose only definitions are archived or that has none", () => {
  const database = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  migrateHouseholdDatabase(database, householdMigrations);
  database.exec(`
    INSERT INTO household_profiles (id, name, colour, position) VALUES ('sam', 'Sam', 'teal', 1), ('alex', 'Alex', 'rose', 2), ('kim', 'Kim', 'moss', 3);
  `);
  const module = prepareChores(database);
  const inTransaction = <Result>(operation: () => Result) => {
    database.exec("BEGIN IMMEDIATE");
    try {
      return operation();
    } finally {
      database.exec("COMMIT");
    }
  };
  const create = (title: string, assignee: string) => {
    const created = inTransaction(() => module.create({ title, notes: "", schedule: "daily", date: "", weekdays: [], assignee }, "2027-06-10", ["sam", "alex", "kim"]));
    assert.equal(created.status, "created", title);
    return created.status === "created" ? created.id : "";
  };
  create("Take the bins out", "sam");
  create("Make the bed", "sam");
  const archived = create("Feed the cat", "alex");
  inTransaction(() => module.archive(archived, "2027-06-10"));
  create("Water the plants", "household");

  const assigned = (profile: string) => inTransaction(() => module.assignedTo(profile)).map(({ title }) => title);
  assert.deepEqual(assigned("sam"), ["Make the bed", "Take the bins out"]);
  assert.deepEqual(assigned("alex"), []);
  assert.deepEqual(assigned("kim"), []);
  assert.throws(() => module.assignedTo("sam"), /inside a transaction/);
  database.close();
});

test("deleting a household profile while an unarchived chore definition is assigned to it deletes nothing; the administrator is shown a reason that names each such chore, and the profile and its chores are as they were on the pages read next", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");
  await home.create("Take the bins out", "Sam");
  await home.create("Make the bed", "Sam");
  await home.create("Feed the cat", "Alex");
  const reason = "Sam has chores that are not archived: Make the bed and Take the bins out. Reassign or archive them first.";

  const confirmation = await home.deletionConfirmation("Sam");
  assert.deepEqual(refusalsOf(confirmation), [reason]);
  assert.doesNotMatch(confirmation, /<button/);

  const refused = await home.deleteProfile("Sam");
  assert.equal(refused.status, 409);
  const page = await refused.text();
  assert.equal(errorOf(page), "Sam was not deleted.");
  assert.deepEqual(refusalsOf(page), [reason]);

  assert.deepEqual(profilesListed(await (await home.send("/admin/profiles", home.admin)).text()), ["Sam", "Alex"]);
  assert.deepEqual(listedAssignments(await (await home.send(definitionsPage, home.admin)).text(), "chores-current"), [
    ["Feed the cat", "Alex"], ["Make the bed", "Sam"], ["Take the bins out", "Sam"],
  ]);
  assert.deepEqual(todayByAssignee(await home.page()), [["Sam", ["Make the bed", "Take the bins out"]], ["Alex", ["Feed the cat"]]]);
  // One chore in the way is named alone.
  assert.deepEqual(refusalsOf(await home.deletionConfirmation("Alex")), ["Alex has a chore that is not archived: Feed the cat. Reassign or archive it first."]);
});

test("after the chore is reassigned to another profile or to the household, deleting the profile succeeds; a profile with no chore definition is deleted as before this ticket", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex", "Kim");
  const bins = await home.create("Take the bins out", "Sam");
  const bed = await home.create("Make the bed", "Sam");

  await home.reassign(bins, "Alex");
  assert.deepEqual(refusalsOf(await home.deletionConfirmation("Sam")), ["Sam has a chore that is not archived: Make the bed. Reassign or archive it first."]);
  await home.reassign(bed);
  assert.deepEqual(refusalsOf(await home.deletionConfirmation("Sam")), []);
  const deleted = await home.deleteProfile("Sam");
  assert.equal(deleted.status, 303);
  assert.equal(deleted.headers.get("location"), "/admin/profiles");

  assert.equal((await home.deleteProfile("Kim")).status, 303);
  assert.deepEqual(profilesListed(await (await home.send("/admin/profiles", home.admin)).text()), ["Alex"]);
  assert.deepEqual(listedAssignments(await (await home.send(definitionsPage, home.admin)).text(), "chores-current"), [
    ["Make the bed", "Household"], ["Take the bins out", "Alex"],
  ]);
});

test("after a profile whose only definitions are archived is deleted, each of its occurrences still carries the profile's name as text: one still shown on the chores page appears under a heading with that name, marked as a deleted profile, after the listed profiles, and the stored occurrences name it", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");
  const sams = await home.create("Feed the cat", "Sam");
  await home.create("Water the plants");
  await home.create("Make the bed", "Alex");
  await home.nextDays();
  await home.archive(sams);

  // The profile whose last unarchived chore has just been archived can be deleted (#163).
  assert.equal((await home.deleteProfile("Sam")).status, 303);

  const page = await home.page();
  assert.deepEqual(todayByAssignee(page), [["Alex", ["Make the bed"]], ["Household", ["Water the plants"]], ["Sam (deleted profile)", ["Feed the cat"]]]);
  assert.deepEqual(groupsIn(page, "overdue").map(({ heading, occurrences }) => [heading, occurrences.map(({ title, control }) => [title, control])]), [
    ["Alex", [["Make the bed", "Complete Make the bed, Alex, due Thursday, June 10, 2027"]]],
    ["Household", [["Water the plants", "Complete Water the plants, Household, due Thursday, June 10, 2027"]]],
    ["Sam (deleted profile)", [["Feed the cat", "Complete Feed the cat, Sam, due Thursday, June 10, 2027"]]],
  ]);
  assert.deepEqual(storedAssignees(home.directory, "Feed the cat"), [
    { due_date: "2027-06-10", profile_id: null, deleted_profile_name: "Sam" }, { due_date: "2027-06-11", profile_id: null, deleted_profile_name: "Sam" },
  ]);
  // The archived list shows the chore's assignment as the profile's name, kept as text (#163), and chore history
  // keeps it on each occurrence.
  assert.deepEqual(listedAssignments(await (await home.send(definitionsPage, home.admin)).text(), "chores-archived"), [["Feed the cat", "Sam"]]);
  const history = await (await home.send(`/admin/chores/history?month=2027-06&chore=${sams}`, home.admin)).text();
  assert.deepEqual(Array.from(history.matchAll(/<span class="chore-assignment">([^<]*)<\/span>/g), ([, name]) => name), ["Sam", "Sam"]);
  // The occurrence keeps the name across a restart, and stays completable.
  home.restart();
  assert.equal((await home.complete(sams, "2027-06-11")).status, 303);
  assert.deepEqual(todayByAssignee(await home.page()).at(-1), ["Sam (deleted profile)", ["Feed the cat"]]);
});

test("a rename before the deletion is what is kept: the text is the name the profile had when it was deleted", async (t) => {
  const home = await profiledHousehold(t, "Sam");
  const chore = await home.create("Feed the cat", "Sam");
  await home.archive(chore);
  assert.equal((await home.rename("Sam", "Samantha")).status, 303);

  assert.equal((await home.deleteProfile("Sam")).status, 303);

  assert.deepEqual(todayByAssignee(await home.page()), [["Samantha (deleted profile)", ["Feed the cat"]]]);
  assert.deepEqual(storedAssignees(home.directory, "Feed the cat"), [{ due_date: "2027-06-10", profile_id: null, deleted_profile_name: "Samantha" }]);
  assert.deepEqual(listedAssignments(await (await home.send(definitionsPage, home.admin)).text(), "chores-archived"), [["Feed the cat", "Samantha"]]);
});

test("a profile added with the name of a deleted one gets its own heading, which the deleted profile's heading cannot be confused with", async (t) => {
  const home = await profiledHousehold(t, "Sam");
  const chore = await home.create("Feed the cat", "Sam");
  await home.archive(chore);
  assert.equal((await home.deleteProfile("Sam")).status, 303);
  assert.equal((await home.post("/admin/profiles", { name: "Sam", colour: "rose" }, home.admin)).status, 303);
  const newSam = withDatabase(home.directory, (database) => String(database.prepare("SELECT id FROM household_profiles WHERE name = 'Sam'").get()?.id));
  assert.equal((await home.post(definitionsPage, { title: "Make the bed", notes: "", schedule: "daily", assignee: newSam }, home.admin)).status, 303);

  assert.deepEqual(todayByAssignee(await home.page()), [["Sam", ["Make the bed"]], ["Sam (deleted profile)", ["Feed the cat"]]]);
  // The filter offers only the live profile, and shows its chores alone.
  assert.deepEqual(filterOf(await home.page())?.offered, ["Sam"]);
  assert.deepEqual(todayByAssignee(await home.page(`${chores}?profile=${newSam}`)), [["Sam", ["Make the bed"]]]);
});

test("the chore form and the profile filter no longer offer a deleted profile", async (t) => {
  const home = await profiledHousehold(t, "Sam", "Alex");
  await home.create("Make the bed", "Alex");
  assert.equal((await home.deleteProfile("Sam")).status, 303);

  assert.deepEqual(assignmentChoices(await (await home.send(definitionsPage, home.admin)).text()).map(({ words }) => words), ["Household", "Alex"]);
  assert.deepEqual(filterOf(await home.page())?.offered, ["Alex"]);
});

test("a database from before chore assignees, at schema version 24, is brought forward at start with every chore and occurrence it held unchanged, each of them assigned to the household", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 5, 10, 17) });
  t.after(() => mock.timers.reset());
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-24"));
  const rows = (table: string, columns: string) => withDatabase(directory, (database) =>
    database.prepare(`SELECT ${columns} FROM ${table} ORDER BY 1, 2`).all().map((row) => ({ ...row })));
  const definitionColumns = "id, title, notes, first_date, caught_up_to, revision, schedule, weekdays, archived_on";
  const occurrenceColumns = "definition_id, due_date, completed_at, skipped_at";
  const held = { definitions: rows("chore_definitions", definitionColumns), occurrences: rows("chore_occurrences", occurrenceColumns) };
  assert.equal(held.definitions.length, 3);
  assert.equal(held.occurrences.length, 4);

  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  assert.deepEqual({ definitions: rows("chore_definitions", definitionColumns), occurrences: rows("chore_occurrences", occurrenceColumns) }, held);
  for (const table of ["chore_definitions", "chore_occurrences"]) {
    assert.deepEqual(rows(table, "profile_id, deleted_profile_name").filter(({ profile_id, deleted_profile_name }) => profile_id !== null || deleted_profile_name !== null), [], table);
  }
  const page = await (await app.handle(new Request(origin + chores, { headers: { Cookie: recordedWall } }))).text();
  assert.deepEqual(groupsIn(page, "today").map(({ heading }) => heading), ["Household"]);
  assert.ok(groupsIn(page, "today")[0].occurrences.every(({ assignee }) => assignee === "Household"));
});
