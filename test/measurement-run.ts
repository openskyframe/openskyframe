// How the measurement harness (measurement.ts, spec #91, #249) takes its samples of a wall display: in what order, for
// how long, and what it does with a page that leaves its view by itself or never comes to rest. It knows the wall
// display only as MeasuredWall, which measurement.ts implements in a browser.
import { failureReason, runStep, StepFailure } from "./install-check.ts";
import {
  measuredViews, measurementMethod, spreadOf, tapInteractions, viewPairs, viewTour,
  type MeasuredView, type MeasurementConfiguration, type MeasurementRecord, type RunEnd, type TapInteraction,
} from "./measurement-record.ts";

/** An interaction did not complete, or something the harness needs first did not. */
export class MeasurementFailure extends StepFailure {
  constructor(step: string, reason: string) { super("The measurement", step, reason); }
}

/** The page left its view by itself before the harness's tap or press reached it, so there is no sample. */
export class PageLeft extends Error {
  constructor() { super("the page left its view by itself before it was tapped"); }
}

/**
 * What became of a view's page: it stayed and came to rest, having had its snapshot reply and answering a tap at once; it
 * stayed and did not come to rest in the time it is given; or it left for another page by itself.
 */
export type Standing = "settled" | "never settled" | "left";

/** Milliseconds until a view was shown, and until it answered a tap at once, when it did in the time it is given. */
export interface ShownAndAnswers { shown: number; answers?: number }

/** The wall display as the samples are taken of it. Each action has a time limit of its own and rejects when it does not complete. */
export interface MeasuredWall {
  /** Launches the client, taps its calendar, and gives the times from the launch. */
  launch(): Promise<ShownAndAnswers>;
  /** Opens a view in a new page. */
  open(view: MeasuredView): Promise<Standing>;
  /** Waits for the page that was opened or switched to. */
  standing(view: MeasuredView): Promise<Standing>;
  /** Whether the page shows the view at this moment. */
  shows(view: MeasuredView): Promise<boolean>;
  /** Presses a control of the month view, and gives the time to its first visual change; rejects with PageLeft when the page left. */
  press(interaction: TapInteraction): Promise<number>;
  /** Switches from the view the page shows to another; rejects with PageLeft when the page left before the tap. */
  switchTo(view: MeasuredView): Promise<ShownAndAnswers>;
}

interface TimesShown { shown: number[]; answers: number[]; unanswered: number }

export interface Samples {
  launch: TimesShown;
  taps: Map<TapInteraction, number[]>;
  switches: ({ from: MeasuredView; to: MeasuredView } & TimesShown)[];
  leftByThemselves: Record<MeasuredView, number>;
  neverSettled: Record<MeasuredView, number>;
}

const eachView = () => Object.fromEntries(measuredViews.map((view) => [view, 0])) as Record<MeasuredView, number>;

export const noSamples = (): Samples => ({
  launch: { shown: [], answers: [], unanswered: 0 }, taps: new Map(),
  switches: viewPairs.map((pair) => ({ ...pair, shown: [], answers: [], unanswered: 0 })), leftByThemselves: eachView(), neverSettled: eachView(),
});

/** How often a view that leaves by itself is opened before a sample is given up. */
const opensOfView = 5;
/** How often in a row a sample can be given up, with none of its kind taken, before the interaction counts as one that does not complete. */
const givenUpAtMost = 3;
/** The parts of a run's time after which it goes on from the launches, and from the presses, with the samples it has by then. */
const partOfTime = { launches: 1 / 6, presses: 1 / 2 };

const unlessLeft = (error: unknown) => {
  if (error instanceof PageLeft) return undefined;
  throw error;
};

/** The names of the interactions beside the tap interactions, as a failure and the output name them. */
export const launchStep = "launch the client and tap its calendar";
export const openStep = (view: MeasuredView) => `open the ${view} view`;
export const switchStep = ({ from, to }: { from: MeasuredView; to: MeasuredView }) => `switch from the ${from} view to the ${to} view`;
export const leftEachTime = (view: MeasuredView) => `the page of the ${view} view left it by itself each time before a tap could be made on it`;

/** Opens a view, again when its page leaves by itself, and resolves with whether it stayed in the end. */
export async function openedToStay(wall: Pick<MeasuredWall, "open">, view: MeasuredView, { leftByThemselves, neverSettled }: Samples, goesOn = () => true) {
  for (let opened = 0; opened < opensOfView && goesOn(); opened++) {
    const standing = await wall.open(view);
    if (standing === "never settled") neverSettled[view]++;
    if (standing !== "left") return true;
    leftByThemselves[view]++;
  }
  return false;
}

export interface SamplingOptions {
  samples: number;
  tapSamples: number;
  launches: number;
  /** How long the run may go on, in milliseconds: it begins nothing after that, and ends with the samples it has. */
  lasts?: number;
  now?: () => number;
  /** Samples taken before, in which only pages that left or never settled are counted yet. */
  into?: Samples;
  /** Told of each sample as it is taken. */
  kept?: (samples: Samples) => void;
  /** Told what the run is about to do. */
  begins?: (step: string) => void;
  report?: (line: string) => void;
}

/** Takes the samples. A page that is slow, or never comes to rest, is measured all the same; an interaction that does not complete rejects with a MeasurementFailure naming it. */
export async function takeSamples(wall: MeasuredWall, {
  samples: asked, tapSamples, launches, lasts = Infinity, now = Date.now, into: samples = noSamples(), kept = () => undefined, begins = () => undefined, report = () => undefined,
}: SamplingOptions): Promise<{ samples: Samples; outOfTime: boolean }> {
  const { launch, taps, switches, leftByThemselves, neverSettled } = samples;
  const started = now();
  const within = (part: number) => now() - started < lasts * part;
  const timeLeft = () => within(1);
  const step = <T>(name: string, action: () => Promise<T>) => {
    begins(name);
    return runStep(MeasurementFailure, name, action);
  };
  const keep = (into: TimesShown, { shown, answers }: ShownAndAnswers) => {
    into.shown.push(shown);
    if (answers === undefined) into.unanswered++;
    else into.answers.push(answers);
    kept(samples);
  };

  // One launch even when there is no time at all, so that a run that ends has measured something.
  do keep(launch, await step(launchStep, () => wall.launch())); while (launch.shown.length < launches && within(partOfTime.launches));
  report(`Launched the client ${launch.shown.length} times.`);

  /** The view the page shows, unless it left by itself since. */
  let on: MeasuredView | undefined;
  let monthsGivenUp = 0;
  const pressesOf = (interaction: TapInteraction) => taps.get(interaction)?.length ?? 0;
  // Round after round, so that a run that ends early has some of each.
  for (let round = 0; round < tapSamples && (round === 0 ? timeLeft() : within(partOfTime.presses)); round++) {
    for (const interaction of tapInteractions) {
      while (pressesOf(interaction) <= round && timeLeft()) {
        if (on && !await step(interaction, () => wall.shows("month"))) {
          leftByThemselves.month++;
          on = undefined;
        }
        if (!on) {
          if (!await step(openStep("month"), () => openedToStay(wall, "month", samples, timeLeft))) {
            if (!timeLeft()) break;
            throw new MeasurementFailure(openStep("month"), leftEachTime("month"));
          }
          on = "month";
          if (!timeLeft()) break;
        }
        const time = await step(interaction, () => wall.press(interaction).catch(unlessLeft));
        if (time === undefined) {
          leftByThemselves.month++;
          on = undefined;
          if (++monthsGivenUp >= givenUpAtMost && pressesOf(interaction) === 0) throw new MeasurementFailure(interaction, leftEachTime("month"));
          continue;
        }
        monthsGivenUp = 0;
        taps.set(interaction, [...taps.get(interaction) ?? [], time]);
        kept(samples);
      }
    }
  }
  report(`Pressed ${tapInteractions.length} controls ${Math.min(...tapInteractions.map(pressesOf))} times or more each.`);

  const fewest = () => Math.min(...switches.map(({ shown }) => shown.length));
  const goesOn = () => fewest() < asked && timeLeft();
  const givenUp = new Map<object, number>();
  for (let rounds = 1; goesOn(); rounds++) {
    for (const [index, to] of viewTour.slice(1).entries()) {
      if (!goesOn()) break;
      const from = viewTour[index];
      const pair = switches.find((each) => each.from === from && each.to === to)!;
      const giveUp = () => {
        // A sample less, and not a failure, while the switch has completed at other times.
        givenUp.set(pair, (givenUp.get(pair) ?? 0) + 1);
        if (pair.shown.length === 0 && givenUp.get(pair)! >= givenUpAtMost) throw new MeasurementFailure(switchStep(pair), leftEachTime(from));
      };
      const stays = await step(openStep(from), async () => {
        if (on === from) {
          const standing = await wall.standing(from);
          if (standing === "never settled") neverSettled[from]++;
          if (standing !== "left") return true;
          leftByThemselves[from]++;
        }
        return await openedToStay(wall, from, samples, timeLeft);
      });
      on = undefined;
      if (!timeLeft()) break;
      if (!stays) {
        giveUp();
        continue;
      }
      const taken = await step(switchStep(pair), () => wall.switchTo(to).catch(unlessLeft));
      if (!taken) {
        leftByThemselves[from]++;
        giveUp();
        continue;
      }
      keep(pair, taken);
      on = to;
    }
    if (rounds % 10 === 0) report(`Went through the views ${rounds} times, with ${fewest()} samples of ${asked} or more of each pair.`);
  }
  const outOfTime = fewest() < asked || tapInteractions.some((interaction) => pressesOf(interaction) < tapSamples) || launch.shown.length < launches;
  report(`Took ${fewest()} samples or more of each of ${viewPairs.length} switches between views${outOfTime ? ", and ended for want of time" : ""}.`);
  return { samples, outOfTime };
}

/** The measurement record of the samples taken so far, which may lack some. */
export function recordOf({ launch, taps, switches, leftByThemselves, neverSettled }: Samples, { configuration, samplesAsked, ended, failure }: {
  configuration: MeasurementConfiguration; samplesAsked: number; ended: RunEnd; failure?: string;
}): MeasurementRecord {
  const summed = ({ shown, answers, unanswered }: TimesShown) => ({ ...spreadOf(shown), answers: answers.length ? spreadOf(answers) : null, unanswered });
  return {
    record: "OpenSkyframe performance measurement", measuredAt: new Date().toISOString(), ended, ...failure !== undefined && { failure },
    configuration, method: measurementMethod, samplesAsked,
    tapFeedback: tapInteractions.flatMap((interaction) => {
      const times = taps.get(interaction);
      return times?.length ? [{ interaction, ...spreadOf(times) }] : [];
    }),
    viewSwitches: switches.filter(({ shown }) => shown.length > 0).map(({ from, to, ...times }) => ({ from, to, ...summed(times) })),
    launch: launch.shown.length ? summed(launch) : null,
    leftByThemselves: { ...leftByThemselves }, neverSettled: { ...neverSettled },
  };
}

/** What the pairing of the harness's own wall display asks of Household administration. */
export interface PairingAdministration {
  displays(): Promise<string[]>;
  approve(code: string): Promise<unknown>;
  revoke(displayId: string): Promise<unknown>;
}

/**
 * Pairs the harness's own wall display once, and unpairs it at the end, also when the run is over while it is being
 * paired: the approval may have reached the server by then, so its answer is waited for.
 */
export function ownPairing(administrator: PairingAdministration) {
  let over = false;
  let approving = false;
  let paired: Promise<string> | undefined;
  return {
    pair(code: string) {
      paired = (async () => {
        const before = over ? [] : await administrator.displays();
        if (over) throw new Error("the run is over");
        approving = true;
        await administrator.approve(code);
        const added = (await administrator.displays()).filter((id) => !before.includes(id));
        if (added.length !== 1) throw new Error(`the harness cannot tell which wall display it paired: ${added.join(", ") || "none"} are new`);
        return added[0];
      })();
      return paired;
    },
    async unpair(report: (line: string) => void) {
      over = true;
      const own = await paired?.catch(() => undefined);
      if (own === undefined) {
        if (approving) report("The harness asked for a wall display to be paired and cannot tell which it is, so it may still be paired: look for it in Household administration, and revoke it.");
        return;
      }
      await administrator.revoke(own).then(() => report("Unpaired the harness's wall display."),
        (error) => report(`Wall display ${own} is the harness's and is still paired: ${failureReason(error)}. Revoke it in Household administration.`));
    },
  };
}
