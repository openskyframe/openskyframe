// The operational log: one line on standard output for each start, stop, migration, backup run, recovery key check,
// backup destination confirmation and update step, written through one function that takes named fields. Requests to
// the application's handler and runs of the command-line entry point, with the lines captured by the test.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { openAdministration } from "../src/administration.ts";
import { runCommand } from "../src/command.ts";
import { householdMigrations, type Migration } from "../src/household-migrations.ts";
import { nodeVersionRefusal } from "../src/node-runtime.ts";
import { operationalLog } from "../src/operational-log.ts";
import { keptSetupCode } from "../src/setup-code.ts";
import { recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, withDatabase, writeDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";
import { serverCertificates } from "./update-household.ts";

type Options = Partial<Parameters<typeof openAdministration>[0]>;

/** Lines written to the operational log, captured as the service manager would collect them. */
function capturedLog() {
  const lines: string[] = [];
  return { lines, log: operationalLog((line) => lines.push(line)) };
}

/** A data directory holding the recorded household at schema version 1. */
function recordedDirectory(t: TestContext) {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-1"));
  return directory;
}

/** The household in a data directory, the recorded one unless given, opened with its log captured and its administrator signed in. */
async function loggedHousehold(t: TestContext, options: Options = {}, directory = recordedDirectory(t)) {
  const { lines, log } = capturedLog();
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost, log, ...options });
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
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin, "Expected the recorded administrator to sign in");
  return { directory, lines, send, post, admin, close };
}

type Household = Awaited<ReturnType<typeof loggedHousehold>>;

async function setUpBackups(household: Household) {
  const shown = await (await household.post("/admin/backups/recovery-key", {}, household.admin)).text();
  const recoveryKey = shown.match(/<code class="recovery-key">([^<]+)<\/code>/)?.[1];
  assert.ok(recoveryKey, "Expected a recovery key to be shown");
  assert.equal((await household.post("/admin/backups/recovery-key/confirm", { recoveryKey }, household.admin)).status, 303);
  return recoveryKey;
}

/** The lines of one step, each without its leading time. */
function linesOf(lines: readonly string[], step: string) {
  return lines.map((line) => line.replace(/^\S+ /, "")).filter((line) => line.startsWith(`step=${step} `));
}

test("each line starts with the time it was written, in UTC, and then names its step and outcome as named fields", async (t) => {
  const household = await loggedHousehold(t);
  await setUpBackups(household);

  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);

  const line = household.lines.find((written) => written.includes(" step=backup "));
  assert.match(line ?? "", /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z step=backup outcome=succeeded kind=on-demand$/);
});

test("a backup run writes one line naming the step, its kind and its outcome, and a failed run the reason from the fixed list", async (t) => {
  const household = await loggedHousehold(t);

  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 409);
  await setUpBackups(household);
  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);

  assert.deepEqual(linesOf(household.lines, "backup"), [
    "step=backup outcome=failed kind=on-demand reason=not-set-up",
    "step=backup outcome=succeeded kind=on-demand",
  ]);
});

test("a recovery key check writes one line with its outcome and nothing of the key, and so does text that is not a recovery key", async (t) => {
  const household = await loggedHousehold(t);
  const recoveryKey = await setUpBackups(household);
  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 303);
  const notAKey = "MARKER-NOT-A-RECOVERY-KEY-5d1e";

  assert.equal((await household.post("/admin/backups/recovery-key/check", { recoveryKey }, household.admin)).status, 200);
  assert.equal((await household.post("/admin/backups/recovery-key/check", { recoveryKey: notAKey }, household.admin)).status, 400);

  assert.deepEqual(linesOf(household.lines, "recovery-key-check"), [
    "step=recovery-key-check outcome=opens-newest-archive",
    "step=recovery-key-check outcome=not-a-recovery-key",
  ]);
  for (const line of household.lines) {
    assert.ok(!line.includes(recoveryKey) && !line.includes(notAKey) && !/AGE-SECRET-KEY/i.test(line), line);
  }
});

test("confirming the configured backup destination writes a line, a missing destination the reason, and a backup to a confirmed destination whose marker is gone that it is unavailable, with no path in any line", async (t) => {
  const mounted = join(privateDataDirectory(t), "MARKER-MOUNT-POINT-77ab");
  const household = await loggedHousehold(t, { backupDestination: mounted });
  await setUpBackups(household);

  assert.equal((await household.post("/admin/backups/destination", {}, household.admin)).status, 409);
  mkdirSync(mounted);
  assert.equal((await household.post("/admin/backups/destination", {}, household.admin)).status, 303);
  rmSync(join(mounted, ".openskyframe-backup-destination"));
  assert.equal((await household.post("/admin/backups", {}, household.admin)).status, 500);

  assert.deepEqual(linesOf(household.lines, "destination-confirmation"), [
    "step=destination-confirmation outcome=not-confirmed reason=destination-missing",
    "step=destination-confirmation outcome=confirmed",
  ]);
  assert.deepEqual(linesOf(household.lines, "backup"), ["step=backup outcome=failed kind=on-demand reason=destination-unavailable"]);
  for (const line of household.lines) assert.ok(!line.includes("MARKER-MOUNT-POINT"), line);
});

/** How the log shows a migration's name: as it is when it is one word, and quoted otherwise. */
const shownName = (name: string) => /^[A-Za-z0-9._:+/-]+$/.test(name) ? name : JSON.stringify(name);

test("a start writes each migration it applies with its number and name, then the version and the schema version, and a stop one line", async (t) => {
  const household = await loggedHousehold(t);
  household.close();

  assert.deepEqual(household.lines.map((line) => line.replace(/^\S+ /, "")), [
    ...householdMigrations.slice(1).map(({ number, name }) => `step=migration outcome=applied number=${number} name=${shownName(name)}`),
    `step=start outcome=started version=0.1.0-dev schemaVersion=${householdMigrations.length}`,
    "step=stop outcome=stopped",
  ]);
});

test("a migration that fails writes a line naming it, and the start it stops writes that it failed with a reason from the fixed list, and nothing of the error", (t) => {
  const directory = recordedDirectory(t);
  const failing: Migration = {
    number: householdMigrations.length + 1, name: "a migration that fails", change: () => { throw new Error("MARKER-MIGRATION-ERROR"); },
  };
  const { lines, log } = capturedLog();

  assert.throws(() => openAdministration({ directory, origin, migrations: [...householdMigrations, failing], log }));

  assert.deepEqual(lines.map((line) => line.replace(/^\S+ /, "")).slice(-2), [
    `step=migration outcome=failed number=${failing.number} name="a migration that fails"`,
    "step=start outcome=failed reason=household-database-not-opened",
  ]);
  for (const line of lines) assert.ok(!line.includes("MARKER"), line);
});

/**
 * The server started from its entry point on an unclaimed household, and stopped with SIGTERM as soon as it says on
 * standard output that it is available: what it wrote on each stream, the setup code it kept while it ran, and how its
 * process ended.
 */
async function serverStoppedOnceAvailable(t: TestContext) {
  const directory = privateDataDirectory(t);
  const { certPath, keyPath } = serverCertificates();
  const port = await new Promise<number>((resolve) => {
    const listener = createServer().listen(0, "127.0.0.1", () => {
      const address = listener.address();
      listener.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
  const server = spawn(process.execPath, [fileURLToPath(new URL("../src/server.ts", import.meta.url))], {
    env: {
      ...process.env, OPENSKYFRAME_DATA_DIR: directory, OPENSKYFRAME_HOST: "127.0.0.1", OPENSKYFRAME_PORT: String(port),
      OPENSKYFRAME_TLS_CERT: certPath, OPENSKYFRAME_TLS_KEY: keyPath,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => server.kill("SIGKILL"));
  let output = "";
  let errors = "";
  server.stderr.on("data", (chunk: Buffer) => { errors += chunk; });
  // Closed once the process has exited and both its streams have been read to the end.
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    server.on("close", (code, signal) => resolve({ code, signal }));
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout.on("data", (chunk: Buffer) => {
      output += chunk;
      if (/ is available at https:/.test(output)) resolve();
    });
    server.on("exit", () => reject(new Error(`The server stopped before it was available: ${errors}`)));
  });
  // The setup code the server keeps while it runs.
  const setupCode = keptSetupCode(directory);
  server.kill("SIGTERM");
  const ended = await exited;
  return { output, errors, port, setupCode, ...ended };
}

// The entry point checks the Node running it, which refuses to start the server outside the supported range: on such
// a Node, as in CI's job on the current Node release line, there is no server to start.
const skippedWhereNodeIsUnsupported = { skip: nodeVersionRefusal(process.versions.node) };

test("the server started from its entry point prints its version as its first line, before the household database is migrated, and again as it says where it is available", skippedWhereNodeIsUnsupported, async (t) => {
  const { output, port } = await serverStoppedOnceAvailable(t);
  const lines = output.split("\n");

  assert.equal(lines[0], "OpenSkyframe 0.1.0-dev is starting.");
  assert.match(lines[1] ?? "", /^\S+ step=migration outcome=applied number=1 /);
  assert.match(output, new RegExp(`^OpenSkyframe 0\\.1\\.0-dev is available at https://127\\.0\\.0\\.1:${port}/$`, "m"));
});

test("the server started from its entry point on an unclaimed household prints the one-time setup code on neither stream, and says which command shows it", skippedWhereNodeIsUnsupported, async (t) => {
  const { output, errors, setupCode } = await serverStoppedOnceAvailable(t);

  assert.ok(setupCode);
  assert.match(output, /step=start outcome=started /);
  assert.ok(!output.includes(setupCode), "The setup code is on standard output, with the operational log");
  assert.ok(!errors.includes(setupCode), "The setup code is on standard error");
  assert.match(output, /^The first administrator is not claimed yet\. Show the one-time setup code with: node src\/command\.ts setup-code$/m);
});

test("the server started from its entry point and sent SIGTERM as soon as it says it is available stops: it writes the stop line and exits zero", skippedWhereNodeIsUnsupported, async (t) => {
  const { output, code, signal } = await serverStoppedOnceAvailable(t);

  assert.deepEqual({ code, signal }, { code: 0, signal: null }, "Expected the server to stop, not to be ended by the signal");
  assert.match(output, /step=stop outcome=stopped/);
});

test("a start refused because another server holds the data directory writes that it failed, and why", async (t) => {
  const household = await loggedHousehold(t);
  const { lines, log } = capturedLog();

  assert.throws(() => openAdministration({ directory: household.directory, origin, log }));

  assert.deepEqual(lines.map((line) => line.replace(/^\S+ /, "")), ["step=start outcome=failed reason=another-server-running"]);
});

test("a check of the backup scheduler that fails unexpectedly writes a line with a reason from the fixed list, where it was silent before", async (t) => {
  const directory = recordedDirectory(t);
  // A household timezone no clock knows: the schedule cannot be read.
  withDatabase(directory, (database) => database.prepare("UPDATE household SET timezone = 'Nowhere/Unknown'").run());
  let check: (() => Promise<void>) | undefined;
  const household = await loggedHousehold(t, {
    backupScheduleTimer: (asked) => {
      check = asked;
      return () => {};
    },
  }, directory);
  await setUpBackups(household);

  assert.ok(check);
  await check();

  assert.deepEqual(linesOf(household.lines, "scheduled-backup-check"), ["step=scheduled-backup-check outcome=failed reason=schedule-not-read"]);
});

/** A stopped household with backups set up: opened once, which migrates it, and closed. */
async function stoppedHousehold(t: TestContext) {
  const household = await loggedHousehold(t);
  await setUpBackups(household);
  household.close();
  return household.directory;
}

/** Runs a command on a data directory with its log captured, and gives the lines without their times. */
async function loggedCommand(args: string[], directory: string, options: Partial<Parameters<typeof runCommand>[1]> = {}) {
  const { lines, log } = capturedLog();
  const result = await runCommand(args, { environment: { OPENSKYFRAME_DATA_DIR: directory }, log, ...options });
  return { ...result, lines: lines.map((line) => line.replace(/^\S+ /, "")) };
}

const at = `version=0.1.0-dev schemaVersion=${householdMigrations.length}`;

test("preparing and completing an update each write one line naming the step and outcome, and the pre-update backup its own", async (t) => {
  const directory = await stoppedHousehold(t);

  const prepared = await loggedCommand(["prepare-update"], directory);
  const completed = await loggedCommand(["complete-update"], directory);

  assert.equal(prepared.status, 0);
  assert.deepEqual(prepared.lines, ["step=backup outcome=succeeded kind=pre-update", `step=prepare-update outcome=prepared ${at}`]);
  assert.equal(completed.status, 0);
  assert.deepEqual(completed.lines, [`step=complete-update outcome=completed ${at}`]);
});

test("rolling back an update writes one line with the reason given, and the version and schema version put back", async (t) => {
  const directory = await stoppedHousehold(t);
  assert.equal((await loggedCommand(["prepare-update"], directory)).status, 0);

  const rolledBack = await loggedCommand(["roll-back-update", "--reason", "health-check-failed"], directory);

  assert.equal(rolledBack.status, 0);
  assert.deepEqual(rolledBack.lines, [`step=roll-back-update outcome=rolled-back reason=health-check-failed ${at}`]);
});

test("an update that is not started, and update commands that are refused, each write one line with the reason from the fixed list", async (t) => {
  const directory = await stoppedHousehold(t);

  const notStarted = await loggedCommand(["prepare-update"], directory, { freeSpace: () => 0 });
  const noUpdate = await loggedCommand(["complete-update"], directory);
  const nothingToRollBack = await loggedCommand(["roll-back-update", "--reason", "update-interrupted"], directory);

  assert.deepEqual(notStarted.lines, ["step=prepare-update outcome=not-started reason=not-enough-free-space"]);
  assert.deepEqual(noUpdate.lines, ["step=complete-update outcome=refused reason=no-update"]);
  assert.deepEqual(nothingToRollBack.lines, ["step=roll-back-update outcome=refused reason=no-update"]);
  for (const result of [notStarted, noUpdate, nothingToRollBack]) assert.equal(result.status, 1);
});

test("the update command writes a line for each part its caller tells it the result of, the lines of the steps it runs, and one when the update is finished", async (t) => {
  const directory = await stoppedHousehold(t);
  const to = ["update", "--to", "0.1.0-dev"];

  const asked = await loggedCommand(to, directory);
  const stopped = await loggedCommand([...to, "--part", "stop", "--result", "succeeded"], directory);
  const notInstalled = await loggedCommand([...to, "--part", "install", "--result", "failed"], directory);

  assert.equal(asked.status, 0);
  assert.deepEqual(asked.lines, []);
  assert.deepEqual(stopped.lines, [
    "step=update-part outcome=succeeded part=stop", "step=backup outcome=succeeded kind=pre-update", `step=prepare-update outcome=prepared ${at}`,
  ]);
  assert.equal(notInstalled.lines[0], "step=update-part outcome=failed part=install");
});
