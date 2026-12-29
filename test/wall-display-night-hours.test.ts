// The night hours of each paired wall display (#367): stored by a numbered migration, set by the administrator with the
// display's other idle settings, stated on the root element of its pages and carried by its snapshot reply.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { idleSettingsAttributes, statedIdleSettings } from "../src/browser/stated-idle-settings.ts";
import { hookDataKey, wallHooks } from "../src/browser/wall-markup.ts";
import { defaultIdleSettings, isIdleSettings } from "../src/browser/idle-settings.ts";
import { householdMigrations, migrateHouseholdDatabase } from "../src/household-migrations.ts";
import { databaseDump, recordedDatabase, recordedStatements } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";
const path = "/admin/displays/idle";
const migration = householdMigrations.findIndex(({ name }) => name === "night hours") + 1;
const openedAt = Date.parse("2027-06-10T17:00:00Z");
const posted = { whenIdle: "both", screensaverAfter: "10", darkAfter: "360" };
const night = { nightFrom: "22:00", nightTo: "06:00" };

const storedIn = (directory: string) => withDatabase(directory, (database) =>
  database.prepare("SELECT id, night_from AS nightFrom, night_to AS nightTo FROM wall_display ORDER BY id").all().map((row) => ({ ...row })));

/** What a page states on its root element, read as the wall scripts read it, and when the server says it was sent. */
function stated(page: string) {
  const root = /<html\b[^>]*>/.exec(page)?.[0] ?? "";
  const dataset = Object.fromEntries(Array.from(root.matchAll(/ (data-[\w-]+)="([^"]*)"/g), ([, name, value]) => [hookDataKey(name as Parameters<typeof hookDataKey>[0]), value]));
  return { settings: statedIdleSettings({ dataset }), servedAt: dataset[hookDataKey(wallHooks.servedAt)] };
}

/** What the two controls of each wall display hold, by its number. */
const shown = (administration: string) => Object.fromEntries(Array.from(administration.matchAll(/<span class="display-name">Wall display (\d+)<\/span>([^]*?)<\/li>/g), ([, id, item]) =>
  [id, Object.fromEntries(["nightFrom", "nightTo"].map((field) => [field, new RegExp(`<input name="${field}" type="time" value="([^"]*)"`).exec(item)?.[1]]))]));

/** A claimed household in Chicago with an administrator signed in and two wall displays paired. */
async function household(t: TestContext) {
  const directory = privateDataDirectory(t);
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost, now: () => openedAt });
  t.after(() => app.close());
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  const cookieOf = (answer: Response) => answer.headers.get("set-cookie")?.split(";")[0] ?? "";
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = cookieOf(await post("/sign-in", { password }));
  const pair = async () => {
    const wall = cookieOf(await post("/wall/connect", { serverUrl: origin }));
    const code = /<code[^>]*>([A-F0-9-]+)<\/code>/.exec(await (await send("/wall", wall)).text())?.[1] ?? "";
    assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
    return wall;
  };
  const walls = [await pair(), await pair()];
  return {
    directory, walls, admin, send,
    save: (fields: Record<string, string>) => post(path, { displayId: "2", ...posted, ...fields }, admin),
    wallPage: async (wall: string, address = "/wall/calendar") => (await send(address, wall)).text(),
  };
}

test("night hours arrive as their own numbered migration, which changes nothing else, and every wall display has none", () => {
  assert.equal(migration, 27);
  const dumped = (version: number) => {
    const database = new DatabaseSync(":memory:");
    try {
      database.exec(recordedStatements(recordedDatabase(`schema-version-${version}`)));
      migrateHouseholdDatabase(database, householdMigrations.slice(0, migration));
      const nights = database.prepare("SELECT night_from, night_to FROM wall_display").all().map((row) => ({ ...row }));
      database.exec("UPDATE wall_display SET night_from = NULL, night_to = NULL");
      return { nights, dump: databaseDump(database) };
    } finally {
      database.close();
    }
  };
  const [before, recorded] = [dumped(migration - 1), dumped(migration)];
  assert.deepEqual(before.nights, [{ night_from: null, night_to: null }]);
  assert.deepEqual(recorded.nights, [{ night_from: "22:00", night_to: "06:00" }]);
  assert.equal(before.dump, recorded.dump);
});

test("a household from before night hours has none on its wall display when the server starts, as administration shows and its pages state, which say nothing of a night", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase(`schema-version-${migration - 1}`));
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  assert.deepEqual(storedIn(directory), [{ id: 1, nightFrom: null, nightTo: null }]);
  const page = await (await app.handle(new Request(origin + "/wall/calendar", { headers: { Cookie: recordedWall } }))).text();
  assert.equal(stated(page).settings?.nightHours, undefined);
  assert.doesNotMatch(/<html\b[^>]*>/.exec(page)?.[0] ?? "", /night|served/);
});

test("a start and an end are stored for that display alone, shown in its controls and said in words, and stated by its pages with the household's timezone and the server's clock; both empty turn them off again", async (t) => {
  const { directory, walls, admin, save, send, wallPage } = await household(t);
  assert.deepEqual(shown(await (await send("/admin", admin)).text()), { 1: { nightFrom: "", nightTo: "" }, 2: { nightFrom: "", nightTo: "" } });

  const saved = await save(night);
  assert.equal(saved.status, 303);
  const page = await (await send(saved.headers.get("location") ?? "", admin)).text();
  assert.match(page, /<p role="status">Idle settings of wall display 2 saved: screensaver after 10 minutes, then dark after 360 minutes; night hours from 10:00.PM to 6:00.AM\.<\/p>/);
  assert.deepEqual(shown(page), { 1: { nightFrom: "", nightTo: "" }, 2: night });
  assert.deepEqual(storedIn(directory), [{ id: 1, nightFrom: null, nightTo: null }, { id: 2, ...night }]);
  const settings = { ...defaultIdleSettings, nightHours: { from: "22:00", to: "06:00", timezone: "America/Chicago" } };
  // The lists page has no calendar, whose own hooks say the timezone and the server's clock.
  for (const address of ["/wall/calendar", "/wall/lists"]) {
    assert.deepEqual(stated(await wallPage(walls[1], address)), { settings, servedAt: String(openedAt) }, address);
    assert.deepEqual(stated(await wallPage(walls[0], address)), { settings: defaultIdleSettings, servedAt: undefined }, address);
  }
  const replies = await Promise.all(walls.map(async (wall) => JSON.parse(await wallPage(wall, "/wall/snapshot?month=2027-06"))));
  assert.deepEqual(replies.map(({ idleSettings }) => idleSettings), [defaultIdleSettings, settings]);
  assert.equal(replies[0].revision, replies[1].revision);

  assert.equal((await save({ nightFrom: "", nightTo: "" })).status, 303);
  assert.deepEqual(storedIn(directory)[1], { id: 2, nightFrom: null, nightTo: null });
  assert.deepEqual(stated(await wallPage(walls[1])).settings, defaultIdleSettings);
});

for (const whenIdle of ["both", "screensaver", "dark"]) {
  test(`night hours are stored with the choice of ${whenIdle}, and may stay inside one day`, async (t) => {
    const { directory, save } = await household(t);
    for (const [nightFrom, nightTo] of [["22:00", "06:00"], ["00:00", "05:30"], ["23:59", "00:00"], ["01:00", "00:59"]]) {
      assert.equal((await save({ whenIdle, nightFrom, nightTo })).status, 303);
      assert.deepEqual(storedIn(directory)[1], { id: 2, nightFrom, nightTo });
    }
  });
}

const startMissing = "Enter the time the night starts, or leave both empty for no night hours.";
const endMissing = "Enter the time the night ends, or leave both empty for no night hours.";
for (const { what, fields, field, says } of [
  { what: "a start without an end", fields: [{ nightFrom: "22:00", nightTo: "" }, { nightFrom: "22:00" }], field: "nightTo", says: endMissing },
  { what: "an end without a start", fields: [{ nightFrom: "", nightTo: "06:00" }, { nightTo: "06:00" }], field: "nightFrom", says: startMissing },
  { what: "the same time twice", fields: [{ nightFrom: "22:00", nightTo: "22:00" }], field: "nightTo", says: "The night must end at another time than it starts." },
  {
    what: "a start that is not a time",
    fields: ["ten", "24:00", "22:60", "9:00", "22", "22:00:00", " 22:00", "22:00\n", "-1:00", "10:00 PM", "٢٢:٠٠", '"><script>alert(1)</script>'].map((nightFrom) => ({ nightFrom, nightTo: "06:00" })),
    field: "nightFrom", says: startMissing,
  },
  { what: "an end that is not a time", fields: ["six", "24:00", "6:00"].map((nightTo) => ({ nightFrom: "22:00", nightTo })), field: "nightTo", says: endMissing },
]) {
  test(`${what} is refused with that field named, and stores nothing, of the other idle settings neither`, async (t) => {
    const { directory, save } = await household(t);
    await save({ nightFrom: "21:00", nightTo: "07:00" });
    for (const given of fields as Record<string, string>[]) {
      const name = JSON.stringify(given);
      const refused = await save({ darkAfter: "90", ...given });
      const page = await refused.text();
      assert.equal(refused.status, 400, name);
      assert.ok(page.includes(`id="page-error">${says}</p>`), name);
      assert.equal(page.split('id="page-error"').length, 2, name);
      // Directly above its own control, in the form of that wall display.
      assert.ok(new RegExp(`name="displayId" value="2">(?:(?!</form>)[^])*id="page-error">[^<]*</p>\\s*<label>(?:(?!</label>)[^])* name="${field}"`).test(page), name);
      const invalid = page.match(/<(?:select|input)\b[^>]*aria-invalid="true"[^>]*>/g) ?? [];
      assert.equal(invalid.length, 1, name);
      for (const marked of [new RegExp(` name="${field}"`), / autofocus/, / aria-describedby="page-error [\w-]+-2"/]) assert.match(invalid[0], marked, name);
      assert.doesNotMatch(page, /<script>alert/);
      assert.deepEqual(storedIn(directory)[1], { id: 2, nightFrom: "21:00", nightTo: "07:00" }, name);
      assert.equal(withDatabase(directory, (database) => database.prepare("SELECT dark_after_minutes AS dark FROM wall_display WHERE id = 2").get()?.dark), 360, name);
      if (!name.includes("script")) assert.deepEqual(shown(page)[2], { nightFrom: "", nightTo: "", ...given }, name);
    }
  });
}

test("each display's night controls have names of their own and are described by what night hours do and how to have none", async (t) => {
  const { admin, send } = await household(t);
  const page = await (await send("/admin", admin)).text();
  for (const id of [1, 2]) {
    for (const [name, field] of [["Night starts", "nightFrom"], ["Night ends", "nightTo"]]) {
      const described = new RegExp(`<label>${name}<span class="visually-hidden"> of wall display ${id}</span><input name="${field}" type="time" value="" aria-describedby="([\\w-]+-${id})">`).exec(page)?.[1];
      assert.ok(described && new RegExp(` id="${described}" class="help">[^<]*Leave both empty for no night hours\\.<`).test(page), `${name} of ${id}`);
    }
  }
});

test("the store itself refuses night hours that no form can save", async (t) => {
  const { directory, save } = await household(t);
  await save(night);
  for (const change of ["night_from = NULL", "night_to = NULL", "night_from = '06:00'", "night_to = '22:00'", "night_from = '24:00'", "night_to = '6:00'", "night_from = '22:60'", "night_from = 'ten', night_to = 'six'"]) {
    assert.throws(() => withDatabase(directory, (database) => database.exec(`UPDATE wall_display SET ${change} WHERE id = 2`)), /constraint failed/, change);
  }
  assert.deepEqual(storedIn(directory)[1], { id: 2, ...night });
});

test("night hours that cannot be followed are none of a display's idle settings, on a page or in what is kept; without any, a page and a snapshot from before them go on", () => {
  const nightHours = { from: "22:00", to: "06:00", timezone: "America/Chicago" };
  const dataset = (settings: Parameters<typeof idleSettingsAttributes>[0]) => Object.fromEntries(idleSettingsAttributes(settings).map(([hook, value]) => [hookDataKey(hook), value]));
  for (const settings of [defaultIdleSettings, { ...defaultIdleSettings, nightHours }]) {
    assert.equal(isIdleSettings(settings), true);
    assert.deepEqual(statedIdleSettings({ dataset: dataset(settings) }), settings);
  }
  for (const wrong of [null, {}, "22:00", { ...nightHours, from: "24:00" }, { ...nightHours, to: "22:00" }, { ...nightHours, to: undefined }, { ...nightHours, timezone: "" }, { from: "22:00", to: "06:00" }]) {
    assert.equal(isIdleSettings({ ...defaultIdleSettings, nightHours: wrong }), false, JSON.stringify(wrong));
  }
});
