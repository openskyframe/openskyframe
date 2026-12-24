// The development tools of package.json, which never ship: the server runs on Node's built-ins alone (README.md), and
// each tool's licence is recorded in the README for the licence audit (PRD A-02).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const manifest: { dependencies?: object; devDependencies: Record<string, string> } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

test("the server installs no packages to run: every package is a development tool", () => {
  assert.equal(manifest.dependencies, undefined);
  assert.ok(manifest.devDependencies["axe-core"], "Expected the accessibility rule engine among the development tools");
});

test("the README records each development tool at the version installed and with the licence it is published under", () => {
  const listed = [...readme.matchAll(/^\| `([^`]+)` \| ([^ |]+) \| ([^ |]+) \|/gm)].map(([, name, version, licence]) => ({ name, version, licence }));
  const installed = Object.keys(manifest.devDependencies).map((name) => {
    const published: { version: string; license: string } = JSON.parse(readFileSync(new URL(`../node_modules/${name}/package.json`, import.meta.url), "utf8"));
    assert.equal(published.version, manifest.devDependencies[name], `Expected ${name} installed at the version package.json pins`);
    return { name, version: published.version, licence: published.license };
  });
  assert.deepEqual(listed.sort((a, b) => a.name.localeCompare(b.name)), installed.sort((a, b) => a.name.localeCompare(b.name)));
});
