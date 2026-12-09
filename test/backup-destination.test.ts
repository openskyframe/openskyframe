// The backup destination: the default one inside the data directory, and a configured one on a mounted drive or share,
// which the administrator confirms once and which a backup then waits for while it is not mounted. Requests to the
// application's handler, with the scheduler driven by an injected clock and timer, and the prepare-update command; what
// an administrator can observe: the files in each destination and the Backups section of the administration page.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { destinationMarkerFile } from "../src/backup-destination.ts";
import { runCommand } from "../src/command.ts";
import { privateDataDirectory, withDatabase } from "./recorded-household.ts";
import { archivesIn, chicago, february, scheduledHousehold } from "./scheduled-household.ts";

const useDestination = "/admin/backups/destination";

/** A directory standing in for a mounted drive or share: the configured backup destination. */
function mountedDrive(t: TestContext) {
  return join(privateDataDirectory(t), "drive");
}

/** A household whose deployment configures a backup destination, mounted, with backups set up and not yet confirmed. */
async function configuredHousehold(t: TestContext) {
  const drive = mountedDrive(t);
  mkdirSync(drive);
  const household = await scheduledHousehold(t, chicago(february(0), "12:00"), { backupDestination: drive });
  await household.setUpBackups();
  return { household, drive };
}

/** Confirms the configured destination as the administrator does, with "Use this destination". */
async function confirmDestination(household: Awaited<ReturnType<typeof scheduledHousehold>>) {
  const response = await household.post(useDestination, {}, await household.signIn());
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/admin?backups=destination-confirmed");
}

/** The failure reasons of the backup runs recorded, oldest first. */
function failureReasons(household: Awaited<ReturnType<typeof scheduledHousehold>>) {
  household.close();
  const reasons = withDatabase(household.directory, (database) => database.prepare("SELECT failure_reason FROM backup_runs ORDER BY id").all())
    .map((row) => row.failure_reason);
  household.restart();
  return reasons;
}

test("with no destination configured, archives go to the backups directory inside the data directory, no confirmation is asked for, and the Backups section says the archives are on the same disk as the household data", async (t) => {
  const household = await scheduledHousehold(t, chicago(february(0), "12:00"));
  await household.setUpBackups();

  await household.backUpNow();

  assert.equal(archivesIn(join(household.directory, "backups"), "on-demand").length, 1);
  assert.ok(!existsSync(join(household.directory, "backups", destinationMarkerFile)));
  const section = await household.backupsSection();
  assert.match(section, new RegExp(`Backups are written to <code>${join(household.directory, "backups")}</code>`));
  assert.match(section, /The backup archives are on the same disk as the household data/);
  assert.doesNotMatch(section, /Use this destination/);
  const refused = await household.post(useDestination, {}, await household.signIn());
  assert.equal(refused.status, 409);
  assert.ok(!existsSync(join(household.directory, "backups", destinationMarkerFile)));
});

test("with a destination configured and not yet confirmed, a backup fails with the not confirmed reason, writes nothing there, and administration offers Use this destination", async (t) => {
  const { household, drive } = await configuredHousehold(t);

  const response = await household.post("/admin/backups", {}, await household.signIn());

  assert.equal(response.status, 500);
  assert.deepEqual(readdirSync(drive), []);
  assert.ok(!existsSync(join(household.directory, "backups")));
  const section = await household.backupsSection();
  assert.match(section, /failed\. The backup destination has not been confirmed\./);
  assert.match(section, new RegExp(`<code>${drive}</code>`));
  assert.match(section, new RegExp(`<form method="post" action="${useDestination}">\\s*<button type="submit">Use this destination</button>`));
  assert.doesNotMatch(section, /same disk as the household data/);
});

test("after Use this destination, the destination holds the marker, the Backups section says it is available, and the next backup writes its archive there", async (t) => {
  const { household, drive } = await configuredHousehold(t);

  await confirmDestination(household);
  assert.deepEqual(readdirSync(drive), [destinationMarkerFile]);
  assert.match(await household.backupsSection(), new RegExp(`Backups are written to <code>${drive}</code>, which is available\\.`));
  await household.backUpNow();

  assert.equal(archivesIn(drive, "on-demand").length, 1);
  assert.ok(!existsSync(join(household.directory, "backups")));
  const section = await household.backupsSection();
  assert.doesNotMatch(section, /Use this destination/);
  assert.match(section, /<span class="archive-name">openskyframe-on-demand-/);
});

test("with the marker absent again a scheduled backup fails as destination unavailable and the empty directory stays empty; administration says so with the last successful backup's time; when the marked directory returns the next 15-minute retry writes there", async (t) => {
  const { household, drive } = await configuredHousehold(t);
  await confirmDestination(household);
  await household.at(chicago(february(0), "12:01"));
  const [first] = archivesIn(drive);
  assert.ok(first);

  // The drive is unmounted: the mount point is an empty directory.
  renameSync(drive, drive + "-unmounted");
  mkdirSync(drive);
  await household.at(chicago(february(1), "03:00"));

  assert.deepEqual(readdirSync(drive), []);
  assert.deepEqual(failureReasons(household), [null, "destination-unavailable"]);
  const section = await household.backupsSection();
  assert.match(section, /failed\. The backup destination is not available\./);
  assert.match(section, new RegExp(`The backup destination <code>${drive}</code> is not available`));
  assert.match(section, /The last successful backup was written at <time datetime="2027-02-01T18:01:00\.000Z">/);

  for (let time = 1; time < 15; time++) await household.at(chicago(february(1), `03:${String(time).padStart(2, "0")}`));
  // The drive is mounted again, with nothing done in administration.
  rmdirSync(drive);
  renameSync(drive + "-unmounted", drive);
  await household.at(chicago(february(1), "03:15"));

  assert.deepEqual(archivesIn(drive), [first, "openskyframe-scheduled-2027-02-02T09-15-00.000Z.sqlite3.gz.age"]);
  assert.match(await household.backupsSection(), /which is available\./);
});

test("a destination that exists and is marked but cannot be written fails with the not writable or full reason", async (t) => {
  const { household, drive } = await configuredHousehold(t);
  await confirmDestination(household);
  chmodSync(drive, 0o500);
  let response;
  try {
    response = await household.post("/admin/backups", {}, await household.signIn());
  } finally {
    chmodSync(drive, 0o700);
  }

  assert.equal(response.status, 500);
  assert.deepEqual(readdirSync(drive), [destinationMarkerFile]);
  assert.match(await household.backupsSection(), /failed\. The backup destination cannot be written to, or is full\./);
});

test("after the configured destination changes, archives in the old one are untouched, and retention removes files in the new one only", async (t) => {
  const household = await scheduledHousehold(t, chicago(february(0), "12:00"));
  await household.setUpBackups();
  for (let date = 0; date <= 6; date++) await household.at(chicago(february(date), date === 0 ? "12:01" : "03:00"));
  const old = household.destination;
  const kept = archivesIn(old);
  assert.equal(kept.length, 7);

  const drive = mountedDrive(t);
  mkdirSync(drive);
  household.configureDestination(drive);
  household.restart();
  await confirmDestination(household);
  for (let date = 7; date <= 14; date++) await household.at(chicago(february(date), "03:00"));

  assert.deepEqual(archivesIn(old), kept);
  const written = archivesIn(drive);
  assert.equal(written.length, 7);
  assert.match(written[0], /^openskyframe-scheduled-2027-02-09T09-00-00\.000Z/);
  // The archive listing and the recovery key check work on the current destination.
  const section = await household.backupsSection();
  assert.doesNotMatch(section, new RegExp(kept[0].replaceAll(".", "\\.")));
  assert.match(section, new RegExp(written[6].replaceAll(".", "\\.")));
});

test("Use this destination is refused without an administrator session, refused for a destination that does not exist, and writes nothing", async (t) => {
  const { household, drive } = await configuredHousehold(t);

  for (const cookie of ["", "__Host-openskyframe-admin=forged"]) {
    assert.equal((await household.post(useDestination, {}, cookie)).status, 403);
  }
  assert.deepEqual(readdirSync(drive), []);

  rmdirSync(drive);
  const missing = await household.post(useDestination, {}, await household.signIn());
  assert.equal(missing.status, 409);
  assert.match(await missing.text(), /does not exist/);
  assert.ok(!existsSync(drive));
});

test("prepare-update writes the pre-update backup to the configured destination once it is confirmed, and fails with its reason while it is unavailable", async (t) => {
  const { household, drive } = await configuredHousehold(t);
  await confirmDestination(household);
  household.close();
  const environment = { OPENSKYFRAME_DATA_DIR: household.directory, OPENSKYFRAME_BACKUP_DESTINATION: drive };

  renameSync(drive, drive + "-unmounted");
  mkdirSync(drive);
  const unavailable = await runCommand(["prepare-update"], { environment });
  assert.equal(unavailable.status, 1);
  assert.match(unavailable.output, /The backup destination is not available\./);
  assert.deepEqual(readdirSync(drive), []);

  rmdirSync(drive);
  renameSync(drive + "-unmounted", drive);
  const prepared = await runCommand(["prepare-update"], { environment });
  assert.equal(prepared.status, 0, prepared.output);
  assert.equal(readdirSync(drive).filter((file) => file.startsWith("openskyframe-pre-update-")).length, 1);
  assert.ok(!existsSync(join(household.directory, "backups")));
});
