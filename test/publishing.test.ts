// What publishes the image, and what never does (spec #90): the release workflow, run on a version tag, is the only
// one that may write to the container registry, and the test builds with an injected fault come from committed test
// patches that still apply to the source, so that CI can build them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = (name: string) => readFileSync(`.github/workflows/${name}`, "utf8");

/** The lines of a workflow's top-level `on:` block. */
function triggers(text: string) {
  const lines = text.split("\n");
  const start = lines.indexOf("on:");
  assert.ok(start >= 0, "Expected a top-level on: block");
  const end = lines.findIndex((line, index) => index > start && /^\S/.test(line));
  return lines.slice(start + 1, end).filter((line) => line.trim() && !line.trim().startsWith("#"));
}

/** What writes to a registry: a permission to write packages, a login, a push, or a joined image published. */
const publishing = /packages:\s*write|docker (login|push)|imagetools create/;

test("the release workflow runs only when a version tag is pushed", () => {
  assert.deepEqual(triggers(workflow("release.yml")), ["  push:", '    tags: ["v*"]']);
});

test("every workflow but the release workflow publishes nothing: an ordinary merge runs none that can write to the registry", () => {
  const others = readdirSync(".github/workflows").filter((name) => name !== "release.yml");
  assert.ok(others.includes("ci.yml"));
  for (const name of others) assert.doesNotMatch(workflow(name), publishing, name);
  assert.match(workflow("release.yml"), publishing);
});

test("each committed test patch applies to the source as it is, and changes only the server's source", () => {
  const patches = readdirSync("packaging/test-patches").filter((name) => name.endsWith(".patch"));
  assert.deepEqual(patches.sort(), ["failing-health-check.patch", "failing-migration.patch"]);
  for (const patch of patches) {
    const path = `packaging/test-patches/${patch}`;
    execFileSync("git", ["apply", "--check", "-C1", path]);
    const changed = execFileSync("git", ["apply", "--numstat", path], { encoding: "utf8" }).trim().split("\n").map((line) => line.split("\t")[2]);
    assert.ok(changed.every((file) => file.startsWith("src/")), `${patch} changes ${changed.join(", ")}`);
  }
});
