// Scheduled backups: requests to the application's handler over a data directory that holds the recorded household,
// with the scheduler driven through the handler's options by an injected clock and timer. What an administrator can
// observe: the files in the backup destination, the Backups section of the administration page and the health reply.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, withDatabase, writeDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

const minute = 60_000;
const day = 24 * 60 * minute;

/**
 * The timer the scheduler runs on, which a test fires: each firing is the check the scheduler asked to run next,
 * awaited to its end.
 */
function scheduleTimer() {
  let pending: { check: () => Promise<void>; milliseconds: number } | undefined;
  let lastAsked: (() => Promise<void>) | undefined;
  return {
    timer(check: () => Promise<void>, milliseconds: number) {
      const asked = { check, milliseconds };
      pending = asked;
      lastAsked = check;
      return () => { if (pending === asked) pending = undefined; };
    },
    /** Whether the scheduler has a check waiting, and after how long. */
    get waiting() { return pending?.milliseconds; },
    /** The check the scheduler last asked to run, even when it has since stopped the timer. */
    get lastAsked() { return lastAsked; },
    /** Runs the check the scheduler is waiting to run, if any. */
    async fire() {
      const asked = pending;
      pending = undefined;
      if (asked) await asked.check();
    },
  };
}

/**
 * A data directory holding the recorded household, whose household timezone is America/Chicago, with the application
 * open on it, running on a clock and a schedule timer the test drives.
 */
async function scheduledHousehold(t: TestContext, startsAt: number, { timezone }: { timezone?: string } = {}) {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-1"));
  if (timezone) withDatabase(directory, (database) => database.prepare("UPDATE household SET timezone = ?").run(timezone));
  const clock = { at: startsAt };
  let schedule = scheduleTimer();
  const open = () => openAdministration({
    directory, origin, passwordCost: recordedPasswordCost, now: () => clock.at, backupScheduleTimer: schedule.timer,
  });
  let app = open();
  let closed = false;
  const close = () => {
    if (!closed) app.close();
    closed = true;
  };
  t.after(close);
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  const signIn = async () => {
    const cookie = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie, "Expected the recorded administrator to sign in");
    return cookie;
  };
  const destination = join(directory, "backups");
  return {
    directory, destination, clock, send, post, signIn,
    get schedule() { return schedule; },
    /** Sets up backups as the administrator does: asks for a recovery key and types it back. */
    async setUpBackups() {
      const admin = await signIn();
      const shown = await (await post("/admin/backups/recovery-key", {}, admin)).text();
      const recoveryKey = shown.match(/<code class="recovery-key">([^<]+)<\/code>/)?.[1];
      assert.ok(recoveryKey);
      assert.equal((await post("/admin/backups/recovery-key/confirm", { recoveryKey }, admin)).status, 303);
    },
    /** Asks for a backup now, as the administrator does from the Backups section. */
    async backUpNow() {
      assert.equal((await post("/admin/backups", {}, await signIn())).status, 303);
    },
    /** Moves the clock to a moment and lets the scheduler run the check it is waiting to run. */
    async at(moment: number) {
      clock.at = moment;
      await schedule.fire();
    },
    /** The files in the backup destination of the kind given, oldest first. */
    archives(kind: "scheduled" | "on-demand" = "scheduled") {
      return existsSync(destination) ? readdirSync(destination).filter((file) => file.startsWith(`openskyframe-${kind}-`)).sort() : [];
    },
    /** The Backups section of the administration page. */
    async backupsSection() {
      const page = await (await send("/admin", await signIn())).text();
      const section = page.match(/<h2>Backups<\/h2>([\s\S]*?)(?:<h2>|<p>OpenSkyframe version)/)?.[1];
      assert.ok(section, "Expected a Backups section on the administration page");
      return section;
    },
    async health() {
      return await (await send("/health")).json() as { status: string; backups: string };
    },
    /** Stops the application, which is opened again, on a fresh schedule timer, by `restart`. */
    close,
    restart() {
      close();
      schedule = scheduleTimer();
      app = open();
      closed = false;
    },
  };
}

/** A moment by the clock of America/Chicago in winter, UTC-6. */
const chicago = (date: string, time: string) => Date.parse(`${date}T${time}-06:00`);

test("when the clock passes 03:00 household time, one scheduled archive is written, and none again that household date", async (t) => {
  const household = await scheduledHousehold(t, chicago("2027-02-01", "12:00"));
  await household.setUpBackups();
  // The first check after setup finds the most recent due moment, this morning's, without a scheduled backup.
  await household.at(chicago("2027-02-01", "12:01"));
  assert.equal(household.archives().length, 1);

  for (let moment = chicago("2027-02-01", "12:02"); moment < chicago("2027-02-02", "03:00"); moment += 30 * minute) {
    await household.at(moment);
  }
  await household.at(chicago("2027-02-02", "02:59"));
  assert.equal(household.archives().length, 1);
  await household.at(chicago("2027-02-02", "03:00"));
  assert.equal(household.archives().length, 2);
  assert.match(household.archives()[1], /^openskyframe-scheduled-2027-02-02T09-00-00\.000Z\.sqlite3\.gz\.age$/);
  for (let moment = chicago("2027-02-02", "03:01"); moment < chicago("2027-02-03", "03:00"); moment += 17 * minute) {
    await household.at(moment);
  }
  assert.equal(household.archives().length, 2);
  assert.equal(household.schedule.waiting, minute);
});

test("in a household timezone whose clock skips 03:00 on a date, one scheduled archive is written that date, at the first moment after the skipped hour", async (t) => {
  // In Europe/Helsinki the clock goes from 03:00 straight to 04:00 on March 28, 2027, at 01:00 UTC.
  const household = await scheduledHousehold(t, Date.parse("2027-03-27T12:00:00+02:00"), { timezone: "Europe/Helsinki" });
  await household.setUpBackups();
  await household.at(Date.parse("2027-03-27T12:01:00+02:00"));
  assert.equal(household.archives().length, 1);

  for (let moment = Date.parse("2027-03-27T12:10:00+02:00"); moment < Date.parse("2027-03-29T02:00:00+03:00"); moment += 10 * minute) {
    await household.at(moment);
  }

  assert.deepEqual(household.archives().slice(1), ["openskyframe-scheduled-2027-03-28T01-00-00.000Z.sqlite3.gz.age"]);
});

/** The calendar date the given number of days after February 1, 2027. */
const february = (days: number) => new Date(Date.UTC(2027, 1, 1) + days * day).toISOString().slice(0, 10);

/** Sets up backups on February 1, 2027 at noon, and lets the first check write that date's scheduled archive. */
async function backedUpHousehold(t: TestContext) {
  const household = await scheduledHousehold(t, chicago(february(0), "12:00"));
  await household.setUpBackups();
  await household.at(chicago(february(0), "12:01"));
  assert.equal(household.archives().length, 1);
  return household;
}

/** Lets the scheduler check at a moment while the backup destination cannot be written to, which fails its run. */
async function failedRunAt(household: Awaited<ReturnType<typeof scheduledHousehold>>, moment: number) {
  chmodSync(household.destination, 0o500);
  try {
    await household.at(moment);
  } finally {
    chmodSync(household.destination, 0o700);
  }
}

test("after eight scheduled backups on eight dates the destination holds the seven most recent, and the oldest was removed only after the eighth succeeded", async (t) => {
  const household = await backedUpHousehold(t);
  for (let date = 1; date <= 6; date++) await household.at(chicago(february(date), "03:00"));
  const seven = household.archives();
  assert.equal(seven.length, 7);

  await household.at(chicago(february(7), "02:59"));
  assert.deepEqual(household.archives(), seven);
  await household.at(chicago(february(7), "03:00"));

  const kept = household.archives();
  assert.equal(kept.length, 7);
  assert.deepEqual(kept.slice(0, 6), seven.slice(1));
  assert.match(kept[6], /^openskyframe-scheduled-2027-02-08T09-00-00\.000Z/);
  assert.ok(!kept.includes(seven[0]));
});

test("an on-demand archive is still present after seven later scheduled backups, and after a fourth on-demand backup the oldest on-demand one is removed when the next scheduled backup succeeds", async (t) => {
  const household = await scheduledHousehold(t, chicago(february(0), "12:00"));
  await household.setUpBackups();
  await household.backUpNow();
  const [first] = household.archives("on-demand");
  for (let date = 1; date <= 8; date++) await household.at(chicago(february(date), "03:00"));
  assert.equal(household.archives().length, 7);
  assert.deepEqual(household.archives("on-demand"), [first]);

  for (const time of ["12:00", "12:01", "12:02"]) {
    household.clock.at = chicago(february(8), time);
    await household.backUpNow();
  }
  await household.at(chicago(february(9), "03:00"));

  const onDemand = household.archives("on-demand");
  assert.equal(onDemand.length, 3);
  assert.ok(!onDemand.includes(first));
  assert.equal(household.archives().length, 7);
});

test("a failed scheduled run leaves every earlier archive in place and removes nothing; administration shows its reason and the time of the last successful backup, and the health reply says backups are failing while its status stays working", async (t) => {
  const household = await backedUpHousehold(t);
  for (let date = 1; date <= 6; date++) await household.at(chicago(february(date), "03:00"));
  // Four on-demand archives, one more than retention keeps once a scheduled backup succeeds.
  for (const time of ["12:00", "12:01", "12:02", "12:03"]) {
    household.clock.at = chicago(february(6), time);
    await household.backUpNow();
  }
  const seven = household.archives();
  const onDemand = household.archives("on-demand");
  assert.equal(onDemand.length, 4);
  const lastSucceeded = new Date(chicago(february(6), "12:03")).toISOString();

  await failedRunAt(household, chicago(february(7), "03:00"));

  assert.deepEqual(household.archives(), seven);
  assert.deepEqual(household.archives("on-demand"), onDemand);
  const section = await household.backupsSection();
  assert.match(section, /<p class="error" role="alert">The last backup, at <time datetime="2027-02-08T09:00:00.000Z">[^<]+<\/time>, failed\. The backup destination cannot be written to, or is full\.<\/p>/);
  assert.match(section, new RegExp(`The last successful backup was written at <time datetime="${lastSucceeded.replaceAll(".", "\\.")}">`));
  const { status, backups } = await household.health();
  assert.deepEqual({ status, backups }, { status: "working", backups: "failing" });
});

test("fifteen minutes after a failed scheduled run the scheduler tries again, and once that run succeeds the notice is gone and the health reply says backups are working", async (t) => {
  const household = await backedUpHousehold(t);
  await failedRunAt(household, chicago(february(1), "03:00"));
  assert.equal(household.archives().length, 1);

  for (let time = 1; time < 15; time++) await household.at(chicago(february(1), `03:${String(time).padStart(2, "0")}`));
  assert.equal(household.archives().length, 1);
  assert.equal((await household.health()).backups, "failing");
  await household.at(chicago(february(1), "03:15"));

  assert.equal(household.archives().length, 2);
  assert.match(household.archives()[1], /^openskyframe-scheduled-2027-02-02T09-15-00\.000Z/);
  assert.doesNotMatch(await household.backupsSection(), /role="alert"/);
  const { status, backups } = await household.health();
  assert.deepEqual({ status, backups }, { status: "working", backups: "working" });
});

test("run records older than ninety days are pruned after a scheduled run, except those of archives retention keeps, which stay listed", async (t) => {
  const household = await backedUpHousehold(t);
  await failedRunAt(household, chicago(february(1), "03:00"));
  await household.at(chicago(february(1), "03:15"));
  const kept = household.archives();
  assert.equal(kept.length, 2);

  await household.at(chicago(february(100), "12:00"));
  household.close();

  const runs = withDatabase(household.directory, (database) => database.prepare("SELECT kind, outcome, archive_name FROM backup_runs ORDER BY id").all()
    .map((row) => ({ ...row })));
  assert.deepEqual(runs, [...kept, household.archives()[2]].map((name) => ({ kind: "scheduled", outcome: "succeeded", archive_name: name })));
  household.restart();
  const listed = Array.from((await household.backupsSection()).matchAll(/<span class="archive-name">([^<]+)<\/span>/g), ([, name]) => name);
  assert.deepEqual(listed.sort(), household.archives());
});

test("an application opened after its clock skipped three due moments writes exactly one scheduled archive at start", async (t) => {
  const household = await backedUpHousehold(t);
  household.close();
  household.clock.at = chicago(february(3), "12:00");

  household.restart();
  assert.equal(household.schedule.waiting, 0);
  await household.schedule.fire();

  assert.equal(household.archives().length, 2);
  assert.match(household.archives()[1], /^openskyframe-scheduled-2027-02-04T18-00-00\.000Z/);
  for (let moment = chicago(february(3), "12:01"); moment < chicago(february(4), "03:00"); moment += 45 * minute) await household.at(moment);
  assert.equal(household.archives().length, 2);
});

test("an application opened when the most recent due moment already has a successful scheduled backup writes none at start", async (t) => {
  const household = await backedUpHousehold(t);
  household.close();
  household.clock.at = chicago(february(1), "02:59");

  household.restart();
  assert.equal(household.schedule.waiting, 0);
  await household.schedule.fire();

  assert.equal(household.archives().length, 1);
});

test("with backups not set up, no scheduled run is attempted, and administration and the health reply say backups are not set up", async (t) => {
  const household = await scheduledHousehold(t, chicago(february(0), "12:00"));

  await household.schedule.fire();
  for (let moment = chicago(february(0), "12:01"); moment <= chicago(february(2), "04:00"); moment += 20 * minute) await household.at(moment);

  assert.ok(!existsSync(household.destination));
  const section = await household.backupsSection();
  assert.match(section, /Backups are not set up/);
  assert.doesNotMatch(section, /role="alert"/);
  assert.equal((await household.health()).backups, "not-set-up");
});

test("a file in the backup destination that the server did not record writing is never removed by retention", async (t) => {
  const household = await scheduledHousehold(t, chicago(february(0), "12:00"));
  mkdirSync(household.destination, { mode: 0o700 });
  const foreign = ["openskyframe-scheduled-2020-01-01T09-00-00.000Z.sqlite3.gz.age", "openskyframe-on-demand-2020-01-01T09-00-00.000Z.sqlite3.gz.age", "notes.txt"];
  for (const file of foreign) writeFileSync(join(household.destination, file), "not written by the server");
  await household.setUpBackups();
  for (const time of ["12:00", "12:01", "12:02", "12:03"]) {
    household.clock.at = chicago(february(0), time);
    await household.backUpNow();
  }

  for (let date = 0; date <= 9; date++) await household.at(chicago(february(date), "12:00"));

  const files = readdirSync(household.destination);
  for (const file of foreign) assert.ok(files.includes(file), file);
  assert.equal(household.archives().filter((file) => !foreign.includes(file)).length, 7);
  assert.equal(household.archives("on-demand").filter((file) => !foreign.includes(file)).length, 3);
});

test("closing the application stops the scheduler: no archive is written after close", async (t) => {
  const household = await backedUpHousehold(t);
  const check = household.schedule.lastAsked;
  assert.ok(check);

  household.close();
  household.clock.at = chicago(february(5), "12:00");
  await check();

  assert.equal(household.schedule.waiting, undefined);
  assert.equal(household.archives().length, 1);
});

test("no scheduled backup runs while writes are paused for an update, and none is recorded; once the update hold is removed the next check writes it", async (t) => {
  const household = await backedUpHousehold(t);
  const hold = join(household.directory, "update-hold.json");
  writeFileSync(hold, JSON.stringify({ version: "0.1.0", schemaVersion: 3, heldAt: chicago(february(0), "13:00") }), { mode: 0o600 });

  for (let moment = chicago(february(1), "02:00"); moment <= chicago(february(1), "05:00"); moment += 15 * minute) await household.at(moment);

  assert.equal(household.archives().length, 1);
  assert.equal((await household.health()).backups, "working");
  assert.doesNotMatch(await household.backupsSection(), /role="alert"/);
  rmSync(hold);
  await household.at(chicago(february(1), "05:01"));
  assert.equal(household.archives().length, 2);
});
