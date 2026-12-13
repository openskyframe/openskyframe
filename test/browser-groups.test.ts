// The Firefox suite in groups of files (#303): each group is a script test:browser:<group> of package.json that stops
// itself after 10 minutes, and a CI job of its own, so that no one run comes near that limit as tests arrive. The walk
// of every page runs in shards, its wall screens apart from its administration screens, each a group of its own.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { walkScreens, walkShards } from "./browser/touch-target-walk.ts";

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

/**
 * The walk shard a file of the suite runs, read from its source: the colour scheme it asks for and the shard of the
 * walk's screens it passes to walkEveryEntry. Undefined for a file that runs no shard of the walk.
 */
function walkShardOf(file: string) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const calls = Array.from(source.matchAll(/walkEveryEntry\(t, \{([^}]*)\}, "(\w+)"\)/g));
  assert.equal(calls.length > 0, source.includes("walkEveryEntry("), `Expected ${file} to run the walk only by shard`);
  if (calls.length === 0) return undefined;
  assert.equal(calls.length, 1, `Expected ${file} to run one shard of the walk`);
  const [, preferences, shard] = calls[0];
  return { scheme: /colorScheme: "dark"/.test(preferences) ? "dark" : "light", shard };
}

const shardFiles = suiteFiles.flatMap((file) => {
  const shard = walkShardOf(file);
  return shard ? [{ file, ...shard }] : [];
});
const groupOf = (file: string) => groups.find((group) => filesOf(group).includes(file));

test("every file of the Firefox suite is in exactly one group, and each group stops itself after 10 minutes", () => {
  assert.ok(groups.length > 1, "Expected the Firefox suite in more than one group");
  const grouped = groups.flatMap(filesOf);
  assert.deepEqual(grouped.filter((file) => !suiteFiles.includes(file)), [], "Expected every grouped file to be a file of the suite");
  assert.deepEqual(suiteFiles.filter((file) => !grouped.includes(file)), [], "Expected every file of the suite in a group");
  assert.deepEqual(grouped.filter((file, at) => grouped.indexOf(file) !== at), [], "Expected no file in more than one group");
});

test("the two shards of the walk, its wall screens and its administration screens, together hold every screen of the walk exactly once", () => {
  assert.deepEqual(Object.keys(walkShards).sort(), ["admin", "wallCalendar", "wallOthers"]);
  assert.equal(new Set(walkScreens).size, walkScreens.length, "Expected every screen of the walk named once");
  for (const screen of walkScreens) {
    const holding = Object.entries(walkShards).filter(([, holds]) => holds(screen)).map(([shard]) => shard);
    assert.equal(holding.length, 1, `Expected ${screen} in exactly one shard, got ${holding.join(", ") || "none"}`);
  }
  for (const [shard, holds] of Object.entries(walkShards)) assert.ok(walkScreens.some(holds), `Expected the ${shard} shard to hold a screen`);
});

test("each shard of the walk runs in a light and in a dark colour scheme, each in exactly one file of the suite", () => {
  const runs = shardFiles.map(({ scheme, shard }) => `${scheme} ${shard}`).sort();
  assert.deepEqual(runs, ["dark admin", "dark wallCalendar", "dark wallOthers", "light admin", "light wallCalendar", "light wallOthers"]);
});

test("the walk shards in a light colour scheme and those in a dark one are in different groups", () => {
  const light = new Set(shardFiles.filter(({ scheme }) => scheme === "light").map(({ file }) => groupOf(file)));
  const dark = new Set(shardFiles.filter(({ scheme }) => scheme === "dark").map(({ file }) => groupOf(file)));
  assert.deepEqual([...light].filter((group) => dark.has(group)), []);
});

test("a group that runs a shard of the walk runs nothing but that one shard, so the other tests stay well under the limit", () => {
  for (const { file } of shardFiles) {
    const group = groupOf(file);
    assert.ok(group);
    assert.deepEqual(filesOf(group), [file], `Expected ${group} to hold ${file} alone`);
  }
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
