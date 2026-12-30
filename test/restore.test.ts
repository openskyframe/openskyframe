// Restoring a backup archive with the restore command, onto a data directory no server holds: what the command says,
// what is left in the data directory, and what the application opened on the restored household serves to an
// administrator and a wall display.
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { backupPublicKey, generateRecoveryKey, openBackupArchive, writeBackupArchive } from "../src/backup-archive.ts";
import { keyFingerprint } from "../src/backups.ts";
import { wallPairingPath } from "../src/browser/wall-addresses.ts";
import { runCommand, type CommandOptions } from "../src/command.ts";
import type { TableDeclaration } from "../src/credential-registry.ts";
import { healthPath } from "../src/health.ts";
import { householdMigrations, type Migration } from "../src/household-migrations.ts";
import { operationalLog } from "../src/operational-log.ts";
import { recordedDatabase } from "./database-recording.ts";
import { databaseFile, privateDataDirectory, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { origin } from "./series-fixture.ts";
import { destination, opened, setUpBackups, wallMonths, type Options } from "./update-household.ts";

const recordedArchives = new URL("./recorded/archives/", import.meta.url);
/** The recovery key of the recorded household, whose backup public key the recorded archive was encrypted to. */
const recordedRecoveryKey = "AGE-SECRET-KEY-1GFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPQ4EGAEX";
const currentSchemaVersion = householdMigrations.length;

/**
 * The recorded household with backups set up and one archive written by "Back up now", and the server stopped: the
 * archive, the recovery key that opens it, and what the paired wall display was served of the household's months.
 */
async function backedUpHousehold(
  t: TestContext,
  options: Options = {},
  before: (household: ReturnType<typeof opened>, directory: string, recoveryKey: string) => Promise<void> = async () => {},
) {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-1"));
  const household = opened(t, directory, options);
  const recoveryKey = await setUpBackups(household);
  await before(household, directory, recoveryKey);
  const months = await wallMonths(household);
  assert.equal((await household.post("/admin/backups", {}, await household.signIn())).status, 303);
  household.close();
  const to = options.backupDestination ?? destination(directory);
  const [name] = readdirSync(to).filter((file) => file.endsWith(".age"));
  return { directory, recoveryKey, months, archive: join(to, name) };
}

/**
 * A copy of an archive whose household database has been changed by hand: opened with the recovery key, changed,
 * and encrypted again to the same key, under the same name in another directory.
 */
async function changedArchive(t: TestContext, archive: string, recoveryKey: string, change: (database: import("node:sqlite").DatabaseSync) => void) {
  const work = privateDataDirectory(t);
  await openBackupArchive({ archive, recoveryKey, to: databaseFile(work) });
  withDatabase(work, change);
  const changed = join(work, archive.split("/").at(-1)!);
  await writeBackupArchive({ from: databaseFile(work), archive: changed, publicKey: backupPublicKey(recoveryKey) });
  return changed;
}

/**
 * What a wall display paired now with the restored household is served of the recorded household's months, as
 * wallMonths reads them for the recorded household's own display.
 */
async function monthsOfANewlyPairedDisplay(household: ReturnType<typeof opened>) {
  const display = (await household.post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(display, "Expected the wall display page to give a display cookie");
  const code = (await (await household.send("/wall", display)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.ok(code, "Expected a pairing code");
  assert.equal((await household.post("/admin/displays", { code }, await household.signIn())).status, 303);
  return wallMonths(household, display);
}

/** Runs the restore command on a data directory with the recovery key on standard input, and keeps its log lines. */
async function restore(directory: string, archive: string, recoveryKey: string, { flags = [] as string[], ...options }: Partial<CommandOptions> & { flags?: string[] } = {}) {
  const lines: string[] = [];
  const result = await runCommand(["restore", archive, ...flags], {
    input: Readable.from([recoveryKey + "\n"]), environment: { OPENSKYFRAME_DATA_DIR: directory }, log: operationalLog((line) => lines.push(line)), ...options,
  });
  return { ...result, lines };
}

/** Every file under a directory, with its bytes and permissions, to tell whether anything in it changed. */
function filesIn(directory: string) {
  return Object.fromEntries((readdirSync(directory, { recursive: true }) as string[]).sort().map((name) => {
    const path = join(directory, name);
    const stat = statSync(path);
    return [relative(directory, path), stat.isDirectory() ? "directory" : `${(stat.mode & 0o777).toString(8)} ${readFileSync(path).toString("base64")}`];
  }));
}

/** The text of every file under a directory, to search for what must not be written there. */
function everythingWrittenIn(...directories: string[]) {
  return directories.flatMap((directory) => (readdirSync(directory, { recursive: true }) as string[])
    .map((name) => join(directory, name)).filter((path) => statSync(path).isFile()).map((path) => readFileSync(path).toString("latin1"))).join("\n");
}

/** Gives a file the modification time it would have had it been last written an hour and a minute ago. */
function olderThanAnHour(path: string) {
  const then = new Date(Date.now() - 61 * 60 * 1000);
  utimesSync(path, then, then);
}

/** A data directory that holds the recorded household, as a stopped server left it. */
function householdDirectory(t: TestContext) {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-1"));
  opened(t, directory).close();
  return directory;
}

async function diagnosticsReportOf(household: ReturnType<typeof opened>) {
  return (await household.send("/admin/diagnostics/report", await household.signIn())).text();
}

test("restoring an archive into an empty data directory exits zero, and the application opened on it serves the archive's events, series and recurrence exceptions", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);

  const restored = await restore(directory, original.archive, original.recoveryKey);

  assert.equal(restored.status, 0, restored.output);
  assert.match(restored.output, /The household was restored from the backup archive openskyframe-on-demand-/);
  const household = opened(t, directory);
  assert.deepEqual(await monthsOfANewlyPairedDisplay(household), original.months);
});

test("the administrator signs in to the restored household with the password its archive's household had, and no setup code is issued", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);
  assert.equal((await restore(directory, original.archive, original.recoveryKey)).status, 0);

  const household = opened(t, directory);

  assert.equal(household.app.setupCode, undefined);
  assert.equal((await household.send("/setup")).headers.get("location"), "/sign-in");
  await household.signIn();
});

test("a wall display that was paired when the archive was made is shown the pairing page by the restored household", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);
  assert.equal((await restore(directory, original.archive, original.recoveryKey)).status, 0);

  const household = opened(t, directory);

  assert.equal((await household.send("/", recordedWall)).headers.get("location"), wallPairingPath);
  assert.equal((await household.send("/wall/calendar?month=2027-06", recordedWall)).headers.get("location"), wallPairingPath);
});

/**
 * A stand-in for the integration secret store: settings sealed under a key held in a file of the data directory,
 * which it makes at first use.
 */
function testSecretStore(directory: string) {
  const keyFile = join(directory, "integration-secret-store.key");
  const key = () => {
    if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
    return readFileSync(keyFile);
  };
  return {
    keyFile,
    seal(setting: string) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key(), nonce);
      const sealed = Buffer.concat([cipher.update(setting), cipher.final()]);
      return "sealed:" + Buffer.concat([nonce, cipher.getAuthTag(), sealed]).toString("base64");
    },
    open(stored: string) {
      const bytes = Buffer.from(stored.slice("sealed:".length), "base64");
      const decipher = createDecipheriv("aes-256-gcm", key(), bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString();
    },
  };
}

/** A later build's migration that adds an integration's table, with a token and a client secret. */
const integration: Migration = {
  number: currentSchemaVersion + 1,
  name: "an integration that keeps its client secret in the integration secret store",
  change: (database) => database.exec(`
    CREATE TABLE test_integration (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      access_token TEXT,
      client_secret TEXT
    ) STRICT;
  `),
};

function integrationTables(store: ReturnType<typeof testSecretStore>): TableDeclaration[] {
  return [{
    table: "test_integration", holds: "secrets", onRestore: "kept", columns: {
      singleton: { kind: "not-a-secret" },
      access_token: { kind: "live-credential", removal: "value" },
      client_secret: { kind: "setting-to-keep", readThroughStore: store.open, putIntoStore: store.seal },
    },
  }];
}


test("a live credential the test declared, written by hand into the database inside an archive, is absent from the restored household, and a setting to keep is readable there after the first start, in a data directory that held no key file before, which the restore neither read nor wrote", async (t) => {
  const token = "MARKER-ACCESS-TOKEN-5e2a";
  const clientSecret = "MARKER-CLIENT-SECRET-9d41";
  const migrations = [...householdMigrations, integration];
  const originalDirectory = privateDataDirectory(t);
  const originalStore = testSecretStore(originalDirectory);
  writeDatabase(originalDirectory, recordedDatabase("schema-version-1"));
  const original = opened(t, originalDirectory, { migrations, credentials: integrationTables(originalStore) });
  withDatabase(originalDirectory, (live) => live.prepare("INSERT INTO test_integration VALUES (1, NULL, ?)").run(originalStore.seal(clientSecret)));
  const recoveryKey = await setUpBackups(original);
  assert.equal((await original.post("/admin/backups", {}, await original.signIn())).status, 303);
  original.close();
  const [name] = readdirSync(destination(originalDirectory));
  const archive = await changedArchive(t, join(destination(originalDirectory), name), recoveryKey,
    (database) => database.prepare("UPDATE test_integration SET access_token = ?").run(token));

  const directory = privateDataDirectory(t);
  const store = testSecretStore(directory);
  const restored = await restore(directory, archive, recoveryKey, { migrations, credentials: integrationTables(store) });

  assert.equal(restored.status, 0, restored.output);
  assert.equal(existsSync(store.keyFile), false, "The restore wrote a key file of the integration secret store");
  assert.ok(!readFileSync(databaseFile(directory)).toString("latin1").includes(token), "The restored household database holds the live credential");
  opened(t, directory, { migrations, credentials: integrationTables(store) }).close();
  assert.equal(existsSync(store.keyFile), true);
  const [row] = withDatabase(directory, (database) => database.prepare("SELECT access_token, client_secret FROM test_integration").all());
  assert.equal(row.access_token, null);
  assert.match(String(row.client_secret), /^sealed:/);
  assert.equal(store.open(String(row.client_secret)), clientSecret);
  // A second start puts nothing back again.
  opened(t, directory, { migrations, credentials: integrationTables(store) }).close();
  assert.equal(store.open(String(withDatabase(directory, (database) => database.prepare("SELECT client_secret FROM test_integration").get()?.client_secret))), clientSecret);
});

test("the restored household's Backups section shows backups set up with the same key fingerprint, and Back up now writes an archive the original recovery key opens", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);
  assert.equal((await restore(directory, original.archive, original.recoveryKey)).status, 0);

  const household = opened(t, directory);
  const admin = await household.signIn();
  const page = await (await household.send("/admin", admin)).text();
  assert.ok(page.includes(keyFingerprint(backupPublicKey(original.recoveryKey))), "Expected the Backups section to show the same key fingerprint");
  assert.equal((await household.post("/admin/backups", {}, admin)).status, 303);

  const [name] = readdirSync(destination(directory));
  const openedArchive = join(privateDataDirectory(t), "opened.sqlite3");
  await openBackupArchive({ archive: join(destination(directory), name), recoveryKey: original.recoveryKey, to: openedArchive });
});

test("the restored household's administration says it was restored, naming the archive and its time and the restore time, until the administrator dismisses it", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);
  const before = Date.now();
  const restored = await restore(directory, original.archive, original.recoveryKey);
  const after = Date.now();
  const madeAt = restored.output.match(/made at (\S+),/)?.[1];
  assert.ok(madeAt, restored.output);

  const household = opened(t, directory);
  const admin = await household.signIn();
  const notice = (await (await household.send("/admin", admin)).text()).match(/<h2>Restored household<\/h2>([\s\S]*?)<\/form>/)?.[1];
  assert.ok(notice, "Expected the administration page to say the household was restored");
  assert.ok(notice.includes(original.archive.split("/").at(-1)!), "Expected the notice to name the archive");
  const times = [...notice.matchAll(/<time datetime="([^"]+)">/g)].map(([, at]) => Date.parse(at));
  assert.equal(times.length, 2);
  assert.ok(times[0] >= before && times[0] <= after, "Expected the restore time");
  assert.equal(times[1], Date.parse(madeAt));

  assert.equal((await household.post("/admin/restored/dismiss", {}, admin)).status, 303);
  assert.doesNotMatch(await (await household.send("/admin", admin)).text(), /Restored household/);
  household.close();
  const again = opened(t, directory);
  assert.doesNotMatch(await (await again.send("/admin", await again.signIn())).text(), /Restored household/);
});

test("dismissing the restored notice is refused without an administrator session and changes nothing", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);
  assert.equal((await restore(directory, original.archive, original.recoveryKey)).status, 0);
  const household = opened(t, directory);

  assert.equal((await household.post("/admin/restored/dismiss", {})).status, 403);

  assert.match(await (await household.send("/admin", await household.signIn())).text(), /Restored household/);
});

test("the restored household lists none of the old installation's backup runs, recovery key checks, update records or backup destination confirmations", async (t) => {
  const original = await backedUpHousehold(t, {}, async (household, _directory, recoveryKey) => {
    const checked = await household.post("/admin/backups/recovery-key/check", { recoveryKey }, await household.signIn());
    assert.equal(checked.status, 200);
  });
  const archive = await changedArchive(t, original.archive, original.recoveryKey, (database) => {
    database.exec(`
      INSERT INTO update_records (outcome, from_version, from_schema_version, recorded_at, reason) VALUES ('not-started', '0.0.9', 5, 1796000000000, 'not-enough-free-space');
      INSERT INTO backup_destination_confirmations (path, confirmed_at) VALUES ('/mnt/household-backups', 1796000000000);
    `);
    assert.ok(database.prepare("SELECT COUNT(*) AS count FROM backup_runs").get()?.count);
    assert.ok(database.prepare("SELECT COUNT(*) AS count FROM recovery_key_checks").get()?.count);
  });
  const directory = privateDataDirectory(t);
  assert.equal((await restore(directory, archive, original.recoveryKey)).status, 0);

  const household = opened(t, directory);
  const page = await (await household.send("/admin", await household.signIn())).text();
  assert.doesNotMatch(page, /The last successful backup/);
  assert.doesNotMatch(page, /<h2>Updates<\/h2>/);
  const report = await diagnosticsReportOf(household);
  assert.match(report, /== Recent backup runs ==\n {2}none\n/);
  assert.match(report, /Last recovery key check at: none/);
  assert.match(report, /== Last update ==[\s\S]*Outcome: none recorded/);
  household.close();
  const withConfigured = opened(t, directory, { backupDestination: "/mnt/household-backups" });
  assert.match(await diagnosticsReportOf(withConfigured), /Backup destination availability: not-confirmed/);
});

test("a table a component declares as cleared by a restore is empty in the restored household, and one it declares as kept keeps its rows", async (t) => {
  const records: Migration = {
    number: currentSchemaVersion + 1,
    name: "an integration's own records and its settings",
    change: (database) => database.exec(`
      CREATE TABLE test_integration_runs (id INTEGER PRIMARY KEY, ran_at INTEGER NOT NULL) STRICT;
      CREATE TABLE test_integration_settings (id INTEGER PRIMARY KEY, calendar TEXT NOT NULL) STRICT;
    `),
  };
  const declared: TableDeclaration[] = [
    { table: "test_integration_runs", holds: "no-secret", onRestore: "cleared" },
    { table: "test_integration_settings", holds: "no-secret", onRestore: "kept" },
  ];
  const migrations = [...householdMigrations, records];
  const original = await backedUpHousehold(t, { migrations, credentials: declared }, async (_household, directory) => {
    withDatabase(directory, (database) => database.exec(`
      INSERT INTO test_integration_runs (ran_at) VALUES (1796000000000);
      INSERT INTO test_integration_settings (calendar) VALUES ('Family');
    `));
  });
  const directory = privateDataDirectory(t);

  const restored = await restore(directory, original.archive, original.recoveryKey, { migrations, credentials: declared });

  assert.equal(restored.status, 0, restored.output);
  assert.deepEqual(withDatabase(directory, (database) => ({
    runs: database.prepare("SELECT COUNT(*) AS count FROM test_integration_runs").get()?.count,
    settings: database.prepare("SELECT calendar FROM test_integration_settings").all().map(({ calendar }) => calendar),
  })), { runs: 0, settings: ["Family"] });
});

test("the restored household drops the archived installation's backup destination confirmations: a configured destination must be confirmed again before a backup writes there", async (t) => {
  const configured = privateDataDirectory(t);
  const original = await backedUpHousehold(t, { backupDestination: configured }, async (household) => {
    assert.equal((await household.post("/admin/backups/destination", {}, await household.signIn())).status, 303);
  });
  const directory = privateDataDirectory(t);
  assert.equal((await restore(directory, original.archive, original.recoveryKey)).status, 0);
  const held = filesIn(configured);

  const household = opened(t, directory, { backupDestination: configured });
  const admin = await household.signIn();
  assert.equal((await household.post("/admin/backups", {}, admin)).status, 500);

  assert.deepEqual(filesIn(configured), held);
  assert.match(await (await household.send("/admin", admin)).text(), /Use this destination/);
});

test("with a wrong recovery key the command exits non-zero, says the key does not open the archive, and the data directory is unchanged", async (t) => {
  const original = await backedUpHousehold(t);
  for (const directory of [privateDataDirectory(t), householdDirectory(t)]) {
    const before = filesIn(directory);

    const refused = await restore(directory, original.archive, generateRecoveryKey(), { flags: ["--replace-household"] });

    assert.equal(refused.status, 1);
    assert.match(refused.output, /The recovery key does not open this backup archive\. Nothing was changed\./);
    assert.deepEqual(filesIn(directory), before);
  }
});

test("with a damaged archive the command exits non-zero and the data directory is unchanged", async (t) => {
  const original = await backedUpHousehold(t);
  const damaged = join(privateDataDirectory(t), "damaged.sqlite3.gz.age");
  const bytes = readFileSync(original.archive);
  bytes[bytes.length - 40] ^= 0x01;
  writeFileSync(damaged, bytes);
  const directory = householdDirectory(t);
  const before = filesIn(directory);

  const refused = await restore(directory, damaged, original.recoveryKey, { flags: ["--replace-household"] });

  assert.equal(refused.status, 1);
  assert.match(refused.output, /The backup archive is damaged or incomplete\. Nothing was changed\./);
  assert.deepEqual(filesIn(directory), before);
});

test("an archive at an older schema version, recorded, is restored and the application opens it at the current schema version, serving its events", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);

  const restored = await restore(directory, new URL("schema-version-2.sqlite3.gz.age", recordedArchives).pathname, recordedRecoveryKey);

  assert.equal(restored.status, 0, restored.output);
  assert.match(restored.output, new RegExp(`at schema version ${currentSchemaVersion}\\.`));
  const household = opened(t, directory);
  assert.equal((await (await household.send(healthPath)).json()).schemaVersion, currentSchemaVersion);
  assert.deepEqual(await monthsOfANewlyPairedDisplay(household), original.months);
});

test("an archive at a newer schema version is refused with both versions named, and the data directory is unchanged", async (t) => {
  const original = await backedUpHousehold(t);
  const newer = await changedArchive(t, original.archive, original.recoveryKey, (database) => database.exec(`PRAGMA user_version = ${currentSchemaVersion + 1}`));
  const directory = householdDirectory(t);
  const before = filesIn(directory);

  const refused = await restore(directory, newer, original.recoveryKey, { flags: ["--replace-household"] });

  assert.equal(refused.status, 1);
  assert.match(refused.output, new RegExp(`schema version ${currentSchemaVersion + 1}, and this version of OpenSkyframe supports schema version ${currentSchemaVersion} at most`));
  assert.deepEqual(filesIn(directory), before);
});

test("with a household already in the data directory and no confirmation flag, the command refuses and changes nothing", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = householdDirectory(t);
  const before = filesIn(directory);

  const refused = await restore(directory, original.archive, original.recoveryKey);

  assert.equal(refused.status, 1);
  assert.match(refused.output, /There is a household database in the data directory\. .*--replace-household/);
  assert.deepEqual(filesIn(directory), before);
});

test("with the flag, the previous household database is set aside owner-only under a dated name, and a second such restore leaves only the newer set-aside database", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = householdDirectory(t);
  const previous = readFileSync(databaseFile(directory));
  const setAside = () => readdirSync(directory).filter((name) => name.startsWith("household-set-aside-"));

  const first = await restore(directory, original.archive, original.recoveryKey, { flags: ["--replace-household"] });
  assert.equal(first.status, 0, first.output);
  const [firstSetAside, ...others] = setAside();
  assert.deepEqual(others, []);
  assert.match(firstSetAside, /^household-set-aside-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z\.sqlite3$/);
  assert.equal(statSync(join(directory, firstSetAside)).mode & 0o777, 0o600);
  assert.ok(readFileSync(join(directory, firstSetAside)).equals(previous));
  assert.ok(first.output.includes(firstSetAside));
  const restoredFirst = readFileSync(databaseFile(directory));

  const second = await restore(directory, original.archive, original.recoveryKey, { flags: ["--replace-household"] });

  assert.equal(second.status, 0, second.output);
  const [secondSetAside, ...more] = setAside();
  assert.deepEqual(more, []);
  assert.notEqual(secondSetAside, firstSetAside);
  assert.equal(statSync(join(directory, secondSetAside)).mode & 0o777, 0o600);
  assert.ok(readFileSync(join(directory, secondSetAside)).equals(restoredFirst));
});

test("while an application holds the data directory, the command refuses and changes nothing", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = householdDirectory(t);
  const running = opened(t, directory);
  const before = filesIn(directory);

  const refused = await restore(directory, original.archive, original.recoveryKey, { flags: ["--replace-household"] });

  assert.equal(refused.status, 1);
  assert.match(refused.output, /A server is using the data directory\. Stop it before restoring\. Nothing was changed\./);
  assert.deepEqual(filesIn(directory), before);
  running.close();
});

test("with the flag, the files SQLite keeps beside the household database that is set aside are set aside with it, owner-only", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = householdDirectory(t);
  for (const beside of ["-journal", "-wal", "-shm"]) writeFileSync(databaseFile(directory) + beside, `left beside the database${beside}`, { mode: 0o644 });

  const restored = await restore(directory, original.archive, original.recoveryKey, { flags: ["--replace-household"] });

  assert.equal(restored.status, 0, restored.output);
  const setAside = readdirSync(directory).filter((name) => name.startsWith("household-set-aside-")).sort();
  assert.equal(setAside.length, 4);
  for (const name of setAside) assert.equal(statSync(join(directory, name)).mode & 0o777, 0o600, `${name} is not owner-only`);
});

test("with a wrong recovery key, a damaged archive or an archive at a newer schema version, the data directory is unchanged byte for byte, leftovers of an interrupted opening of an archive included", async (t) => {
  const original = await backedUpHousehold(t);
  const damaged = join(privateDataDirectory(t), "damaged.sqlite3.gz.age");
  const bytes = readFileSync(original.archive);
  bytes[bytes.length - 40] ^= 0x01;
  writeFileSync(damaged, bytes);
  const newer = await changedArchive(t, original.archive, original.recoveryKey, (database) => database.exec(`PRAGMA user_version = ${currentSchemaVersion + 1}`));
  for (const [archive, recoveryKey, says] of [
    [original.archive, generateRecoveryKey(), /does not open this backup archive/],
    [damaged, original.recoveryKey, /damaged or incomplete/],
    [newer, original.recoveryKey, /newer|schema version/],
  ] as const) {
    const directory = householdDirectory(t);
    for (const leftover of ["restore-0123456789abcdef.sqlite3", "restore-0123456789abcdef.sqlite3.fedcba9876543210.partial"]) {
      writeFileSync(join(directory, leftover), "left by an interrupted restore", { mode: 0o600 });
      olderThanAnHour(join(directory, leftover));
    }
    const before = filesIn(directory);

    const refused = await restore(directory, archive, recoveryKey, { flags: ["--replace-household"] });

    assert.equal(refused.status, 1);
    assert.match(refused.output, says);
    assert.deepEqual(filesIn(directory), before);
  }
});

test("with a wrong recovery key, a data directory that is not there, nor the directory it would be in, is not made; with the right one both are, the data directory owner-only", async (t) => {
  const original = await backedUpHousehold(t);
  const parent = join(privateDataDirectory(t), "not-there-yet");
  const directory = join(parent, "data");

  const refused = await restore(directory, original.archive, generateRecoveryKey());

  assert.equal(refused.status, 1);
  assert.equal(existsSync(parent), false, "The restore made the directory the data directory would be in");

  const restored = await restore(directory, original.archive, original.recoveryKey);

  assert.equal(restored.status, 0, restored.output);
  assert.equal(statSync(directory).mode & 0o777, 0o700);
  assert.equal(statSync(databaseFile(directory)).mode & 0o777, 0o600);
});

test("a private temporary directory a killed restore left in the system temporary directory more than an hour ago is removed by the next restore, refused or not, one less than an hour old is left where it is, and the refused restore makes no data directory", async (t) => {
  const original = await backedUpHousehold(t);
  const temporary = privateDataDirectory(t);
  const leftover = (name: string, old: boolean) => {
    const path = join(temporary, name);
    mkdirSync(path, { mode: 0o700 });
    writeFileSync(join(path, "restore-0123456789abcdef.sqlite3"), "the opened household database", { mode: 0o600 });
    if (old) for (const each of [join(path, "restore-0123456789abcdef.sqlite3"), path]) olderThanAnHour(each);
    return path;
  };
  const abandoned = leftover("openskyframe-restore-abandoned", true);
  const recent = leftover("openskyframe-restore-recent", false);
  const someoneElses = leftover("another-program-abandoned", true);
  const directory = join(privateDataDirectory(t), "not-there-yet");

  const refused = await restore(directory, original.archive, generateRecoveryKey(), { temporaryDirectory: temporary });

  assert.equal(refused.status, 1);
  assert.equal(existsSync(directory), false, "The refused restore made the data directory");
  assert.equal(existsSync(abandoned), false, "Expected the abandoned temporary directory to be removed");
  assert.deepEqual(readdirSync(recent), ["restore-0123456789abcdef.sqlite3"]);
  assert.deepEqual(readdirSync(someoneElses), ["restore-0123456789abcdef.sqlite3"]);
  assert.deepEqual(readdirSync(temporary).sort(), ["another-program-abandoned", "openskyframe-restore-recent"]);

  const restored = await restore(directory, original.archive, original.recoveryKey, { temporaryDirectory: temporary });

  assert.equal(restored.status, 0, restored.output);
  assert.deepEqual(readdirSync(temporary).sort(), ["another-program-abandoned", "openskyframe-restore-recent"]);
});

test("a household database that a server made in the data directory while the restore was opening the archive, the server stopped again, is refused without the flag and left as it was", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);
  let made: Buffer | undefined;
  // The recovery key is read before the archive is opened: a server starts and stops while it is being typed.
  const input = Readable.from((async function* () {
    opened(t, directory).close();
    made = readFileSync(databaseFile(directory));
    yield original.recoveryKey + "\n";
  })());

  const refused = await restore(directory, original.archive, original.recoveryKey, { input });

  assert.equal(refused.status, 1, refused.output);
  assert.match(refused.output, /There is a household database in the data directory\. .*--replace-household/);
  assert.ok(made && readFileSync(databaseFile(directory)).equals(made), "The household database the server made was changed");
  assert.deepEqual(readdirSync(directory).filter((name) => name.startsWith("household-set-aside-")), []);
});

test("the recovery key given as an argument is refused, and the key appears in no output, no log line and no file", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);

  const refused = await restore(directory, original.archive, "", { flags: [original.recoveryKey] });
  const lowerCase = await runCommand(["restore", original.archive, "--replace-household", original.recoveryKey.toLowerCase()], { environment: { OPENSKYFRAME_DATA_DIR: directory } });
  const restored = await restore(directory, original.archive, original.recoveryKey);
  const household = opened(t, directory);
  assert.equal((await household.post("/admin/backups", {}, await household.signIn())).status, 303);
  household.close();

  assert.equal(refused.status, 2);
  assert.match(refused.output, /must not be given as an argument/);
  assert.equal(lowerCase.status, 2);
  assert.equal(restored.status, 0, restored.output);
  const said = [refused.output, ...refused.lines, lowerCase.output, restored.output, ...restored.lines].join("\n");
  const written = everythingWrittenIn(directory, original.directory);
  for (const key of [original.recoveryKey, original.recoveryKey.toLowerCase(), original.recoveryKey.slice("AGE-SECRET-KEY-1".length)]) {
    assert.ok(!said.includes(key), "The recovery key is in the command's output or log");
    assert.ok(!written.includes(key), "The recovery key is in a file");
  }
});

test("leftover part-written files of an interrupted opening of an archive, more than an hour old, are removed at the next restore and are never taken for the restored database, one less than an hour old is left where it is, and a part-written archive is refused", async (t) => {
  const original = await backedUpHousehold(t);
  const other = await backedUpHousehold(t, {}, async (household) => {
    assert.equal((await household.post("/admin/calendar", { visibility: "hidden" }, await household.signIn())).status, 303);
  });
  const directory = privateDataDirectory(t);
  const leftovers = [
    "restore-0123456789abcdef.sqlite3.fedcba9876543210.partial", "restore-0123456789abcdef.sqlite3",
    "recovery-key-check-0123456789abcdef.sqlite3.fedcba9876543210.partial",
  ];
  for (const leftover of leftovers) {
    copyFileSync(databaseFile(other.directory), join(directory, leftover));
    olderThanAnHour(join(directory, leftover));
  }
  const recent = "recovery-key-check-fedcba9876543210.sqlite3.0123456789abcdef.partial";
  copyFileSync(databaseFile(other.directory), join(directory, recent));
  const partWritten = join(privateDataDirectory(t), original.archive.split("/").at(-1) + ".0123456789abcdef.partial");
  copyFileSync(original.archive, partWritten);
  const before = filesIn(directory);

  const refused = await restore(directory, partWritten, original.recoveryKey);
  assert.equal(refused.status, 1);
  assert.match(refused.output, /is a part-written file left by an interrupted backup, not a backup archive\. Nothing was changed\./);
  assert.deepEqual(filesIn(directory), before);

  const restored = await restore(directory, original.archive, original.recoveryKey);

  assert.equal(restored.status, 0, restored.output);
  assert.deepEqual(readdirSync(directory).filter((name) => leftovers.includes(name)), []);
  assert.ok(existsSync(join(directory, recent)), "The part-written file less than an hour old was removed");
  const household = opened(t, directory);
  assert.deepEqual(await monthsOfANewlyPairedDisplay(household), original.months);
});

test("a part-written archive an interrupted backup left in the destination more than an hour ago is removed by the next backup run and is never listed as a backup archive, and one less than an hour old, as another installation sharing the destination may be writing, is left where it is", async (t) => {
  const original = await backedUpHousehold(t);
  const name = original.archive.split("/").at(-1)!;
  const leftover = "openskyframe-on-demand-2030-01-01T00-00-00.000Z.sqlite3.gz.age.0123456789abcdef.partial";
  copyFileSync(original.archive, join(destination(original.directory), leftover));
  olderThanAnHour(join(destination(original.directory), leftover));
  const beingWritten = "openskyframe-scheduled-2030-01-02T00-00-00.000Z.sqlite3.gz.age.fedcba9876543210.partial";
  copyFileSync(original.archive, join(destination(original.directory), beingWritten));
  const household = opened(t, original.directory);
  const admin = await household.signIn();
  assert.doesNotMatch(await (await household.send("/admin", admin)).text(), /2030/);

  assert.equal((await household.post("/admin/backups", {}, admin)).status, 303);

  const files = readdirSync(destination(original.directory));
  assert.equal(files.includes(leftover), false);
  assert.ok(files.includes(beingWritten), "The part-written archive less than an hour old was removed");
  assert.equal(files.length, 3);
  assert.ok(files.includes(name));
  assert.doesNotMatch(await (await household.send("/admin", admin)).text(), /2030/);
});

test("an archive that a server stopped mid-backup left in the destination without recording it is never treated as a backup result", async (t) => {
  const original = await backedUpHousehold(t);
  const unrecorded = "openskyframe-scheduled-2030-01-01T00-00-00.000Z.sqlite3.gz.age";
  copyFileSync(original.archive, join(destination(original.directory), unrecorded));
  withDatabase(original.directory, (database) => database.prepare(`
    INSERT INTO backup_runs (kind, started_at, outcome, key_fingerprint) VALUES ('scheduled', ?, 'running', ?)
  `).run(Date.parse("2030-01-01T00:00:00Z"), keyFingerprint(backupPublicKey(original.recoveryKey))));

  const household = opened(t, original.directory);
  const admin = await household.signIn();

  const page = await (await household.send("/admin", admin)).text();
  assert.ok(!page.includes(unrecorded), "The unrecorded archive is listed");
  assert.match(page, /The last successful backup was written at <time datetime="(?!2030-)/);
  const checked = await (await household.post("/admin/backups/recovery-key/check", { recoveryKey: original.recoveryKey }, admin)).text();
  assert.doesNotMatch(checked, /datetime="2030-/);
  assert.doesNotMatch(await diagnosticsReportOf(household), /Last successful backup: 2030/);
});

test("while an update is unfinished, with an update hold or an update progress file in the data directory, the command refuses, changes nothing and says how to finish the update", async (t) => {
  const original = await backedUpHousehold(t);
  for (const [file, content, says] of [
    ["update-hold.json", JSON.stringify({ version: "0.1.0-dev", schemaVersion: currentSchemaVersion, heldAt: 1796000000000 }), /End it with complete-update or roll-back-update before restoring\./],
    ["update-progress.json", JSON.stringify({ to: "0.2.0", stage: "installing", left: "0.1.0-dev" }), /An update to version 0\.2\.0 is under way\. Finish it first: run the update command again with --to 0\.2\.0\./],
    ["update-progress.json", "{", /An update is under way\. Finish it first: run the update command again\./],
  ] as const) {
    const directory = householdDirectory(t);
    writeFileSync(join(directory, file), content, { mode: 0o600 });
    const before = filesIn(directory);

    const refused = await restore(directory, original.archive, original.recoveryKey, { flags: ["--replace-household"] });

    assert.equal(refused.status, 1, file);
    assert.match(refused.output, says);
    assert.match(refused.output, /Nothing was changed\.$/);
    assert.deepEqual(filesIn(directory), before);
  }
});

test("a restore writes one log line naming its outcome, and a refused one a reason from the fixed list, with no paths and no secrets", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);
  const restoreLines = (lines: string[]) => lines.filter((line) => / step=restore /.test(line)).map((line) => line.replace(/^\S+ /, ""));

  const wrong = await restore(directory, original.archive, generateRecoveryKey());
  const restored = await restore(directory, original.archive, original.recoveryKey);
  const exists = await restore(directory, original.archive, original.recoveryKey);
  const older = await restore(privateDataDirectory(t), new URL("schema-version-2.sqlite3.gz.age", recordedArchives).pathname, recordedRecoveryKey);

  assert.deepEqual(restoreLines(wrong.lines), ["step=restore outcome=refused reason=wrong-recovery-key"]);
  assert.deepEqual(restoreLines(restored.lines), [`step=restore outcome=restored archiveSchemaVersion=${currentSchemaVersion} schemaVersion=${currentSchemaVersion}`]);
  assert.deepEqual(restoreLines(exists.lines), ["step=restore outcome=refused reason=household-exists"]);
  assert.deepEqual(restoreLines(older.lines), [`step=restore outcome=restored archiveSchemaVersion=2 schemaVersion=${currentSchemaVersion}`]);
  for (const line of [...wrong.lines, ...restored.lines, ...exists.lines, ...older.lines]) {
    assert.match(line, /^\d{4}-\d{2}-\d{2}T\S+Z step=(restore|migration) /);
    assert.ok(!line.includes("/") && !line.includes("openskyframe-on-demand") && !line.includes(original.recoveryKey), line);
  }
});

test("the diagnostics page, report and command show the last restore's time and outcome, and not the archive's name", async (t) => {
  const original = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);
  const before = Date.now();
  assert.equal((await restore(directory, original.archive, original.recoveryKey)).status, 0);
  const after = Date.now();
  const name = original.archive.split("/").at(-1)!;

  const command = await runCommand(["diagnostics"], { environment: { OPENSKYFRAME_DATA_DIR: directory } });
  const household = opened(t, directory);
  const admin = await household.signIn();
  const page = await (await household.send("/admin/diagnostics", admin)).text();
  const report = await diagnosticsReportOf(household);

  assert.equal(command.status, 0, command.output);
  for (const text of [command.output, report]) {
    const section = text.match(/== Last restore ==\n([\s\S]*?)\n\n/)?.[1];
    assert.ok(section, "Expected a Last restore section");
    assert.match(section, /Outcome: restored/);
    const restoredAt = Date.parse(section.match(/Restored at: (\S+)/)?.[1] ?? "");
    assert.ok(restoredAt >= before && restoredAt <= after);
    assert.match(section, /Archive made at: \d{4}-/);
    assert.ok(!text.includes(name));
  }
  assert.match(page, /<h2>Last restore<\/h2>[\s\S]*<dd>restored<\/dd>/);
  assert.ok(!page.includes(name));
});

test("a household that was never restored shows no restored notice, and diagnostics say no restore is recorded", async (t) => {
  const directory = householdDirectory(t);
  const household = opened(t, directory);
  assert.doesNotMatch(await (await household.send("/admin", await household.signIn())).text(), /Restored household/);
  assert.match(await diagnosticsReportOf(household), /== Last restore ==\n {2}Outcome: none recorded\n/);
});

/** A terminal at which the recovery key is typed once the restore has asked for it, after what happens meanwhile. */
function keyTyped(meanwhile: () => Promise<string>) {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
  const prompt = new PassThrough();
  prompt.once("data", () => void meanwhile().then((typed) => input.write(typed)));
  return { input, prompt };
}

test("while a restore waits for the recovery key it holds the data directory, so that a second restore is refused and only one household is set aside", async (t) => {
  const { directory, archive, recoveryKey } = await backedUpHousehold(t);
  let second: Awaited<ReturnType<typeof restore>> | undefined;
  const first = await restore(directory, archive, recoveryKey, { flags: ["--replace-household"], ...keyTyped(async () => {
    second = await restore(directory, archive, recoveryKey, { flags: ["--replace-household"] });
    return recoveryKey + "\r";
  }) });
  assert.deepEqual([second?.status, second?.output],
    [1, "A server is using the data directory. Stop it before restoring. Nothing was changed."]);
  assert.equal(first.status, 0, first.output);
  assert.equal(readdirSync(directory).filter((name) => /^household-set-aside-.*\.sqlite3$/.test(name)).length, 1);
});

test("a household that appears during the prompt in a data directory that had none, with an update prepared, is not replaced", async (t) => {
  const { directory: made, archive, recoveryKey } = await backedUpHousehold(t);
  const directory = privateDataDirectory(t);
  let before: ReturnType<typeof filesIn> | undefined;
  const result = await restore(directory, archive, recoveryKey, { flags: ["--replace-household"], ...keyTyped(async () => {
    cpSync(made, directory, { recursive: true });
    const prepared = await runCommand(["prepare-update"], { environment: { OPENSKYFRAME_DATA_DIR: directory } });
    assert.equal(prepared.status, 0, prepared.output);
    before = filesIn(directory);
    return recoveryKey + "\r";
  }) });
  assert.equal(result.status, 1);
  assert.match(result.output, /^An update is unfinished\./);
  assert.deepEqual(filesIn(directory), before);
});

test("a restore, and opening an archive, left alone at the prompt for 15 minutes give up, say so and change nothing", async (t) => {
  const { directory, archive } = await backedUpHousehold(t);
  const before = filesIn(directory);
  for (const args of [["restore", archive, "--replace-household"], ["open-archive", archive, join(directory, "opened.sqlite3")]]) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const prompt = new PassThrough();
    const asked = new Promise((resolve) => prompt.once("data", resolve));
    const running = runCommand(args, {
      input: Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} }), prompt, environment: { OPENSKYFRAME_DATA_DIR: directory },
    });
    await asked;
    t.mock.timers.tick(15 * 60_000);
    const result = await running;
    t.mock.timers.reset();
    assert.equal(result.status, 1);
    assert.match(result.output, /^No recovery key was given within 15 minutes\. Run the command again\. Nothing was (changed|written)\.$/);
    assert.deepEqual(filesIn(directory), before);
  }
});
