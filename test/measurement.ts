// The measurement harness (spec #91, N-01, N-02, #249), run from outside against a running installation that holds the
// benchmark household, as the install check is run: with the installation's address and its certificate authority file.
// It drives a real browser as a wall display and records the time from a tap to the first visual change for a fixed list
// of tap interactions, the time of every switch from one calendar view to another, and the time from the client's
// launch to a calendar that accepts a tap. Every time is read from the page's own performance timeline
// (measurement-page.ts). It writes a measurement record (measurement-record.ts), which judges no time: the harness
// fails only when an interaction does not complete, naming it.
//
//   npm run measure -- <address> --certificate-authority <file> [--packaged-client <launcher> [--as-set-up] [--headless]]
//     [--seed <number>] [--minutes <number>] [--record <file>] [--report <file>]
//
// The wall display is a headless Firefox of the harness's own, or, with --packaged-client, the packaged client of the
// machine the harness runs on, started by its launcher and drawn on that machine's screen unless --headless is given.
// The benchmark household is signed in to with the administrator password in OPENSKYFRAME_ADMINISTRATOR_PASSWORD. The
// harness pairs its wall display, unless the packaged client kept its display pairing, and unpairs it at the end. It
// changes nothing else, and refuses an installation that holds another household than the benchmark household of the
// seed. The packaged client runs on folders of the harness's own, as a client that is new, so that the account's own
// client is left as it is; with --as-set-up it runs on the account's own, and one that is not set up for the server
// measured is refused before it is started.
//
// The record is written as each sample is taken. A run begins nothing after --minutes, 165 unless given, and ends with
// the samples it has; one that is stopped, as with Ctrl-C, ends at once with those, and unpairs its wall display too.
//
// It exits 0 when every interaction it tried completed, 1 with a line naming the one that did not, 2 when it was not
// asked properly, and 130, 143 or 129 when it was stopped.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:https";
import { arch, cpus, release, tmpdir, totalmem, type as systemName } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { approvalFields, approvedParameter } from "../src/admin-view.ts";
import { benchmarkSeed, loadBenchmarkHousehold } from "../src/benchmark-household.ts";
import {
  calendarViewMark, calendarViewUrl, disconnectedCalendarMark, wallEventDetailsPath, wallRootPath, wallSnapshotPath,
} from "../src/browser/wall-addresses.ts";
import { statedIdleSettings } from "../src/browser/stated-idle-settings.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import { clientDirectories, readClientConfiguration, setupRequestFile } from "../src/client/client-configuration.ts";
import { clientProfilePreferences } from "../src/client/client-profile.ts";
import { diagnosticsPaths } from "../src/diagnostics-fields.ts";
import { writeWholeSync } from "../src/part-written-file.ts";
import { replaceWithNewPage, testAdministratorPassword } from "./browser/support.ts";
import { failureReason, firefoxWallDisplayWith, packagedClientWallDisplay, readHealth, runStep, type WallDisplayBrowser } from "./install-check.ts";
import { markMeasurements, type PageMeasurement, type ViewReady, type ViewShown } from "./measurement-page.ts";
import {
  answersAtOnce, describeRecord, lackingWarning, measurementMarks, samplesOfLaunch, samplesOfTap, samplesOfViewPair,
  type MeasuredView, type MeasurementConfiguration, type MeasurementRecord, type RunEnd, type TapInteraction,
} from "./measurement-record.ts";
import {
  leftEachTime, MeasurementFailure, noSamples, openedToStay, openStep, ownPairing, PageLeft, recordOf, takeSamples, type MeasuredWall, type ShownAndAnswers, type Standing,
} from "./measurement-run.ts";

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

/** How long a page is given to answer one question before it is asked again. */
const answersWithin = 5_000;

/** The size of the page of the harness's own Firefox: that of the reference touchscreen. */
const viewport = { width: 1920, height: 1080 };

/** What is kept in the window between a tap and the page it opens, and what the harness finds the page's measurement by. */
const inPage = { tapKey: "openskyframe.measurement.tapped-at", global: "openskyframeMeasurement" } as const;

/** How long a run may go on unless told otherwise: the command stops it after 3 hours, and it ends by itself before. */
const defaultLasts = 165 * 60_000;
/** How long after its time a run may still be at what it had begun, whose own limits are shorter, before it fails. */
const endsWithin = 4 * 60_000;

const step = <T>(name: string, action: () => Promise<T>) => runStep(MeasurementFailure, name, action);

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
    /** Approves the wall display that shows this code, and gives its id. */
    async approve(code: string) {
      const { status, location } = await ask("POST", "/admin/displays", session, { [approvalFields.typed]: code });
      const id = location && new URL(location, origin).searchParams.get(approvedParameter);
      if (status !== 303 || !id) throw new Error(`the pairing code was answered with ${status}`);
      return id;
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

/**
 * Scrolls a control to where a tap on its middle reaches it, in the page: the middle of what scrolls, or as near to that
 * as the toolbar and the bars that float over the page leave it clear. A control that is reached already is left where it is.
 */
function scrollToReach(control: Element) {
  const reached = () => {
    const { left, top, width, height } = control.getBoundingClientRect();
    return control.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  };
  if (reached()) return;
  control.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  let scrolls = control.parentElement;
  while (scrolls && !(scrolls.scrollHeight > scrolls.clientHeight && /auto|scroll/.test(getComputedStyle(scrolls).overflowY))) scrolls = scrolls.parentElement;
  scrolls ??= document.documentElement;
  const middle = scrolls.scrollTop;
  for (let away = 0; away <= innerHeight / 2 && !reached(); away += 8) {
    for (const by of [-away, away]) {
      scrolls.scrollTo({ top: middle + by, behavior: "instant" });
      if (reached()) return;
    }
  }
}

/** Where the middle of a control is, once it has been scrolled to. No time is taken yet. */
const centreOf = async (control: Locator, completesWithin: number) => {
  await control.waitFor({ timeout: completesWithin });
  await control.evaluate(scrollToReach, undefined, { timeout: completesWithin });
  const box = await control.boundingBox({ timeout: completesWithin });
  if (!box) throw new Error("the control is not shown");
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
};

/** What a page shows at the moment it is asked: whether it is the live calendar, of which view, and whether that came to rest. */
const stateOf = (page: Page) => page.evaluate(({ hook, lost, snapshot, marks }) => {
  const lastOf = (mark: string) => performance.getEntriesByName(mark, "mark").at(-1) as PerformanceMark | undefined;
  const shown = lastOf(marks.viewShown);
  const ready = lastOf(marks.viewReady);
  return {
    disconnected: new URLSearchParams(location.search).get(lost.parameter) === lost.value,
    view: document.querySelector(`[${hook}]`)?.getAttribute(hook) ?? undefined,
    /** By the page's own timeline, in milliseconds since the epoch. */
    shownAt: shown && performance.timeOrigin + shown.startTime,
    ready: ready && { at: performance.timeOrigin + ready.startTime, ...ready.detail as ViewReady },
    // The first snapshot reply, which the page asks for as it loads: a person taps no sooner, and the server is then free.
    replied: performance.getEntriesByType("resource").some((entry) => new URL(entry.name).pathname === snapshot && (entry as PerformanceResourceTiming).responseEnd > 0),
  };
}, { hook: wallHooks.pairedCalendar, lost: disconnectedCalendarMark, snapshot: wallSnapshotPath, marks: measurementMarks });

const whereIs = (page: Page) => {
  const { pathname, search } = new URL(page.url());
  return `it is at ${pathname}${search}`;
};

const markOf = (kind: MeasuredView) => calendarViewMark({ kind, date: measuredDate });

/**
 * Waits for the page of a view to come to rest, for `settles` milliseconds once it is shown. A page that takes the server
 * for lost leaves by itself, for the disconnected calendar page or for another view. Rejects when it shows no calendar.
 */
async function standingOn(page: Page, view: string, settles: number, completesWithin: number): Promise<Standing> {
  let shownSince: number | undefined;
  for (const until = Date.now() + completesWithin; Date.now() < until;) {
    // A page that has stopped does not answer, and is on its view for all anyone sees.
    const state = await Promise.race([stateOf(page).catch(() => undefined), sleep(answersWithin, undefined, { ref: false })]);
    if (state) {
      if (state.disconnected || (state.view !== undefined && state.view !== view)) return "left";
      if (state.ready && state.replied) return "settled";
      if (state.shownAt !== undefined) shownSince ??= Date.now();
    }
    if (shownSince !== undefined && Date.now() - shownSince >= settles) return "never settled";
    await sleep(50);
  }
  throw new Error(`the page did not show the calendar view ${view} within ${completesWithin / 1000} s: ${whereIs(page)}`);
}

/**
 * Taps the view selector for a view on a page that shows `from`, and resolves with what was shown first after the tap and
 * how long after it. Rejects with PageLeft when the page left before the tap reached it.
 */
async function tapView(page: Page, name: string, from: string, completesWithin: number): Promise<{ view: string; taken: number }> {
  const link = page.getByRole("group", { name: "Calendar view" }).getByRole("link", { name });
  const centre = await centreOf(link, completesWithin);
  await page.evaluate((tapKey) => sessionStorage.removeItem(tapKey), inPage.tapKey);
  await page.mouse.click(...centre);
  // Kept in the window with the tap, so that it is there even when the page that was opened has left by itself since.
  const shown = await askedUntil(() => page.evaluate(({ tapKey, hook, from }) => {
    const tap = JSON.parse(sessionStorage.getItem(tapKey) ?? "null") as { tappedAt: number; first?: ViewShown } | null;
    if (tap) return tap.first && { view: tap.first.view, taken: tap.first.at - tap.tappedAt };
    // Another page, and no tap: the one that was to be tapped was gone.
    const view = document.querySelector(`[${hook}]`)?.getAttribute(hook);
    return view && view !== from ? "left" : undefined;
  }, { tapKey: inPage.tapKey, hook: wallHooks.pairedCalendar, from }), completesWithin);
  if (!shown) throw new Error(`the page did not show another calendar view within ${completesWithin / 1000} s of the tap: ${whereIs(page)}`);
  if (shown === "left" || shown.view === from) throw new PageLeft();
  return shown;
}

/** Presses a control once without following it, and resolves with the time from the press to the control's first visual change. */
async function pressed(page: Page, control: Locator, completesWithin: number) {
  await page.mouse.move(...await centreOf(control, completesWithin));
  // The control is drawn as the pointer over it leaves it before it is pressed: that change is not the press's.
  await control.evaluate((element, { global, within }) => (window as unknown as Record<string, PageMeasurement>)[global].arm(element, within),
    { global: inPage.global, within: completesWithin });
  await page.mouse.down();
  try {
    const time = await askedUntil(() => page.evaluate(({ tapped, feedback, global }) => {
      const [from, to] = [tapped, feedback].map((name) => performance.getEntriesByName(name, "mark").at(-1));
      if (from && to) return { taken: to.startTime - from.startTime };
      return !(window as unknown as Record<string, PageMeasurement>)[global].isArmed() && "left";
    }, { ...measurementMarks, global: inPage.global }), completesWithin, 20);
    if (time === "left") throw new PageLeft();
    if (!time) throw new Error(`the control was not drawn differently within ${completesWithin / 1000} s of being pressed`);
    return time.taken;
  } finally {
    await page.mouse.up().catch(() => undefined);
    await page.evaluate(({ global }) => (window as unknown as Record<string, PageMeasurement>)[global].disarm(), inPage).catch(() => undefined);
  }
}

/** Rejects when an action, which may be waiting for a page that is gone, has not ended in time. It holds no process that is otherwise done, as after a run that was stopped. */
async function bounded<T>(action: Promise<T>, within: number): Promise<T> {
  const ended = new AbortController();
  try {
    return await Promise.race([action, sleep(within, undefined, { signal: ended.signal, ref: false }).then(() => { throw new Error(`it did not complete within ${within / 1000} s`); })]);
  } finally {
    ended.abort();
  }
}

const readerViewCheck = "reader.parse-on-load.enabled";
/** What the packaged client's profile sets that changes how long a page takes: no check for Reader View, which can hold a page for seconds. */
export const measuredFirefoxSettings = { [readerViewCheck]: clientProfilePreferences[readerViewCheck] };

/** A Firefox of the harness's own, with a page of the reference touchscreen's size. */
export const measuredFirefox = firefoxWallDisplayWith({ viewport, firefoxSettings: measuredFirefoxSettings });

/** Where the packaged client keeps its configuration and its profile when it is not to use the account's own, in the harness's scratch directory. */
export const ownClientFolders = (directory: string) => ({ XDG_CONFIG_HOME: join(directory, "client", "config"), XDG_DATA_HOME: join(directory, "client", "data") });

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
  launches?: number;
  /** How long the run may go on, in milliseconds. It begins nothing after that, and the record says what it has. */
  lasts?: number;
  /** Whether the packaged client runs as the account has it set up, and is refused when it has no server address. */
  asSetUp?: boolean;
  /** Whether the client is the one a kiosk session runs, as it is set up. */
  kiosk?: boolean;
  /** The environment the client that is measured as it is set up is started with: another only in the harness's own test. */
  clientEnvironment?: Readonly<Record<string, string | undefined>>;
  /** Ends the run at once with the samples it has. */
  stop?: AbortSignal;
  /** Given the record so far as each sample is taken, and as it is in the end, also of a run that fails or is stopped. */
  keep?: (record: MeasurementRecord) => void;
  /** How long an interaction is given to complete, in milliseconds. */
  completesWithin?: number;
  /** The administrator password of the benchmark household. */
  administratorPassword?: string;
  report?: (line: string) => void;
}

/** Reads how the client is set up, and refuses one whose next start would not open the wall display of the server measured. */
function refuseUnlessSetUp(configuration: string, origin: string) {
  const saved = readClientConfiguration(configuration, "refused");
  if (!saved) throw new Error("this machine's client has no server address yet: start it, set it up on its setup screen for the installation measured, and run the harness again");
  if (saved.serverAddress !== origin) throw new Error("this machine's client is set up for another server than the one measured");
  if (existsSync(join(configuration, setupRequestFile))) throw new Error("this machine's client is to open its setup screen at its next start: start it and finish there first, and run the harness again");
}

/** Whether Playwright ends the browser and the process at a signal: not when the harness is to end the run itself. */
const outlivesStop = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false } as const;

/** Runs the harness. Resolves with the measurement record, whole unless it says how it ended; rejects with a MeasurementFailure naming what did not complete. */
export async function measure({
  address, certificateAuthority, seed = benchmarkSeed, wallDisplay = measuredFirefox, drawn = "headless", samples = samplesOfViewPair, tapSamples = samplesOfTap, launches = samplesOfLaunch, lasts = defaultLasts,
  completesWithin = defaultCompletesWithin, administratorPassword = process.env.OPENSKYFRAME_ADMINISTRATOR_PASSWORD || testAdministratorPassword, asSetUp = false, kiosk = false, clientEnvironment = process.env, stop, keep = () => undefined, report = console.log,
}: MeasurementOptions): Promise<MeasurementRecord> {
  const startedAt = Date.now();
  const origin = new URL(address).origin;
  // Before the client is started, which makes its profile and takes up a request to open its setup screen.
  if (asSetUp) await step("find the client as it is set up", async () => refuseUnlessSetUp(clientDirectories(clientEnvironment).configuration, origin));
  const health = await step("the installation answers its health check", () => readHealth(origin, certificateAuthority));
  const administrator = await step("sign in to the benchmark household",
    () => signedInAdministrator(origin, certificateAuthority, administratorPassword));
  const nodeVersion = await step("read the server's Node version", () => administrator.nodeVersion());
  report(`Measuring ${health.version}, build ${health.buildIdentity ?? "not reported"}, on Node ${nodeVersion}.`);

  const directory = mkdtempSync(join(tmpdir(), "openskyframe-measurement-"));
  let context: BrowserContext | undefined;
  let page!: Page;
  const pairingOfOwn = ownPairing(administrator);
  let configuration: MeasurementConfiguration | undefined;
  /** Set once the run is over, however it ended: what it had begun may still be going on, and must begin nothing more. */
  let over = false;
  let underWay = "";
  const at = <T>(name: string, action: () => Promise<T>) => {
    underWay = name;
    return step(name, action);
  };
  const taken = noSamples();
  const recordNow = (ended: RunEnd, failure?: string) => recordOf(taken, { configuration: configuration!, samplesAsked: samples, ended, failure });

  /** Launches the client on its wall page, and gives the instant it was started. */
  async function launch() {
    await context?.close();
    context = undefined;
    if (over) throw new Error("the run is over");
    const startedAt = Date.now();
    const started = await wallDisplay.start(directory, certificateAuthority, stop && outlivesStop, (starting) => starting.addInitScript(markMeasurements, {
      marks: measurementMarks, calm: answersAtOnce, calendarHook: wallHooks.pairedCalendar, ...inPage,
    }));
    if (over) {
      await started.context.close();
      throw new Error("the run is over");
    }
    ({ context, page } = started);
    // A page behind another tab, as the client's own is, draws no frames.
    await page.bringToFront();
    if (!wallDisplay.packagedClient) await page.goto(origin + wallRootPath, { timeout: shownWithin });
    return startedAt;
  }
  /** Whether the page was already given its time to come to rest, and did not. */
  let restless = false;
  const actionWithin = completesWithin + answersTapWithin + 5_000;
  async function standing(kind: MeasuredView) {
    const stands = await standingOn(page, markOf(kind), restless ? 0 : answersTapWithin, completesWithin);
    restless = stands === "never settled";
    return stands;
  }
  async function shows(kind: MeasuredView) {
    const state = await askedUntil(() => stateOf(page), answersTapWithin);
    // One that does not answer has not left for all anyone sees, and the next action has a limit of its own.
    return !state || (!state.disconnected && state.view === markOf(kind));
  }
  const wall: MeasuredWall = {
    async launch(): Promise<ShownAndAnswers> {
      const started = await launch();
      restless = false;
      const first = await askedUntil(async () => {
        const { shownAt, view } = await stateOf(page);
        return shownAt !== undefined && view !== undefined && { shownAt, view };
      }, shownWithin);
      if (!first) throw new Error(`the client showed no calendar within ${shownWithin / 1000} s: ${whereIs(page)}`);
      const ready = await askedUntil(async () => (await stateOf(page)).ready, answersTapWithin);
      // That it accepts a tap is shown by one that opens a view, made once the page has had its snapshot reply.
      await bounded((async () => {
        for (let again = true; again;) {
          if (!await askedUntil(async () => (await stateOf(page)).replied, completesWithin)) throw new Error(`the page had no snapshot reply within ${completesWithin / 1000} s`);
          const on = await askedUntil(async () => (await stateOf(page)).view, completesWithin);
          again = await tapView(page, "Week", on ?? first.view, completesWithin).then(() => false, (error) => {
            if (error instanceof PageLeft && !over) return true;
            throw error;
          });
        }
      })(), actionWithin);
      return { shown: first.shownAt - started, answers: ready && ready.at - started };
    },
    open: (kind) => bounded((async () => {
      // Each time in a new page, as a live page is not sent elsewhere by the harness (replaceWithNewPage in browser/support.ts).
      page = await replaceWithNewPage(page);
      restless = false;
      // A page that leaves before it is loaded ends this with an error; what it then shows says which it is.
      await page.goto(origin + calendarViewUrl({ kind, date: measuredDate }), { timeout: completesWithin }).catch(() => undefined);
      return await standing(kind);
    })(), actionWithin),
    standing: (kind) => bounded(standing(kind), actionWithin),
    shows: (kind) => shows(kind),
    press: (interaction) => bounded(pressed(page, controlsOf(page)[interaction], completesWithin), actionWithin).catch(async (error) => {
      if (error instanceof PageLeft || !await shows("month")) throw new PageLeft();
      throw error;
    }),
    switchTo: (to) => bounded((async () => {
      const wanted = markOf(to);
      const from = await askedUntil(async () => (await stateOf(page)).view, completesWithin);
      const shown = await tapView(page, to, from ?? "", completesWithin);
      // The tap was made on a page that had left, or was leaving, by itself.
      if (shown.view !== wanted) throw new PageLeft();
      const ready = await askedUntil(async () => {
        const { ready } = await stateOf(page);
        return ready?.tappedAt != null && ready.first.view === wanted && { taken: ready.at - ready.tappedAt };
      }, answersTapWithin);
      restless = !ready;
      return { shown: shown.taken, answers: ready?.taken };
    })(), actionWithin),
  };

  async function run(): Promise<MeasurementRecord> {
    const events = await at("generate the benchmark household to compare with", () => benchmarkEvents(seed, directory));

    let paired = false;
    await at("connect the wall display", async () => {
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
        if (asSetUp || kiosk) throw new Error("this machine's client opened its setup screen: finish there, for the installation measured, and run the harness again");
        await addressAsked.fill(origin);
        if (wallDisplay.packagedClient) await page.getByLabel("Certificate authority file").setInputFiles(certificateAuthority);
        await page.getByRole("button", { name: wallDisplay.packagedClient ? "Test and save" : "Connect display" }).click();
        await shown(calendar.or(pairing));
      }
      if (new URL(page.url()).origin !== origin) throw new Error("the client's saved server is another than the one measured");
      if (await pairing.count()) {
        await pairingOfOwn.pair((await page.locator("code").innerText()).trim());
        paired = true;
        await shown(calendar);
      }
      // One just paired has none. In its night a display goes dark within minutes and the touch that wakes it reaches no control.
      const stated = await askedUntil(() => page.evaluate(() => ({ ...document.documentElement.dataset })), shownWithin);
      const night = stated && statedIdleSettings({ dataset: stated })?.nightHours;
      if (night) {
        throw new Error(`the wall display kept its pairing and has night hours from ${night.from} to ${night.to}, in which it goes dark. The harness leaves the household's settings as they are. `
          + "In Household administration, under \"Wall displays\", leave \"Night starts\" and \"Night ends\" of this wall display empty, run the harness again, and set them back after it");
      }
    });
    await at(openStep("month"), async () => {
      if (!await openedToStay(wall, "month", taken)) throw new Error(leftEachTime("month"));
    });
    await at("find the benchmark household of the seed", async () => {
      const shown = new Set(await page.locator(`[${wallHooks.pairedCalendar}] a[href^="${wallEventDetailsPath}"]`)
        .evaluateAll((links) => links.map((link) => new URL((link as HTMLAnchorElement).href).searchParams.get("event") ?? "")));
      if (!events.daily.every((id) => shown.has(id)) || ![...shown].every((id) => events.all.has(id))) {
        throw new Error(`the events of the month of ${measuredDate} are not those of the benchmark household generated from seed ${seed}`);
      }
    });
    report(paired ? "Paired a wall display, to be unpaired at the end." : "The client kept its display pairing.");

    const screen = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, ratio: devicePixelRatio, agent: navigator.userAgent }));
    configuration = {
      ...machineDescribed(), browser: `Firefox ${context!.browser()?.version() || screen.agent.match(/Firefox\/(\S+)/)?.[1] || screen.agent}`,
      artefactVersion: health.version, buildIdentity: health.buildIdentity ?? "not reported", nodeVersion, datasetSeed: seed,
      screen: `${screen.width} x ${screen.height} CSS px, ${screen.ratio} px each`, drawn,
    };
    const { outOfTime } = await takeSamples(wall, {
      samples, tapSamples, launches, lasts: lasts - (Date.now() - startedAt), into: taken, report: (line) => { if (!over) report(line); },
      begins: (step) => { underWay = step; }, kept: () => { if (!over) keep(recordNow("not yet")); },
    });
    return recordNow(outOfTime ? "out of time" : "complete");
  }

  const timer = new AbortController();
  const stopped = Symbol("stopped");
  try {
    const running = run();
    // Once the run is over nobody waits for it any more.
    running.catch(() => undefined);
    const ended = await Promise.race([
      running,
      sleep(lasts + endsWithin, undefined, { signal: timer.signal }).then(() => { throw new MeasurementFailure(underWay, `it was still going on ${endsWithin / 60_000} minutes after the run's time was up`); }),
      ...stop ? [new Promise<typeof stopped>((resolve) => {
        if (stop.aborted) resolve(stopped);
        stop.addEventListener("abort", () => resolve(stopped), { once: true });
      })] : [],
    ]);
    if (ended !== stopped) {
      keep(ended);
      return ended;
    }
    if (!configuration) throw new MeasurementFailure(underWay, "the run was stopped before it measured anything");
    const record = recordNow("stopped");
    keep(record);
    return record;
  } catch (error) {
    if (configuration && !stop?.aborted) keep(recordNow("failed", failureReason(error)));
    throw error;
  } finally {
    over = true;
    timer.abort();
    // Unpaired while the browser closes: a run that is stopped may be given only seconds.
    await Promise.all([context?.close().catch(() => undefined), pairingOfOwn.unpair(report)]);
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) {
      report(`The harness's scratch directory ${directory} could not be removed: ${failureReason(error)}`);
    }
  }
}

const usage = "Usage: npm run measure -- <address> --certificate-authority <file> [--packaged-client <launcher> [--as-set-up] [--headless]] [--seed <number>] "
  + "[--minutes <number>] [--record <file>] [--report <file>], where <address> is the HTTPS address of an installation that holds the benchmark household, whose "
  + "administrator password is in OPENSKYFRAME_ADMINISTRATOR_PASSWORD. With --packaged-client, <launcher> starts this machine's own client, on folders of the harness's own "
  + "unless --as-set-up is given. The run ends after --minutes, 165 unless given, and the record says how many samples it has. The record is written as JSON to the file --record names, as each sample is taken, and in the end as a table to the end of the one --report names.";

/** Reads the command's arguments, or nothing when it was not asked properly. */
export function readMeasurementArguments(args: readonly string[]) {
  const [address, ...rest] = args;
  const headless = rest.includes("--headless");
  const asSetUp = rest.includes("--as-set-up");
  // Asked by client-package/measure-kiosk.sh alone: the client is the kiosk account's, which that script looks at first.
  const kiosk = rest.includes("--kiosk");
  const pairs = rest.filter((arg) => !["--headless", "--as-set-up", "--kiosk"].includes(arg));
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
  if (url?.protocol !== "https:" || !certificateAuthority || !/^\d{1,9}$/.test(seed) || (minutes !== undefined && !/^[1-9]\d{0,3}$/.test(minutes)) || ((headless || asSetUp || kiosk) && !launcher)) return undefined;
  return {
    address: url.origin, certificateAuthority, seed: Number(seed), lasts: minutes ? Number(minutes) * 60_000 : defaultLasts, asSetUp, kiosk, record: flags.get("--record"), report: flags.get("--report"),
    wallDisplay: launcher ? packagedClientWallDisplay(launcher, headless ? { headless, viewport } : { headless, viewport: null }, asSetUp || kiosk ? undefined : ownClientFolders) : measuredFirefox,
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
    const stop = new AbortController();
    const statuses = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
    let status: number | undefined;
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.on(signal, () => {
        // Asked twice, as Ctrl-C and what passes it on also do at once: the first is being done.
        status ??= statuses[signal];
        stop.abort();
      });
    }
    // A terminal that is closed takes the output with it, and not the end of the run.
    for (const stream of [process.stdout, process.stderr]) stream.on("error", () => undefined);
    let last: MeasurementRecord | undefined;
    const keep = (record: MeasurementRecord) => {
      last = record;
      if (recordFile) writeWholeSync(recordFile, JSON.stringify(record, null, 2) + "\n", { mode: 0o644 });
      if (reportFile && record.ended !== "not yet") appendFileSync(reportFile, describeRecord(record));
    };
    try {
      await measure({ ...options, stop: stop.signal, keep });
    } catch (error) {
      console.error(error instanceof MeasurementFailure ? error.message : `The measurement could not run: ${error}`);
      process.exitCode = 1;
    }
    if (last) console.log("\n" + describeRecord(last));
    // No run fails for want of time, so CI says on the run's page what is lacking.
    const warning = process.env.GITHUB_ACTIONS === "true" && last && lackingWarning(last);
    if (warning) console.log(warning);
    // What the run had begun when it was stopped may still hold the process.
    process.exit(status ?? process.exitCode);
  }
}
