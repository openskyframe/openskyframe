// The application tests in groups of files (#384): each group is a list of test files, test/groups/<group>.txt, one to a
// line (#427), a script test:<group> of package.json that runs the files of the list (scripts/test-group.sh), and a script
// check:<group> that runs it under the 5-minute limit, one of them after the typecheck, and a place in CI, a job of its
// own or one beside another group's, so that no one run comes near that limit as tests arrive. npm run check runs every
// group's check side by side (scripts/check.sh, #428), each under that group's own limit (#423).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { listedFiles } from "./group-lists.ts";

const scripts: Record<string, string> = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const testFiles = (directory: string) => readdirSync(new URL(`../${directory}/`, import.meta.url), { recursive: true })
  .map((name) => String(name).replaceAll("\\", "/")).filter((name) => name.endsWith(".test.ts")).map((name) => `${directory}/${name}`);
const suiteFiles = [
  ...testFiles("test").filter((file) => file.split("/").length === 2),
  ...testFiles(".agents/skills").filter((file) => file.split("/").length === 4),
];

// npm hands a signal to the shell it starts, and exec puts the timeout in that shell's place, so that a check that is
// stopped stops the tests: Debian's sh would end and leave them running.
// --verbose has the timeout say when it has to kill the tests, which scripts/check.sh tells from another kill by that.
const limit = "exec timeout --verbose --signal=TERM --kill-after=10s 300s ";
const groups = Object.keys(scripts).filter((name) => /^check:[\w-]+$/.test(name)).map((name) => name.slice("check:".length));

test("each group runs the files of its own list, and no list is without a group", () => {
  for (const group of groups) assert.equal(scripts[`test:${group}`], `sh scripts/test-group.sh ${group}`);
  const lists = readdirSync(new URL("groups/", import.meta.url), { withFileTypes: true }).filter((entry) => !entry.isDirectory()).map((entry) => entry.name);
  assert.deepEqual(lists.sort(), groups.map((group) => `${group}.txt`).sort());
});

test("every application test file is in exactly one group", () => {
  assert.ok(groups.length > 1, "Expected the application tests in more than one group");
  const grouped = groups.flatMap(listedFiles);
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

test("npm run check runs every group's check side by side, each under its own 5-minute limit, with none around them all", () => {
  assert.equal(scripts.test, groups.map((group) => `npm run test:${group}`).join(" && "));
  assert.equal(scripts.check, `sh scripts/check.sh ${groups.join(" ")}`);
});

test("CI runs each group once on every Node of the checks job and of the newer-node job: as a job of its own, and the kiosk group beside the packaging group in the job of that one", () => {
  for (const job of ["checks", "newer-node"]) {
    const text = workflow.match(new RegExp(`^  ${job}:\\n((?: {4}.*\\n|\\n)*)`, "m"))?.[1];
    assert.ok(text, `Expected a ${job} job in the CI workflow`);
    const listed = text.match(/^ {8}group: \[(.*)\]$/m);
    assert.ok(listed, `Expected a matrix of groups in the ${job} job`);
    const jobs: string[] = JSON.parse(`[${listed[1]}]`);
    const beside = [...text.matchAll(/^ {8}if: matrix\.group == '([\w-]+)'\n {8}run: sh scripts\/check\.sh (.+)$/gm)].map(([, name, run]) => [name, run]);
    assert.deepEqual(beside, [["packaging", "packaging kiosk"]], `Expected the ${job} job to run two groups side by side for one entry of its matrix`);
    assert.deepEqual(jobs.flatMap((name) => name === "packaging" ? ["packaging", "kiosk"] : [name]), groups);
    assert.match(text, /^ {8}if: matrix\.group != 'packaging'\n {8}env:\n {10}GROUP: \$\{\{ matrix\.group \}\}\n {8}run: npm run "check:\$GROUP"$/m, `Expected the ${job} job to run the check of every other group`);
    assert.doesNotMatch(text, /npm run check$/m, `Expected the ${job} job not to run the whole check`);
  }
});

test("CI's one job on the lowest Node runs every group but those of the packaging and of the kiosk session, one after another, to the end of each, and fails when any of them fails (#572)", () => {
  const text = workflow.match(/^  lowest-node:\n((?: {4}.*\n|\n)*)/m)?.[1];
  assert.ok(text, "Expected a lowest-node job in the CI workflow");
  const run = groups.filter((group) => !["packaging", "kiosk"].includes(group)).join(" ");
  assert.ok(text.includes([
    "        run: |", "          result=0", `          for group in ${run}; do`,
    '            npm run "check:$group" || result=1', "          done", '          exit "$result"', "",
  ].join("\n")), `Expected the lowest-node job to run the checks of ${run}`);
  assert.doesNotMatch(text, /^ {4}strategy:/m, "Expected one job");
  assert.match(text, /^ {8}run: sudo apt-get install -y --no-install-recommends age$/m, "Expected the job to install age, which the server group opens a backup archive with");
});

test("what installs and updates the server, and the development tools, run in a group of their own, apart from the server that runs and from the kiosk session, so that each stays well under the limit (#457)", () => {
  for (const file of ["administration", "sign-in-password-limit", "schema-version", "backups", "restore", "https-listener"]) assert.ok(listedFiles("server").includes(`test/${file}.test.ts`), `Expected ${file} in the group server`);
  for (const file of ["certificate-setup", "install-check", "update-command", "release-tree", "pre-commit-hook", "check"]) assert.ok(listedFiles("packaging").includes(`test/${file}.test.ts`), `Expected ${file} in the group packaging`);
  for (const file of suiteFiles.filter((name) => /^test\/(kiosk-(?!link)|display-backstop)/.test(name))) assert.ok(listedFiles("kiosk").includes(file), `Expected ${file} in the group kiosk`);
});

// Without age the test of the documented stock-tool procedure is skipped, and nothing would say so.
test("the CI job of the group that opens a backup archive with age installs it", () => {
  const group = groups.find((name) => listedFiles(name).includes("test/recovery-documentation.test.ts"));
  const installed = [...workflow.matchAll(/^ {6}- name: Install a stock age tool\n {8}if: matrix\.group == '([\w-]+)'$/gm)].map((step) => step[1]);
  assert.deepEqual(installed, [group, group]);
});

test("what a wall display shows and does runs in a group of its own, apart from the household's events, lists, meals, chores and profiles and their views, so that each stays well under the limit", () => {
  const inGroup = (group: string, file: string) => assert.ok(listedFiles(group).includes(file), `Expected ${file} in the group ${group}`);
  for (const file of suiteFiles.filter((name) => /^test\/(wall|idle|screensaver)-/.test(name))) inGroup("wall", file);
  // What Falling pieces draws and how it moves takes as long as all the rest of a wall display, and so over the other views (#361).
  for (const file of suiteFiles.filter((name) => /^test\/falling-/.test(name))) inGroup(file === "test/falling-views.test.ts" ? "falling-views" : "falling-pieces", file);
  for (const file of ["still-calendar", "served-scripts", "stylesheet", "layout-editor", "chores-widget", "lists-widget"]) inGroup("wall", `test/${file}.test.ts`);
  for (const file of ["native-calendar", "series-editing", "event-panel", "shared-lists", "meal-plan", "household-profiles", "day-view", "week-view", "agenda-view", "month-view"]) inGroup("household", `test/${file}.test.ts`);
});

test("the tests of chores assigned to household profiles run in the household group alone, beside the other chore tests", () => {
  assert.deepEqual(groups.filter((group) => listedFiles(group).includes("test/chore-assignees.test.ts")), ["household"]);
  assert.ok(listedFiles("household").includes("test/chores.test.ts"));
});
