// npm run ci:wait (#332): the parsing of what the gh CLI gives back, and the wait itself with gh answered from fixtures.
// No test here calls GitHub. The fixtures are cut down from real runs of this repository's CI.
import assert from "node:assert/strict";
import { test } from "node:test";
import { browserStepSeconds, failingTests, runSummary, waitForCi, type GhRunner, type Job, type Run } from "../scripts/ci-wait.ts";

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

/** gh answered from fixtures, each call recorded: the answer is chosen by the command's first two words. */
function fakeGh(answers: Record<string, string | (() => string)>) {
  const calls: string[][] = [];
  const gh: GhRunner = (args) => {
    calls.push(args);
    const answer = answers[args.slice(0, 2).join(" ")];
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
