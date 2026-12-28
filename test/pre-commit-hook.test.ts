// The pre-commit hook (.githooks/pre-commit, #326): each run keeps the output of its check in a log no other run
// writes, inside the git folder of the worktree the commit is made from, and prints that log's path. Commits from every
// worktree of a repository take turns, by a lock in the git folder the worktrees share (#426). The hook runs here in a
// throwaway repository with a stand-in npm on the PATH, which prints the mark of its run, waits, prints it again and
// exits with the status it is given. Where a group of the check stops it (#423), the real npm runs this repository's own
// check script over stand-in groups.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const hook = fileURLToPath(new URL("../.githooks/pre-commit", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "pre-commit-hook-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

// The stand-in npm, alone in a folder put first on the PATH. It also writes its start and its end to the file CHECKS
// names, waits there for the number of starts MEET gives, so that the checks of as many runs overlap, and leaves a
// process running whose id it writes to the file LEFT_BEHIND names.
const tools = join(scratch, "tools");
spawnSync("mkdir", [tools]);
writeFileSync(join(tools, "npm"), [
  "#!/bin/sh",
  'echo "check of $RUN_MARK starts"',
  'echo "$RUN_MARK starts" >>"${CHECKS:-/dev/null}"',
  'if [ -n "$LEFT_BEHIND" ]; then sleep 60 & echo "$!" >"$LEFT_BEHIND"; fi',
  "tries=0",
  'while [ "$tries" -lt 100 ] && [ "$(grep -c starts "${CHECKS:-/dev/null}")" -lt "${MEET:-0}" ]; do tries=$((tries + 1)); sleep 0.1; done',
  'sleep "${CHECK_SECONDS:-0.2}"',
  'echo "not ok 1 - $RUN_MARK"',
  'echo "check of $RUN_MARK ends"',
  'echo "$RUN_MARK ends" >>"${CHECKS:-/dev/null}"',
  'exit "${CHECK_STATUS:-0}"',
  "",
].join("\n"));
chmodSync(join(tools, "npm"), 0o755);

// A PATH with the commands the hook and the stand-in npm use, and no flock.
const withoutFlock = join(scratch, "without-flock");
spawnSync("mkdir", [withoutFlock]);
for (const command of ["sh", "git", "node", "date", "find", "grep", "mktemp", "rm", "sed", "sleep", "tail", "tr"]) {
  const path = spawnSync("sh", ["-c", `command -v ${command}`], { encoding: "utf8" }).stdout.trim();
  assert.ok(path.startsWith("/"), `Expected ${command} on the PATH`);
  symlinkSync(path, join(withoutFlock, command));
}
const noFlock = { PATH: `${tools}:${withoutFlock}` };

// The environment of the hook and of each git command: none of the git variables of the commit that runs this test, nor
// the npm settings of the npm run that does, nor its bound on the wait for the lock.
function environment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_") && !name.startsWith("npm_config_") && name !== "PRE_COMMIT_LOCK_WAIT"));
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

type Hook = { child: ChildProcess; ended: Promise<{ status: number | null; output: string }> };

// Starts the hook as git runs it: from the top of the worktree. It leads a process group of its own, so that a test can
// stop what a killed hook leaves running.
function startHook(cwd: string, mark: string, extra: Record<string, string> = {}): Hook {
  const child = spawn("sh", [hook], { cwd, env: environment({ RUN_MARK: mark, ...extra }), detached: true });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  return {
    child,
    ended: new Promise((done, failed) => {
      child.on("error", failed);
      child.on("close", (status) => done({ status, output }));
    }),
  };
}

async function runHook(cwd: string, mark: string, checkStatus = 0, extra: Record<string, string> = {}): Promise<Run> {
  const { status, output } = await startHook(cwd, mark, { CHECK_STATUS: String(checkStatus), ...extra }).ended;
  const printed = [...output.matchAll(/full output in (.+)$/gm)].map(([, path]) => path);
  assert.ok(printed.length > 0, `Expected the hook to print where its log is, in:\n${output}`);
  assert.ok(printed.every((path) => path === printed[0]), `Expected the hook to print one log path, in:\n${output}`);
  return { status, output, log: printed[0] };
}

// The starts and ends of the checks written to the given file so far, in order.
const checksIn = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);

async function until(what: string, holds: () => boolean) {
  for (let tries = 0; tries < 500; tries += 1) {
    if (holds()) return;
    await new Promise((done) => setTimeout(done, 20));
  }
  assert.fail(`Expected ${what} within 10 seconds`);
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

test("without flock, two commits at the same time from two worktrees say that they run without the lock, and each leave a log holding only their own check's output, in their own worktree's git folder", async () => {
  const { worktrees: [first, second] } = repository("two-worktrees", ["first", "second"]);
  const together = { ...noFlock, CHECKS: join(scratch, "two-worktrees", "checks"), MEET: "2" };
  const [one, two] = await Promise.all([runHook(first, "run-one", 1, together), runHook(second, "run-two", 1, together)]);
  assert.deepEqual(checksIn(together.CHECKS).map((line) => line.split(" ")[1]), ["starts", "starts", "ends", "ends"], "Expected the two checks to overlap");
  for (const run of [one, two]) assert.match(run.output, /^pre-commit: flock is not installed, so this check does not wait for the checks of other commits\.$/m);
  assert.equal(one.status, 1);
  assert.equal(two.status, 1);
  assert.notEqual(one.log, two.log);
  assertOwnLog(one, "run-one", "run-two", first);
  assertOwnLog(two, "run-two", "run-one", second);
});

test("without flock, two commits at the same time in one worktree each print their own log's path, and each log and failure summary holds only that run's check", async () => {
  const { worktrees: [worktree] } = repository("one-worktree", ["shared"]);
  const together = { ...noFlock, CHECKS: join(scratch, "one-worktree", "checks"), MEET: "2" };
  const [one, two] = await Promise.all([runHook(worktree, "run-one", 1, together), runHook(worktree, "run-two", 1, together)]);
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

// Runs the hook with the real npm on this repository's own check script, whose server and household groups are the given
// commands and whose other groups pass.
function runGroups(name: string, server: string, household: string): Promise<Run> {
  const { main } = repository(name, []);
  const { check } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
  const others = Object.fromEntries(check.split(" ").slice(2).map((group: string) => [`check:${group}`, "echo passed"]));
  const scripts = { check, ...others, "check:server": server, "check:household": household };
  writeFileSync(join(main, "package.json"), JSON.stringify({ name: "groups", version: "0.0.0", private: true, scripts }));
  cpSync(fileURLToPath(new URL("../scripts", import.meta.url)), join(main, "scripts"), { recursive: true });
  return runHook(main, name, 0, { PATH: process.env.PATH ?? "" });
}

const outOfTime = "timeout --signal=TERM --kill-after=10s 0.2s sleep 20";

test("when a group runs out of time, the commit is refused with exit status 124 and the hook names that group alone", async () => {
  const server = await runGroups("server-out-of-time", outOfTime, "echo household ran");
  assert.equal(server.status, 124, server.output);
  assert.match(server.output, /^pre-commit: check:server ran out of time\.$/m);
  assert.doesNotMatch(server.output, /check:household/);
  const household = await runGroups("household-out-of-time", "echo server ran", outOfTime);
  assert.equal(household.status, 124, household.output);
  assert.match(household.output, /^pre-commit: check:household ran out of time\.$/m);
  assert.doesNotMatch(household.output, /check:server/);
});

test("when one group fails and the other runs out of time, the commit is refused with the first one's exit status, and the hook names both and shows the failing test", async () => {
  const run = await runGroups("both-fail", "echo 'not ok 1 - broken'; exit 7", outOfTime);
  assert.equal(run.status, 7, run.output);
  assert.match(run.output, /^not ok 1 - broken$/m);
  assert.match(run.output, /^pre-commit: check:server failed with exit status 7\.$/m);
  assert.match(run.output, /^pre-commit: check:household ran out of time\.$/m);
});

test("when a group fails, the commit is refused with that group's exit status and nothing is said of time", async () => {
  const run = await runGroups("server-fails", "echo 'not ok 1 - broken'; exit 7", "echo household ran");
  assert.equal(run.status, 7, run.output);
  assert.match(run.output, /^not ok 1 - broken$/m);
  assert.doesNotMatch(run.output, /ran out of time/);
});

test("a check that exits with status 124 without naming a group is still reported as out of time", async () => {
  const { main } = repository("no-group", []);
  const run = await runHook(main, "run-main", 124);
  assert.equal(run.status, 124);
  assert.match(run.output, /^pre-commit: the check ran out of time\.$/m);
});

const waiting = /^pre-commit: waiting up to (\S+) s for the check of another commit to end \(it holds .+\)\.$/m;

test("two commits at the same time from two worktrees run their checks one after the other: the second says that it waits before its check starts, and is refused with its own check's status", async () => {
  const { worktrees: [first, second] } = repository("in-turn", ["first", "second"]);
  const CHECKS = join(scratch, "in-turn", "checks");
  const one = runHook(first, "run-one", 0, { CHECKS, CHECK_SECONDS: "1" });
  await until("the first check to start", () => checksIn(CHECKS).length === 1);
  const two = await runHook(second, "run-two", 3, { CHECKS });
  assert.deepEqual(checksIn(CHECKS), ["run-one starts", "run-one ends", "run-two starts", "run-two ends"]);
  assert.equal(two.status, 3);
  assert.equal(two.output.match(waiting)?.[1], "1800", `Expected the second commit to say that it waits up to 30 minutes, in:\n${two.output}`);
  assert.ok(two.output.search(waiting) < two.output.indexOf("running npm run check"), two.output);
  const { status, output } = await one;
  assert.equal(status, 0);
  assert.doesNotMatch(output, /waiting|flock/);
});

test("a commit in another repository does not wait", async () => {
  const [{ main: busy }, { main: other }] = [repository("busy", []), repository("other", [])];
  const CHECKS = join(scratch, "busy", "checks");
  const held = startHook(busy, "run-busy", { CHECKS, CHECK_SECONDS: "60" });
  await until("the first check to start", () => checksIn(CHECKS).length === 1);
  const run = await runHook(other, "run-other");
  process.kill(-held.child.pid!, "SIGKILL");
  assert.equal(run.status, 0);
  assert.doesNotMatch(run.output, /waiting/);
});

test("a commit that waits longer than its bound is refused with exit status 75, says why and never starts its check", async () => {
  const { worktrees: [first, second] } = repository("too-long", ["first", "second"]);
  const CHECKS = join(scratch, "too-long", "checks");
  const held = startHook(first, "run-one", { CHECKS, CHECK_SECONDS: "60" });
  await until("the first check to start", () => checksIn(CHECKS).length === 1);
  const { status, output } = await startHook(second, "run-two", { CHECKS, PRE_COMMIT_LOCK_WAIT: "0.3" }).ended;
  process.kill(-held.child.pid!, "SIGKILL");
  assert.equal(status, 75, output);
  assert.match(output, /^pre-commit: refused, as the check of another commit still held the lock after 0\.3 s\. No test ran; commit again when that check has ended\.$/m);
  assert.doesNotMatch(output, /running npm run check/);
  assert.deepEqual(checksIn(CHECKS), ["run-one starts"]);
});

// The bound of a commit that should not wait at all, so that one that does is refused soon.
const briefWait = { PRE_COMMIT_LOCK_WAIT: "2" };

test("a process that a check leaves running does not hold the lock", async () => {
  const { main } = repository("left-behind", []);
  const LEFT_BEHIND = join(scratch, "left-behind", "process");
  await runHook(main, "run-one", 0, { LEFT_BEHIND });
  const left = Number(readFileSync(LEFT_BEHIND, "utf8"));
  const next = await runHook(main, "run-two", 0, briefWait);
  assert.ok(process.kill(left, "SIGKILL"), "Expected the process still running when the next commit had ended");
  assert.equal(next.status, 0);
  assert.doesNotMatch(next.output, /waiting/);
});

for (const signal of ["SIGTERM", "SIGKILL"] as const) {
  test(`a hook killed by ${signal} while its check runs does not hold the lock`, async () => {
    const { main } = repository(`killed-${signal}`, []);
    const CHECKS = join(scratch, `killed-${signal}`, "checks");
    const killed = startHook(main, "run-one", { CHECKS, CHECK_SECONDS: "60" });
    await until("the check to start", () => checksIn(CHECKS).length === 1);
    killed.child.kill(signal);
    await killed.ended;
    const next = await runHook(main, "run-two", 0, briefWait);
    process.kill(-killed.child.pid!, "SIGKILL");
    assert.equal(next.status, 0);
    assert.doesNotMatch(next.output, /waiting/);
  });
}
