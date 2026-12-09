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
import { backupPublicKey, generateRecoveryKey, writeBackupArchive } from "../src/backup-archive.ts";
import { runCommand } from "../src/command.ts";
import { householdMigrations } from "../src/household-migrations.ts";
import { startAdministrationServer } from "../src/server.ts";
import { databaseFile, privateDataDirectory } from "./recorded-household.ts";
import { testCertificates } from "./test-certificates.ts";

const manifest: { version: string } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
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

  assert.deepEqual(result, { status: 0, output: `OpenSkyframe ${manifest.version} is working, at schema version ${householdMigrations.length}.` });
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

  assert.equal((await health(port, ["--expect-version", manifest.version])).status, 0);
  const other = await health(port, ["--expect-version", "9.9.9"]);

  assert.equal(other.status, 1);
  assert.equal(other.output, `The server reports version ${manifest.version}, and version 9.9.9 was expected.`);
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
  assert.equal(result.output, `OpenSkyframe ${manifest.version} is failing: it cannot read the household database.`);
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

test("the command run as a program opens an archive from standard input and exits zero, and exits non-zero on a wrong recovery key", async (t) => {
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
