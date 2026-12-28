// Waits for the CI of a pull request, a branch or a workflow run, then sums it up (#332):
//
//   npm run ci:wait -- <branch|pr-number|run-id> [timeout-seconds]
//
// A number of up to 7 digits is a pull request, a longer one a run. A pull request, or a branch whose pull request,
// that conflicts with its base gets no CI from GitHub: that is said at once. Otherwise the latest run for the head
// commit is polled with `gh run view --json` every 30 seconds, up to the timeout (3000 seconds by default), and then
// each job's conclusion, each Firefox job's "Browser tests" step duration and each failed job's failing node:test
// tests are printed. A lost connection to GitHub is retried at the same interval, up to the same timeout; any other
// error of gh ends the wait with gh's own message. The exit status is 0 only when every job succeeded.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export interface Step { name: string; status: string; conclusion: string; startedAt: string; completedAt: string }
export interface Job { name: string; status: string; conclusion: string; url: string; steps: Step[] }
export interface Run { databaseId: number; status: string; conclusion: string; headSha: string; url: string; jobs: Job[] }
interface PullRequest { number: number; state: string; mergeable: string; baseRefName: string; headRefOid: string }

/** A gh command that failed; the message is what gh printed about it. */
export class GhError extends Error {}

/** Runs the gh CLI with the arguments given and gives back what it printed; throws a GhError when it fails. */
export type GhRunner = (args: string[]) => string;

export interface WaitOptions {
  gh: GhRunner;
  timeoutSeconds: number;
  print: (line: string) => void;
  /** Waits the seconds given. The wait's time is counted as the sum of these, so a fake one makes no test wait. */
  sleep: (seconds: number) => Promise<void>;
}

const pollSeconds = 30;
const browserStep = /^Browser tests/;

const colour = /\u001b\[[0-9;]*m/g;

/**
 * The failing tests in the log of a run's failed steps (`gh run view --log-failed`), by job, in the order the log
 * names them: TAP's `not ok` lines as printed, with the indentation that shows a subtest's nesting, and the tests in
 * the spec reporter's summary of failing tests, without their durations.
 */
export function failingTests(log: string) {
  const byJob = new Map<string, string[]>();
  const inSummary = new Set<string>();
  for (const line of log.split("\n")) {
    const [job, , stamped] = line.split("\t");
    if (stamped === undefined) continue;
    const text = stamped.replace(/^﻿?\S+ ?/, "").replace(colour, "");
    if (/^✖ failing tests:/.test(text)) {
      inSummary.add(job);
      continue;
    }
    const tap = /^\s*not ok \d+ - .*/.exec(text)?.[0];
    const spec = inSummary.has(job) ? /^✖ (.*?)(?: \([\d.]+m?s\))?$/.exec(text)?.[1] : undefined;
    const name = tap ?? (spec === undefined ? undefined : `✖ ${spec}`);
    if (name === undefined) continue;
    const names = byJob.get(job) ?? [];
    if (!names.includes(name)) names.push(name);
    byJob.set(job, names);
  }
  return byJob;
}

/** The seconds a Firefox job's "Browser tests" step took, or nothing when the job has no such step or it has not ended. */
export function browserStepSeconds(job: Job) {
  const step = job.steps.find(({ name }) => browserStep.test(name));
  if (!step || step.status !== "completed") return undefined;
  return Math.round((Date.parse(step.completedAt) - Date.parse(step.startedAt)) / 1000);
}

/**
 * The lines that sum up a run, and whether every job of it succeeded. Without the failing tests, as when the log could
 * not be read, nothing is said of them.
 */
export function runSummary(run: Run, failing?: Map<string, string[]>) {
  const lines = [`CI run ${run.databaseId} for ${run.headSha.slice(0, 7)} ${run.status}: ${run.conclusion || "no conclusion"} (${run.url})`];
  for (const job of run.jobs) lines.push(`  ${(job.conclusion || job.status).padEnd(7)}  ${job.name}`);

  const firefox = run.jobs.filter(({ name }) => name.startsWith("firefox"));
  if (firefox.length > 0) {
    lines.push("Browser tests step of each Firefox job:");
    for (const job of firefox) {
      const seconds = browserStepSeconds(job);
      lines.push(`  ${seconds === undefined ? "not ended" : `${seconds} s`}  ${job.name}`);
    }
  }

  const failed = run.jobs.filter(({ conclusion }) => conclusion === "failure");
  if (failing && failed.length > 0) {
    lines.push("Failing tests:");
    for (const job of failed) {
      lines.push(`  ${job.name}:`);
      const names = failing.get(job.name) ?? [];
      if (names.length === 0) lines.push(`    no failing node:test test in its log: ${job.url}`);
      for (const name of names) lines.push(`    ${name}`);
    }
  }
  const succeeded = run.jobs.length > 0 && run.jobs.every(({ conclusion }) => conclusion === "success");
  return { lines, succeeded };
}

/** What gh prints when a number is no pull request's, and when a branch has none. */
const noPullRequest = /^(?:GraphQL: Could not resolve to a PullRequest with the number of |no pull requests found for branch ")/;

/**
 * What gh prints when it has no connection to GitHub: the network's reason, after the request that failed or, when the
 * connection is lost while the answer is read, without it; or the host whose name could not be looked up. It exits 1 for
 * these as for every other error, and an answer from GitHub, a certificate that is not trusted included, reads
 * differently. A bare EOF counts only after its request, as gh could also mean the end of something else by it.
 */
const connectionLost = new RegExp(
  "(?:^|: )(?:network is unreachable|no route to host|connection refused|connection reset by peer|connection timed out" +
  "|i/o timeout|TLS handshake timeout|unexpected EOF|http2: client connection lost|broken pipe" +
  '|context deadline exceeded(?: \\([^()]*\\))?)$|(?:Get|Post) "https://[^"]+": (?:.*: )?EOF$|^error connecting to ',
);

const json = <T>(text: string) => JSON.parse(text) as T;

/** gh as a wait runs it: a lost connection is waited out. */
type PatientGh = (args: string[]) => Promise<string>;

async function pullRequest(gh: PatientGh, target: string): Promise<PullRequest | undefined> {
  try {
    return json<PullRequest>(await gh(["pr", "view", target, "--json", "number,state,mergeable,baseRefName,headRefOid"]));
  } catch (error) {
    if (error instanceof GhError && noPullRequest.test(error.message)) return undefined;
    throw error;
  }
}

async function latestRun(gh: PatientGh, sha: string) {
  const runs = json<{ databaseId: number; createdAt: string }[]>(await gh(["run", "list", "--commit", sha, "--json", "databaseId,createdAt", "--limit", "20"]));
  return runs.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.databaseId;
}

/** Waits for the CI of a pull request, a branch or a run as the comment at the top says; true when every job succeeded. */
export async function waitForCi(target: string, options: WaitOptions) {
  try {
    return await followCi(target, options);
  } catch (error) {
    if (!(error instanceof GhError)) throw error;
    options.print(error.message);
    return false;
  }
}

async function followCi(target: string, { gh: runGh, timeoutSeconds, print, sleep }: WaitOptions) {
  let waited = 0;
  const conflicts = (pr: PullRequest | undefined) => {
    if (pr?.mergeable !== "CONFLICTING") return false;
    print(`no CI: the PR conflicts with ${pr.baseRefName}`);
    return true;
  };
  const wait = async () => {
    await sleep(pollSeconds);
    waited += pollSeconds;
  };
  const gh: PatientGh = async (args) => {
    for (let retrying = false; ; retrying = true) {
      try {
        return runGh(args);
      } catch (error) {
        if (!(error instanceof GhError && connectionLost.test(error.message))) throw error;
        const [reason] = error.message.split("\n");
        if (waited >= timeoutSeconds) throw new GhError(`Timed out after ${waited} s without a connection to GitHub: ${reason}`);
        if (!retrying) print(`No connection to GitHub, retrying every ${pollSeconds} s: ${reason}`);
        await wait();
      }
    }
  };

  let runId = /^\d{8,}$/.test(target) ? Number(target) : undefined;
  let pr = runId === undefined ? await pullRequest(gh, target) : undefined;
  if (conflicts(pr)) return false;
  if (runId === undefined && !pr && /^\d+$/.test(target)) {
    print(`No pull request #${target}.`);
    return false;
  }
  const sha = runId === undefined ? pr?.headRefOid ?? (await gh(["api", `repos/{owner}/{repo}/commits/${target}`, "--jq", ".sha"])).trim() : undefined;

  for (;;) {
    if (runId === undefined && sha !== undefined) runId = await latestRun(gh, sha);
    if (runId !== undefined) {
      const run = json<Run>(await gh(["run", "view", String(runId), "--json", "databaseId,status,conclusion,headSha,url,jobs"]));
      if (run.status === "completed") {
        const failedJob = run.jobs.some(({ conclusion }) => conclusion === "failure");
        let failing = new Map<string, string[]>();
        try {
          if (failedJob) failing = failingTests(await gh(["run", "view", String(runId), "--log-failed"]));
        } catch (error) {
          // The jobs' conclusions are known, whatever became of the log.
          for (const line of runSummary(run).lines) print(line);
          throw error;
        }
        const { lines, succeeded } = runSummary(run, failing);
        for (const line of lines) print(line);
        return succeeded;
      }
      if (waited >= timeoutSeconds) {
        for (const line of runSummary(run, new Map()).lines) print(line);
        print(`Timed out after ${waited} s with the run still ${run.status}.`);
        return false;
      }
    } else if (waited >= timeoutSeconds) {
      print(`Timed out after ${waited} s with no run for ${sha}.`);
      return false;
    }
    await wait();
    // GitHub works out whether a pull request conflicts after a push, and says UNKNOWN until it has.
    if (pr?.mergeable === "UNKNOWN") {
      pr = await pullRequest(gh, target);
      if (conflicts(pr)) return false;
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [target, timeout] = process.argv.slice(2);
  if (!target || (timeout !== undefined && !/^\d+$/.test(timeout))) {
    process.stderr.write("Usage: npm run ci:wait -- <branch|pr-number|run-id> [timeout-seconds]\n");
    process.exit(2);
  }
  const succeeded = await waitForCi(target, {
    gh: (args) => {
      try {
        return execFileSync("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
      } catch (error) {
        const { stderr, message } = error as Error & { stderr?: string };
        throw new GhError(stderr?.trim() || message);
      }
    },
    timeoutSeconds: timeout === undefined ? 3000 : Number(timeout),
    print: (line) => process.stdout.write(line + "\n"),
    sleep: (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000)),
  });
  process.exit(succeeded ? 0 : 1);
}
