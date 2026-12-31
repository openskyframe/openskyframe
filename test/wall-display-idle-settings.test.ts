// The idle settings of each paired wall display (#366): stored by a numbered migration, set by the administrator in
// Household administration, stated on the root element of every page rendered for that display and carried by its
// snapshot reply.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import { householdMigrations, migrateHouseholdDatabase } from "../src/household-migrations.ts";
import { databaseDump, recordedDatabase, recordedStatements } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { recorded, recordedFiles } from "./wall-recording.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";
const path = "/admin/displays/idle";
const migration = householdMigrations.findIndex(({ name }) => name === "idle settings") + 1;

const defaults = { whenIdle: "both", screensaverAfterMinutes: 10, darkAfterMinutes: 360 };
const darkOnly = { whenIdle: "dark", screensaverAfterMinutes: 10, darkAfterMinutes: 90 };
/** The fields of the form, as a browser sends them. */
const fieldsOf = ({ whenIdle, screensaverAfterMinutes, darkAfterMinutes }: typeof defaults) =>
  ({ whenIdle, screensaverAfter: String(screensaverAfterMinutes), darkAfter: String(darkAfterMinutes) });

type App = ReturnType<typeof openAdministration>;

function requests(app: () => App) {
  return {
    send: (path: string, cookie = "") => app().handle(new Request(origin + path, { headers: { Cookie: cookie } })),
    post: (path: string, fields: Record<string, string>, cookie = "", formOrigin = origin) => app().handle(new Request(origin + path, {
      method: "POST", headers: { Origin: formOrigin, Cookie: cookie }, body: new URLSearchParams(fields),
    })),
  };
}

/** The idle settings a page states on its root element, or nothing when its root element states none of them. */
function statedSettings(page: string) {
  const root = /<html\b[^>]*>/.exec(page)?.[0];
  assert.ok(root, "Expected a root element");
  const value = (hook: string) => new RegExp(`\\s${hook}="([^"]*)"`).exec(root)?.[1];
  const [whenIdle, screensaver, dark] = [value(wallHooks.whenIdle), value(wallHooks.screensaverAfter), value(wallHooks.darkAfter)];
  if (whenIdle === undefined && screensaver === undefined && dark === undefined) return "none";
  return { whenIdle, screensaverAfterMinutes: Number(screensaver), darkAfterMinutes: Number(dark) };
}

/** What Household administration shows in the idle controls of each wall display, by its number, as text. */
function shownSettings(administration: string) {
  return Object.fromEntries(Array.from(administration.matchAll(/<span class="display-name">Wall display (\d+)<\/span>([\s\S]*?)<\/li>/g), ([, id, item]) => [id, {
    whenIdle: /<select name="whenIdle"[^>]*>[\s\S]*?<option value="(\w+)" selected>/.exec(item)?.[1],
    screensaverAfter: /<input name="screensaverAfter"[^>]* value="([^"]*)"/.exec(item)?.[1],
    darkAfter: /<input name="darkAfter"[^>]* value="([^"]*)"/.exec(item)?.[1],
  }]));
}

const storedColumns = "SELECT id, when_idle AS whenIdle, screensaver_after_minutes AS screensaverAfterMinutes, dark_after_minutes AS darkAfterMinutes FROM wall_display";
const storedIn = (directory: string, where = "WHERE pairing_code IS NULL ORDER BY id") =>
  withDatabase(directory, (database) => database.prepare(`${storedColumns} ${where}`).all().map((row) => ({ ...row })));

/** A claimed household with an administrator signed in and one wall display paired. */
async function pairedHousehold(t: TestContext) {
  const directory = privateDataDirectory(t);
  let app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  const { send, post } = requests(() => app);
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const signIn = async () => (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0] ?? "";
  let admin = await signIn();
  const pair = async () => {
    const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0] ?? "";
    const code = /<code[^>]*>([A-F0-9-]+)<\/code>/.exec(await (await send("/wall", wall)).text())?.[1];
    assert.ok(code);
    assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
    return wall;
  };
  const wall = await pair();
  return {
    directory, send, post, wall, pair,
    get admin() { return admin; },
    administration: async () => (await send("/admin", admin)).text(),
    async restart() {
      app.close();
      app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
      admin = await signIn();
    },
    stored: () => storedIn(directory),
  };
}

test("idle settings arrive as their own numbered migration, which adds only them to each wall display, the default ones for those already paired, as the database recorded at that schema version holds", () => {
  assert.ok(migration >= 26, "Expected the migration that adds idle settings, after those of chores");
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(recordedStatements(recordedDatabase(`schema-version-${migration - 1}`)));
    migrateHouseholdDatabase(database, householdMigrations.slice(0, migration));
    assert.deepEqual(database.prepare(storedColumns).all().map((row) => ({ ...row })), [{ id: 1, ...defaults }]);
  } finally {
    database.close();
  }
});

test("the recorded database at the idle settings' schema version is the one before it with nothing changed but their columns", () => {
  const rowsWithoutSettings = (version: number, upTo: number) => {
    const database = new DatabaseSync(":memory:");
    try {
      database.exec(recordedStatements(recordedDatabase(`schema-version-${version}`)));
      migrateHouseholdDatabase(database, householdMigrations.slice(0, upTo));
      database.exec("UPDATE wall_display SET when_idle = 'both', screensaver_after_minutes = 10, dark_after_minutes = 360");
      return databaseDump(database);
    } finally {
      database.close();
    }
  };
  assert.equal(rowsWithoutSettings(migration - 1, migration), rowsWithoutSettings(migration, migration));
});

for (const recording of ["before-schema-versions", ...Array.from({ length: Math.max(0, migration - 1) }, (_, index) => `schema-version-${index + 1}`)]) {
  test(`a household database ${recording === "before-schema-versions" ? "from before schema versions" : `at ${recording.replaceAll("-", " ")}`}, from before idle settings, is brought forward when the server starts, with its paired wall display at the default ones, as administration shows and its pages state`, async (t) => {
    const directory = privateDataDirectory(t);
    writeDatabase(directory, recordedDatabase(recording));
    const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
    t.after(() => app.close());
    const { send, post } = requests(() => app);

    assert.deepEqual(storedIn(directory), [{ id: 1, ...defaults }]);
    const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0] ?? "";
    assert.deepEqual(shownSettings(await (await send("/admin", admin)).text()), { 1: fieldsOf(defaults) });
    assert.deepEqual(statedSettings(await (await send("/wall/calendar?month=2027-06", recordedWall)).text()), defaults);
  });
}

test("a newly approved wall display has a screensaver after 10 minutes and dark after 360, which administration shows and its pages state", async (t) => {
  const household = await pairedHousehold(t);

  assert.deepEqual(household.stored(), [{ id: 1, ...defaults }]);
  assert.deepEqual(shownSettings(await household.administration()), { 1: fieldsOf(defaults) });
  assert.deepEqual(statedSettings(await (await household.send("/wall/calendar", household.wall)).text()), defaults);
});

for (const [settings, says] of [
  [{ whenIdle: "both", screensaverAfterMinutes: 1, darkAfterMinutes: 2 }, "screensaver after 1 minute, then dark after 2 minutes"],
  [{ whenIdle: "both", screensaverAfterMinutes: 1439, darkAfterMinutes: 1440 }, "screensaver after 1439 minutes, then dark after 1440 minutes"],
  [{ whenIdle: "screensaver", screensaverAfterMinutes: 1440, darkAfterMinutes: 1 }, "screensaver only, after 1440 minutes"],
  [darkOnly, "dark only, after 90 minutes"],
] as const) {
  test(`idle settings posted with an administrator session are stored and answered with Household administration showing them and a status message, and the display's pages state them: ${says}`, async (t) => {
    const household = await pairedHousehold(t);
    const second = await household.pair();

    const saved = await household.post(path, { displayId: "2", ...fieldsOf(settings) }, household.admin);
    assert.equal(saved.status, 303);
    const location = saved.headers.get("location") ?? "";
    assert.match(location, /^\/admin\?/);
    const page = await (await household.send(location, household.admin)).text();

    assert.ok(page.includes(`<p role="status">Idle settings of wall display 2 saved: ${says}.</p>`), /<p role="status">.*?<\/p>/.exec(page)?.[0]);
    assert.deepEqual(shownSettings(page), { 1: fieldsOf(defaults), 2: fieldsOf(settings) });
    assert.deepEqual(household.stored(), [{ id: 1, ...defaults }, { id: 2, ...settings }]);
    assert.deepEqual(statedSettings(await (await household.send("/wall/calendar", second)).text()), settings);
    assert.deepEqual(statedSettings(await (await household.send("/wall/calendar", household.wall)).text()), defaults);
    // Household administration itself states none, and says nothing of a save without one.
    assert.equal(statedSettings(page), "none");
    assert.doesNotMatch(await household.administration(), /Idle settings of wall display \d+ saved/);
  });
}

test("idle settings posted without an administrator session, from another origin or for a wall display that is not paired are refused and store nothing", async (t) => {
  const household = await pairedHousehold(t);
  await household.post("/wall/connect", { serverUrl: origin });
  const posted = { displayId: "1", ...fieldsOf(darkOnly) };

  const refusals: [string, Response, number][] = [
    ["no session", await household.post(path, posted), 403],
    ["the wall display's own cookie", await household.post(path, posted, household.wall), 403],
    ["another origin", await household.post(path, posted, household.admin, "https://other.example"), 403],
    ["an unknown wall display", await household.post(path, { ...posted, displayId: "99" }, household.admin), 404],
    ["a wall display still waiting for approval", await household.post(path, { ...posted, displayId: "2" }, household.admin), 404],
    ["a display id that is not one", await household.post(path, { ...posted, displayId: "first" }, household.admin), 400],
  ];

  for (const [what, response, status] of refusals) assert.equal(response.status, status, what);
  assert.deepEqual(storedIn(household.directory, "ORDER BY id"), [{ id: 1, ...defaults }, { id: 2, ...defaults }]);
  assert.deepEqual(statedSettings(await (await household.send("/wall/calendar", household.wall)).text()), defaults);
});

/** What is no whole number from 1 to 1,440 as a form can send it, a field left out among it. */
const notMinutes = [undefined, "", " ", "0", "1441", "-5", "10.5", "10,5", "1e2", "0x10", "ten", "99999999999999999999", "\u0661\u0660"];

for (const { what, chosen, field, values, says } of [
  { what: "a screensaver time that is not a whole number from 1 to 1,440", chosen: defaults, field: "screensaverAfter", values: notMinutes, says: "Enter the minutes until the screensaver as a whole number from 1 to 1440." },
  { what: "a dark time that is not a whole number from 1 to 1,440", chosen: defaults, field: "darkAfter", values: notMinutes, says: "Enter the minutes until dark as a whole number from 1 to 1440." },
  { what: "a screensaver time that is none, though Dark only starts no screensaver", chosen: darkOnly, field: "screensaverAfter", values: ["0", "1441"], says: "Enter the minutes until the screensaver as a whole number from 1 to 1440." },
  { what: "a choice that is not offered", chosen: defaults, field: "whenIdle", values: [undefined, "", "never"], says: "Choose what the wall display does when idle." },
  { what: "dark no later than the screensaver in the choice of both", chosen: defaults, field: "darkAfter", values: ["10", "9", "1"], says: "The display must go dark later than its screensaver starts." },
]) {
  test(`idle settings with ${what} are refused and store nothing: Household administration says why, with that field marked and focused and what was typed still there`, async (t) => {
    const household = await pairedHousehold(t);
    await household.pair();
    for (const value of values) {
      const name = JSON.stringify(value) ?? "left out";
      const fields = Object.fromEntries(Object.entries({ displayId: "2", ...fieldsOf(chosen), [field]: value }).filter((entry): entry is [string, string] => entry[1] !== undefined));

      const refused = await household.post(path, fields, household.admin);
      const page = await refused.text();

      assert.equal(refused.status, 400, name);
      assert.ok(page.includes(`<p class="error" role="alert" id="page-error">${says}</p>`), `${name}: ${/<p class="error".*?<\/p>/.exec(page)?.[0]}`);
      // Once, and in the form of the wall display it is about.
      assert.equal(page.split('id="page-error"').length, 2, name);
      assert.ok(/<form class="idle"[^>]*>\s*<input type="hidden" name="displayId" value="2">(?:(?!<\/form>)[^])*id="page-error"/.test(page), name);
      // Directly before the label of its control: nothing comes between them.
      assert.ok(new RegExp(`id="page-error">[^<]*</p>\\s*<label>(?:(?!</label>)[^])* name="${field}"`).test(page), name);
      const invalid = page.match(/<(?:select|input)\b[^>]*aria-invalid="true"[^>]*>/g) ?? [];
      assert.equal(invalid.length, 1, name);
      for (const marked of [new RegExp(` name="${field}"`), / autofocus/, / aria-describedby="page-error/]) assert.match(invalid[0], marked, name);
      assert.deepEqual(household.stored(), [{ id: 1, ...defaults }, { id: 2, ...defaults }], name);
      assert.deepEqual(shownSettings(page), {
        1: fieldsOf(defaults),
        2: field === "whenIdle" ? fieldsOf(defaults) : { ...fieldsOf(chosen), [field]: value ?? "" },
      }, name);
    }
  });
}

test("what was typed as a time is shown again as text and never as markup", async (t) => {
  const household = await pairedHousehold(t);
  const page = await (await household.post(path, { displayId: "1", ...fieldsOf(defaults), darkAfter: '"><script>alert(1)</script>' }, household.admin)).text();
  assert.doesNotMatch(page, /<script>alert/);
  assert.match(page, /value="&quot;&gt;&lt;script&gt;/);
});

test("each wall display's idle controls have names of their own, and the words about an ordinary browser are described to its \"When idle\" control, after an error about it", async (t) => {
  const household = await pairedHousehold(t);
  await household.pair();
  const page = await household.administration();
  for (const id of [1, 2]) {
    const described = new RegExp(`<select name="whenIdle" aria-describedby="([\\w-]+-${id})">`).exec(page)?.[1];
    assert.ok(described, `wall display ${id}`);
    assert.ok(page.includes(` id="${described}" class="help">In an ordinary browser, dark is a black page and the screen stays powered.<`), `wall display ${id}`);
    for (const name of ["When idle", "Screensaver after \\(minutes\\)", "Dark after \\(minutes\\)"]) {
      assert.equal(page.match(new RegExp(`<label>${name}<span class="visually-hidden"> of wall display ${id}</span>`, "g"))?.length, 1, `${name} of ${id}`);
    }
    assert.ok(page.includes(`<button type="submit" aria-label="Save idle settings of wall display ${id}">Save idle settings</button>`));
  }
  const refused = await (await household.post(path, { displayId: "2", ...fieldsOf(defaults), whenIdle: "never" }, household.admin)).text();
  assert.match(refused, /<select name="whenIdle" aria-describedby="page-error [\w-]+-2" aria-invalid="true" autofocus>/);
});

test("refused idle settings for a wall display that is unknown, waiting for approval or revoked are answered that it is not paired, and not about a field", async (t) => {
  const household = await pairedHousehold(t);
  await household.pair();
  await household.post("/wall/connect", { serverUrl: origin });
  await household.post("/admin/displays/revoke", { displayId: "2" }, household.admin);
  for (const displayId of ["99", "3", "2"]) {
    for (const bad of [{ whenIdle: "never" }, { screensaverAfter: "0" }, { darkAfter: "10" }]) {
      const response = await household.post(path, { displayId, ...fieldsOf(defaults), ...bad }, household.admin);
      const page = await response.text();
      assert.equal(response.status, 404, `${displayId} ${JSON.stringify(bad)}`);
      assert.match(page, /<p class="error" role="alert" id="page-error">That wall display is not paired\. Nothing was saved\.<\/p>/);
      assert.doesNotMatch(page, /aria-invalid/);
    }
  }
});

test("idle settings survive closing and reopening the store, and are gone when the pairing is revoked: a wall display paired again has the default ones", async (t) => {
  const household = await pairedHousehold(t);
  await household.post(path, { displayId: "1", ...fieldsOf(darkOnly) }, household.admin);

  await household.restart();
  assert.deepEqual(household.stored(), [{ id: 1, ...darkOnly }]);
  assert.deepEqual(shownSettings(await household.administration()), { 1: fieldsOf(darkOnly) });
  assert.deepEqual(statedSettings(await (await household.send("/wall/calendar", household.wall)).text()), darkOnly);

  assert.equal((await household.post("/admin/displays/revoke", { displayId: "1" }, household.admin)).status, 303);
  assert.deepEqual(storedIn(household.directory, ""), []);
  assert.deepEqual(shownSettings(await household.administration()), {});
  const again = await household.pair();
  assert.deepEqual(household.stored(), [{ id: 2, ...defaults }]);
  assert.deepEqual(statedSettings(await (await household.send("/wall/calendar", again)).text()), defaults);
});

test("a change of the appearance leaves the idle settings as they are, and the other way round", async (t) => {
  const household = await pairedHousehold(t);
  await household.post(path, { displayId: "1", ...fieldsOf(darkOnly) }, household.admin);
  await household.post("/admin/displays/appearance", { displayId: "1", theme: "dark", effects: "reduced" }, household.admin);
  assert.deepEqual(household.stored(), [{ id: 1, ...darkOnly }]);
  await household.post(path, { displayId: "1", ...fieldsOf(defaults) }, household.admin);
  const page = await (await household.send("/wall/calendar", household.wall)).text();
  assert.match(page, /<html [^>]*data-theme="dark" data-effects="reduced"/);
  assert.deepEqual(statedSettings(page), defaults);
});

test("the store itself refuses idle settings that no form can save", async (t) => {
  const household = await pairedHousehold(t);
  for (const change of [
    "when_idle = 'never'", "screensaver_after_minutes = 0", "screensaver_after_minutes = 1441", "dark_after_minutes = 0", "dark_after_minutes = 1441",
    "dark_after_minutes = 60.5", "dark_after_minutes = 10", "screensaver_after_minutes = 360",
  ]) {
    assert.throws(() => withDatabase(household.directory, (database) => database.exec(`UPDATE wall_display SET ${change}`)), /constraint failed|cannot store/, change);
  }
  assert.deepEqual(household.stored(), [{ id: 1, ...defaults }]);
});

test("every wall page rendered for a paired wall display states its idle settings on the root element, the default ones included, and the pages for a browser that is not one state none", () => {
  const pages = recordedFiles(recorded, "wall-pages/");
  // The layout editor of household administration is recorded beside the wall pages, and is shown to the administrator.
  const notForAPairedDisplay = [
    "connect", "display-access-required", "disconnected-calendar", "pairing-code", "pairing-code-expired", "layout-editor", "layout-editor-after-refused-save",
  ];
  assert.ok(Object.keys(pages).length > notForAPairedDisplay.length + 10);
  for (const [name, page] of Object.entries(pages)) {
    assert.deepEqual(statedSettings(page), notForAPairedDisplay.includes(name) ? "none" : defaults, name);
  }
});

test("the claim, sign-in and Household administration pages, and the wall pages a browser that is not a paired wall display is shown, state no idle settings; every page a paired wall display is shown, a refusal among them, states its own", async (t) => {
  const directory = privateDataDirectory(t);
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  const { send, post } = requests(() => app);
  const stated = async (answer: Response | Promise<Response>) => statedSettings(await (await answer).text());
  assert.equal(await stated(send("/setup")), "none");
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  assert.equal(await stated(send("/sign-in")), "none");
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0] ?? "";
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0] ?? "";
  const pairing = await (await send("/wall", wall)).text();
  assert.equal(statedSettings(pairing), "none");
  for (const [page, cookie] of [["/admin", admin], ["/wall", ""], ["/wall/calendar", admin]]) assert.equal(await stated(send(page, cookie)), "none", page);
  await post("/admin/displays", { code: /<code[^>]*>([A-F0-9-]+)<\/code>/.exec(pairing)?.[1] ?? "" }, admin);
  await post(path, { displayId: "1", ...fieldsOf(darkOnly) }, admin);

  assert.deepEqual(await stated(send("/wall/calendar", wall)), darkOnly);
  const refused = await send("/wall/events/new?month=2027-06", wall);
  assert.equal(refused.status, 403);
  assert.deepEqual(await stated(refused), darkOnly);
  await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin);
  for (const page of ["/wall/events/new?month=2027-06", "/wall/lists", "/wall/meals", "/wall/chores"]) {
    assert.deepEqual(await stated(send(page, wall)), darkOnly, page);
  }
});

test("every calendar view, its page and its snapshot reply, carries the wall display's idle settings in one key more, with the reply's version and revision unchanged, and each wall display is told its own", async (t) => {
  const household = await pairedHousehold(t);
  const second = await household.pair();
  const reply = async (query: string, wall: string) => JSON.parse(await (await household.send("/wall/snapshot?" + query, wall)).text());
  const queries = ["month=2027-06", "view=week&date=2027-06-10", "view=day&date=2027-06-10", "view=agenda&date=2027-06-10"];
  const before = await Promise.all(queries.map((query) => reply(query, second)));

  await household.post(path, { displayId: "2", ...fieldsOf(darkOnly) }, household.admin);

  for (const [index, query] of queries.entries()) {
    assert.deepEqual(before[index].idleSettings, defaults, query);
    assert.deepEqual(statedSettings(await (await household.send("/wall/calendar?" + query, second)).text()), darkOnly, query);
    const after = await reply(query, second);
    assert.deepEqual(after.idleSettings, darkOnly, query);
    assert.deepEqual((await reply(query, household.wall)).idleSettings, defaults, query);
    assert.equal(after.version, 1);
    // They are no part of the calendar: the revision a page compares is the same, so it does not reload.
    assert.equal(after.revision, before[index].revision);
  }
});
