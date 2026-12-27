// Ending an update: the complete-update and roll-back-update commands, run against a data directory that holds the
// recorded household, after prepare-update, in the places of the update sequence: complete with the new version
// while it runs under the update hold, roll back with the previous version and the server stopped. The test plays
// the update command: it opens a second build of the application whose migration list has one more entry, which
// passes or fails, runs the health command against it, and asserts what an administrator, a wall display and a
// deployment tool can observe at each stage.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { applicationVersion } from "../src/application-version.ts";
import { runCommand, type CommandOptions } from "../src/command.ts";
import { householdMigrations, type Migration } from "../src/household-migrations.ts";
import { recordedWall, withDatabase } from "./recorded-household.ts";
import {
  acceptsAnEvent, destination, hold, opened, prepare, rollbackCopy, served, stoppedHousehold, updatesNotice, wallMonths, type Requests,
} from "./update-household.ts";

const previousSchemaVersion = householdMigrations.length;
const newSchemaVersion = previousSchemaVersion + 1;
/** The migration the new build holds beyond the previous one's. */
const laterMigration: Migration = {
  number: newSchemaVersion, name: "later build", change: (database) => database.exec("CREATE TABLE later_build (id INTEGER PRIMARY KEY) STRICT"),
};
const newBuild = [...householdMigrations, laterMigration];
const version = applicationVersion.replaceAll(".", "\\.");

const schemaVersionOf = (directory: string) => withDatabase(directory, (database) => database.prepare("PRAGMA user_version").get()?.user_version);

function complete(directory: string, options: Partial<CommandOptions> = {}) {
  return runCommand(["complete-update"], { environment: { OPENSKYFRAME_DATA_DIR: directory }, ...options });
}

test("after prepare, a start under the hold with one more migration, a passing health command and complete, the running application accepts an event without being restarted, the rollback copy and the hold are gone, the schema version is the new one, and administration shows the update as completed from the old version to the new", async (t) => {
  const { directory } = await stoppedHousehold(t);
  assert.equal((await prepare(directory)).status, 0);
  const household = await served(t, directory, { migrations: newBuild });
  const checked = await runCommand(["health", "--expect-version", applicationVersion, "--expect-schema-version", String(newSchemaVersion)], { environment: household.environment });
  assert.equal(checked.status, 0, checked.output);

  const result = await complete(directory, { migrations: newBuild });

  assert.equal(result.status, 0, result.output);
  assert.ok(!result.output.includes("\n"), "Expected one line");
  assert.ok(await acceptsAnEvent(household), "Expected the running application to accept a new event");
  assert.ok(!existsSync(rollbackCopy(directory)), "Expected no rollback copy");
  assert.ok(!existsSync(hold(directory)), "Expected no hold");
  const health = await (await household.send("/health")).json();
  assert.equal(health.writes, "accepted");
  assert.equal(health.schemaVersion, newSchemaVersion);
  await household.close();
  assert.equal(schemaVersionOf(directory), newSchemaVersion);
  assert.deepEqual(readdirSync(directory).sort(), ["backups", "household.sqlite3", "server.lock"]);
  // Administration is read from the handler of the new build opened again, where the recorded administrator signs in.
  assert.match(await updatesNotice(opened(t, directory, { migrations: newBuild })) ?? "", new RegExp(
    `An update from version ${version} at schema version ${previousSchemaVersion} to version ${version} at schema version ${newSchemaVersion} was completed`,
  ));
});

function rollBack(directory: string, reason: string, options: Partial<CommandOptions> = {}) {
  return runCommand(["roll-back-update", "--reason", reason], { environment: { OPENSKYFRAME_DATA_DIR: directory }, ...options });
}

/** A migration that fails, in the build that holds it in place of the later migration. */
const failingMigration: Migration = {
  number: newSchemaVersion, name: "failing build", change: (database) => {
    database.exec("CREATE TABLE failing_build (id INTEGER PRIMARY KEY) STRICT");
    throw new Error("The failing build's migration failed.");
  },
};

const recordedTitles = ["Family picnic", "Dentist", "Piano lesson"];
const savedUnderTheHold = "Saved under the hold";

/** Tries to save an event from the paired wall display, as a household member does while the update is checked. */
async function saveUnderTheHold(household: Requests) {
  const refused = await household.post("/wall/events", {
    requestId: crypto.randomUUID(), title: savedUnderTheHold, kind: "all-day", date: "2027-06-23", month: "2027-06",
  }, recordedWall);
  assert.equal(refused.status, 503, "Expected the event saved under the hold to be refused");
}

/** A stopped household, what its paired wall display was served before the update, and the update prepared. */
async function preparedHousehold(t: TestContext) {
  const { directory } = await stoppedHousehold(t);
  const before = opened(t, directory);
  const months = await wallMonths(before);
  before.close();
  assert.equal((await prepare(directory)).status, 0);
  return { directory, months };
}

/**
 * What a rollback leaves: no rollback copy, hold or failed database remains; the previous build opens on the
 * database at the schema version it had before prepare and serves the paired wall display what it served then,
 * without the event saved under the hold; it accepts writes; and administration shows the update as rolled back
 * with the reason given.
 */
async function assertRolledBack(t: TestContext, directory: string, monthsBefore: string[], reason: RegExp) {
  assert.deepEqual(readdirSync(directory).sort(), ["backups", "household.sqlite3", "server.lock"]);
  assert.equal(schemaVersionOf(directory), previousSchemaVersion);
  const tables = withDatabase(directory, (database) => database.prepare("SELECT name FROM sqlite_schema WHERE name LIKE '%build'").all());
  assert.deepEqual(tables, [], "Expected nothing of the failed database");
  const household = opened(t, directory);
  const months = await wallMonths(household);
  assert.deepEqual(months, monthsBefore, "Expected the paired wall display to be served what it was before the update");
  for (const title of recordedTitles) assert.ok(months.some((month) => month.includes(title)), `Expected ${title}`);
  assert.ok(!months.some((month) => month.includes(savedUnderTheHold)), "Expected no event saved under the hold");
  assert.equal((await (await household.send("/health")).json()).writes, "accepted");
  assert.ok(await acceptsAnEvent(household), "Expected the previous version to accept a new event");
  const notice = await updatesNotice(household) ?? "";
  assert.match(notice, new RegExp(`An update from version ${version} at schema version ${previousSchemaVersion} was rolled back`));
  assert.match(notice, reason);
}

test("after prepare and a start whose injected migration fails, the application does not start, and after roll back the application at the previous migration list opens, serves every event that existed before prepare, accepts writes, and administration shows the update as rolled back with the reason given", async (t) => {
  const { directory, months } = await preparedHousehold(t);
  assert.throws(() => opened(t, directory, { migrations: [...householdMigrations, failingMigration] }), /failing build/);

  const result = await rollBack(directory, "new-version-did-not-start");

  assert.equal(result.status, 0, result.output);
  assert.ok(!result.output.includes("\n"), "Expected one line");
  await assertRolledBack(t, directory, months, /The new version did not start, or one of its migrations failed\./);
});

test("after prepare, a successful start and a health command that fails on an unexpected version, after roll back the previous build serves every event that existed before prepare to the wall display, still paired, at the schema version it had before prepare, accepts writes, and administration shows the update as rolled back with the reason given", async (t) => {
  const { directory, months } = await preparedHousehold(t);
  const household = await served(t, directory, { migrations: newBuild });
  await saveUnderTheHold(household);
  const checked = await runCommand(["health", "--expect-version", "9.9.9", "--expect-schema-version", String(newSchemaVersion)], { environment: household.environment });
  assert.equal(checked.status, 1);
  await household.close();

  const result = await rollBack(directory, "health-check-failed");

  assert.equal(result.status, 0, result.output);
  assert.ok(!result.output.includes("\n"), "Expected one line");
  await assertRolledBack(t, directory, months, /The new version failed its health check\./);
});

test("rolling back needs no recovery key and reads no archive: it succeeds with nothing on its input and the backup destination gone", async (t) => {
  const { directory, months } = await preparedHousehold(t);
  rmSync(destination(directory), { recursive: true });

  const result = await runCommand(["roll-back-update", "--reason", "health-check-failed"], {
    environment: { OPENSKYFRAME_DATA_DIR: directory }, input: Readable.from([]),
  });

  assert.equal(result.status, 0, result.output);
  mkdirSync(destination(directory), { mode: 0o700 });
  await assertRolledBack(t, directory, months, /The new version failed its health check\./);
});

test("an event the wall display tries to save between the start under the hold and the completion is refused, and is absent after the completion", async (t) => {
  const { directory } = await preparedHousehold(t);
  const household = await served(t, directory, { migrations: newBuild });
  await saveUnderTheHold(household);

  assert.equal((await complete(directory, { migrations: newBuild })).status, 0);

  const months = await wallMonths(household);
  for (const title of recordedTitles) assert.ok(months.some((month) => month.includes(title)), `Expected ${title}`);
  assert.ok(!months.some((month) => month.includes(savedUnderTheHold)), "Expected no event saved under the hold");
});

test("what the paired wall display is served is the same before and after an update that changed nothing, read in two minutes, on two dates and in two years", async (t) => {
  const { directory } = await stoppedHousehold(t);
  // Midnight at the end of the year in the recorded household's timezone, one second before and one after.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-01T05:59:59Z") });
  const before = opened(t, directory);
  const months = await wallMonths(before);
  before.close();
  t.mock.timers.tick(2000);

  assert.deepEqual(await wallMonths(opened(t, directory)), months);
});

test("a paired wall display is still paired after a completed update", async (t) => {
  const { directory, months } = await preparedHousehold(t);
  const household = await served(t, directory, { migrations: newBuild });
  assert.equal((await complete(directory, { migrations: newBuild })).status, 0);
  await household.close();

  const again = await served(t, directory, { migrations: newBuild });

  assert.deepEqual(await wallMonths(again), months);
});

/** The files of a data directory and what each holds, to show that a refused command changed nothing. */
function contents(directory: string) {
  return readdirSync(directory).sort().map((file) => {
    const path = join(directory, file);
    return [file, statSync(path).isFile() ? readFileSync(path).toString("base64") : "directory"];
  });
}

test("completing with no hold in place refuses with a one-line reason and changes nothing; so does rolling back", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const before = contents(directory);

  const completing = await complete(directory);
  const rollingBack = await rollBack(directory, "health-check-failed");

  assert.deepEqual(completing, { status: 1, output: "There is no unfinished update to complete. Nothing was changed." });
  assert.deepEqual(rollingBack, { status: 1, output: "There is no unfinished update to roll back. Nothing was changed." });
  assert.deepEqual(contents(directory), before);
});

test("completing while the database's schema version differs from the installed version's refuses with a one-line reason and leaves the hold and the rollback copy", async (t) => {
  const { directory } = await preparedHousehold(t);
  const before = contents(directory);

  const result = await complete(directory, { migrations: newBuild });

  assert.deepEqual(result, {
    status: 1,
    output: `The household database is at schema version ${previousSchemaVersion}, and this version expects schema version ${newSchemaVersion}. Nothing was changed: the update is still unfinished.`,
  });
  assert.deepEqual(contents(directory), before);
  assert.ok(existsSync(hold(directory)) && existsSync(rollbackCopy(directory)));
});

test("rolling back while an application holds the data directory refuses with a one-line reason and changes nothing", async (t) => {
  const { directory } = await preparedHousehold(t);
  const household = opened(t, directory, { migrations: newBuild });
  const before = contents(directory);

  const result = await rollBack(directory, "health-check-failed");

  assert.deepEqual(result, { status: 1, output: "A server is using the data directory. Stop it before rolling back an update. Nothing was changed." });
  assert.deepEqual(contents(directory), before);
  household.close();
});

test("rolling back with a rollback copy that is not a database, or with none, refuses with a one-line reason and changes nothing", async (t) => {
  const { directory } = await preparedHousehold(t);
  writeFileSync(rollbackCopy(directory), "not a database", { mode: 0o600 });
  const damaged = contents(directory);

  const withDamagedCopy = await rollBack(directory, "health-check-failed");

  assert.deepEqual(withDamagedCopy, { status: 1, output: "The rollback copy failed its integrity check. Nothing was changed." });
  assert.deepEqual(contents(directory), damaged);
  rmSync(rollbackCopy(directory));
  const missing = contents(directory);

  const withoutCopy = await rollBack(directory, "health-check-failed");

  assert.deepEqual(withoutCopy, { status: 1, output: "There is no rollback copy in the data directory to put back. Nothing was changed." });
  assert.deepEqual(contents(directory), missing);
});

test("rolling back with a reason not on the list, or none, is answered with the usage line and changes nothing", async (t) => {
  const { directory } = await preparedHousehold(t);
  const before = contents(directory);

  for (const args of [["roll-back-update"], ["roll-back-update", "--reason", "it felt wrong"], ["roll-back-update", "health-check-failed"]]) {
    const result = await runCommand(args, { environment: { OPENSKYFRAME_DATA_DIR: directory } });
    assert.equal(result.status, 2);
    assert.match(result.output, /^Usage: .*roll-back-update --reason <new-version-not-installed \| new-version-did-not-start \| health-check-failed \| update-interrupted>/);
  }
  assert.deepEqual(contents(directory), before);
});

/** How many records of an update's outcome the household database holds. */
const outcomesRecorded = (directory: string, outcome: string) =>
  withDatabase(directory, (database) => database.prepare("SELECT count(*) AS count FROM update_records WHERE outcome = ?").get(outcome)?.count);

/** Stops ending an update after one of its steps, as a power cut would. */
function crashAfter(step: string) {
  return (reached: string) => {
    if (reached === step) throw new Error(`Interrupted after ${step}`);
  };
}

for (const step of ["recorded", "rollback-copy-removed"]) {
  test(`a completion interrupted after the step "${step}" is finished by running complete-update again, which exits zero, removes what is left of the rollback copy and the hold, and records the update as completed once`, async (t) => {
    const { directory } = await preparedHousehold(t);
    const household = await served(t, directory, { migrations: newBuild });
    assert.equal((await complete(directory, { migrations: newBuild, interruptUpdateEnding: crashAfter(step) })).status, 1);
    assert.ok(existsSync(hold(directory)), "Expected the interrupted completion to leave the hold");

    const result = await complete(directory, { migrations: newBuild });

    assert.equal(result.status, 0, result.output);
    assert.ok(!existsSync(rollbackCopy(directory)) && !existsSync(hold(directory)));
    assert.ok(await acceptsAnEvent(household));
    await household.close();
    assert.equal(outcomesRecorded(directory, "completed"), 1);
  });
}

test("a rollback interrupted after recording its outcome in the rollback copy is finished by running roll-back-update again, which records the update as rolled back once", async (t) => {
  const { directory, months } = await preparedHousehold(t);
  assert.equal((await rollBack(directory, "health-check-failed", { interruptUpdateEnding: crashAfter("recorded") })).status, 1);

  const result = await rollBack(directory, "health-check-failed");

  assert.equal(result.status, 0, result.output);
  await assertRolledBack(t, directory, months, /The new version failed its health check\./);
  assert.equal(outcomesRecorded(directory, "rolled-back"), 1);
});

/** A household whose rollback was interrupted after the rollback copy was put back and before the hold was removed. */
async function rollBackInterruptedBeforeTheHoldWasRemoved(t: TestContext) {
  const prepared = await preparedHousehold(t);
  assert.equal((await rollBack(prepared.directory, "health-check-failed", { interruptUpdateEnding: crashAfter("put-back") })).status, 1);
  assert.ok(existsSync(hold(prepared.directory)) && !existsSync(rollbackCopy(prepared.directory)));
  return prepared;
}

test("with the hold in place, the rollback copy gone and the database recording this update as rolled back, roll-back-update finishes by removing the hold and exits zero", async (t) => {
  const { directory, months } = await rollBackInterruptedBeforeTheHoldWasRemoved(t);

  const result = await rollBack(directory, "health-check-failed");

  assert.equal(result.status, 0, result.output);
  assert.ok(!result.output.includes("\n"), "Expected one line");
  await assertRolledBack(t, directory, months, /The new version failed its health check\./);
  assert.equal(outcomesRecorded(directory, "rolled-back"), 1);
});

test("complete-update refuses, changing nothing, while the database records the held update as rolled back, and names roll-back-update to finish it", async (t) => {
  const { directory } = await rollBackInterruptedBeforeTheHoldWasRemoved(t);
  const before = contents(directory);

  const result = await complete(directory);

  assert.deepEqual(result, {
    status: 1,
    output: "This update was already rolled back. Finish it with roll-back-update, which removes the update hold. Nothing was changed.",
  });
  assert.deepEqual(contents(directory), before);
  assert.equal(outcomesRecorded(directory, "completed"), 0);
});
