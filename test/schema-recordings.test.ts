// The recorded databases of test/recorded/databases/ hold together: each is what its migration makes of the one
// before, each reaches a new database's schema, and a new database's schema is the one recorded (#331). A recording
// can arrive through a merge with the right name and the wrong content; this is the check that catches it.
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { householdMigrations } from "../src/household-migrations.ts";
import { recordedDatabases, schemaRecordingMismatches } from "./database-recording.ts";

/** A copy of the recorded databases in a folder of its own, removed after the test. */
function copyOfRecordings(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-recordings-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  cpSync(fileURLToPath(recordedDatabases), directory, { recursive: true });
  return directory;
}

/** A schema version in the middle of the migrations, so that one comes before it and one after. */
const middleVersion = Math.ceil(householdMigrations.length / 2);

test("each recorded database is what its migration makes of the one before, each migrated to the latest version has a new database's schema, and a new database has the schema recorded in schema.sql", () => {
  const mismatches = schemaRecordingMismatches(fileURLToPath(recordedDatabases));

  assert.ok(mismatches.length === 0, mismatches.join("\n\n"));
});

test("a recorded database whose schema is not what its migration makes of the one before fails with a message naming its schema version and the schema rows that differ", (t) => {
  const directory = copyOfRecordings(t);
  appendFileSync(join(directory, `schema-version-${middleVersion}.sql`), "\nCREATE TABLE arrived_by_merge (id INTEGER PRIMARY KEY) STRICT;\n");

  const mismatches = schemaRecordingMismatches(directory);

  const atVersion = mismatches.find((mismatch) => mismatch.startsWith(`Schema version ${middleVersion}:`));
  assert.ok(atVersion, `Expected a mismatch at schema version ${middleVersion}, got:\n${mismatches.join("\n\n")}`);
  assert.match(atVersion, /only in the recording: table arrived_by_merge: CREATE TABLE arrived_by_merge \(id INTEGER PRIMARY KEY\) STRICT/);
});

test("a recorded database missing for a migration's schema version fails with a message naming that version", (t) => {
  const directory = copyOfRecordings(t);
  rmSync(join(directory, `schema-version-${middleVersion}.sql`));

  const mismatches = schemaRecordingMismatches(directory);

  assert.ok(mismatches.some((mismatch) => mismatch.startsWith(`Schema version ${middleVersion}:`) && mismatch.includes("no recording")),
    mismatches.join("\n\n"));
});

test("a new database whose schema is not the one recorded in schema.sql fails with a message naming the schema rows that differ", (t) => {
  const directory = copyOfRecordings(t);
  appendFileSync(join(directory, "schema.sql"), "\nCREATE TABLE arrived_by_merge (id INTEGER PRIMARY KEY) STRICT;\n");

  const mismatches = schemaRecordingMismatches(directory);

  assert.ok(mismatches.some((mismatch) => mismatch.startsWith("schema.sql:") && mismatch.includes("arrived_by_merge")), mismatches.join("\n\n"));
});
