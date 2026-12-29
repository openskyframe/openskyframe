// The soak test's driver and watcher (spec #91, #257), and how the command is asked for, with stand-ins for the installation, the wall display and the
// household that change a small model of what the wall display shows. The driver against a real installation is
// tested by the compressed rehearsal in CI (test/compose-path.sh soak-rehearsal).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ChangedByHousehold, disconnectedShownWithin, interruptionKinds, judgeWallDisplay, networkLossShown, recoveryWithin, runSoak, soakSchedule, type Causes, type InterruptionKind,
  type SoakOptions, type WallReading,
} from "./soak-run.ts";
import { causableKinds, readSoakArguments, soakSeed, stopOnSignals } from "./soak.ts";

const allKinds = [...interruptionKinds];

test("the same seed gives the same schedule, and another seed another one", () => {
  const plan = { kinds: allKinds, hours: 72 } as const;
  assert.deepEqual(soakSchedule({ seed: 91, ...plan }), soakSchedule({ seed: 91, ...plan }));
  assert.notDeepEqual(soakSchedule({ seed: 91, ...plan }), soakSchedule({ seed: 92, ...plan }));
  const once = { kinds: allKinds, eachKindOnce: true } as const;
  assert.deepEqual(soakSchedule({ seed: 7, ...once }), soakSchedule({ seed: 7, ...once }));
  assert.notDeepEqual(soakSchedule({ seed: 7, ...once }).map(({ kind }) => kind), soakSchedule({ seed: 8, ...once }).map(({ kind }) => kind));
});

test("a 72-hour schedule fills the 72 hours, restarts a machine at a slower rate than anything else, and loses the network for shorter and longer than the wall display takes to show the disconnected calendar snapshot", () => {
  const schedule = soakSchedule({ seed: 91, kinds: allKinds, hours: 72 });
  const total = schedule.reduce((sum, { waitBefore, lasts }) => sum + waitBefore + (lasts ?? 0), 0);
  assert.ok(total >= 72 * 3_600_000, `Expected the schedule to fill 72 hours, got ${total / 3_600_000} hours`);
  assert.ok(total < 73 * 3_600_000, `Expected the schedule to end within the 73rd hour, got ${total / 3_600_000} hours`);
  const count = (kind: InterruptionKind) => schedule.filter((each) => each.kind === kind).length;
  for (const machine of ["client machine restart", "server machine restart"] as const) {
    assert.ok(count(machine) > 0, `Expected a ${machine}`);
    for (const other of allKinds.filter((kind) => !kind.includes("machine"))) {
      assert.ok(count(machine) < count(other), `Expected fewer of ${machine} (${count(machine)}) than of ${other} (${count(other)})`);
    }
  }
  for (const { kind, lasts } of schedule) {
    if (kind === "short network loss") assert.ok(lasts! < disconnectedShownWithin, `Expected a short network loss under ${disconnectedShownWithin} ms, got ${lasts}`);
    if (kind === "long network loss") assert.ok(lasts! > disconnectedShownWithin, `Expected a long network loss over ${disconnectedShownWithin} ms, got ${lasts}`);
  }
  assert.deepEqual(schedule.map(({ number }) => number), schedule.map((_, at) => at + 1));
});

test("a rehearsal's schedule causes each kind given exactly once, and no kind that was not given", () => {
  const kinds = ["client restart", "server restart", "short network loss", "long network loss", "server machine restart"] as const;
  for (const seed of [1, 2, 3, 91]) {
    const schedule = soakSchedule({ seed, kinds, eachKindOnce: true });
    assert.deepEqual(schedule.map(({ kind }) => kind).sort(), [...kinds].sort(), `seed ${seed}`);
  }
});

/** An event of the model's household: its title and the date it is on. */
type HeldEvent = { title: string; date: string };
/** The model's today, which the soak test's events are on, and another date of the month its wall display shows. */
const today = "2026-06-17";
const anotherDate = "2026-06-24";

/**
 * A small model of an installation and its wall display: the events the household holds, those of `holding` from the
 * start, and those the wall display shows, which it catches up with when nothing keeps it from the server. A cause marks
 * the wall display out of touch while it lasts; `stuckAfter` keeps it out of touch from that interruption on, as a wall
 * display that never recovers. An event is renamed and removed by its title on its date, as on a wall display, and fails
 * when that date holds two of that title. `given` is every title the household was given, in turn.
 */
function household({ stuckAfter, staleAfter, health = "working", growth = 0, holding = [] }: {
  stuckAfter?: number; staleAfter?: number; health?: string; growth?: number; holding?: readonly HeldEvent[];
} = {}) {
  const held: HeldEvent[] = holding.map((event) => ({ ...event }));
  const given: string[] = [];
  const own = (title: string) => {
    const found = held.filter((event) => event.date === today && event.title === title);
    if (found.length !== 1) throw new Error(`${found.length} events titled "${title}" on ${today}`);
    return found[0];
  };
  let shown: HeldEvent[] = [];
  let outOfTouch = false;
  let stale = false;
  let interruption = 0;
  const caused: { kind: InterruptionKind; lasts?: number; changedDuring: boolean }[] = [];
  let samples = 0;
  const cause = (kind: InterruptionKind) => async ({ lasts, during }: { lasts?: number; during(): Promise<void> }) => {
    interruption += 1;
    outOfTouch = true;
    let changedDuring = false;
    if (!kind.startsWith("server")) {
      await during();
      changedDuring = true;
    }
    caused.push({ kind, lasts, changedDuring });
    if (stuckAfter !== interruption) outOfTouch = false;
    if (staleAfter === interruption) stale = true;
  };
  const causes: Causes = Object.fromEntries(allKinds.map((kind) => [kind, cause(kind)]));
  const options: Omit<SoakOptions, "schedule" | "log"> = {
    causes,
    household: {
      async create(title) { given.push(title); held.push({ title, date: today }); },
      async rename(from, to) { own(from).title = to; given.push(to); },
      async remove(title) { held.splice(held.indexOf(own(title)), 1); },
      async holds(title) { return held.some((event) => event.date === today && event.title === title); },
    },
    watcher: {
      async look({ shows, gone }) {
        if (!outOfTouch && !stale) shown = held.map((event) => ({ ...event }));
        if (outOfTouch) return { recovered: false, reason: "the wall display shows the disconnected calendar snapshot" };
        if (!shown.some(({ title, date }) => title === shows && date === today)) return { recovered: false, reason: `the wall display does not show "${shows}"` };
        if (gone && shown.some(({ title }) => title === gone)) return { recovered: false, reason: `the wall display still shows "${gone}"` };
        return { recovered: true };
      },
    },
    samplers: [
      { name: "server", async sample() { samples += 1; return { memory: 100_000_000 * (1 + growth * samples), storage: 2_000_000 }; } },
      { name: "wall display", async sample() { return { memory: 300_000_000, storage: 40_000_000 }; } },
    ],
    health: async () => ({ status: health }),
    recoverWithin: 200,
    lookEvery: 5,
    sampleEvery: 1,
  };
  return { options, caused, held, given };
}

const fastSchedule = (kinds: readonly InterruptionKind[] = allKinds) => soakSchedule({
  seed: 91, kinds, eachKindOnce: true, waits: { shortest: 1, longest: 3 }, lasting: { short: [1, 2], long: [3, 4], blank: [1, 2] },
});

async function soak(model: ReturnType<typeof household>, schedule = fastSchedule(), extra: Partial<SoakOptions> = {}) {
  const log: string[] = [];
  const result = await runSoak({ ...model.options, schedule, log: (line) => log.push(line), ...extra });
  return { result, log };
}

test("a run in which the wall display recovers from every interruption passes, and its log lists every interruption with its time and recovery time, and the memory and storage samples, and ends with pass", async () => {
  const model = household();
  const schedule = fastSchedule();
  const { result, log } = await soak(model, schedule, { growthAfterSamples: 2 });
  assert.deepEqual(result, { passed: true, reason: "every interruption was recovered from, the health report was good at the end, and memory and storage did not grow without bound" });
  assert.deepEqual(model.caused.map(({ kind }) => kind), schedule.map(({ kind }) => kind));
  for (const { number, kind } of schedule) {
    const line = log.find((each) => each.includes(`interruption ${number} (${kind})`) && each.includes("recovered"));
    assert.ok(line, `Expected the log to record interruption ${number}, ${kind}, and its recovery:\n${log.join("\n")}`);
    assert.match(line, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \+\d\d:\d\d:\d\d /, "Expected the line to give its time");
    assert.match(line, /recovered \d+(\.\d)? s after it ended, showing "Soak event \d+[^"]*"/);
  }
  assert.ok(log.some((line) => /sample server: memory 100\.\d MB, storage 2\.0 MB/.test(line)), log.join("\n"));
  assert.ok(log.some((line) => /sample wall display: memory 300\.0 MB, storage 40\.0 MB/.test(line)), log.join("\n"));
  assert.match(log.at(-1)!, /^.* result: pass: every interruption was recovered from/);
});

test("the household's events are created, renamed and removed between interruptions, and one is created during each interruption that leaves the server up", async () => {
  const model = household();
  let most = 0;
  const { create } = model.options.household;
  model.options.household.create = async (title) => { await create(title); most = Math.max(most, model.held.length); };
  const { log } = await soak(model);
  assert.ok(log.some((line) => /changed: renamed "Soak event \d+" to "Soak event \d+, moved"/.test(line)), log.join("\n"));
  assert.ok(log.some((line) => /changed: removed "Soak event \d+/.test(line)), log.join("\n"));
  for (const { kind, changedDuring } of model.caused) assert.equal(changedDuring, !kind.startsWith("server"), kind);
  assert.ok(most <= 3, `Expected at most three of the soak's events held at once, got ${most}`);
});

test("two runs against one household, with the same seed and with different ones, give it no event of the same title", async () => {
  const model = household();
  const given: string[][] = [];
  for (const seed of [91, 91, 7]) {
    model.given.length = 0;
    const { result } = await soak(model, soakSchedule({ seed, kinds: allKinds, eachKindOnce: true, waits: { shortest: 1, longest: 3 }, lasting: { short: [1, 2], long: [3, 4], blank: [1, 2] } }));
    assert.equal(result.passed, true, result.reason);
    assert.ok(model.given.length > allKinds.length, "Expected the run to have created and renamed events");
    given.push([...model.given]);
  }
  const titles = given.flat();
  assert.deepEqual(titles.filter((title, at) => titles.indexOf(title) !== at), [], "Expected no title given twice");
});

test("a run against a household that holds the events an earlier run left behind, on the same date and on another date of the month shown, recovers from every interruption and passes, and leaves them there", async () => {
  // Every event an earlier run gave the household, as one that was killed at any moment may have left it, and those of a
  // run from before each run had titles of its own.
  const earlier = household();
  await soak(earlier);
  const titles = [...earlier.given, "Soak event 1", "Soak event 2", "Soak event 1, moved", "Soak event 2, moved"];
  const holding = titles.flatMap((title) => [{ title, date: today }, { title, date: anotherDate }]);
  const model = household({ holding });
  const { result, log } = await soak(model);
  assert.equal(result.passed, true, result.reason);
  assert.equal(log.filter((line) => /: recovered /.test(line)).length, allKinds.length);
  assert.deepEqual(model.held, holding);
});

/** Events of the household's own, one of them titled as an event of an earlier run of the soak test. */
const householdsOwn: readonly HeldEvent[] = [{ title: "Dentist", date: today }, { title: "Soak event 1", date: today }, { title: "Swimming", date: anotherDate }];

test("after a run that passed, one that failed, one whose change to an event failed and one that was stopped early, the household holds none of the run's events and still holds every other event, and the last line of the log is the result", async () => {
  const passed = household({ holding: householdsOwn });
  const passing = await soak(passed);
  assert.equal(passing.result.passed, true);
  assert.deepEqual(passed.held, householdsOwn);
  assert.match(passing.log.at(-1)!, / result: pass: /);
  assert.match(passing.log.at(-2)!, / changed: removed "Soak event \d+(, moved)?" at the end of the run$/);

  const failed = household({ stuckAfter: 3, holding: householdsOwn });
  const failing = await soak(failed);
  assert.match(failing.result.reason, /^interruption 3 \(.*\) was not recovered from/);
  assert.deepEqual(failed.held, householdsOwn);
  assert.match(failing.log.at(-1)!, / result: fail: interruption 3 /);

  const broken = household({ holding: householdsOwn });
  const { rename } = broken.options.household;
  let renames = 0;
  // The household is given the change, and its confirmation is lost: which title the event has is not known.
  broken.options.household.rename = async (from, to) => { await rename(from, to); if (++renames === 2) throw new Error("the page did not say Event saved."); };
  await assert.rejects(soak(broken), /^Error: the page did not say Event saved\.$/);
  assert.deepEqual(broken.held, householdsOwn);

  const stopped = household({ holding: householdsOwn });
  const controller = new AbortController();
  const log: string[] = [];
  await runSoak({ ...stopped.options, schedule: fastSchedule(), signal: controller.signal, log(line) {
    log.push(line);
    if (line.includes("interruption 2 (") && line.includes(": caused")) controller.abort();
  } });
  assert.deepEqual(stopped.held, householdsOwn);
  assert.match(log.at(-1)!, / result: stopped early, after interruption 1$/);
});

test("an event whose creation failed is removed at the end when the household was given it all the same, and nothing is said of it when it was not", async () => {
  for (const given of [true, false]) {
    const model = household({ holding: householdsOwn });
    const { create } = model.options.household;
    let failedTitle = "";
    model.options.household.create = async (title) => { failedTitle = title; if (given) await create(title); throw new Error("the page did not say Event saved."); };
    const log: string[] = [];
    await assert.rejects(runSoak({ ...model.options, schedule: fastSchedule(), log: (line) => log.push(line) }), /^Error: the page did not say Event saved\.$/);
    assert.deepEqual(model.held, householdsOwn);
    assert.deepEqual(log.filter((line) => line.includes("Soak event")).map((line) => line.replace(/^\S+ \S+ /, "")),
      given ? [`changed: removed "${failedTitle}" at the end of the run`] : []);
  }
});

test("when an event cannot be removed at the end, the log names it and why, the other events are still removed, and the result stays what it was", async () => {
  const outcomes: { stuckAfter?: number; stop?: boolean; passed: boolean; last: RegExp }[] = [
    { passed: true, last: / result: pass: every interruption was recovered from/ },
    { stuckAfter: 2, passed: false, last: / result: fail: interruption 2 \(.*\) was not recovered from/ },
    { stop: true, passed: false, last: / result: stopped early, after interruption 2$/ },
  ];
  for (const { stuckAfter, stop, passed, last } of outcomes) {
    const undisturbed = await soak(household({ stuckAfter }), fastSchedule(), { growthAfterSamples: 2 });
    const model = household({ stuckAfter, holding: householdsOwn });
    const controller = new AbortController();
    const { remove } = model.options.household;
    let refused = "";
    let atTheEnd = false;
    model.options.household.remove = async (title) => {
      if (atTheEnd && (!refused || refused === title)) {
        refused = title;
        throw new Error("the server did not answer\nCall log: opening the page");
      }
      await remove(title);
    };
    model.options.health = async () => { atTheEnd = true; return { status: "working" }; };
    const log: string[] = [];
    const result = await runSoak({ ...model.options, schedule: fastSchedule(), growthAfterSamples: 2, removeWithin: 50, signal: controller.signal, log(line) {
      log.push(line);
      if (line.includes("interruption 2 (") && line.includes("recovered")) {
        if (stuckAfter || stop) atTheEnd = true;
        if (stop) controller.abort();
      }
    } });
    assert.ok(refused, "Expected an event to be left");
    assert.ok(log.some((line) => line.endsWith(` changed: could not remove "${refused}" at the end of the run, and the household may still hold it: the server did not answer`)), log.join("\n"));
    assert.deepEqual(model.held, [...householdsOwn, { title: refused, date: today }]);
    assert.equal(result.passed, passed);
    if (!stop) assert.deepEqual(result, undisturbed.result);
    assert.match(log.at(-1)!, last);
  }
});

test("a server that is still down when the run ends, as after a stop during its restart, is asked again until it answers, and the run's events are then removed", async () => {
  const model = household({ holding: householdsOwn });
  const { holds, remove } = model.options.household;
  let asked = 0;
  let removals = 0;
  model.options.health = async () => {
    model.options.household.holds = async (title) => { if (++asked <= 5) throw new Error("the server did not answer"); return holds(title); };
    // One removal reaches the household, and the answer to it is lost.
    model.options.household.remove = async (title) => { await remove(title); if (++removals === 1) throw new Error("the page did not say Event deleted."); };
    return { status: "working" };
  };
  const { result, log } = await soak(model);
  assert.equal(result.passed, true);
  assert.deepEqual(model.held, householdsOwn);
  assert.ok(asked > 5);
  assert.ok(!log.some((line) => line.includes("could not remove")), log.join("\n"));
  assert.equal(log.filter((line) => / changed: removed ".*" at the end of the run$/.test(line)).length, 2, log.join("\n"));
  assert.equal(log.filter((line) => line.includes(" is no longer on its date, after the run asked for it to be removed: ")).length, 1, log.join("\n"));
});

test("a run stopped while it creates, renames or removes an event causes no further interruption, which could be a restart of a machine", async () => {
  for (const change of ["create", "rename", "remove"] as const) {
    const model = household({ holding: householdsOwn });
    const controller = new AbortController();
    const { household: events } = model.options;
    const original = events[change] as (...titles: string[]) => Promise<void>;
    let causedBefore = -1;
    events[change] = async (...titles: string[]) => {
      await original(...titles);
      if (causedBefore < 0) causedBefore = model.caused.length;
      controller.abort();
    };
    const { result, log } = await soak(model, fastSchedule(), { signal: controller.signal });
    assert.ok(causedBefore >= 0, `Expected the run to ${change} an event`);
    assert.equal(model.caused.length, causedBefore, change);
    assert.ok(log.at(-1)!.endsWith(` result: stopped early, ${causedBefore ? `after interruption ${causedBefore}` : "before any interruption was recovered from"}`), log.at(-1));
    assert.equal(result.passed, false);
    assert.deepEqual(model.held, householdsOwn, change);
  }
});

test("an event of the run that the household changes while the run goes on is left alone and named in the log, and the run goes on and passes", async () => {
  for (const change of ["rename", "remove"] as const) {
    const model = household({ holding: householdsOwn });
    const { household: events } = model.options;
    const original = events[change] as (...titles: string[]) => Promise<void>;
    let changed = "";
    events[change] = async (...titles: string[]) => {
      if (!changed) {
        changed = titles[0];
        model.held.find(({ title }) => title === changed)!.title = "Renamed by the household";
        throw new ChangedByHousehold(`the household shows 0 events titled "${changed}" on the date it was created on`);
      }
      return original(...titles);
    };
    const { result, log } = await soak(model);
    assert.equal(result.passed, true, result.reason);
    assert.equal(model.caused.length, allKinds.length);
    assert.deepEqual(model.held.map(({ title }) => title).sort(), [...householdsOwn.map(({ title }) => title), "Renamed by the household"].sort(), change);
    assert.equal(log.filter((line) => line.endsWith(` changed: left "${changed}" alone from now on: the household shows 0 events titled "${changed}" on the date it was created on`)).length, 1, log.join("\n"));
  }
});

test("what the run changed besides its events is put back before the result is logged, however the run ended; what cannot be put back is named in the log, and neither the rest nor the result changes for it", async () => {
  const runs: { model: ReturnType<typeof household>; last: RegExp | undefined }[] = [
    { model: household(), last: / result: pass: / }, { model: household({ stuckAfter: 1 }), last: / result: fail: interruption 1 / }, { model: household(), last: undefined },
  ];
  // The third ends with an error, as when an event cannot be created.
  runs[2].model.options.household.create = async () => { throw new Error("the page did not say Event saved."); };
  for (const { model, last } of runs) {
    const done: string[] = [];
    const log: string[] = [];
    const run = runSoak({ ...model.options, schedule: fastSchedule(), log: (line) => log.push(line), putBackWithin: 50, puttingBack: [
      { what: "unpair the run's own wall display", async does() { assert.equal(model.held.length, 0, "Expected the run's events to be removed first"); done.push("pairing"); return "unpaired the run's own wall display"; } },
      { what: "unpair a wall display", does: () => new Promise(() => undefined) },
      { what: "remove the run's own files", async does() { done.push("files"); throw new Error("ENOTEMPTY: directory not empty\nrmdir"); } },
    ] });
    if (last) await run;
    else await assert.rejects(run, /^Error: the page did not say Event saved\.$/);
    assert.deepEqual(done, ["pairing", "files"]);
    const said = log.map((line) => line.replace(/^\S+ \S+ /, ""));
    const from = said.indexOf("put back: unpaired the run's own wall display");
    assert.deepEqual(said.slice(from, from + 3), ["put back: unpaired the run's own wall display", "could not unpair a wall display: it was not done in time",
      "could not remove the run's own files: ENOTEMPTY: directory not empty"]);
    if (last) assert.match(log.at(-1)!, last);
    assert.equal(log.length, from + 3 + (last ? 1 : 0));
  }
});

test("the verdict is logged as it is reached, before the run removes its events and puts back what else it changed, which may take minutes, and the result is still the last line", async () => {
  const broken = household();
  broken.options.household.create = async () => { throw new Error("the page did not say Event saved.\nCall log:"); };
  const runs = [
    { model: household(), verdict: "pass: every interruption was recovered from" }, { model: household({ stuckAfter: 1 }), verdict: "fail: interruption 1 " },
    { model: broken, verdict: "fail: the soak test could not run: the page did not say Event saved." },
  ];
  for (const { model, verdict } of runs) {
    const log: string[] = [];
    await runSoak({ ...model.options, schedule: fastSchedule(), log: (line) => log.push(line.replace(/^\S+ \S+ /, "")),
      puttingBack: [{ what: "unpair the run's own wall display", async does() { return "unpaired the run's own wall display"; } }] }).catch(() => undefined);
    const at = log.findIndex((line) => line.startsWith(`verdict: ${verdict}`));
    assert.ok(at >= 0, log.join("\n"));
    const after = log.slice(at + 1);
    assert.ok(after.includes("put back: unpaired the run's own wall display") && log.slice(0, at).every((line) => !/at the end of the run|put back:/.test(line)), log.join("\n"));
    if (model !== broken) assert.ok(log.at(-1)!.startsWith(`result: ${verdict}`), log.at(-1));
  }
});

test("an event whose removal failed and that is then gone from its date is not said to be removed, as the household may have moved it meanwhile", async () => {
  const model = household();
  const { remove } = model.options.household;
  model.options.health = async () => {
    model.options.household.remove = async (title) => { await remove(title); throw new Error("the page did not say Event deleted."); };
    return { status: "working" };
  };
  const { log } = await soak(model);
  assert.ok(!log.some((line) => / changed: removed ".*" at the end of the run$/.test(line)), log.join("\n"));
  assert.equal(log.filter((line) => / changed: "Soak event \d+(, moved)?" is no longer on its date, after the run asked for it to be removed: /.test(line)).length, 3, log.join("\n"));
});

test("an event of the run that the household itself gave another title is left as it is, and the log names it as not removed", async () => {
  const model = household();
  model.options.health = async () => { model.held.at(-1)!.title = "Renamed by the household"; return { status: "working" }; };
  const { result, log } = await soak(model);
  assert.equal(result.passed, true);
  assert.deepEqual(model.held.map(({ title }) => title), ["Renamed by the household"]);
  assert.ok(log.some((line) => / changed: could not remove "Soak event \d+" at the end of the run, .*: the household shows no event of that title on its date$/.test(line)), log.join("\n"));
});

test("removing the events at the end is given up after the time allowed, naming each event it did not get to, so that a household that never answers does not keep the result from the log", { timeout: 10_000 }, async () => {
  const model = household();
  model.options.health = async () => { model.options.household.holds = () => new Promise(() => undefined); return { status: "working" }; };
  const { result, log } = await soak(model, fastSchedule(), { removeWithin: 50 });
  assert.equal(result.passed, true);
  const left = log.filter((line) => line.includes(" could not remove "));
  assert.equal(left.length, model.held.length, log.join("\n"));
  for (const { title } of model.held) assert.ok(left.some((line) => line.includes(`"${title}"`) && line.endsWith(": the household did not answer in time")), left.join("\n"));
  assert.match(log.at(-1)!, / result: pass: /);
});

test("each line of the log about an event gives the title the event has in the household at that moment", async () => {
  const model = household();
  const about: string[] = [];
  const log = (line: string) => {
    const titles = [...line.matchAll(/"(Soak event [^"]*)"/g)].map(([, title]) => title);
    if (!titles.length) return;
    about.push(line);
    const held = model.held.map(({ title }) => title);
    const [first, second] = titles;
    const cases: [RegExp, string | undefined, string | undefined][] = [
      [/ changed: created /, first, undefined], [/ changed: renamed /, second, first], [/ changed: removed /, undefined, first], [/ recovered .* showing /, first, second],
    ];
    const [, has, hasNot] = cases.find(([pattern]) => pattern.test(line)) ?? assert.fail(`Unexpected line about an event: ${line}`);
    if (has) assert.ok(held.includes(has), `Expected the household to hold "${has}", as "${line}" says; it holds ${held.join("; ")}`);
    if (hasNot) assert.ok(!held.includes(hasNot) && model.given.includes(hasNot), `Expected "${hasNot}" to be a title the household had, as "${line}" says`);
  };
  await runSoak({ ...model.options, schedule: fastSchedule(), log });
  for (const said of ["created", "renamed", "removed", "recovered"]) assert.ok(about.some((line) => line.includes(` ${said} `)), `Expected a line of an event ${said}`);
});

test("a run in which the wall display is kept from recovering fails, names the interruption, and causes nothing after it", async () => {
  const model = household({ stuckAfter: 2 });
  const schedule = fastSchedule();
  const { result, log } = await soak(model, schedule);
  const { number, kind } = schedule[1];
  assert.equal(result.passed, false);
  assert.equal(result.reason, `interruption ${number} (${kind}) was not recovered from within 0.2 s: the wall display shows the disconnected calendar snapshot`);
  assert.equal(model.caused.length, 2);
  assert.match(log.at(-1)!, new RegExp(`result: fail: interruption 2 \\(${kind}\\) was not recovered from`));
});

test("after a recovery the watcher fails a wall display that is back but does not show the event created during the interruption or just before it", async () => {
  const model = household({ staleAfter: 3 });
  const { result } = await soak(model);
  assert.equal(result.passed, false);
  assert.match(result.reason, /^interruption 3 \(.*\) was not recovered from within 0\.2 s: the wall display does not show "Soak event \d+[^"]*"$/);
});

test("a run whose installation's health report is not good at the end fails, saying so", async () => {
  const { result, log } = await soak(household({ health: "failing" }));
  assert.deepEqual(result, { passed: false, reason: "the installation's health report at the end said failing" });
  assert.match(log.at(-1)!, /result: fail: the installation's health report at the end said failing$/);
});

test("a run whose memory keeps growing fails, naming what grew", async () => {
  const schedule = soakSchedule({ seed: 3, kinds: ["client restart"], hours: 0.0001, waits: { shortest: 1, longest: 1 } });
  const { result } = await soak(household({ growth: 1 }), [...schedule, ...schedule, ...schedule].map((each, at) => ({ ...each, number: at + 1 })),
    { growthAfterSamples: 6 });
  assert.equal(result.passed, false);
  assert.match(result.reason, /^the server's memory grew from [\d.]+ MB to [\d.]+ MB/);
});

test("a run with too few samples to judge growth by passes saying what was not checked, rather than that it did not grow", async () => {
  const { result, log } = await soak(household(), fastSchedule(["client restart"]), { growthAfterSamples: 1000 });
  assert.equal(result.passed, true);
  assert.match(result.reason, new RegExp("^every interruption was recovered from, and the health report was good at the end; not checked for growth, which takes 1000 samples: "
    + "the server's memory \\((\\d+) samples\\), the server's storage \\(\\1 samples\\), the wall display's memory \\(\\1 samples\\), the wall display's storage \\(\\1 samples\\)$"));
  assert.ok(log.at(-1)!.endsWith(`result: pass: ${result.reason}`));
});

test("a sample whose storage could not be read keeps its memory, the log says why the storage is missing, and the result says that only the storage was not checked for growth", async () => {
  const model = household();
  model.options.samplers = [{ name: "wall display", async sample() { return { memory: 300_000_000, notRead: { storage: "du failed: exit status 1, No such file or directory" } }; } }];
  const { result, log } = await soak(model, fastSchedule(["client restart"]), { growthAfterSamples: 2 });
  assert.ok(log.some((line) => line.endsWith(" sample wall display: memory 300.0 MB; storage not read: du failed: exit status 1, No such file or directory")), log.join("\n"));
  assert.deepEqual(result, { passed: true, reason: "every interruption was recovered from, and the health report was good at the end; the wall display's memory did not grow without bound; "
    + "not checked for growth, which takes 2 samples: the wall display's storage (0 samples)" });
});

test("memory read in only some of the samples is judged by the readings there are, so that its growth is not missed", async () => {
  const model = household();
  let taken = 0;
  model.options.samplers = [{ name: "wall display", async sample() {
    taken += 1;
    return taken % 5 ? { notRead: { memory: "ps failed" } } : { memory: 100_000_000 * taken };
  } }];
  const times = <T>(count: number, each: T) => Array.from({ length: count }, () => each);
  const schedule = times(30, fastSchedule(["client restart"])[0]).map((each, at) => ({ ...each, waitBefore: 5, number: at + 1 }));
  const { result } = await soak(model, schedule, { growthAfterSamples: 6 });
  assert.match(result.reason, /^the wall display's memory grew from /, `after ${taken} samples`);
});

test("a run stopped early ends its log with a line that says so and names the last interruption", async () => {
  const controller = new AbortController();
  const model = household();
  const schedule = fastSchedule();
  const log: string[] = [];
  const result = await runSoak({
    ...model.options, schedule, signal: controller.signal,
    log(line) {
      log.push(line);
      if (line.includes("interruption 2 (") && line.includes("recovered")) controller.abort();
    },
  });
  assert.deepEqual(result, { passed: false, reason: "the run was stopped early, after interruption 2" });
  assert.match(log.at(-1)!, /result: stopped early, after interruption 2$/);
  assert.equal(model.caused.length, 2);
});

test("an interruption that fails because the run was stopped while it lasted, as Ctrl-C ends the command that causes it too, leaves the run stopped early and not failed", async () => {
  const model = household({ holding: householdsOwn });
  const controller = new AbortController();
  model.options.causes = { "server restart": async () => { controller.abort(); throw new Error("ssh was ended by SIGINT"); } };
  const { result, log } = await soak(model, fastSchedule(["server restart"]), { signal: controller.signal });
  assert.deepEqual(result, { passed: false, reason: "the run was stopped early, before any interruption was recovered from" });
  assert.match(log.at(-1)!, / result: stopped early, before any interruption was recovered from$/);
  assert.deepEqual(model.held, householdsOwn);
});

test("the log names the kinds of interruption the run does not cause, those that none of its adapters can cause", async () => {
  const kinds = ["client restart", "server restart"] as const;
  const model = household();
  model.options.causes = Object.fromEntries(kinds.map((kind) => [kind, model.options.causes[kind]]));
  const { log } = await soak(model, fastSchedule(kinds));
  assert.ok(log.some((line) => line.endsWith("not caused in this run: blank and wake, short network loss, long network loss, client machine restart, server machine restart")),
    log.join("\n"));
});

test("an interruption that the installation or the wall display does not go through as asked fails the run, naming it and what went wrong; what a cause saw while it lasted is logged", async () => {
  const model = household();
  const schedule = fastSchedule(["long network loss", "client restart"]);
  const failing: Causes = {
    "long network loss": async () => "the wall display showed the disconnected calendar snapshot while it lasted",
    "client restart": async () => { throw new Error("the wall display did not start again"); },
  };
  const { result, log } = await soak({ ...model, options: { ...model.options, causes: failing } }, schedule);
  assert.ok(log.some((line) => /interruption \d \(long network loss\): ended .* after it was caused; the wall display showed the disconnected calendar snapshot while it lasted$/.test(line)), log.join("\n"));
  assert.equal(result.passed, false);
  assert.match(result.reason, /^interruption \d \(client restart\) failed while it lasted: the wall display did not start again$/);
});

test("the first signal stops the run, a second Ctrl-C a second or more later ends it at once, and neither the signal that npm passes on nor a terminal that closes, however often it is told, does", () => {
  let time = 0;
  const stops: string[] = [];
  const handler = () => stopOnSignals({ stop: () => stops.push(`stop at ${time}`), endAtOnce: () => stops.push(`end at ${time}`), now: () => time });
  const sends = (...signals: [number, "SIGINT" | "SIGTERM" | "SIGHUP"][]) => {
    stops.length = 0;
    const receive = handler();
    for (const [at, signal] of signals) { time = at; receive(signal); }
    return [...stops];
  };
  assert.deepEqual(sends([5_000, "SIGINT"], [5_020, "SIGINT"], [5_999, "SIGINT"]), ["stop at 5000"]);
  assert.deepEqual(sends([5_000, "SIGINT"], [6_000, "SIGINT"]), ["stop at 5000", "end at 6000"]);
  assert.deepEqual(sends([5_000, "SIGHUP"], [9_000, "SIGHUP"], [10_000, "SIGTERM"]), ["stop at 5000", "end at 10000"]);
});

const address = ["https://192.168.50.20:8443", "--certificate-authority", "ca.pem"];
const container = [...address, "--adapter", "container", "--compose-project", "openskyframe"];

test("the soak test is asked for as the install check is, and runs for 72 hours from the seed 91 with five minutes for each recovery unless asked otherwise", () => {
  const asked = readSoakArguments(container);
  assert.ok(asked);
  assert.deepEqual({ seed: asked.seed, hours: asked.hours, rehearsal: asked.rehearsal, recoverWithin: asked.recoverWithin, log: asked.log },
    { seed: soakSeed, hours: 72, rehearsal: false, recoverWithin: recoveryWithin, log: undefined });
  assert.equal(soakSeed, 91);
  const other = readSoakArguments([...container, "--seed", "7", "--hours", "1.5", "--log", "soak.log", "--recover-within", "120"]);
  assert.deepEqual({ seed: other?.seed, hours: other?.hours, log: other?.log, recoverWithin: other?.recoverWithin }, { seed: 7, hours: 1.5, log: "soak.log", recoverWithin: 120_000 });
  const rehearsal = readSoakArguments([...container, "--rehearsal"]);
  assert.deepEqual({ rehearsal: rehearsal?.rehearsal, recoverWithin: rehearsal?.recoverWithin }, { rehearsal: true, recoverWithin: 90_000 });
  assert.equal(readSoakArguments([...container, "--rehearsal", "--prevent-recovery"])?.recoverWithin, 30_000);
});

test("the soak test answers a misuse with nothing to run", () => {
  for (const args of [address, [...container, "--prevent-recovery"], [...container, "--rehearsal", "--hours", "2"], [...container, "--seed", "x"],
    [...container, "--seed", "-1"], [...container, "--hours", "0"], [...container, "--log"], [...container, "--seed", "1", "--seed", "2"],
    [...container, "--elsewhere", "x"]]) {
    assert.equal(readSoakArguments(args), undefined, JSON.stringify(args));
  }
});

test("on the Compose path the soak test restarts the server's service as a server restart, and the container engine as its machine restart only when asked to; on the native path the machine is restarted only through a command that reaches it", () => {
  assert.deepEqual(causableKinds(readSoakArguments(container)!.adapter), ["client restart", "server restart", "short network loss", "long network loss"]);
  const engine = readSoakArguments([...container, "--restart", "engine"])!.adapter;
  assert.deepEqual(causableKinds(engine), ["client restart", "server restart", "short network loss", "long network loss", "server machine restart"]);
  assert.ok(engine.usage);
  assert.ok(!causableKinds(readSoakArguments([...address, "--adapter", "service"])!.adapter).includes("server machine restart"));
  assert.ok(causableKinds(readSoakArguments([...address, "--adapter", "service", "--through", "ssh root@192.168.50.20"])!.adapter).includes("server machine restart"));
});

const kiosk = [...container, "--packaged-client", "/tmp/kiosk-firefox", "--kiosk", "ssh root@192.168.50.30"];

test("with the kiosk adapter the soak test blanks and wakes the wall display, so its log no longer lists blank and wake as not caused, and it restarts the wall display's machine only when asked to", () => {
  const asked = readSoakArguments(kiosk);
  assert.ok(asked?.kiosk);
  assert.equal(asked.wallDisplay.packagedClient, true);
  assert.deepEqual(asked.kinds, ["blank and wake", "client restart", "server restart", "short network loss", "long network loss"]);
  assert.deepEqual(causableKinds(asked.adapter), ["client restart", "server restart", "short network loss", "long network loss"]);
  const rebooting = readSoakArguments([...kiosk, "--restart-client-machine"]);
  assert.deepEqual(rebooting?.kinds, ["blank and wake", "client restart", "server restart", "short network loss", "long network loss", "client machine restart"]);
  assert.equal(readSoakArguments(container)?.kiosk, undefined);
});

test("the soak test causes only the kinds --causes names, among those its adapters can cause", () => {
  assert.deepEqual(readSoakArguments([...kiosk, "--rehearsal", "--causes", "blank and wake"])?.kinds, ["blank and wake"]);
  assert.deepEqual(readSoakArguments([...container, "--causes", "server restart, client restart"])?.kinds, ["server restart", "client restart"]);
  for (const causes of ["blank and wake", "client machine restart", "restart", "", "server restart,server restart"]) {
    assert.equal(readSoakArguments([...container, "--causes", causes]), undefined, causes);
  }
});

test("kept from recovering, the soak test with the kiosk adapter keeps the display from waking, and without it keeps the network from coming back", () => {
  assert.deepEqual(readSoakArguments([...kiosk, "--rehearsal", "--prevent-recovery"])?.kinds, ["blank and wake"]);
  assert.deepEqual(readSoakArguments([...container, "--rehearsal", "--prevent-recovery"])?.kinds, ["short network loss"]);
});

test("the kiosk adapter is asked for with the packaged client's launcher and a command that reaches the wall display's machine", () => {
  for (const args of [[...container, "--kiosk", "ssh root@192.168.50.30"], [...kiosk.slice(0, -1), " "], [...container, "--restart-client-machine"],
    [...kiosk, "--rehearsal", "--prevent-recovery", "--causes", "blank and wake"]]) {
    assert.equal(readSoakArguments(args), undefined, JSON.stringify(args));
  }
});

/** A look at a wall display that shows the live calendar with the event expected, as the watcher reads it. */
const live: WallReading = { snapshot: false, saysDisconnected: false, addEvent: "usable", connectionLost: false, path: "/wall/calendar", shows: true, stillShowsGone: false };
const expected = { shows: "Soak event 2", gone: "Soak event 1" };

test("the watcher takes a wall display to have recovered when it shows the live calendar, usable, with the event expected and without the one removed", () => {
  assert.deepEqual(judgeWallDisplay(live, expected), { recovered: true });
  const cases: [Partial<WallReading>, string][] = [
    [{ snapshot: true }, "the wall display shows the disconnected calendar snapshot"],
    [{ saysDisconnected: true }, "the wall display says it is disconnected"],
    [{ addEvent: "none" }, "the wall display shows no usable calendar, at /wall/calendar"],
    // A calendar held for reading only with no picture over it is a page about to be replaced: not yet usable.
    [{ addEvent: "held" }, "the wall display shows no usable calendar, at /wall/calendar"],
    [{ shows: false }, 'the wall display does not show "Soak event 2"'],
    [{ stillShowsGone: true }, 'the wall display still shows "Soak event 1", which was removed'],
  ];
  for (const [differs, reason] of cases) assert.deepEqual(judgeWallDisplay({ ...live, ...differs }, expected), { recovered: false, reason }, JSON.stringify(differs));
});

test("under its idle picture or in the dark, a wall display has recovered when the calendar held under it, which a touch shows at once, is current, and the log says it was under the picture", () => {
  for (const [picture, name] of [["picture", "idle picture"], ["dark", "dark screen"], ["clear layer", "clear layer"]] as const) {
    // The page held under a picture has its controls inert, as a calendar for reading only (#383, #416).
    assert.deepEqual(judgeWallDisplay({ ...live, picture, addEvent: "held" }, expected),
      { recovered: true, note: `under its ${name}, the calendar that a touch shows at once being current` }, picture);
    assert.deepEqual(judgeWallDisplay({ ...live, picture, addEvent: "usable" }, expected),
      { recovered: true, note: `under its ${name}, the calendar that a touch shows at once being current` }, picture);
    assert.deepEqual(judgeWallDisplay({ ...live, picture, addEvent: "none" }, expected),
      { recovered: false, reason: `the wall display holds no calendar under its ${name}, at /wall/calendar` }, picture);
    assert.deepEqual(judgeWallDisplay({ ...live, picture, addEvent: "held", shows: false }, expected),
      { recovered: false, reason: `the wall display does not show "Soak event 2" under its ${name}` }, picture);
  }
});

test("under its idle picture, a wall display that says Connection lost has not recovered; once it no longer says so, the disconnected calendar page held there has, when its calendar is current", () => {
  for (const snapshot of [false, true]) {
    assert.deepEqual(judgeWallDisplay({ ...live, snapshot, picture: "picture", connectionLost: true, addEvent: snapshot ? "none" : "held" }, expected),
      { recovered: false, reason: 'the wall display says "Connection lost" over its idle picture' }, String(snapshot));
  }
  // The disconnected calendar page stays under the picture, brought up to date, until a touch (#365). It says it is
  // disconnected and has no Add event.
  const heldPage: WallReading = { ...live, snapshot: true, saysDisconnected: true, addEvent: "none" };
  for (const [picture, name] of [["picture", "idle picture"], ["dark", "dark screen"]] as const) {
    assert.deepEqual(judgeWallDisplay({ ...heldPage, picture }, expected),
      { recovered: true, note: `under its ${name}, the kept calendar that a touch shows before the live one being current` }, picture);
    assert.deepEqual(judgeWallDisplay({ ...heldPage, picture, shows: false }, expected),
      { recovered: false, reason: `the wall display does not show "Soak event 2" under its ${name}` }, picture);
  }
  // After a touch it is on screen, until the live page takes its place.
  assert.deepEqual(judgeWallDisplay({ ...heldPage, picture: "clear layer" }, expected),
    { recovered: false, reason: "the wall display shows the disconnected calendar snapshot" });
});

test("a long network loss is seen on the wall display as the disconnected calendar snapshot, as Connection lost over its idle picture, or not at all in the dark", () => {
  assert.equal(networkLossShown(live), undefined);
  assert.equal(networkLossShown({ ...live, picture: "picture" }), undefined);
  assert.equal(networkLossShown({ ...live, snapshot: true }), "showed the disconnected calendar snapshot");
  assert.equal(networkLossShown({ ...live, picture: "picture", connectionLost: true }), 'said "Connection lost" over its idle picture');
  assert.equal(networkLossShown({ ...live, picture: "dark" }), "was dark, where it does not say that the server is lost,");
});

test("a recovery the watcher saw under the wall display's idle picture is logged as such", async () => {
  const model = household();
  const schedule = fastSchedule(["client restart"]);
  const look = model.options.watcher.look;
  const { log } = await soak({ ...model, options: { ...model.options, watcher: {
    async look(expected) {
      const seen = await look(expected);
      return seen.recovered ? { recovered: true, note: "under its idle picture, the calendar that a touch shows at once being current" } : seen;
    },
  } } }, schedule);
  assert.ok(log.some((line) => /interruption 1 \(client restart\): recovered [\d.]+ s after it ended, showing "Soak event \d+[^"]*"; under its idle picture, the calendar that a touch shows at once being current$/.test(line)), log.join("\n"));
});
