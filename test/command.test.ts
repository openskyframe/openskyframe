import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { backupPublicKey, generateRecoveryKey, writeBackupArchive } from "../src/backup-archive.ts";
import { runCommand } from "../src/command.ts";
import { privateDataDirectory } from "./recorded-household.ts";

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
  }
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
