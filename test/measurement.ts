// The measurement harness (spec #91, N-01, N-02, #249), run from outside against a running installation that holds the
// benchmark household, as the install check is run: with the installation's address and its certificate authority file.
// It drives a real browser as a wall display and records the time from a tap to the first visual change for a fixed list
// of tap interactions, the time of every switch from one calendar view to another, and the time from the client's
// launch to a calendar that accepts a tap. Every time is read from the page's own performance timeline
// (measurement-page.ts). It writes a measurement record (measurement-record.ts), which judges no time: the harness
// fails only when an interaction does not complete, naming it.
//
//   npm run measure -- <address> --certificate-authority <file> [--packaged-client <launcher> [--headless]]
//     [--seed <number>] [--minutes <number>] [--record <file>] [--report <file>]
//
// The wall display is a headless Firefox of the harness's own, or, with --packaged-client, the packaged client of the
// machine the harness runs on, started by its launcher and drawn on that machine's screen unless --headless is given.
// The benchmark household is signed in to with the administrator password in OPENSKYFRAME_ADMINISTRATOR_PASSWORD. The
// harness pairs its wall display, unless the packaged client kept its display pairing, and unpairs it at the end. It
// changes nothing else, and refuses an installation that holds another household than the benchmark household of the seed.
//
// It exits 0 when every interaction completed, 1 with a line naming the one that did not, and 2 when it was not asked
// properly.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { arch, cpus, release, tmpdir, totalmem, type as systemName } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { benchmarkSeed, loadBenchmarkHousehold } from "../src/benchmark-household.ts";
import {
  calendarViewMark, calendarViewUrl, wallEventDetailsPath, wallRootPath, wallSnapshotPath,
} from "../src/browser/wall-addresses.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import { diagnosticsPaths } from "../src/diagnostics-fields.ts";
import { launchTrustedFirefox, replaceWithNewPage, testAdministratorPassword } from "./browser/support.ts";
import { failureReason, packagedClientWallDisplay, readHealth, type WallDisplayBrowser } from "./install-check.ts";
import { markMeasurements, type PageMeasurement, type ViewReady } from "./measurement-page.ts";
import {
  answersAtOnce, describeRecord, measurementMarks, measurementMethod, missingFromRecord, samplesOfLaunch, samplesOfTap, samplesOfViewPair, spreadOf, tapInteractions, viewPairs,
  viewTour, type MeasuredView, type MeasurementRecord, type TapInteraction,
} from "./measurement-record.ts";

/**
 * The date whose views are measured. The view selector carries a view's first date to the next view, so only in a month
 * that begins on a Sunday do the four views lead to each other for as long as they are gone through: this is the first
 * such month from the benchmark household's "today", and it holds every kind of event but the leap day's.
 */
export const measuredDate = "2027-08-01";

/** How long an interaction is given to complete unless told otherwise. It is no target: a page that takes this long does not work. */
const defaultCompletesWithin = 120_000;
/** How long the client and the server are given for anything else. */
const shownWithin = 90_000;

/** How long a view that is shown is given to answer a tap at once before the record says that it did not. */
const answersTapWithin = 30_000;

/** How often a view that leaves by itself is opened before a sample is given up. */
const opensOfView = 5;
const leftEachTime = (view: MeasuredView) => `the page of the ${view} view left it by itself each time before a tap could be made on it`;

/** How long a page is given to answer one question before it is asked again. */
const answersWithin = 5_000;

/** The size of the page of the harness's own Firefox: that of the reference touchscreen. */
const viewport = { width: 1920, height: 1080 };

/** What is kept in the window between a tap and the page it opens, and what the harness finds the page's measurement by. */
const inPage = { tapKey: "openskyframe.measurement.tapped-at", global: "openskyframeMeasurement" } as const;

/** An interaction did not complete, or something the harness needs first did not. */
export class MeasurementFailure extends Error {
  readonly step: string;
  constructor(step: string, reason: string) {
    super(`The measurement failed at "${step}": ${reason}`);
    this.step = step;
  }
}

async function step<T>(name: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof MeasurementFailure) throw error;
    throw new MeasurementFailure(name, failureReason(error));
  }
}

/** The names of the interactions beside the tap interactions, as a failure and the output name them. */
export const launchStep = "launch the client and tap its calendar";
export const switchStep = ({ from, to }: { from: MeasuredView; to: MeasuredView }) => `switch from the ${from} view to the ${to} view`;

/** Household administration over HTTPS that trusts only the installation's certificate authority, the administrator signed in. */
async function signedInAdministrator(origin: string, certificateAuthority: string, password: string) {
  const ca = readFileSync(certificateAuthority);
  const ask = (method: "GET" | "POST", path: string, cookie: string, fields?: Record<string, string>) => {
    const body = fields && new URLSearchParams(fields).toString();
    return new Promise<{ status: number; cookie?: string; location?: string; text: string }>((resolve, reject) => {
      const asked = request(new URL(path, origin), {
        method, ca, timeout: shownWithin,
        headers: { ...cookie && { Cookie: cookie }, ...body !== undefined && { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" } },
      }, (reply) => {
        let text = "";
        reply.setEncoding("utf8").on("data", (part: string) => { text += part; });
        reply.on("end", () => resolve({ status: reply.statusCode ?? 0, cookie: reply.headers["set-cookie"]?.[0]?.split(";")[0], location: reply.headers.location, text }));
        reply.on("error", reject);
      });
      asked.on("timeout", () => asked.destroy(new Error(`${path} did not answer within ${shownWithin / 1000} seconds`)));
      asked.on("error", reject);
      asked.end(body);
    });
  };
  const signedIn = await ask("POST", "/sign-in", "", { password });
  if (signedIn.status !== 303 || !signedIn.cookie) {
    throw new Error(`the administrator's sign-in was answered with ${signedIn.status}: is the household the benchmark household, and OPENSKYFRAME_ADMINISTRATOR_PASSWORD its password?`);
  }
  const session = signedIn.cookie;
  return {
    /** The Node the server runs on. */
    async nodeVersion() {
      const { text } = await ask("GET", diagnosticsPaths.report, session);
      const version = text.match(/^\s*Runtime version: Node\.js (\S+)$/m)?.[1];
      if (!version) throw new Error("the diagnostics report names no Node version");
      return version;
    },
    async displays() {
      const { status, text } = await ask("GET", "/admin", session);
      if (status !== 200) throw new Error(`Household administration was answered with ${status}`);
      return [...text.matchAll(/aria-label="Revoke wall display (\d+)"/g)].map(([, id]) => id);
    },
    async approve(code: string) {
      const { status, location } = await ask("POST", "/admin/displays", session, { code });
      if (status !== 303 || !location?.includes("approved")) throw new Error(`the pairing code was answered with ${status}`);
    },
    async revoke(displayId: string) {
      const { status } = await ask("POST", "/admin/displays/revoke", session, { displayId });
      if (status !== 303) throw new Error(`unpairing wall display ${displayId} was answered with ${status}`);
    },
  };
}

/** The identities of the events of the benchmark household of a seed: all of them, and those of the series that is on every date measured. */
async function benchmarkEvents(seed: number, directory: string) {
  const loaded = await loadBenchmarkHousehold({ directory: join(directory, "benchmark"), seed, administratorPassword: testAdministratorPassword });
  if (loaded.status !== "loaded") throw new Error(`the benchmark household could not be generated to compare with: ${loaded.reason}`);
  return { all: new Set(Object.values(loaded.groups).flat()), daily: loaded.groups.daily };
}

const firstLine = (file: string) => existsSync(file) ? readFileSync(file, "utf8").replace(/\0/g, "").split("\n")[0].trim() : "";

/** The machine this runs on, which is the one the wall display's browser runs on. It names no person, address or host. */
export function machineDescribed() {
  const model = [firstLine("/sys/class/dmi/id/sys_vendor"), firstLine("/sys/class/dmi/id/product_name")].filter(Boolean).join(" ") || firstLine("/proc/device-tree/model");
  const processors = cpus();
  const system = existsSync("/etc/os-release") ? readFileSync("/etc/os-release", "utf8").match(/^PRETTY_NAME="?([^"\n]+)"?$/m)?.[1] : undefined;
  return {
    hardware: [model || "a machine that names no model", `${processors.length} x ${processors[0]?.model.trim() || "a processor that names no model"}`,
      `${Math.round(totalmem() / 2 ** 30)} GiB of memory`].join(", "),
    operatingSystem: `${system ?? systemName()}, ${systemName()} ${release()}, ${arch()}`,
  };
}

/** The control each tap interaction presses, on the month view. */
function controlsOf(page: Page): Record<TapInteraction, Locator> {
  const toolbar = page.getByRole("navigation", { name: "Calendar navigation" });
  const calendar = page.locator(`[${wallHooks.pairedCalendar}]`);
  return {
    "press another view in the view selector": toolbar.getByRole("group", { name: "Calendar view" }).getByRole("link", { name: "Week", exact: true }),
    "press the arrow to the next month": toolbar.locator(".step-on"),
    "press Today": toolbar.getByRole("link", { name: "Today", exact: true }),
    "press Add event": toolbar.getByRole("link", { name: "Add event", exact: true }),
    "press an event": calendar.locator(`a[href^="${wallEventDetailsPath}"]`).filter({ visible: true }).first(),
    "press the count of a date's further events": calendar.locator(`[${wallHooks.moreOnDate}] a`).filter({ visible: true }).first(),
    "press a household profile in the profile filter": page.locator(".profile-filter button").first(),
    "press the meal overlay's control": page.locator(".meal-overlay-switch button"),
    "press a destination in the navigation bar": page.locator(".navigation-bar a:not([aria-current])").first(),
  };
}

/**
 * Asks again and again, some times a second, until the answer is one, and resolves with it; with nothing once the time is
 * up. The page asked may be left for another meanwhile, by a tap or by itself, and a question asked of the page left
 * may never be answered, so none is waited for longer than `answersWithin`. Every time measured is in the answer, taken
 * by the page itself, so how often it is asked changes none.
 */
async function askedUntil<T>(question: () => Promise<T | false | undefined>, within: number, every = 50): Promise<T | undefined> {
  for (const until = Date.now() + within; Date.now() < until;) {
    const answer = await Promise.race([question().catch(() => undefined), sleep(answersWithin, undefined, { ref: false })]);
    if (answer !== undefined && answer !== false) return answer;
    await sleep(every);
  }
  return undefined;
}

const centreOf = async (control: Locator, completesWithin: number) => {
  await control.waitFor({ timeout: completesWithin });
  const box = await control.boundingBox({ timeout: completesWithin });
  if (!box) throw new Error("the control is not shown");
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
};

/** When a page's calendar view could be tapped, in the milliseconds of its own timeline since the epoch, and when the tap that opened it was. */
async function viewReady(page: Page, timeout: number, wanted?: { view: string } | { otherThan: string }): Promise<{ at: number } & ViewReady> {
  const found = await askedUntil(() => page.evaluate(({ mark, wanted }) => {
    const ready = performance.getEntriesByName(mark, "mark").at(-1) as PerformanceMark | undefined;
    if (!ready) return false;
    const { view, tappedAt, first } = ready.detail as { view: string; tappedAt: number | null; first: { view: string; at: number } };
    // With a view wanted, the page a tap opened and not the one tapped on. That page may have left by itself since.
    if (wanted && (tappedAt === null || ("view" in wanted ? first.view !== wanted.view : first.view === wanted.otherThan))) return false;
    return { at: performance.timeOrigin + ready.startTime, view, tappedAt, first };
  }, { mark: measurementMarks.viewReady, wanted }), timeout);
  if (found) return found;
  const { pathname, search } = new URL(page.url());
  const state = await askedUntil(() => page.evaluate((mark) => {
    const last = performance.getEntriesByName(mark, "mark").at(-1) as PerformanceMark | undefined;
    return last ? `whose view is ready${last.detail.tappedAt === null ? " and was not opened by a tap" : ""}` : "whose view is not ready";
  }, measurementMarks.viewReady), answersWithin) ?? "which does not answer";
  const view = !wanted ? "a calendar view" : "view" in wanted ? `the calendar view ${wanted.view}` : `another calendar view than ${wanted.otherThan}, tapped for,`;
  throw new Error(`the page did not show ${view} that accepts a tap within ${timeout / 1000} s: it is at ${pathname}${search}, ${state}`);
}

/** Waits until a live page has had its first snapshot reply, which it asks for as it loads: a person taps no sooner, and the server is then free. */
async function settled(page: Page, within: number) {
  const replied = await askedUntil(() => page.evaluate((path) => performance.getEntriesByType("resource")
    .some((entry) => new URL(entry.name).pathname === path && (entry as PerformanceResourceTiming).responseEnd > 0), wallSnapshotPath), within);
  if (!replied) throw new Error(`the page had no snapshot reply within ${within / 1000} s`);
}

/** Whether the page still shows a view, once it has had its snapshot reply: a live page that takes the server for lost leaves by itself. */
async function stillShows(page: Page, kind: MeasuredView) {
  // One that goes on leaving and coming back never has its reply.
  if (!await settled(page, answersTapWithin).then(() => true, () => false)) return false;
  return await askedUntil(async () => ({ view: await page.evaluate((mark) => (performance.getEntriesByName(mark, "mark").at(-1) as PerformanceMark | undefined)?.detail.view, measurementMarks.viewReady) }),
    answersTapWithin).then((shown) => shown?.view === calendarViewMark({ kind, date: measuredDate }));
}

/**
 * Taps the view selector for a view, and resolves with the time from the tap to that view being shown, which completes
 * the switch, and to its answering a tap at once; without the latter when it does not within `answersTapWithin`.
 */
async function switchView(page: Page, to: MeasuredView, completesWithin: number) {
  const wanted = calendarViewMark({ kind: to, date: measuredDate });
  const link = page.getByRole("group", { name: "Calendar view" }).getByRole("link", { name: to });
  await page.mouse.click(...await centreOf(link, completesWithin));
  // Kept in the window with the tap, so that it is there even when the page has left by itself since.
  const shown = await askedUntil(() => page.evaluate(({ tapKey, wanted }) => {
    const tap = JSON.parse(sessionStorage.getItem(tapKey) ?? "null") as { tappedAt: number; first?: { view: string; at: number } } | null;
    return tap?.first?.view === wanted ? { taken: tap.first.at - tap.tappedAt } : false;
  }, { tapKey: inPage.tapKey, wanted }), completesWithin);
  if (!shown) {
    const { pathname, search } = new URL(page.url());
    throw new Error(`the page did not show the calendar view ${wanted} within ${completesWithin / 1000} s: it is at ${pathname}${search}`);
  }
  const answered = await viewReady(page, answersTapWithin, { view: wanted }).catch(() => undefined);
  return { shown: shown.taken, answers: answered && answered.at - answered.tappedAt! };
}

/** Presses a control once without following it, and resolves with the time from the press to the control's first visual change. */
async function pressed(page: Page, control: Locator, completesWithin: number) {
  await page.mouse.move(...await centreOf(control, completesWithin));
  // The control is drawn as the pointer over it leaves it before it is pressed: that change is not the press's.
  await control.evaluate((element, { global, within }) => (window as unknown as Record<string, PageMeasurement>)[global].arm(element, within),
    { global: inPage.global, within: completesWithin });
  await page.mouse.down();
  try {
    const time = await askedUntil(() => page.evaluate(({ tapped, feedback }) => {
      const [from, to] = [tapped, feedback].map((name) => performance.getEntriesByName(name, "mark").at(-1));
      return from && to ? { taken: to.startTime - from.startTime } : false;
    }, measurementMarks), completesWithin, 20);
    if (!time) throw new Error(`the control was not drawn differently within ${completesWithin / 1000} s of being pressed`);
    return time.taken;
  } finally {
    await page.mouse.up().catch(() => undefined);
    await page.evaluate(({ global }) => (window as unknown as Record<string, PageMeasurement>)[global].disarm(), inPage).catch(() => undefined);
  }
}

/** A Firefox of the harness's own, trusting the installation's certificate authority, with a page of the reference touchscreen's size. */
export const measuredFirefox: WallDisplayBrowser = {
  packagedClient: false,
  async start(directory, certificateAuthority, signals, prepare) {
    const context = await launchTrustedFirefox(join(directory, "wall-display"), certificateAuthority, { viewport, ...signals });
    await prepare?.(context);
    return { context, page: await context.newPage() };
  },
};

export interface MeasurementOptions {
  address: string;
  certificateAuthority: string;
  /** The seed the installation's benchmark household was generated from. */
  seed?: number;
  wallDisplay?: WallDisplayBrowser;
  /** Whether the wall display's browser draws on a screen. */
  drawn?: MeasurementRecord["configuration"]["drawn"];
  /** How many samples are taken of each pair of views and of each tap interaction, and how many launches: fewer only in the harness's own test. */
  samples?: number;
  tapSamples?: number;
  /** How long the switches between views may go on, in milliseconds: each pair has a sample even so, and the record says how many there were. */
  switchesFor?: number;
  launches?: number;
  /** How long an interaction is given to complete, in milliseconds. */
  completesWithin?: number;
  /** The administrator password of the benchmark household. */
  administratorPassword?: string;
  report?: (line: string) => void;
}

/** Runs the harness. Resolves with the measurement record, whole; rejects with a MeasurementFailure naming what did not complete. */
export async function measure({
  address, certificateAuthority, seed = benchmarkSeed, wallDisplay = measuredFirefox, drawn = "headless", samples = samplesOfViewPair, tapSamples = samplesOfTap, launches = samplesOfLaunch, switchesFor = Infinity,
  completesWithin = defaultCompletesWithin, administratorPassword = process.env.OPENSKYFRAME_ADMINISTRATOR_PASSWORD || testAdministratorPassword, report = console.log,
}: MeasurementOptions): Promise<MeasurementRecord> {
  const origin = new URL(address).origin;
  const health = await step("the installation answers its health check", () => readHealth(origin, certificateAuthority));
  const administrator = await step("sign in to the benchmark household",
    () => signedInAdministrator(origin, certificateAuthority, administratorPassword));
  const nodeVersion = await step("read the server's Node version", () => administrator.nodeVersion());
  report(`Measuring ${health.version}, build ${health.buildIdentity ?? "not reported"}, on Node ${nodeVersion}.`);

  const directory = mkdtempSync(join(tmpdir(), "openskyframe-measurement-"));
  let context: BrowserContext | undefined;
  let page!: Page;
  let ownDisplay: string | undefined;
  /** Launches the client on its wall page, and gives the instant it was started. */
  async function launch() {
    await context?.close();
    context = undefined;
    const startedAt = Date.now();
    ({ context, page } = await wallDisplay.start(directory, certificateAuthority, undefined, (started) => started.addInitScript(markMeasurements, {
      marks: measurementMarks, calm: answersAtOnce, calendarHook: wallHooks.pairedCalendar, ...inPage,
    })));
    // A page behind another tab, as the client's own is, draws no frames.
    await page.bringToFront();
    if (!wallDisplay.packagedClient) await page.goto(origin + wallRootPath, { timeout: shownWithin });
    return startedAt;
  }
  /** How often a page left each view by itself, untouched, and was opened again. */
  const leftByThemselves = { month: 0, week: 0, day: 0, agenda: 0 };
  /**
   * Opens a view measured, again when its page leaves by itself before it has had its snapshot reply, and resolves with
   * whether it stayed in the end. Each time in a new page, as a live page is not sent elsewhere by the harness
   * (replaceWithNewPage in browser/support.ts).
   */
  async function openView(kind: MeasuredView) {
    for (let opened = 0; opened < opensOfView; opened++) {
      page = await replaceWithNewPage(page, origin + calendarViewUrl({ kind, date: measuredDate }));
      if (await viewReady(page, answersTapWithin).then(() => stillShows(page, kind), () => false)) return true;
      leftByThemselves[kind]++;
    }
    return false;
  }
  async function openMonth() {
    if (!await openView("month")) throw new Error(leftEachTime("month"));
  }
  try {
    const events = await step("generate the benchmark household to compare with", () => benchmarkEvents(seed, directory));

    await step("connect the wall display", async () => {
      await launch();
      const calendar = page.locator(`[${wallHooks.pairedCalendar}]`);
      const pairing = page.getByRole("heading", { name: "Pair this wall display" });
      const addressAsked = page.getByLabel(wallDisplay.packagedClient ? "Server address" : "Server URL");
      const shown = async (what: Locator) => {
        if (!await askedUntil(async () => await what.filter({ visible: true }).count() > 0, shownWithin, 200)) {
          throw new Error(`the client showed neither a calendar nor what pairs it within ${shownWithin / 1000} s: it is at ${new URL(page.url()).pathname}`);
        }
      };
      await shown(calendar.or(pairing).or(addressAsked));
      if (await addressAsked.count()) {
        await addressAsked.fill(origin);
        if (wallDisplay.packagedClient) await page.getByLabel("Certificate authority file").setInputFiles(certificateAuthority);
        await page.getByRole("button", { name: wallDisplay.packagedClient ? "Test and save" : "Connect display" }).click();
        await shown(calendar.or(pairing));
      }
      if (new URL(page.url()).origin !== origin) throw new Error("the client's saved server is another than the one measured");
      if (await pairing.count()) {
        const before = await administrator.displays();
        await administrator.approve((await page.locator("code").innerText()).trim());
        const paired = (await administrator.displays()).filter((id) => !before.includes(id));
        if (paired.length !== 1) throw new Error(`the harness cannot tell which wall display it paired: ${paired.join(", ") || "none"} are new`);
        ownDisplay = paired[0];
        await shown(calendar);
      }
    });
    await step("find the benchmark household of the seed", async () => {
      await openMonth();
      const shown = new Set(await page.locator(`[${wallHooks.pairedCalendar}] a[href^="${wallEventDetailsPath}"]`)
        .evaluateAll((links) => links.map((link) => new URL((link as HTMLAnchorElement).href).searchParams.get("event") ?? "")));
      if (!events.daily.every((id) => shown.has(id)) || ![...shown].every((id) => events.all.has(id))) {
        throw new Error(`the events of the month of ${measuredDate} are not those of the benchmark household generated from seed ${seed}`);
      }
    });
    report(ownDisplay ? "Paired a wall display, to be unpaired at the end." : "The client kept its display pairing.");

    const launchTimes = { answers: [] as number[], shown: [] as number[] };
    await step(launchStep, async () => {
      for (let taken = 0; taken < launches; taken++) {
        const startedAt = await launch();
        const { at, first, view } = await viewReady(page, shownWithin);
        launchTimes.answers.push(at - startedAt);
        launchTimes.shown.push(first.at - startedAt);
        // That it accepts a tap is shown by one that opens a view.
        await settled(page, completesWithin);
        const link = page.getByRole("group", { name: "Calendar view" }).getByRole("link", { name: "Week" });
        await page.mouse.click(...await centreOf(link, completesWithin));
        await viewReady(page, completesWithin, { otherThan: view });
      }
    });
    report(`Launched the client ${launches} times.`);

    await step("open the month measured", openMonth);
    const controls = controlsOf(page);
    const tapTimes = new Map<TapInteraction, number[]>();
    for (const interaction of tapInteractions) {
      await step(interaction, async () => {
        const taken: number[] = [];
        while (taken.length < tapSamples) taken.push(await pressed(page, controls[interaction], completesWithin));
        tapTimes.set(interaction, taken);
      });
    }
    report(`Pressed ${tapInteractions.length} controls ${tapSamples} times each.`);

    const switchTimes = viewPairs.map((pair) => ({ ...pair, shown: [] as number[], answers: [] as number[], unanswered: 0, missed: 0 }));
    const takenLeast = () => Math.min(...switchTimes.map(({ shown }) => shown.length));
    const until = Date.now() + switchesFor;
    const goesOn = () => takenLeast() < samples && (takenLeast() === 0 || Date.now() < until);
    /** The view the last switch led to, which its page shows unless it left by itself. */
    let ledTo: MeasuredView | undefined;
    for (let rounds = 1; goesOn(); rounds++) {
      for (const [index, to] of viewTour.slice(1).entries()) {
        if (!goesOn()) break;
        const from = viewTour[index];
        const pair = switchTimes.find((each) => each.from === from && each.to === to)!;
        const stands = await step(`open the ${from} view`, async () => {
          if (ledTo === from) {
            if (await stillShows(page, from)) return true;
            leftByThemselves[from]++;
          }
          return await openView(from);
        });
        ledTo = undefined;
        if (!stands) {
          // A sample less, and not a failure, while the view has stayed at other times.
          if (pair.shown.length === 0 && ++pair.missed === 3) throw new MeasurementFailure(switchStep(pair), leftEachTime(from));
          continue;
        }
        const taken = await step(switchStep(pair), () => switchView(page, to, completesWithin));
        pair.shown.push(taken.shown);
        if (taken.answers === undefined) pair.unanswered++;
        else pair.answers.push(taken.answers);
        ledTo = to;
      }
      if (rounds % 10 === 0 || takenLeast() === 0) report(`Went through the views ${rounds} times, with ${takenLeast()} samples of ${samples} or more of each pair.`);
    }
    report(`Took ${takenLeast()} samples or more of each of ${viewPairs.length} switches between views${takenLeast() < samples ? ` and not ${samples}, as it was given no longer` : ""}.`);

    const screen = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, ratio: devicePixelRatio, agent: navigator.userAgent }));
    const record: MeasurementRecord = {
      record: "OpenSkyframe performance measurement", measuredAt: new Date().toISOString(),
      configuration: {
        ...machineDescribed(), browser: `Firefox ${context!.browser()?.version() || screen.agent.match(/Firefox\/(\S+)/)?.[1] || screen.agent}`,
        artefactVersion: health.version, buildIdentity: health.buildIdentity ?? "not reported", nodeVersion, datasetSeed: seed,
        screen: `${screen.width} x ${screen.height} CSS px, ${screen.ratio} px each`, drawn,
      },
      method: measurementMethod,
      tapFeedback: tapInteractions.map((interaction) => ({ interaction, ...spreadOf(tapTimes.get(interaction)!) })),
      viewSwitches: switchTimes.map(({ from, to, shown, answers, unanswered }) => ({
        from, to, ...spreadOf(shown), answers: answers.length ? spreadOf(answers) : null, unanswered,
      })), samplesAsked: samples,
      launch: { ...spreadOf(launchTimes.answers), shown: spreadOf(launchTimes.shown) }, leftByThemselves,
    };
    const missing = missingFromRecord(record, takenLeast());
    if (missing.length) throw new MeasurementFailure("write a whole record", `it lacks ${missing.join("; ")}`);
    return record;
  } finally {
    await context?.close().catch(() => undefined);
    if (ownDisplay) {
      await administrator.revoke(ownDisplay).then(() => report("Unpaired the harness's wall display."),
        (error) => report(`Wall display ${ownDisplay} is the harness's and is still paired: ${failureReason(error)}. Revoke it in Household administration.`));
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const usage = "Usage: npm run measure -- <address> --certificate-authority <file> [--packaged-client <launcher> [--headless]] [--seed <number>] "
  + "[--minutes <number>] [--record <file>] [--report <file>], where <address> is the HTTPS address of an installation that holds the benchmark household, whose "
  + "administrator password is in OPENSKYFRAME_ADMINISTRATOR_PASSWORD. With --packaged-client, <launcher> starts this machine's own client. "
  + "With --minutes, the switches between views end after so long, and the record says how many samples it has. The record is written as JSON to the file --record names, and as a table to the end of the one --report names.";

/** Reads the command's arguments, or nothing when it was not asked properly. */
export function readMeasurementArguments(args: readonly string[]) {
  const [address, ...rest] = args;
  const headless = rest.includes("--headless");
  const pairs = rest.filter((arg) => arg !== "--headless");
  if (!address || pairs.length % 2 !== 0) return undefined;
  const flags = new Map<string, string>();
  for (let index = 0; index < pairs.length; index += 2) {
    if (flags.has(pairs[index]) || !["--certificate-authority", "--packaged-client", "--seed", "--minutes", "--record", "--report"].includes(pairs[index])) return undefined;
    flags.set(pairs[index], pairs[index + 1]);
  }
  const url = URL.canParse(address) ? new URL(address) : undefined;
  const certificateAuthority = flags.get("--certificate-authority");
  const seed = flags.get("--seed") ?? String(benchmarkSeed);
  const minutes = flags.get("--minutes");
  const launcher = flags.get("--packaged-client");
  if (url?.protocol !== "https:" || !certificateAuthority || !/^\d{1,9}$/.test(seed) || (minutes !== undefined && !/^[1-9]\d{0,3}$/.test(minutes)) || (headless && !launcher)) return undefined;
  return {
    address: url.origin, certificateAuthority, seed: Number(seed), ...minutes && { switchesFor: Number(minutes) * 60_000 }, record: flags.get("--record"), report: flags.get("--report"),
    wallDisplay: launcher ? packagedClientWallDisplay(launcher, headless ? { headless, viewport } : { headless, viewport: null }) : measuredFirefox,
    drawn: launcher && !headless ? "on a screen" as const : "headless" as const,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const asked = readMeasurementArguments(process.argv.slice(2));
  if (!asked) {
    console.error(usage);
    process.exitCode = 2;
  } else {
    const { record: recordFile, report: reportFile, ...options } = asked;
    try {
      const record = await measure(options);
      if (recordFile) writeFileSync(recordFile, JSON.stringify(record, null, 2) + "\n");
      if (reportFile) appendFileSync(reportFile, describeRecord(record));
      console.log("\n" + describeRecord(record));
    } catch (error) {
      console.error(error instanceof MeasurementFailure ? error.message : `The measurement could not run: ${error}`);
      process.exitCode = 1;
    }
  }
}
