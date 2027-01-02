// The version grammar, declared once (#354): a version is X.Y.Z with an optional "-" pre-release and never "+", and a
// package's version has "~" wherever the version has "-". The release tree, the package build, the release workflow's
// check and the update scripts all take it from packaging/update-loop.sh, so each gives the same verdict on a tag.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { packageBuildRequest } from "../packaging/packages.ts";
import { assembleReleaseTree, AssemblyRefused } from "../packaging/release-tree.ts";
import { packageVersion, PackageRefused } from "../packaging/server-package.ts";
import { versionGrammar } from "../packaging/version.ts";

const tags = [
  { tag: "v1.4.2", version: "1.4.2", packaged: "1.4.2" },
  { tag: "v0.1.0-rc.1", version: "0.1.0-rc.1", packaged: "0.1.0~rc.1" },
  { tag: "v0.1.0-dev.10", version: "0.1.0-dev.10", packaged: "0.1.0~dev.10" },
  { tag: "v0.1.0-ci.4-failing-migration", version: "0.1.0-ci.4-failing-migration", packaged: "0.1.0~ci.4~failing~migration" },
  { tag: "v10.20.30-A.b-9", version: "10.20.30-A.b-9", packaged: "10.20.30~A.b~9" },
  { tag: "v1.4.2+build.7" },
  { tag: "v1.4.2-rc.1+build.7" },
  { tag: "1.4.2" },
  { tag: "v1.4" },
  { tag: "v1.4.2-" },
  { tag: "v1.4.2-rc_1" },
  { tag: "v1.4.2 " },
  { tag: "v1.4.2\nv1.4.3" },
  { tag: "vv1.4.2" },
  { tag: "V1.4.2" },
];

const shell = (script: string, ...args: string[]) => spawnSync("sh", ["-c", `. packaging/update-loop.sh; ${script}`, "sh", ...args], { encoding: "utf8" });

/** The release workflow's check of the tag, run as the workflow runs it. */
function releaseWorkflowCheck(tag: string) {
  const workflow = readFileSync(".github/workflows/release.yml", "utf8");
  const step = /- name: Read the version from the tag\n {8}run: \|\n((?: {10}.*\n)+)/.exec(workflow)?.[1];
  assert.ok(step, "Expected the release workflow to read the version from the tag");
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-release-check-"));
  try {
    const environment = join(directory, "environment");
    const run = spawnSync("bash", ["-e", "-c", step.replace(/^ {10}/gm, "")], {
      encoding: "utf8", env: { ...process.env, TAG: tag, GITHUB_ENV: environment, RUNNER_TEMP: directory, REGISTRY_IMAGE: "registry.example/openskyframe" },
    });
    if (run.status !== 0) return undefined;
    return /^VERSION=(.*)$/m.exec(readFileSync(environment, "utf8"))?.[1];
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function releaseTreeVerdict(tag: string) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-version-tree-"));
  try {
    return assembleReleaseTree({ source: process.cwd(), destination: join(directory, "tree"), versionTag: tag, commit: "0".repeat(40) }).version;
  } catch (error) {
    if (error instanceof AssemblyRefused) return undefined;
    throw error;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function packageBuildVerdict(tag: string) {
  const request = packageBuildRequest(["/tmp/packages", "--architecture", "amd64", "--version-tag", tag]);
  return typeof request === "string" ? undefined : request.version;
}

for (const { tag, version, packaged } of tags) {
  test(`the release tree, the package build, the release workflow's check and the update scripts give the same verdict on the tag ${JSON.stringify(tag)}`, () => {
    assert.equal(releaseTreeVerdict(tag), version, "the release tree");
    assert.equal(packageBuildVerdict(tag), version, "the package build");
    assert.equal(releaseWorkflowCheck(tag), version, "the release workflow's check");
    // The update scripts and the package's version are given the version a tag names, without its v.
    const named = tag.startsWith("v") ? tag.slice(1) : undefined;
    if (named !== undefined) assert.equal(shell('is_version "$1"', named).status === 0, version !== undefined, "the update scripts");
    if (version === undefined || packaged === undefined) {
      if (named !== undefined) assert.throws(() => packageVersion(named), PackageRefused);
      return;
    }
    assert.equal(packageVersion(version), packaged);
    assert.equal(shell('application_version "$1"', packaged).stdout, `${version}\n`, "the native update script's reading of a package's version");
  });
}

test("the grammar is declared once, in the shared update loop, and every other place takes it from there", () => {
  const declared = /^version_grammar='(.*)'$/m.exec(readFileSync("packaging/update-loop.sh", "utf8"))?.[1];
  assert.equal(versionGrammar, declared);
  for (const path of ["packaging/release-tree.ts", "packaging/server-package.ts", "packaging/packages.ts", "packaging/compose/update.sh",
    "packaging/server/openskyframe-update", ".github/workflows/release.yml"]) {
    const text = readFileSync(path, "utf8");
    assert.doesNotMatch(text, /\\d\+\\\.\\d\+|\[0-9\]\+\\\.\[0-9\]\+|0-9A-Za-z\.\+_-|\/-\/\\~|s\/~\/-\/g|replaceAll\("-", "~"\)/, path);
  }
  assert.ok(!readFileSync(".github/workflows/release.yml", "utf8").includes("build-packages.sh"));
});
