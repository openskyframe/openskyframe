import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mock, test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { prepareChores } from "../src/chores.ts";
import { householdMigrations, migrateHouseholdDatabase } from "../src/household-migrations.ts";
import { updateHoldFile } from "../src/updates.ts";
import { databaseDump, recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

const chores = "/wall/chores";
const completion = "/wall/chores/completion";
const definitionsPage = "/admin/chores";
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

  /** Adds a chore definition as the administrator, and gives its identity. */
  async function create(title: string, notes = "") {
    const created = await post(definitionsPage, { title, notes }, admin);
    assert.equal(created.status, 303, title);
    return withDatabase(directory, (database) => String(database.prepare("SELECT id FROM chore_definitions WHERE title = ?").get(title.trim())?.id));
  }

  return {
    directory, admin, wall, clock, send, post, create,
    page: async (path = chores) => (await send(path, wall)).text(),
    complete: (chore: string, date: string, state = "completed") => post(completion, { chore, date, state }, wall),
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
  completedAt?: string;
  control: string;
  fields: Record<string, string>;
}

/** Today's chores as the chores page shows them: its heading and each occurrence with its state and its one control. */
function choresShown(page: string) {
  const section = page.match(/<section class="chores" aria-labelledby="chores-today">([\s\S]*?)<\/section>/)?.[1];
  assert.ok(section, "Expected the chores section");
  const heading = section.match(/<h2 id="chores-today">([\s\S]*?)<\/h2>/)?.[1].replace(/<[^>]+>/g, "");
  const occurrences = Array.from(section.matchAll(/<li class="chore-occurrence[^"]*">([\s\S]*?)<\/li>/g), ([, item]): ShownOccurrence => {
    const fields = Object.fromEntries(Array.from(item.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g), ([, name, value]) => [name, value]));
    const completedAt = item.match(/<p class="chore-state">Completed at <time datetime="[^"]+">([^<]+)<\/time><\/p>/)?.[1];
    return {
      title: item.match(/<p class="chore-title">([^<]*)<\/p>/)?.[1] ?? "",
      assignee: item.match(/<p class="chore-assignee">([^<]*)<\/p>/)?.[1] ?? "",
      state: item.match(/<p class="chore-state">([\s\S]*?)<\/p>/)?.[1].replace(/<[^>]+>/g, "") ?? "",
      ...(completedAt ? { completedAt } : {}),
      control: item.match(/<button type="submit"[^>]* aria-label="([^"]+)">/)?.[1] ?? "",
      fields,
    };
  });
  return { heading, occurrences, empty: section.includes("<p>There are no chores today.</p>"), error: section.match(/<p class="error" role="alert">([^<]*)<\/p>/)?.[1] };
}

/** The chore definitions as the chores page of administration lists them. */
function definitionsShown(page: string) {
  return Array.from(page.matchAll(/<li><span class="chore-title">([^<]*)<\/span> <span class="chore-assignment">([^<]*)<\/span> <span class="chore-schedule">([^<]*)<\/span><\/li>/g),
    ([, title, assignment, schedule]) => ({ title, assignment, schedule }));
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
  return page.match(/<p class="error" role="alert">([^<]*)<\/p>/)?.[1];
}

test("the new chore form posted with an administrator session stores a definition, listed with its title, Household as its assignment and Every day as its schedule", async (t) => {
  const home = await choresHousehold(t);

  const created = await home.post(definitionsPage, { title: "  Feed the cat  ", notes: "Half a scoop" }, home.admin);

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
  assert.equal((await home.post(definitionsPage, { title: "x".repeat(120), notes: "" }, home.admin)).status, 303);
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

  assert.equal(bar(await home.page("/wall/calendar")),
    '<a href="/wall/calendar" aria-current="page">Calendar</a><a href="/wall/chores">Chores</a><a href="/wall/lists">Lists</a><a href="/wall/meals">Meals</a>');
  assert.equal(bar(await home.page()),
    '<a href="/wall/calendar">Calendar</a><a href="/wall/chores" aria-current="page">Chores</a><a href="/wall/lists">Lists</a><a href="/wall/meals">Meals</a>');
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

test("a database from before chores is brought forward at start: it has both chore tables and every event it held, and opening it again changes nothing", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-12"));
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
  writeDatabase(directory, recordedDatabase("schema-version-13"));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());

  const shown = choresShown(await (await app.handle(new Request(origin + chores, { headers: { Cookie: recordedWall } }))).text());

  assert.deepEqual(shown.occurrences.map(({ title, fields }) => [title, fields.date, fields.state]), [["Feed the cat", "2027-06-11", "completed"]]);
  assert.deepEqual(storedOccurrences(directory).map(({ due_date, completed_at }) => [due_date, completed_at]), [
    ["2027-06-08", 1812459600000], ["2027-06-09", null], ["2027-06-10", null], ["2027-06-11", null],
  ]);
});

test("catching up creates nothing and removes nothing when the household date moves backwards, and a date already caught up to is not visited again", () => {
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
  const created = inTransaction(() => module.create({ title: "Feed the cat", notes: "" }, "2027-06-10"));
  assert.equal(created.status, "created");
  const dates = () => database.prepare("SELECT due_date FROM chore_occurrences ORDER BY due_date").all().map(({ due_date }) => due_date);

  assert.deepEqual(inTransaction(() => module.shown("2027-06-12")).map(({ date }) => date), ["2027-06-12"]);
  assert.deepEqual(dates(), ["2027-06-10", "2027-06-11", "2027-06-12"]);
  database.prepare("DELETE FROM chore_occurrences WHERE due_date = '2027-06-11'").run();

  // Back to June 11: nothing shown for a date whose occurrence is gone, and nothing created or removed.
  assert.deepEqual(inTransaction(() => module.shown("2027-06-11")), []);
  assert.deepEqual(inTransaction(() => module.shown("2027-06-12")).map(({ date }) => date), ["2027-06-12"]);
  assert.deepEqual(dates(), ["2027-06-10", "2027-06-12"]);
  assert.throws(() => module.shown("2027-06-13"), /inside a transaction/);
  database.close();
});

test("the chore module makes no outbound request: it imports no network module and calls nothing that reaches the network", () => {
  for (const file of ["chores.ts", "chores-view.ts"]) {
    const text = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
    const imported = Array.from(text.matchAll(/^import [^;]*? from "([^"]+)";/gm), ([, from]) => from);
    assert.deepEqual(imported.filter((from) => !from.startsWith("./")).sort(), file === "chores.ts" ? ["node:crypto", "node:sqlite"] : [], file);
    assert.doesNotMatch(text, /\bfetch\(|XMLHttpRequest|WebSocket|node:(?:http|https|net|tls|dgram|dns)\b/, file);
  }
});
