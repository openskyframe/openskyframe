// The command-line entry point, run as a function with its arguments, the settings the server reads and an input
// stream. The health command runs against a server on a listener of this machine whose certificate comes from a
// private authority that nothing here trusts; open-archive runs on backup archives written here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { after, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { applicationVersion } from "../src/application-version.ts";
import { backupPublicKey, generateRecoveryKey, writeBackupArchive } from "../src/backup-archive.ts";
import { commandNames, runCommand } from "../src/command.ts";
import { householdMigrations } from "../src/household-migrations.ts";
import { nodeVersionRefusal } from "../src/node-runtime.ts";
import { startAdministrationServer } from "../src/server.ts";
import { operationalLog } from "../src/operational-log.ts";
import { databaseFile, privateDataDirectory } from "./recorded-household.ts";
import { testCertificates } from "./test-certificates.ts";
import { destination, destinationFiles, opened, prepare, stoppedHousehold } from "./update-household.ts";

const host = "127.0.0.1";
const scratch = mkdtempSync(join(tmpdir(), "openskyframe-command-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function certificatesIn(name: string) {
  const directory = join(scratch, name);
  mkdirSync(directory);
  return testCertificates(directory, host);
}
// The certificate the server is configured with, and one from another authority that it is not.
const certificates = certificatesIn("configured");

let dataDirectories = 0;

/** A port of this machine that nothing listens on. */
async function freePort() {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, host, resolve));
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  await new Promise((resolve) => listener.close(resolve));
  return address.port;
}

async function runningServer(t: TestContext, { origin, port = 0 }: { origin?: string; port?: number } = {}) {
  const directory = join(scratch, `data-${++dataDirectories}`);
  const server = await startAdministrationServer({ directory, host, port, origin, ...certificates });
  t.after(() => server.close());
  return { directory, port: Number(new URL(server.origin).port) };
}

/** The settings the server was started with, as the command reads them from its environment. */
function settings(port: number, others: Record<string, string> = {}) {
  return { OPENSKYFRAME_HOST: host, OPENSKYFRAME_PORT: String(port), OPENSKYFRAME_TLS_CERT: certificates.certPath, ...others };
}

function health(port: number, args: string[] = [], others: Record<string, string> = {}) {
  return runCommand(["health", ...args], { environment: settings(port, others) });
}

test("the health command exits zero against a running server whose certificate comes from a private authority, with no trust configuration", async (t) => {
  const { port } = await runningServer(t);

  const result = await health(port);

  assert.deepEqual(result, { status: 0, output: `OpenSkyframe ${applicationVersion} is working, at schema version ${householdMigrations.length}.` });
});

test("the health command exits non-zero with a one-line reason when no server answers within its limit", async () => {
  const port = await freePort();
  const began = Date.now();

  const result = await health(port, ["--wait", "0.4"]);

  assert.equal(result.status, 1);
  assert.equal(result.output, "No OpenSkyframe server answered the health request within 0.4 seconds.");
  assert.ok(Date.now() - began >= 400, "Expected the command to wait for its limit");
});

test("the health command waits for a server that starts within its limit", async (t) => {
  const port = await freePort();
  const asked = health(port, ["--wait", "20"]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await runningServer(t, { port });

  assert.equal((await asked).status, 0);
});

test("the health command given an expected version exits zero when the running server reports it and non-zero when it reports another", async (t) => {
  const { port } = await runningServer(t);

  assert.equal((await health(port, ["--expect-version", applicationVersion])).status, 0);
  const other = await health(port, ["--expect-version", "9.9.9"]);

  assert.equal(other.status, 1);
  assert.equal(other.output, `The server reports version ${applicationVersion}, and version 9.9.9 was expected.`);
});

test("the health command given an expected schema version exits zero when the running server reports it and non-zero when it reports another", async (t) => {
  const { port } = await runningServer(t);
  const current = householdMigrations.length;

  assert.equal((await health(port, ["--expect-schema-version", String(current)])).status, 0);
  const other = await health(port, ["--expect-schema-version", String(current + 1)]);

  assert.equal(other.status, 1);
  assert.equal(other.output, `The server reports schema version ${current}, and schema version ${current + 1} was expected.`);
});

test("the health command sends the configured host name to the listener", async (t) => {
  const port = await freePort();
  const origin = `https://skyframe.home.example:${port}`;
  await runningServer(t, { origin, port });

  assert.equal((await health(port, [], { OPENSKYFRAME_ORIGIN: origin })).status, 0);
  // Without the host name the server refuses the request, as it refuses a browser's.
  assert.equal((await health(port)).status, 1);
});

test("the health command asks a server that listens on every address at this machine's own", async (t) => {
  const { port } = await runningServer(t);
  const origin = `https://${host}:${port}`;

  assert.equal((await health(port, [], { OPENSKYFRAME_HOST: "0.0.0.0", OPENSKYFRAME_ORIGIN: origin })).status, 0);
});

test("the health command accepts no certificate but the configured one", async (t) => {
  const { port } = await runningServer(t);
  const another = certificatesIn("another");

  const result = await health(port, [], { OPENSKYFRAME_TLS_CERT: another.certPath });

  assert.equal(result.status, 1);
  assert.equal(result.output, "The server that answered presents a certificate that is not the configured one.");
});

test("the health command exits non-zero against a server whose health is failing", async (t) => {
  const { port, directory } = await runningServer(t);
  writeFileSync(databaseFile(directory), Buffer.alloc(8192, 7));

  const result = await health(port);

  assert.equal(result.status, 1);
  assert.equal(result.output, `OpenSkyframe ${applicationVersion} is failing: it cannot read the household database.`);
});

test("a command that is not known, and a health command with an argument it does not take, exit 2 and say how the command is used", async () => {
  for (const args of [[], ["restart"], ["health", "--wait"], ["health", "--wait", "soon"], ["health", "--expect-schema-version", "two"], ["health", "--quietly"]]) {
    const result = await runCommand(args, { environment: settings(8443) });

    assert.equal(result.status, 2, args.join(" "));
    assert.match(result.output, /^Usage: /, args.join(" "));
    assert.ok(!result.output.includes("\n"), args.join(" "));
  }
});

test("the health command exits non-zero when no certificate is configured", async () => {
  const result = await runCommand(["health"], { environment: { OPENSKYFRAME_PORT: "8443" } });

  assert.deepEqual(result, { status: 1, output: "Set OPENSKYFRAME_TLS_CERT to the certificate the server is configured with." });
});

const database = Buffer.from("A stand-in for the household database inside a backup archive.\n".repeat(500));

/** A backup archive of the stand-in database in a directory of its own, the recovery key that opens it, and a name for the opened database. */
async function archived(t: TestContext) {
  const directory = privateDataDirectory(t);
  const recoveryKey = generateRecoveryKey();
  writeFileSync(join(directory, "copy"), database);
  const archive = join(directory, "household.age");
  await writeBackupArchive({ from: join(directory, "copy"), archive, publicKey: backupPublicKey(recoveryKey) });
  return { directory, archive, recoveryKey, to: join(directory, "opened.sqlite3") };
}

/** Standard input holding the lines given, as when a file or another program supplies them. */
const standardInput = (text: string) => Readable.from([Buffer.from(text)]);

/** The files of a directory other than the archive and the copy it was made from. */
const written = (directory: string) => readdirSync(directory).filter((name) => name !== "household.age" && name !== "copy");

test("open an archive writes the decrypted database, readable by its owner only, and succeeds", async (t) => {
  const { directory, archive, recoveryKey, to } = await archived(t);
  const result = await runCommand(["open-archive", archive, to], { input: standardInput(recoveryKey + "\n") });
  assert.equal(result.status, 0);
  assert.ok(readFileSync(to).equals(database));
  assert.equal(statSync(to).mode & 0o777, 0o600);
  assert.deepEqual(written(directory), ["opened.sqlite3"]);
  assert.ok(result.output.includes(to));
  assert.ok(!result.output.includes(recoveryKey));
});

test("open an archive with a recovery key that is not the archive's fails, says so and writes nothing", async (t) => {
  const { directory, archive, to } = await archived(t);
  const another = generateRecoveryKey();
  const result = await runCommand(["open-archive", archive, to], { input: standardInput(another + "\n") });
  assert.notEqual(result.status, 0);
  assert.match(result.output, /^The recovery key does not open this backup archive\.[^\n]*$/);
  assert.deepEqual(written(directory), []);
  assert.ok(!result.output.includes(another));
});

test("open an archive given the recovery key as an argument refuses it and says where to supply it", async (t) => {
  const { directory, archive, recoveryKey, to } = await archived(t);
  for (const args of [[archive, to, recoveryKey], [recoveryKey, archive, to], [archive, to, recoveryKey.toLowerCase()], [archive, `--recovery-key=${recoveryKey}`, to]]) {
    const result = await runCommand(["open-archive", ...args], { input: standardInput("") });
    assert.notEqual(result.status, 0);
    assert.match(result.output, /^[^\n]*recovery key[^\n]*argument[^\n]*at the prompt or on standard input[^\n]*$/);
    assert.ok(!result.output.toLowerCase().includes(recoveryKey.toLowerCase()), "the refusal does not repeat the recovery key");
    assert.deepEqual(written(directory), []);
  }
});

test("open an archive on a damaged archive fails, says so and writes nothing", async (t) => {
  const { directory, archive, recoveryKey, to } = await archived(t);
  const bytes = readFileSync(archive);
  writeFileSync(archive, bytes.subarray(0, bytes.length - 40));
  const result = await runCommand(["open-archive", archive, to], { input: standardInput(recoveryKey + "\n") });
  assert.notEqual(result.status, 0);
  assert.match(result.output, /^The backup archive is damaged or incomplete\.[^\n]*$/);
  assert.deepEqual(written(directory), []);
  assert.ok(!result.output.includes(recoveryKey));
});

test("open an archive never repeats what was typed for the recovery key, whatever goes wrong", async (t) => {
  const { directory, archive, recoveryKey, to } = await archived(t);
  const mistyped = recoveryKey.slice(0, -1) + (recoveryKey.endsWith("Q") ? "P" : "Q");
  const missing = join(directory, "absent.age");
  writeFileSync(join(directory, "taken"), "kept");
  for (const [args, typed] of [
    [[archive, to], mistyped], [[archive, to], ""], [[missing, to], recoveryKey], [[archive, join(directory, "taken")], recoveryKey],
  ] as [string[], string][]) {
    const result = await runCommand(["open-archive", ...args], { input: standardInput(typed + "\n") });
    assert.notEqual(result.status, 0);
    assert.ok(!result.output.includes("\n"), "the reason is one line");
    assert.ok(typed === "" || !result.output.includes(typed));
    assert.equal(existsSync(to), false);
  }
  assert.equal(readFileSync(join(directory, "taken"), "utf8"), "kept");
});

test("open an archive without an archive and an output file says how it is used", async () => {
  for (const args of [[], ["household.age"], ["household.age", "opened.sqlite3", "more"]]) {
    const result = await runCommand(["open-archive", ...args], { input: standardInput("") });
    assert.equal(result.status, 2);
    assert.match(result.output, /open-archive <backup archive> <output file>/);
  }
});

test("a subcommand that does not exist, or none, fails and lists the subcommands", async () => {
  for (const args of [[], ["open-the-pod-bay-doors"]]) {
    const result = await runCommand(args, { input: standardInput("") });
    assert.equal(result.status, 2);
    assert.match(result.output, /open-archive/);
    assert.match(result.output, /health/);
  }
});

test("open an archive with no input to read the recovery key from fails, says so and writes nothing", async (t) => {
  const { directory, archive, to } = await archived(t);
  const result = await runCommand(["open-archive", archive, to], {});
  assert.equal(result.status, 1);
  assert.match(result.output, /^No recovery key was given\.[^\n]*$/);
  assert.deepEqual(written(directory), []);
});

test("open an archive at a terminal asks for the recovery key at a prompt and does not show it as it is typed", async (t) => {
  const { archive, recoveryKey, to } = await archived(t);
  const rawModes: boolean[] = [];
  const terminal = Object.assign(new PassThrough(), { isTTY: true, setRawMode: (raw: boolean) => { rawModes.push(raw); } });
  const prompt = new PassThrough();
  const finished = runCommand(["open-archive", archive, to], { input: terminal, prompt });
  // Typed a key at a time, with one slip taken back, and ended with the return key as a terminal in raw mode sends it.
  for (const key of [...recoveryKey.slice(0, 20), "X", "\x7f", ...recoveryKey.slice(20), "\r"]) terminal.write(key);
  const result = await finished;
  assert.equal(result.status, 0);
  assert.ok(readFileSync(to).equals(database));
  assert.deepEqual(rawModes, [true, false]);
  const prompted = String(prompt.read());
  assert.match(prompted, /^Recovery key: /);
  assert.ok(!prompted.includes(recoveryKey.slice(0, 20)));
  assert.ok(!result.output.includes(recoveryKey));
});

// Run as a program, the command checks the Node running it and refuses outside the supported range, as in CI's job on
// the current Node release line.
test("the command run as a program opens an archive from standard input and exits zero, and exits non-zero on a wrong recovery key", { skip: nodeVersionRefusal(process.versions.node) }, async (t) => {
  const { archive, recoveryKey, to } = await archived(t);
  const program = fileURLToPath(new URL("../src/command.ts", import.meta.url));
  const run = (input: string) => spawnSync(process.execPath, [program, "open-archive", archive, to], { input, encoding: "utf8", timeout: 20_000 });
  const another = generateRecoveryKey();
  const refused = run(another + "\n");
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, "");
  assert.match(refused.stderr, /^The recovery key does not open this backup archive\.[^\n]*\n$/);
  assert.equal(existsSync(to), false);
  const opened = run(recoveryKey + "\n");
  assert.equal(opened.status, 0);
  assert.equal(opened.stderr, "");
  assert.ok(readFileSync(to).equals(database));
  assert.ok(!(opened.stdout + opened.stderr + refused.stderr).includes(recoveryKey));
  assert.ok(!(refused.stdout + refused.stderr).includes(another));
});

// A fresh process loads prepare-update's modules on demand in the order the packaged update command does, starting from
// the household store, where this test file has long since loaded them all.
test("the command run as a program prepares an update of a stopped household and exits zero", { skip: nodeVersionRefusal(process.versions.node) }, async (t) => {
  const { directory } = await stoppedHousehold(t);
  const program = fileURLToPath(new URL("../src/command.ts", import.meta.url));

  const prepared = spawnSync(process.execPath, [program, "prepare-update"], {
    env: { PATH: process.env.PATH, OPENSKYFRAME_DATA_DIR: directory }, encoding: "utf8", timeout: 20_000,
  });

  assert.equal(prepared.status, 0, prepared.stdout + prepared.stderr);
});

/** Runs back-up-now on a data directory, and keeps the lines of the operational log it writes, without their times. */
async function backUpNow(directory: string, args: string[] = []) {
  const lines: string[] = [];
  const result = await runCommand(["back-up-now", ...args], {
    environment: { OPENSKYFRAME_DATA_DIR: directory }, log: operationalLog((line) => lines.push(line.replace(/^\S+ /, ""))),
  });
  return { ...result, backupLines: lines.filter((line) => line.startsWith("step=backup ")) };
}

/** The administration page of the household in a data directory, read from the application opened on it. */
async function administrationOf(t: TestContext, directory: string) {
  const household = opened(t, directory);
  const page = await (await household.send("/admin", await household.signIn())).text();
  household.close();
  return page;
}

test("back-up-now with no server holding the data directory writes an owner-only on-demand archive to the backup destination, records the run and writes the log line as Back up now in administration does, and exits zero naming the archive", async (t) => {
  const { directory } = await stoppedHousehold(t);

  const result = await backUpNow(directory);

  assert.equal(result.status, 0, result.output);
  const name = result.output.match(/^The backup archive (openskyframe-on-demand-\S+\.sqlite3\.gz\.age) was written to the backup destination\.$/)?.[1];
  assert.ok(name, result.output);
  assert.deepEqual(destinationFiles(directory), [name]);
  assert.equal(statSync(join(destination(directory), name)).mode & 0o777, 0o600);
  assert.deepEqual(result.backupLines, ["step=backup outcome=succeeded kind=on-demand"]);
  const page = await administrationOf(t, directory);
  assert.ok(page.includes(`<span class="archive-name">${name}</span>`), "Expected administration to list the archive");
  assert.match(page, /The last successful backup was written at/);
});

test("back-up-now while a server holds the data directory refuses with one line pointing to Back up now in administration, exits 1, and writes nothing", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const running = opened(t, directory);

  const result = await backUpNow(directory);

  assert.equal(result.status, 1);
  assert.equal(result.output, "A server is using the data directory. Use Back up now in the Backups section of administration instead. Nothing was written.");
  assert.deepEqual(destinationFiles(directory), []);
  assert.deepEqual(result.backupLines, []);
  running.close();
});

test("back-up-now before backups are set up refuses with the not set up reason, exits 1, writes no file, and records and logs the failed run as Back up now in administration does", async (t) => {
  const { directory } = await stoppedHousehold(t, { backups: false });

  const result = await backUpNow(directory);

  assert.equal(result.status, 1);
  assert.equal(result.output, "The backup was not written. Backups are not set up.");
  assert.deepEqual(destinationFiles(directory), []);
  assert.deepEqual(result.backupLines, ["step=backup outcome=failed kind=on-demand reason=not-set-up"]);
  assert.match(await administrationOf(t, directory), /failed\. Backups are not set up\./);
});

test("back-up-now refuses, changing nothing, with no household database in the data directory and while an update is unfinished, and says how it is used when given arguments", async (t) => {
  const empty = privateDataDirectory(t);
  const { directory } = await stoppedHousehold(t);
  assert.equal((await prepare(directory)).status, 0);
  const before = destinationFiles(directory);

  const noHousehold = await backUpNow(empty);
  const unfinished = await backUpNow(directory);
  const misused = await backUpNow(directory, ["--now"]);

  assert.deepEqual([noHousehold.status, noHousehold.output], [1, "There is no household database in the data directory. Nothing was written."]);
  assert.deepEqual(readdirSync(empty), []);
  assert.deepEqual([unfinished.status, unfinished.output],
    [1, "An update is unfinished. End it with complete-update or roll-back-update before backing up. Nothing was written."]);
  assert.deepEqual(destinationFiles(directory), before);
  assert.equal(misused.status, 2);
  assert.match(misused.output, /back-up-now/);
});

/** Every file under a directory, by its path inside it, with its contents. */
function filesUnder(directory: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of readdirSync(directory, { recursive: true, encoding: "utf8" }).sort()) {
    const path = join(directory, name);
    files[name] = statSync(path).isDirectory() ? "(directory)" : readFileSync(path).toString("base64");
  }
  return files;
}

test("each command the release carries refuses to run on a Node version outside the supported range, naming the version found and the range, before it does anything else", async (t) => {
  const { directory } = await stoppedHousehold(t);
  const elsewhere = join(scratch, "refused-on-unsupported-node");
  // Arguments each command would act on, run where it would act: on a stopped household with backups set up.
  const invocations: Record<string, string[]> = {
    health: ["--wait", "0"],
    diagnostics: [],
    "open-archive": [join(elsewhere, "archive.age"), join(elsewhere, "opened.sqlite3")],
    restore: [join(elsewhere, "archive.age"), "--replace-household"],
    "reset-administrator-password": [],
    "back-up-now": [],
    "benchmark-household": [],
    "prepare-update": [],
    "complete-update": [],
    "roll-back-update": ["--reason", "health-check-failed"],
    update: ["--to", "0.2.0"],
    "set-up-certificates": ["192.168.50.20"],
    "renew-certificate": ["--address", "192.168.50.20"],
    "setup-code": [],
  };
  assert.deepEqual(Object.keys(invocations).sort(), [...commandNames].sort());
  const before = filesUnder(directory);

  for (const [name, args] of Object.entries(invocations)) {
    for (const nodeVersion of ["22.17.1", "25.0.0", "26.13.1"]) {
      const lines: string[] = [];
      let read = false;
      const input = new Readable({ read() { read = true; this.push(null); } });
      const result = await runCommand([name, ...args], {
        nodeVersion, input, environment: {
          OPENSKYFRAME_DATA_DIR: directory, OPENSKYFRAME_TLS_CERT: join(elsewhere, "server.pem"),
          OPENSKYFRAME_TLS_KEY: join(elsewhere, "server.key"), OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR: join(elsewhere, "certificate-authority"),
        }, log: operationalLog((line) => lines.push(line)),
      });

      assert.deepEqual(result, {
        status: 1, output: `OpenSkyframe ${applicationVersion} cannot run on Node ${nodeVersion}: it runs on Node >=22.18.0 <25.`,
      }, `${name} on Node ${nodeVersion}`);
      assert.deepEqual(lines, [], `${name} on Node ${nodeVersion} wrote to the operational log`);
      assert.equal(read, false, `${name} on Node ${nodeVersion} read its input`);
    }
  }
  assert.deepEqual(filesUnder(directory), before);
  assert.equal(existsSync(elsewhere), false);
});

test("a command run on a Node version inside the supported range is not refused", async (t) => {
  const { directory } = await stoppedHousehold(t);

  const result = await runCommand(["prepare-update"], { nodeVersion: "24.23.0", environment: { OPENSKYFRAME_DATA_DIR: directory } });

  assert.equal(result.status, 0, result.output);
});
