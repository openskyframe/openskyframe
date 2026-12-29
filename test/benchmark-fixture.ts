// The benchmark household, generated once per test run for each way the tests generate it, as storing its 2,100
// events one change at a time, as the request handlers store them, takes seconds on a disk. The tests read the data
// directories and never change them: a test that changes a household copies its data directory first.
import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { TestContext } from "node:test";
import { benchmarkSeed, loadBenchmarkHousehold } from "../src/benchmark-household.ts";
import { runCommand } from "../src/command.ts";

/** The administrator password the benchmark households of the tests are claimed with. */
export const benchmarkPassword = "benchmark lantern meadow river";
/** The seed the tests give the benchmark household command, which is not the benchmark seed. */
export const commandSeed = 7;

const generated = mkdtempSync(join(tmpdir(), "openskyframe-benchmark-"));
process.once("exit", () => rmSync(generated, { recursive: true, force: true }));
let count = 0;

/** A fresh data directory that is removed when the test run ends. */
export function freshDataDirectory() {
  return join(generated, `household-${++count}`);
}

/** Runs the benchmark household command on a data directory, with the administrator password typed on standard input. */
export function benchmarkCommand(directory: string, args: string[] = [], typed = benchmarkPassword) {
  return runCommand(["benchmark-household", ...args], {
    environment: { OPENSKYFRAME_DATA_DIR: directory }, input: Readable.from([`${typed}\n`]),
  });
}

/** Generates the benchmark household from a seed into a fresh data directory, and says where and which events are in each group. */
export async function generateBenchmarkHousehold(seed = benchmarkSeed) {
  const directory = freshDataDirectory();
  const loaded = await loadBenchmarkHousehold({ directory, seed, administratorPassword: benchmarkPassword });
  assert.equal(loaded.status, "loaded");
  return { directory, groups: loaded.groups };
}

let fromBenchmarkSeed: ReturnType<typeof generateBenchmarkHousehold> | undefined;
/** The benchmark household from the benchmark seed, generated once. */
export function benchmarkHousehold() {
  return fromBenchmarkSeed ??= generateBenchmarkHousehold();
}

let fromCommand: Promise<{ directory: string; result: Awaited<ReturnType<typeof runCommand>> }> | undefined;
/** The benchmark household the command generated from the command seed, once, with what the command said. */
export function benchmarkHouseholdFromCommand() {
  return fromCommand ??= (async () => {
    const directory = freshDataDirectory();
    return { directory, result: await benchmarkCommand(directory, ["--seed", String(commandSeed)]) };
  })();
}

/** A copy of a data directory, for a test that changes what it holds. */
export function copiedDataDirectory(t: TestContext, directory: string) {
  const copy = freshDataDirectory();
  cpSync(directory, copy, { recursive: true });
  chmodSync(copy, 0o700);
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  return copy;
}
