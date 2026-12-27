// Setting up the recovery key and backing up now, from administration: requests to the application's handler over
// a data directory that holds the recorded household, and what an administrator can observe of them. The pages,
// the files in the backup destination, and what a backup archive holds once opened with the recovery key.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { openBackupArchive, WrongRecoveryKey } from "../src/backup-archive.ts";
import type { TableDeclaration } from "../src/credential-registry.ts";
import { householdMigrations } from "../src/household-migrations.ts";
import { credentialRegistry } from "../src/household-store.ts";
import { recordedDatabase } from "./database-recording.ts";
import { databaseFile, privateDataDirectory, recordedPasswordCost, recordedWall, withDatabase, writeDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

type Options = Partial<Parameters<typeof openAdministration>[0]>;

/** A data directory holding the recorded household, with the application open on it and its administrator signed in. */
async function recordedHousehold(t: TestContext, options: Options = {}, statements = recordedDatabase("schema-version-1")) {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, statements);
  const open = () => openAdministration({ directory, origin, passwordCost: recordedPasswordCost, ...options });
  let app = open();
  let closed = false;
  const close = () => {
    if (!closed) app.close();
    closed = true;
  };
  t.after(close);
  const send = (path: string, cookie = "", from = origin) => app.handle(new Request(from + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "", formOrigin = origin) => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: formOrigin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  const signIn = async () => {
    const cookie = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie, "Expected the recorded administrator to sign in");
    return cookie;
  };
  return {
    directory, send, post, signIn,
    admin: await signIn(),
    get app() { return app; },
    restart() {
      close();
      app = open();
      closed = false;
    },
    close,
  };
}

/** The Backups section of the administration page. */
async function backupsSection(household: Awaited<ReturnType<typeof recordedHousehold>>, cookie = household.admin) {
  const page = await (await household.send("/admin", cookie)).text();
  const section = page.match(/<h2>Backups<\/h2>([\s\S]*?)(?:<h2>|<p>OpenSkyframe version)/)?.[1];
  assert.ok(section, "Expected a Backups section on the administration page");
  return section;
}

test("before setup, the Backups section says backups are not set up and offers setup, and the health reply says not set up", async (t) => {
  const household = await recordedHousehold(t);

  const section = await backupsSection(household);

  assert.match(section, /Backups are not set up/);
  assert.match(section, /<form method="post" action="\/admin\/backups\/recovery-key">\s*<button type="submit">Set up backups<\/button>/);
  assert.equal((await (await household.send("/health")).json()).backups, "not-set-up");
});

type Household = Awaited<ReturnType<typeof recordedHousehold>>;

const recoveryKeyText = /AGE-SECRET-KEY-1[0-9A-Z]+/;

/** Asks for a new recovery key, as "Set up backups" does, and reads it from the page that shows it. */
async function shownRecoveryKey(household: Household) {
  const response = await household.post("/admin/backups/recovery-key", {}, household.admin);
  assert.equal(response.status, 200);
  const key = (await response.text()).match(/<code class="recovery-key">([^<]+)<\/code>/)?.[1];
  assert.ok(key && recoveryKeyText.test(key), "Expected the page to show a recovery key");
  return key;
}

/** Sets up backups: asks for a recovery key and types it back. */
async function setUpBackups(household: Household) {
  const recoveryKey = await shownRecoveryKey(household);
  const confirmed = await household.post("/admin/backups/recovery-key/confirm", { recoveryKey }, household.admin);
  assert.equal(confirmed.status, 303);
  return recoveryKey;
}

/** The private key's 32 bytes, from the recovery key's Bech32 text. */
function privateKeyBytes(recoveryKey: string) {
  const alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  const bytes: number[] = [];
  let held = 0;
  let bits = 0;
  for (const character of recoveryKey.toLowerCase().slice("age-secret-key-1".length, -6)) {
    held = ((held << 5) | alphabet.indexOf(character)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((held >>> bits) & 0xff);
    }
  }
  assert.equal(bytes.length, 32);
  return Buffer.from(bytes);
}

function destination(household: Household) {
  return join(household.directory, "backups");
}

function destinationFiles(household: Household) {
  return existsSync(destination(household)) ? readdirSync(destination(household)).sort() : [];
}

/** Every file in the data directory, the backup destination's included. */
function dataDirectoryFiles(directory: string): string[] {
  return (readdirSync(directory, { recursive: true }) as string[]).map((file) => join(directory, file)).filter((file) => statSync(file).isFile());
}

/** Opens a backup archive with a recovery key, as a stock age tool and gunzip would, and gives the database it holds. */
async function openedArchive(t: TestContext, archive: string, recoveryKey: string) {
  const to = join(privateDataDirectory(t), "opened.sqlite3");
  await openBackupArchive({ archive, recoveryKey, to });
  const database = new DatabaseSync(to, { readOnly: true });
  t.after(() => database.close());
  return { database, bytes: readFileSync(to) };
}

const rowsOf = (database: DatabaseSync, table: string) => database.prepare(`SELECT * FROM ${table}`).all()
  .map((row) => ({ ...row })).sort((one, other) => JSON.stringify(one).localeCompare(JSON.stringify(other)));

test("the setup page shows a recovery key and tells the administrator to save it off the server, and no later request by the same administrator session returns it", async (t) => {
  const household = await recordedHousehold(t);
  const response = await household.post("/admin/backups/recovery-key", {}, household.admin);
  const page = await response.text();
  const recoveryKey = page.match(recoveryKeyText)?.[0];
  assert.ok(recoveryKey);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(page, /save it somewhere off this server/);

  const later = [
    await household.send("/admin", household.admin),
    await household.post("/admin/backups/recovery-key/confirm", { recoveryKey: "AGE-SECRET-KEY-1WRONG" }, household.admin),
    await household.post("/admin/backups/recovery-key/confirm", { recoveryKey }, household.admin),
    await household.send("/admin?backups=set-up", household.admin),
    await household.post("/admin/backups", {}, household.admin),
    await household.send("/admin?backups=made", household.admin),
    await household.send("/admin/backups/recovery-key", household.admin),
    await household.post("/admin/backups/recovery-key/confirm", { recoveryKey }, household.admin),
    await household.send("/health"),
  ];
  // Asking again shows another key, never the first.
  const another = await shownRecoveryKey(household);

  assert.notEqual(another, recoveryKey);
  for (const reply of later) {
    const text = (await reply.text()).toLowerCase();
    assert.ok(!text.includes(recoveryKey.toLowerCase()), `Reply ${reply.status} holds the recovery key`);
  }
});

test("typing back a different key stores nothing, marks the field the key is typed into as in error, and backups remain not set up", async (t) => {
  const household = await recordedHousehold(t);
  await shownRecoveryKey(household);
  const before = readFileSync(databaseFile(household.directory));

  for (const typed of [await (async () => {
    // A well formed recovery key that is not the one shown.
    const other = await recordedHousehold(t);
    return shownRecoveryKey(other);
  })(), "AGE-SECRET-KEY-1NOTAKEY", ""]) {
    const response = await household.post("/admin/backups/recovery-key/confirm", { recoveryKey: typed }, household.admin);
    assert.equal(response.status, 400);
    const page = await response.text();
    assert.match(page, /That is not the recovery key that was shown\. Nothing was stored\./);
    // The field the key is typed into is the one in error: it is described by the error and has focus.
    assert.match(page, /<input name="recoveryKey"[^>]* aria-describedby="page-error recovery-key-help" aria-invalid="true" autofocus>/);
  }

  assert.ok(readFileSync(databaseFile(household.directory)).equals(before), "Expected the household database to be unchanged");
  assert.match(await backupsSection(household), /Backups are not set up/);
  assert.equal((await (await household.send("/health")).json()).backups, "not-set-up");
});

test("after the recovery key is typed back correctly, the database holds the public key and no private key, searched for as the key's bytes and its text", async (t) => {
  const household = await recordedHousehold(t);

  const recoveryKey = await setUpBackups(household);

  const section = await backupsSection(household);
  assert.match(section, /Backups are set up/);
  assert.match(section, /<button type="submit">Back up now<\/button>/);
  assert.equal((await (await household.send("/health")).json()).backups, "working");
  const database = readFileSync(databaseFile(household.directory));
  const publicKey = withDatabase(household.directory, (opened) => opened.prepare("SELECT public_key FROM backup_public_key").get()?.public_key);
  assert.match(String(publicKey), /^age1[0-9a-z]+$/);
  assert.ok(database.includes(String(publicKey)), "Expected the database file to hold the public key");
  for (const file of dataDirectoryFiles(household.directory)) {
    const bytes = readFileSync(file);
    assert.ok(!bytes.includes(privateKeyBytes(recoveryKey)), `${file} holds the private key's bytes`);
    assert.ok(!bytes.includes(recoveryKey) && !bytes.includes(recoveryKey.toLowerCase()), `${file} holds the recovery key's text`);
  }
});

test("back up now before setup is refused with the not set up reason, and no file is written", async (t) => {
  const household = await recordedHousehold(t);

  const response = await household.post("/admin/backups", {}, household.admin);

  assert.equal(response.status, 409);
  assert.match(await response.text(), /failed\. Backups are not set up\./);
  assert.deepEqual(destinationFiles(household), []);
});

const archiveName = /^openskyframe-on-demand-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z\.sqlite3\.gz\.age$/;

test("setting up backups, back up now and using the configured destination each send the administrator to the administration page with a notice named by the one query parameter, backups, which the Backups section shows", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await shownRecoveryKey(household);
  const setUp = await household.post("/admin/backups/recovery-key/confirm", { recoveryKey }, household.admin);
  const made = await household.post("/admin/backups", {}, household.admin);

  assert.equal(setUp.headers.get("location"), "/admin?backups=set-up");
  assert.equal(made.headers.get("location"), "/admin?backups=made");
  assert.match(await (await household.send("/admin?backups=set-up", household.admin)).text(), /<p role="status">Backups are set up\./);
  assert.match(await (await household.send("/admin?backups=made", household.admin)).text(), /<p role="status">The backup archive was written\.<\/p>/);
});

test("setting up backups, checking the recovery key and confirming the configured backup destination are recorded at the time of the administration's clock", async (t) => {
  const at = Date.UTC(2031, 0, 2, 3, 4, 5);
  const household = await recordedHousehold(t, { now: () => at, backupDestination: privateDataDirectory(t) });
  const recoveryKey = await setUpBackups(household);

  assert.equal((await household.post("/admin/backups/destination", {}, household.admin)).status, 303);
  assert.equal((await household.post("/admin/backups/recovery-key/check", { recoveryKey }, household.admin)).status, 200);

  assert.deepEqual(withDatabase(household.directory, (database) => ({
    setUp: database.prepare("SELECT set_up_at FROM backup_public_key").get()?.set_up_at,
    checked: database.prepare("SELECT checked_at FROM recovery_key_checks").get()?.checked_at,
    confirmed: database.prepare("SELECT confirmed_at FROM backup_destination_confirmations").get()?.confirmed_at,
  })), { setUp: at, checked: at, confirmed: at });
});

test("after back up now, the default destination holds one owner-only archive named for its kind and time and no temporary file, and the Backups section lists it with its time and size", async (t) => {
  const household = await recordedHousehold(t);
  await setUpBackups(household);
  const before = Date.now();

  const response = await household.post("/admin/backups", {}, household.admin);

  const after = Date.now();
  assert.equal(response.status, 303);
  const files = destinationFiles(household);
  assert.equal(files.length, 1);
  const [name] = files;
  assert.match(name, archiveName);
  const archive = statSync(join(destination(household), name));
  assert.equal(archive.mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(household.directory).sort(), ["backups", "household.sqlite3", "server.lock"]);
  const section = await backupsSection(household);
  assert.ok(section.includes(name));
  const listedAt = Date.parse(section.match(/<time datetime="([^"]+)">/)?.[1] ?? "");
  assert.ok(listedAt >= before && listedAt <= after, "Expected the archive's time");
  assert.ok(archive.size > 1024 && section.includes(`${(archive.size / 1024).toFixed(1)} KB`), "Expected the archive's size");
});

test("the archive, opened with the recovery key, is a database that passes its integrity check and holds the household's events, series, recurrence exceptions, settings and administrator password hash, and no wall display credential or pairing code, while the live database still holds them and the wall display is still paired", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  // A wall display waiting for its pairing code to be approved.
  assert.equal((await household.post("/wall/connect", { serverUrl: origin })).status, 303);

  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);

  const [name] = destinationFiles(household);
  const { database: archived, bytes } = await openedArchive(t, join(destination(household), name), recoveryKey);
  assert.equal(archived.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  withDatabase(household.directory, (live) => {
    for (const table of ["household", "native_calendar", "native_calendar_events", "native_calendar_recurrence_exceptions", "native_calendar_deleted_events"]) {
      const rows = rowsOf(live, table);
      assert.ok(rows.length > 0, table);
      assert.deepEqual(rowsOf(archived, table), rows, table);
    }
    const displays = live.prepare("SELECT credential_hash, pairing_code FROM wall_display").all();
    assert.equal(displays.length, 2);
    assert.ok(displays.some(({ pairing_code: code }) => typeof code === "string"));
    for (const { credential_hash: credential, pairing_code: code } of displays) {
      assert.ok(!bytes.includes(String(credential)), "The archive holds a wall display credential");
      if (code !== null) assert.ok(!bytes.includes(String(code)), "The archive holds a pairing code");
    }
  });
  assert.deepEqual(rowsOf(archived, "wall_display"), []);
  assert.equal((await household.send("/wall/calendar?month=2027-06", recordedWall)).status, 200);
});

test("a backup archive of a household with a recognized browser holds no recognized browser", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await setUpBackups(household);

  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);

  const [name] = destinationFiles(household);
  const { database: archived, bytes } = await openedArchive(t, join(destination(household), name), recoveryKey);
  assert.deepEqual(rowsOf(archived, "recognized_browser"), []);
  withDatabase(household.directory, (live) => {
    const [browser, ...others] = live.prepare("SELECT token_hash FROM recognized_browser").all();
    assert.ok(browser, "The administrator signed in from a browser");
    for (const { token_hash: hash } of [browser, ...others]) assert.ok(!bytes.includes(String(hash)));
  });
});

/** A component that stores a credential, standing in for an integration: a later build's migration adds its table. */
const integration: typeof householdMigrations[number] = {
  number: householdMigrations.length + 1,
  name: "an integration that stores a token and a client secret",
  change: (database) => database.exec(`
    CREATE TABLE test_integration (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      access_token TEXT,
      client_secret TEXT NOT NULL
    ) STRICT;
  `),
};
/** How the stand-in keeps its client secret, as an integration secret store would: under a key the archive never holds. */
const sealed = (secret: string) => "sealed:" + Buffer.from(secret).toString("base64");

test("a credential a test declares as a live credential is absent from the archive, and a secret it declares as a setting to keep is in the archive, readable with the recovery key alone, while the live database still holds both", async (t) => {
  const household = await recordedHousehold(t, {
    migrations: [...householdMigrations, integration],
    credentials: [{
      table: "test_integration", holds: "secrets", onRestore: "kept", columns: {
        singleton: { kind: "not-a-secret" },
        access_token: { kind: "live-credential", removal: "value" },
        client_secret: {
          kind: "setting-to-keep", readThroughStore: (stored) => Buffer.from(stored.slice("sealed:".length), "base64").toString(),
        },
      },
    }],
  });
  const token = "MARKER-ACCESS-TOKEN-8c1f";
  const clientSecret = "MARKER-CLIENT-SECRET-2b7d";
  withDatabase(household.directory, (live) => live.prepare("INSERT INTO test_integration VALUES (1, ?, ?)").run(token, sealed(clientSecret)));
  const recoveryKey = await setUpBackups(household);

  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);

  const [name] = destinationFiles(household);
  const { database: archived, bytes } = await openedArchive(t, join(destination(household), name), recoveryKey);
  assert.deepEqual(rowsOf(archived, "test_integration"), [{ singleton: 1, access_token: null, client_secret: clientSecret }]);
  assert.ok(!bytes.includes(token), "The archive holds the live credential");
  assert.deepEqual(withDatabase(household.directory, (live) => rowsOf(live, "test_integration")),
    [{ singleton: 1, access_token: token, client_secret: sealed(clientSecret) }]);
});

/** A later build's migration that adds a table holding an integration's bearer value and a value named like a token. */
const bearerIntegration: typeof householdMigrations[number] = {
  number: householdMigrations.length + 1,
  name: "an integration that stores a bearer value",
  change: (database) => database.exec(`
    CREATE TABLE test_bearer_integration (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      bearer TEXT,
      refresh_token TEXT
    ) STRICT;
  `),
};

test("a column a test declares as a live credential is absent from the archive whatever its name, and a column it declares as not a secret is in the archive, readable with the recovery key alone, whatever its name, while the live database still holds both", async (t) => {
  const household = await recordedHousehold(t, {
    migrations: [...householdMigrations, bearerIntegration],
    credentials: [{
      table: "test_bearer_integration", holds: "secrets", onRestore: "kept", columns: {
        singleton: { kind: "not-a-secret" },
        bearer: { kind: "live-credential", removal: "value" },
        refresh_token: { kind: "not-a-secret" },
      },
    }],
  });
  const bearer = "MARKER-BEARER-5e0a";
  const refreshToken = "MARKER-NOT-A-SECRET-93d2";
  withDatabase(household.directory, (live) => live.prepare("INSERT INTO test_bearer_integration VALUES (1, ?, ?)").run(bearer, refreshToken));
  const recoveryKey = await setUpBackups(household);

  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);

  const [name] = destinationFiles(household);
  const { database: archived, bytes } = await openedArchive(t, join(destination(household), name), recoveryKey);
  assert.deepEqual(rowsOf(archived, "test_bearer_integration"), [{ singleton: 1, bearer: null, refresh_token: refreshToken }]);
  assert.ok(!bytes.includes(bearer), "The archive holds the live credential");
  assert.deepEqual(withDatabase(household.directory, (live) => rowsOf(live, "test_bearer_integration")),
    [{ singleton: 1, bearer, refresh_token: refreshToken }]);
});

/**
 * What the household database of a data directory holds that the tables' declarations do not match: a table with no
 * declaration, a column of a table declared as holding secrets with no classification, and a table or a column a
 * declaration names that the database does not have.
 */
function undeclared(directory: string, declarations: readonly TableDeclaration[]) {
  const columns = withDatabase(directory, (database) => database.prepare(`
    SELECT schema.name AS tableName, columns.name AS columnName
    FROM sqlite_schema AS schema, pragma_table_info(schema.name) AS columns
    WHERE schema.type = 'table' AND schema.name NOT LIKE 'sqlite_%' ORDER BY schema.rowid, columns.cid
  `).all().map(({ tableName, columnName }) => ({ table: String(tableName), column: String(columnName) })));
  const tables = [...new Set(columns.map(({ table }) => table))];
  const declarationOf = (table: string) => declarations.find((declaration) => declaration.table === table);
  const has = (table: string, column: string) => columns.some((found) => found.table === table && found.column === column);
  return [
    ...tables.filter((table) => !declarationOf(table)).map((table) => `table ${table} is not declared`),
    ...columns.filter(({ table, column }) => {
      const declaration = declarationOf(table);
      return declaration?.holds === "secrets" && !Object.hasOwn(declaration.columns, column);
    }).map(({ table, column }) => `column ${table}.${column} is not classified`),
    ...declarations.filter(({ table }) => !tables.includes(table)).map(({ table }) => `declared table ${table} does not exist`),
    ...declarations.flatMap((declaration) => declaration.holds === "secrets" && tables.includes(declaration.table)
      ? Object.keys(declaration.columns).filter((column) => !has(declaration.table, column))
        .map((column) => `classified column ${declaration.table}.${column} does not exist`)
      : []),
    ...declarations.filter(({ onRestore }) => onRestore !== "kept" && onRestore !== "cleared")
      .map(({ table }) => `table ${table} does not say whether a restore clears it`),
  ];
}

/** A data directory whose household database has had every migration, then the ones given. */
function migratedDirectory(t: TestContext, ...later: typeof householdMigrations[number][]) {
  const directory = privateDataDirectory(t);
  openAdministration({ directory, origin, migrations: [...householdMigrations, ...later] }).close();
  return directory;
}

test("every table of the household database after every migration is declared to the credential registry, and every column of each table declared as holding secrets is classified", (t) => {
  assert.deepEqual(undeclared(migratedDirectory(t), credentialRegistry), [],
    "Declare each table to the credential registry, beside the code that owns it: as holding no secret, or as holding secrets "
    + "with every column classified as a live credential, a setting to keep or not a secret; and whether a restore clears it.");
});

test("today's tables are declared as they were kept and left out before: wall display credentials, pending pairing codes and recognized browsers' token hashes are live credentials, the administrator password hash, the wall PIN hash and the backup public key are settings to keep, the integration secret store keeps its live credentials and its settings to keep apart, and every other table holds no secret", () => {
  const secrets = Object.fromEntries(credentialRegistry.flatMap((declaration) => declaration.holds === "secrets"
    ? [[declaration.table, Object.fromEntries(Object.entries(declaration.columns).filter(([, { kind }]) => kind !== "not-a-secret")
      .map(([column, { kind }]) => [column, kind]))]]
    : []));
  assert.deepEqual(secrets, {
    household: { administrator_hash: "setting-to-keep" },
    wall_display: { credential_hash: "live-credential", pairing_code: "live-credential" },
    backup_public_key: { public_key: "setting-to-keep" },
    integration_secrets: { live_credential: "live-credential", setting_to_keep: "setting-to-keep" },
    wall_pin: { pin_hash: "setting-to-keep" },
    recognized_browser: { token_hash: "live-credential" },
  });
});

test("restore clears the tables that hold the old installation's own records, as each declares, and keeps every other", () => {
  assert.deepEqual(credentialRegistry.filter(({ onRestore }) => onRestore === "cleared").map(({ table }) => table).sort(), [
    "backup_destination_confirmations", "backup_manifest", "backup_runs", "recovery_key_checks", "restored_household", "update_records",
  ]);
});

test("a declaration that does not say whether a restore clears its table fails the guard, which names the table", (t) => {
  const declarations = credentialRegistry.map((declaration) => {
    if (declaration.table !== "backup_runs") return declaration;
    const { onRestore: _, ...withoutRestore } = declaration;
    return withoutRestore as TableDeclaration;
  });
  assert.deepEqual(undeclared(migratedDirectory(t), declarations), ["table backup_runs does not say whether a restore clears it"]);
});

test("a table the household database has with no declaration fails the guard, which names the table", (t) => {
  assert.deepEqual(undeclared(migratedDirectory(t, bearerIntegration), credentialRegistry), ["table test_bearer_integration is not declared"]);
});

test("a column added to a table declared as holding secrets and not classified fails the guard, which names the table and the column", (t) => {
  const nickname: typeof householdMigrations[number] = {
    number: householdMigrations.length + 1,
    name: "a wall display's nickname",
    change: (database) => database.exec("ALTER TABLE wall_display ADD COLUMN nickname TEXT"),
  };
  assert.deepEqual(undeclared(migratedDirectory(t, nickname), credentialRegistry), ["column wall_display.nickname is not classified"]);
});

test("a declaration that names a table or a column the household database does not have fails the guard, which names it", (t) => {
  const wallDisplay = credentialRegistry.find(({ table }) => table === "wall_display");
  assert.ok(wallDisplay?.holds === "secrets");
  const declarations: TableDeclaration[] = [
    ...credentialRegistry.filter((declaration) => declaration !== wallDisplay),
    { ...wallDisplay, columns: { ...wallDisplay.columns, display_name: { kind: "not-a-secret" } } },
    { table: "test_retired_integration", holds: "no-secret", onRestore: "kept" },
  ];
  assert.deepEqual(undeclared(migratedDirectory(t), declarations),
    ["declared table test_retired_integration does not exist", "classified column wall_display.display_name does not exist"]);
});

/** A wall display waiting for its pairing code to be approved, written into the seeded household. */
const pendingWallDisplay = `
  INSERT INTO wall_display (id, credential_hash, pairing_code, pairing_expires_at)
  VALUES (2, '9e4d1c7a2b58f03e6a1d4c9b7e2f5a8d0c3b6e9f1a4d7c0b3e6f9a2d5c8b1e4f', 'A1B2C3D4E5F6', 4102444800000);
`;
/** The recovery key of the backup public key in the recorded database at schema version 2: the age specification's test key. */
const recordedRecoveryKey = "AGE-SECRET-KEY-1GFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPQ4EGAEX";
/** The seeded household's archive, opened with the recovery key, as it was recorded before each table declared its credentials. */
const recordedArchive = new URL("./recorded/archives/seeded-household.sql", import.meta.url);

/** The schema version the seeded household's archive was recorded at, before later migrations raised it. */
const recordedSchemaVersion = 2;

/**
 * A row of an archive with the archive's own time, application version and schema version, and the start of the run
 * that made it, written as the recording writes them.
 */
function asRecorded(table: string, row: Record<string, unknown>) {
  if (table === "backup_manifest") return { ...row, made_at: 0, application_version: "recorded", schema_version: recordedSchemaVersion };
  if (table === "backup_runs" && row.outcome === "running") return { ...row, started_at: 0 };
  return row;
}

test("the archive of a household seeded with a paired wall display, a pending pairing code, events, series, settings, the administrator password and a backup key matches, table by table and row by row, the archive recorded before each table declared its credentials, and holds no wall display credential or pairing code and holds the password hash and the backup public key, while the live database holds all four", async (t) => {
  const household = await recordedHousehold(t, {}, recordedDatabase("schema-version-2") + pendingWallDisplay);

  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);

  const [name] = destinationFiles(household);
  const { database: archived, bytes } = await openedArchive(t, join(destination(household), name), recordedRecoveryKey);
  const recorded = new DatabaseSync(":memory:");
  t.after(() => recorded.close());
  recorded.exec(readFileSync(recordedArchive, "utf8"));
  const recordedTables = recorded.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all()
    .map(({ name: table }) => String(table));
  assert.ok(recordedTables.length > 0);
  for (const table of recordedTables) {
    const columns = recorded.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid").all(table).map(({ name: column }) => String(column));
    const archivedRows = archived.prepare(`SELECT ${columns.join(", ")} FROM ${table}`).all()
      .map((row) => asRecorded(table, { ...row })).sort((one, other) => JSON.stringify(one).localeCompare(JSON.stringify(other)));
    assert.deepEqual(archivedRows, rowsOf(recorded, table), table);
  }

  assert.equal(archived.prepare("SELECT schema_version FROM backup_manifest").get()?.schema_version, householdMigrations.length);
  assert.deepEqual(rowsOf(archived, "wall_display"), []);
  withDatabase(household.directory, (live) => {
    const displays = live.prepare("SELECT credential_hash, pairing_code FROM wall_display ORDER BY id").all();
    assert.deepEqual(displays.map(({ pairing_code: code }) => code), [null, "A1B2C3D4E5F6"]);
    for (const { credential_hash: credential } of displays) assert.ok(!bytes.includes(String(credential)), "The archive holds a wall display credential");
    assert.ok(!bytes.includes("A1B2C3D4E5F6"), "The archive holds a pairing code");
    const passwordHash = live.prepare("SELECT administrator_hash FROM household").get()?.administrator_hash;
    const publicKey = live.prepare("SELECT public_key FROM backup_public_key").get()?.public_key;
    assert.ok(passwordHash && publicKey);
    assert.equal(archived.prepare("SELECT administrator_hash FROM household").get()?.administrator_hash, passwordHash);
    assert.equal(archived.prepare("SELECT public_key FROM backup_public_key").get()?.public_key, publicKey);
  });
});

test("no source file or test decides from a column's name whether the column holds a credential", () => {
  const words = ["credential", "secret", "token", "password", "hash", "pairing_code", "key"];
  const alternation = new RegExp(`(?:${words.join("|")})\\|(?:[^|/\\n]*\\|)*(?:${words.join("|")})`, "i");
  const sources = ["../src/", "./"].flatMap((folder) => (readdirSync(new URL(folder, import.meta.url), { recursive: true }) as string[])
    .filter((file) => file.endsWith(".ts")).map((file) => new URL(folder + file, import.meta.url)));
  assert.ok(sources.length > 10);
  assert.deepEqual(sources.filter((file) => alternation.test(readFileSync(file, "utf8"))).map((file) => file.pathname), [],
    "Declare a table's credentials to the credential registry instead of guessing them from column names.");
});

test("a file in the data directory beside the database, standing in for the key file of the integration secret store, is in no archive and is not copied to the destination", async (t) => {
  const household = await recordedHousehold(t);
  const marker = "MARKER-INTEGRATION-SECRET-STORE-KEY-41e9";
  writeFileSync(join(household.directory, "integration-secrets.key"), marker, { mode: 0o600 });
  const recoveryKey = await setUpBackups(household);

  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);

  const files = destinationFiles(household);
  assert.equal(files.length, 1);
  assert.match(files[0], archiveName);
  const { bytes } = await openedArchive(t, join(destination(household), files[0]), recoveryKey);
  assert.ok(!bytes.includes(marker), "The archive holds the key file");
  for (const file of dataDirectoryFiles(destination(household))) assert.ok(!readFileSync(file).includes(marker), file);
});

test("a database from before backups, at schema version 1, is brought forward at start to the tables backups add, as a numbered migration", async (t) => {
  const household = await recordedHousehold(t);

  const { schemaVersion, tables } = withDatabase(household.directory, (live) => ({
    schemaVersion: live.prepare("PRAGMA user_version").get()?.user_version,
    tables: live.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'backup%' ORDER BY name").all().map(({ name }) => name),
  }));

  assert.equal(householdMigrations[1].name, "backups");
  assert.equal(schemaVersion, householdMigrations.length);
  assert.deepEqual(tables, ["backup_destination_confirmations", "backup_manifest", "backup_public_key", "backup_runs"]);
});

test("an event saved through the handler while a backup is in progress is saved, and the archive passes its integrity check", async (t) => {
  const household = await recordedHousehold(t);
  // Enough events that the copy is taken in several steps.
  withDatabase(household.directory, (live) => {
    const insert = live.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes) VALUES (?, 'all-day', '2027-07-01', '2027-07-02', 'Filler', ?)`);
    live.exec("BEGIN");
    for (let index = 0; index < 4000; index += 1) insert.run(randomUUID(), "n".repeat(1000));
    live.exec("COMMIT");
  });
  const recoveryKey = await setUpBackups(household);
  let backupEnded = false;

  const backup = household.post("/admin/backups", {}, household.admin).then((response) => {
    backupEnded = true;
    return response;
  });
  const saved = await household.post("/wall/events", {
    requestId: randomUUID(), title: "Saved during the backup", kind: "all-day", date: "2027-06-25", month: "2027-06",
  }, recordedWall);
  const savedWhileInProgress = !backupEnded;

  assert.equal(saved.status, 303);
  assert.ok(savedWhileInProgress, "Expected the event to be saved before the backup ended");
  assert.equal((await backup).status, 303);
  assert.match(await (await household.send("/wall/calendar?month=2027-06", recordedWall)).text(), /Saved during the backup/);
  const [name] = destinationFiles(household);
  const { database: archived } = await openedArchive(t, join(destination(household), name), recoveryKey);
  assert.equal(archived.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
});

test("a run whose destination cannot be written is recorded as failed with its reason, leaves no file under an archive name, and is shown in the Backups section", async (t) => {
  const household = await recordedHousehold(t);
  await setUpBackups(household);
  mkdirSync(destination(household), { mode: 0o500 });
  // Writable again before the data directory is removed.
  t.after(() => { if (existsSync(destination(household))) chmodSync(destination(household), 0o700); });

  const response = await household.post("/admin/backups", {}, household.admin);

  assert.equal(response.status, 500);
  assert.deepEqual(destinationFiles(household), []);
  assert.deepEqual(readdirSync(household.directory).sort(), ["backups", "household.sqlite3", "server.lock"]);
  assert.match(await backupsSection(household), /<p class="error" role="alert">The last backup, at <time datetime="[^"]+">[^<]+<\/time>, failed\. The backup destination cannot be written to, or is full\.<\/p>/);
  assert.equal((await (await household.send("/health")).json()).backups, "failing");
  household.restart();
  assert.match(await backupsSection(household, await household.signIn()), /failed\. The backup destination cannot be written to, or is full\./);
});

test("a run the server did not live to finish is recorded as interrupted when the server starts again, and is shown in the Backups section", async (t) => {
  const household = await recordedHousehold(t);
  await setUpBackups(household);
  household.close();
  withDatabase(household.directory, (live) => live.exec("INSERT INTO backup_runs (kind, started_at, outcome) VALUES ('on-demand', 1796000000000, 'running')"));

  household.restart();

  assert.match(await backupsSection(household, await household.signIn()), /failed\. The backup was interrupted\./);
  assert.equal((await (await household.send("/health")).json()).backups, "failing");
});

test("the setup, back up now and listing requests are refused without an administrator session and from another origin, and change nothing", async (t) => {
  const household = await recordedHousehold(t);
  const recoveryKey = await shownRecoveryKey(household);
  const wall = recordedWall;

  for (const [path, fields] of [
    ["/admin/backups/recovery-key", {}], ["/admin/backups/recovery-key/confirm", { recoveryKey }], ["/admin/backups", {}],
  ] as const) {
    for (const [cookie, from] of [["", origin], [wall, origin], [household.admin, "https://another.example"]]) {
      const response = await household.post(path, fields, cookie, from);
      assert.equal(response.status, 403, `${path} with ${cookie ? "a cookie" : "no cookie"} from ${from}`);
      assert.doesNotMatch(await response.text(), recoveryKeyText);
    }
  }
  const listing = await household.send("/admin", wall);
  assert.equal(listing.status, 303);
  assert.equal(listing.headers.get("location"), "/sign-in");
  assert.equal((await household.send("/admin", household.admin, "https://another.example")).status, 403);
  assert.equal((await (await household.send("/health")).json()).backups, "not-set-up");
  assert.deepEqual(destinationFiles(household), []);
});

test("replacing the recovery key switches new archives to the new key, leaves the earlier archive in place, and lists each archive with the fingerprint of the key that opens it", async (t) => {
  const household = await recordedHousehold(t);
  const first = await setUpBackups(household);
  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);
  const [earlier] = destinationFiles(household);
  const firstFingerprint = (await backupsSection(household)).match(/Recovery key fingerprint: <code>([^<]+)<\/code>/)?.[1];
  assert.ok(firstFingerprint);

  assert.match(await backupsSection(household), /<button type="submit">Replace recovery key<\/button>/);
  const second = await setUpBackups(household);
  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);

  const files = destinationFiles(household);
  assert.equal(files.length, 2);
  assert.ok(files.includes(earlier));
  const later = files.find((file) => file !== earlier)!;
  const secondFingerprint = (await backupsSection(household)).match(/Recovery key fingerprint: <code>([^<]+)<\/code>/)?.[1];
  assert.ok(secondFingerprint && secondFingerprint !== firstFingerprint);
  await openedArchive(t, join(destination(household), earlier), first);
  await openedArchive(t, join(destination(household), later), second);
  await assert.rejects(openedArchive(t, join(destination(household), later), first), WrongRecoveryKey);
  const listed = Array.from((await backupsSection(household)).matchAll(/<span class="archive-name">([^<]+)<\/span>[\s\S]*?fingerprint <code>([^<]+)<\/code>/g),
    ([, name, fingerprint]) => [name, fingerprint]);
  assert.deepEqual(listed, [[later, secondFingerprint], [earlier, firstFingerprint]]);
});

/**
 * A temporary copy of the household database such as a backup run that did not live to finish leaves in the data
 * directory, before its credentials were removed: it holds a live credential, marked so that it can be searched for.
 */
function staleBackupCopy(directory: string) {
  const marker = `MARKER-LIVE-CREDENTIAL-${randomUUID()}`;
  const names = ["backup-copy-0123456789abcdef.sqlite3", "backup-copy-0123456789abcdef.sqlite3-journal"];
  for (const name of names) writeFileSync(join(directory, name), `SQLite format 3\0${marker}`, { mode: 0o600 });
  return { names, marker };
}

const holdsMarker = (directory: string, marker: string) =>
  dataDirectoryFiles(directory).some((file) => readFileSync(file).toString("latin1").includes(marker));

test("a temporary copy of the household database that a backup run left in the data directory when the server stopped mid-run, holding a live credential, is gone once the server has started", async (t) => {
  const household = await recordedHousehold(t);
  await setUpBackups(household);
  household.close();
  const stale = staleBackupCopy(household.directory);

  household.restart();

  for (const name of stale.names) assert.equal(existsSync(join(household.directory, name)), false, `${name} is still in the data directory`);
  assert.equal(holdsMarker(household.directory, stale.marker), false);
});

test("a temporary copy of the household database left in the data directory while the server runs is gone once the next backup run has started, and that run succeeds", async (t) => {
  const household = await recordedHousehold(t);
  await setUpBackups(household);
  const stale = staleBackupCopy(household.directory);

  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);

  for (const name of stale.names) assert.equal(existsSync(join(household.directory, name)), false, `${name} is still in the data directory`);
  assert.equal(holdsMarker(household.directory, stale.marker), false);
});

/** The notices at the top of the administration page: what comes before its first section, Native calendar. */
async function topOfAdministration(household: Household, cookie = household.admin) {
  const page = await (await household.send("/admin", cookie)).text();
  const top = page.match(/<main>[\s\S]*?(?=<h2>Native calendar<\/h2>)/)?.[0];
  assert.ok(top, "Expected the administration page to have a Native calendar section");
  return top;
}

test("a failed backup run shows as a notice at the top of the administration page, with its time and reason, as well as in the Backups section, until a later run succeeds", async (t) => {
  const household = await recordedHousehold(t);
  await setUpBackups(household);
  assert.doesNotMatch(await topOfAdministration(household), /backup/i);
  mkdirSync(destination(household), { mode: 0o500 });
  // Writable again before the data directory is removed.
  t.after(() => { if (existsSync(destination(household))) chmodSync(destination(household), 0o700); });

  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 500);

  const failed = /<p class="error" role="alert">The last backup, at <time datetime="[^"]+">[^<]+<\/time>, failed\. The backup destination cannot be written to, or is full\./;
  assert.match(await topOfAdministration(household), failed);
  assert.match(await backupsSection(household), failed);
  household.restart();
  const admin = await household.signIn();
  assert.match(await topOfAdministration(household, admin), failed);

  chmodSync(destination(household), 0o700);
  assert.equal((await household.post("/admin/backups", {}, admin)).status, 303);

  assert.doesNotMatch(await topOfAdministration(household, admin), /backup/i);
  assert.doesNotMatch(await backupsSection(household, admin), /role="alert"/);
});
