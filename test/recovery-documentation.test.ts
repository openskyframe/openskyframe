// The backup, restore, update and recovery documentation (#104): every command it shows for the Compose path and the
// native server path is run as written by that path's CI check, and its stock-tool procedure, followed here on the
// fast suite's fixture archive, gives a household database that opens.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { administratorGuide, allDocumentedBlocks, documentedBlocks, recoveryDocumentation, type Runner } from "./documented-commands.ts";

// The administrator guide (#260) shows commands of both paths too, held to the same rule.
const blocks = allDocumentedBlocks();
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// The fast suite's fixture: an archive of a schema version 2 household, with the recovery key it was encrypted to.
const fixtureArchive = new URL("./recorded/archives/schema-version-2.sqlite3.gz.age", import.meta.url);
const fixtureRecoveryKey = "AGE-SECRET-KEY-1GFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPYYSJZGFPQ4EGAEX";

/** The names of the blocks a runner runs. */
const named = (runner: Runner) => blocks.filter((block) => block.runner === runner).map((block) => block.name);

/**
 * The block names a CI check runs as written, with its functions documented <runner> <name>, which runs a block, and
 * documented_commands <runner> <name>, which gives a block's commands to run.
 */
function runIn(script: string, runner: Runner) {
  return [...read(script).matchAll(new RegExp(`\\bdocumented(?:_commands)? ${runner} ([a-z0-9-]+)`, "g"))].map((match) => match[1]);
}

test("every block of commands the documentation shows names what runs it as written", () => {
  for (const document of [recoveryDocumentation, administratorGuide]) {
    const { unmarked, malformed } = documentedBlocks(readFileSync(document, "utf8"));
    assert.deepEqual(unmarked, [], `Expected a run by: marker before each code block of ${document.pathname}, on the lines given`);
    assert.deepEqual(malformed, [], `Expected each marker of ${document.pathname} to name a runner and to stand on the line before a code block`);
  }
  assert.ok(named("compose").length > 0 && named("native").length > 0 && named("stock-tool").length > 0);
  const names = blocks.map((block) => `${block.runner} ${block.name}`);
  assert.deepEqual(names.filter((name, at) => names.indexOf(name) !== at), [], "Expected each block's name once");
  for (const block of blocks) assert.ok(block.commands.trim(), `Expected commands in the block on line ${block.line}`);
});

test("every Compose command the documentation shows is run as written by the Compose path's CI check", () => {
  const run = runIn("test/compose-path.sh", "compose");
  assert.deepEqual(named("compose").filter((name) => !run.includes(name)), [], "Expected test/compose-path.sh to run each Compose block");
  assert.deepEqual(run.filter((name) => !named("compose").includes(name)), [], "Expected test/compose-path.sh to run only blocks the documentation shows");
  // The check's steps that run them are steps of CI's Compose path job.
  const workflow = read(".github/workflows/ci.yml");
  for (const step of ["install", "update", "restore-check"]) assert.match(workflow, new RegExp(`run: test/compose-path\\.sh ${step}\\b`));
});

test("every native server path command the documentation shows is run as written by the server package's CI check", () => {
  const run = runIn("test/server-package/check-in-systemd.sh", "native");
  assert.deepEqual(named("native").filter((name) => !run.includes(name)), [], "Expected check-in-systemd.sh to run each native block");
  assert.deepEqual(run.filter((name) => !named("native").includes(name)), [], "Expected check-in-systemd.sh to run only blocks the documentation shows");
  assert.match(read(".github/workflows/ci.yml"), /test\/server-package\/check-in-systemd\.sh /);
});

/** A stock age tool on the PATH, which CI's checks job installs. Without one here, outside CI, the test is skipped. */
function stockAge() {
  const found = spawnSync("age", ["--version"], { encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() : undefined;
}

test("the documented stock-tool procedure opens the fast suite's fixture archive into a household database that opens", (t) => {
  const age = stockAge();
  if (!age) {
    assert.notEqual(process.env.GITHUB_ACTIONS, "true", "Expected a stock age tool on CI's PATH");
    t.skip("no age program on the PATH");
    return;
  }
  t.diagnostic(`age ${age}`);
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-stock-tool-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const archive = "openskyframe-scheduled-2026-01-01T03-00-00.000Z.sqlite3.gz.age";
  copyFileSync(fixtureArchive, join(directory, archive));

  // Each block in turn, as an administrator types it, with the recovery key typed where the procedure reads it.
  for (const block of blocks.filter((found) => found.runner === "stock-tool")) {
    const ran = spawnSync("sh", ["-e", "-c", block.commands], {
      cwd: directory, input: fixtureRecoveryKey + "\n", encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: directory, archive },
    });
    assert.equal(ran.status, 0, `The stock-tool block ${block.name} failed: ${ran.stderr}`);
  }

  const opened = new DatabaseSync(join(directory, "household.sqlite3"), { readOnly: true });
  t.after(() => opened.close());
  assert.equal(opened.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
  assert.equal(opened.prepare("PRAGMA user_version").get()?.user_version, 2);
  assert.ok(opened.prepare("SELECT timezone FROM household").get(), "Expected the household's row in the opened database");
  // The procedure leaves no copy of the recovery key behind.
  assert.deepEqual(readdirSync(directory).sort(), [archive, "household.sqlite3"].sort());
});

test("the README's unencrypted volume-copy recovery is gone, and the README points to the documentation", () => {
  const readme = read("README.md");
  assert.ok(!/tar -C \/household -czf/.test(readme), "Expected no copy of the household volume with tar");
  assert.ok(!/openskyframe-household-.*\.tar\.gz/.test(readme), "Expected no unencrypted household volume archive");
  assert.ok(readme.includes("(docs/installation/backup-restore-and-update.md"), "Expected the README to link to the documentation");
});
