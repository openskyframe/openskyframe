// The measurement harness (spec #91, N-01, N-02, #249) apart from the browser: what a measurement record must hold, how
// samples are summarised, what is read of the command, and the command of a kiosk's machine against stand-ins. The
// harness against a real wall display is in test/browser/measurement.test.ts.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultIdleSettings } from "../src/browser/idle-settings.ts";
import { idleSettingsAttributes } from "../src/browser/stated-idle-settings.ts";
import { hookDataKey } from "../src/browser/wall-markup.ts";
import { clientDirectories, saveClientConfiguration, setupRequestFile } from "../src/client/client-configuration.ts";
import { startAdministrationServer } from "../src/server.ts";
import { benchmarkHousehold, benchmarkPassword, copiedDataDirectory } from "./benchmark-fixture.ts";
import type { WallDisplayBrowser } from "./install-check.ts";
import { measure, measuredFirefoxSettings, ownClientFolders, readMeasurementArguments } from "./measurement.ts";
import { MeasurementFailure, openStep } from "./measurement-run.ts";
import { testCertificates } from "./test-certificates.ts";
import {
  describeRecord, lackingWarning, measurementMarks, measurementMethod, missingFromRecord, samplesOfViewPair, spreadOf, tapInteractions, viewPairs, viewTour,
  type MeasurementRecord,
} from "./measurement-record.ts";

const times = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

/** A whole record of made-up times. */
function wholeRecord(): MeasurementRecord {
  return {
    record: "OpenSkyframe performance measurement", measuredAt: "2026-12-29T12:00:00.000Z", ended: "complete",
    configuration: {
      hardware: "A machine", operatingSystem: "An operating system", browser: "Firefox 1", artefactVersion: "0.1.0-dev", buildIdentity: "abc",
      nodeVersion: "v24.23.0", datasetSeed: 91, screen: "1920 x 1080", drawn: "headless",
    },
    method: measurementMethod,
    tapFeedback: tapInteractions.map((interaction) => ({ interaction, ...spreadOf(times(samplesOfViewPair)) })),
    viewSwitches: viewPairs.map((pair) => ({ ...pair, ...spreadOf(times(samplesOfViewPair)), answers: spreadOf(times(samplesOfViewPair)), unanswered: 0 })), samplesAsked: samplesOfViewPair,
    leftByThemselves: { month: 0, week: 0, day: 0, agenda: 3 }, neverSettled: { month: 2, week: 0, day: 0, agenda: 0 },
    launch: { ...spreadOf(times(5)), answers: spreadOf(times(5)), unanswered: 0 },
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
  assert.deepEqual(without((record) => { record.launch = null; }), ["the time from client launch to a calendar that accepts a tap"]);
  assert.deepEqual(without((record) => { delete (record as Partial<MeasurementRecord>).method; }), ["the method"]);
});

test("the report of a record says what each time is of and how far the samples spread, names the configuration and the marks, and judges nothing", () => {
  const report = describeRecord(wholeRecord());
  for (const interaction of tapInteractions) assert.ok(report.includes(interaction), interaction);
  for (const { from, to } of viewPairs) assert.ok(report.includes(`| ${from} | ${to} | 100 | 1 | 50.5 | 95 | 100 |`), `${from} ${to}`);
  for (const said of ["A machine", "An operating system", "Firefox 1", "0.1.0-dev", "v24.23.0", "91", ...Object.values(measurementMarks)]) assert.ok(report.includes(said), said);
  assert.match(report, /left their view by themselves before they were pressed or tapped, and were opened again: month 0, week 0, day 0, agenda 3\./);
  assert.match(report, /did not come to rest within 30 seconds, and were measured all the same: month 2, week 0, day 0, agenda 0\./);
  assert.doesNotMatch(report, /The run |only of the samples|has no sample/);
  const cutShort: MeasurementRecord = { ...wholeRecord(), ended: "out of time" };
  for (const measured of cutShort.viewSwitches) Object.assign(measured, spreadOf(times(12)));
  Object.assign(cutShort.viewSwitches[1], { answers: spreadOf(times(10)), unanswered: 2 });
  Object.assign(cutShort.viewSwitches[2], { answers: null, unanswered: 12 });
  const short = describeRecord(cutShort);
  assert.match(short, /The run ended for want of time\. It has 12 of the 100 samples asked of each pair of views, too few to judge a target by/);
  // Beside the percentiles, which are of the others only.
  assert.ok(short.includes("| month | day | 10 | 1 | 5.5 | 10 | 10 | 2 |"), short);
  assert.ok(short.includes("| month | agenda | 0 | - | - | - | - | 12 |"), short);
  assert.match(short, /only of the samples in which it did/);
  cutShort.viewSwitches.splice(3, 1);
  assert.match(describeRecord({ ...cutShort, ended: "failed", failure: "The measurement failed at \"press Today\"" }), /The run failed\. It has 0 of the 100[^]*failed at "press Today"[^]*It has no sample of these: the switch from the week view to the month view\./);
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
function kioskMachine(t: TestContext, { root = true, sessionRuns = true, harnessEnds = 0, harnessRuns = false, address = "https://192.168.50.20:8443", setupRequested = false } = {}) {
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
  // The kiosk account's home, and nobody else's.
  const kioskFolder = join(directory, "home", ".config", "openskyframe-client");
  mkdirSync(kioskFolder, { recursive: true });
  if (address) writeFileSync(join(kioskFolder, "client.json"), JSON.stringify({ serverAddress: address }, null, 2));
  if (setupRequested) writeFileSync(join(kioskFolder, setupRequestFile), "");
  standIn("getent", `[ "$2" = openskyframe-kiosk ] && echo "openskyframe-kiosk:x:990:990::${join(directory, "home")}:/bin/sh"`);
  standIn("systemctl", `if [ "$2" = is-active ]; then ${sessionRuns ? "exit 0" : "exit 3"}; fi\nwhat="systemctl $*"\n${state}`);
  standIn("setpriv", `echo "setpriv $1 $2 $3" >>"$MACHINE/log"\nshift 4\nexec "$@"`);
  standIn("node", `what=harness\n${state}\ncp "$DROP_IN" "$MACHINE/drop-in"\nprintf '%s\\n' "$@" >"$MACHINE/arguments"\nwhile [ "$1" != --packaged-client ]; do shift; done\ncat "$2" >"$MACHINE/launcher"\n`
    + (harnessRuns ? `trap 'echo TERM >"$MACHINE/harness-ended"; exit 143' TERM\necho yes >"$MACHINE/harness-runs"\nwhile :; do sleep 0.1; done` : `exit ${harnessEnds}`));
  const read = (name: string) => existsSync(join(directory, name)) ? readFileSync(join(directory, name), "utf8").trim() : "";
  const script = fileURLToPath(new URL("client-package/measure-kiosk.sh", import.meta.url));
  const env = { PATH: `${bin}:${process.env.PATH}`, MACHINE: directory, DROP_IN: dropIn, OPENSKYFRAME_RUNTIME_UNITS: join(directory, "units"), SUDO_UID: "1234", SUDO_GID: "1235" };
  return {
    run(...args: string[]) {
      const run = spawnSync(script, args, { encoding: "utf8", timeout: 30_000, env });
      return { status: run.status, output: run.stdout + run.stderr };
    },
    /** Starts it in a group of its own, as a terminal does. */
    start(...args: string[]) {
      const run = spawn(script, args, { env, detached: true, stdio: "ignore" });
      t.after(() => { try { process.kill(-run.pid!, "SIGKILL"); } catch { /* It ended. */ } });
      return run;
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
      "setpriv --reuid=1234 --regid=1235 --init-groups", "harness, with the port",
      "systemctl daemon-reload", "systemctl restart openskyframe-client-kiosk.service",
    ]);
    assert.equal(machine.read("drop-in"), "[Service]\nExecStart=\nExecStart=/usr/lib/openskyframe-client/kiosk-session --remote-debugging-port=9222");
    const [harness, ...asked] = machine.read("arguments").split("\n");
    assert.match(harness, /\/test\/measurement\.ts$/);
    assert.deepEqual(asked, [...kioskArguments, "--kiosk", "--packaged-client", asked.at(-1)]);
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
    [kioskMachine(t, { address: "" }), kioskArguments, 1, /no server address/],
    [kioskMachine(t, { address: "https://192.168.50.21:8443" }), kioskArguments, 1, /another server/],
    [kioskMachine(t, { address: "https://192.168.50.20" }), kioskArguments, 1, /another server/],
    [kioskMachine(t, { setupRequested: true }), kioskArguments, 1, /setup screen/],
  ] as const) {
    const run = machine.run(...args);
    assert.equal(run.status, status, run.output);
    assert.match(run.output, said);
    assert.deepEqual(machine.log(), []);
    assert.ok(!machine.dropInIsThere());
  }
});

test("a harness that is stopped on a kiosk's machine, with Ctrl-C or otherwise, is told to end, and the port is taken away at once", async (t) => {
  for (const [signal, status] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
    const machine = kioskMachine(t, { harnessRuns: true });
    const run = machine.start(...kioskArguments);
    const ended = new Promise<number | null>((resolve) => run.on("exit", resolve));
    for (const until = Date.now() + 10_000; !machine.read("harness-runs") && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(machine.dropInIsThere());
    // As a terminal does, to every program of the command that is in its foreground.
    process.kill(-run.pid!, signal);
    const stopped = Date.now();
    assert.equal(await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 8_000, "still running"))]), status, signal);
    assert.ok(Date.now() - stopped < 8_000);
    assert.equal(machine.read("harness-ended"), "TERM");
    assert.ok(!machine.dropInIsThere());
    assert.equal(machine.log().at(-1), "systemctl restart openskyframe-client-kiosk.service");
  }
});

test("the packaged client is measured on folders of the harness's own, unless it is measured as it is set up", () => {
  const asked = ["https://192.168.50.20:8443", "--certificate-authority", "ca.pem", "--packaged-client", "openskyframe-client"];
  assert.equal(readMeasurementArguments(asked)?.asSetUp, false);
  assert.equal(readMeasurementArguments([...asked, "--as-set-up"])?.asSetUp, true);
  assert.equal(readMeasurementArguments([...asked.slice(0, 3), "--as-set-up"]), undefined);
  const folders = clientDirectories({ HOME: "/home/someone", ...ownClientFolders("/scratch") });
  assert.deepEqual(folders, { configuration: "/scratch/client/config/openskyframe-client", profile: "/scratch/client/data/openskyframe-client/profile" });
});

test("the command ends by itself before it is stopped, so that a run too long for its time still ends with its record", () => {
  const asked = ["https://192.168.50.20:8443", "--certificate-authority", "ca.pem"];
  const stops = Number(/ (\d+)s node test\/measurement\.ts/.exec(JSON.parse(readFileSync("package.json", "utf8")).scripts.measure)?.[1]);
  assert.ok(readMeasurementArguments(asked)!.lasts + 10 * 60_000 <= stops * 1_000);
  assert.equal(readMeasurementArguments([...asked, "--minutes", "12"])?.lasts, 12 * 60_000);
  // In CI the step's limit is well over the run's own.
  const step = /name: Measure the wall display[^]*?timeout-minutes: (\d+)/.exec(readFileSync(".github/workflows/ci.yml", "utf8"));
  const minutes = /MEASURE_MINUTES:-(\d+)/.exec(readFileSync("test/compose-path.sh", "utf8"));
  assert.ok(Number(step?.[1]) >= Number(minutes?.[1]) + 8, `${step?.[1]} minutes for a run of ${minutes?.[1]}`);
});

test("a client to be measured as it is set up is refused before anything is started or written when it has no server address, another one, or is to open its setup screen next", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-measure-as-set-up-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const clientEnvironment = { HOME: directory, XDG_CONFIG_HOME: join(directory, "config"), XDG_DATA_HOME: join(directory, "data") };
  const { configuration } = clientDirectories(clientEnvironment);
  const wallDisplay: WallDisplayBrowser = { packagedClient: true, start: async () => assert.fail("Expected no client to be started") };
  // Nothing listens there: a refusal that comes first needs no server.
  const refused = (said: RegExp) => assert.rejects(measure({ address: "https://127.0.0.1:1", certificateAuthority: "none.pem", wallDisplay, asSetUp: true, clientEnvironment, report: () => undefined }),
    (error: unknown) => error instanceof MeasurementFailure && said.test(error.message));
  await refused(/no server address/);
  assert.deepEqual(readdirSync(directory), []);
  saveClientConfiguration(configuration, { serverAddress: "https://127.0.0.1:2", idleMinutes: 360 });
  await refused(/another server/);
  saveClientConfiguration(configuration, { serverAddress: "https://127.0.0.1:1", idleMinutes: 360 });
  writeFileSync(join(configuration, setupRequestFile), "");
  await refused(/setup screen/);
  assert.ok(existsSync(join(configuration, setupRequestFile)), "Expected the request to be left");
  assert.ok(!existsSync(join(directory, "data")));
});

test("the harness's own Firefox does not check whether a page suits its Reader View, which can hold a page for seconds and which the packaged client's does not", () => {
  assert.deepEqual(measuredFirefoxSettings, { "reader.parse-on-load.enabled": false });
});

test("a run that ended for want of time warns on its run's page of every pair of views without a sample, and another does not", () => {
  const short: MeasurementRecord = { ...wholeRecord(), ended: "out of time" };
  assert.equal(lackingWarning(short), undefined);
  short.viewSwitches.splice(1);
  const warning = lackingWarning(short);
  assert.match(warning ?? "", /^::warning::[^\n]*ended for want of time[^\n]*$/);
  for (const { from, to } of viewPairs.slice(1)) assert.ok(warning?.includes(`the ${from} view to the ${to} view`), `${from} ${to}`);
  assert.ok(!warning?.includes("the month view to the week view"));
  assert.equal(lackingWarning({ ...short, ended: "failed" }), undefined);
});

/**
 * An installation that holds the benchmark household, and a client that kept its pairing and shows its calendar, without a
 * browser: its page's root element states the attributes given, and the page opened after it, the month's, never comes.
 */
async function pairedClient(t: TestContext, { stated = {}, monthOpens }: { stated?: Record<string, string>; monthOpens: () => void }) {
  const directory = copiedDataDirectory(t, (await benchmarkHousehold()).directory);
  const certificates = testCertificates(directory);
  const server = await startAdministrationServer({ directory, host: "127.0.0.1", port: 0, ...certificates });
  t.after(() => server.close());
  const shown = { or: () => shown, filter: () => shown, count: async () => 1 };
  const absent = { ...shown, count: async () => 0 };
  const page = {
    bringToFront: async () => undefined, url: () => `${server.origin}/wall/calendar`, locator: () => shown, getByRole: () => absent, getByLabel: () => absent, evaluate: async () => stated,
    context: () => ({ newPage: () => { monthOpens(); return new Promise(() => undefined); } }),
  };
  const wallDisplay = { packagedClient: true, start: async () => ({ page, context: { close: async () => undefined } }) } as unknown as WallDisplayBrowser;
  return { address: server.origin, certificateAuthority: certificates.caPath, administratorPassword: benchmarkPassword, wallDisplay, report: () => undefined };
}

test("a run that ends before it measures names the step it was at", { timeout: 120_000 }, async (t) => {
  const stop = new AbortController();
  await assert.rejects(measure({ ...await pairedClient(t, { monthOpens: () => stop.abort() }), stop: stop.signal }),
    (error: unknown) => error instanceof MeasurementFailure && error.step === openStep("month"));
});

test("a wall display that kept its pairing and has night hours is refused before anything is measured, saying where they are set", { timeout: 120_000 }, async (t) => {
  const stated = Object.fromEntries(idleSettingsAttributes({ ...defaultIdleSettings, nightHours: { from: "22:00", to: "06:00", timezone: "Europe/Berlin" } })
    .flatMap(([hook, value]) => value === undefined ? [] : [[hookDataKey(hook), value]]));
  const stop = new AbortController();
  await assert.rejects(measure({ ...await pairedClient(t, { stated, monthOpens: () => stop.abort() }), stop: stop.signal }),
    (error: unknown) => error instanceof MeasurementFailure && /night hours from 22:00 to 06:00.*Household administration/.test(error.message));
});

test("the kiosk's client is measured whichever way the address of its server is written", (t) => {
  for (const [address, asked] of [["https://192.168.50.20:8443", "https://192.168.50.20:8443/wall"], ["https://calendar.example", "https://Calendar.example:443/"]]) {
    const run = kioskMachine(t, { address }).run(asked, ...kioskArguments.slice(1));
    assert.equal(run.status, 0, `${asked}: ${run.output}`);
  }
});
