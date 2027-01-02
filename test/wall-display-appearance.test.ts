// The appearance of each paired wall display: stored by a numbered migration, set by the administrator in Household
// administration, and stated on the root element of every page rendered for that display.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import { householdMigrations, migrateHouseholdDatabase } from "../src/household-migrations.ts";
import { databaseDump, recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { recorded, recordedFiles } from "./wall-recording.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";
const appearanceMigration = householdMigrations.findIndex(({ name }) => name === "wall display appearance") + 1;

type App = ReturnType<typeof openAdministration>;

function requests(app: () => App) {
  return {
    send: (path: string, cookie = "") => app().handle(new Request(origin + path, { headers: { Cookie: cookie } })),
    post: (path: string, fields: Record<string, string>, cookie = "", formOrigin = origin) => app().handle(new Request(origin + path, {
      method: "POST", headers: { Origin: formOrigin, Cookie: cookie }, body: new URLSearchParams(fields),
    })),
  };
}

/** The appearance a page states on its root element, or nothing when its root element states none. */
function statedAppearance(page: string) {
  const root = /<html\b[^>]*>/.exec(page)?.[0];
  assert.ok(root, "Expected a root element");
  const value = (hook: string) => new RegExp(`\\s${hook}="([^"]*)"`).exec(root)?.[1];
  const [theme, effects] = [value(wallHooks.appearanceTheme), value(wallHooks.appearanceEffects)];
  return theme === undefined && effects === undefined ? "none" : { theme, effects };
}

/** The value each wall display's appearance controls show in Household administration, by display. */
function shownAppearances(administration: string) {
  return Object.fromEntries(Array.from(administration.matchAll(/<span class="display-name">Wall display (\d+)<\/span>([\s\S]*?)<\/li>/g), ([, id, item]) => {
    const chosen = (name: string) => new RegExp(`<select name="${name}"[^>]*>[\\s\\S]*?<option value="(\\w+)" selected>`).exec(item)?.[1];
    return [id, { theme: chosen("theme"), effects: chosen("effects") }];
  }));
}

const lightAndFull = { theme: "light", effects: "full" };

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
    stored: () => withDatabase(directory, (database) =>
      database.prepare("SELECT id, theme, effects FROM wall_display WHERE pairing_code IS NULL ORDER BY id").all().map((row) => ({ ...row }))),
  };
}

test("the appearance arrives as its own numbered migration, which adds only a theme and effects to each wall display, light and full for those already paired, as the database recorded at that schema version holds", () => {
  assert.ok(appearanceMigration > 0, "Expected the migration that adds the appearance");
  const statements = (recording: string) => recording.replace(/^(?:--.*\n)+/, "");
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(statements(recordedDatabase(`schema-version-${appearanceMigration - 1}`)));
    migrateHouseholdDatabase(database, householdMigrations.slice(0, appearanceMigration));
    assert.equal(databaseDump(database), statements(recordedDatabase(`schema-version-${appearanceMigration}`)));
  } finally {
    database.close();
  }
});

for (const recording of ["before-schema-versions", ...Array.from({ length: appearanceMigration - 1 }, (_, index) => `schema-version-${index + 1}`)]) {
  test(`a household database ${recording === "before-schema-versions" ? "from before schema versions" : `at ${recording.replaceAll("-", " ")}`}, from before appearances, is brought forward when the server starts, with its paired wall display at the light theme and full effects, as administration shows and its pages state`, async (t) => {
    const directory = privateDataDirectory(t);
    writeDatabase(directory, recordedDatabase(recording));
    const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
    t.after(() => app.close());
    const { send, post } = requests(() => app);

    assert.deepEqual(withDatabase(directory, (database) => database.prepare("SELECT id, theme, effects FROM wall_display WHERE pairing_code IS NULL").all().map((row) => ({ ...row }))),
      [{ id: 1, ...lightAndFull }]);
    const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0] ?? "";
    assert.deepEqual(shownAppearances(await (await send("/admin", admin)).text()), { 1: lightAndFull });
    assert.deepEqual(statedAppearance(await (await send("/wall/calendar?month=2027-06", recordedWall)).text()), lightAndFull);
  });
}

test("a newly approved wall display has the light theme and full effects, which administration shows and its pages state", async (t) => {
  const household = await pairedHousehold(t);

  assert.deepEqual(household.stored(), [{ id: 1, ...lightAndFull }]);
  assert.deepEqual(shownAppearances(await household.administration()), { 1: lightAndFull });
  assert.deepEqual(statedAppearance(await (await household.send("/wall/calendar", household.wall)).text()), lightAndFull);
});

test("an appearance posted for a paired wall display with an administrator session is stored and answered with Household administration showing it and a status message, and the display's pages state it", async (t) => {
  const household = await pairedHousehold(t);
  const second = await household.pair();

  const saved = await household.post("/admin/displays/appearance", { displayId: "2", theme: "dark", effects: "reduced" }, household.admin);
  assert.equal(saved.status, 303);
  const location = saved.headers.get("location") ?? "";
  assert.match(location, /^\/admin\?/);
  const page = await (await household.send(location, household.admin)).text();

  assert.match(page, /<p role="status">Appearance of wall display 2 saved: dark theme, reduced effects\.<\/p>/);
  assert.deepEqual(shownAppearances(page), { 1: lightAndFull, 2: { theme: "dark", effects: "reduced" } });
  assert.deepEqual(household.stored(), [{ id: 1, ...lightAndFull }, { id: 2, theme: "dark", effects: "reduced" }]);
  assert.deepEqual(statedAppearance(await (await household.send("/wall/calendar", second)).text()), { theme: "dark", effects: "reduced" });
  assert.deepEqual(statedAppearance(await (await household.send("/wall/calendar", household.wall)).text()), lightAndFull);
  // Household administration itself states no appearance: it follows the administrator's browser.
  assert.equal(statedAppearance(page), "none");
  // Without a status to show, the page shows none.
  assert.doesNotMatch(await household.administration(), /Appearance of wall display/);
});

test("an appearance posted without an administrator session, from another origin, for a wall display that is not paired, or with a value that is not offered, is refused and stores nothing", async (t) => {
  const household = await pairedHousehold(t);
  const pendingId = "2";
  await household.post("/wall/connect", { serverUrl: origin });
  const dark = { displayId: "1", theme: "dark", effects: "reduced" };

  const refusals: [string, Response][] = [
    ["no session", await household.post("/admin/displays/appearance", dark)],
    ["the wall display's own cookie", await household.post("/admin/displays/appearance", dark, household.wall)],
    ["another origin", await household.post("/admin/displays/appearance", dark, household.admin, "https://other.example")],
    ["an unknown wall display", await household.post("/admin/displays/appearance", { ...dark, displayId: "99" }, household.admin)],
    ["a wall display still waiting for approval", await household.post("/admin/displays/appearance", { ...dark, displayId: pendingId }, household.admin)],
    ["a display id that is not one", await household.post("/admin/displays/appearance", { ...dark, displayId: "first" }, household.admin)],
    ["an unknown theme", await household.post("/admin/displays/appearance", { ...dark, theme: "sepia" }, household.admin)],
    ["an unknown effects value", await household.post("/admin/displays/appearance", { ...dark, effects: "none" }, household.admin)],
    ["no theme", await household.post("/admin/displays/appearance", { displayId: "1", effects: "reduced" }, household.admin)],
  ];

  assert.deepEqual(refusals.map(([what, response]) => [what, response.status]), [
    ["no session", 403], ["the wall display's own cookie", 403], ["another origin", 403], ["an unknown wall display", 404],
    ["a wall display still waiting for approval", 404], ["a display id that is not one", 400], ["an unknown theme", 400],
    ["an unknown effects value", 400], ["no theme", 400],
  ]);
  assert.deepEqual(household.stored(), [{ id: 1, ...lightAndFull }]);
  assert.equal(withDatabase(household.directory, (database) => database.prepare("SELECT theme, effects FROM wall_display WHERE id = 2").get()?.theme), "light");
  assert.deepEqual(statedAppearance(await (await household.send("/wall/calendar", household.wall)).text()), lightAndFull);
});

test("an appearance or a revocation that names no wall display is refused with Invalid wall display, which leads back to Household administration, and changes nothing", async (t) => {
  const household = await pairedHousehold(t);

  for (const path of ["/admin/displays/appearance", "/admin/displays/revoke"]) {
    const refused = await household.post(path, { displayId: "0", theme: "dark", effects: "reduced" }, household.admin);
    assert.equal(refused.status, 400, path);
    const page = await refused.text();
    assert.match(page, /<h1>Invalid wall display<\/h1>/, path);
    assert.match(page, /<p class="actions"><a href="\/admin">Return to administration<\/a><\/p>/, path);
  }
  assert.deepEqual(household.stored(), [{ id: 1, ...lightAndFull }]);
});

test("an appearance refused for a value that is not offered says so on Household administration, with the field it is about marked and focused", async (t) => {
  const household = await pairedHousehold(t);

  for (const [fields, field] of [[{ theme: "sepia", effects: "full" }, "theme"], [{ theme: "dark", effects: "none" }, "effects"]] as const) {
    const refused = await household.post("/admin/displays/appearance", { displayId: "1", ...fields }, household.admin);
    const page = await refused.text();
    assert.equal(refused.status, 400);
    assert.match(page, /<p class="error" role="alert" id="page-error">Choose the light or dark theme and full or reduced effects\.<\/p>/);
    assert.match(page, new RegExp(`<select name="${field}" aria-describedby="page-error" aria-invalid="true" autofocus>`));
    assert.equal(page.match(/aria-invalid/g)?.length, 1);
    assert.deepEqual(shownAppearances(page), { 1: lightAndFull });
  }
});

test("an appearance survives closing and reopening the store, and is gone when the pairing is revoked: a wall display paired again starts light and full", async (t) => {
  const household = await pairedHousehold(t);
  await household.post("/admin/displays/appearance", { displayId: "1", theme: "dark", effects: "full" }, household.admin);

  await household.restart();
  assert.deepEqual(household.stored(), [{ id: 1, theme: "dark", effects: "full" }]);
  assert.deepEqual(shownAppearances(await household.administration()), { 1: { theme: "dark", effects: "full" } });
  assert.deepEqual(statedAppearance(await (await household.send("/wall/calendar", household.wall)).text()), { theme: "dark", effects: "full" });

  assert.equal((await household.post("/admin/displays/revoke", { displayId: "1" }, household.admin)).status, 303);
  assert.deepEqual(withDatabase(household.directory, (database) => database.prepare("SELECT id, theme, effects FROM wall_display").all()), []);
  assert.deepEqual(shownAppearances(await household.administration()), {});
  const again = await household.pair();
  assert.deepEqual(household.stored(), [{ id: 2, ...lightAndFull }]);
  assert.deepEqual(statedAppearance(await (await household.send("/wall/calendar", again)).text()), lightAndFull);
});

test("every wall page rendered for a paired wall display states its appearance on the root element, the default included, and the pages for a browser that is not one state none", () => {
  const pages = recordedFiles(recorded, "wall-pages/");
  // The layout editor of household administration is recorded beside the wall pages, and is shown to the administrator.
  const notForAPairedDisplay = [
    "connect", "display-access-required", "disconnected-calendar", "pairing-code", "pairing-code-expired", "layout-editor", "layout-editor-after-refused-save",
  ];
  assert.ok(Object.keys(pages).length > notForAPairedDisplay.length + 10);
  for (const [name, page] of Object.entries(pages)) {
    assert.deepEqual(statedAppearance(page), notForAPairedDisplay.includes(name) ? "none" : lightAndFull, name);
  }
});

test("the claim, sign-in and Household administration pages, and the wall pages a browser that is not a paired wall display is shown, state no appearance; every page a paired wall display is shown, a refusal among them, states its own", async (t) => {
  const directory = privateDataDirectory(t);
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  const { send, post } = requests(() => app);
  assert.equal(statedAppearance(await (await send("/setup")).text()), "none");
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  assert.equal(statedAppearance(await (await send("/sign-in")).text()), "none");
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0] ?? "";
  assert.equal(statedAppearance(await (await send("/admin", admin)).text()), "none");
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0] ?? "";
  const pairing = await (await send("/wall", wall)).text();
  assert.equal(statedAppearance(pairing), "none");
  assert.equal(statedAppearance(await (await send("/wall")).text()), "none");
  assert.equal(statedAppearance(await (await send("/wall/calendar", admin)).text()), "none");
  const code = /<code[^>]*>([A-F0-9-]+)<\/code>/.exec(pairing)?.[1] ?? "";
  await post("/admin/displays", { code }, admin);
  await post("/admin/displays/appearance", { displayId: "1", theme: "dark", effects: "reduced" }, admin);

  const darkAndReduced = { theme: "dark", effects: "reduced" };
  // Wall editing is not allowed yet, so the add form is refused: the refusal is a page the wall display is shown too.
  const answers: [string, number, Response][] = [
    ["month view", 200, await send("/wall/calendar", wall)],
    ["another month", 200, await send("/wall/calendar?month=2027-06", wall)],
    ["the add form, refused", 403, await send("/wall/events/new?month=2027-06", wall)],
  ];
  await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin);
  answers.push(["the add form", 200, await send("/wall/events/new?month=2027-06", wall)]);
  for (const [what, status, answer] of answers) {
    assert.equal(answer.status, status, what);
    assert.deepEqual(statedAppearance(await answer.text()), darkAndReduced, what);
  }
});

test("every calendar view, its page and its snapshot reply, carries the wall display's appearance", async (t) => {
  const household = await pairedHousehold(t);
  await household.post("/admin/displays/appearance", { displayId: "1", theme: "dark", effects: "reduced" }, household.admin);
  const darkAndReduced = { theme: "dark", effects: "reduced" };

  for (const query of ["month=2027-06", "view=week&date=2027-06-10", "view=day&date=2027-06-10", "view=agenda&date=2027-06-10"]) {
    const page = await household.send("/wall/calendar?" + query, household.wall);
    assert.equal(page.status, 200, query);
    assert.deepEqual(statedAppearance(await page.text()), darkAndReduced, query);
    const reply = JSON.parse(await (await household.send("/wall/snapshot?" + query, household.wall)).text());
    assert.deepEqual(reply.appearance, darkAndReduced, query);
  }
});

test("the snapshot reply carries the wall display's appearance, the default until the administrator chooses another, with its version unchanged, and each wall display is told its own", async (t) => {
  const household = await pairedHousehold(t);
  const second = await household.pair();
  const reply = async (wall: string) => JSON.parse(await (await household.send("/wall/snapshot?month=2027-06", wall)).text());
  const before = await reply(second);
  assert.deepEqual(before.appearance, lightAndFull);

  await household.post("/admin/displays/appearance", { displayId: "2", theme: "dark", effects: "reduced" }, household.admin);

  const after = await reply(second);
  assert.deepEqual(after.appearance, { theme: "dark", effects: "reduced" });
  assert.deepEqual((await reply(household.wall)).appearance, lightAndFull);
  assert.equal(after.version, 1);
  // The appearance is no part of the calendar: the revision the month view compares is the same, so it does not reload.
  assert.equal(after.revision, before.revision);
});
