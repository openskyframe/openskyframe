// Preparing an update and the write pause it starts: the prepare-update command run against a data directory that
// holds the recorded household, as the update sequence runs it with the server stopped, and requests to the
// application's handler opened afterwards on the same directory. What an administrator and a deployment tool can
// observe: the command's exit status, the files in the data directory and the backup destination, what a backup
// archive holds once opened with the recovery key, and the replies of the application under the update hold.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { openBackupArchive } from "../src/backup-archive.ts";
import { runCommand, type CommandOptions } from "../src/command.ts";
import { householdMigrations, type Migration } from "../src/household-migrations.ts";
import { databaseDump, recordedDatabase } from "./database-recording.ts";
import { databaseFile, dentist, privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { lesson, origin, password, postedBy, withFields, type Fields } from "./series-fixture.ts";

const manifest: { version: string } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const currentSchemaVersion = householdMigrations.length;
const updateMessage = "The household is being updated. Nothing was changed. Try again in a few minutes.";

type Options = Partial<Parameters<typeof openAdministration>[0]>;

/** Requests to an application opened on a data directory, as the administration tests send them. */
function opened(t: TestContext, directory: string, options: Options = {}) {
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost, ...options });
  let closed = false;
  const close = () => {
    if (!closed) app.close();
    closed = true;
  };
  t.after(close);
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | Fields, cookie = "", headers: Record<string, string> = {}) =>
    app.handle(new Request(origin + path, {
      method: "POST", headers: { Origin: origin, Cookie: cookie, ...headers }, body: new URLSearchParams(fields),
    }));
  const signIn = async () => {
    const cookie = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie, "Expected the recorded administrator to sign in");
    return cookie;
  };
  return { app, send, post, signIn, close };
}

type Opened = ReturnType<typeof opened>;

/** Sets up backups from administration, as the administrator does: asks for a recovery key and types it back. */
async function setUpBackups(household: Opened) {
  const admin = await household.signIn();
  const shown = await (await household.post("/admin/backups/recovery-key", {}, admin)).text();
  const recoveryKey = shown.match(/<code class="recovery-key">([^<]+)<\/code>/)?.[1];
  assert.ok(recoveryKey, "Expected a recovery key to be shown");
  assert.equal((await household.post("/admin/backups/recovery-key/confirm", { recoveryKey }, admin)).status, 303);
  return recoveryKey;
}

/**
 * A stopped household: the recorded household in a data directory, opened once by the application (which brings it
 * to the current schema version) and closed again, with backups set up unless said otherwise.
 */
async function stoppedHousehold(t: TestContext, { backups = true } = {}) {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-1"));
  const household = opened(t, directory);
  const recoveryKey = backups ? await setUpBackups(household) : undefined;
  household.close();
  return { directory, recoveryKey };
}

function prepare(directory: string, options: Partial<CommandOptions> = {}) {
  return runCommand(["prepare-update"], { environment: { OPENSKYFRAME_DATA_DIR: directory }, ...options });
}

const destination = (directory: string) => join(directory, "backups");
const destinationFiles = (directory: string) => existsSync(destination(directory)) ? readdirSync(destination(directory)).sort() : [];
const rollbackCopy = (directory: string) => join(directory, "rollback-copy.sqlite3");
const hold = (directory: string) => join(directory, "update-hold.json");
const dump = (directory: string) => withDatabase(directory, databaseDump);

/** The Updates notice of the administration page, or nothing when the page has none. */
async function updatesNotice(household: Opened) {
  const page = await (await household.send("/admin", await household.signIn())).text();
  return page.match(/<h2>Updates<\/h2>([\s\S]*?)<h2>/)?.[1];
}

/** Whether the application accepts a change: a new event saved from the paired wall display's add form. */
async function acceptsAnEvent(household: Opened, title = "Swimming") {
  const saved = await household.post("/wall/events", {
    requestId: crypto.randomUUID(), title, kind: "all-day", date: "2027-06-23", month: "2027-06",
  }, recordedWall);
  const june = await (await household.send("/wall/calendar?month=2027-06", recordedWall)).text();
  return saved.status === 303 && june.includes(title);
}

test("preparing against a stopped household with backups set up exits zero and leaves a pre-update archive in the destination, an owner-only rollback copy in the data directory, and the hold naming the version, schema version and time being left", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const before = Date.now();

  const result = await prepare(directory);

  assert.equal(result.status, 0, result.output);
  const archives = destinationFiles(directory);
  assert.equal(archives.length, 1);
  assert.match(archives[0], /^openskyframe-pre-update-.+\.sqlite3\.gz\.age$/);
  assert.ok(existsSync(rollbackCopy(directory)), "Expected a rollback copy");
  assert.equal(statSync(rollbackCopy(directory)).mode & 0o777, 0o600);
  const held = JSON.parse(readFileSync(hold(directory), "utf8"));
  assert.equal(held.version, manifest.version);
  assert.equal(held.schemaVersion, currentSchemaVersion);
  assert.ok(held.heldAt >= before && held.heldAt <= Date.now());
  assert.ok(!readdirSync(directory).some((file) => file.endsWith(".partial")), "Expected no part-written file");
});

test("the pre-update archive opens with the recovery key and holds the household's events, and the rollback copy holds the wall display credentials that the archive does not", async (t) => {
  const { directory, recoveryKey } = await stoppedHousehold(t);
  assert.equal((await prepare(directory)).status, 0);

  const to = join(privateDataDirectory(t), "opened.sqlite3");
  await openBackupArchive({ archive: join(destination(directory), destinationFiles(directory)[0]), recoveryKey: recoveryKey!, to });
  const archive = new DatabaseSync(to, { readOnly: true });
  t.after(() => archive.close());
  const copy = new DatabaseSync(rollbackCopy(directory), { readOnly: true });
  t.after(() => copy.close());

  const titles = (database: DatabaseSync) => database.prepare("SELECT title FROM native_calendar_events ORDER BY title").all().map(({ title }) => title);
  assert.deepEqual(titles(archive), ["Dentist", "Family picnic", "Piano lesson"]);
  assert.deepEqual(archive.prepare("SELECT credential_hash FROM wall_display").all(), []);
  assert.equal(copy.prepare("SELECT count(*) AS count FROM wall_display WHERE credential_hash IS NOT NULL").get()?.count, 1);
  assert.deepEqual(titles(copy), ["Dentist", "Family picnic", "Piano lesson"]);
});

for (const { name, arrange, reason } of [
  { name: "with backups not set up", arrange: () => ({ backups: false }), reason: /Backups are not set up\./ },
  {
    name: "with the destination unavailable",
    arrange: () => ({ backups: true, before: (directory: string) => writeFileSync(destination(directory), "not a directory") }),
    reason: /The backup destination cannot be written to, or is full\./,
  },
]) {
  test(`${name}, preparing exits non-zero, leaves no rollback copy and no hold, and the application opened afterwards accepts writes and shows in administration that an update was not started and why`, async (t) => {
    const { backups, before } = arrange() as { backups: boolean; before?: (directory: string) => void };
    const { directory } = await stoppedHousehold(t, { backups });
    before?.(directory);

    const result = await prepare(directory);

    assert.notEqual(result.status, 0);
    assert.match(result.output, /^The update was not started\. The pre-update backup failed\./);
    assert.match(result.output, reason);
    assert.ok(!result.output.includes("\n"), "Expected a one-line reason");
    assert.ok(!existsSync(rollbackCopy(directory)), "Expected no rollback copy");
    assert.ok(!existsSync(hold(directory)), "Expected no hold");
    const household = opened(t, directory);
    assert.equal((await (await household.send("/health")).json()).writes, "accepted");
    assert.ok(await acceptsAnEvent(household), "Expected the application to accept a new event");
    const notice = await updatesNotice(household);
    assert.match(notice ?? "", new RegExp(`An update from version ${manifest.version.replaceAll(".", "\\.")} at schema version ${currentSchemaVersion} was not started`));
    assert.match(notice ?? "", /The pre-update backup failed\./);
    assert.match(notice ?? "", reason);
  });
}

test("with too little free space, preparing exits non-zero before writing an archive, and administration shows why the update was not started", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const asked: string[] = [];

  const result = await prepare(directory, { freeSpace: (path) => { asked.push(path); return 1024; } });

  assert.equal(result.status, 1);
  assert.equal(result.output, "The update was not started. There was not enough free space for the pre-update backup and the rollback copy.");
  assert.ok(asked.length > 0, "Expected free space to be asked for");
  assert.deepEqual(destinationFiles(directory), []);
  assert.ok(!existsSync(rollbackCopy(directory)) && !existsSync(hold(directory)));
  const household = opened(t, directory);
  assert.match(await updatesNotice(household) ?? "", /There was not enough free space for the pre-update backup and the rollback copy\./);
  assert.ok(await acceptsAnEvent(household));
});

test("while an application holds the data directory, preparing refuses and changes nothing", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const household = opened(t, directory);
  const files = readdirSync(directory).sort();
  const database = readFileSync(databaseFile(directory));

  const result = await prepare(directory);

  assert.equal(result.status, 1);
  assert.equal(result.output, "A server is using the data directory. Stop it before preparing an update. Nothing was changed.");
  assert.deepEqual(readdirSync(directory).sort(), files);
  assert.ok(readFileSync(databaseFile(directory)).equals(database), "Expected the household database to be unchanged");
  assert.ok(await acceptsAnEvent(household));
});

test("preparing a second time while a hold exists refuses and changes nothing", async (t) => {
  const { directory } = await stoppedHousehold(t);
  assert.equal((await prepare(directory)).status, 0);
  const files = readdirSync(directory).sort();
  const archives = destinationFiles(directory);
  const contents = files.filter((file) => statSync(join(directory, file)).isFile()).map((file) => readFileSync(join(directory, file)));

  const result = await prepare(directory);

  assert.equal(result.status, 1);
  assert.equal(result.output, "An update is unfinished. End it with complete-update or roll-back-update before preparing another. Nothing was changed.");
  assert.deepEqual(readdirSync(directory).sort(), files);
  assert.deepEqual(destinationFiles(directory), archives);
  const after = files.filter((file) => statSync(join(directory, file)).isFile()).map((file) => readFileSync(join(directory, file)));
  assert.deepEqual(after, contents);
});

/** A household prepared for an update, and the application opened on it under the hold. */
async function heldHousehold(t: TestContext, options: Options = {}) {
  const { directory } = await stoppedHousehold(t);
  assert.equal((await prepare(directory)).status, 0);
  return { directory, household: opened(t, directory, options) };
}

test("an application opened under the hold serves the month view and an event's details to a paired wall display", async (t) => {
  const { household } = await heldHousehold(t);

  const month = await household.send("/wall/calendar?month=2027-06", recordedWall);
  const details = await household.send(`/wall/events/view?event=${dentist}&month=2027-06`, recordedWall);

  assert.equal(month.status, 200);
  assert.match(await month.text(), /Dentist/);
  assert.equal(details.status, 200);
  const page = await details.text();
  assert.match(page, /Dentist/);
  assert.match(page, /Bring the forms/);
});

test("under the hold, creating, changing and deleting an event, cancelling an occurrence, editing a series, changing calendar settings, approving and revoking a wall display, and requesting a pairing code are each refused with the update message, and the database is unchanged after each", async (t) => {
  // A wall display waits with a pairing code, asked for before the update.
  const { directory } = await stoppedHousehold(t);
  const before = opened(t, directory);
  assert.equal((await before.post("/wall/connect", { serverUrl: origin + "/" })).status, 303);
  before.close();
  const pairingCode = withDatabase(directory, (database) => database.prepare("SELECT pairing_code FROM wall_display WHERE pairing_code IS NOT NULL").get()?.pairing_code);
  assert.equal(typeof pairingCode, "string", "Expected a pairing code waiting for approval");
  assert.equal((await prepare(directory)).status, 0);
  const household = opened(t, directory);
  const admin = await household.signIn();

  const formOf = async (path: string) => postedBy(await (await household.send(path, recordedWall)).text());
  const dentistEdit = await formOf(`/wall/events/edit?event=${dentist}&month=2027-06`);
  const dentistDelete = await formOf(`/wall/events/delete?event=${dentist}&month=2027-06`);
  const cancelOccurrence = await formOf(`/wall/events/delete?event=${lesson}&month=2027-06&occurrence=2027-06-10&scope=occurrence`);
  const seriesEdit = await formOf(`/wall/events/edit?event=${lesson}&month=2027-06&occurrence=2027-06-10&scope=series`);

  const refusals: [string, () => Promise<Response>][] = [
    ["creating an event", () => household.post("/wall/events", {
      requestId: crypto.randomUUID(), title: "Swimming", kind: "all-day", date: "2027-06-23", month: "2027-06",
    }, recordedWall)],
    ["changing an event", () => household.post(dentistEdit.path, withFields(dentistEdit.fields, { title: "Orthodontist" }), recordedWall)],
    ["deleting an event", () => household.post(dentistDelete.path, dentistDelete.fields, recordedWall)],
    ["cancelling an occurrence", () => household.post(cancelOccurrence.path, cancelOccurrence.fields, recordedWall)],
    ["editing a series", () => household.post(seriesEdit.path, withFields(seriesEdit.fields, { title: "Violin lesson", password }), recordedWall)],
    ["changing calendar settings", () => household.post("/admin/calendar", { visibility: "busy-only" }, admin)],
    ["approving a wall display", () => household.post("/admin/displays", { code: String(pairingCode) }, admin)],
    ["revoking a wall display", () => household.post("/admin/displays/revoke", { displayId: "1" }, admin)],
    ["requesting a pairing code", () => household.post("/wall/connect", { serverUrl: origin + "/" })],
  ];
  for (const [label, refused] of refusals) {
    const database = dump(directory);
    const response = await refused();
    assert.equal(response.status, 503, label);
    assert.match(await response.text(), new RegExp(updateMessage.replaceAll(".", "\\.")), label);
    assert.equal(dump(directory), database, `Expected the database to be unchanged after ${label}`);
  }
});

test("under the hold, a refused save from the wall display's event form is answered with the structured refusal carrying the update reason, and a form the browser posts is answered with its fields as entered", async (t) => {
  const { directory, household } = await heldHousehold(t);
  const edit = postedBy(await (await household.send(`/wall/events/edit?event=${dentist}&month=2027-06`, recordedWall)).text());
  const entered = withFields(edit.fields, { title: "Orthodontist", notes: "Ask about the retainer" });
  const database = dump(directory);

  const fromScript = await household.post(edit.path, entered, recordedWall, { Accept: "application/json" });
  const fromBrowser = await household.post(edit.path, entered, recordedWall);
  const added = await household.post("/wall/events", {
    requestId: crypto.randomUUID(), title: "Swimming", kind: "all-day", date: "2027-06-23", month: "2027-06",
  }, recordedWall);

  assert.equal(fromScript.status, 503);
  assert.match(fromScript.headers.get("content-type") ?? "", /^application\/json\b/);
  assert.deepEqual(await fromScript.json(), { outcome: "paused", message: updateMessage });
  assert.equal(fromBrowser.status, 503);
  const page = await fromBrowser.text();
  assert.match(page, /value="Orthodontist"/);
  assert.match(page, /Ask about the retainer/);
  assert.equal(added.status, 503);
  assert.match(await added.text(), /value="Swimming"/);
  assert.equal(dump(directory), database);
});

test("under the hold, the administrator can sign in and sign out", async (t) => {
  const { household } = await heldHousehold(t);

  const signIn = await household.post("/sign-in", { password });
  const cookie = signIn.headers.get("set-cookie")?.split(";")[0] ?? "";
  const administration = await household.send("/admin", cookie);
  const signOut = await household.post("/sign-out", {}, cookie);
  const afterSignOut = await household.send("/admin", cookie);

  assert.equal(signIn.status, 303);
  assert.equal(signIn.headers.get("location"), "/admin");
  assert.equal(administration.status, 200);
  assert.equal(signOut.status, 303);
  assert.equal(afterSignOut.status, 303);
  assert.equal(afterSignOut.headers.get("location"), "/sign-in");
});

test("under the hold, the health reply says writes are paused and its status is working", async (t) => {
  const { household } = await heldHousehold(t);

  const reply = await household.send("/health");

  assert.equal(reply.status, 200);
  const health = await reply.json();
  assert.equal(health.status, "working");
  assert.equal(health.writes, "paused");
});

test("under the hold, a pending migration (injected) is applied at start, and writes stay paused", async (t) => {
  const extra: Migration = { number: currentSchemaVersion + 1, name: "later build", change: (database) => database.exec("CREATE TABLE later_build (id INTEGER PRIMARY KEY) STRICT") };
  const { directory, household } = await heldHousehold(t, { migrations: [...householdMigrations, extra] });

  const health = await (await household.send("/health")).json();

  assert.equal(health.schemaVersion, currentSchemaVersion + 1);
  assert.equal(health.writes, "paused");
  household.close();
  assert.equal(withDatabase(directory, (database) => database.prepare("PRAGMA user_version").get()?.user_version), currentSchemaVersion + 1);
});

test("an application closed and opened again under the hold is still in a write pause, and administration says an update is unfinished and names the two commands that end it", async (t) => {
  const { directory, household } = await heldHousehold(t);
  household.close();

  const again = opened(t, directory);

  assert.equal((await (await again.send("/health")).json()).writes, "paused");
  assert.ok(!await acceptsAnEvent(again), "Expected the new event to be refused");
  const notice = await updatesNotice(again) ?? "";
  assert.match(notice, new RegExp(`An update is unfinished from version ${manifest.version.replaceAll(".", "\\.")} at schema version ${currentSchemaVersion}`));
  assert.match(notice, /complete-update/);
  assert.match(notice, /roll-back-update/);
});

test("a database at schema version 2, from before update records, is brought forward at start to the migration that stores them, and then records an update that was not started", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-2"));
  opened(t, directory).close();
  assert.equal(withDatabase(directory, (database) => database.prepare("PRAGMA user_version").get()?.user_version), currentSchemaVersion);
  writeFileSync(destination(directory), "not a directory");

  assert.equal((await prepare(directory)).status, 1);

  assert.match(await updatesNotice(opened(t, directory)) ?? "", /was not started/);
});
