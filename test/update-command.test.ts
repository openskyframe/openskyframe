// The update command, run against a data directory that holds the recorded household, with a stand-in install step
// in place of an installation path's. The stand-in records what it is asked to do and which version is installed at
// each moment, and the builds it can install stand in for the version being left and later ones, whose migration
// list has one more entry, which passes or fails. Each version's own command-line entry point is that build's: the
// command is run with that build's migrations and version, as an installation runs the installed version's command.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { applicationVersion } from "../src/application-version.ts";
import { runCommand, type CommandResult, type InstallStep } from "../src/command.ts";
import { householdMigrations, type Migration } from "../src/household-migrations.ts";
import { recordedWall } from "./recorded-household.ts";
import { password } from "./series-fixture.ts";
import {
  acceptsAnEvent, opened, served, serverCertificates, stoppedHousehold, updatesNotice, wallMonths, type Requests,
} from "./update-household.ts";

const previousVersion = applicationVersion;
const newVersion = "0.2.0-test";
const previousSchemaVersion = householdMigrations.length;
const newSchemaVersion = previousSchemaVersion + 1;

/** A build the stand-in can install: the version it reports and its migrations, or one that never answers. */
interface Build {
  version: string;
  migrations: readonly Migration[];
  answers?: false;
}

const laterMigration: Migration = {
  number: newSchemaVersion, name: "later build", change: (database) => database.exec("CREATE TABLE later_build (id INTEGER PRIMARY KEY) STRICT"),
};
const failingMigration: Migration = {
  number: newSchemaVersion, name: "failing build", change: (database) => {
    database.exec("CREATE TABLE failing_build (id INTEGER PRIMARY KEY) STRICT");
    throw new Error("The failing build's migration failed.");
  },
};

const previousBuild: Build = { version: previousVersion, migrations: householdMigrations };
const newBuild: Build = { version: newVersion, migrations: [...householdMigrations, laterMigration] };
const failingBuild: Build = { version: newVersion, migrations: [...householdMigrations, failingMigration] };
/** A build that reports another version than the one it was installed as. */
const unexpectedVersionBuild: Build = { version: "0.2.0-unexpected", migrations: [...householdMigrations, laterMigration] };
/** A build that takes connections and never answers them. */
const silentBuild: Build = { version: newVersion, migrations: [...householdMigrations, laterMigration], answers: false };

/** What the stand-in records: each part it is asked for and each step a command of the installed version runs. */
type Call = string;

interface StandInOptions {
  /** The build installed as the new version. */
  build?: Build;
  /** Versions the stand-in fails to install. */
  failsToInstall?: readonly string[];
  /** Versions the stand-in fails to start. */
  failsToStart?: readonly string[];
}

/** The steps a command of the installed version runs, named by the line it prints as each starts. */
const stepStarts: [RegExp, (line: string) => Call][] = [
  [/^Preparing the update with version /, () => "prepare"],
  [/^Completing the update with version /, () => "complete"],
  [/^Rolling back the update with version .*, giving the reason ([a-z-]+)\.$/, (line) => `roll back --reason ${line.match(/reason ([a-z-]+)\.$/)?.[1]}`],
];

/**
 * The stand-in install step, on the server's listener: it stops and starts a server on a port of this machine, and
 * checks health by running the health command against it. It records each call with the version installed then.
 */
function standIn(t: TestContext, directory: string, { build = newBuild, failsToInstall = [], failsToStart = [] }: StandInOptions = {}) {
  const builds: Record<string, Build> = { [previousVersion]: previousBuild, [newVersion]: build };
  let installed = previousVersion;
  let running: { requests?: Requests; environment: Record<string, string>; close(): Promise<void> } | undefined;
  const calls: { call: Call; installed: string }[] = [];
  const record = (call: Call) => calls.push({ call, installed });
  const outputs: CommandResult[] = [];

  const installStep: InstallStep = {
    async stop() {
      record("stop");
      await running?.close();
      running = undefined;
      return true;
    },
    async install(version) {
      record(`install ${version}`);
      if (failsToInstall.includes(version) || !builds[version]) return false;
      installed = version;
      return true;
    },
    async start() {
      record("start");
      if (failsToStart.includes(installed)) return false;
      const { version, migrations, answers } = builds[installed];
      if (answers === false) {
        running = await silentServer(t, directory);
        return true;
      }
      try {
        running = serving(await served(t, directory, { migrations, version }));
        return true;
      } catch {
        return false;
      }
    },
    async checkHealth({ version, schemaVersion }) {
      record(`check-health ${version} ${schemaVersion}`);
      if (!running) return false;
      const checked = await runCommand(
        ["health", "--expect-version", version, "--expect-schema-version", String(schemaVersion), "--wait", "1"],
        { environment: running.environment },
      );
      return checked.status === 0;
    },
    async command(args) {
      const { version, migrations } = builds[installed];
      const result = await runCommand(args, { environment: { OPENSKYFRAME_DATA_DIR: directory }, migrations, version });
      outputs.push(result);
      for (const line of result.output.split("\n")) {
        for (const [start, call] of stepStarts) if (start.test(line)) record(call(line));
      }
      return result;
    },
  };
  return {
    installStep, calls, outputs,
    get installed() { return installed; },
    get running() { return running?.requests; },
    /** Starts the installed version, as it was running before the update. */
    async startInstalled() {
      const { version, migrations } = builds[installed];
      running = serving(await served(t, directory, { migrations, version }));
    },
    async close() {
      await running?.close();
      running = undefined;
    },
  };
}

/** A running server as the stand-in keeps it: requests to it, the settings the health command reads, and its stop. */
function serving(server: Awaited<ReturnType<typeof served>>) {
  return { requests: server as Requests, environment: server.environment, close: server.close };
}

/** A server that takes connections on a port of this machine and never answers them. */
async function silentServer(t: TestContext, directory: string) {
  const connections = new Set<Socket>();
  const server: Server = createServer((socket) => {
    connections.add(socket);
    socket.on("close", () => connections.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let closed: Promise<void> | undefined;
  const close = () => closed ??= new Promise<void>((resolve) => {
    for (const socket of connections) socket.destroy();
    server.close(() => resolve());
  });
  t.after(close);
  const address = server.address();
  const port = typeof address === "object" && address ? String(address.port) : "";
  return {
    environment: {
      OPENSKYFRAME_DATA_DIR: directory, OPENSKYFRAME_HOST: "127.0.0.1", OPENSKYFRAME_PORT: port, OPENSKYFRAME_TLS_CERT: serverCertificates().certPath,
    },
    close,
  };
}

function update(installStep: InstallStep, to = newVersion) {
  return runCommand(["update", "--to", to], { installStep });
}

test("an update of a household to a build with one more migration makes, in this order and no others, the calls stop the server, prepare, install the new version, start the server, check health expecting the new version and its schema version, and complete, and exits zero", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const path = standIn(t, directory);
  await path.startInstalled();

  const result = await update(path.installStep);

  assert.equal(result.status, 0, result.output);
  assert.deepEqual(callsOf(path), [
    "stop", "prepare", `install ${newVersion}`, "start", `check-health ${newVersion} ${newSchemaVersion}`, "complete",
  ]);
});

const callsOf = (path: { calls: { call: Call }[] }) => path.calls.map(({ call }) => call);
const lastLine = (output: string) => output.split("\n").at(-1) ?? "";
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The Updates notice of the administration page of a build, read from its handler once the stand-in stopped it. */
async function noticeOf(t: TestContext, path: { close(): Promise<void> | void }, directory: string, build: Build) {
  await path.close();
  const household = opened(t, directory, { migrations: build.migrations, version: build.version });
  const notice = (await updatesNotice(household) ?? "").replace(/\s+/g, " ");
  household.close();
  return notice;
}

test("after that update the running application accepts an event without being restarted, administration shows the update as completed from the old version to the new, and a paired wall display is still paired", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const path = standIn(t, directory);
  const before = await servedBefore(path);

  assert.equal((await update(path.installStep)).status, 0);

  assert.ok(await acceptsAnEvent(path.running!), "Expected the running application to accept a new event");
  assert.equal((await wallMonths(path.running!))[0], before[0], "Expected the paired wall display to be served the month it was before the update");
  assert.match(await noticeOf(t, path, directory, newBuild), new RegExp(
    `An update from version ${escaped(previousVersion)} at schema version ${previousSchemaVersion} to version ${escaped(newVersion)} `
    + `at schema version ${newSchemaVersion} was completed`,
  ));
});

test("prepare and roll back are run with the version being left installed, and health and complete with the new version", async (t) => {
  const completing = await stoppedHousehold(t);
  const completed = standIn(t, completing.directory);
  await update(completed.installStep);
  const rollingBack = await stoppedHousehold(t);
  const rolledBack = standIn(t, rollingBack.directory, { build: unexpectedVersionBuild });
  await update(rolledBack.installStep);

  const installedAt = (path: ReturnType<typeof standIn>, call: RegExp) => path.calls.filter(({ call: made }) => call.test(made)).map(({ installed }) => installed);
  assert.deepEqual(installedAt(completed, /^prepare$/), [previousVersion]);
  assert.deepEqual(installedAt(completed, /^check-health /), [newVersion]);
  assert.deepEqual(installedAt(completed, /^complete$/), [newVersion]);
  assert.deepEqual(installedAt(rolledBack, /^prepare$/), [previousVersion]);
  assert.deepEqual(installedAt(rolledBack, /^check-health /), [newVersion]);
  assert.deepEqual(installedAt(rolledBack, /^roll back /), [previousVersion]);
});

test("with backups not set up, the command exits non-zero with a one-line reason, the stand-in was asked to install nothing, the existing version was started again, and administration there shows that an update was not started and why", async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });
  const path = standIn(t, directory);
  await path.startInstalled();

  const result = await update(path.installStep);

  assert.equal(result.status, 1);
  assert.equal(lastLine(result.output), `The update was not started. The pre-update backup failed. Backups are not set up. Version ${previousVersion} is running again.`);
  assert.deepEqual(callsOf(path), ["stop", "prepare", "start"]);
  assert.equal(path.installed, previousVersion);
  assert.equal((await (await path.running!.send("/health")).json()).version, previousVersion);
  assert.match(await noticeOf(t, path, directory, previousBuild), /An update from version .* was not started, at .*The pre-update backup failed\. Backups are not set up\./);
});

/** What the paired wall display is served before the update, by the version being left, running as the update finds it. */
async function servedBefore(path: ReturnType<typeof standIn>) {
  await path.startInstalled();
  return wallMonths(path.running!);
}

/**
 * What a rollback through the update command leaves: the previous version running, serving every event it served
 * before the update, accepting writes, and administration showing the update as rolled back with the reason.
 */
async function assertRolledBack(t: TestContext, path: ReturnType<typeof standIn>, directory: string, before: string[], reason: string) {
  assert.equal(path.installed, previousVersion);
  const household = path.running;
  assert.ok(household, "Expected the previous version to be running");
  assert.deepEqual(await wallMonths(household), before, "Expected the paired wall display to be served what it was before the update");
  assert.equal((await (await household.send("/health")).json()).writes, "accepted");
  assert.ok(await acceptsAnEvent(household), "Expected the previous version to accept a new event");
  const notice = await noticeOf(t, path, directory, previousBuild);
  assert.match(notice, new RegExp(`An update from version ${escaped(previousVersion)} at schema version ${previousSchemaVersion} was rolled back`));
  assert.ok(notice.includes(reason), `Expected the reason ${reason} in ${notice}`);
}

const reasons = {
  "new-version-not-installed": "The new version could not be installed.",
  "new-version-did-not-start": "The new version did not start, or one of its migrations failed.",
  "health-check-failed": "The new version failed its health check.",
};

/** The roll-back branches the stand-in can be taken down, and the calls each makes. */
const rollbacks: { name: string; options: StandInOptions; reason: keyof typeof reasons; calls: Call[] }[] = [
  {
    name: "a build whose injected migration fails", options: { build: failingBuild }, reason: "new-version-did-not-start",
    calls: ["stop", "prepare", `install ${newVersion}`, "start", "stop", `install ${previousVersion}`, "roll back --reason new-version-did-not-start", "start"],
  },
  {
    name: "a build whose health command fails on an unexpected version", options: { build: unexpectedVersionBuild }, reason: "health-check-failed",
    calls: [
      "stop", "prepare", `install ${newVersion}`, "start", `check-health ${newVersion} ${newSchemaVersion}`,
      "stop", `install ${previousVersion}`, "roll back --reason health-check-failed", "start",
    ],
  },
  {
    name: "a build that does not answer within the health command's limit", options: { build: silentBuild }, reason: "health-check-failed",
    calls: [
      "stop", "prepare", `install ${newVersion}`, "start", `check-health ${newVersion} ${newSchemaVersion}`,
      "stop", `install ${previousVersion}`, "roll back --reason health-check-failed", "start",
    ],
  },
  {
    name: "a new version the stand-in fails to install", options: { failsToInstall: [newVersion] }, reason: "new-version-not-installed",
    calls: ["stop", "prepare", `install ${newVersion}`, "stop", `install ${previousVersion}`, "roll back --reason new-version-not-installed", "start"],
  },
];

for (const { name, options, reason, calls } of rollbacks) {
  test(`an update to ${name} rolls back: it stops the server, installs the previous version, rolls back with the reason ${reason} and starts the server, exits non-zero naming the reason, and the previous version serves every event that existed before the update, accepts writes, and shows in administration the update as rolled back with that reason`, async (t) => {
    const { directory } = await stoppedHousehold(t);
    const path = standIn(t, directory, options);
    const before = await servedBefore(path);

    const result = await update(path.installStep);

    assert.equal(result.status, 1);
    assert.equal(lastLine(result.output), `The update to version ${newVersion} was rolled back. ${reasons[reason]} Version ${previousVersion} is running again.`);
    assert.deepEqual(callsOf(path), calls);
    await assertRolledBack(t, path, directory, before, reasons[reason]);
  });
}

/** The files of a data directory and what each holds. */
function contents(directory: string) {
  return readdirSync(directory).sort().map((file) => {
    const path = join(directory, file);
    return [file, statSync(path).isFile() ? readFileSync(path).toString("base64") : "directory"];
  });
}

test("when the stand-in cannot install the previous version during a rollback, the command stops there, exits non-zero, and its one-line reason says the update hold is still in place and which command to run next", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const path = standIn(t, directory, { build: unexpectedVersionBuild, failsToInstall: [previousVersion] });

  const result = await update(path.installStep);

  assert.equal(result.status, 1);
  assert.deepEqual(callsOf(path).slice(-2), ["stop", `install ${previousVersion}`]);
  assert.equal(lastLine(result.output), `Version ${previousVersion} could not be installed again, so the update was not rolled back. The update hold is still `
    + `in place: run the update to version ${newVersion} again to go on with the roll back, or install version ${previousVersion}, run `
    + "roll-back-update --reason health-check-failed with it, and start the server.");
  assert.ok(existsSync(join(directory, "update-hold.json")));
});

test("when the stand-in cannot start the previous version after the rollback, the command stops there, exits non-zero, and its one-line reason says the update hold is removed and which command to run next", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const path = standIn(t, directory, { build: unexpectedVersionBuild, failsToStart: [previousVersion] });

  const result = await update(path.installStep);

  assert.equal(result.status, 1);
  assert.deepEqual(callsOf(path).slice(-3), [`install ${previousVersion}`, "roll back --reason health-check-failed", "start"]);
  assert.equal(lastLine(result.output), `The update to version ${newVersion} was rolled back, and version ${previousVersion} could not be started. `
    + `The update hold is removed: run the update to version ${newVersion} again to start it, or start the server.`);
  assert.ok(!existsSync(join(directory, "update-hold.json")));
});

/**
 * The stand-in's install step, with the update hold made unreadable once the new version has passed its health
 * check, so that completing the update fails, and the hold as it was before.
 */
function completingFails(path: ReturnType<typeof standIn>, directory: string) {
  let held: Buffer | undefined;
  const installStep: InstallStep = {
    ...path.installStep,
    async checkHealth(expected) {
      const passed = await path.installStep.checkHealth(expected);
      if (passed) {
        held = readFileSync(join(directory, "update-hold.json"));
        writeFileSync(join(directory, "update-hold.json"), "{");
      }
      return passed;
    },
  };
  return { installStep, putHoldBack: () => writeFileSync(join(directory, "update-hold.json"), held!) };
}

const completionFailed = `The update to version ${newVersion} could not be completed. The update hold is still in place: run the update to version `
  + `${newVersion} again to go on with it, or end it with complete-update or roll-back-update, then run the update to version ${newVersion} again `
  + "to finish.";

test("when completing fails after the health check passed, the command stops with one line naming both commands that end the update, exits non-zero, keeps where the update stands, and run again completes the update", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const path = standIn(t, directory);
  await path.startInstalled();
  const failing = completingFails(path, directory);

  const stopped = await update(failing.installStep);

  assert.equal(stopped.status, 1, stopped.output);
  assert.equal(lastLine(stopped.output), completionFailed);
  assert.ok(existsSync(join(directory, "update-progress.json")), "Expected where the update stands to be kept");
  assert.deepEqual(callsOf(path).slice(-2), [`check-health ${newVersion} ${newSchemaVersion}`, "complete"]);

  failing.putHoldBack();
  const resumed = await update(path.installStep);

  assert.equal(resumed.status, 0, resumed.output);
  assert.deepEqual(callsOf(path).slice(-2), ["complete", "complete"]);
  assert.equal(lastLine(resumed.output), `The update from version ${previousVersion} to version ${newVersion} is completed.`);
  assert.ok(!existsSync(join(directory, "update-progress.json")));
  assert.ok(!existsSync(join(directory, "update-hold.json")));
  assert.ok(await acceptsAnEvent(path.running!), "Expected the running application to accept a new event");
});

test("when completing failed and the update was then ended with complete-update by hand, the update run again finishes it, says it was ended outside the update command, and keeps nothing of where it stood", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const path = standIn(t, directory);
  await path.startInstalled();
  const failing = completingFails(path, directory);
  assert.equal(lastLine((await update(failing.installStep)).output), completionFailed);
  failing.putHoldBack();
  const completed = await runCommand(["complete-update"], { environment: { OPENSKYFRAME_DATA_DIR: directory }, migrations: newBuild.migrations, version: newVersion });
  assert.equal(completed.status, 0, completed.output);

  const finished = await update(path.installStep);

  assert.equal(finished.status, 1, finished.output);
  assert.equal(lastLine(finished.output), `No update hold is in place: the update to version ${newVersion} was ended outside the update command, `
    + "with complete-update or roll-back-update. The Updates section of administration says how it ended.");
  assert.ok(!existsSync(join(directory, "update-progress.json")));
  assert.equal(callsOf(path).filter((call) => call === "complete").length, 1);
});

test("run while the hold of an unfinished update is in place, the command changes nothing in the data directory, leaves the server started as it found it, and exits non-zero naming the two commands that end an unfinished update", async (t) => {
  const { directory } = await stoppedHousehold(t);
  assert.equal((await runCommand(["prepare-update"], { environment: { OPENSKYFRAME_DATA_DIR: directory } })).status, 0);
  const path = standIn(t, directory);
  await path.startInstalled();
  const before = contents(directory);

  const result = await update(path.installStep);

  assert.deepEqual(result, {
    status: 1,
    output: "An update is unfinished. End it with complete-update or roll-back-update before updating again. Nothing was changed.",
  });
  assert.deepEqual(callsOf(path), []);
  assert.deepEqual(contents(directory), before);
  assert.equal((await path.running!.send("/health")).status, 200, "Expected the server to be running still");
});

/**
 * A second stand-in install step, which runs the application's handler in this process in place of a server on a
 * listener, installs by choosing the build that handler is opened with, and checks health by asking the handler.
 */
function handlerStandIn(t: TestContext, directory: string, build: Build) {
  const builds: Record<string, Build> = { [previousVersion]: previousBuild, [newVersion]: build };
  let installed = previousVersion;
  let running: ReturnType<typeof opened> | undefined;
  const calls: { call: Call; installed: string }[] = [];
  const record = (call: Call) => calls.push({ call, installed });
  const installStep: InstallStep = {
    async stop() {
      record("stop");
      running?.close();
      running = undefined;
      return true;
    },
    async install(version) {
      record(`install ${version}`);
      installed = version;
      return true;
    },
    async start() {
      record("start");
      try {
        running = opened(t, directory, { migrations: builds[installed].migrations, version: builds[installed].version });
        return true;
      } catch {
        return false;
      }
    },
    async checkHealth({ version, schemaVersion }) {
      record(`check-health ${version} ${schemaVersion}`);
      const reply = running && await (await running.send("/health")).json();
      return reply?.status === "working" && reply.version === version && reply.schemaVersion === schemaVersion;
    },
    async command(args) {
      const result = await runCommand(args, {
        environment: { OPENSKYFRAME_DATA_DIR: directory }, migrations: builds[installed].migrations, version: builds[installed].version,
      });
      for (const line of result.output.split("\n")) {
        for (const [start, call] of stepStarts) if (start.test(line)) record(call(line));
      }
      return result;
    },
  };
  return { installStep, calls, close: () => running?.close() };
}

test("given a second stand-in install step that stops, installs, starts and checks health by different means, the command makes the same calls in the same order, on the completing branch and on the roll-back branch", async (t) => {
  for (const build of [newBuild, unexpectedVersionBuild]) {
    const first = await stoppedHousehold(t);
    const listener = standIn(t, first.directory, { build });
    const second = await stoppedHousehold(t);
    const handler = handlerStandIn(t, second.directory, build);

    const throughListener = await update(listener.installStep);
    const throughHandler = await update(handler.installStep);

    assert.deepEqual(callsOf(handler), callsOf(listener));
    assert.equal(throughHandler.status, throughListener.status);
    assert.equal(lastLine(throughHandler.output), lastLine(throughListener.output));
    await listener.close();
    handler.close();
  }
});

/**
 * A stand-in caller, as a path whose install step cannot be invoked from Node has: it asks a fresh invocation of the
 * installed version's command for the next part, performs the part named with the stand-in's install step, and
 * tells the result, until the command names no part. It records each part named. Told to, it asks again before
 * performing each part, to show that the command names the part it waits for again.
 */
async function askedByCaller(path: ReturnType<typeof standIn>, { askTwice = false } = {}) {
  const named: string[] = [];
  let told: string[] = [];
  const lines: string[] = [];
  for (;;) {
    const answer = await path.installStep.command(["update", "--to", newVersion, ...told]);
    const answered = answer.output.split("\n");
    const last = answered.pop() ?? "";
    const part = last.match(/^next-part: (.*)$/)?.[1];
    lines.push(...answered);
    if (!part) return { named, status: answer.status, output: [...lines, last.replace(/^(finished|stopped): /, "")].join("\n"), last };
    if (askTwice) {
      const again = await path.installStep.command(["update", "--to", newVersion]);
      assert.equal(again.status, 0);
      assert.equal(lastLine(again.output), last, "Expected the command asked again to name the same part");
    }
    named.push(part);
    const [name, ...args] = part.split(" ");
    const step = path.installStep;
    const succeeded = name === "stop" ? await step.stop()
      : name === "install" ? await step.install(args[0])
      : name === "start" ? await step.start()
      : await step.checkHealth({ version: args[0], schemaVersion: Number(args[1]) });
    told = ["--part", name, "--result", succeeded ? "succeeded" : "failed"];
  }
}

test("asked for the next part and told the result of the last one, the same update names stop the server, install the new version, start the server, check health expecting the new version and its schema version, and then that the update is finished; prepare and complete are made at the same points as from Node, and the outcome is the same", async (t) => {
  const fromNode = await stoppedHousehold(t);
  const node = standIn(t, fromNode.directory);
  const nodeResult = await update(node.installStep);
  const byCaller = await stoppedHousehold(t);
  const caller = standIn(t, byCaller.directory);

  const asked = await askedByCaller(caller);

  assert.deepEqual(asked.named, ["stop", `install ${newVersion}`, "start", `check-health ${newVersion} ${newSchemaVersion}`]);
  assert.match(asked.last, /^finished: /);
  assert.equal(asked.status, 0);
  assert.deepEqual(callsOf(caller), callsOf(node));
  assert.equal(asked.output.replace(/backup \S+ was/, "backup was"), nodeResult.output.replace(/backup \S+ was/, "backup was"));
  assert.ok(await acceptsAnEvent(caller.running!), "Expected the running application to accept a new event");
  assert.deepEqual(readdirSync(byCaller.directory).sort(), readdirSync(fromNode.directory).sort());
});

test("with a fresh invocation of the command for every question and nothing carried between them but the data directory, the command resumes at the part that follows the last result it was told, and names the part it waits for again when asked without one, on the completing branch and on the roll-back branch", async (t) => {
  for (const options of [{}, { build: unexpectedVersionBuild }]) {
    const once = await stoppedHousehold(t);
    const oncePath = standIn(t, once.directory, options);
    const askedOnce = await askedByCaller(oncePath);
    await oncePath.close();
    const twice = await stoppedHousehold(t);
    const twicePath = standIn(t, twice.directory, options);

    const askedTwice = await askedByCaller(twicePath, { askTwice: true });

    assert.deepEqual(askedTwice.named, askedOnce.named);
    assert.equal(askedTwice.status, askedOnce.status);
    assert.equal(askedTwice.last, askedOnce.last);
    assert.ok(!existsSync(join(twice.directory, "update-progress.json")), "Expected nothing left of where the update stood");
    await twicePath.close();
  }
});

/** The branches a caller can report, as a stand-in is taken down each. */
const reportedBranches: { name: string; options: StandInOptions }[] = [
  { name: "an injected migration that fails", options: { build: failingBuild } },
  { name: "a health check the caller reports as failed", options: { build: unexpectedVersionBuild } },
  { name: "a new version the caller reports it could not install", options: { failsToInstall: [newVersion] } },
  { name: "a previous version the caller reports it could not install", options: { build: unexpectedVersionBuild, failsToInstall: [previousVersion] } },
  { name: "a previous version the caller reports it could not start", options: { build: unexpectedVersionBuild, failsToStart: [previousVersion] } },
];

for (const { name, options } of reportedBranches) {
  test(`asked that way, an update with ${name} names the same parts in the same order and ends with the same exit status, reason, administration record and data as when the command invokes the stand-in's parts from Node`, async (t) => {
    const fromNode = await stoppedHousehold(t);
    const node = standIn(t, fromNode.directory, options);
    const nodeResult = await update(node.installStep);
    const byCaller = await stoppedHousehold(t);
    const caller = standIn(t, byCaller.directory, options);

    const asked = await askedByCaller(caller);

    assert.deepEqual(callsOf(caller), callsOf(node));
    assert.equal(asked.status, nodeResult.status);
    assert.equal(lastLine(asked.output), lastLine(nodeResult.output));
    assert.deepEqual(readdirSync(byCaller.directory).sort(), readdirSync(fromNode.directory).sort());
    const months = async (path: ReturnType<typeof standIn>) => path.running ? wallMonths(path.running) : [];
    assert.deepEqual(await months(caller), await months(node));
    if (!existsSync(join(fromNode.directory, "update-hold.json"))) {
      const recorded = (notice: string) => notice.replace(/<time[^>]*>[^<]*<\/time>/g, "a time");
      assert.equal(
        recorded(await noticeOf(t, caller, byCaller.directory, previousBuild)), recorded(await noticeOf(t, node, fromNode.directory, previousBuild)),
      );
    }
  });
}

test("asked by a caller, the command's last line is always next-part:, finished: or stopped:, and it is stopped: when the command stops with the update not finished", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const caller = standIn(t, directory, { build: unexpectedVersionBuild, failsToInstall: [previousVersion] });

  const asked = await askedByCaller(caller);

  assert.match(asked.last, /^stopped: Version \S+ could not be installed again, so the update was not rolled back\. The update hold is still in place/);
  assert.equal(asked.status, 1);
  const unasked = await stoppedHousehold(t);
  const told = await runCommand(["update", "--to", newVersion, "--part", "stop", "--result", "succeeded"], {
    environment: { OPENSKYFRAME_DATA_DIR: unasked.directory },
  });
  assert.equal(told.status, 1);
  assert.equal(lastLine(told.output), "stopped: No update is under way to take the result of the part stop. Nothing was changed.");
});

test("what the command prints holds one line for the start and one for the end of each step, and none of the marker strings seeded in the household's event titles, notes and password", async (t) => {
  const markers = { title: "marker-title-3f9c1a", notes: "marker-notes-7b2e4d" };
  const { directory } = await stoppedHousehold(t);
  const household = opened(t, directory);
  const saved = await household.post("/wall/events", {
    requestId: crypto.randomUUID(), title: markers.title, notes: markers.notes, kind: "all-day", date: "2027-06-24", month: "2027-06",
  }, recordedWall);
  assert.equal(saved.status, 303);
  household.close();
  const path = standIn(t, directory);

  const result = await update(path.installStep);

  assert.equal(result.status, 0, result.output);
  const lines = result.output.split("\n");
  assert.deepEqual(lines.slice(0, -1).map((line) => line.replace(/^(The update is (prepared|completed)).*/, "$1 ...")), [
    "Stopping the server.", "The server is stopped.",
    `Preparing the update with version ${previousVersion}.`, "The update is prepared ...",
    `Installing version ${newVersion}.`, `Version ${newVersion} is installed.`,
    "Starting the server.", "The server is started.",
    `Checking the health of the server, expecting version ${newVersion} at schema version ${newSchemaVersion}.`, "The server passes its health check.",
    `Completing the update with version ${newVersion}.`, "The update is completed ...",
  ]);
  assert.equal(lines.at(-1), `The update from version ${previousVersion} to version ${newVersion} is completed.`);
  for (const marker of [markers.title, markers.notes, password]) assert.ok(!result.output.includes(marker), `Expected no ${marker}`);
});

test("asked by a caller, an update that the command stops with the update not finished ends with a line that starts with stopped:, the reason after it, so that the caller reads that the update command stopped it", async (t) => {
  const { directory } = await stoppedHousehold(t);

  const result = await runCommand(["update", "--to", newVersion, "--part", "stop", "--result", "succeeded"], {
    environment: { OPENSKYFRAME_DATA_DIR: directory },
  });

  assert.equal(result.status, 1);
  assert.equal(lastLine(result.output), "stopped: No update is under way to take the result of the part stop. Nothing was changed.");
});
