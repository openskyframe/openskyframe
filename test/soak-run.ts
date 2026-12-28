// The soak test's driver and watcher (spec #91, N-06, #257), apart from what they drive. On a schedule fixed by a seed,
// the driver causes each interruption through the cause given for its kind, which an adapter of the installation or
// of the wall display provides (soak.ts), and makes ordinary changes to the household's events between them. After
// each one the watcher reads the wall display from outside, without a touch, until it shows a current, usable
// calendar with the event created during the interruption or just before it, or the time allowed for recovery runs
// out. Memory and storage are sampled as it goes. The run passes when every interruption was recovered from, the
// installation's health report is good at the end, and memory and storage did not grow without bound; what had too few
// samples to be judged for growth does not fail the run, and the result names it. Its log is
// the evidence: one line for each thing that happened, each with its time, and a last line with the result.
// The household may be a real one, and may hold the events of an earlier run: each run titles its events as no other run
// does, changes and removes only those, and removes the last of them when it ends, however it ends.
import { randomInt } from "node:crypto";
import { refreshInterval, serverAnswerTimeout } from "../src/browser/wall-connection-timing.ts";

/** What the driver can do to an installation and its wall display. */
export const interruptionKinds = [
  "blank and wake",
  "client restart",
  "server restart",
  "short network loss",
  "long network loss",
  "client machine restart",
  "server machine restart",
] as const;
export type InterruptionKind = (typeof interruptionKinds)[number];

/**
 * The longest the wall display takes to show the disconnected calendar snapshot once the server cannot be reached:
 * its next snapshot request, at most one refresh interval away, and the time that request has to be answered. A short
 * network loss lasts less than this, and a long one more.
 */
export const disconnectedShownWithin = refreshInterval + serverAnswerTimeout;

/** One interruption of the schedule: what is caused, after how long a wait, and for how long when it lasts. */
export type Interruption = { number: number; kind: InterruptionKind; waitBefore: number; lasts?: number };

/** The ranges, in milliseconds, that a schedule draws from. */
export type ScheduleRanges = {
  /** The wait before each interruption, in which the household's events are changed. */
  waits: { shortest: number; longest: number };
  /** How long a network loss, short or long, and a blank display last. */
  lasting: { short: [number, number]; long: [number, number]; blank: [number, number] };
};

const second = 1000;
const minute = 60 * second;

/** The ranges of a 72-hour run: an interruption every 5 to 25 minutes, and a blank display of up to 20 minutes. */
export const soakRanges: ScheduleRanges = {
  waits: { shortest: 5 * minute, longest: 25 * minute },
  lasting: {
    short: [2 * second, disconnectedShownWithin - 7 * second],
    long: [disconnectedShownWithin + 10 * second, 3 * minute],
    blank: [30 * second, 20 * minute],
  },
};

/** The ranges of the compressed rehearsal: minutes, not days. */
export const rehearsalRanges: ScheduleRanges = {
  waits: { shortest: 2 * second, longest: 5 * second },
  lasting: {
    short: [3 * second, 6 * second],
    long: [disconnectedShownWithin + 6 * second, disconnectedShownWithin + 9 * second],
    blank: [5 * second, 10 * second],
  },
};

/** How many times more often than a machine restart each other kind is drawn: a machine restarts at a slower rate. */
const machineRarity = 6;

/** A small random number generator (mulberry32) from a seed: the same seed gives the same numbers on every machine. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The schedule of a run from its seed: each kind given exactly once, in an order the seed gives, for the compressed
 * rehearsal; or, for a run of some hours, kinds drawn until the waits and what lasts fill them, a machine restart at a
 * slower rate than the rest. Only the kinds given are drawn, which are those the run's adapters can cause.
 */
export function soakSchedule({ seed, kinds, hours, eachKindOnce, ...ranges }: {
  seed: number; kinds: readonly InterruptionKind[]; hours?: number; eachKindOnce?: boolean;
} & Partial<ScheduleRanges>): Interruption[] {
  if (kinds.length === 0) return [];
  const { waits, lasting } = { ...(eachKindOnce ? rehearsalRanges : soakRanges), ...ranges };
  const random = seeded(seed);
  const between = ([low, high]: readonly [number, number]) => Math.round(low + random() * (high - low));
  const lastingOf = (kind: InterruptionKind) => kind === "short network loss" ? between(lasting.short)
    : kind === "long network loss" ? between(lasting.long) : kind === "blank and wake" ? between(lasting.blank) : undefined;
  const interruption = (kind: InterruptionKind, number: number): Interruption => {
    const waitBefore = between([waits.shortest, waits.longest]);
    const lasts = lastingOf(kind);
    return lasts === undefined ? { number, kind, waitBefore } : { number, kind, waitBefore, lasts };
  };
  if (eachKindOnce) {
    const order = [...kinds];
    for (let at = order.length - 1; at > 0; at--) {
      const other = Math.floor(random() * (at + 1));
      [order[at], order[other]] = [order[other], order[at]];
    }
    return order.map((kind, at) => interruption(kind, at + 1));
  }
  const weights = kinds.map((kind) => kind.includes("machine") ? 1 : machineRarity);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const draw = () => {
    let left = random() * total;
    for (const [at, weight] of weights.entries()) {
      left -= weight;
      if (left < 0) return kinds[at];
    }
    return kinds[kinds.length - 1];
  };
  const schedule: Interruption[] = [];
  const length = (hours ?? 72) * 60 * minute;
  for (let filled = 0; filled < length;) {
    const next = interruption(draw(), schedule.length + 1);
    schedule.push(next);
    filled += next.waitBefore + (next.lasts ?? 0);
  }
  return schedule;
}

/**
 * Causes one interruption and resolves once it has ended: the server or the client started again, the network back,
 * the display woken. While it lasts, when the server can still be reached by the household, it calls `during` once,
 * which changes the household's events. It may resolve with what it saw while the interruption lasted, which is logged,
 * and rejects when the installation or the wall display did not do what the interruption asks of it.
 */
export type Cause = (interruption: { lasts?: number; during(): Promise<void> }) => Promise<string | void>;
export type Causes = Partial<Record<InterruptionKind, Cause>>;

/** The ordinary changes the driver makes to the household's events, as a member of the household makes them. */
export type HouseholdEvents = {
  create(title: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(title: string): Promise<void>;
  /**
   * Whether the household holds the event created here with that title, or renamed to it, on the date it was created on.
   * Rejects when that cannot be told, as while the server is down.
   */
  holds(title: string): Promise<boolean>;
};

/**
 * The household changed or removed an event the run created, which is then the household's: the run leaves it alone.
 * Only a page the server answered can show that. A page that shows no event because the server is down rejects otherwise.
 */
export class ChangedByHousehold extends Error {}

/**
 * What the watcher reads on the wall display, from outside and without a touch, once. A recovery may carry a note of
 * what the wall display showed over the calendar, which is logged with it.
 */
export type Look = { recovered: true; note?: string } | { recovered: false; reason: string };

/** What one look reads of the wall display's page. */
export type WallReading = {
  /** Whether it shows the disconnected calendar snapshot. */
  snapshot: boolean;
  /** Whether a status on it says it is disconnected. */
  saysDisconnected: boolean;
  /**
   * Add event: shown and usable; held, there but inert, as on a calendar view held for reading only under the idle
   * picture or the dark, until the page that replaces it is in place (ADR-0025, #383, #416); or not there.
   */
  addEvent: "usable" | "held" | "none";
  /** What the idle module has laid over the page, if anything: its picture, the dark, or the clear layer after a touch. */
  picture?: "picture" | "dark" | "clear layer";
  /** Whether it says "Connection lost" over its idle picture, which goes on while the server is lost (#365). */
  connectionLost: boolean;
  /** The address of the page, for a failure message. */
  path: string;
  /** Whether it shows the event expected, on its date, and still the one removed. */
  shows: boolean;
  stillShowsGone: boolean;
};

const pictureNames = { picture: "idle picture", dark: "dark screen", "clear layer": "clear layer" } as const;

/**
 * Whether the wall display has recovered, from one look: a current, usable calendar, live and not the disconnected
 * calendar snapshot, with the event expected and without the one removed. Under the idle picture or the dark nobody
 * sees the calendar until a touch, and the touch shows at once the calendar held under it (#416): that calendar, for
 * reading only, is what is judged then, and the recovery says it was under the picture. A calendar held for reading
 * only with nothing over it is a page about to be replaced, and is not usable yet. A disconnected calendar page that is
 * covered as the server comes back stays until a touch too, with its calendar brought up to date (#365), and is judged
 * by that calendar.
 */
export function judgeWallDisplay(reading: WallReading, { shows, gone }: { shows: string; gone?: string }): Look {
  if (reading.connectionLost) return { recovered: false, reason: 'the wall display says "Connection lost" over its idle picture' };
  // It says it is disconnected and offers no Add event, whether or not the server is back.
  const heldSnapshot = reading.snapshot && (reading.picture === "picture" || reading.picture === "dark");
  if (reading.snapshot && !heldSnapshot) return { recovered: false, reason: "the wall display shows the disconnected calendar snapshot" };
  if (reading.saysDisconnected && !heldSnapshot) return { recovered: false, reason: "the wall display says it is disconnected" };
  const under = reading.picture && pictureNames[reading.picture];
  if (!heldSnapshot && (under ? reading.addEvent === "none" : reading.addEvent !== "usable")) {
    return { recovered: false, reason: under ? `the wall display holds no calendar under its ${under}, at ${reading.path}` : `the wall display shows no usable calendar, at ${reading.path}` };
  }
  const where = under ? ` under its ${under}` : "";
  if (!reading.shows) return { recovered: false, reason: `the wall display does not show "${shows}"${where}` };
  if (gone && reading.stillShowsGone) return { recovered: false, reason: `the wall display still shows "${gone}", which was removed${where}` };
  if (heldSnapshot) return { recovered: true, note: `under its ${under}, the kept calendar that a touch shows before the live one being current` };
  return under ? { recovered: true, note: `under its ${under}, the calendar that a touch shows at once being current` } : { recovered: true };
}

/**
 * What the wall display shows of a network lost for longer than it takes to notice, or undefined while it shows nothing
 * of it: the disconnected calendar snapshot, or, when its idle picture covers the page, "Connection lost" over the
 * picture, which goes on (#365). A dark display never shows it, so that it is dark is all there is to see.
 */
export function networkLossShown({ snapshot, picture, connectionLost }: Pick<WallReading, "snapshot" | "picture" | "connectionLost">) {
  if (connectionLost) return 'said "Connection lost" over its idle picture';
  if (picture === "dark") return "was dark, where it does not say that the server is lost,";
  return snapshot ? "showed the disconnected calendar snapshot" : undefined;
}
export type Watcher = {
  /**
   * Whether the wall display shows a current, usable calendar: the live calendar, not the disconnected calendar
   * snapshot, offering its controls, with the event titled `shows` and without the one titled `gone`.
   */
  look(expected: { shows: string; gone?: string }): Promise<Look>;
};

/** Memory and storage in use, in bytes, as one machine or process reports them, and why one of them was not read. */
export type Usage = { memory?: number; storage?: number; notRead?: { memory?: string; storage?: string } };
export type Sampler = { name: string; sample(): Promise<Usage> };

/** One thing a run puts back when it ends: what, as "could not ..." goes on, and doing it, which may resolve with what was done. */
export type PuttingBack = { what: string; does(): Promise<string | void> };

export type SoakOptions = {
  schedule: readonly Interruption[];
  causes: Causes;
  household: HouseholdEvents;
  watcher: Watcher;
  samplers: readonly Sampler[];
  /** The installation's own health report, as its health request answers it. */
  health(): Promise<{ status: string }>;
  /** How long after an interruption ends the wall display has to recover. */
  recoverWithin: number;
  /** How often the watcher reads the wall display while it waits for it to recover. */
  lookEvery: number;
  /** How often memory and storage are sampled, at the least: also before the first interruption and at the end. */
  sampleEvery: number;
  /** From how many samples on memory and storage are judged for growth. */
  growthAfterSamples?: number;
  /** How long removing the run's events when it ends may take in all. */
  removeWithin?: number;
  /** What the run changed besides its events, put back in turn once they are removed, before the result is logged. */
  puttingBack?: readonly PuttingBack[];
  /** How long each of them may take. */
  putBackWithin?: number;
  log(line: string): void;
  /** Stops the run early: it then ends its log with a line that says so. */
  signal?: AbortSignal;
  now?: () => number;
};

export type SoakResult = { passed: boolean; reason: string };

/** The recovery the spec states as a first value for the owner to change: within five minutes of the interruption ending. */
export const recoveryWithin = 5 * minute;

/** How long a run that ends has to remove its events: enough for each, and little beside a run whose server is gone. */
const removesWithin = 2 * minute;
/** How long putting back one other thing may take: signing in, and a server that is still starting. */
const putsBackWithin = 3 * minute;

/**
 * The titles of one run's events, in turn, which no other run gives: "Soak event", then ten random digits that are the
 * run's own, whatever its seed, and the event's number in four digits or more.
 */
function titlesOfThisRun() {
  const run = randomInt(1_000_000_000, 10_000_000_000);
  let created = 0;
  return () => `Soak event ${run}${String(created += 1).padStart(4, "0")}`;
}

/**
 * An event the run created: its title, and the one a rename under way or failed may have given it. It is `unsure`
 * whether the household holds it while its creation or its removal is under way or has failed.
 */
type OwnEvent = { title: string; renamedTo?: string; unsure: boolean };

const stoppedEarly = Symbol("stopped early");
const firstLine = (error: unknown) => error instanceof Error ? error.message.split("\n")[0] : String(error);

/** The verdict on a run that ended with an error, which says nothing of the installation. */
export const couldNotRun = (error: unknown) => `fail: the soak test could not run: ${firstLine(error)}`;

/** What an action resolves with, unless it takes longer than the time given, in milliseconds, which fails as said. */
async function within<T>(time: number, late: string, action: () => Promise<T>): Promise<T> {
  if (time <= 0) throw new Error(late);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([action(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(late)), time); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** Puts back each thing in turn, whatever becomes of the others, and says in the log what was done and what could not be. */
export async function putBack(things: readonly PuttingBack[], log: (line: string) => void, time = putsBackWithin) {
  for (const { what, does } of things) {
    try {
      const done = await within(time, "it was not done in time", does);
      if (done) log(`put back: ${done}`);
    } catch (error) {
      log(`could not ${what}: ${firstLine(error)}`);
    }
  }
}

const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;
const seconds = (milliseconds: number) => `${Math.round(milliseconds / 100) / 10} s`;

/** hh:mm:ss since the run started. */
function sinceStart(milliseconds: number) {
  const whole = Math.floor(milliseconds / second);
  return [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60].map((part) => String(part).padStart(2, "0")).join(":");
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

/**
 * Whether memory or storage grew without bound, as a first rule for the owner to change: once there are enough
 * readings of one, the median of the last tenth of them more than twice that of the second tenth, the first being a
 * warm-up. Names the first that grew, and otherwise what was judged and what had too few readings to be.
 */
function unboundedGrowth(samples: Map<string, Usage[]>, enough: number) {
  const judged: string[] = [];
  const unjudged: string[] = [];
  for (const [name, taken] of samples) {
    for (const measure of ["memory", "storage"] as const) {
      const values = taken.map((usage) => usage[measure]).filter((value) => value !== undefined);
      if (values.length < enough) {
        unjudged.push(`the ${name}'s ${measure} (${values.length} sample${values.length === 1 ? "" : "s"})`);
        continue;
      }
      const tenth = Math.max(1, Math.floor(values.length / 10));
      const early = median(values.slice(tenth, 2 * tenth));
      const late = median(values.slice(-tenth));
      if (late > 2 * early) return { grew: `the ${name}'s ${measure} grew from ${megabytes(early)} to ${megabytes(late)}` };
      judged.push(`the ${name}'s ${measure}`);
    }
  }
  return { judged, unjudged };
}

/**
 * Runs the soak test on the schedule given, removes the events it created and puts back what else it changed. Resolves with
 * the result, which is also the log's last line; what could not be removed or put back changes neither.
 */
export async function runSoak(options: SoakOptions): Promise<SoakResult> {
  const { schedule, causes, household, watcher, samplers, signal, now = Date.now } = options;
  const started = now();
  const log = (line: string) => options.log(`${new Date(now()).toISOString()} +${sinceStart(now() - started)} ${line}`);
  const samples = new Map<string, Usage[]>(samplers.map(({ name }) => [name, []]));
  let lastSample = -Infinity;

  async function sample() {
    lastSample = now();
    for (const sampler of samplers) {
      let usage: Usage;
      try {
        usage = await sampler.sample();
      } catch (error) {
        log(`sample ${sampler.name}: could not be taken: ${firstLine(error)}`);
        continue;
      }
      samples.get(sampler.name)!.push(usage);
      const notRead = (["memory", "storage"] as const).filter((measure) => usage.notRead?.[measure])
        .map((measure) => `; ${measure} not read: ${usage.notRead![measure]}`).join("");
      const said = [usage.memory === undefined ? "" : `memory ${megabytes(usage.memory)}`, usage.storage === undefined ? "" : `storage ${megabytes(usage.storage)}`];
      log(`sample ${sampler.name}: ${said.filter(Boolean).join(", ") || "nothing reported"}${notRead}`);
    }
  }
  /** Waits, taking samples when they are due, and gives up the run when it is stopped. */
  async function wait(milliseconds: number) {
    const until = now() + milliseconds;
    for (;;) {
      if (signal?.aborted) throw stoppedEarly;
      if (now() - lastSample >= options.sampleEvery) await sample();
      const left = until - now();
      if (left <= 0) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(left, options.sampleEvery, 1000));
        signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    }
  }

  const notCaused = interruptionKinds.filter((kind) => !causes[kind]);
  log(`soak test: ${schedule.length} interruption${schedule.length === 1 ? "" : "s"}, each to be recovered from within ${seconds(options.recoverWithin)} of its end`);
  if (notCaused.length) log(`not caused in this run: ${notCaused.join(", ")}`);

  // The soak's own events: the newest is the one the wall display must show. Before each interruption the newest is
  // renamed and the older ones removed, so that the household holds at most three of them and each change is ordinary.
  // Each is kept here from before it is created until it is known to be removed.
  const own: OwnEvent[] = [];
  const nextTitle = titlesOfThisRun();
  let lastRemoved: string | undefined;
  async function create(when: string) {
    const event: OwnEvent = { title: nextTitle(), unsure: true };
    own.push(event);
    await household.create(event.title);
    event.unsure = false;
    log(`changed: created "${event.title}" ${when}`);
    return event.title;
  }
  /** Makes one change to an event of the run's, unless the household has changed it, which leaves it to the household. */
  async function change(event: OwnEvent, action: () => Promise<void>) {
    try {
      await action();
      return true;
    } catch (error) {
      if (!(error instanceof ChangedByHousehold)) throw error;
      own.splice(own.indexOf(event), 1);
      log(`changed: left "${event.title}" alone from now on: ${firstLine(error)}`);
      return false;
    }
  }
  async function changeBetween() {
    const newest = own.at(-1);
    if (newest) {
      const from = newest.title;
      const to = `${from}, moved`;
      newest.renamedTo = to;
      if (await change(newest, () => household.rename(from, to))) {
        newest.title = to;
        newest.renamedTo = undefined;
        log(`changed: renamed "${from}" to "${to}"`);
      }
    }
    while (own.length >= 2) {
      const [oldest] = own;
      oldest.unsure = true;
      if (!await change(oldest, () => household.remove(oldest.title))) continue;
      own.shift();
      lastRemoved = oldest.title;
      log(`changed: removed "${lastRemoved}"`);
    }
  }
  /**
   * Removes the events the run created and has not removed, and no other. The server may be down as the run ends, so an
   * event that could not be removed is tried again until the time allowed is over. It names in the log each event it
   * could not remove, and never fails.
   */
  async function removeOwnEvents() {
    const deadline = Date.now() + (options.removeWithin ?? removesWithin);
    const inTime = <T>(action: () => Promise<T>) => within(deadline - Date.now(), "the household did not answer in time", action);
    const notRemoved = ({ title, renamedTo }: OwnEvent, reason: string) => log(
      `changed: could not remove ${[renamedTo, title].filter((each) => each !== undefined).map((each) => `"${each}"`).join(" or ")} at the end of the run, `
      + `and the household may still hold it: ${reason}`);
    let left = own.map((event) => ({ event, asked: undefined as string | undefined, reason: "" }));
    while (left.length) {
      const again: typeof left = [];
      for (const each of left) {
        const { event } = each;
        try {
          let removed: string | undefined;
          for (const title of [event.renamedTo, event.title]) {
            if (title === undefined || removed !== undefined || !await inTime(() => household.holds(title))) continue;
            each.asked = title;
            await inTime(() => household.remove(title));
            removed = title;
          }
          if (removed !== undefined) log(`changed: removed "${removed}" at the end of the run`);
          // The removal may have been made and its answer lost, or the household may have moved the event since.
          else if (each.asked !== undefined) log(`changed: "${each.asked}" is no longer on its date, after the run asked for it to be removed: ${each.reason}`);
          else if (!event.unsure) notRemoved(event, "the household shows no event of that title on its date");
        } catch (error) {
          if (error instanceof ChangedByHousehold) notRemoved(event, firstLine(error));
          // What was said while there was time says more than that the time is over.
          else again.push({ ...each, reason: each.reason && Date.now() >= deadline ? each.reason : firstLine(error) });
        }
      }
      left = again;
      if (Date.now() + options.lookEvery >= deadline) break;
      if (left.length) await new Promise((resolve) => setTimeout(resolve, options.lookEvery));
    }
    for (const { event, reason } of left) notRemoved(event, reason);
  }

  let done = 0;
  /** Causes each interruption in turn and judges the run. */
  async function drive(): Promise<SoakResult & { stopped?: string }> {
    const failed = (reason: string) => ({ passed: false, reason });
    try {
      await sample();
      for (const interruption of schedule) {
        const name = `interruption ${interruption.number} (${interruption.kind})`;
        const cause = causes[interruption.kind];
        if (!cause) return failed(`${name} has no adapter that can cause it`);
        await wait(interruption.waitBefore);
        await changeBetween();
        let shows = await create("just before the interruption");
        // Stopped as the events were changed: the interruption, which may restart a machine, is not caused any more.
        if (signal?.aborted) throw stoppedEarly;
        const caused = now();
        log(`${name}: caused${interruption.lasts === undefined ? "" : `, to last ${seconds(interruption.lasts)}`}`);
        let saw: string | void;
        try {
          saw = await cause({
            lasts: interruption.lasts,
            async during() { shows = await create("during the interruption"); },
          });
        } catch (error) {
          // Ctrl-C reaches the command that causes it too, which then fails because the run is stopped.
          if (signal?.aborted) throw stoppedEarly;
          return failed(`${name} failed while it lasted: ${firstLine(error)}`);
        }
        const ended = now();
        log(`${name}: ended ${seconds(ended - caused)} after it was caused${saw ? `; ${saw}` : ""}`);
        let look: Look;
        for (;;) {
          if (signal?.aborted) throw stoppedEarly;
          look = await watcher.look({ shows, gone: lastRemoved });
          if (look.recovered || now() - ended >= options.recoverWithin) break;
          await new Promise((resolve) => setTimeout(resolve, options.lookEvery));
        }
        if (!look.recovered) {
          log(`${name}: not recovered from within ${seconds(options.recoverWithin)} of its end: ${look.reason}`);
          await sample();
          return failed(`${name} was not recovered from within ${seconds(options.recoverWithin)}: ${look.reason}`);
        }
        log(`${name}: recovered ${seconds(now() - ended)} after it ended, showing "${shows}"${lastRemoved ? ` and not "${lastRemoved}"` : ""}${look.note ? `; ${look.note}` : ""}`);
        done = interruption.number;
      }
      if (signal?.aborted) throw stoppedEarly;
      await sample();
    } catch (error) {
      if (error !== stoppedEarly) throw error;
      const stopped = done ? `after interruption ${done}` : "before any interruption was recovered from";
      return { stopped, ...failed(`the run was stopped early, ${stopped}`) };
    }

    let health: string;
    try {
      health = (await options.health()).status;
    } catch (error) {
      health = `nothing: ${firstLine(error)}`;
    }
    log(`health report at the end: ${health}`);
    if (health !== "working") return failed(`the installation's health report at the end said ${health}`);
    const enough = options.growthAfterSamples ?? 20;
    const { grew, judged = [], unjudged = [] } = unboundedGrowth(samples, enough);
    if (grew) return failed(grew);
    if (unjudged.length === 0) {
      return { passed: true, reason: "every interruption was recovered from, the health report was good at the end, and memory and storage did not grow without bound" };
    }
    return { passed: true, reason: "every interruption was recovered from, and the health report was good at the end"
      + (judged.length ? `; ${judged.join(", ")} did not grow without bound` : "")
      + `; not checked for growth, which takes ${enough} samples: ${unjudged.join(", ")}` };
  }

  const verdictOf = ({ stopped, passed, reason }: Awaited<ReturnType<typeof drive>>) => stopped ? `stopped early, ${stopped}` : `${passed ? "pass" : "fail"}: ${reason}`;
  let ended: Awaited<ReturnType<typeof drive>>;
  try {
    ended = await drive();
    // Said before what follows, which may take minutes when the server does not answer.
    log(`verdict: ${verdictOf(ended)}; removing the run's events and putting back what else it changed`);
  } catch (error) {
    log(`verdict: ${couldNotRun(error)}; removing the run's events and putting back what else it changed`);
    throw error;
  } finally {
    await removeOwnEvents();
    await putBack(options.puttingBack ?? [], log, options.putBackWithin);
  }
  log(`result: ${verdictOf(ended)}`);
  return { passed: ended.passed, reason: ended.reason };
}
