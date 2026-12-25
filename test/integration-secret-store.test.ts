// The integration secret store, through its interface alone: the household store of a data directory gives it, and a
// test keeps made-up secrets in it under made-up names. No Home Assistant connection and no Google account is
// configured anywhere in these tests.
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { removeCredentials } from "../src/credential-registry.ts";
import { supportedSchemaVersion } from "../src/household-migrations.ts";
import { credentialRegistry, openHouseholdStore } from "../src/household-store.ts";
import { recordedDatabase } from "./database-recording.ts";
import { databaseFile, privateDataDirectory, withDatabase, writeDatabase } from "./recorded-household.ts";

const keyFile = (directory: string) => join(directory, "integration-secrets.key");

/** The stored form of the secret under a name, as the household database file holds it. */
function storedForm(directory: string, name: string) {
  return withDatabase(directory, (database) =>
    database.prepare("SELECT live_credential, setting_to_keep FROM integration_secrets WHERE name = ?").get(name));
}

/** Opens the household store of a data directory, closed when the test ends unless the test closes it first. */
function opened(t: TestContext, directory: string) {
  const store = openHouseholdStore(directory);
  let open = true;
  t.after(() => { if (open) store.close(); });
  return { store, close() { if (open) store.close(); open = false; } };
}

test("a secret stored under a name is read back equal after the store is closed and opened again on the same data directory", (t) => {
  const directory = privateDataDirectory(t);
  const first = opened(t, directory);
  first.store.integrationSecrets().write("test-integration.token", "MARKER-SECRET-3f9a é ✓");
  first.close();

  const again = opened(t, directory);

  assert.equal(again.store.integrationSecrets().read("test-integration.token"), "MARKER-SECRET-3f9a é ✓");
});

test("after storing a secret, the bytes of the household database file do not contain it", (t) => {
  const directory = privateDataDirectory(t);
  const household = opened(t, directory);
  const secret = "MARKER-SECRET-7c21-plain";

  household.store.integrationSecrets().write("test-integration.token", secret);
  household.close();

  const bytes = readFileSync(databaseFile(directory));
  assert.equal(bytes.includes(secret), false, "The household database file holds the secret");
  assert.equal(bytes.includes(Buffer.from(secret, "utf16le")), false, "The household database file holds the secret");
});

test("the key file is created at the first write with owner-only permissions", (t) => {
  const directory = privateDataDirectory(t);
  const household = opened(t, directory);
  assert.equal(existsSync(keyFile(directory)), false);

  household.store.integrationSecrets().write("test-integration.token", "MARKER-SECRET-0d3e");

  assert.equal(statSync(keyFile(directory)).mode & 0o777, 0o600);
  assert.equal(statSync(keyFile(directory)).size, 32);
});

for (const permissions of [0o644, 0o640, 0o604]) {
  test(`the store refuses to open with a key file that others can read, permissions ${permissions.toString(8)}, with a message that names the file's permissions and not its content`, (t) => {
    const directory = privateDataDirectory(t);
    const household = opened(t, directory);
    const key = "MARKER-KEY-CONTENT-0123456789abc";
    writeFileSync(keyFile(directory), key, { mode: 0o600 });
    chmodSync(keyFile(directory), permissions);

    assert.throws(() => household.store.integrationSecrets(), (error: Error) =>
      error.message.includes(`permissions 0${permissions.toString(8)}`) && error.message.includes("integration-secrets.key")
      && !error.message.includes(key) && !error.message.includes(Buffer.from(key).toString("base64")));
  });
}

test("with the key file removed, a stored secret reads as absent and nothing throws", (t) => {
  const directory = privateDataDirectory(t);
  const first = opened(t, directory);
  first.store.integrationSecrets().write("test-integration.token", "MARKER-SECRET-91aa");
  first.close();
  rmSync(keyFile(directory));

  const again = opened(t, directory);

  assert.equal(again.store.integrationSecrets().read("test-integration.token"), undefined);
});

test("with the key file replaced by a different key, a stored secret reads as absent and nothing throws", (t) => {
  const directory = privateDataDirectory(t);
  const first = opened(t, directory);
  first.store.integrationSecrets().write("test-integration.token", "MARKER-SECRET-4b0c");
  first.close();
  rmSync(keyFile(directory));
  writeFileSync(keyFile(directory), Buffer.alloc(32, 7), { mode: 0o600 });

  const again = opened(t, directory);

  assert.equal(again.store.integrationSecrets().read("test-integration.token"), undefined);
});

test("a secret's stored form moved under another name reads as absent", (t) => {
  const directory = privateDataDirectory(t);
  const first = opened(t, directory);
  first.store.integrationSecrets().write("first-integration.token", "MARKER-SECRET-e5f6");
  first.close();
  withDatabase(directory, (database) => database.exec(`
    INSERT INTO integration_secrets (name, live_credential)
    SELECT 'second-integration.token', live_credential FROM integration_secrets WHERE name = 'first-integration.token'
  `));

  const again = opened(t, directory);

  assert.equal(again.store.integrationSecrets().read("second-integration.token"), undefined);
  assert.equal(again.store.integrationSecrets().read("first-integration.token"), "MARKER-SECRET-e5f6");
});

test("storing the same secret twice produces different stored bytes", (t) => {
  const directory = privateDataDirectory(t);
  const household = opened(t, directory);
  const secrets = household.store.integrationSecrets();

  secrets.write("test-integration.token", "MARKER-SECRET-77d2");
  const once = storedForm(directory, "test-integration.token")?.live_credential;
  secrets.write("test-integration.token", "MARKER-SECRET-77d2");
  const twice = storedForm(directory, "test-integration.token")?.live_credential;

  assert.equal(typeof once, "string");
  assert.equal(typeof twice, "string");
  assert.notEqual(once, twice);
  assert.equal(secrets.read("test-integration.token"), "MARKER-SECRET-77d2");
});

test("deleting a secret leaves it absent after reopening", (t) => {
  const directory = privateDataDirectory(t);
  const first = opened(t, directory);
  first.store.integrationSecrets().write("test-integration.token", "MARKER-SECRET-2a8e");
  first.store.integrationSecrets().delete("test-integration.token");
  first.close();

  const again = opened(t, directory);

  assert.equal(again.store.integrationSecrets().read("test-integration.token"), undefined);
  assert.deepEqual(again.store.integrationSecrets().declarations(), []);
});

test("two secrets stored under different names, as two integrations would, are each read back equal, and deleting one leaves the other", (t) => {
  const directory = privateDataDirectory(t);
  const household = opened(t, directory);
  const secrets = household.store.integrationSecrets();
  secrets.write("first-integration.token", "MARKER-SECRET-first-1c");
  secrets.write("second-integration.client-secret", "MARKER-SECRET-second-2d", { kind: "setting-to-keep" });

  assert.equal(secrets.read("first-integration.token"), "MARKER-SECRET-first-1c");
  assert.equal(secrets.read("second-integration.client-secret"), "MARKER-SECRET-second-2d");

  secrets.delete("first-integration.token");
  household.close();
  const again = opened(t, directory).store.integrationSecrets();

  assert.equal(again.read("first-integration.token"), undefined);
  assert.equal(again.read("second-integration.client-secret"), "MARKER-SECRET-second-2d");
});

test("a secret stored with no declaration is listed as a live credential, and one stored as a setting to keep is listed as such, in what the store declares for the making of a backup archive", (t) => {
  const directory = privateDataDirectory(t);
  const household = opened(t, directory);
  const secrets = household.store.integrationSecrets();

  secrets.write("first-integration.token", "MARKER-SECRET-live-5e");
  secrets.write("second-integration.client-secret", "MARKER-SECRET-kept-6f", { kind: "setting-to-keep" });

  assert.deepEqual(secrets.declarations(), [
    { name: "first-integration.token", kind: "live-credential" },
    { name: "second-integration.client-secret", kind: "setting-to-keep" },
  ]);
});

test("the copy of the household database that a backup archive is made from holds no live credential of the store and holds each setting to keep as the setting, and a household restored from it reads the setting back under a key of its own at its first start", (t) => {
  const directory = privateDataDirectory(t);
  const household = opened(t, directory);
  household.store.integrationSecrets().write("first-integration.token", "MARKER-SECRET-live-8a");
  household.store.integrationSecrets().write("second-integration.client-secret", "MARKER-SECRET-kept-9b", { kind: "setting-to-keep" });
  household.close();
  const restoredDirectory = privateDataDirectory(t);
  copyFileSync(databaseFile(directory), databaseFile(restoredDirectory));

  const copy = new DatabaseSync(databaseFile(restoredDirectory));
  try {
    removeCredentials(copy, credentialRegistry, directory);
    assert.deepEqual(copy.prepare("SELECT name, live_credential, setting_to_keep FROM integration_secrets").all().map((row) => ({ ...row })),
      [{ name: "second-integration.client-secret", live_credential: null, setting_to_keep: "MARKER-SECRET-kept-9b" }]);
    copy.prepare("INSERT INTO restored_household (singleton, archive_name, archive_made_at, restored_at) VALUES (1, 'test.age', 1, 2)").run();
  } finally {
    copy.close();
  }

  const restored = opened(t, restoredDirectory).store.integrationSecrets();

  assert.equal(restored.read("second-integration.client-secret"), "MARKER-SECRET-kept-9b");
  assert.equal(restored.read("first-integration.token"), undefined);
  assert.equal(readFileSync(databaseFile(restoredDirectory)).includes("MARKER-SECRET-kept-9b"), false);
  assert.notDeepEqual(readFileSync(keyFile(restoredDirectory)), readFileSync(keyFile(directory)));
});

test("a household database from before the store, at schema version 10, is brought forward at start and then stores and returns a secret", (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-10"));

  const household = opened(t, directory);
  household.store.integrationSecrets().write("test-integration.token", "MARKER-SECRET-c4d5");
  household.close();

  assert.equal(withDatabase(directory, (database) => database.prepare("PRAGMA user_version").get()?.user_version), supportedSchemaVersion());
  assert.equal(opened(t, directory).store.integrationSecrets().read("test-integration.token"), "MARKER-SECRET-c4d5");
});

test("no code of the store names an integration", () => {
  const source = readFileSync(new URL("../src/integration-secret-store.ts", import.meta.url), "utf8");

  assert.doesNotMatch(source, /home.?assistant|google|oauth/i);
});
