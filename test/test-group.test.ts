// The script that runs one group of tests (scripts/test-group.sh, #427): the files of the group's list, one to a line,
// in one Node process that takes the script's place, so that signals and the exit status pass through. A list that is
// missing, holds no file, or names a file that is not there fails, where Node given such files passes with no test run.
// The script runs here in a throwaway folder with lists and test files of its own.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/test-group.sh", import.meta.url));
const folder = mkdtempSync(join(tmpdir(), "test-group-"));
after(() => rmSync(folder, { recursive: true, force: true }));
mkdirSync(join(folder, "test", "groups", "browser"), { recursive: true });

// Each test file adds its name and its process's id to the file "ran" once Node has read it and before its tests run.
const ran = join(folder, "ran");
const testFile = (name: string, body: string) => writeFileSync(join(folder, "test", `${name}.test.mjs`), [
  'import { appendFileSync } from "node:fs";',
  'import { test } from "node:test";',
  body,
  `appendFileSync(${JSON.stringify(ran)}, "${name} " + process.pid + "\\n");`,
].join("\n"));
testFile("one", 'test("one", () => {});');
testFile("two", 'test("two", () => {});');
testFile("in-no-list", 'test("in no list", () => {});');
testFile("failing", 'test("failing", () => { throw new Error("broken"); });');
// Each says in the file "waits" that the signal can come: hanging once its test runs, and loading while no test is there
// yet. The status is set as the process exits, since on Node 22 the test runner ends it before a handler of the file's.
const waits = join(folder, "waits");
const saysThatItWaits = `writeFileSync(${JSON.stringify(waits)}, String(process.pid))`;
testFile("hanging", `import { writeFileSync } from "node:fs";
process.on("exit", () => { process.exitCode = 43; });
test("hanging", () => { ${saysThatItWaits}; return new Promise((done) => setTimeout(done, 60_000)); });`);
testFile("loading", `import { writeFileSync } from "node:fs";
${saysThatItWaits};
await new Promise((done) => setTimeout(done, 60_000));`);
testFile("stuck", 'test("stuck", () => new Promise((done) => setTimeout(done, 60_000)));');
const list = (group: string, text: string) => writeFileSync(join(folder, "test", "groups", `${group}.txt`), text);
list("two-files", "test/one.test.mjs\ntest/two.test.mjs\n");
list("browser/nested", "test/two.test.mjs\n");
list("fails", "test/failing.test.mjs\ntest/one.test.mjs\n");
list("hangs", "test/hanging.test.mjs\n");
list("loads", "test/loading.test.mjs\n");
list("sticks", "test/stuck.test.mjs\n");
list("empty", "");
list("blank", "\n\n");
list("absent-file", "test/one.test.mjs\ntest/renamed-away.test.mjs\n");

// The variable by which Node tells a test process that a test run started it: a run started inside it runs no test.
const { NODE_TEST_CONTEXT: _inherited, ...env } = process.env;

function run(command: string, ...args: string[]) {
  rmSync(ran, { force: true });
  const result = spawnSync(command, args, { cwd: folder, env, encoding: "utf8" });
  const files = existsSync(ran) ? readFileSync(ran, "utf8").trim().split("\n").map((line) => line.split(" ")) : [];
  return { status: result.status, output: result.stdout + result.stderr, files: files.map(([name]) => name), processes: files.map(([, id]) => Number(id)) };
}

test("a group runs the files of its list and no other, in one process, with the options it is given", () => {
  const both = run("sh", script, "two-files");
  assert.equal(both.status, 0, both.output);
  assert.deepEqual(both.files, ["one", "two"]);
  assert.equal(new Set(both.processes).size, 1, "Expected both files in one process");
  const nested = run("sh", script, "browser/nested", "--test-reporter=tap");
  assert.equal(nested.status, 0, nested.output);
  assert.deepEqual(nested.files, ["two"]);
  assert.match(nested.output, /^ok 1 - two$/m);
});

for (const [group, says] of [
  ["no-such-group", "test-group: there is no list test/groups/no-such-group.txt"],
  ["empty", "test-group: test/groups/empty.txt names no test file"],
  ["blank", "test-group: test/groups/blank.txt names no test file"],
  ["absent-file", "test-group: test/groups/absent-file.txt names test/renamed-away.test.mjs, which is not there"],
]) {
  test(`the list ${group} fails, says why and runs no test`, () => {
    const result = run("sh", script, group, "--test-reporter=tap");
    assert.equal(result.status, 1, result.output);
    assert.equal(result.output, `${says}\n`);
    assert.deepEqual(result.files, []);
  });
}

test("the exit status of a failing test comes back", () => {
  const result = run("sh", script, "fails");
  assert.equal(result.status, 1, result.output);
  assert.deepEqual(result.files, ["failing", "one"]);
});

test("a group that runs out of time gives the status 124 of the timeout around it and leaves no test process", () => {
  const result = run("timeout", "--signal=TERM", "--kill-after=10s", "2s", "sh", script, "sticks");
  assert.equal(result.status, 124, result.output);
  assert.deepEqual(result.files, ["stuck"], "Expected the test to have started");
  assert.throws(() => process.kill(result.processes[0], 0), { code: "ESRCH" }, "Expected the test process to have ended");
});

/** Runs a group and sends the script the signal once a test file says that it waits. */
async function stopped(group: string, signal: NodeJS.Signals) {
  rmSync(waits, { force: true });
  const child = spawn("sh", [script, group], { cwd: folder, env, stdio: "ignore" });
  const ended = new Promise((done) => child.on("close", (status, by) => done({ status, signal: by })));
  for (let tries = 0; !existsSync(waits) && tries < 500; tries += 1) await new Promise((done) => setTimeout(done, 20));
  assert.ok(existsSync(waits), "Expected the test file to have been read");
  child.kill(signal);
  const end = await ended;
  assert.throws(() => process.kill(Number(readFileSync(waits, "utf8")), 0), { code: "ESRCH" }, "Expected the test process to have ended");
  return end;
}

test("a signal sent to the script reaches the tests, and the status they end with comes back", async () => {
  assert.deepEqual(await stopped("hangs", "SIGTERM"), { status: 43, signal: null });
});

for (const [signal, status] of [["SIGTERM", 143], ["SIGINT", 130]] as const) {
  test(`a group stopped by ${signal} while its files are still read, before any test is there, does not pass`, async () => {
    assert.deepEqual(await stopped("loads", signal), { status, signal: null });
  });
}
