// Checking the recovery key against the newest backup archive, from administration: requests to the application's
// handler over a data directory that holds the recorded household, and what an administrator can observe of them.
// The reply, the files in the data directory and the backup destination, and the live database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { backupPublicKey, generateRecoveryKey, writeBackupArchive } from "../src/backup-archive.ts";
import { householdMigrations } from "../src/household-migrations.ts";
import { databaseDump, recordedDatabase } from "./database-recording.ts";
import { databaseFile, privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

/** A data directory holding the recorded household, with the application open on it and its administrator signed in. */
async function recordedHousehold(t: TestContext, statements = recordedDatabase("schema-version-1")) {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, statements);
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "", formOrigin = origin) => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: formOrigin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin, "Expected the recorded administrator to sign in");
  return { directory, send, post, admin };
}

type Household = Awaited<ReturnType<typeof recordedHousehold>>;

/** Sets up backups: asks for a recovery key, reads it from the page that shows it, and types it back. */
async function setUpBackups(household: Household) {
  const shown = await (await household.post("/admin/backups/recovery-key", {}, household.admin)).text();
  const recoveryKey = shown.match(/<code class="recovery-key">([^<]+)<\/code>/)?.[1];
  assert.ok(recoveryKey, "Expected the page to show a recovery key");
  assert.equal((await household.post("/admin/backups/recovery-key/confirm", { recoveryKey }, household.admin)).status, 303);
  return recoveryKey;
}

async function backUpNow(household: Household) {
  // Archive names carry the time to the millisecond: one backup after another is never named the same.
  await new Promise((resolve) => setTimeout(resolve, 2));
  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);
}

function destination(household: Household) {
  return join(household.directory, "backups");
}

/** The archives in the backup destination, newest last: their names carry the time they were written. */
function archives(household: Household) {
  return existsSync(destination(household)) ? readdirSync(destination(household)).sort() : [];
}

function newestArchive(household: Household) {
  const newest = archives(household).at(-1);
  assert.ok(newest, "Expected a backup archive in the destination");
  return join(destination(household), newest);
}

/** Every file in the data directory, the backup destination's included. */
function dataDirectoryFiles(directory: string): string[] {
  return (readdirSync(directory, { recursive: true }) as string[]).map((file) => join(directory, file)).filter((file) => statSync(file).isFile()).sort();
}

/** The time the Backups section lists for an archive, as the time element that carries it. */
async function listedTime(household: Household, name: string) {
  const page = await (await household.send("/admin", household.admin)).text();
  const time = page.match(new RegExp(`<span class="archive-name">${name.replaceAll(".", "\\.")}</span>\\s*<span>(<time datetime="[^"]+">[^<]+</time>)`))?.[1];
  assert.ok(time, `Expected the Backups section to list ${name} with its time`);
  return time;
}

/** Checks a recovery key, as the form in the Backups section sends it, and gives the reply's status and text. */
async function checkRecoveryKey(household: Household, recoveryKey: string, cookie = household.admin, formOrigin = origin) {
  const response = await household.post("/admin/backups/recovery-key/check", { recoveryKey }, cookie, formOrigin);
  return { status: response.status, page: await response.text() };
}

const opensNewest = /The recovery key opens the newest backup archive/;
const wrongKey = /That is the wrong recovery key: it opens no backup archive held\./;
const damaged = /The recovery key is the right one, but the newest backup archive, [\s\S]*? is damaged/;
const onlyOlder = /The recovery key opens only older backup archives\./;
const nothingYet = /There is nothing to check yet: no backup archive is held\./;
const anyOutcome = [opensNewest, wrongKey, damaged, onlyOlder, nothingYet];

/** Asserts that the reply reports the one outcome given, and none of the others. */
function assertOutcome(page: string, outcome: RegExp) {
  for (const other of anyOutcome) {
    if (other === outcome) assert.match(page, other);
    else assert.doesNotMatch(page, other);
  }
}

/** The live database, read through a connection of its own beside the application's, as statements. */
function liveDump(household: Household) {
  const database = new DatabaseSync(databaseFile(household.directory), { readOnly: true });
  try {
    return databaseDump(database);
  } finally {
    database.close();
  }
}

/** The records of recovery key checks in the live database. */
function checkRecords(household: Household) {
  const database = new DatabaseSync(databaseFile(household.directory), { readOnly: true });
  try {
    return database.prepare("SELECT checked_at, outcome FROM recovery_key_checks ORDER BY id").all().map((row) => ({ ...row }));
  } finally {
    database.close();
  }
}

/** Changes one byte of a file, at a position counted from its end when negative. */
function changeByte(file: string, at: number) {
  const bytes = readFileSync(file);
  const index = at < 0 ? bytes.length + at : at;
  bytes[index] ^= 0x01;
  writeFileSync(file, bytes);
}

/** Changes one character of the X25519 recipient stanza's ephemeral share, in the archive's header, to another base64 character. */
function changeRecipientStanza(file: string) {
  const bytes = readFileSync(file);
  const stanza = bytes.indexOf("-> X25519 ") + "-> X25519 ".length + 10;
  bytes[stanza] = bytes[stanza] === 0x41 ? 0x42 : 0x41;
  writeFileSync(file, bytes);
}

test("with the correct recovery key, the check reports that the key opens the newest backup archive and names that archive's time", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  await backUpNow(household);
  const newest = archives(household).at(-1)!;

  const { status, page } = await checkRecoveryKey(household, recoveryKey);

  assert.equal(status, 200);
  assertOutcome(page, opensNewest);
  assert.ok(page.includes(`The recovery key opens the newest backup archive, <span class="archive-name">${newest}</span>, written ${await listedTime(household, newest)}.`), page);
  assert.deepEqual(checkRecords(household).map(({ outcome }) => outcome), ["opens-newest-archive"]);
});

test("with a well-formed recovery key that was never this household's, the check reports that it opens no archive held", async (t) => {
  const household = await recordedHousehold(t);
  await setUpBackups(household);
  await backUpNow(household);

  const { status, page } = await checkRecoveryKey(household, generateRecoveryKey());

  assert.equal(status, 200);
  assertOutcome(page, wrongKey);
  assert.deepEqual(checkRecords(household).map(({ outcome }) => outcome), ["opens-no-archive-held"]);
});

test("after a recovery key replacement and a new backup, the old recovery key is reported as opening only older archives, and the new one as opening the newest", async (t) => {
  const household = await recordedHousehold(t);
  const old = await setUpBackups(household);
  await backUpNow(household);
  const older = archives(household).at(-1)!;
  const replacement = await setUpBackups(household);
  await backUpNow(household);

  const { status, page } = await checkRecoveryKey(household, old);

  assert.equal(status, 200);
  assertOutcome(page, onlyOlder);
  assert.ok(page.includes(`The newest it opens is <span class="archive-name">${older}</span>, written ${await listedTime(household, older)}.`), page);
  assertOutcome((await checkRecoveryKey(household, replacement)).page, opensNewest);
  assert.deepEqual(checkRecords(household).map(({ outcome }) => outcome), ["opens-only-older-archives", "opens-newest-archive"]);
});

test("with the newest archive damaged on disk, the check with the correct recovery key reports a damaged archive and not a wrong key", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  changeByte(newestArchive(household), -20);

  const { status, page } = await checkRecoveryKey(household, recoveryKey);

  assert.equal(status, 200);
  assertOutcome(page, damaged);
  assert.deepEqual(checkRecords(household).map(({ outcome }) => outcome), ["archive-damaged"]);
});

test("the typed recovery key is checked against the stored public key before the archive is opened: with the newest archive's bytes replaced by others, a key whose public half differs is the wrong recovery key, and the matching key reports a damaged archive", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  writeFileSync(newestArchive(household), "not an archive at all");

  assertOutcome((await checkRecoveryKey(household, generateRecoveryKey())).page, wrongKey);
  assertOutcome((await checkRecoveryKey(household, recoveryKey)).page, damaged);
  assert.deepEqual(checkRecords(household).map(({ outcome }) => outcome), ["opens-no-archive-held", "archive-damaged"]);
});

test("a recovery key that matches the stored public key but cannot open the newest archive, whose recipient stanza was changed, is reported as a damaged archive and not as the wrong recovery key", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  changeRecipientStanza(newestArchive(household));

  assertOutcome((await checkRecoveryKey(household, recoveryKey)).page, damaged);
});

test("a newest archive that opens with the recovery key into something that is not an intact database is reported as damaged", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  const notADatabase = join(privateDataDirectory(t), "not-a-database");
  writeFileSync(notADatabase, "SQLite format 3\0" + "x".repeat(5000));
  const archive = newestArchive(household);
  rmSync(archive);
  await writeBackupArchive({ from: notADatabase, archive, publicKey: backupPublicKey(recoveryKey) });
  const before = dataDirectoryFiles(household.directory);

  assertOutcome((await checkRecoveryKey(household, recoveryKey)).page, damaged);
  assert.deepEqual(dataDirectoryFiles(household.directory), before);
});

test("with backups set up and no archive yet, the check says there is nothing to check yet", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);

  const { status, page } = await checkRecoveryKey(household, recoveryKey);

  assert.equal(status, 200);
  assertOutcome(page, nothingYet);
  assert.deepEqual(checkRecords(household).map(({ outcome }) => outcome), ["no-archive-yet"]);
});

test("an archive recorded but no longer in the backup destination is not held: with none left, there is nothing to check yet", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  rmSync(newestArchive(household));

  assertOutcome((await checkRecoveryKey(household, recoveryKey)).page, nothingYet);
});

test("after a check, the live database's events, settings and schema version are unchanged, and the only new row is the record of the check, with its time and outcome", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  const before = liveDump(household);
  const startedAt = Date.now();

  for (const [key, damage] of [[recoveryKey, false], [generateRecoveryKey(), false], [recoveryKey, true]] as const) {
    if (damage) changeByte(newestArchive(household), -20);
    await checkRecoveryKey(household, key);
  }

  const records = checkRecords(household);
  assert.deepEqual(records.map(({ outcome }) => outcome), ["opens-newest-archive", "opens-no-archive-held", "archive-damaged"]);
  assert.ok(records.every(({ checked_at: at }) => Number(at) >= startedAt && Number(at) <= Date.now()));
  const added = liveDump(household).split("\n").filter((line) => !before.split("\n").includes(line));
  assert.deepEqual(added.map((line) => line.replace(/VALUES \(.*\);$/, "")), Array(3).fill("INSERT INTO recovery_key_checks (id, checked_at, outcome) "));
  assert.equal(liveDump(household).split("\n").filter((line) => !line.startsWith("INSERT INTO recovery_key_checks ")).join("\n"),
    before.split("\n").filter((line) => !line.startsWith("INSERT INTO recovery_key_checks ")).join("\n"));
});

test("after a check, no decrypted file remains in the data directory or the backup destination, whether the check succeeds or fails", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  const files = () => dataDirectoryFiles(household.directory);

  const before = files();
  assertOutcome((await checkRecoveryKey(household, recoveryKey)).page, opensNewest);
  assert.deepEqual(files(), before);
  assertOutcome((await checkRecoveryKey(household, generateRecoveryKey())).page, wrongKey);
  assert.deepEqual(files(), before);
  changeByte(newestArchive(household), -20);
  assertOutcome((await checkRecoveryKey(household, recoveryKey)).page, damaged);
  assert.deepEqual(files(), before);
  changeRecipientStanza(newestArchive(household));
  assertOutcome((await checkRecoveryKey(household, recoveryKey)).page, damaged);
  assert.deepEqual(files(), before);
});

test("a wall request made while the check is running is answered before the check ends", async (t) => {
  const household = await recordedHousehold(t);
  // Enough events that the archive takes several steps to open.
  withDatabase(household.directory, (live) => {
    const insert = live.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes) VALUES (?, 'all-day', '2027-07-01', '2027-07-02', 'Filler', ?)`);
    live.exec("BEGIN");
    for (let index = 0; index < 4000; index += 1) insert.run(randomUUID(), "n".repeat(1000));
    live.exec("COMMIT");
  });
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  let checkEnded = false;

  const check = checkRecoveryKey(household, recoveryKey).then((reply) => {
    checkEnded = true;
    return reply;
  });
  const wall = await household.send("/wall/calendar?month=2027-06", recordedWall);
  const answeredWhileRunning = !checkEnded;

  assert.equal(wall.status, 200);
  assert.ok(answeredWhileRunning, "Expected the wall request to be answered before the check ended");
  assertOutcome((await check).page, opensNewest);
});

test("the recovery key appears in no reply, no log line and no stored row after the check, whatever its outcome", async (t) => {
  const logged: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    t.mock.method(console, method, (...values: unknown[]) => logged.push(values.map(String).join(" ")));
  }
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  const stranger = generateRecoveryKey();

  const replies = [
    await checkRecoveryKey(household, recoveryKey),
    await checkRecoveryKey(household, stranger),
    await checkRecoveryKey(household, recoveryKey.toLowerCase()),
  ];
  changeByte(newestArchive(household), -20);
  replies.push(await checkRecoveryKey(household, recoveryKey));
  replies.push(await checkRecoveryKey(household, recoveryKey.slice(0, -1)));

  assert.deepEqual(replies.map(({ status }) => status), [200, 200, 200, 200, 400]);
  for (const key of [recoveryKey, stranger]) {
    // The key's text, and the part of it that holds the private key's bytes, in either case.
    const secret = key.slice("AGE-SECRET-KEY-1".length, -6);
    for (const text of [...replies.map(({ page }) => page), ...logged]) {
      assert.ok(!text.toUpperCase().includes(secret), "A reply or a log line holds the recovery key");
    }
    for (const file of dataDirectoryFiles(household.directory)) {
      const bytes = readFileSync(file).toString("latin1").toUpperCase();
      assert.ok(!bytes.includes(secret), `${file} holds the recovery key`);
    }
  }
});

test("text that is not a recovery key is refused with its field marked in error, nothing is checked and nothing is recorded", async (t) => {
  const household = await recordedHousehold(t);
  await setUpBackups(household);
  await backUpNow(household);

  const { status, page } = await checkRecoveryKey(household, "my recovery key");

  assert.equal(status, 400);
  assert.match(page, /That is not a recovery key\. A recovery key begins with AGE-SECRET-KEY-1\. Nothing was checked\./);
  assert.match(page, /<input name="recoveryKey"[^>]* aria-describedby="page-error check-recovery-key-help" aria-invalid="true" autofocus>/);
  assert.deepEqual(checkRecords(household), []);
});

test("the check is refused without an administrator session and from another origin, and records nothing", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);

  for (const [cookie, from] of [["", origin], [recordedWall, origin], [household.admin, "https://another.example"]]) {
    const { status, page } = await checkRecoveryKey(household, recoveryKey, cookie, from);
    assert.equal(status, 403, `${cookie ? "a cookie" : "no cookie"} from ${from}`);
    for (const outcome of anyOutcome) assert.doesNotMatch(page, outcome);
  }
  assert.deepEqual(checkRecords(household), []);
});

test("while writes are paused for an update, the check is refused with the update message and records nothing", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  writeFileSync(join(household.directory, "update-hold.json"), JSON.stringify({ version: "0.1.0", schemaVersion: 3, heldAt: Date.now() }), { mode: 0o600 });

  const { status, page } = await checkRecoveryKey(household, recoveryKey);

  assert.equal(status, 503);
  assert.match(page, /The household is being updated\. Nothing was changed\./);
  for (const outcome of anyOutcome) assert.doesNotMatch(page, outcome);
  assert.deepEqual(checkRecords(household), []);
});

test("the Backups section offers the check once backups are set up", async (t) => {
  const household = await recordedHousehold(t);
  const form = /<form method="post" action="\/admin\/backups\/recovery-key\/check">[\s\S]*?<input name="recoveryKey"[\s\S]*?<button type="submit">Check recovery key<\/button>/;
  assert.doesNotMatch(await (await household.send("/admin", household.admin)).text(), form);

  await setUpBackups(household);

  assert.match(await (await household.send("/admin", household.admin)).text(), form);
});

test("a database from before recovery key checks, at schema version 3, is brought forward at start to the table that holds the record of a check, as a numbered migration", async (t) => {
  const household = await recordedHousehold(t, recordedDatabase("schema-version-3"));

  const { schemaVersion, tables } = withDatabase(household.directory, (live) => ({
    schemaVersion: live.prepare("PRAGMA user_version").get()?.user_version,
    tables: live.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'recovery_key_checks'").all().map(({ name }) => name),
  }));

  assert.equal(householdMigrations[3].name, "recovery key checks");
  assert.equal(schemaVersion, householdMigrations.length);
  assert.deepEqual(tables, ["recovery_key_checks"]);
});

/** What the Backups section of the administration page says about the last recovery key check, if anything. */
async function lastCheckShown(household: Household) {
  const page = await (await household.send("/admin", household.admin)).text();
  return page.match(/<p class="last-check">([\s\S]*?)<\/p>/)?.[1];
}

test("the Backups section shows the time and outcome of the last recovery key check, and nothing before the first", async (t) => {
  const household = await recordedHousehold(t);
  await setUpBackups(household);
  await backUpNow(household);
  assert.equal(await lastCheckShown(household), undefined);

  assert.equal((await checkRecoveryKey(household, generateRecoveryKey())).status, 200);
  const [{ checked_at: checkedAt }] = checkRecords(household);

  assert.match(await lastCheckShown(household) ?? "", new RegExp(
    `^The recovery key was last checked at <time datetime="${new Date(Number(checkedAt)).toISOString()}">[^<]+</time>: `
    + "the key checked opens no backup archive held\\.$"));
});

test("after a later check with the correct recovery key, the Backups section shows that one: the key opens the newest backup archive", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  await backUpNow(household);
  assert.equal((await checkRecoveryKey(household, generateRecoveryKey())).status, 200);

  assert.equal((await checkRecoveryKey(household, recoveryKey)).status, 200);

  assert.match(await lastCheckShown(household) ?? "", /: the key checked opens the newest backup archive\.$/);
});
