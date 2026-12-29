// How the measurement harness takes its samples (measurement-run.ts, spec #91, #249), against a wall display and a clock
// that stand in for the browser and its hours: what it does with a page that leaves its view by itself, with one that
// never comes to rest, and with too little time, and what is in the record at every moment.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { markMeasurements } from "./measurement-page.ts";
import { answersAtOnce, describeRecord, measurementMarks, missingFromRecord, tapInteractions, viewPairs, type MeasuredView, type RunEnd, type TapInteraction } from "./measurement-record.ts";
import { MeasurementFailure, ownPairing, PageLeft, recordOf, switchStep, takeSamples, type MeasuredWall, type Samples, type Standing } from "./measurement-run.ts";

const minute = 60_000;

/** A wall display that stands in for one: every action takes the time given and does what the test says, or what a working one does. */
function standInWall({ takes = 1_000, comesTo = () => "settled", press = () => 33, shows = () => true, switched = () => ({ shown: 100, answers: 150 }) }: {
  takes?: number;
  /** What becomes of a view's page, opened or come to by a tap for the nth time. */
  comesTo?: (view: MeasuredView, nth: number) => Standing;
  press?: (interaction: TapInteraction, nth: number) => number;
  shows?: (nth: number) => boolean;
  switched?: (to: MeasuredView, nth: number) => { shown: number; answers?: number };
} = {}) {
  let clock = 0;
  const times = new Map<string, number>();
  const nth = (what: string) => { times.set(what, (times.get(what) ?? 0) + 1); return times.get(what)!; };
  const after = <T>(answer: () => T) => { clock += takes; return Promise.resolve().then(answer); };
  const wall: MeasuredWall = {
    launch: () => after(() => ({ shown: 900, answers: 1_000 })),
    open: (view) => after(() => { nth("opened"); return comesTo(view, nth(view)); }),
    standing: (view) => after(() => comesTo(view, nth(view))),
    shows: () => after(() => shows(nth("shows"))),
    press: (interaction) => after(() => press(interaction, nth(interaction))),
    switchTo: (view) => after(() => switched(view, nth("switch"))),
  };
  return { wall, now: () => clock, opened: () => times.get("opened") ?? 0 };
}

const few = { samples: 3, tapSamples: 2, launches: 2 };
const configuration = {
  hardware: "A machine", operatingSystem: "An operating system", browser: "Firefox 1", artefactVersion: "0.1.0-dev", buildIdentity: "abc",
  nodeVersion: "v24.23.0", datasetSeed: 91, screen: "1920 x 1080", drawn: "headless",
} as const;
const recorded = (samples: Samples, ended: RunEnd = "complete") => recordOf(samples, { configuration, samplesAsked: few.samples, ended });

test("a wall display that works gives every sample asked, and the record is whole", async () => {
  const { wall, now } = standInWall();
  const kept: Samples[] = [];
  const { samples, outOfTime } = await takeSamples(wall, { ...few, now, kept: (samples) => kept.push(structuredClone(samples)) });
  assert.equal(outOfTime, false);
  const record = recorded(samples);
  assert.deepEqual(missingFromRecord(record, 3), []);
  assert.deepEqual([record.launch?.samples, record.launch?.median, record.launch?.answers?.median], [2, 900, 1_000]);
  assert.deepEqual(record.tapFeedback.map(({ interaction, samples }) => [interaction, samples]), tapInteractions.map((interaction) => [interaction, 2]));
  assert.deepEqual(record.leftByThemselves, { month: 0, week: 0, day: 0, agenda: 0 });
  assert.deepEqual(record.neverSettled, { month: 0, week: 0, day: 0, agenda: 0 });
});

test("the samples are handed over as they are taken, so that a run that is stopped at any moment has left those before it", async () => {
  const { wall, now } = standInWall();
  const totals: number[] = [];
  await takeSamples(wall, { ...few, now, kept: ({ launch, taps, switches }) => totals.push(launch.shown.length
    + [...taps.values()].reduce((sum, taken) => sum + taken.length, 0) + switches.reduce((sum, { shown }) => sum + shown.length, 0)) });
  const all = few.launches + few.tapSamples * tapInteractions.length + few.samples * viewPairs.length;
  assert.equal(totals.at(-1), all);
  assert.deepEqual(totals, Array.from({ length: all }, (_, index) => index + 1));
});

test("a page that stays on its view and never comes to rest is measured all the same, and is recorded as that and not as one that left", async () => {
  const { wall, now, opened } = standInWall({ comesTo: () => "never settled", switched: () => ({ shown: 100 }) });
  const { samples } = await takeSamples(wall, { ...few, now });
  const record = recorded(samples);
  assert.deepEqual(missingFromRecord(record, 3), []);
  assert.deepEqual(record.leftByThemselves, { month: 0, week: 0, day: 0, agenda: 0 });
  for (const times of Object.values(record.neverSettled)) assert.ok(times > 0);
  assert.equal(opened(), 1, "Expected no page to be opened again");
  for (const { answers, unanswered } of record.viewSwitches) assert.deepEqual([answers, unanswered], [null, 3]);
  assert.match(describeRecord(record), /did not come to rest within 30 seconds, and were measured all the same: month \d+/);
});

test("a page that leaves its view by itself is opened again and counted, and one that leaves each time fails the switch by name, for that reason", async () => {
  const once = standInWall({ comesTo: (view, nth) => view === "agenda" && nth === 1 ? "left" : "settled" });
  const { samples } = await takeSamples(once.wall, { ...few, now: once.now });
  assert.deepEqual(samples.leftByThemselves, { month: 0, week: 0, day: 0, agenda: 1 });
  assert.deepEqual(missingFromRecord(recorded(samples), 3), []);

  const always = standInWall({ comesTo: (view) => view === "agenda" ? "left" : "settled" });
  let last: Samples | undefined;
  await assert.rejects(takeSamples(always.wall, { ...few, now: always.now, kept: (samples) => { last = samples; } }), (error) => error instanceof MeasurementFailure
    && error.step === switchStep({ from: "agenda", to: "month" }) && /left it by itself each time/.test(error.message));
  assert.ok(last && last.taps.size === tapInteractions.length, "Expected what was taken before to be left");
});

test("a month that leaves by itself while its controls are pressed is opened again, and the press is taken again", async () => {
  const between = standInWall({ shows: (nth) => nth !== 4 });
  const first = (await takeSamples(between.wall, { ...few, now: between.now })).samples;
  assert.equal(first.leftByThemselves.month, 1);
  for (const taken of first.taps.values()) assert.equal(taken.length, 2);

  const during = standInWall({ press: (interaction, nth) => { if (interaction === "press Today" && nth === 1) throw new PageLeft(); return 33; } });
  const second = (await takeSamples(during.wall, { ...few, now: during.now })).samples;
  assert.equal(second.leftByThemselves.month, 1);
  assert.equal(second.taps.get("press Today")?.length, 2);

  const broken = standInWall({ press: (interaction) => { if (interaction === "press Today") throw new Error("the control was not drawn differently"); return 33; } });
  await assert.rejects(takeSamples(broken.wall, { ...few, now: broken.now }), (error) => error instanceof MeasurementFailure && error.step === "press Today");
});

test("a tap that a page left before it could take is taken again, and one that opens nothing fails by name", async () => {
  const left = standInWall({ switched: (_to, nth) => { if (nth === 2) throw new PageLeft(); return { shown: 100, answers: 100 }; } });
  const { samples } = await takeSamples(left.wall, { ...few, now: left.now });
  assert.equal(Object.values(samples.leftByThemselves).reduce((sum, times) => sum + times), 1);
  assert.deepEqual(missingFromRecord(recorded(samples), 3), []);

  const nothing = standInWall({ switched: (to) => { if (to === "day") throw new Error("the page did not show the calendar view"); return { shown: 100, answers: 100 }; } });
  await assert.rejects(takeSamples(nothing.wall, { ...few, now: nothing.now }), (error) => error instanceof MeasurementFailure && error.step === switchStep({ from: "week", to: "day" }));
});

test("a run given only so long ends within one action of it, however slow the pages are, without failing, and says what it has and what it lacks", async () => {
  for (const takes of [5_000, 2 * minute]) {
    const slow = standInWall({ takes, comesTo: () => "never settled" });
    const { samples, outOfTime } = await takeSamples(slow.wall, { samples: 100, tapSamples: 30, launches: 5, lasts: 12 * minute, now: slow.now });
    assert.equal(outOfTime, true);
    assert.ok(slow.now() <= 12 * minute + takes, `Ended after ${slow.now() / minute} minutes`);
    assert.ok(samples.launch.shown.length > 0);
    const record = recordOf(samples, { configuration, samplesAsked: 100, ended: "out of time" });
    assert.match(describeRecord(record), /\*\*The run ended for want of time\. It has \d+ of the 100 samples asked of each pair of views/);
  }
  // Slow, but not that slow: neither the launches nor the controls take the time of the switches.
  const { wall, now } = standInWall({ takes: 5_000 });
  const { samples } = await takeSamples(wall, { samples: 100, tapSamples: 30, launches: 5, lasts: 12 * minute, now });
  assert.deepEqual(missingFromRecord(recordOf(samples, { configuration, samplesAsked: 100, ended: "out of time" }), 1), []);
  // Pages that leave each time end the run in time too.
  const leaving = standInWall({ takes: 2 * minute, comesTo: (view) => view === "month" ? "left" : "settled" });
  await takeSamples(leaving.wall, { ...few, lasts: 12 * minute, now: leaving.now }).catch(() => undefined);
  assert.ok(leaving.now() <= 14 * minute, `Ended after ${leaving.now() / minute} minutes`);
});

/** The in-page script in a page that has nothing but what the script asks for, with the listeners and what was kept in the window. */
function barePage() {
  const listeners = new Map<string, (event: object) => void>();
  const kept = new Map<string, string>();
  const window: Record<string, unknown> = {
    performance: { timeOrigin: 1_000_000, now: () => 0, mark: () => ({ startTime: 0 }), clearMarks: () => undefined },
    sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) },
    addEventListener: (type: string, listener: (event: object) => void) => listeners.set(type, listener),
    requestAnimationFrame: () => 0, Node: Object, given: { marks: measurementMarks, calm: answersAtOnce, calendarHook: "data-paired-calendar", tapKey: "tap", global: "measurement" },
  };
  window.window = window;
  window.top = window;
  runInNewContext(`(${markMeasurements.toString()})(given)`, window);
  return { happens: (type: string, timeStamp: number) => listeners.get(type)?.({ timeStamp, target: {} }), tap: () => JSON.parse(kept.get("tap") ?? "null") };
}

test("a tap that opens a page is timed from its press, so that a page frozen as the press comes has that in its time, and a click with no press from the click", () => {
  const page = barePage();
  page.happens("pointerdown", 500);
  page.happens("click", 1_700);
  assert.deepEqual(page.tap(), { tappedAt: 1_000_500 });
  page.happens("click", 5_000);
  assert.deepEqual(page.tap(), { tappedAt: 1_005_000 });
  page.happens("pointerdown", 6_000);
  page.happens("pointercancel", 6_100);
  page.happens("click", 7_000);
  assert.deepEqual(page.tap(), { tappedAt: 1_007_000 });
});

/** Household administration as the pairing uses it, whose every answer the test may hold back or change. */
function standInAdministration({ approve = async () => undefined, displays }: { approve?: () => Promise<unknown>; displays?: () => Promise<string[]> } = {}) {
  const paired = ["1"];
  const said: string[] = [];
  return {
    paired, said, report: (line: string) => { said.push(line); },
    administrator: {
      displays: displays ?? (async () => [...paired]),
      approve: async () => { paired.push("2"); await approve(); },
      revoke: async (id: string) => { paired.splice(paired.indexOf(id), 1); },
    },
  };
}

test("a run stopped while its wall display is being approved still unpairs it, and one stopped before that approves nothing", async () => {
  let answer = () => undefined as void;
  const during = standInAdministration({ approve: () => new Promise<void>((resolve) => { answer = resolve; }) });
  const pairing = ownPairing(during.administrator);
  const paired = pairing.pair("ABCD");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(during.paired, ["1", "2"]);
  const unpaired = pairing.unpair(during.report);
  answer();
  await Promise.all([paired.catch(() => undefined), unpaired]);
  assert.deepEqual(during.paired, ["1"]);
  assert.deepEqual(during.said, ["Unpaired the harness's wall display."]);

  const before = standInAdministration();
  const none = ownPairing(before.administrator);
  await none.unpair(before.report);
  await assert.rejects(none.pair("ABCD"), /the run is over/);
  assert.deepEqual([before.paired, before.said], [["1"], []]);
});

test("a pairing whose own wall display cannot be told from the others is reported as perhaps still paired, and nothing is unpaired", async () => {
  const lost = standInAdministration({ approve: async () => { throw new Error("no answer"); } });
  const another = standInAdministration();
  another.administrator.approve = async () => { another.paired.push("2", "3"); };
  for (const { administrator, paired, said, report } of [lost, another]) {
    const pairing = ownPairing(administrator);
    await assert.rejects(pairing.pair("ABCD"));
    const was = [...paired];
    await pairing.unpair(report);
    assert.deepEqual(paired, was);
    assert.match(said.join(), /may still be paired.*Household administration/);
  }
});
