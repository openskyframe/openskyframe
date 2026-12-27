// The soak test's driver and watcher (spec #91, #257), and how the command is asked for, with stand-ins for the installation, the wall display and the
// household that change a small model of what the wall display shows. The driver against a real installation is
// tested by the compressed rehearsal in CI (test/compose-path.sh soak-rehearsal).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  disconnectedShownWithin, interruptionKinds, judgeWallDisplay, networkLossShown, recoveryWithin, runSoak, soakSchedule, type Causes, type InterruptionKind,
  type SoakOptions, type WallReading,
} from "./soak-run.ts";
import { causableKinds, readSoakArguments, soakSeed } from "./soak.ts";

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

/**
 * A small model of an installation and its wall display: the events the household holds, and those the wall display
 * shows, which it catches up with when nothing keeps it from the server. A cause marks the wall display out of touch
 * while it lasts; `stuckAfter` keeps it out of touch from that interruption on, as a wall display that never recovers.
 */
function household({ stuckAfter, staleAfter, health = "working", growth = 0 }: {
  stuckAfter?: number; staleAfter?: number; health?: string; growth?: number;
} = {}) {
  const held = new Set<string>();
  let shown = new Set<string>();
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
      async create(title) { held.add(title); },
      async rename(from, to) { held.delete(from); held.add(to); },
      async remove(title) { held.delete(title); },
    },
    watcher: {
      async look({ shows, gone }) {
        if (!outOfTouch && !stale) shown = new Set(held);
        if (outOfTouch) return { recovered: false, reason: "the wall display shows the disconnected calendar snapshot" };
        if (!shown.has(shows)) return { recovered: false, reason: `the wall display does not show "${shows}"` };
        if (gone && shown.has(gone)) return { recovered: false, reason: `the wall display still shows "${gone}"` };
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
  return { options, caused, held };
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
  const { log } = await soak(model);
  assert.ok(log.some((line) => /changed: renamed "Soak event \d+" to "Soak event \d+, moved"/.test(line)), log.join("\n"));
  assert.ok(log.some((line) => /changed: removed "Soak event \d+/.test(line)), log.join("\n"));
  for (const { kind, changedDuring } of model.caused) assert.equal(changedDuring, !kind.startsWith("server"), kind);
  assert.ok(model.held.size <= 3, `Expected at most three of the soak's events held at once, got ${[...model.held].join(", ")}`);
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
