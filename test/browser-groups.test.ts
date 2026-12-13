// The Firefox suite in groups of files (#303): each group is a script test:browser:<group> of package.json that stops
// itself after 10 minutes, and a CI job of its own, so that no one run comes near that limit as tests arrive.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const scripts: Record<string, string> = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const suiteFiles = readdirSync(new URL("browser/", import.meta.url)).filter((name) => name.endsWith(".test.ts")).map((name) => `test/browser/${name}`);

const groupPrefix = "test:browser:";
const groupCommand = "timeout --signal=TERM --kill-after=10s 600s node --test --experimental-test-isolation=none ";
const groups = Object.keys(scripts).filter((name) => name.startsWith(groupPrefix)).map((name) => name.slice(groupPrefix.length));

function filesOf(group: string) {
  const script = scripts[groupPrefix + group];
  assert.ok(script.startsWith(groupCommand), `Expected test:browser:${group} to run its files under a 10-minute limit, got ${script}`);
  return script.slice(groupCommand.length).split(" ");
}

test("every file of the Firefox suite is in exactly one group, and each group stops itself after 10 minutes", () => {
  assert.ok(groups.length > 1, "Expected the Firefox suite in more than one group");
  const grouped = groups.flatMap(filesOf);
  assert.deepEqual(grouped.filter((file) => !suiteFiles.includes(file)), [], "Expected every grouped file to be a file of the suite");
  assert.deepEqual(suiteFiles.filter((file) => !grouped.includes(file)), [], "Expected every file of the suite in a group");
  assert.deepEqual(grouped.filter((file, at) => grouped.indexOf(file) !== at), [], "Expected no file in more than one group");
});

test("the walk of every page in a light colour scheme and the walk in a dark one are in different groups", () => {
  const groupOf = (file: string) => groups.find((group) => filesOf(group).includes(file));
  const light = groupOf("test/browser/touch-targets.test.ts");
  const dark = groupOf("test/browser/touch-targets-dark.test.ts");
  assert.ok(light && dark);
  assert.notEqual(light, dark);
});

test("the walk of every page in a light colour scheme is a group of its own, so the other page tests stay well under the limit", () => {
  const light = groups.find((group) => filesOf(group).includes("test/browser/touch-targets.test.ts"));
  assert.ok(light);
  assert.deepEqual(filesOf(light), ["test/browser/touch-targets.test.ts"]);
});

test("the walk of every page in a dark colour scheme is a group of its own, so the connection and dark-theme tests stay well under the limit", () => {
  const dark = groups.find((group) => filesOf(group).includes("test/browser/touch-targets-dark.test.ts"));
  assert.ok(dark);
  assert.deepEqual(filesOf(dark), ["test/browser/touch-targets-dark.test.ts"]);
});

test("the walk of every page in a light colour scheme is a group of its own, so the other page tests stay well under the limit", () => {
  const light = groups.find((group) => filesOf(group).includes("test/browser/touch-targets.test.ts"));
  assert.ok(light);
  assert.deepEqual(filesOf(light), ["test/browser/touch-targets.test.ts"]);
});

test("the navigation bar, the regions and the layout editor are a group of their own, apart from the walk of every page in a light colour scheme, so that group stays well under the limit", () => {
  const groupOf = (file: string) => groups.find((group) => filesOf(group).includes(file));
  const layout = groupOf("test/browser/layout-editor.test.ts");
  assert.ok(layout);
  assert.deepEqual(filesOf(layout), ["test/browser/navigation-bar.test.ts", "test/browser/wall-regions.test.ts", "test/browser/layout-editor.test.ts"]);
  assert.notEqual(groupOf("test/browser/touch-targets.test.ts"), layout);
});

test("npm run test:browser runs every group, each under its own limit", () => {
  assert.equal(scripts["test:browser"], groups.map((group) => `npm run ${groupPrefix}${group}`).join(" && "));
});

test("CI runs each group of the Firefox suite as a job of its own", () => {
  const listed = workflow.match(/^ {8}group: \[(.*)\]$/m);
  assert.ok(listed, "Expected a matrix of groups in the CI workflow");
  assert.deepEqual(JSON.parse(`[${listed[1]}]`), groups);
  assert.match(workflow, /GROUP: \$\{\{ matrix\.group \}\}/);
  assert.match(workflow, /npm run "test:browser:\$3"\n {10}' _ "\$PATH" "\$HOME" "\$GROUP"/);
});
