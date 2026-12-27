// The application tests in groups of files (#384): each group is a script test:<group> of package.json, and a script
// check:<group> that runs it under the 5-minute limit, one of them after the typecheck, and a CI job of its own, so that
// no one run comes near that limit as tests arrive. npm run check runs every group's check, one after the other, each
// under that group's own limit (#423).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const scripts: Record<string, string> = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const testFiles = (directory: string) => readdirSync(new URL(`../${directory}/`, import.meta.url), { recursive: true })
  .map((name) => String(name).replaceAll("\\", "/")).filter((name) => name.endsWith(".test.ts")).map((name) => `${directory}/${name}`);
const suiteFiles = [
  ...testFiles("test").filter((file) => file.split("/").length === 2),
  ...testFiles(".agents/skills").filter((file) => file.split("/").length === 4),
];

const testCommand = "node --test --experimental-test-isolation=none ";
const limit = "timeout --signal=TERM --kill-after=10s 300s ";
const groups = Object.keys(scripts).filter((name) => /^check:[\w-]+$/.test(name)).map((name) => name.slice("check:".length));

function filesOf(group: string) {
  const script = scripts[`test:${group}`];
  assert.ok(script?.startsWith(testCommand), `Expected test:${group} to run its files with node --test, got ${script}`);
  return script.slice(testCommand.length).split(" ");
}

test("every application test file is in exactly one group", () => {
  assert.ok(groups.length > 1, "Expected the application tests in more than one group");
  const grouped = groups.flatMap(filesOf);
  assert.deepEqual(grouped.filter((file) => !suiteFiles.includes(file)), [], "Expected every grouped file to be an application test file");
  assert.deepEqual(suiteFiles.filter((file) => !grouped.includes(file)), [], "Expected every application test file in a group");
  assert.deepEqual(grouped.filter((file, at) => grouped.indexOf(file) !== at), [], "Expected no file in more than one group");
});

test("each group's check stops itself after 5 minutes, and exactly one of them runs the typecheck first", () => {
  const typechecked = groups.filter((group) => {
    const check = scripts[`check:${group}`];
    if (check === `${limit}npm run test:${group}`) return false;
    assert.equal(check, `${limit}sh -c 'npm run typecheck && npm run test:${group}'`, `Expected check:${group} to run test:${group} under a 5-minute limit`);
    return true;
  });
  assert.equal(typechecked.length, 1, `Expected the typecheck in exactly one group, got ${typechecked.join(", ")}`);
});

test("npm run check runs every group's check one after the other, each under its own 5-minute limit, with none around them all", () => {
  assert.equal(scripts.test, groups.map((group) => `npm run test:${group}`).join(" && "));
  assert.equal(scripts.check, groups.map((group) => `npm run check:${group}`).join(" && "));
});

test("CI runs each group as a job of its own, on every Node of the checks job and of the newer-node job", () => {
  for (const job of ["checks", "newer-node"]) {
    const text = workflow.match(new RegExp(`^  ${job}:\\n((?: {4}.*\\n|\\n)*)`, "m"))?.[1];
    assert.ok(text, `Expected a ${job} job in the CI workflow`);
    const listed = text.match(/^ {8}group: \[(.*)\]$/m);
    assert.ok(listed, `Expected a matrix of groups in the ${job} job`);
    assert.deepEqual(JSON.parse(`[${listed[1]}]`), groups);
    assert.match(text, /^ {10}GROUP: \$\{\{ matrix\.group \}\}\n {8}run: npm run "check:\$GROUP"$/m, `Expected the ${job} job to run the check of its group`);
    assert.doesNotMatch(text, /npm run check$/m, `Expected the ${job} job not to run the whole check`);
  }
});

test("the tests of chores assigned to household profiles run in the household group alone, beside the other chore tests", () => {
  assert.deepEqual(groups.filter((group) => filesOf(group).includes("test/chore-assignees.test.ts")), ["household"]);
  assert.ok(filesOf("household").includes("test/chores.test.ts"));
});
