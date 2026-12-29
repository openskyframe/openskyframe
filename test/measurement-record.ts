// What the measurement harness (measurement.ts) records (spec #91, N-01, N-02, #249): the fixed list of tap
// interactions, the pairs of views, the marks the times are taken between, and the measurement record itself, with its
// configuration, its method and how far its samples spread. The record judges no time: the targets are judged only on
// the reference hardware.

/** The local tap interactions whose first visual change is measured, on the month view of the benchmark household. */
export const tapInteractions = [
  "press another view in the view selector",
  "press the arrow to the next month",
  "press Today",
  "press Add event",
  "press an event",
  "press the count of a date's further events",
  "press a household profile in the profile filter",
  "press the meal overlay's control",
  "press a destination in the navigation bar",
] as const;
export type TapInteraction = (typeof tapInteractions)[number];

export const measuredViews = ["month", "week", "day", "agenda"] as const;
export type MeasuredView = (typeof measuredViews)[number];

/** Every switch from one view to another, each direction a pair of its own: the view arrived at does the work. */
export const viewPairs = measuredViews.flatMap((from) => measuredViews.filter((to) => to !== from).map((to) => ({ from, to })));

/** The views in an order that makes each switch once and ends where it began, so that it can be gone through again and again. */
export const viewTour: readonly MeasuredView[] = [
  "month", "week", "day", "agenda", "month", "day", "week", "agenda", "week", "month", "agenda", "day", "month",
];

/** The samples of each pair of views the spec asks for at least. */
export const samplesOfViewPair = 100;
/** The samples of each tap interaction, for which the spec gives no number. */
export const samplesOfTap = 30;
/** How often the client is launched. */
export const samplesOfLaunch = 5;

/** The marks the harness has each page make on its own performance timeline. */
export const measurementMarks = {
  tapped: "openskyframe.measurement.tapped",
  feedback: "openskyframe.measurement.first-visual-change",
  viewShown: "openskyframe.measurement.view-shown",
  viewReady: "openskyframe.measurement.view-ready",
} as const;

/**
 * When a page that is shown counts as answering a tap at once: from the first of its frames after which, for as long as
 * `lasts`, none came later than `longestFrame` after the one before. In milliseconds.
 */
export const answersAtOnce = { longestFrame: 100, lasts: 500 } as const;

export const measurementMethod = {
  times: "Milliseconds, read from each page's own performance timeline (performance.timeOrigin and performance marks), not from the harness's clock. "
    + "The one instant no page can give, the client's launch, is the system clock's as the harness starts the client.",
  marks: {
    [measurementMarks.tapped]: "At the time the browser gives the press of a control (the pointerdown event's timeStamp).",
    [measurementMarks.feedback]: "In the first task after the frame in which the pressed control was first drawn differently from before the press.",
    [measurementMarks.viewShown]: "In the first task after the first frame in which the calendar of the view is shown and the control over its view selector is the one a tap there reaches. "
      + "The time of the tap that opened the page goes with it.",
    [measurementMarks.viewReady]: `At the view-shown mark, or, when the page then stops drawing, and so answers no tap, at its first frame after which none came more than ${answersAtOnce.longestFrame} ms `
      + `after the one before for ${answersAtOnce.lasts} ms.`,
  },
  tapFeedback: "From the tapped mark to the first-visual-change mark, on the month view. Each control is pressed once it is drawn the same from frame to frame, "
    + "and the press is let go without being followed.",
  viewSwitch: "From the time the browser gives the tap's click event on the page left, to the view-shown mark of the page it opened, and to its view-ready mark. "
    + "Each switch is a tap on the view selector, made once the page has had its first snapshot reply. A page that left its view by itself before "
    + "that tap, as one does that takes the server for lost, is opened again first, and the record counts how often. A page that left "
    + "before it answered a tap counts too: it was shown when it was first shown, and the calendar answers when the one that came in its place does.",
  launch: "From the start of the client, with the server running, to the view-ready mark of the wall page, on which a view switch is then tapped and completes. "
    + "It includes the time the harness takes to reach the browser and open the wall page there, so it is no less than what a person waits.",
  percentile: "The 95th percentile is the smallest sample that at least 95 in 100 samples do not exceed.",
  limits: [
    "Taps are simulated with the browser's pointer, not a finger: the time a touchscreen, its controller and the system take to report a touch, and the time Firefox holds a touch before it shows a control as pressed, are not in them.",
    "The time the screen takes to light up what the browser drew is not in them.",
    "Firefox rounds the times it gives a page, to a millisecond unless its settings say otherwise.",
  ],
} as const;

export interface Spread {
  samples: number;
  smallest: number;
  median: number;
  p95: number;
  largest: number;
  /** Every sample, in the order taken. */
  times: number[];
}

/** Which installation, client and data the times are of. */
export interface MeasurementConfiguration {
  /** The machine the wall display's browser ran on. */
  hardware: string;
  operatingSystem: string;
  browser: string;
  /** The version and the build identity the installation reports of itself. */
  artefactVersion: string;
  buildIdentity: string;
  /** The Node the server runs on, as its diagnostics report it. */
  nodeVersion: string;
  datasetSeed: number;
  /** The page's size, in CSS px, and the pixels to each. */
  screen: string;
  /** Whether the client drew on a screen. */
  drawn: "on a screen" | "headless";
}

export interface MeasurementRecord {
  record: "OpenSkyframe performance measurement";
  measuredAt: string;
  configuration: MeasurementConfiguration;
  method: typeof measurementMethod;
  tapFeedback: ({ interaction: TapInteraction } & Spread)[];
  /**
   * Until each view was shown, which completes the switch, and until it answered a tap at once: of the samples in which it
   * did, as `unanswered` counts those in which it did not within 30 seconds of being shown.
   */
  viewSwitches: ({ from: MeasuredView; to: MeasuredView; answers: Spread | null; unanswered: number } & Spread)[];
  /** The samples of each pair of views that were asked for: a run that was given only so long can have fewer. */
  samplesAsked: number;
  /** Until the calendar answered a tap at once, and until it was shown. */
  launch: Spread & { shown: Spread };
  /** How often a page left each view by itself, untouched, before the next switch, and was opened again. */
  leftByThemselves: Record<MeasuredView, number>;
}

/** A time to the tenth of a millisecond: no browser's timeline is read finer here. */
const rounded = (time: number) => Math.round(time * 10) / 10;

/** How far samples spread. */
export function spreadOf(taken: readonly number[]): Spread {
  if (taken.length === 0) throw new Error("there is no sample to summarise");
  if (!taken.every((time) => Number.isFinite(time) && time >= 0)) throw new Error(`a sample is not a time: ${taken.join(", ")}`);
  const ordered = [...taken].sort((one, other) => one - other);
  const middle = ordered.length / 2;
  const median = Number.isInteger(middle) ? (ordered[middle - 1] + ordered[middle]) / 2 : ordered[Math.floor(middle)];
  return {
    samples: taken.length, smallest: rounded(ordered[0]), median: rounded(median), p95: rounded(ordered[Math.ceil(ordered.length * 0.95) - 1]),
    largest: rounded(ordered[ordered.length - 1]), times: taken.map(rounded),
  };
}

const configurationFields = [
  "hardware", "operatingSystem", "browser", "artefactVersion", "buildIdentity", "nodeVersion", "datasetSeed", "screen", "drawn",
] as const satisfies readonly (keyof MeasurementConfiguration)[];

/** What a record lacks of what one must hold, each in words; nothing when it is whole. */
export function missingFromRecord(record: MeasurementRecord, samples = samplesOfViewPair): string[] {
  const switches = viewPairs.filter(({ from, to }) => !record.viewSwitches.some((measured) => measured.from === from && measured.to === to && measured.samples >= samples));
  return [
    ...tapInteractions.filter((interaction) => !record.tapFeedback.some((measured) => measured.interaction === interaction && measured.samples > 0))
      .map((interaction) => `the tap feedback of "${interaction}"`),
    ...switches.map(({ from, to }) => `${samples} samples of the switch from the ${from} view to the ${to} view`),
    ...record.launch.samples > 0 ? [] : ["the time from client launch to a calendar that accepts a tap"],
    ...configurationFields.filter((field) => record.configuration[field] === undefined || record.configuration[field] === "").map((field) => `the configuration's ${field}`),
    ...record.method ? [] : ["the method"],
  ];
}

/** The record as a person reads it, in Markdown. */
export function describeRecord({ measuredAt, configuration, method, tapFeedback, viewSwitches, samplesAsked, launch, leftByThemselves }: MeasurementRecord): string {
  const spread = ({ samples, smallest, median, p95, largest }: Spread) => `${samples} | ${smallest} | ${median} | ${p95} | ${largest} |`;
  const unanswered = viewSwitches.filter((measured) => measured.unanswered > 0);
  const fewest = Math.min(...viewSwitches.map(({ samples }) => samples));
  const columns = "Samples | Smallest | Median | 95th percentile | Largest |";
  return [
    "## Performance measurement", "",
    "Times in milliseconds. They are a report and no verdict: the targets are judged only on the reference hardware.", "",
    `| Launch | ${columns}`, "| --- | --- | --- | --- | --- | --- |", `| Client launch to a calendar that accepts a tap | ${spread(launch)}`, `| Client launch to a calendar that is shown | ${spread(launch.shown)}`, "",
    `| Tap to first visual change | ${columns}`, "| --- | --- | --- | --- | --- | --- |",
    ...tapFeedback.map((measured) => `| ${measured.interaction} | ${spread(measured)}`), "",
    ...fewest < samplesAsked ? [`**The run was given only so long: it took ${fewest} of the ${samplesAsked} samples of each pair of views, too few to judge a target by.**`, ""] : [],
    `| Switch from | to, until shown | ${columns}`, "| --- | --- | --- | --- | --- | --- | --- |",
    ...viewSwitches.map((measured) => `| ${measured.from} | ${measured.to} | ${spread(measured)}`), "",
    `| Switch from | to, until it answers a tap at once | ${columns}`, "| --- | --- | --- | --- | --- | --- | --- |",
    ...viewSwitches.map((measured) => `| ${measured.from} | ${measured.to} | ${measured.answers ? spread(measured.answers) : "0 | - | - | - | - |"}`), "",
    ...unanswered.length ? [`**Views that were shown and then answered no tap for 30 seconds: ${unanswered.map(({ from, to, unanswered: times }) => `${from} to ${to} ${times}`).join(", ")}.**`, ""] : [],
    `Pages that left their view by themselves between two switches, and were opened again: ${measuredViews.map((view) => `${view} ${leftByThemselves[view]}`).join(", ")}.`, "",
    "### Configuration", "",
    `- Measured at: ${measuredAt}`, `- Hardware: ${configuration.hardware}`, `- Operating system: ${configuration.operatingSystem}`,
    `- Browser: ${configuration.browser}, ${configuration.drawn}, ${configuration.screen}`,
    `- Artefact version: ${configuration.artefactVersion}, build ${configuration.buildIdentity}`, `- Node version of the server: ${configuration.nodeVersion}`,
    `- Dataset: the benchmark household, seed ${configuration.datasetSeed}`, "",
    "### Method", "", `- ${method.times}`,
    ...Object.entries(method.marks).map(([mark, made]) => `- Mark \`${mark}\`: ${made}`),
    `- Tap to first visual change: ${method.tapFeedback}`, `- View switch: ${method.viewSwitch}`, `- Launch: ${method.launch}`, `- ${method.percentile}`,
    ...method.limits.map((limit) => `- Not measured: ${limit}`), "",
  ].join("\n");
}
