// npm run ci:wait (#332): the parsing of what the gh CLI gives back, and the wait itself with gh answered from fixtures.
// No test here calls GitHub. The fixtures are cut down from real runs of this repository's CI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { browserStepSeconds, failingTests, runSummary, waitForCi, GhError, type GhRunner, type Job, type Run } from "../scripts/ci-wait.ts";

// gh run view --log-failed: each line is the job, the step and the line as the runner printed it, after its timestamp.
// A Node 22 job prints TAP, with "not ok" lines; a Node 24 job prints the spec reporter's summary of failing tests.
const failedLog = [
  "firefox (22, connection-and-dark)\tBrowser tests without WAN access\t﻿2026-12-10T06:34:28.1186731Z # Subtest: the wall display reconnects",
  "firefox (22, connection-and-dark)\tBrowser tests without WAN access\t2026-12-10T06:34:28.1186983Z ok 5 - the wall display reconnects",
  "firefox (22, connection-and-dark)\tBrowser tests without WAN access\t2026-12-10T06:34:44.3051759Z # Subtest: in a dark colour scheme every page is drawn in the dark theme",
  "firefox (22, connection-and-dark)\tBrowser tests without WAN access\t2026-12-10T06:34:44.3052000Z     # Subtest: the setup page",
  "firefox (22, connection-and-dark)\tBrowser tests without WAN access\t2026-12-10T06:34:44.3052100Z     not ok 1 - the setup page",
  "firefox (22, connection-and-dark)\tBrowser tests without WAN access\t2026-12-10T06:34:44.3057114Z not ok 6 - in a dark colour scheme every page is drawn in the dark theme",
  "firefox (22, connection-and-dark)\tBrowser tests without WAN access\t2026-12-10T06:34:44.3058382Z   ---",
  "firefox (22, connection-and-dark)\tBrowser tests without WAN access\t2026-12-10T06:34:44.3058679Z   duration_ms: 16036.128452",
  "newer-node (current)\tTypecheck and application tests\t2026-12-10T06:32:45.9670734Z \u001b[31m✖ every wall page is rendered byte for byte as it is recorded \u001b[90m(641.560361ms)\u001b[39m\u001b[39m",
  "newer-node (current)\tTypecheck and application tests\t2026-12-10T06:32:46.6608948Z ℹ duration_ms 76159.615055",
  "newer-node (current)\tTypecheck and application tests\t2026-12-10T06:32:46.6658361Z \u001b[31m✖ failing tests:\u001b[39m",
  "newer-node (current)\tTypecheck and application tests\t2026-12-10T06:32:46.6658625Z ",
  "newer-node (current)\tTypecheck and application tests\t2026-12-10T06:32:46.6658889Z test at test/wall-contract.test.ts:27:1",
  "newer-node (current)\tTypecheck and application tests\t2026-12-10T06:32:46.6659509Z \u001b[31m✖ every wall page is rendered byte for byte as it is recorded \u001b[90m(641.560361ms)\u001b[39m\u001b[39m",
  "newer-node (current)\tTypecheck and application tests\t2026-12-10T06:32:46.6660470Z   AssertionError [ERR_ASSERTION]: A rendering differs from what is recorded in wall-pages/.",
  "newer-node (current)\tTypecheck and application tests\t2026-12-10T06:32:46.6661121Z   + actual - expected",
  "newer-node (current)\tTypecheck and application tests\t2026-12-10T06:32:46.6670000Z test at test/wall-contract.test.ts:40:1",
  "newer-node (current)\tTypecheck and application tests\t2026-12-10T06:32:46.6673369Z \u001b[31m✖ each change reply is byte for byte what is recorded \u001b[90m(12.5ms)\u001b[39m\u001b[39m",
  "kiosk autostart (arm64)\tRun the kiosk session\t2026-12-13T07:59:30.0000000Z Error: the session did not start",
].join("\n");

function step(name: string, startedAt: string, completedAt: string, conclusion = "success") {
  return { name, status: "completed", conclusion, startedAt, completedAt };
}

function job(name: string, conclusion: string, steps: Job["steps"] = []): Job {
  return { name, status: "completed", conclusion, url: `https://github.com/jobs/${encodeURIComponent(name)}`, steps };
}

const firefoxEvents = job("firefox (22, events)", "success", [
  step("Install Node dependencies", "2026-12-13T07:59:16Z", "2026-12-13T07:59:30Z"),
  step("Browser tests without WAN access", "2026-12-13T08:00:01Z", "2026-12-13T08:03:13Z"),
]);
const passingRun: Run = {
  databaseId: 49084395091, status: "completed", conclusion: "success", headSha: "0123456789abcdef", url: "https://github.com/runs/1",
  jobs: [job("checks (22)", "success"), firefoxEvents],
};
const failingRun: Run = {
  ...passingRun, conclusion: "failure",
  jobs: [
    job("checks (22)", "success"), firefoxEvents,
    job("firefox (22, connection-and-dark)", "failure", [step("Browser tests without WAN access", "2026-12-13T08:00:00Z", "2026-12-13T08:04:05Z", "failure")]),
    job("newer-node (current)", "failure"), job("kiosk autostart (arm64)", "failure"),
  ],
};

test("the failing tests of each job are read from the log of its failed steps: TAP's not ok lines with their nesting, and the spec reporter's summary of failing tests without durations", () => {
  assert.deepEqual(Object.fromEntries(failingTests(failedLog)), {
    "firefox (22, connection-and-dark)": [
      "    not ok 1 - the setup page",
      "not ok 6 - in a dark colour scheme every page is drawn in the dark theme",
    ],
    "newer-node (current)": [
      "✖ every wall page is rendered byte for byte as it is recorded",
      "✖ each change reply is byte for byte what is recorded",
    ],
  });
});

test("the duration of a Firefox job's Browser tests step is read from its start and its end, and a step still running has none", () => {
  assert.equal(browserStepSeconds(firefoxEvents), 192);
  assert.equal(browserStepSeconds(job("checks (22)", "success")), undefined);
  assert.equal(browserStepSeconds({ ...firefoxEvents, steps: [{ ...firefoxEvents.steps[1], status: "in_progress", completedAt: "0001-01-01T00:00:00Z" }] }), undefined);
});

test("a run whose every job succeeded is summed up with each job's conclusion and each Firefox step's duration, and succeeds", () => {
  const { lines, succeeded } = runSummary(passingRun, new Map());

  assert.equal(succeeded, true);
  assert.deepEqual(lines, [
    "CI run 49084395091 for 0123456 completed: success (https://github.com/runs/1)",
    "  success  checks (22)",
    "  success  firefox (22, events)",
    "Browser tests step of each Firefox job:",
    "  192 s  firefox (22, events)",
  ]);
});

test("a run with a failed job is summed up with the failing tests of each failed job, or where to look when its log names none, and fails", () => {
  const { lines, succeeded } = runSummary(failingRun, failingTests(failedLog));

  assert.equal(succeeded, false);
  assert.deepEqual(lines, [
    "CI run 49084395091 for 0123456 completed: failure (https://github.com/runs/1)",
    "  success  checks (22)",
    "  success  firefox (22, events)",
    "  failure  firefox (22, connection-and-dark)",
    "  failure  newer-node (current)",
    "  failure  kiosk autostart (arm64)",
    "Browser tests step of each Firefox job:",
    "  192 s  firefox (22, events)",
    "  245 s  firefox (22, connection-and-dark)",
    "Failing tests:",
    "  firefox (22, connection-and-dark):",
    "        not ok 1 - the setup page",
    "    not ok 6 - in a dark colour scheme every page is drawn in the dark theme",
    "  newer-node (current):",
    "    ✖ every wall page is rendered byte for byte as it is recorded",
    "    ✖ each change reply is byte for byte what is recorded",
    "  kiosk autostart (arm64):",
    "    no failing node:test test in its log: https://github.com/jobs/kiosk%20autostart%20(arm64)",
  ]);
});

test("a job that was skipped or cancelled is not a success", () => {
  assert.equal(runSummary({ ...passingRun, jobs: [job("checks (22)", "success"), job("container", "skipped")] }, new Map()).succeeded, false);
});

/** gh answered from fixtures, each call recorded: the answer is chosen by the command's first two words, or by those and --log-failed. */
function fakeGh(answers: Record<string, string | (() => string)>) {
  const calls: string[][] = [];
  const gh: GhRunner = (args) => {
    calls.push(args);
    const command = args.slice(0, 2).join(" ");
    const answer = (args.includes("--log-failed") ? answers[`${command} --log-failed`] : undefined) ?? answers[command];
    if (answer === undefined) throw new Error(`gh ${args.join(" ")} failed`);
    return typeof answer === "function" ? answer() : answer;
  };
  return { gh, calls };
}

const quietClock = () => ({ printed: [] as string[], slept: [] as number[] });

test("a pull request that conflicts with its base gives the message naming the base and a failure at once, without looking for a run", async () => {
  const { gh, calls } = fakeGh({
    "pr view": JSON.stringify({ number: 302, mergeable: "CONFLICTING", baseRefName: "main", headRefOid: "0123456789abcdef", state: "OPEN" }),
  });
  const seen = quietClock();

  const succeeded = await waitForCi("302", { gh, timeoutSeconds: 3000, print: (line) => seen.printed.push(line), sleep: async (s) => { seen.slept.push(s); } });

  assert.equal(succeeded, false);
  assert.deepEqual(seen.printed, ["no CI: the PR conflicts with main"]);
  assert.deepEqual(calls.map((args) => args.slice(0, 2).join(" ")), ["pr view"]);
  assert.deepEqual(seen.slept, []);
});

test("a branch's run is found by its pull request's head commit and polled every 30 seconds until it completes, then summed up", async () => {
  let views = 0;
  const { gh, calls } = fakeGh({
    "pr view": JSON.stringify({ number: 340, mergeable: "MERGEABLE", baseRefName: "main", headRefOid: "0123456789abcdef", state: "OPEN" }),
    "run list": JSON.stringify([
      { databaseId: 49084395000, createdAt: "2026-12-13T07:00:00Z" },
      { databaseId: 49084395091, createdAt: "2026-12-13T07:56:26Z" },
    ]),
    "run view": () => JSON.stringify(++views < 3 ? { ...passingRun, status: "in_progress", conclusion: "" } : passingRun),
  });
  const seen = quietClock();

  const succeeded = await waitForCi("ticket-retro-tooling", {
    gh, timeoutSeconds: 3000, print: (line) => seen.printed.push(line), sleep: async (s) => { seen.slept.push(s); },
  });

  assert.equal(succeeded, true);
  assert.deepEqual(seen.slept, [30, 30]);
  assert.ok(calls.some((args) => args[0] === "run" && args[1] === "list" && args.includes("0123456789abcdef")));
  assert.ok(calls.filter((args) => args[0] === "run" && args[1] === "view").every((args) => args.includes("49084395091")));
  assert.equal(seen.printed.at(-1), "  192 s  firefox (22, events)");
});

test("a wait that reaches its timeout before the run completes says so and fails", async () => {
  const { gh } = fakeGh({ "run view": JSON.stringify({ ...passingRun, status: "in_progress", conclusion: "" }) });
  const seen = quietClock();

  const succeeded = await waitForCi("49084395091", {
    gh, timeoutSeconds: 60, print: (line) => seen.printed.push(line), sleep: async (s) => { seen.slept.push(s); },
  });

  assert.equal(succeeded, false);
  assert.deepEqual(seen.slept, [30, 30]);
  assert.ok(seen.printed.includes("Timed out after 60 s with the run still in_progress."), seen.printed.join("\n"));
});

// What gh 2.106.0 printed when each of these was brought about; it exits 1 for all of them. The rate limit is as GitHub words it.
const api = "https://api.github.com/repos/openskyframe/openskyframe";
const otherErrors = {
  "a refused sign-in": `failed to get run: HTTP 401: Bad credentials (${api}/actions/runs/49084395091?exclude_pull_requests=true)\nTry authenticating with:  gh auth login -h github.com`,
  "a run that is not found": `failed to get run: HTTP 404: Not Found (${api}/actions/runs/49084395091?exclude_pull_requests=true)`,
  "a rate limit": `failed to get run: HTTP 403: API rate limit exceeded for user ID 1. (${api}/actions/runs/49084395091?exclude_pull_requests=true)`,
  "a certificate that is not trusted": `failed to get run: Get "${api}/actions/runs/49084395091?exclude_pull_requests=true": tls: failed to verify certificate: x509: certificate signed by unknown authority`,
};

const fails = (message: string) => () => { throw new GhError(message); };

/** A wait with gh answered from fixtures: its result, the lines it printed, the sleeps it took and the calls it made. */
async function waitWith(target: string, answers: Parameters<typeof fakeGh>[0], timeoutSeconds = 3000) {
  const { gh, calls } = fakeGh(answers);
  const seen = quietClock();
  const succeeded = await waitForCi(target, { gh, timeoutSeconds, print: (line) => seen.printed.push(line), sleep: async (s) => { seen.slept.push(s); } });
  return { ...seen, succeeded, calls };
}

for (const [name, message] of Object.entries(otherErrors)) {
  test(`${name} ends the wait at once with gh's own message, and fails`, async () => {
    const { succeeded, printed, slept } = await waitWith("49084395091", { "run view": fails(message) });

    assert.equal(succeeded, false);
    assert.deepEqual(printed, [message]);
    assert.deepEqual(slept, []);
  });
}

test("a refused sign-in while the pull request is looked up ends the wait with gh's own message, not as a pull request that does not exist", async () => {
  const message = "HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login -h github.com";
  const { succeeded, printed, slept } = await waitWith("340", { "pr view": fails(message) });

  assert.equal(succeeded, false);
  assert.deepEqual(printed, [message]);
  assert.deepEqual(slept, []);
});

const missingPullRequest = "GraphQL: Could not resolve to a PullRequest with the number of 99999. (repository.pullRequest)";
const branchWithoutPullRequest = 'no pull requests found for branch "ticket-retro-tooling"';
const runs = JSON.stringify([{ databaseId: 49084395091, createdAt: "2026-12-13T07:56:26Z" }]);

test("a pull request that does not exist is said at once, and fails", async () => {
  const { succeeded, printed, slept } = await waitWith("99999", { "pr view": fails(missingPullRequest) });

  assert.equal(succeeded, false);
  assert.deepEqual(printed, ["No pull request #99999."]);
  assert.deepEqual(slept, []);
});

test("a branch without a pull request is waited for by its latest commit", async () => {
  const { succeeded, calls } = await waitWith("ticket-retro-tooling", {
    "pr view": fails(branchWithoutPullRequest),
    "api repos/{owner}/{repo}/commits/ticket-retro-tooling": "0123456789abcdef\n",
    "run list": runs,
    "run view": JSON.stringify(passingRun),
  });

  assert.equal(succeeded, true);
  assert.ok(calls.some((args) => args[1] === "list" && args.includes("0123456789abcdef")));
});

// Brought about with no route, a proxy that refuses, resets, cuts or never answers, and a name that does not resolve.
const connectionErrors = [
  "dial tcp 192.0.2.1:443: connect: network is unreachable",
  "dial tcp 192.0.2.1:443: connect: no route to host",
  "dial tcp 192.0.2.1:443: i/o timeout",
  "dial tcp 192.0.2.1:443: connect: connection timed out",
  "proxyconnect tcp: dial tcp 127.0.0.1:1: connect: connection refused",
  "read tcp 192.0.2.2:58246->192.0.2.1:443: read: connection reset by peer",
  "net/http: TLS handshake timeout",
  "EOF",
  "unexpected EOF",
].map((reason) => `failed to get run: Get "${api}/actions/runs/49084395091?exclude_pull_requests=true": ${reason}`)
  // A connection lost after the request was sent, or while the answer was read, comes without the request.
  .concat([
    `failed to get run: Get "${api}/actions/runs/49084395091?exclude_pull_requests=true": http2: client connection lost`,
    `failed to get run: Get "${api}/actions/runs/49084395091?exclude_pull_requests=true": context deadline exceeded (Client.Timeout exceeded while awaiting headers)`,
    "unexpected EOF",
    "failed to get run log: unexpected EOF",
    "failed to get run: read tcp 192.0.2.2:58246->192.0.2.1:443: read: connection reset by peer",
    "http2: client connection lost",
    "failed to get jobs: http2: client connection lost",
    "failed to get jobs: context deadline exceeded",
    "context deadline exceeded (Client.Timeout or context cancellation while reading body)",
    "write tcp 192.0.2.2:58246->192.0.2.1:443: write: broken pipe",
  ])
  .concat("error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com");

/** The answers of a wait for a branch without a pull request whose run fails, which makes every gh call a wait has. */
const everyCall = {
  "pr view": fails(branchWithoutPullRequest),
  "api repos/{owner}/{repo}/commits/ticket-retro-tooling": "0123456789abcdef\n",
  "run list": runs,
  "run view": JSON.stringify(failingRun),
  "run view --log-failed": failedLog,
};

/** Answers with a connection error as often as given, and then with the answer given. */
function afterLosses(answer: string | (() => string), losses: number, message = connectionErrors[0]) {
  return () => {
    if (losses-- > 0) throw new GhError(message);
    return typeof answer === "function" ? answer() : answer;
  };
}

for (const message of connectionErrors) {
  const [firstLine] = message.split("\n");
  test(`a lost connection is retried every 30 seconds until it is back, and said once: ${firstLine.replace(/.*": /, "")}`, async () => {
    const { succeeded, printed, slept } = await waitWith("49084395091", { "run view": afterLosses(JSON.stringify(passingRun), 3, message) });

    assert.equal(succeeded, true);
    assert.deepEqual(slept, [30, 30, 30]);
    assert.equal(printed[0], `No connection to GitHub, retrying every 30 s: ${firstLine}`);
    assert.deepEqual(printed.slice(1), runSummary(passingRun, new Map()).lines);
  });
}

for (const [call, answer] of Object.entries(everyCall)) {
  test(`a connection lost during gh ${call} is waited out, and the wait ends as it would have`, async () => {
    const { succeeded, printed, slept } = await waitWith("ticket-retro-tooling", { ...everyCall, [call]: afterLosses(answer, 1) });

    assert.equal(succeeded, false);
    assert.deepEqual(slept, [30]);
    assert.match(printed[0], /^No connection to GitHub, retrying every 30 s: /);
    assert.deepEqual(printed.slice(1), runSummary(failingRun, failingTests(failedLog)).lines);
  });
}

test("a connection that stays lost ends the wait at its timeout with gh's error, and fails", async () => {
  const [message] = connectionErrors;
  const { succeeded, printed, slept } = await waitWith("340", { "pr view": fails(message) }, 60);

  assert.equal(succeeded, false);
  assert.deepEqual(slept, [30, 30]);
  assert.deepEqual(printed, [
    `No connection to GitHub, retrying every 30 s: ${message}`,
    `Timed out after 60 s without a connection to GitHub: ${message}`,
  ]);
});

for (const [name, message] of Object.entries({ "with an error of gh's own": otherErrors["a rate limit"], "over a connection that stays lost": "failed to get run log: unexpected EOF" })) {
  test(`a failed run whose log cannot be read, ${name}, gives each job's conclusion before gh's error, and fails`, async () => {
    const { succeeded, printed } = await waitWith("49084395091", { "run view": JSON.stringify(failingRun), "run view --log-failed": fails(message) }, 30);

    assert.equal(succeeded, false);
    for (const { name: job, conclusion } of failingRun.jobs) {
      assert.ok(printed.slice(0, -1).some((line) => line.endsWith(`  ${job}`) && line.includes(conclusion)), `Expected ${job} ${conclusion} in:\n${printed.join("\n")}`);
    }
    assert.ok(printed.at(-1)!.endsWith(message), printed.join("\n"));
    assert.ok(!printed.includes("Failing tests:"), "Expected nothing said of failing tests, whose log was not read");
  });
}

test("the command ends with a failure and gh's own message, without a stack trace, when gh fails", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "ci-wait-"));
  t.after(() => rmSync(directory, { recursive: true }));
  writeFileSync(join(directory, "gh"), "#!/bin/sh\necho 'failed to get run: HTTP 404: Not Found' >&2\nexit 1\n", { mode: 0o755 });

  const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/ci-wait.ts", import.meta.url)), "49084395091"], {
    encoding: "utf8", timeout: 20_000, env: { ...process.env, PATH: `${directory}:${process.env.PATH}` },
  });

  assert.equal(status, 1);
  assert.equal(stdout, "failed to get run: HTTP 404: Not Found\n");
  assert.equal(stderr, "");
});
