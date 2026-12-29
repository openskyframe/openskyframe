// The measurement harness (spec #91, N-01, N-02, #249) apart from the browser: what a measurement record must hold, how
// samples are summarised, what is read of the command, and the command of a kiosk's machine against stand-ins. The
// harness against a real wall display is in test/browser/measurement.test.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { readMeasurementArguments } from "./measurement.ts";
import {
  describeRecord, measurementMarks, measurementMethod, missingFromRecord, samplesOfViewPair, spreadOf, tapInteractions, viewPairs, viewTour,
  type MeasurementRecord,
} from "./measurement-record.ts";

const times = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

/** A whole record of made-up times. */
function wholeRecord(): MeasurementRecord {
  return {
    record: "OpenSkyframe performance measurement", measuredAt: "2026-12-29T12:00:00.000Z",
    configuration: {
      hardware: "A machine", operatingSystem: "An operating system", browser: "Firefox 1", artefactVersion: "0.1.0-dev", buildIdentity: "abc",
      nodeVersion: "v24.23.0", datasetSeed: 91, screen: "1920 x 1080", drawn: "headless",
    },
    method: measurementMethod,
    tapFeedback: tapInteractions.map((interaction) => ({ interaction, ...spreadOf(times(samplesOfViewPair)) })),
    viewSwitches: viewPairs.map((pair) => ({ ...pair, ...spreadOf(times(samplesOfViewPair)), answers: spreadOf(times(samplesOfViewPair)), unanswered: 0 })), samplesAsked: samplesOfViewPair,
    leftByThemselves: { month: 0, week: 0, day: 0, agenda: 3 },
    launch: { ...spreadOf(times(5)), shown: spreadOf(times(5)) },
  };
}

test("the median and the 95th percentile are taken of the samples in order of size, whatever order they came in", () => {
  const spread = spreadOf([...times(100)].reverse());
  assert.deepEqual({ ...spread, times: spread.times.length }, { samples: 100, smallest: 1, median: 50.5, p95: 95, largest: 100, times: 100 });
  assert.equal(spreadOf([3, 1, 2]).median, 2);
  assert.equal(spreadOf([7]).p95, 7);
  assert.throws(() => spreadOf([]), /no sample/);
  assert.throws(() => spreadOf([1, Number.NaN]), /not a time/);
});

test("the tour of the views makes every switch between two views once and ends where it began", () => {
  assert.equal(viewPairs.length, 12);
  assert.equal(viewTour[0], viewTour.at(-1));
  const switches = viewTour.slice(1).map((to, index) => `${viewTour[index]} ${to}`);
  assert.deepEqual([...switches].sort(), viewPairs.map(({ from, to }) => `${from} ${to}`).sort());
});

test("a record lacks nothing only when it has every interaction, every pair of views with 100 samples, the launch, every field of the configuration and the method", () => {
  assert.deepEqual(missingFromRecord(wholeRecord()), []);
  const without = (change: (record: MeasurementRecord) => void) => {
    const record = structuredClone(wholeRecord());
    change(record);
    return missingFromRecord(record);
  };
  for (const [index, interaction] of tapInteractions.entries()) {
    assert.deepEqual(without((record) => record.tapFeedback.splice(index, 1)), [`the tap feedback of "${interaction}"`]);
  }
  for (const [index, { from, to }] of viewPairs.entries()) {
    assert.deepEqual(without((record) => record.viewSwitches.splice(index, 1)), [`100 samples of the switch from the ${from} view to the ${to} view`]);
  }
  assert.deepEqual(without((record) => Object.assign(record.viewSwitches[0], spreadOf(times(99)))), ["100 samples of the switch from the month view to the week view"]);
  for (const field of ["hardware", "operatingSystem", "browser", "artefactVersion", "nodeVersion", "datasetSeed"] as const) {
    assert.deepEqual(without((record) => { delete (record.configuration as Partial<typeof record.configuration>)[field]; }), [`the configuration's ${field}`]);
    assert.deepEqual(without((record) => { Object.assign(record.configuration, { [field]: "" }); }), [`the configuration's ${field}`]);
  }
  assert.deepEqual(without((record) => { record.launch.samples = 0; }), ["the time from client launch to a calendar that accepts a tap"]);
  assert.deepEqual(without((record) => { delete (record as Partial<MeasurementRecord>).method; }), ["the method"]);
});

test("the report of a record says what each time is of and how far the samples spread, names the configuration and the marks, and judges nothing", () => {
  const report = describeRecord(wholeRecord());
  for (const interaction of tapInteractions) assert.ok(report.includes(interaction), interaction);
  for (const { from, to } of viewPairs) assert.ok(report.includes(`| ${from} | ${to} | 100 | 1 | 50.5 | 95 | 100 |`), `${from} ${to}`);
  for (const said of ["A machine", "An operating system", "Firefox 1", "0.1.0-dev", "v24.23.0", "91", ...Object.values(measurementMarks)]) assert.ok(report.includes(said), said);
  assert.match(report, /left their view by themselves between two switches, and were opened again: month 0, week 0, day 0, agenda 3\./);
  assert.doesNotMatch(report, /given only so long/);
  const cutShort = wholeRecord();
  for (const measured of cutShort.viewSwitches) Object.assign(measured, spreadOf(times(12)));
  assert.doesNotMatch(report, /answered no tap/);
  Object.assign(cutShort.viewSwitches[2], { answers: null, unanswered: 12 });
  assert.match(describeRecord(cutShort), /shown and then answered no tap for 30 seconds: month to agenda 12\./);
  assert.match(describeRecord(cutShort), /it took 12 of the 100 samples of each pair of views, too few to judge a target by/);
  assert.match(report, /judged only on the reference hardware/);
  assert.doesNotMatch(report, /\b(pass|fail|target met|too slow)/i);
});

test("the command takes the installation's address and certificate authority, and the seed, the client and the files when given", () => {
  const asked = ["https://192.168.50.20:8443/wall", "--certificate-authority", "ca.pem"];
  const plain = readMeasurementArguments(asked);
  assert.ok(plain);
  assert.equal(plain.address, "https://192.168.50.20:8443");
  assert.equal(plain.certificateAuthority, "ca.pem");
  assert.equal(plain.seed, 91);
  assert.equal(plain.wallDisplay.packagedClient, false);
  assert.equal(plain?.switchesFor, undefined);
  assert.equal(readMeasurementArguments([...asked, "--minutes", "10"])?.switchesFor, 600_000);
  const whole = readMeasurementArguments([...asked, "--packaged-client", "openskyframe-client", "--seed", "7", "--record", "record.json", "--report", "record.md"]);
  assert.ok(whole);
  assert.equal(whole.wallDisplay.packagedClient, true);
  assert.deepEqual([whole.seed, whole.record, whole.report], [7, "record.json", "record.md"]);
  for (const refused of [
    [], asked.slice(0, 1), ["http://192.168.50.20", ...asked.slice(1)], ["nowhere", ...asked.slice(1)], [...asked, "--seed"], [...asked, "--seed", "x"],
    [...asked, "--samples", "3"], [...asked, "--minutes", "0"], [...asked, "--minutes", "soon"], [...asked, "--seed", "1", "--seed", "2"], [...asked, "--headless"],
  ]) assert.equal(readMeasurementArguments(refused), undefined, refused.join(" "));
});

/**
 * A wall display's machine as test/client-package/measure-kiosk.sh finds it, by stand-ins for the programs it runs: the
 * service manager records what it is asked and the drop-in there is then, and Node stands in for the harness, which
 * records how it was started and ends with the status given.
 */
function kioskMachine(t: TestContext, { root = true, sessionRuns = true, harnessEnds = 0 } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-measure-kiosk-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  const dropIn = join(directory, "units", "openskyframe-client-kiosk.service.d", "measurement.conf");
  mkdirSync(bin);
  const standIn = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const state = `if [ -e "$DROP_IN" ]; then echo "$what, with the port"; else echo "$what"; fi >>"$MACHINE/log"`;
  standIn("id", `echo ${root ? 0 : 1000}`);
  standIn("systemctl", `if [ "$2" = is-active ]; then ${sessionRuns ? "exit 0" : "exit 3"}; fi\nwhat="systemctl $*"\n${state}`);
  standIn("runuser", `echo "runuser $1 $2" >>"$MACHINE/log"\nshift 3\nexec "$@"`);
  standIn("node", `what=harness\n${state}\ncp "$DROP_IN" "$MACHINE/drop-in"\nprintf '%s\\n' "$@" >"$MACHINE/arguments"\nfor last; do :; done\ncat "$last" >"$MACHINE/launcher"\nexit ${harnessEnds}`);
  const read = (name: string) => existsSync(join(directory, name)) ? readFileSync(join(directory, name), "utf8").trim() : "";
  return {
    run(...args: string[]) {
      const run = spawnSync(fileURLToPath(new URL("client-package/measure-kiosk.sh", import.meta.url)), args, {
        encoding: "utf8", timeout: 30_000,
        env: { PATH: `${bin}:${process.env.PATH}`, MACHINE: directory, DROP_IN: dropIn, OPENSKYFRAME_RUNTIME_UNITS: join(directory, "units"), SUDO_USER: "someone" },
      });
      return { status: run.status, output: run.stdout + run.stderr };
    },
    read, log: () => read("log").split("\n").filter(Boolean), dropInIsThere: () => existsSync(dropIn),
  };
}

const kioskArguments = ["https://192.168.50.20:8443", "--certificate-authority", "ca.pem", "--record", "record.json"];

test("on a kiosk's machine one command has the kiosk's own client listen for the harness, runs the harness against it as the account that asked, and takes the port away again whether or not the harness succeeds", (t) => {
  for (const harnessEnds of [0, 1]) {
    const machine = kioskMachine(t, { harnessEnds });
    const run = machine.run(...kioskArguments);
    assert.equal(run.status, harnessEnds, run.output);
    assert.deepEqual(machine.log(), [
      "systemctl daemon-reload, with the port", "systemctl restart openskyframe-client-kiosk.service, with the port",
      "runuser -u someone", "harness, with the port",
      "systemctl daemon-reload", "systemctl restart openskyframe-client-kiosk.service",
    ]);
    assert.equal(machine.read("drop-in"), "[Service]\nExecStart=\nExecStart=/usr/lib/openskyframe-client/kiosk-session --remote-debugging-port=9222");
    const [harness, ...asked] = machine.read("arguments").split("\n");
    assert.match(harness, /\/test\/measurement\.ts$/);
    assert.deepEqual(asked.slice(0, -1), [...kioskArguments, "--packaged-client"]);
    const read = readMeasurementArguments(asked);
    assert.equal(read?.drawn, "on a screen");
    assert.match(machine.read("launcher"), /\/test\/client-package\/kiosk-session\.ts" attach 9222$/);
    assert.ok(!machine.dropInIsThere());
  }
});

test("the command of a kiosk's machine changes nothing without root, without a running kiosk session or when not asked properly", (t) => {
  for (const [machine, args, status, said] of [
    [kioskMachine(t, { root: false }), kioskArguments, 1, /as root/],
    [kioskMachine(t, { sessionRuns: false }), kioskArguments, 1, /kiosk session is not running/],
    [kioskMachine(t), [], 2, /^Usage: /],
  ] as const) {
    const run = machine.run(...args);
    assert.equal(run.status, status, run.output);
    assert.match(run.output, said);
    assert.deepEqual(machine.log(), []);
    assert.ok(!machine.dropInIsThere());
  }
});
