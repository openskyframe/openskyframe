// What publishes the image, and what never does (spec #90): the release workflow, run on a version tag, is the only
// one that may write to the container registry, and the test builds with an injected fault come from committed test
// patches that still apply to the source, so that CI can build them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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

/** The text of each job of a workflow, by its key under the top-level `jobs:` block. */
function jobs(text: string) {
  const lines = text.split("\n");
  const start = lines.indexOf("jobs:");
  assert.ok(start >= 0, "Expected a top-level jobs: block");
  const found = new Map<string, string>();
  let key: string | undefined;
  for (const line of lines.slice(start + 1)) {
    const heading = /^  ([\w-]+):$/.exec(line);
    if (heading) key = heading[1];
    else if (/^\S/.test(line)) break;
    if (key) found.set(key, `${found.get(key) ?? ""}${line}\n`);
  }
  return found;
}

/**
 * What publishes: a permission to write packages or the repository, a registry login, a push, a joined image
 * published, or a GitHub release made or added to.
 */
const publishing = /packages:\s*write|contents:\s*write|docker (login|push)|imagetools create|gh release (create|upload)/;

test("the release workflow runs only when a version tag is pushed", () => {
  assert.deepEqual(triggers(workflow("release.yml")), ["  push:", '    tags: ["v*"]']);
});

test("every workflow but the release workflow publishes nothing: an ordinary merge runs none that can write to the registry", () => {
  const others = readdirSync(".github/workflows").filter((name) => name !== "release.yml");
  assert.ok(others.includes("ci.yml"));
  for (const name of others) assert.doesNotMatch(workflow(name), publishing, name);
  assert.match(workflow("release.yml"), publishing);
});

test("on a version tag, the server and client packages of both architectures are built from the tag's release tree with ci.yml's build code, and attached with their SHA256SUMS to the tag's release", () => {
  const release = jobs(workflow("release.yml"));
  const packages = release.get("packages") ?? "";
  for (const architecture of ["amd64", "arm64"]) assert.match(packages, new RegExp(`architecture: ${architecture}, runner: ubuntu-24\\.04`));
  // The one package build ci.yml runs, given the tag rather than a -ci. version, and no script under test/.
  const ci = jobs(workflow("ci.yml"));
  assert.match(ci.get("server-package") ?? "", /node packaging\/packages\.ts "\$RUNNER_TEMP\/packages" --architecture "\$ARCHITECTURE" --version-tag "v\$version" --only server\n/);
  assert.match(ci.get("server-package") ?? "", /node packaging\/packages\.ts "\$RUNNER_TEMP\/packages" --architecture "\$ARCHITECTURE" --version-tag "v0\.1\.0-ci\.4-\$fault" \\\n\s+--only server --test-patch "\$fault\.patch"\n/);
  for (const job of ["packaged-client", "kiosk-autostart"]) {
    assert.match(ci.get(job) ?? "", /node packaging\/packages\.ts "\$RUNNER_TEMP\/client-package" --architecture "\$ARCHITECTURE" --only client\n/, job);
  }
  for (const [name, text] of [...ci, ...release]) assert.doesNotMatch(text, /packaging\/(server|client)-package\.ts|build-packages/, name);
  assert.match(packages, /node packaging\/packages\.ts "\$RUNNER_TEMP\/packages" --architecture "\$ARCHITECTURE" --version-tag "\$TAG"\n/);
  assert.doesNotMatch(packages, /\btest\//);
  assert.match(packages, /TAG: \$\{\{ github\.ref_name \}\}/);
  assert.doesNotMatch(packages, /-ci\./);
  for (const name of ["openskyframe", "openskyframe-client"]) assert.match(packages, new RegExp(`for name in .*\\b${name}\\b`));

  const attach = release.get("release-packages") ?? "";
  assert.match(attach, /needs: packages\n/);
  assert.match(attach, /pattern: packages-\*/);
  for (const name of ["openskyframe", "openskyframe-client"]) {
    for (const architecture of ["amd64", "arm64"]) assert.match(attach, new RegExp(`"${name}_\\$\\{version\\}_${architecture}\\.deb"`));
  }
  assert.match(attach, /sha256sum -- \*\.deb > SHA256SUMS\n/);
  assert.match(attach, /sha256sum --check --strict SHA256SUMS/);
  assert.match(attach, /gh release upload "\$TAG" --clobber -- \*\.deb SHA256SUMS\n/);
});

test("only the job that attaches the packages to the release may write to the repository, and it runs no code of the repository", () => {
  const release = jobs(workflow("release.yml"));
  assert.deepEqual([...release.keys()], ["image", "publish", "packages", "release-packages"]);
  for (const [name, text] of release) {
    assert.equal(/contents:\s*write/.test(text), name === "release-packages", name);
    assert.match(text, /permissions:\n/, name);
  }
  assert.match(workflow("release.yml"), /^permissions:\n  contents: read\n/m);
  const attach = release.get("release-packages") ?? "";
  assert.match(attach, /permissions:\n      contents: write\n    env:/);
  assert.doesNotMatch(attach, /actions\/checkout|npm |node /);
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

test("the failing migration test patch leaves the migration registry loadable, with every migration the source holds and one more, which fails, at the end", async () => {
  const copy = mkdtempSync(join(tmpdir(), "openskyframe-failing-migration-"));
  try {
    cpSync("src", join(copy, "src"), { recursive: true });
    execFileSync("git", ["apply", resolve("packaging/test-patches/failing-migration.patch")], { cwd: copy });
    const { householdMigrations: released } = await import("../src/household-migrations.ts");
    const { householdMigrations: patched } = await import(join(copy, "src/household-migrations.ts")) as typeof import("../src/household-migrations.ts");
    assert.deepEqual(patched.slice(0, -1).map(({ number, name }) => ({ number, name })), released.map(({ number, name }) => ({ number, name })));
    const injected = patched.at(-1);
    assert.equal(injected?.number, released.length + 1);
    assert.throws(() => injected?.change(undefined as never), /injected migration failed/);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
