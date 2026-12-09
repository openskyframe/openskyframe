// A household whose scheduled backups a test drives: requests to the application's handler over a data directory that
// holds the recorded household, with the scheduler run through the handler's options by an injected clock and timer.
import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, withDatabase, writeDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

export const minute = 60_000;
export const day = 24 * 60 * minute;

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

/** The archives of the kind given in a directory, oldest first. */
export function archivesIn(directory: string, kind: "scheduled" | "on-demand" = "scheduled") {
  return existsSync(directory) ? readdirSync(directory).filter((file) => file.startsWith(`openskyframe-${kind}-`)).sort() : [];
}

/**
 * A data directory holding the recorded household, whose household timezone is America/Chicago, with the application
 * open on it, running on a clock and a schedule timer the test drives. `backupDestination` is the configured backup
 * destination, as the deployment sets it; `configureDestination` changes it for the next `restart`.
 */
export async function scheduledHousehold(t: TestContext, startsAt: number, { timezone, backupDestination }: { timezone?: string; backupDestination?: string } = {}) {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-1"));
  if (timezone) withDatabase(directory, (database) => database.prepare("UPDATE household SET timezone = ?").run(timezone));
  const clock = { at: startsAt };
  let schedule = scheduleTimer();
  let configured = backupDestination;
  const open = () => openAdministration({
    directory, origin, passwordCost: recordedPasswordCost, now: () => clock.at, backupScheduleTimer: schedule.timer,
    backupDestination: configured,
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
  return {
    directory, clock, send, post, signIn,
    /** The backup destination: the configured one, or the default inside the data directory. */
    get destination() { return configured ?? join(directory, "backups"); },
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
      return archivesIn(this.destination, kind);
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
    /** Sets the configured backup destination, as the deployment does, for the application `restart` opens. */
    configureDestination(path: string | undefined) {
      configured = path;
    },
  };
}

/** A moment by the clock of America/Chicago in winter, UTC-6. */
export const chicago = (date: string, time: string) => Date.parse(`${date}T${time}-06:00`);

/** The calendar date the given number of days after February 1, 2027. */
export const february = (days: number) => new Date(Date.UTC(2027, 1, 1) + days * day).toISOString().slice(0, 10);

/** Sets up backups on February 1, 2027 at noon, and lets the first check write that date's scheduled archive. */
export async function backedUpHousehold(t: TestContext) {
  const household = await scheduledHousehold(t, chicago(february(0), "12:00"));
  await household.setUpBackups();
  await household.at(chicago(february(0), "12:01"));
  assert.equal(household.archives().length, 1);
  return household;
}

/** Lets the scheduler check at a moment while the backup destination cannot be written to, which fails its run. */
export async function failedRunAt(household: Awaited<ReturnType<typeof scheduledHousehold>>, moment: number) {
  chmodSync(household.destination, 0o500);
  try {
    await household.at(moment);
  } finally {
    chmodSync(household.destination, 0o700);
  }
}
