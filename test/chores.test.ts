import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mock, test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { calendarDateFormat } from "../src/calendar-date.ts";
import { prepareChores, type ChoreDraft, type HouseholdToday } from "../src/chores.ts";
import { householdMigrations, migrateHouseholdDatabase } from "../src/household-migrations.ts";
import { escapeHtml } from "../src/page-shell.ts";
import { updateHoldFile } from "../src/updates.ts";
import { databaseDump, recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { linksOf, origin, password } from "./series-fixture.ts";
import { disconnectedPageReturnView } from "../src/browser/wall-addresses.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";

const chores = "/wall/chores";
const completion = "/wall/chores/completion";
const definitionsPage = "/admin/chores";
const archivePage = "/admin/chores/archive";
const editPage = "/admin/chores/edit";
// Thursday, June 10, 2027, at noon in America/Chicago.
const thursdayNoon = Date.UTC(2027, 5, 10, 17);
const hour = 60 * 60 * 1000;
const day = 24 * hour;

/** A claimed household in America/Chicago with one paired wall display and no chores, on a clock the test moves. */
async function choresHousehold(t: TestContext, { now = thursdayNoon } = {}) {
  // The chore module makes no outbound request: every request test here runs with no network to use, and fails if
  // anything asks for it.
  const fetchCalls = t.mock.method(globalThis, "fetch", () => {
    throw new Error("Chores make no outbound request.");
  });
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const clock = { now };
  const open = () => openAdministration({ directory, origin, passwordCost: 1024, now: () => clock.now });
  let app = open();
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
    assert.equal(fetchCalls.mock.callCount(), 0, "Expected no outbound request");
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | [string, string][], cookie = "") => app.handle(new Request(origin + path, {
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

  /** Signs the administrator in again, as after the session ran out, and gives the new session. */
  async function signIn() {
    const session = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(session);
    return session;
  }

  /**
   * Adds a chore definition as the administrator, scheduled every day unless a schedule is given, and gives its
   * identity. The administrator signs in again for it when the clock has moved on since the household was claimed.
   */
  async function create(title: string, notes = "", schedule: [string, string][] = [["schedule", "daily"]]) {
    const created = await post(definitionsPage, [["title", title], ["notes", notes], ...schedule], clock.now === now ? admin : await signIn());
    assert.equal(created.status, 303, title);
    return withDatabase(directory, (database) => String(database.prepare("SELECT id FROM chore_definitions WHERE title = ?").get(title.trim())?.id));
  }

  return {
    directory, admin, wall, clock, send, post, create, signIn,
    page: async (path = chores) => (await send(path, wall)).text(),
    complete: (chore: string, date: string, state = "completed") => post(completion, { chore, date, state }, wall),
    restart() {
      app.close();
      app = open();
    },
    /** Closes the application, as a server that stopped running. */
    close() {
      app.close();
    },
    /** Opens the application again on the same data directory. */
    reopen() {
      app = open();
    },
  };
}

interface ShownOccurrence {
  title: string;
  assignee: string;
  due?: string;
  state: string;
  completedAt?: string;
  control: string;
  fields: Record<string, string>;
}

/** Each occurrence a section of the chores page lists, with its state and its one control. */
function occurrencesIn(section: string) {
  return Array.from(section.matchAll(/<li class="chore-occurrence[^"]*">([\s\S]*?)<\/li>/g), ([, item]): ShownOccurrence => {
    const fields = Object.fromEntries(Array.from(item.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g), ([, name, value]) => [name, value]));
    const completedAt = item.match(/<p class="chore-state">Completed at <time datetime="[^"]+">([^<]+)<\/time><\/p>/)?.[1];
    const due = item.match(/<p class="chore-due">([\s\S]*?)<\/p>/)?.[1].replace(/<[^>]+>/g, "");
    return {
      title: item.match(/<p class="chore-title">([^<]*)<\/p>/)?.[1] ?? "",
      assignee: item.match(/<p class="chore-assignee">([^<]*)<\/p>/)?.[1] ?? "",
      ...(due ? { due } : {}),
      state: item.match(/<p class="chore-state">([\s\S]*?)<\/p>/)?.[1].replace(/<[^>]+>/g, "") ?? "",
      ...(completedAt ? { completedAt } : {}),
      control: item.match(/<button type="submit"[^>]* aria-label="([^"]+)">/)?.[1] ?? "",
      fields,
    };
  });
}

/**
 * The chores page as it is read: the heading for today and today's occurrences, whether it says there are no
 * chores today, its message, and the overdue occurrences under their own heading, oldest first.
 */
function choresShown(page: string) {
  const section = page.match(/<section class="chores"[^>]* aria-labelledby="chores-today">([\s\S]*?)<\/section>/)?.[1];
  assert.ok(section, "Expected the chores section");
  const heading = section.match(/<h2 id="chores-today">([\s\S]*?)<\/h2>/)?.[1].replace(/<[^>]+>/g, "");
  const overdueSection = page.match(/<section class="chores" aria-labelledby="chores-overdue">([\s\S]*?)<\/section>/)?.[1];
  const overdueHeading = overdueSection?.match(/<h2 id="chores-overdue">([^<]*)<\/h2>/)?.[1];
  assert.equal(overdueHeading, overdueSection === undefined ? undefined : "Overdue");
  return {
    heading, occurrences: occurrencesIn(section), overdue: occurrencesIn(overdueSection ?? ""),
    empty: section.includes("<p>There are no chores today.</p>"), error: section.match(/<p class="error" role="alert" id="page-error">([^<]*)<\/p>/)?.[1],
  };
}

interface ListedDefinition {
  title: string;
  assignment: string;
  schedule: string;
  finished?: true;
  archivedOn?: string;
  actions: string[];
}

/** Each chore definition a list of the chores page of administration holds, with every action it offers. */
function definitionsIn(list: string): ListedDefinition[] {
  return Array.from(list.matchAll(/<li>([\s\S]*?)<\/li>/g), ([, item]) => {
    const archivedOn = item.match(/<span class="chore-archived">([\s\S]*?)<\/span>/)?.[1].replace(/<[^>]+>/g, "");
    return {
      title: item.match(/<span class="chore-title">([^<]*)<\/span>/)?.[1] ?? "",
      assignment: item.match(/<span class="chore-assignment">([^<]*)<\/span>/)?.[1] ?? "",
      schedule: item.match(/<span class="chore-schedule">([^<]*)<\/span>/)?.[1] ?? "",
      ...(item.includes('<span class="chore-finished">Finished</span>') ? { finished: true as const } : {}),
      ...(archivedOn ? { archivedOn } : {}),
      actions: Array.from(item.matchAll(/<(?:a|button)\b[^>]*>[^<]*<\/(?:a|button)>/g), ([control]) => control),
    };
  });
}

function listOf(page: string, heading: string) {
  return page.match(new RegExp(`<ul class="chore-definitions" aria-labelledby="${heading}">([\\s\\S]*?)</ul>`))?.[1];
}

/** The current chore definitions as the chores page of administration lists them, without the actions each offers. */
function definitionsShown(page: string) {
  return definitionsIn(listOf(page, "chores-current") ?? "").map(({ title, assignment, schedule }) => ({ title, assignment, schedule }));
}

/** The current and the archived chore definitions as the chores page of administration lists them apart. */
function definitionListsShown(page: string) {
  const archived = listOf(page, "chores-archived");
  assert.equal(page.includes('<h2 id="chores-archived">Archived chores</h2>'), archived !== undefined);
  return { current: definitionsIn(listOf(page, "chores-current") ?? ""), archived: definitionsIn(archived ?? "") };
}

function archivedOn(directory: string) {
  return withDatabase(directory, (database) => Object.fromEntries(database.prepare("SELECT title, archived_on FROM chore_definitions ORDER BY title").all()
    .map(({ title, archived_on }) => [String(title), archived_on])));
}

function storedDefinitions(directory: string) {
  return withDatabase(directory, (database) => database.prepare("SELECT title, notes, first_date FROM chore_definitions ORDER BY title").all().map((row) => ({ ...row })));
}

function storedOccurrences(directory: string) {
  return withDatabase(directory, (database) =>
    database.prepare("SELECT definition_id, due_date, completed_at FROM chore_occurrences ORDER BY due_date, definition_id").all().map((row) => ({ ...row })));
}

function fieldValue(page: string, name: string) {
  return page.match(new RegExp(`<input[^>]* name="${name}"[^>]* value="([^"]*)"`))?.[1];
}

function textareaValue(page: string, name: string) {
  return page.match(new RegExp(`<textarea name="${name}"[^>]*>([^<]*)</textarea>`))?.[1];
}

function errorOf(page: string) {
  return page.match(/<p class="error" role="alert" id="page-error">([^<]*)<\/p>/)?.[1];
}

test("the new chore form posted with an administrator session stores a definition, listed with its title, Household as its assignment and Every day as its schedule", async (t) => {
  const home = await choresHousehold(t);

  const created = await home.post(definitionsPage, { title: "  Feed the cat  ", notes: "Half a scoop", schedule: "daily" }, home.admin);

  assert.equal(created.status, 303);
  assert.equal(created.headers.get("location"), definitionsPage);
  assert.deepEqual(definitionsShown(await (await home.send(definitionsPage, home.admin)).text()), [
    { title: "Feed the cat", assignment: "Household", schedule: "Every day" },
  ]);
  assert.deepEqual(storedDefinitions(home.directory), [{ title: "Feed the cat", notes: "Half a scoop", first_date: "2027-06-10" }]);
  assert.match(await (await home.send("/admin", home.admin)).text(), /<a href="\/admin\/chores">Chores<\/a>/);
});

test("the new chore form and the chores page of administration without an administrator session store nothing and are answered as the profiles pages are without one", async (t) => {
  const home = await choresHousehold(t);
  const answer = async (response: Response | Promise<Response>) => {
    const sent = await response;
    return { status: sent.status, heading: (await sent.text()).match(/<h1>([^<]*)<\/h1>/)?.[1] };
  };
  const profiles = await answer(home.post("/admin/profiles", { name: "Sam", colour: "blue" }, home.wall));
  assert.deepEqual(profiles, { status: 403, heading: "Administrator access required" });

  for (const cookie of ["", home.wall]) {
    assert.deepEqual(await answer(home.post(definitionsPage, { title: "Feed the cat", notes: "" }, cookie)), profiles);
    assert.deepEqual(await answer(home.send(definitionsPage, cookie)), profiles);
  }
  assert.deepEqual(storedDefinitions(home.directory), []);
});

test("a title that is empty after trimming or longer than an event title may be is refused with status 400 and a message, the form keeps what was entered, and nothing is stored", async (t) => {
  const home = await choresHousehold(t);

  for (const title of ["", "   ", "x".repeat(121)]) {
    const refused = await home.post(definitionsPage, { title, notes: "Half a scoop <dry>" }, home.admin);
    const page = await refused.text();
    assert.equal(refused.status, 400, JSON.stringify(title));
    assert.equal(errorOf(page), "Enter a title of 1 to 120 characters.");
    assert.equal(fieldValue(page, "title"), title);
    assert.equal(textareaValue(page, "notes"), "Half a scoop &lt;dry&gt;");
  }
  assert.deepEqual(storedDefinitions(home.directory), []);
  assert.equal((await home.post(definitionsPage, { title: "x".repeat(120), notes: "", schedule: "daily" }, home.admin)).status, 303);
});

test("with no chore definitions, the chores page says there are no chores today", async (t) => {
  const home = await choresHousehold(t);

  const response = await home.send(chores, home.wall);
  const shown = choresShown(await response.text());

  assert.equal(response.status, 200);
  assert.equal(shown.heading, "Today, Thursday, June 10, 2027");
  assert.deepEqual(shown.occurrences, []);
  assert.equal(shown.empty, true);
});

test("on the day a chore is created, the chores page lists one occurrence of it under the heading for today, with a completion control named after it", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");

  const shown = choresShown(await home.page());

  assert.equal(shown.heading, "Today, Thursday, June 10, 2027");
  assert.equal(shown.empty, false);
  assert.deepEqual(shown.occurrences, [{
    title: "Feed the cat", assignee: "Household", state: "Due today", control: "Complete Feed the cat, Household",
    fields: { chore: id, date: "2027-06-10", state: "completed" },
  }]);
  assert.match(shown.occurrences[0].control, /Feed the cat/);
});

test("a completion post marks the occurrence completed and redirects to the chores page, which then shows it completed in words, with its time in the household timezone and a control to undo", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  home.clock.now = thursdayNoon + 2 * hour + 5 * 60_000;

  const completed = await home.complete(id, "2027-06-10");

  assert.equal(completed.status, 303);
  assert.equal(completed.headers.get("location"), chores);
  assert.deepEqual(choresShown(await home.page()).occurrences, [{
    title: "Feed the cat", assignee: "Household", state: "Completed at 2:05 PM", completedAt: "2:05 PM", control: "Undo Feed the cat, Household",
    fields: { chore: id, date: "2027-06-10", state: "open" },
  }]);
  assert.deepEqual(storedOccurrences(home.directory), [{ definition_id: id, due_date: "2027-06-10", completed_at: thursdayNoon + 2 * hour + 5 * 60_000 }]);
});

test("an undo post returns the occurrence to open and redirects to the chores page, which then shows the completion control and no completion time", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  assert.equal((await home.complete(id, "2027-06-10")).status, 303);

  const undone = await home.complete(id, "2027-06-10", "open");

  assert.equal(undone.status, 303);
  assert.equal(undone.headers.get("location"), chores);
  const [shown] = choresShown(await home.page()).occurrences;
  assert.equal(shown.control, "Complete Feed the cat, Household");
  assert.equal(shown.state, "Due today");
  assert.equal(shown.completedAt, undefined);
  assert.deepEqual(storedOccurrences(home.directory), [{ definition_id: id, due_date: "2027-06-10", completed_at: null }]);
});

test("a second completion post for an occurrence already completed is answered as the first was and leaves the stored completion time unchanged", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  const first = await home.complete(id, "2027-06-10");
  home.clock.now += hour;

  const second = await home.complete(id, "2027-06-10");

  assert.deepEqual([second.status, second.headers.get("location")], [first.status, first.headers.get("location")]);
  assert.deepEqual(storedOccurrences(home.directory), [{ definition_id: id, due_date: "2027-06-10", completed_at: thursdayNoon }]);
  // An undo of an open occurrence changes nothing either.
  assert.equal((await home.complete(id, "2027-06-10", "open")).status, 303);
  assert.equal((await home.complete(id, "2027-06-10", "open")).status, 303);
  assert.deepEqual(storedOccurrences(home.directory), [{ definition_id: id, due_date: "2027-06-10", completed_at: null }]);
});

test("a completion post for a definition or a date that has no occurrence stores nothing and is answered with status 404 and the chores page as it stands", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  const before = storedOccurrences(home.directory);

  for (const [chore, date, state] of [
    ["00000000-0000-4000-8000-000000000000", "2027-06-10", "completed"], [id, "2027-06-11", "completed"], [id, "2027-06-09", "completed"],
    [id, "June 10", "completed"], ["", "", "completed"], [id, "2027-06-10", "done"], [id, "2027-06-10", ""],
  ]) {
    const answer = await home.complete(chore, date, state);
    const shown = choresShown(await answer.text());
    assert.equal(answer.status, 404, `${chore} ${date} ${state}`);
    assert.equal(shown.error, "That chore is not one of today's chores, so nothing was recorded.");
    assert.deepEqual(shown.occurrences.map(({ title, state: words }) => [title, words]), [["Feed the cat", "Due today"]]);
  }
  assert.deepEqual(storedOccurrences(home.directory), before);
});

test("reading the chores page ten times on one date, with the application restarted between two of the reads, leaves one stored occurrence for the definition and date", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");

  for (let read = 0; read < 10; read++) {
    if (read === 5) home.restart();
    assert.equal(choresShown(await home.page()).occurrences.length, 1);
  }

  assert.deepEqual(storedOccurrences(home.directory), [{ definition_id: id, due_date: "2027-06-10", completed_at: null }]);
});

test("each household date read after a chore was created has its own occurrence, created up to the current date and not beyond, and the page shows today's", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  assert.equal((await home.complete(id, "2027-06-10")).status, 303);

  // Saturday, June 12, at 11 PM in America/Chicago, two days on, with nothing read in between.
  home.clock.now = Date.UTC(2027, 5, 13, 4);
  const shown = choresShown(await home.page());

  assert.equal(shown.heading, "Today, Saturday, June 12, 2027");
  assert.deepEqual(shown.occurrences.map(({ fields }) => fields), [{ chore: id, date: "2027-06-12", state: "completed" }]);
  assert.deepEqual(storedOccurrences(home.directory).map(({ due_date, completed_at }) => [due_date, completed_at]), [
    ["2027-06-10", thursdayNoon], ["2027-06-11", null], ["2027-06-12", null],
  ]);
});

// Tuesday, June 8, 2027, at noon in America/Chicago, two dates before thursdayNoon.
const tuesdayNoon = thursdayNoon - 2 * day;

test("a weekly chore on Monday and Thursday created on a Tuesday has no occurrence that Tuesday or Wednesday and one on the Thursday, and is listed as every week on Monday and Thursday", async (t) => {
  const home = await choresHousehold(t, { now: tuesdayNoon });
  const id = await home.create("Take the bins out", "", [["schedule", "weekly"], ["weekdays", "thursday"], ["weekdays", "monday"]]);

  assert.deepEqual(definitionsShown(await (await home.send(definitionsPage, home.admin)).text()), [
    { title: "Take the bins out", assignment: "Household", schedule: "Every week on Monday and Thursday" },
  ]);
  const tuesday = choresShown(await home.page());
  assert.equal(tuesday.heading, "Today, Tuesday, June 8, 2027");
  assert.deepEqual([tuesday.occurrences, tuesday.overdue, tuesday.empty], [[], [], true]);
  home.clock.now += day;
  const wednesday = choresShown(await home.page());
  assert.equal(wednesday.heading, "Today, Wednesday, June 9, 2027");
  assert.deepEqual([wednesday.occurrences, wednesday.overdue, wednesday.empty], [[], [], true]);
  home.clock.now += day;
  const thursday = choresShown(await home.page());
  assert.equal(thursday.heading, "Today, Thursday, June 10, 2027");
  assert.deepEqual(thursday.occurrences.map(({ title, state, fields }) => [title, state, fields.chore, fields.date]),
    [["Take the bins out", "Due today", id, "2027-06-10"]]);
  assert.deepEqual(thursday.overdue, []);
  assert.deepEqual(storedOccurrences(home.directory).map(({ due_date }) => due_date), ["2027-06-10"]);
});

test("a weekly chore posted with no weekday selected, or with a weekday that is not one, is refused with status 400 and a message, the form keeps the draft, and nothing is stored", async (t) => {
  const home = await choresHousehold(t);

  for (const weekdays of [[], [["weekdays", "someday"]]] as [string, string][][]) {
    const refused = await home.post(definitionsPage, [["title", "Take the bins out"], ["notes", "Both bins"], ["schedule", "weekly"], ...weekdays], home.admin);
    const page = await refused.text();
    assert.equal(refused.status, 400, JSON.stringify(weekdays));
    assert.equal(errorOf(page), "Select at least one weekday for a weekly chore.");
    assert.equal(fieldValue(page, "title"), "Take the bins out");
    assert.equal(textareaValue(page, "notes"), "Both bins");
    assert.match(page, /<option value="weekly" selected>Every week on the weekdays selected<\/option>/);
  }
  assert.deepEqual(storedDefinitions(home.directory), []);
  // Selected weekdays are kept on a form refused for another reason.
  const refused = await (await home.post(definitionsPage, [["title", ""], ["schedule", "weekly"], ["weekdays", "monday"]], home.admin)).text();
  assert.match(refused, /<input type="checkbox" name="weekdays" value="monday" checked[^>]*>/);
  assert.doesNotMatch(refused, /value="tuesday" checked/);
});

test("a one-time chore dated three days ahead has no occurrence until that date and exactly one from then on, and is listed as once on its date", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Tidy the spare room", "", [["schedule", "once"], ["date", "2027-06-13"]]);

  assert.deepEqual(definitionsShown(await (await home.send(definitionsPage, home.admin)).text()), [
    { title: "Tidy the spare room", assignment: "Household", schedule: "Once on Sunday, June 13, 2027" },
  ]);
  for (let date = 10; date < 13; date++) {
    const shown = choresShown(await home.page());
    assert.deepEqual([shown.occurrences, shown.overdue, shown.empty], [[], [], true], `June ${date}`);
    home.clock.now += day;
  }
  assert.deepEqual(storedOccurrences(home.directory), []);
  const due = choresShown(await home.page());
  assert.equal(due.heading, "Today, Sunday, June 13, 2027");
  assert.deepEqual(due.occurrences.map(({ fields }) => fields), [{ chore: id, date: "2027-06-13", state: "completed" }]);
  for (let later = 0; later < 3; later++) {
    assert.equal((await home.page()).length > 0, true);
    home.clock.now += day;
  }
  assert.deepEqual(storedOccurrences(home.directory).map(({ due_date }) => due_date), ["2027-06-13"]);
});

test("a one-time chore dated before today, or with no date or one that is not a calendar date, is refused with status 400 and a message, the form keeps the draft, and nothing is stored", async (t) => {
  const home = await choresHousehold(t);

  for (const date of ["2027-06-09", "", "2027-02-30", "June 13"]) {
    const refused = await home.post(definitionsPage, { title: "Tidy the spare room", notes: "", schedule: "once", date }, home.admin);
    const page = await refused.text();
    assert.equal(refused.status, 400, date);
    assert.equal(errorOf(page), "Choose a date of today or later for a one-time chore.");
    assert.equal(fieldValue(page, "title"), "Tidy the spare room");
    assert.equal(fieldValue(page, "date"), escapeHtml(date));
    assert.match(page, /<option value="once" selected>Once on a date<\/option>/);
  }
  assert.deepEqual(storedDefinitions(home.directory), []);
  // Today is not before today.
  await home.create("Tidy the spare room", "", [["schedule", "once"], ["date", "2027-06-10"]]);
  assert.deepEqual(choresShown(await home.page()).occurrences.map(({ fields }) => fields.date), ["2027-06-10"]);
});

test("a chore with a schedule that is not one of the kinds offered is refused with status 400 and a message, and nothing is stored", async (t) => {
  const home = await choresHousehold(t);

  for (const schedule of [[], [["schedule", "monthly"]]] as [string, string][][]) {
    const refused = await home.post(definitionsPage, [["title", "Feed the cat"], ["notes", ""], ...schedule], home.admin);
    assert.equal(refused.status, 400, JSON.stringify(schedule));
    assert.equal(errorOf(await refused.text()), "Choose how often the chore comes round.");
  }
  assert.deepEqual(storedDefinitions(home.directory), []);
});

test("a daily chore left untouched for two dates shows, on the third date, today's occurrence under today and two under the overdue heading, oldest first, each with its due date and marked overdue in words", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");

  home.clock.now += 2 * day;
  const shown = choresShown(await home.page());

  assert.equal(shown.heading, "Today, Saturday, June 12, 2027");
  assert.deepEqual(shown.occurrences, [{
    title: "Feed the cat", assignee: "Household", state: "Due today", control: "Complete Feed the cat, Household",
    fields: { chore: id, date: "2027-06-12", state: "completed" },
  }]);
  assert.deepEqual(shown.overdue, [{
    title: "Feed the cat", assignee: "Household", due: "Due Thursday, June 10, 2027", state: "Overdue",
    control: "Complete Feed the cat, Household, due Thursday, June 10, 2027", fields: { chore: id, date: "2027-06-10", state: "completed" },
  }, {
    title: "Feed the cat", assignee: "Household", due: "Due Friday, June 11, 2027", state: "Overdue",
    control: "Complete Feed the cat, Household, due Friday, June 11, 2027", fields: { chore: id, date: "2027-06-11", state: "completed" },
  }]);
});

test("a page with overdue occurrences and none due today says that no chores are due today, and not that there are no chores", async (t) => {
  const home = await choresHousehold(t);
  await home.create("Tidy the spare room", "", [["schedule", "once"], ["date", "2027-06-10"]]);

  home.clock.now += day;
  const page = await home.page();

  assert.equal(choresShown(page).empty, false);
  assert.match(page, /<p>No chores are due today\.<\/p>/);
  assert.deepEqual(choresShown(page).overdue.map(({ title, state }) => [title, state]), [["Tidy the spare room", "Overdue"]]);
});

test("with the application closed on one date and opened two dates later on the same data, the first chores page read shows the occurrences of the dates in between as overdue, with none missing and none twice", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  home.close();

  home.clock.now += 2 * day;
  home.reopen();
  const shown = choresShown(await home.page());

  assert.deepEqual(shown.occurrences.map(({ fields }) => fields.date), ["2027-06-12"]);
  assert.deepEqual(shown.overdue.map(({ fields, state }) => [fields.date, state]), [["2027-06-10", "Overdue"], ["2027-06-11", "Overdue"]]);
  assert.deepEqual(storedOccurrences(home.directory).map(({ definition_id, due_date }) => [definition_id, due_date]), [
    [id, "2027-06-10"], [id, "2027-06-11"], [id, "2027-06-12"],
  ]);
});

test("completing today's occurrence leaves each overdue occurrence overdue on the page read next", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  home.clock.now += 2 * day;

  assert.equal((await home.complete(id, "2027-06-12")).status, 303);
  const shown = choresShown(await home.page());

  assert.deepEqual(shown.occurrences.map(({ state }) => state), ["Completed at 12:00 PM"]);
  assert.deepEqual(shown.overdue.map(({ fields, state }) => [fields.date, state]), [["2027-06-10", "Overdue"], ["2027-06-11", "Overdue"]]);
});

test("completing an overdue occurrence shows it completed under the overdue heading for the rest of that household date, where it can be undone, and removes it from the page on the next date", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  home.clock.now += day;

  assert.equal((await home.complete(id, "2027-06-10")).status, 303);
  const completed = choresShown(await home.page());
  assert.deepEqual(completed.overdue, [{
    title: "Feed the cat", assignee: "Household", due: "Due Thursday, June 10, 2027", state: "Completed at 12:00 PM", completedAt: "12:00 PM",
    control: "Undo Feed the cat, Household, due Thursday, June 10, 2027", fields: { chore: id, date: "2027-06-10", state: "open" },
  }]);
  // At 11 PM on the same household date it is still shown, and an undo returns it to overdue.
  home.clock.now += 11 * hour;
  assert.deepEqual(choresShown(await home.page()).overdue.map(({ state }) => state), ["Completed at 12:00 PM"]);
  assert.equal((await home.complete(id, "2027-06-10", "open")).status, 303);
  assert.deepEqual(choresShown(await home.page()).overdue.map(({ state }) => state), ["Overdue"]);
  assert.equal((await home.complete(id, "2027-06-10")).status, 303);

  // Saturday, June 12, at 1 AM: gone from the page, with the completion stored.
  home.clock.now += 2 * hour;
  const next = choresShown(await home.page());
  assert.equal(next.heading, "Today, Saturday, June 12, 2027");
  assert.deepEqual(next.overdue.map(({ fields }) => fields.date), ["2027-06-11"]);
  assert.deepEqual(next.occurrences.map(({ fields }) => fields.date), ["2027-06-12"]);
  assert.deepEqual(storedOccurrences(home.directory).map(({ due_date, completed_at }) => [due_date, completed_at]), [
    ["2027-06-10", thursdayNoon + day + 11 * hour], ["2027-06-11", null], ["2027-06-12", null],
  ]);
});

test("an undo or a completion posted for an occurrence completed on an earlier date, which the page no longer shows, stores nothing and is answered with status 404", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  assert.equal((await home.complete(id, "2027-06-10")).status, 303);
  home.clock.now += day;

  for (const state of ["open", "completed"]) {
    const refused = await home.complete(id, "2027-06-10", state);
    assert.equal(refused.status, 404, state);
    assert.equal(choresShown(await refused.text()).error, "That chore is not one of today's chores, so nothing was recorded.");
  }
  assert.deepEqual(storedOccurrences(home.directory).map(({ due_date, completed_at }) => [due_date, completed_at]), [["2027-06-10", thursdayNoon], ["2027-06-11", null]]);
});

test("a one-time chore left undone stays overdue on every later date, with no second occurrence", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Tidy the spare room", "", [["schedule", "once"], ["date", "2027-06-10"]]);

  for (const later of [1, 2, 7, 400]) {
    home.clock.now = thursdayNoon + later * day;
    const shown = choresShown(await home.page());
    assert.deepEqual(shown.occurrences, [], `${later} days on`);
    assert.deepEqual(shown.overdue.map(({ fields, state, due }) => [fields.chore, fields.date, state, due]),
      [[id, "2027-06-10", "Overdue", "Due Thursday, June 10, 2027"]], `${later} days on`);
  }
  assert.deepEqual(storedOccurrences(home.directory).map(({ due_date }) => due_date), ["2027-06-10"]);
});

test("every chores address answers a wall display that is not paired, one whose pairing was revoked, and a household that is not claimed, as the calendar's addresses do, and a completion post from it changes nothing", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  const answer = async (response: Response | Promise<Response>) => {
    const sent = await response;
    const page = await sent.text();
    return { status: sent.status, location: sent.headers.get("location"), clears: page.includes("data-clear-calendar-snapshot"), chore: page.includes("Feed the cat") };
  };

  // Without a wall display's credential at all.
  const unknown = await answer(home.send("/wall/calendar"));
  assert.equal(unknown.chore, false);
  assert.deepEqual(await answer(home.send(chores)), unknown);
  assert.deepEqual(await answer(home.post(completion, { chore: id, date: "2027-06-10", state: "completed" })), unknown);
  assert.deepEqual(storedOccurrences(home.directory).map(({ completed_at }) => completed_at), [null]);
  // Completed from the paired display, then refused an undo once its pairing was revoked.
  assert.equal((await home.complete(id, "2027-06-10")).status, 303);
  // A display whose pairing was revoked.
  assert.equal((await home.post("/admin/displays/revoke", { displayId: "1" }, home.admin)).status, 303);
  const revoked = await answer(home.send("/wall/calendar", home.wall));
  assert.deepEqual(revoked, { status: 303, location: "/wall", clears: false, chore: false });
  assert.deepEqual(await answer(home.send(chores, home.wall)), revoked);
  assert.deepEqual(await answer(home.post(completion, { chore: id, date: "2027-06-10", state: "open" }, home.wall)),
    { status: 403, location: null, clears: true, chore: false });
  assert.deepEqual(storedOccurrences(home.directory).map(({ completed_at }) => completed_at), [thursdayNoon]);

  // A household that is not claimed.
  const directory = privateDataDirectory(t);
  const unclaimed = openAdministration({ directory, origin, passwordCost: 1024 });
  t.after(() => unclaimed.close());
  const calendar = await answer(unclaimed.handle(new Request(origin + "/wall/calendar")));
  assert.deepEqual(await answer(unclaimed.handle(new Request(origin + chores))), calendar);
  assert.deepEqual(await answer(unclaimed.handle(new Request(origin + completion, {
    method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ chore: id, date: "2027-06-10", state: "completed" }),
  }))), calendar);
});

test("completion is allowed whatever the native calendar's visibility and wall editing permission", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  assert.equal((await home.post("/admin/calendar", { visibility: "hidden" }, home.admin)).status, 303);

  assert.equal((await home.complete(id, "2027-06-10")).status, 303);
  assert.equal(choresShown(await home.page()).occurrences[0].completedAt, "12:00 PM");
});

test("a chore or a completion posted while writes are paused is refused with status 503, the draft kept, and nothing stored", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  const before = storedOccurrences(home.directory);
  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });

  const definition = await home.post(definitionsPage, { title: "Water the plants", notes: "" }, home.admin);
  assert.equal(definition.status, 503);
  assert.equal(fieldValue(await definition.text(), "title"), "Water the plants");
  const completed = await home.complete(id, "2027-06-10");
  assert.equal(completed.status, 503);
  assert.equal(choresShown(await completed.text()).occurrences[0].state, "Due today");
  // A later date read while paused creates nothing.
  home.clock.now += day;
  assert.deepEqual(choresShown(await home.page()).occurrences, []);

  rmSync(join(home.directory, updateHoldFile));
  assert.deepEqual(storedOccurrences(home.directory), before);
  assert.deepEqual(storedDefinitions(home.directory).map(({ title }) => title), ["Feed the cat"]);
});

test("the month view links to Chores in its navigation bar, and the chores page is a main screen on which Chores is the current destination", async (t) => {
  const home = await choresHousehold(t);
  const bar = (page: string) => page.match(/<nav class="navigation-bar"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";

  assert.match(bar(await home.page("/wall/calendar")),
    /^<a href="\/wall\/calendar" aria-current="page">Calendar<\/a><a href="\/wall\/chores">Chores<\/a><a href="\/wall\/lists">Lists<\/a><a href="\/wall\/meals">Meals<\/a><a href="\/about">About<\/a><form [^>]*action="\/wall\/calendar-only"/);
  assert.equal(bar(await home.page()),
    '<a href="/wall/calendar">Calendar</a><a href="/wall/chores" aria-current="page">Chores</a><a href="/wall/lists">Lists</a><a href="/wall/meals">Meals</a>'
      + '<a href="/about">About</a><p class="access">Calendar read-only</p>');
});

test("while a wall PIN is set, the chores page offers Edit layout in its navigation bar, and never the calendar-only switch", async (t) => {
  const home = await choresHousehold(t);
  const bar = (page: string) => page.match(/<nav class="navigation-bar"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
  assert.equal((await home.post("/admin/wall-pin", { pin: "2468" }, home.admin)).status, 303);

  assert.equal(bar(await home.page()),
    '<a href="/wall/calendar">Calendar</a><a href="/wall/chores" aria-current="page">Chores</a><a href="/wall/lists">Lists</a>'
      + '<a href="/wall/meals">Meals</a><a href="/wall/layout">Edit layout</a><a href="/about">About</a><p class="access">Calendar read-only</p>');
});

test("no chore page has a style element or a style attribute, and each is served with the policy of the other pages of its kind", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat", "Half a scoop");
  const wallPolicy = (await home.send("/wall/calendar", home.wall)).headers.get("content-security-policy");
  const adminPolicy = (await home.send("/admin/profiles", home.admin)).headers.get("content-security-policy");
  assert.ok(wallPolicy && adminPolicy);

  const empty = await home.send(chores, home.wall);
  for (const [response, policy] of [
    [await home.send(chores, home.wall), wallPolicy], [await home.complete(id, "2027-06-10"), wallPolicy],
    [await home.send(chores, home.wall), wallPolicy], [await home.complete(id, "2027-06-11"), wallPolicy], [empty, wallPolicy],
    [await home.send(definitionsPage, home.admin), adminPolicy], [await home.post(definitionsPage, { title: "", notes: "" }, home.admin), adminPolicy],
  ] as const) {
    const page = await response.text();
    if (response.status === 303) continue;
    assert.doesNotMatch(page, /<style|\sstyle=/i);
    assert.match(page, /<link rel="stylesheet" href="\/styles.css">/);
    assert.equal(response.headers.get("content-security-policy"), policy);
  }
});

/** The archive confirmation as it is read: its heading, what it says, and its form's fields, button and cancel link. */
function archiveConfirmationShown(page: string) {
  const form = page.match(new RegExp(`<form method="post" action="${archivePage}">([\\s\\S]*?)</form>`))?.[1] ?? "";
  return {
    heading: page.match(/<h1>([^<]*)<\/h1>/)?.[1],
    says: Array.from(page.matchAll(/<p class="archive-consequence">([^<]*)<\/p>/g), ([, words]) => words),
    fields: Object.fromEntries(Array.from(form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g), ([, name, value]) => [name, value])),
    button: form.match(/<button type="submit">([^<]*)<\/button>/)?.[1],
    cancel: form.match(/<a class="cancel" href="([^"]*)">Cancel<\/a>/)?.[1],
  };
}

test("the archive confirmation names the chore and says that today's and earlier occurrences are kept and no new ones will appear", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat & \"fish\"", "Half a scoop");

  const response = await home.send(`${archivePage}?chore=${id}`, home.admin);

  assert.equal(response.status, 200);
  assert.deepEqual(archiveConfirmationShown(await response.text()), {
    heading: "Archive Feed the cat &amp; &quot;fish&quot;?",
    says: [
      "Today's and earlier occurrences of Feed the cat &amp; &quot;fish&quot; are kept, and can still be completed at a wall display.",
      "No new occurrence of it will appear from tomorrow. An archived chore cannot be edited or restored.",
    ],
    fields: { chore: id },
    button: "Archive Feed the cat &amp; &quot;fish&quot;",
    cancel: definitionsPage,
  });
  assert.deepEqual(archivedOn(home.directory), { "Feed the cat & \"fish\"": null });
});

test("the archive confirmation, and confirming it, without an administrator session archive nothing and are answered as the profiles pages are without one", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  const answer = async (response: Response | Promise<Response>) => {
    const sent = await response;
    return { status: sent.status, heading: (await sent.text()).match(/<h1>([^<]*)<\/h1>/)?.[1] };
  };

  for (const cookie of ["", home.wall]) {
    assert.deepEqual(await answer(home.send(`${archivePage}?chore=${id}`, cookie)), { status: 403, heading: "Administrator access required" });
    assert.deepEqual(await answer(home.post(archivePage, { chore: id }, cookie)), { status: 403, heading: "Administrator access required" });
  }
  assert.deepEqual(archivedOn(home.directory), { "Feed the cat": null });
});

test("confirming the archive stores the date of archival and redirects to the chores page of administration; on that date the chores page still shows today's occurrence, and a completion post for it is stored", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");

  const archived = await home.post(archivePage, { chore: id }, home.admin);

  assert.equal(archived.status, 303);
  assert.equal(archived.headers.get("location"), definitionsPage);
  assert.deepEqual(archivedOn(home.directory), { "Feed the cat": "2027-06-10" });
  assert.deepEqual(choresShown(await home.page()).occurrences.map(({ title, state, fields }) => [title, state, fields.date]), [
    ["Feed the cat", "Due today", "2027-06-10"],
  ]);
  assert.equal((await home.complete(id, "2027-06-10")).status, 303);
  assert.deepEqual(storedOccurrences(home.directory), [{ definition_id: id, due_date: "2027-06-10", completed_at: thursdayNoon }]);
  assert.deepEqual(choresShown(await home.page()).occurrences.map(({ state }) => state), ["Completed at 12:00 PM"]);
});

test("on the dates after its archival, an archived chore has no new occurrence, even across a restart, and its occurrence left open on the date of archival is shown as overdue and can still be completed", async (t) => {
  const home = await choresHousehold(t);
  const archived = await home.create("Feed the cat");
  await home.create("Water the plants");
  assert.equal((await home.post(archivePage, { chore: archived }, home.admin)).status, 303);

  home.clock.now += day;
  const shown = choresShown(await home.page());
  assert.deepEqual(shown.occurrences.map(({ title }) => title), ["Water the plants"]);
  assert.deepEqual(shown.overdue.map(({ title, state, fields }) => [title, state, fields.date]), [
    ["Feed the cat", "Overdue", "2027-06-10"], ["Water the plants", "Overdue", "2027-06-10"],
  ]);

  home.restart();
  home.clock.now += 2 * day;
  await home.page();
  assert.deepEqual(storedOccurrences(home.directory).filter(({ definition_id }) => definition_id === archived).map(({ due_date }) => due_date), ["2027-06-10"]);
  assert.equal((await home.complete(archived, "2027-06-10")).status, 303);
  assert.deepEqual(choresShown(await home.page()).overdue.filter(({ title }) => title === "Feed the cat").map(({ state, fields }) => [state, fields.date]), [
    ["Completed at 12:00 PM", "2027-06-10"],
  ]);
});

test("the chores page of administration lists an archived chore in an archived section of its own, with its date of archival and no edit or archive action, and not among the current ones, which each offer to edit and to archive", async (t) => {
  const home = await choresHousehold(t);
  const archived = await home.create("Feed the cat");
  const current = await home.create("Water the plants");
  const before = definitionListsShown(await (await home.send(definitionsPage, home.admin)).text());
  assert.deepEqual(before.archived, []);
  assert.deepEqual(before.current.map(({ title, actions }) => [title, actions]), [
    ["Feed the cat", [
      `<a href="${editPage}?chore=${archived}" aria-label="Edit Feed the cat">Edit</a>`, `<a href="${archivePage}?chore=${archived}" aria-label="Archive Feed the cat">Archive</a>`,
    ]],
    ["Water the plants", [
      `<a href="${editPage}?chore=${current}" aria-label="Edit Water the plants">Edit</a>`, `<a href="${archivePage}?chore=${current}" aria-label="Archive Water the plants">Archive</a>`,
    ]],
  ]);

  assert.equal((await home.post(archivePage, { chore: archived }, home.admin)).status, 303);
  home.clock.now += day;
  const after = definitionListsShown(await (await home.send(definitionsPage, await home.signIn())).text());

  assert.deepEqual(after.current.map(({ title }) => title), ["Water the plants"]);
  assert.deepEqual(after.archived, [{
    title: "Feed the cat", assignment: "Household", schedule: "Every day", archivedOn: "Archived Thursday, June 10, 2027", actions: [],
  }]);
});

test("archiving a chore that is not in the household, or one already archived, stores nothing and says so", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  assert.equal((await home.post(archivePage, { chore: id }, home.admin)).status, 303);
  home.clock.now += day;
  const admin = await home.signIn();

  for (const response of [home.send(`${archivePage}?chore=${id}`, admin), home.post(archivePage, { chore: id }, admin)]) {
    const sent = await response;
    assert.equal(sent.status, 409);
    assert.equal(errorOf(await sent.text()), "Feed the cat is already archived. Nothing was changed.");
  }
  for (const response of [home.send(`${archivePage}?chore=missing`, admin), home.send(archivePage, admin), home.post(archivePage, { chore: "missing" }, admin)]) {
    const sent = await response;
    assert.equal(sent.status, 404);
    assert.equal((await sent.text()).match(/<h1>([^<]*)<\/h1>/)?.[1], "Chore not found");
  }
  assert.deepEqual(archivedOn(home.directory), { "Feed the cat": "2027-06-10" });
});

test("a one-time chore whose date has passed is shown as finished in the current list, with the edit and archive actions offered, and is not archived by itself", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Tidy the spare room", "", [["schedule", "once"], ["date", "2027-06-12"]]);
  await home.create("Feed the cat");
  const listed = async () => definitionListsShown(await (await home.send(definitionsPage, await home.signIn())).text());

  home.clock.now += 2 * day;
  assert.deepEqual((await listed()).current.map(({ title, finished }) => [title, finished ?? false]), [["Feed the cat", false], ["Tidy the spare room", false]]);

  home.clock.now += day;
  const shown = await listed();
  assert.deepEqual(shown.current.map(({ title, finished }) => [title, finished ?? false]), [["Feed the cat", false], ["Tidy the spare room", true]]);
  assert.deepEqual(shown.current[1].actions, [
    `<a href="${editPage}?chore=${id}" aria-label="Edit Tidy the spare room">Edit</a>`, `<a href="${archivePage}?chore=${id}" aria-label="Archive Tidy the spare room">Archive</a>`,
  ]);
  assert.deepEqual(shown.archived, []);
  assert.deepEqual(archivedOn(home.directory), { "Feed the cat": null, "Tidy the spare room": null });

  assert.equal((await home.post(archivePage, { chore: id }, await home.signIn())).status, 303);
  assert.deepEqual((await listed()).archived.map(({ title, archivedOn }) => [title, archivedOn]), [["Tidy the spare room", "Archived Sunday, June 13, 2027"]]);
});

test("an archive posted while writes are paused is refused with status 503 and the confirmation, and nothing is stored", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });

  const refused = await home.post(archivePage, { chore: id }, home.admin);
  const page = await refused.text();

  assert.equal(refused.status, 503);
  assert.equal(archiveConfirmationShown(page).button, "Archive Feed the cat");
  assert.ok(errorOf(page));
  rmSync(join(home.directory, updateHoldFile));
  assert.deepEqual(archivedOn(home.directory), { "Feed the cat": null });
});

test("no archive page has a style element or a style attribute, and each is served with the policy of the other administration pages", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  const adminPolicy = (await home.send("/admin/profiles", home.admin)).headers.get("content-security-policy");
  assert.ok(adminPolicy);

  const confirmation = await home.send(`${archivePage}?chore=${id}`, home.admin);
  const missing = await home.send(`${archivePage}?chore=missing`, home.admin);
  assert.equal((await home.post(archivePage, { chore: id }, home.admin)).status, 303);
  const listed = await home.send(definitionsPage, home.admin);
  const already = await home.post(archivePage, { chore: id }, home.admin);
  for (const response of [confirmation, missing, listed, already]) {
    const page = await response.text();
    assert.doesNotMatch(page, /<style|\sstyle=/i);
    assert.match(page, /<link rel="stylesheet" href="\/styles.css">/);
    assert.equal(response.headers.get("content-security-policy"), adminPolicy);
  }
});

/** The edit form of a chore definition as it is read: its heading, what it says, its message and the values it holds. */
function editFormShown(page: string) {
  const form = page.match(new RegExp(`<form method="post" action="${editPage}">([\\s\\S]*?)</form>`))?.[1] ?? "";
  return {
    heading: page.match(/<h1>([^<]*)<\/h1>/)?.[1],
    says: Array.from(page.matchAll(/<p class="edit-consequence">([^<]*)<\/p>/g), ([, words]) => words),
    error: errorOf(page),
    hidden: Object.fromEntries(Array.from(form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g), ([, name, value]) => [name, value])),
    title: fieldValue(form, "title"),
    notes: textareaValue(form, "notes"),
    schedule: form.match(/<select name="schedule"[^>]*>([\s\S]*?)<\/select>/)?.[1].match(/<option value="([^"]+)" selected>/)?.[1],
    date: fieldValue(form, "date"),
    weekdays: Array.from(form.matchAll(/<input type="checkbox" name="weekdays" value="([^"]+)" checked[^>]*>/g), ([, weekday]) => weekday),
    button: form.match(/<button type="submit">([^<]*)<\/button>/)?.[1],
    cancel: form.match(/<a class="cancel" href="([^"]*)">Cancel<\/a>/)?.[1],
  };
}

function revisionOf(directory: string, id: string) {
  return withDatabase(directory, (database) => String(database.prepare("SELECT revision FROM chore_definitions WHERE id = ?").get(id)?.revision));
}

/** The fields an edit of a chore definition posts: the chore, the revision its form was filled from, and the draft. */
function editFields(id: string, revision: string, title: string, notes: string, schedule: [string, string][] = [["schedule", "daily"]]): [string, string][] {
  return [["chore", id], ["revision", revision], ["title", title], ["notes", notes], ...schedule];
}

const appliesFromTomorrow = [
  "Changes to the schedule and the assignment apply from tomorrow: today's and earlier occurrences keep the schedule and the assignment they have.",
  "A new title or new notes show on today's and earlier occurrences at once.",
];

test("the edit form of a chore definition is filled with the stored definition and says that changes to the schedule and the assignment apply from tomorrow", async (t) => {
  const home = await choresHousehold(t);
  const weekly = await home.create("Take the bins out & \"recycling\"", "Kerbside", [["schedule", "weekly"], ["weekdays", "monday"], ["weekdays", "thursday"]]);
  const once = await home.create("Tidy the spare room", "", [["schedule", "once"], ["date", "2027-06-13"]]);

  const response = await home.send(`${editPage}?chore=${weekly}`, home.admin);

  assert.equal(response.status, 200);
  assert.deepEqual(editFormShown(await response.text()), {
    heading: "Edit Take the bins out &amp; &quot;recycling&quot;", says: appliesFromTomorrow, error: undefined,
    hidden: { chore: weekly, revision: revisionOf(home.directory, weekly) },
    title: "Take the bins out &amp; &quot;recycling&quot;", notes: "Kerbside", schedule: "weekly", date: "", weekdays: ["monday", "thursday"],
    button: "Save chore", cancel: definitionsPage,
  });
  const onceForm = editFormShown(await (await home.send(`${editPage}?chore=${once}`, home.admin)).text());
  assert.deepEqual([onceForm.title, onceForm.schedule, onceForm.date, onceForm.weekdays], ["Tidy the spare room", "once", "2027-06-13", []]);
});

test("after a title change, the chores page read on the same date shows the new title on today's and on overdue occurrences", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat", "Half a scoop");
  home.clock.now += 2 * day;
  const admin = await home.signIn();

  const saved = await home.post(editPage, editFields(id, revisionOf(home.directory, id), "Feed the cats", "A whole scoop"), admin);

  assert.equal(saved.status, 303);
  assert.equal(saved.headers.get("location"), definitionsPage);
  const shown = choresShown(await home.page());
  assert.deepEqual(shown.occurrences.map(({ title, fields }) => [title, fields.date]), [["Feed the cats", "2027-06-12"]]);
  assert.deepEqual(shown.overdue.map(({ title, fields }) => [title, fields.date]), [["Feed the cats", "2027-06-10"], ["Feed the cats", "2027-06-11"]]);
  assert.match(await home.page(), /<p class="notes">A whole scoop<\/p>/);
});

test("after a daily chore is changed to weekly on a weekday that is not today, today's occurrence stays on the chores page with its status unchanged, and the next one appears only on the next selected weekday", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  assert.equal((await home.complete(id, "2027-06-10")).status, 303);

  const saved = await home.post(editPage, editFields(id, revisionOf(home.directory, id), "Feed the cat", "", [["schedule", "weekly"], ["weekdays", "monday"]]), home.admin);

  assert.equal(saved.status, 303);
  assert.deepEqual(choresShown(await home.page()).occurrences.map(({ title, state, fields }) => [title, state, fields.date]), [
    ["Feed the cat", "Completed at 12:00 PM", "2027-06-10"],
  ]);
  for (const date of ["2027-06-11", "2027-06-12", "2027-06-13"]) {
    home.clock.now += day;
    const shown = choresShown(await home.page());
    assert.deepEqual([shown.occurrences, shown.overdue], [[], []], date);
  }
  home.clock.now += day;
  assert.deepEqual(choresShown(await home.page()).occurrences.map(({ title, state, fields }) => [title, state, fields.date]), [
    ["Feed the cat", "Due today", "2027-06-14"],
  ]);
  assert.deepEqual(storedOccurrences(home.directory).map(({ due_date }) => due_date), ["2027-06-10", "2027-06-14"]);
});

test("after a weekly chore is changed to add today's weekday, no occurrence appears today, and one appears on that weekday the following week", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Take the bins out", "", [["schedule", "weekly"], ["weekdays", "monday"]]);

  const saved = await home.post(editPage, editFields(id, revisionOf(home.directory, id), "Take the bins out", "", [
    ["schedule", "weekly"], ["weekdays", "monday"], ["weekdays", "thursday"],
  ]), home.admin);

  assert.equal(saved.status, 303);
  assert.deepEqual(choresShown(await home.page()).occurrences, []);
  home.clock.now += 4 * day;
  assert.deepEqual(choresShown(await home.page()).occurrences.map(({ fields }) => fields.date), ["2027-06-14"]);
  home.clock.now += 3 * day;
  assert.deepEqual(choresShown(await home.page()).occurrences.map(({ fields }) => fields.date), ["2027-06-17"]);
  assert.deepEqual(storedOccurrences(home.directory).map(({ due_date }) => due_date), ["2027-06-14", "2027-06-17"]);
});

test("an edit posted at a revision older than the stored one stores nothing and shows the form again with the posted draft and a notice that the chore changed", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat", "Half a scoop");
  const opened = revisionOf(home.directory, id);
  assert.equal((await home.post(editPage, editFields(id, opened, "Feed the cats", "Half a scoop"), home.admin)).status, 303);
  const stored = revisionOf(home.directory, id);

  const refused = await home.post(editPage, editFields(id, opened, "Feed the kitten", "A pinch", [["schedule", "weekly"], ["weekdays", "friday"]]), home.admin);

  assert.equal(refused.status, 409);
  assert.deepEqual(editFormShown(await refused.text()), {
    heading: "Edit Feed the cats", says: appliesFromTomorrow,
    error: "This chore was changed after the form was opened, so nothing was saved. Check your changes against it and save again.",
    hidden: { chore: id, revision: stored },
    title: "Feed the kitten", notes: "A pinch", schedule: "weekly", date: "", weekdays: ["friday"], button: "Save chore", cancel: definitionsPage,
  });
  assert.deepEqual(storedDefinitions(home.directory), [{ title: "Feed the cats", notes: "Half a scoop", first_date: "2027-06-10" }]);
  assert.equal(revisionOf(home.directory, id), stored);
});

test("an edit posted with nothing changed leaves the definition's revision as it was", async (t) => {
  const home = await choresHousehold(t);
  const daily = await home.create("Feed the cat", "Half a scoop");
  const weekly = await home.create("Take the bins out", "", [["schedule", "weekly"], ["weekdays", "monday"], ["weekdays", "thursday"]]);
  const once = await home.create("Tidy the spare room", "", [["schedule", "once"], ["date", "2027-06-12"]]);
  home.clock.now += 3 * day;
  const admin = await home.signIn();
  const before = [daily, weekly, once].map((id) => revisionOf(home.directory, id));

  for (const [id, fields] of [
    [daily, editFields(daily, before[0], " Feed the cat ", "Half a scoop")],
    [weekly, editFields(weekly, before[1], "Take the bins out", "", [["schedule", "weekly"], ["weekdays", "thursday"], ["weekdays", "monday"]])],
    [once, editFields(once, before[2], "Tidy the spare room", "", [["schedule", "once"], ["date", "2027-06-12"], ["weekdays", "friday"]])],
  ] as const) {
    assert.equal((await home.post(editPage, fields, admin)).status, 303, id);
  }

  assert.deepEqual([daily, weekly, once].map((id) => revisionOf(home.directory, id)), before);
});

test("the edit form, and an edit posted, without an administrator session store nothing and are answered as the profiles pages are without one", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  const revision = revisionOf(home.directory, id);
  const answer = async (response: Response | Promise<Response>) => {
    const sent = await response;
    return { status: sent.status, heading: (await sent.text()).match(/<h1>([^<]*)<\/h1>/)?.[1] };
  };

  for (const cookie of ["", home.wall]) {
    assert.deepEqual(await answer(home.send(`${editPage}?chore=${id}`, cookie)), { status: 403, heading: "Administrator access required" });
    assert.deepEqual(await answer(home.post(editPage, editFields(id, revision, "Feed the dog", ""), cookie)), { status: 403, heading: "Administrator access required" });
  }
  assert.deepEqual(storedDefinitions(home.directory), [{ title: "Feed the cat", notes: "", first_date: "2027-06-10" }]);
  assert.equal(revisionOf(home.directory, id), revision);
});

test("an edit that leaves a weekly chore with no weekday, or gives a one-time chore a date of today or earlier that has no occurrence, is refused with status 400 and a message, the form keeping the draft, and nothing is stored", async (t) => {
  const home = await choresHousehold(t);
  const weekly = await home.create("Take the bins out", "", [["schedule", "weekly"], ["weekdays", "monday"]]);
  const daily = await home.create("Feed the cat");
  const stored = storedDefinitions(home.directory);
  const revisions = () => [weekly, daily].map((id) => revisionOf(home.directory, id));
  const before = revisions();

  for (const [id, schedule, error] of [
    [weekly, [["schedule", "weekly"]], "Select at least one weekday for a weekly chore."],
    [daily, [["schedule", "once"], ["date", "2027-06-09"]],
      "Choose a date after today for a one-time chore, or keep the date it has: a changed schedule applies from tomorrow."],
    [weekly, [["schedule", "once"], ["date", "2027-06-10"]],
      "Choose a date after today for a one-time chore, or keep the date it has: a changed schedule applies from tomorrow."],
  ] as const) {
    const refused = await home.post(editPage, editFields(id, revisionOf(home.directory, id), "Renamed", "", schedule.map(([name, value]): [string, string] => [name, value])), home.admin);
    const shown = editFormShown(await refused.text());
    assert.equal(refused.status, 400, error);
    assert.deepEqual([shown.error, shown.title, shown.schedule, shown.date], [error, "Renamed", schedule[0][1], schedule[1]?.[1] ?? ""]);
  }
  assert.deepEqual(storedDefinitions(home.directory), stored);
  assert.deepEqual(revisions(), before);
});

test("an edit of a one-time chore that keeps a date which has passed, and so has its occurrence, is stored, as is a daily chore changed to one time on today, which has today's occurrence", async (t) => {
  const home = await choresHousehold(t);
  const once = await home.create("Tidy the spare room", "", [["schedule", "once"], ["date", "2027-06-10"]]);
  const daily = await home.create("Feed the cat");
  home.clock.now += day;
  const admin = await home.signIn();

  assert.equal((await home.post(editPage, editFields(once, revisionOf(home.directory, once), "Tidy the guest room", "", [["schedule", "once"], ["date", "2027-06-10"]]), admin)).status, 303);
  assert.equal((await home.post(editPage, editFields(daily, revisionOf(home.directory, daily), "Feed the cat", "", [["schedule", "once"], ["date", "2027-06-11"]]), admin)).status, 303);

  assert.deepEqual(storedDefinitions(home.directory), [
    { title: "Feed the cat", notes: "", first_date: "2027-06-11" }, { title: "Tidy the guest room", notes: "", first_date: "2027-06-10" },
  ]);
  home.clock.now += day;
  await home.page();
  assert.deepEqual(storedOccurrences(home.directory).map(({ definition_id, due_date }) => `${definition_id === daily ? "Feed the cat" : "Tidy the guest room"} ${due_date}`).sort(), [
    "Feed the cat 2027-06-10", "Feed the cat 2027-06-11", "Tidy the guest room 2027-06-10",
  ]);
});

test("editing a chore that is archived, or one not in the household, stores nothing and says so", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  const opened = revisionOf(home.directory, id);
  assert.equal((await home.post(archivePage, { chore: id }, home.admin)).status, 303);
  const archived = revisionOf(home.directory, id);

  for (const response of [home.send(`${editPage}?chore=${id}`, home.admin), home.post(editPage, editFields(id, opened, "Feed the dog", ""), home.admin),
    home.post(editPage, editFields(id, archived, "Feed the dog", ""), home.admin)]) {
    const sent = await response;
    assert.equal(sent.status, 409);
    assert.equal(errorOf(await sent.text()), "Feed the cat is archived and cannot be edited. Nothing was changed.");
  }
  for (const response of [home.send(`${editPage}?chore=missing`, home.admin), home.send(editPage, home.admin),
    home.post(editPage, editFields("missing", archived, "Feed the dog", ""), home.admin)]) {
    const sent = await response;
    assert.equal(sent.status, 404);
    assert.equal((await sent.text()).match(/<h1>([^<]*)<\/h1>/)?.[1], "Chore not found");
  }
  assert.deepEqual(storedDefinitions(home.directory), [{ title: "Feed the cat", notes: "", first_date: "2027-06-10" }]);
  assert.equal(revisionOf(home.directory, id), archived);
});

test("an edit posted while writes are paused is refused with status 503 and the form with the draft, and nothing is stored", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  const revision = revisionOf(home.directory, id);
  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });

  const refused = await home.post(editPage, editFields(id, revision, "Feed the dog", "Two scoops"), home.admin);
  const shown = editFormShown(await refused.text());

  assert.equal(refused.status, 503);
  assert.deepEqual([shown.title, shown.notes, shown.hidden], ["Feed the dog", "Two scoops", { chore: id, revision }]);
  assert.ok(shown.error);
  rmSync(join(home.directory, updateHoldFile));
  assert.deepEqual(storedDefinitions(home.directory), [{ title: "Feed the cat", notes: "", first_date: "2027-06-10" }]);
  assert.equal(revisionOf(home.directory, id), revision);
});

test("no edit page has a style element or a style attribute, and each is served with the policy of the other administration pages", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  const adminPolicy = (await home.send("/admin/profiles", home.admin)).headers.get("content-security-policy");
  assert.ok(adminPolicy);
  const revision = revisionOf(home.directory, id);

  const form = await home.send(`${editPage}?chore=${id}`, home.admin);
  const refused = await home.post(editPage, editFields(id, revision, "", ""), home.admin);
  assert.equal((await home.post(editPage, editFields(id, revision, "Feed the cats", ""), home.admin)).status, 303);
  const stale = await home.post(editPage, editFields(id, revision, "Feed the dog", ""), home.admin);
  const missing = await home.send(`${editPage}?chore=missing`, home.admin);
  assert.equal((await home.post(archivePage, { chore: id }, home.admin)).status, 303);
  const archived = await home.send(`${editPage}?chore=${id}`, home.admin);
  for (const [response, status] of [[form, 200], [refused, 400], [stale, 409], [missing, 404], [archived, 409]] as const) {
    const page = await response.text();
    assert.equal(response.status, status);
    assert.doesNotMatch(page, /<style|\sstyle=/i);
    assert.match(page, /<link rel="stylesheet" href="\/styles.css">/);
    assert.equal(response.headers.get("content-security-policy"), adminPolicy);
  }
});

const overduePage = "/admin/chores/overdue";
const skipPage = "/admin/chores/skip";
const skipAllPage = "/admin/chores/skip-all";
const unskipPage = "/admin/chores/unskip";
const historyPage = "/admin/chores/history";

function hiddenFields(form: string) {
  return Object.fromEntries(Array.from(form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g), ([, name, value]) => [name, value]));
}

/**
 * The overdue list of administration as it is read: for each chore, its title and its skip-all control, then each
 * open overdue occurrence of it with its due date, its assignee, and its skip control's name and fields.
 */
function overdueShown(page: string) {
  return Array.from(page.matchAll(/<section class="overdue-chore" aria-labelledby="overdue-chore-\d+">([\s\S]*?)<\/section>/g), ([, section]) => ({
    chore: section.match(/<h2 id="overdue-chore-\d+">([^<]*)<\/h2>/)?.[1],
    skipAll: section.match(new RegExp(`<form method="post" action="${skipAllPage}">[\\s\\S]*?<button type="submit">([^<]*)</button>`))?.[1],
    occurrences: Array.from(section.matchAll(/<li>([\s\S]*?)<\/li>/g), ([, item]) => ({
      due: item.match(/<span class="chore-due">([\s\S]*?)<\/span>/)?.[1].replace(/<[^>]+>/g, ""),
      assignee: item.match(/<span class="chore-assignment">([^<]*)<\/span>/)?.[1],
      control: item.match(/<button type="submit" aria-label="([^"]+)">Skip<\/button>/)?.[1],
      fields: hiddenFields(item),
    })),
  }));
}

/**
 * Chore history as it is read: the month it shows, each entry with its due date, its chore, its assignee, its state in
 * words and, for a skipped one, its undo control, the links to the months either side, and the chore it is narrowed to.
 */
function historyShown(page: string) {
  const list = page.match(/<ul class="chore-history" aria-labelledby="chore-history-month">([\s\S]*?)<\/ul>/)?.[1] ?? "";
  return {
    month: page.match(/<h2 id="chore-history-month">([^<]*)<\/h2>/)?.[1],
    entries: Array.from(list.matchAll(/<li class="[a-z]+">([\s\S]*?)<\/li>/g), ([, item]) => {
      const undo = item.match(/<button type="submit" aria-label="([^"]+)">Undo skip<\/button>/)?.[1];
      return {
        date: item.match(/<span class="chore-due"><time datetime="([^"]+)">/)?.[1],
        title: item.match(/<span class="chore-title">([^<]*)<\/span>/)?.[1],
        assignee: item.match(/<span class="chore-assignment">([^<]*)<\/span>/)?.[1],
        status: item.match(/<span class="chore-status">([\s\S]*?)<\/span>/)?.[1].replace(/<[^>]+>/g, ""),
        ...(undo ? { undo, fields: hiddenFields(item) } : {}),
      };
    }),
    text: list.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
    steps: Object.fromEntries(Array.from(page.matchAll(/<a href="([^"]+)">(Previous month|Next month)<\/a>/g), ([, href, label]) => [label, href.replaceAll("&amp;", "&")])),
    narrowedTo: page.match(/<option value="([^"]*)" selected>/)?.[1],
    empty: page.match(/<p>(No chore occurrence was due in [^<]*)<\/p>/)?.[1],
    error: errorOf(page),
  };
}

/** Each stored occurrence's chore title, due date, completion instant and skipping instant, by date then title. */
function occurrenceStates(directory: string) {
  return withDatabase(directory, (database) => database.prepare(`
    SELECT title, due_date, completed_at, skipped_at FROM chore_occurrences JOIN chore_definitions ON id = definition_id ORDER BY due_date, title
  `).all().map(({ title, due_date, completed_at, skipped_at }) => [title, due_date, completed_at, skipped_at]));
}

test("the overdue list of administration shows each open overdue occurrence under its chore, with its assignee, its due date and a skip control named after the chore and the due date, and neither today's occurrence nor a completed one", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  home.clock.now += day;
  const plants = await home.create("Water the plants");
  // Sunday, June 13: Feed the cat is overdue on June 10, 11 and 12, of which June 11 is completed, and Water the plants on June 11 and 12.
  home.clock.now += 2 * day;
  assert.equal((await home.complete(cat, "2027-06-11")).status, 303);

  const response = await home.send(overduePage, await home.signIn());

  assert.equal(response.status, 200);
  const occurrence = (title: string, chore: string, date: string, due: string) => ({
    due: `Due ${due}`, assignee: "Household", control: `Skip ${title}, Household, due ${due}`, fields: { chore, date },
  });
  assert.deepEqual(overdueShown(await response.text()), [{
    chore: "Feed the cat", skipAll: "Skip all 2 overdue occurrences of Feed the cat", occurrences: [
      occurrence("Feed the cat", cat, "2027-06-10", "Thursday, June 10, 2027"), occurrence("Feed the cat", cat, "2027-06-12", "Saturday, June 12, 2027"),
    ],
  }, {
    chore: "Water the plants", skipAll: "Skip all 2 overdue occurrences of Water the plants", occurrences: [
      occurrence("Water the plants", plants, "2027-06-11", "Friday, June 11, 2027"), occurrence("Water the plants", plants, "2027-06-12", "Saturday, June 12, 2027"),
    ],
  }]);
  assert.match(await (await home.send(definitionsPage, await home.signIn())).text(),
    /<p class="actions"><a href="\/admin\/chores\/overdue">Overdue chores<\/a> <a href="\/admin\/chores\/history">Chore history<\/a><\/p>/);
});

test("with no overdue occurrence, the overdue list says so", async (t) => {
  const home = await choresHousehold(t);
  await home.create("Feed the cat");

  const page = await (await home.send(overduePage, await home.signIn())).text();

  assert.deepEqual(overdueShown(page), []);
  assert.match(page, /<p>No chore occurrence is overdue\.<\/p>/);
});

test("skipping an overdue occurrence stores it as skipped; the chores page read on that date shows it marked skipped in words with no completion control, and the page read on the next date does not show it", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  home.clock.now += 2 * day;

  const skipped = await home.post(skipPage, { chore: cat, date: "2027-06-10" }, await home.signIn());

  assert.equal(skipped.status, 303);
  assert.equal(skipped.headers.get("location"), overduePage);
  assert.deepEqual(occurrenceStates(home.directory), [
    ["Feed the cat", "2027-06-10", null, thursdayNoon + 2 * day], ["Feed the cat", "2027-06-11", null, null], ["Feed the cat", "2027-06-12", null, null],
  ]);
  const shown = choresShown(await home.page());
  assert.deepEqual(shown.overdue, [{
    title: "Feed the cat", assignee: "Household", due: "Due Thursday, June 10, 2027", state: "Skipped", control: "", fields: {},
  }, {
    title: "Feed the cat", assignee: "Household", due: "Due Friday, June 11, 2027", state: "Overdue",
    control: "Complete Feed the cat, Household, due Friday, June 11, 2027", fields: { chore: cat, date: "2027-06-11", state: "completed" },
  }]);
  assert.deepEqual(overdueShown(await (await home.send(overduePage, await home.signIn())).text())[0].occurrences.map(({ fields }) => fields.date), ["2027-06-11"]);
  // A second skip of it changes nothing.
  assert.equal((await home.post(skipPage, { chore: cat, date: "2027-06-10" }, await home.signIn())).status, 303);
  assert.equal(occurrenceStates(home.directory)[0][3], thursdayNoon + 2 * day);

  // Sunday, June 13, at 1 AM.
  home.clock.now += 13 * hour;
  const next = choresShown(await home.page());
  assert.equal(next.heading, "Today, Sunday, June 13, 2027");
  assert.deepEqual(next.overdue.map(({ due, state }) => [due, state]), [["Due Friday, June 11, 2027", "Overdue"], ["Due Saturday, June 12, 2027", "Overdue"]]);
});

test("a skip post for an occurrence due today, for a completed occurrence, for one that does not exist, or without an administrator session, stores nothing", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  home.clock.now += 2 * day;
  assert.equal((await home.complete(cat, "2027-06-11")).status, 303);
  const before = occurrenceStates(home.directory);

  for (const [date, why] of [["2027-06-12", "due today"], ["2027-06-11", "completed"], ["2027-06-09", "no occurrence"]]) {
    const refused = await home.post(skipPage, { chore: cat, date }, await home.signIn());
    const page = await refused.text();
    assert.equal(refused.status, 404, why);
    assert.equal(errorOf(page), "That chore occurrence is not overdue and open, so nothing was skipped.", why);
    assert.deepEqual(overdueShown(page)[0].occurrences.map(({ fields }) => fields.date), ["2027-06-10"], why);
  }
  for (const cookie of ["", home.wall]) {
    const refused = await home.post(skipPage, { chore: cat, date: "2027-06-10" }, cookie);
    assert.equal(refused.status, 403);
    assert.equal((await refused.text()).match(/<h1>([^<]*)<\/h1>/)?.[1], "Administrator access required");
    assert.equal((await home.post(skipAllPage, { chore: cat }, cookie)).status, 403);
  }
  assert.deepEqual(occurrenceStates(home.directory), before);
});

test("skip-all for one chore skips every open overdue occurrence of that chore and leaves today's occurrence, completed occurrences and other chores' occurrences as they were", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  await home.create("Water the plants");
  home.clock.now += 3 * day;
  assert.equal((await home.complete(cat, "2027-06-11")).status, 303);

  const skipped = await home.post(skipAllPage, { chore: cat }, await home.signIn());

  assert.equal(skipped.status, 303);
  assert.equal(skipped.headers.get("location"), overduePage);
  const at = thursdayNoon + 3 * day;
  assert.deepEqual(occurrenceStates(home.directory), [
    ["Feed the cat", "2027-06-10", null, at], ["Water the plants", "2027-06-10", null, null],
    ["Feed the cat", "2027-06-11", at, null], ["Water the plants", "2027-06-11", null, null],
    ["Feed the cat", "2027-06-12", null, at], ["Water the plants", "2027-06-12", null, null],
    ["Feed the cat", "2027-06-13", null, null], ["Water the plants", "2027-06-13", null, null],
  ]);
  assert.deepEqual(overdueShown(await (await home.send(overduePage, await home.signIn())).text()).map(({ chore }) => chore), ["Water the plants"]);
  assert.equal((await home.post(skipAllPage, { chore: "missing" }, await home.signIn())).status, 404);
});

test("undoing a skip returns the occurrence to open, and the chores page shows it as overdue again with a completion control", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  home.clock.now += 2 * day;
  assert.equal((await home.post(skipPage, { chore: cat, date: "2027-06-10" }, await home.signIn())).status, 303);
  const history = historyShown(await (await home.send(historyPage, await home.signIn())).text());
  const entry = history.entries.find(({ date }) => date === "2027-06-10");
  assert.equal(entry?.undo, "Undo skip of Feed the cat, Household, due Thursday, June 10, 2027");

  const undone = await home.post(unskipPage, entry?.fields ?? {}, await home.signIn());

  assert.equal(undone.status, 303);
  assert.equal(undone.headers.get("location"), `${historyPage}?month=2027-06`);
  assert.deepEqual(occurrenceStates(home.directory)[0], ["Feed the cat", "2027-06-10", null, null]);
  assert.deepEqual(choresShown(await home.page()).overdue[0], {
    title: "Feed the cat", assignee: "Household", due: "Due Thursday, June 10, 2027", state: "Overdue",
    control: "Complete Feed the cat, Household, due Thursday, June 10, 2027", fields: { chore: cat, date: "2027-06-10", state: "completed" },
  });
  // An undo for an occurrence that is not skipped, or without an administrator session, changes nothing.
  assert.equal((await home.post(unskipPage, { chore: cat, date: "2027-06-10" }, await home.signIn())).status, 303);
  assert.equal((await home.complete(cat, "2027-06-11")).status, 303);
  const refused = await home.post(unskipPage, { chore: cat, date: "2027-06-11" }, await home.signIn());
  assert.equal(refused.status, 404);
  assert.equal(historyShown(await refused.text()).error, "That chore occurrence is not skipped, so nothing was changed.");
  assert.equal((await home.post(skipPage, { chore: cat, date: "2027-06-10" }, await home.signIn())).status, 303);
  assert.equal((await home.post(unskipPage, { chore: cat, date: "2027-06-10" }, home.wall)).status, 403);
  assert.equal(occurrenceStates(home.directory)[0][3], thursdayNoon + 2 * day);
});

test("a completion or undo post from a wall display for a skipped occurrence stores nothing and answers with the chores page as it stands", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  home.clock.now += day;
  assert.equal((await home.post(skipPage, { chore: cat, date: "2027-06-10" }, await home.signIn())).status, 303);
  const before = occurrenceStates(home.directory);

  for (const state of ["completed", "open"]) {
    const refused = await home.complete(cat, "2027-06-10", state);
    const shown = choresShown(await refused.text());
    assert.equal(refused.status, 409, state);
    assert.equal(shown.error, "That chore occurrence was skipped, so nothing was recorded.");
    assert.deepEqual(shown.overdue.map(({ due, state, control }) => [due, state, control]), [["Due Thursday, June 10, 2027", "Skipped", ""]]);
    assert.deepEqual(shown.occurrences.map(({ fields }) => fields.date), ["2027-06-11"]);
  }
  assert.deepEqual(occurrenceStates(home.directory), before);
});

test("history for a month lists each occurrence due in it, newest first, with its chore title, assignee and status: completed with the completion time in the household timezone, skipped, overdue or due", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  // Completed at 9 PM on June 10 in America/Chicago, which is already June 11 in UTC.
  home.clock.now += 9 * hour;
  assert.equal((await home.complete(cat, "2027-06-10")).status, 303);
  home.clock.now += 15 * hour;
  const plants = await home.create("Water the plants");
  home.clock.now += 2 * day;
  assert.equal((await home.post(skipPage, { chore: cat, date: "2027-06-11" }, await home.signIn())).status, 303);
  assert.equal((await home.complete(plants, "2027-06-13")).status, 303);

  const response = await home.send(historyPage, await home.signIn());
  const history = historyShown(await response.text());

  assert.equal(response.status, 200);
  assert.equal(history.month, "June 2027");
  assert.deepEqual(history.entries.map(({ undo, fields, ...entry }) => entry), [
    { date: "2027-06-13", title: "Feed the cat", assignee: "Household", status: "Due" },
    { date: "2027-06-13", title: "Water the plants", assignee: "Household", status: "Completed Sunday, June 13, 2027 at 12:00 PM" },
    { date: "2027-06-12", title: "Feed the cat", assignee: "Household", status: "Overdue" },
    { date: "2027-06-12", title: "Water the plants", assignee: "Household", status: "Overdue" },
    { date: "2027-06-11", title: "Feed the cat", assignee: "Household", status: "Skipped" },
    { date: "2027-06-11", title: "Water the plants", assignee: "Household", status: "Overdue" },
    { date: "2027-06-10", title: "Feed the cat", assignee: "Household", status: "Completed Thursday, June 10, 2027 at 9:00 PM" },
  ]);
  assert.deepEqual(historyShown(await (await home.send(`${historyPage}?month=2027-05`, await home.signIn())).text()), {
    month: "May 2027", entries: [], text: "", steps: { "Previous month": `${historyPage}?month=2027-04`, "Next month": `${historyPage}?month=2027-06` },
    narrowedTo: undefined, empty: "No chore occurrence was due in May 2027.", error: undefined,
  });
});

test("in history, a skipped occurrence reads as skipped and a completed one as completed, in words, and one completed and then undone reads as overdue or due with no completion time", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  home.clock.now += 3 * day;
  for (const date of ["2027-06-12", "2027-06-13"]) {
    assert.equal((await home.complete(cat, date)).status, 303);
    assert.equal((await home.complete(cat, date, "open")).status, 303);
  }
  assert.equal((await home.complete(cat, "2027-06-11")).status, 303);
  assert.equal((await home.post(skipPage, { chore: cat, date: "2027-06-10" }, await home.signIn())).status, 303);

  const history = historyShown(await (await home.send(historyPage, await home.signIn())).text());

  assert.deepEqual(history.entries.map(({ date, status }) => [date, status]), [
    ["2027-06-13", "Due"], ["2027-06-12", "Overdue"], ["2027-06-11", "Completed Sunday, June 13, 2027 at 12:00 PM"], ["2027-06-10", "Skipped"],
  ]);
});

test("history contains no statement of who completed or skipped an occurrence", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  home.clock.now += day;
  assert.equal((await home.complete(cat, "2027-06-11")).status, 303);
  assert.equal((await home.post(skipPage, { chore: cat, date: "2027-06-10" }, await home.signIn())).status, 303);

  const history = historyShown(await (await home.send(historyPage, await home.signIn())).text());

  assert.equal(history.text,
    "Friday, June 11, 2027 Feed the cat Household Completed Friday, June 11, 2027 at 12:00 PM Thursday, June 10, 2027 Feed the cat Household Skipped Undo skip");
  assert.doesNotMatch(history.text, /\b(?:by|who|administrator|wall display|display|household member)\b/i);
});

test("history narrowed to one chore shows only its occurrences, and the links to the previous and next month keep the narrowing", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  await home.create("Water the plants");
  // Thursday, July 1, 2027.
  home.clock.now += 21 * day;

  const response = await home.send(`${historyPage}?month=2027-06&chore=${cat}`, await home.signIn());
  const history = historyShown(await response.text());

  assert.equal(response.status, 200);
  assert.equal(history.narrowedTo, cat);
  assert.equal(history.entries.length, 21);
  assert.deepEqual(new Set(history.entries.map(({ title }) => title)), new Set(["Feed the cat"]));
  assert.deepEqual(history.steps, {
    "Previous month": `${historyPage}?month=2027-05&chore=${cat}`, "Next month": `${historyPage}?month=2027-07&chore=${cat}`,
  });
  const next = historyShown(await (await home.send(history.steps["Next month"], await home.signIn())).text());
  assert.deepEqual(next.entries.map(({ date, title, status }) => [date, title, status]), [["2027-07-01", "Feed the cat", "Due"]]);
  assert.equal(next.narrowedTo, cat);
  assert.deepEqual(next.steps, { "Previous month": `${historyPage}?month=2027-06&chore=${cat}` });
  // An undo of a skip from narrowed history returns to it narrowed.
  assert.equal((await home.post(skipPage, { chore: cat, date: "2027-06-15" }, await home.signIn())).status, 303);
  const narrowed = historyShown(await (await home.send(`${historyPage}?month=2027-06&chore=${cat}`, await home.signIn())).text());
  const undo = narrowed.entries.find(({ date }) => date === "2027-06-15")?.fields ?? {};
  assert.equal((await home.post(unskipPage, undo, await home.signIn())).headers.get("location"), `${historyPage}?month=2027-06&chore=${cat}`);
});

test("an archived chore's occurrences appear in history, and it can be chosen to narrow history to", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  home.clock.now += day;
  assert.equal((await home.post(archivePage, { chore: cat }, await home.signIn())).status, 303);
  home.clock.now += 2 * day;

  const page = await (await home.send(historyPage, await home.signIn())).text();

  assert.deepEqual(historyShown(page).entries.map(({ date, title, status }) => [date, title, status]), [
    ["2027-06-11", "Feed the cat", "Overdue"], ["2027-06-10", "Feed the cat", "Overdue"],
  ]);
  assert.match(page, new RegExp(`<option value="${cat}">Feed the cat \\(archived\\)</option>`));
});

test("history and the overdue list requested without an administrator session show no chore", async (t) => {
  const home = await choresHousehold(t);
  await home.create("Feed the cat");
  home.clock.now += day;

  for (const cookie of ["", home.wall]) {
    for (const path of [historyPage, `${historyPage}?month=2027-06`, overduePage]) {
      const response = await home.send(path, cookie);
      const page = await response.text();
      assert.equal(response.status, 403, path);
      assert.equal(page.match(/<h1>([^<]*)<\/h1>/)?.[1], "Administrator access required");
      assert.doesNotMatch(page, /Feed the cat/);
    }
  }
});

test("a skip, a skip-all or an undo of a skip posted while writes are paused is refused with status 503, and nothing is stored", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  home.clock.now += 2 * day;
  assert.equal((await home.post(skipPage, { chore: cat, date: "2027-06-10" }, await home.signIn())).status, 303);
  const before = occurrenceStates(home.directory);
  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });

  for (const [path, fields] of [[skipPage, { chore: cat, date: "2027-06-11" }], [skipAllPage, { chore: cat }], [unskipPage, { chore: cat, date: "2027-06-10" }]] as const) {
    const refused = await home.post(path, fields, await home.signIn());
    assert.equal(refused.status, 503, path);
    assert.ok(errorOf(await refused.text()), path);
  }

  rmSync(join(home.directory, updateHoldFile));
  assert.deepEqual(occurrenceStates(home.directory), before);
});

test("no overdue list or history page has a style element or a style attribute, and each is served with the policy of the other administration pages", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  home.clock.now += day;
  const adminPolicy = (await home.send("/admin/profiles", await home.signIn())).headers.get("content-security-policy");
  assert.ok(adminPolicy);

  const overdue = await home.send(overduePage, await home.signIn());
  const refused = await home.post(skipPage, { chore: cat, date: "2027-06-11" }, await home.signIn());
  assert.equal((await home.post(skipPage, { chore: cat, date: "2027-06-10" }, await home.signIn())).status, 303);
  const history = await home.send(historyPage, await home.signIn());
  assert.equal((await home.complete(cat, "2027-06-11")).status, 303);
  const notSkipped = await home.post(unskipPage, { chore: cat, date: "2027-06-11" }, await home.signIn());
  assert.equal(notSkipped.status, 404);
  for (const response of [overdue, refused, history, notSkipped]) {
    const page = await response.text();
    assert.doesNotMatch(page, /<style|\sstyle=/i);
    assert.match(page, /<link rel="stylesheet" href="\/styles.css">/);
    assert.equal(response.headers.get("content-security-policy"), adminPolicy);
  }
});

test("a database from before chores is brought forward at start: it has both chore tables and every event it held, and opening it again changes nothing", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-19"));
  const events = () => withDatabase(directory, (database) => database.prepare("SELECT * FROM native_calendar_events ORDER BY id").all().map((row) => ({ ...row })));
  const held = events();
  assert.ok(held.length > 0);

  openAdministration({ directory, origin, passwordCost: recordedPasswordCost }).close();
  const tables = withDatabase(directory, (database) => database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'chore%' ORDER BY name").all().map(({ name }) => name));
  const dump = withDatabase(directory, (database) => databaseDump(database));
  openAdministration({ directory, origin, passwordCost: recordedPasswordCost }).close();

  assert.deepEqual(tables, ["chore_definitions", "chore_occurrences"]);
  assert.deepEqual(events(), held);
  assert.equal(withDatabase(directory, (database) => databaseDump(database)), dump);
});

test("the recorded database at the schema version of chores serves today's occurrence of its chore, and catches it up to today", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 5, 11, 17) });
  t.after(() => mock.timers.reset());
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-20"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  const shown = choresShown(await (await app.handle(new Request(origin + chores, { headers: { Cookie: recordedWall } }))).text());

  assert.deepEqual(shown.occurrences.map(({ title, fields }) => [title, fields.date, fields.state]), [["Feed the cat", "2027-06-11", "completed"]]);
  assert.deepEqual(storedOccurrences(directory).map(({ due_date, completed_at }) => [due_date, completed_at]), [
    ["2027-06-08", 1812459600000], ["2027-06-09", null], ["2027-06-10", null], ["2027-06-11", null],
  ]);
});

test("a database from before chore schedules is brought forward at start with every chore and occurrence it held unchanged, its chore scheduled every day", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 5, 10, 17) });
  t.after(() => mock.timers.reset());
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-20"));
  const rows = (table: string, columns: string) => withDatabase(directory, (database) =>
    database.prepare(`SELECT ${columns} FROM ${table} ORDER BY 1, 2`).all().map((row) => ({ ...row })));
  const definitionColumns = "id, title, notes, first_date, caught_up_to, revision";
  const held = { definitions: rows("chore_definitions", definitionColumns), occurrences: rows("chore_occurrences", "definition_id, due_date, completed_at") };
  assert.equal(held.occurrences.length, 3);

  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  assert.deepEqual({ definitions: rows("chore_definitions", definitionColumns), occurrences: rows("chore_occurrences", "definition_id, due_date, completed_at") }, held);
  assert.deepEqual(rows("chore_definitions", "schedule, weekdays"), [{ schedule: "daily", weekdays: "" }]);
  const shown = choresShown(await (await app.handle(new Request(origin + chores, { headers: { Cookie: recordedWall } }))).text());
  assert.deepEqual(shown.occurrences.map(({ title, fields }) => [title, fields.date]), [["Feed the cat", "2027-06-10"]]);
  assert.deepEqual(shown.overdue.map(({ title, fields }) => [title, fields.date]), [["Feed the cat", "2027-06-09"]]);
});

test("the recorded database at the schema version of chore schedules serves each chore on the dates its schedule falls on", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 5, 13, 17) });
  t.after(() => mock.timers.reset());
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-21"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  const shown = choresShown(await (await app.handle(new Request(origin + chores, { headers: { Cookie: recordedWall } }))).text());

  assert.equal(shown.heading, "Today, Sunday, June 13, 2027");
  assert.deepEqual(shown.occurrences.map(({ title }) => title), ["Feed the cat", "Tidy the spare room"]);
  assert.deepEqual(shown.overdue.map(({ title, fields }) => [title, fields.date]), [
    ["Feed the cat", "2027-06-09"], ["Feed the cat", "2027-06-10"], ["Take the bins out", "2027-06-10"], ["Feed the cat", "2027-06-11"], ["Feed the cat", "2027-06-12"],
  ]);
});

test("a database from before chore archival is brought forward at start with every chore and occurrence it held unchanged, and none of its chores archived", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 5, 10, 17) });
  t.after(() => mock.timers.reset());
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-21"));
  const rows = (table: string, columns: string) => withDatabase(directory, (database) =>
    database.prepare(`SELECT ${columns} FROM ${table} ORDER BY 1, 2`).all().map((row) => ({ ...row })));
  const definitionColumns = "id, title, notes, first_date, caught_up_to, revision, schedule, weekdays";
  const held = { definitions: rows("chore_definitions", definitionColumns), occurrences: rows("chore_occurrences", "definition_id, due_date, completed_at") };
  assert.equal(held.definitions.length, 3);

  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  assert.deepEqual({ definitions: rows("chore_definitions", definitionColumns), occurrences: rows("chore_occurrences", "definition_id, due_date, completed_at") }, held);
  assert.deepEqual(rows("chore_definitions", "archived_on, id"), held.definitions.map(({ id }) => ({ archived_on: null, id })));
});

test("the recorded database at the schema version of chore archival serves its archived chore's open occurrence as overdue, creates no later one, and lists it as archived", async (t) => {
  // Monday, June 14, 2027: Take the bins out, archived on June 10, would fall on it.
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 5, 14, 17) });
  t.after(() => mock.timers.reset());
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-22"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  const shown = choresShown(await (await app.handle(new Request(origin + chores, { headers: { Cookie: recordedWall } }))).text());

  assert.deepEqual(shown.occurrences.map(({ title }) => title), ["Feed the cat"]);
  assert.ok(shown.overdue.some(({ title, fields }) => title === "Take the bins out" && fields.date === "2027-06-10"));
  assert.deepEqual(withDatabase(directory, (database) => database.prepare(
    "SELECT due_date FROM chore_occurrences JOIN chore_definitions ON id = definition_id WHERE title = 'Take the bins out'",
  ).all().map(({ due_date }) => due_date)), ["2027-06-10"]);
  assert.deepEqual(withDatabase(directory, (database) => database.prepare("SELECT title, archived_on FROM chore_definitions WHERE archived_on IS NOT NULL").all()
    .map((row) => ({ ...row }))), [{ title: "Take the bins out", archived_on: "2027-06-10" }]);
});

test("a database from before skipped chore occurrences is brought forward at start with every chore and occurrence it held unchanged, and none of its occurrences skipped", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 5, 10, 17) });
  t.after(() => mock.timers.reset());
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-22"));
  const rows = (table: string, columns: string) => withDatabase(directory, (database) =>
    database.prepare(`SELECT ${columns} FROM ${table} ORDER BY 1, 2`).all().map((row) => ({ ...row })));
  const definitionColumns = "id, title, notes, first_date, caught_up_to, revision, schedule, weekdays, archived_on";
  const occurrenceColumns = "definition_id, due_date, completed_at";
  const held = { definitions: rows("chore_definitions", definitionColumns), occurrences: rows("chore_occurrences", occurrenceColumns) };
  assert.equal(held.occurrences.length, 4);

  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  assert.deepEqual({ definitions: rows("chore_definitions", definitionColumns), occurrences: rows("chore_occurrences", occurrenceColumns) }, held);
  assert.deepEqual(rows("chore_occurrences", "definition_id, due_date, skipped_at"), held.occurrences.map(({ definition_id, due_date }) => ({ definition_id, due_date, skipped_at: null })));
});

test("the recorded database at the schema version of skipped chore occurrences serves its skipped occurrence as skipped, with no completion control, on the date it was skipped", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2027, 5, 10, 17) });
  t.after(() => mock.timers.reset());
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-23"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  const shown = choresShown(await (await app.handle(new Request(origin + chores, { headers: { Cookie: recordedWall } }))).text());

  assert.deepEqual(shown.overdue.map(({ title, due, state, control }) => [title, due, state, control]), [
    ["Feed the cat", "Due Wednesday, June 9, 2027", "Skipped", ""],
  ]);
});

/** The chore module on a household database of its own, each read and change in its own transaction. */
function choreModule() {
  const database = new DatabaseSync(":memory:");
  migrateHouseholdDatabase(database, householdMigrations);
  const module = prepareChores(database);
  const inTransaction = <Result>(operation: () => Result) => {
    database.exec("BEGIN IMMEDIATE");
    try {
      return operation();
    } finally {
      database.exec("COMMIT");
    }
  };
  return {
    database, module, inTransaction,
    create(draft: Partial<ChoreDraft>, today: string) {
      const created = inTransaction(() => module.create({ title: "Feed the cat", notes: "", schedule: "daily", date: "", weekdays: [], assignee: "household", ...draft }, today, []));
      assert.equal(created.status, "created");
      return created.status === "created" ? created.id : "";
    },
    /** The household on a date in a timezone, as the caller of the module gives it. */
    household(today: string, timezone = "America/Chicago"): HouseholdToday {
      const householdDate = calendarDateFormat(timezone);
      return { today, dateAt: (instant) => householdDate.format(instant) };
    },
    dates(definition?: string) {
      return database.prepare("SELECT due_date FROM chore_occurrences WHERE :definition IS NULL OR definition_id = :definition ORDER BY due_date")
        .all({ definition: definition ?? null }).map(({ due_date }) => due_date);
    },
  };
}

test("catching up across a year boundary creates an occurrence on each date a schedule falls on, for each kind of schedule, however the range is read", async (t) => {
  // From Tuesday, December 28, 2027 through Monday, January 3, 2028, which takes in a Saturday, January 1.
  const rows: { name: string; draft: Partial<ChoreDraft>; reads: string[]; dates: string[] }[] = [
    { name: "every day", draft: { schedule: "daily" }, reads: ["2028-01-03"],
      dates: ["2027-12-28", "2027-12-29", "2027-12-30", "2027-12-31", "2028-01-01", "2028-01-02", "2028-01-03"] },
    { name: "every day, read on each date", draft: { schedule: "daily" },
      reads: ["2027-12-28", "2027-12-29", "2027-12-30", "2027-12-31", "2028-01-01", "2028-01-02", "2028-01-03"],
      dates: ["2027-12-28", "2027-12-29", "2027-12-30", "2027-12-31", "2028-01-01", "2028-01-02", "2028-01-03"] },
    { name: "every week on Monday and Saturday", draft: { schedule: "weekly", weekdays: ["saturday", "monday"] }, reads: ["2028-01-03"],
      dates: ["2028-01-01", "2028-01-03"] },
    { name: "every week on Tuesday and Friday, read either side of the year", draft: { schedule: "weekly", weekdays: ["tuesday", "friday"] },
      reads: ["2027-12-30", "2028-01-02", "2028-01-03"], dates: ["2027-12-28", "2027-12-31"] },
    { name: "every week on Sunday, read before the first Sunday", draft: { schedule: "weekly", weekdays: ["sunday"] },
      reads: ["2027-12-31", "2028-01-03"], dates: ["2028-01-02"] },
    { name: "once on New Year's Day", draft: { schedule: "once", date: "2028-01-01" }, reads: ["2028-01-03"], dates: ["2028-01-01"] },
    { name: "once on New Year's Day, read on the dates before it and on it", draft: { schedule: "once", date: "2028-01-01" },
      reads: ["2027-12-30", "2027-12-31", "2028-01-01", "2028-01-02"], dates: ["2028-01-01"] },
    { name: "once on its first date", draft: { schedule: "once", date: "2027-12-28" }, reads: ["2028-01-03"], dates: ["2027-12-28"] },
  ];
  for (const { name, draft, reads, dates } of rows) {
    await t.test(name, () => {
      const chores = choreModule();
      const id = chores.create(draft, "2027-12-28");
      for (const today of reads) chores.inTransaction(() => chores.module.shown(chores.household(today)));
      assert.deepEqual(chores.dates(id), dates);
      chores.database.close();
    });
  }
});

test("archiving a definition catches it up to the date of archival first, and from then on catching up creates no occurrence of it, while the definitions read give its date of archival", () => {
  const chores = choreModule();
  const archived = chores.create({}, "2027-06-10");
  const current = chores.create({ title: "Water the plants" }, "2027-06-10");

  assert.deepEqual(chores.inTransaction(() => chores.module.archive(archived, "2027-06-12")), { status: "archived" });
  assert.deepEqual(chores.dates(archived), ["2027-06-10", "2027-06-11", "2027-06-12"]);
  chores.inTransaction(() => chores.module.shown(chores.household("2027-06-15")));

  assert.deepEqual(chores.dates(archived), ["2027-06-10", "2027-06-11", "2027-06-12"]);
  assert.equal(chores.dates(current).length, 6);
  assert.deepEqual(chores.inTransaction(() => chores.module.definitions("2027-06-15")).map(({ title, archivedOn }) => [title, archivedOn]), [
    ["Feed the cat", "2027-06-12"], ["Water the plants", undefined],
  ]);
  assert.deepEqual(chores.inTransaction(() => chores.module.archive(archived, "2027-06-15")), { status: "already-archived", title: "Feed the cat" });
  assert.deepEqual(chores.inTransaction(() => chores.module.archive("missing", "2027-06-15")), { status: "missing" });
  assert.throws(() => chores.module.archive(current, "2027-06-15"), /inside a transaction/);
  chores.database.close();
});

test("catching up creates nothing and removes nothing when the household date moves backwards, and a date already caught up to is not visited again", () => {
  const chores = choreModule();
  chores.create({}, "2027-06-10");
  const shown = (today: string) => chores.inTransaction(() => chores.module.shown(chores.household(today))).map(({ date }) => date);

  assert.deepEqual(shown("2027-06-12"), ["2027-06-12", "2027-06-10", "2027-06-11"]);
  assert.deepEqual(chores.dates(), ["2027-06-10", "2027-06-11", "2027-06-12"]);
  chores.database.prepare("DELETE FROM chore_occurrences WHERE due_date = '2027-06-11'").run();

  // Back to June 11: nothing shown for a date whose occurrence is gone or that is later, and nothing created or removed.
  assert.deepEqual(shown("2027-06-11"), ["2027-06-10"]);
  assert.deepEqual(shown("2027-06-12"), ["2027-06-12", "2027-06-10"]);
  assert.deepEqual(chores.dates(), ["2027-06-10", "2027-06-12"]);
  assert.throws(() => chores.module.shown(chores.household("2027-06-13")), /inside a transaction/);
  chores.database.close();
});

test("with the household timezone changed between two reads, occurrences created before the change keep their dates and the next ones are dated by the new timezone", () => {
  const chores = choreModule();
  const formatted = (instant: number, timezone: string) => chores.household(calendarDateFormat(timezone).format(instant), timezone);
  // Thursday, June 10, 2027, at noon in America/Chicago, which is already 7 AM on June 11 in Pacific/Kiritimati.
  const id = chores.create({}, "2027-06-10");
  const completed = chores.inTransaction(() => chores.module.setCompletion(id, "2027-06-10", "completed", formatted(thursdayNoon, "America/Chicago"), thursdayNoon));
  assert.equal(completed.status, "changed");

  const read = (instant: number, timezone: string) =>
    chores.inTransaction(() => chores.module.shown(formatted(instant, timezone))).map(({ date, completedAt }) => [date, completedAt ?? null]);
  assert.deepEqual(read(thursdayNoon + hour, "Pacific/Kiritimati"), [["2027-06-11", null], ["2027-06-10", thursdayNoon]]);
  // A day on, it is June 12 in the new timezone while it would still be June 11 in the old one.
  assert.deepEqual(read(thursdayNoon + day, "Pacific/Kiritimati"), [["2027-06-12", null], ["2027-06-11", null]]);

  assert.deepEqual(chores.database.prepare("SELECT due_date, completed_at FROM chore_occurrences ORDER BY due_date").all().map((row) => ({ ...row })), [
    { due_date: "2027-06-10", completed_at: thursdayNoon }, { due_date: "2027-06-11", completed_at: null }, { due_date: "2027-06-12", completed_at: null },
  ]);
  chores.database.close();
});

test("the chore module makes no outbound request: it imports no network module and calls nothing that reaches the network", () => {
  for (const file of ["chores.ts", "chores-view.ts"]) {
    const text = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    const imported = Array.from(text.matchAll(/^import [^;]*? from "([^"]+)";/gm), ([, from]) => from);
    assert.deepEqual(imported.filter((from) => !from.startsWith("./")).sort(), file === "chores.ts" ? ["node:crypto", "node:sqlite"] : [], file);
    assert.doesNotMatch(text, /\bfetch\(|XMLHttpRequest|WebSocket|node:(?:http|https|net|tls|dgram|dns)\b/, file);
  }
});

// --- The calendar view the chores page carries, as the lists and meals pages do (owner's rulings on spec #81's
// flow-down into spec #85: the last view is kept in the address, and a lost connection returns to it) ---

const weekQuery = "view=week&date=2027-06-10";
const weekAddress = "/wall/calendar?" + weekQuery;

/** Every address a page links to or posts a form to, as the browser reads it. */
function addressesOf(page: string) {
  const unescape = (value: string) => value.replaceAll("&amp;", "&");
  return [
    ...Array.from(page.matchAll(/<a[^>]*\shref="([^"]+)"/g), ([, href]) => unescape(href)),
    ...Array.from(page.matchAll(/<form method="post" action="([^"]+)"/g), ([, action]) => unescape(action)),
  ];
}

/** The navigation bar's links, by what each says. */
function navigationLinks(page: string) {
  const bar = page.match(/<nav class="navigation-bar"[\s\S]*?<\/nav>/)?.[0] ?? "";
  return Object.fromEntries(linksOf(bar).map(({ name, href }) => [name, href]));
}

test("the navigation bar of a week view leads to Chores with that week, and every address of the chores page carries it: Calendar leads back to the week, and Complete and Undo return to the chores page with it", async (t) => {
  const home = await choresHousehold(t);
  const id = await home.create("Feed the cat");
  assert.equal(navigationLinks(await home.page(weekAddress)).Chores, chores + "?" + weekQuery);

  const page = await home.page(chores + "?" + weekQuery);
  assert.deepEqual(navigationLinks(page), {
    Calendar: weekAddress, Chores: chores + "?" + weekQuery, Lists: "/wall/lists?" + weekQuery, Meals: "/wall/meals?" + weekQuery,
    About: "/about?" + weekQuery,
  });
  assert.deepEqual(addressesOf(page).filter((address) => address.startsWith(completion)), [completion + "?" + weekQuery]);
  for (const state of ["completed", "open"]) {
    const answered = await home.post(completion + "?" + weekQuery, { chore: id, date: "2027-06-10", state }, home.wall);
    assert.equal(answered.status, 303, state);
    assert.equal(answered.headers.get("location"), chores + "?" + weekQuery, state);
  }
  assert.equal(choresShown(await home.page(chores + "?" + weekQuery)).occurrences[0].state, "Due today");
});

test("a completion refused for a chore the page does not show is answered with the chores page, which carries the view it was posted with", async (t) => {
  const home = await choresHousehold(t);
  const refused = await home.post(completion + "?" + weekQuery, { chore: "not-a-chore", date: "2027-06-10", state: "completed" }, home.wall);
  assert.equal(refused.status, 404);
  const page = await refused.text();
  assert.match(choresShown(page).error ?? "", /^That chore is not one of today/);
  assert.equal(navigationLinks(page).Calendar, weekAddress);
});

test("on the calendar's default view of today the chores page carries only the kind of view, with no date, and leads back to that kind of view of today", async (t) => {
  const home = await choresHousehold(t);
  await home.create("Feed the cat");
  for (const [calendar, query] of [
    ["/wall/calendar", ""], ["/wall/calendar?view=week", "view=week"], ["/wall/calendar?view=day", "view=day"], ["/wall/calendar?view=agenda", "view=agenda"],
  ]) {
    const choresAddress = query === "" ? chores : chores + "?" + query;
    assert.equal(navigationLinks(await home.page(calendar)).Chores, choresAddress, calendar);
    const page = await home.page(choresAddress);
    assert.equal(navigationLinks(page).Calendar, calendar, calendar);
    for (const address of addressesOf(page)) assert.ok(!/[?&](date|month)=/.test(address), `${calendar}: ${address}`);
    assert.deepEqual(addressesOf(page).filter((address) => address.startsWith(completion)), [query === "" ? completion : completion + "?" + query]);
  }
});

test("the disconnected calendar page reads the chores addresses as the lists addresses: one naming no view of its own is the month of today", () => {
  for (const [path, query, read] of [
    ["/wall/chores", "", { kind: "month" }],
    ["/wall/chores/completion", "", { kind: "month" }],
    ["/wall/chores", "?view=week&date=2027-06-23", { kind: "week", date: "2027-06-23" }],
    ["/wall/chores/completion", "?view=day", { kind: "day" }],
  ] as const) {
    assert.deepEqual(disconnectedPageReturnView(path, query), read, path + query);
  }
});

test("the chores page tells the wall display's script that it is the chores page, on the section of today's chores, so that the script takes part in its connection", async (t) => {
  const home = await choresHousehold(t);
  await home.create("Feed the cat");
  for (const page of [await home.page(), await home.page(chores + "?" + weekQuery)]) {
    const markup = page.replace(/<script>[\s\S]*?<\/script>/g, "");
    assert.equal(markup.split(wallHooks.choresPage).length - 1, 1);
    assert.match(page, new RegExp(`<section class="chores" ${wallHooks.choresPage} aria-labelledby="chores-today">`));
  }
});
