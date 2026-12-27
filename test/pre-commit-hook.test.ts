// The pre-commit hook (.githooks/pre-commit, #326): each run keeps the output of its check in a log no other run
// writes, inside the git folder of the worktree the commit is made from, and prints that log's path. The hook runs
// here in a throwaway repository with a stand-in npm on the PATH, which prints the mark of its run, waits, prints it
// again and exits with the status it is given, so that runs at the same time overlap. Where a group of the check stops
// it (#423), the real npm runs this repository's own check script over stand-in groups.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const hook = fileURLToPath(new URL("../.githooks/pre-commit", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "pre-commit-hook-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

// The stand-in npm, alone in a folder put first on the PATH.
const tools = join(scratch, "tools");
spawnSync("mkdir", [tools]);
writeFileSync(join(tools, "npm"), [
  "#!/bin/sh",
  'echo "check of $RUN_MARK starts"',
  "sleep 1",
  'echo "not ok 1 - $RUN_MARK"',
  'echo "check of $RUN_MARK ends"',
  'exit "${CHECK_STATUS:-0}"',
  "",
].join("\n"));
chmodSync(join(tools, "npm"), 0o755);

// The environment of the hook and of each git command: none of the git variables of the commit that runs this test, nor
// the npm settings of the npm run that does.
function environment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && !name.startsWith("npm_config_")));
  return {
    ...kept, PATH: `${tools}:${process.env.PATH}`, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
    ...extra,
  };
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, env: environment(), encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

// A repository with one commit and the given linked worktrees beside it.
function repository(name: string, worktrees: string[]): { main: string; worktrees: string[] } {
  const main = join(scratch, name, "main");
  spawnSync("mkdir", ["-p", main]);
  git(main, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(main, "README"), "a repository for the pre-commit hook test\n");
  git(main, "add", "README");
  git(main, "commit", "--quiet", "--message=first");
  return {
    main,
    worktrees: worktrees.map((worktree) => {
      const path = join(scratch, name, worktree);
      git(main, "worktree", "add", "--quiet", "-b", worktree, path);
      return path;
    }),
  };
}

type Run = { status: number | null; output: string; log: string };

// Runs the hook as git runs it: from the top of the worktree.
function runHook(cwd: string, mark: string, checkStatus = 0, extra: Record<string, string> = {}): Promise<Run> {
  return new Promise((done, failed) => {
    const child = spawn("sh", [hook], { cwd, env: environment({ RUN_MARK: mark, CHECK_STATUS: String(checkStatus), ...extra }) });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", failed);
    child.on("close", (status) => {
      const printed = [...output.matchAll(/full output in (.+)$/gm)].map(([, path]) => path);
      assert.ok(printed.length > 0, `Expected the hook to print where its log is, in:\n${output}`);
      assert.ok(printed.every((path) => path === printed[0]), `Expected the hook to print one log path, in:\n${output}`);
      done({ status, output, log: printed[0] });
    });
  });
}

function inside(folder: string, path: string): boolean {
  const from = relative(resolve(folder), resolve(path));
  return from !== "" && !from.startsWith("..") && !from.startsWith(sep);
}

function assertOwnLog(run: Run, mark: string, other: string, worktree: string) {
  const log = readFileSync(run.log, "utf8");
  assert.equal(log, `check of ${mark} starts\nnot ok 1 - ${mark}\ncheck of ${mark} ends\n`, `Expected the log of ${mark} to hold only its own check's output`);
  assert.ok(!run.output.includes(other), `Expected the hook of ${mark} to print nothing of ${other}'s run:\n${run.output}`);
  const gitFolder = git(worktree, "rev-parse", "--absolute-git-dir");
  assert.ok(inside(gitFolder, run.log), `Expected ${run.log} inside ${gitFolder}, the git folder of the worktree the commit is made from`);
  assert.equal(git(worktree, "status", "--porcelain", "--ignored"), "", "Expected the log to stay out of the working tree");
}

test("two commits at the same time from two worktrees each leave a log holding only their own check's output, in their own worktree's git folder", async () => {
  const { worktrees: [first, second] } = repository("two-worktrees", ["first", "second"]);
  const [one, two] = await Promise.all([runHook(first, "run-one", 1), runHook(second, "run-two", 1)]);
  assert.equal(one.status, 1);
  assert.equal(two.status, 1);
  assert.notEqual(one.log, two.log);
  assertOwnLog(one, "run-one", "run-two", first);
  assertOwnLog(two, "run-two", "run-one", second);
});

test("two commits at the same time in one worktree each print their own log's path, and each log and failure summary holds only that run's check", async () => {
  const { worktrees: [worktree] } = repository("one-worktree", ["shared"]);
  const [one, two] = await Promise.all([runHook(worktree, "run-one", 1), runHook(worktree, "run-two", 1)]);
  assert.notEqual(one.log, two.log, "Expected each run to print a path of its own");
  assertOwnLog(one, "run-one", "run-two", worktree);
  assertOwnLog(two, "run-two", "run-one", worktree);
  assert.match(one.output, /^not ok 1 - run-one$/m, "Expected the failure summary to name the run's own failing test");
});

test("a commit in the main worktree keeps its log in the main git folder, and a passing check still leaves its log", async () => {
  const { main } = repository("main-worktree", []);
  const run = await runHook(main, "run-main");
  assert.equal(run.status, 0);
  assertOwnLog(run, "run-main", "run-other", main);
});

test("a commit removes the logs of runs more than a day old and keeps the newer ones", async () => {
  const { worktrees: [worktree] } = repository("old-logs", ["old"]);
  const first = await runHook(worktree, "run-one");
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  utimesSync(first.log, old, old);
  const second = await runHook(worktree, "run-two");
  const third = await runHook(worktree, "run-three");
  assert.ok(!existsSync(first.log), "Expected the log of a run two days old to be removed");
  assert.ok(existsSync(second.log) && existsSync(third.log), "Expected the logs of today's runs to be kept");
});

// Runs the hook with the real npm on this repository's own check script, whose two groups are the given commands.
function runGroups(name: string, server: string, household: string): Promise<Run> {
  const { main } = repository(name, []);
  const { check } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
  const scripts = { check, "check:server": server, "check:household": household };
  writeFileSync(join(main, "package.json"), JSON.stringify({ name: "groups", version: "0.0.0", private: true, scripts }));
  return runHook(main, name, 0, { PATH: process.env.PATH ?? "" });
}

const outOfTime = "timeout --signal=TERM --kill-after=10s 0.2s sleep 20";

test("when the first group runs out of time, the commit is refused with exit status 124, the hook names that group and the second does not start", async () => {
  const run = await runGroups("server-out-of-time", outOfTime, "echo household ran");
  assert.equal(run.status, 124, run.output);
  assert.match(run.output, /^pre-commit: check:server ran out of time\.$/m);
  assert.doesNotMatch(readFileSync(run.log, "utf8"), /^household ran$/m, "Expected the second group not to start");
});

test("when the second group runs out of time, the commit is refused with exit status 124 and the hook names that group alone", async () => {
  const run = await runGroups("household-out-of-time", "echo server ran", outOfTime);
  assert.equal(run.status, 124, run.output);
  assert.match(readFileSync(run.log, "utf8"), /^server ran$/m);
  assert.match(run.output, /^pre-commit: check:household ran out of time\.$/m);
  assert.doesNotMatch(run.output, /check:server/);
});

test("when the first group fails, the commit is refused with that group's exit status, the second does not start and nothing is said of time", async () => {
  const run = await runGroups("server-fails", "echo 'not ok 1 - broken'; exit 7", "echo household ran");
  assert.equal(run.status, 7, run.output);
  assert.match(run.output, /^not ok 1 - broken$/m);
  assert.doesNotMatch(run.output, /ran out of time/);
  assert.doesNotMatch(readFileSync(run.log, "utf8"), /^household ran$/m, "Expected the second group not to start");
});

test("a check that exits with status 124 without naming a group is still reported as out of time", async () => {
  const { main } = repository("no-group", []);
  const run = await runHook(main, "run-main", 124);
  assert.equal(run.status, 124);
  assert.match(run.output, /^pre-commit: the check ran out of time\.$/m);
});
