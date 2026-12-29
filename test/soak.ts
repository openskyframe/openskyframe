// The soak test (spec #91, N-06, #257), run from outside against any running installation, as the install check is:
// given the installation's address, its certificate authority file and the install check's adapter for its
// installation path, it drives the driver and watcher of soak-run.ts. The server is restarted, and its machine, only
// through that adapter. The wall display is a Firefox of the run's own, as on any machine of the LAN, or the packaged
// client; the run restarts it, and interrupts its network to the server. A second Firefox, paired as another wall
// display, makes the household's ordinary changes to its events. Each line of the run's log is written to the log
// file as it happens, so a run stopped early, with Ctrl-C or a signal, leaves a readable log that says so.
//
// The household may be a real one. The run changes and removes only events it created, titled as no other run's are, and
// leaves alone one the household has changed. It changes no setting of such a household, and stops at its start when
// one is in its way. When it ends it removes the last of its events and unpairs the wall displays it paired, naming in
// the log what it could not do. A household that is not claimed yet it claims and sets up as it needs. A run
// stopped early, with Ctrl-C, SIGTERM or its terminal closing, first lets the interruption under way end; a second
// Ctrl-C ends it at once and leaves all of that as it is, but for a restart under way, whose command finishes by itself.
//
//   npm run soak -- <address> --certificate-authority <file> <the install check's adapter flags> [--seed <number>]
//     [--hours <hours> | --rehearsal [--prevent-recovery]] [--log <file>] [--recover-within <seconds>]
//     [--kiosk <command> [--restart-client-machine]] [--causes <kind>,<kind>...]
//
// The 72-hour run is the default: --hours 72 and the seed 91. It runs against an installation whose household is
// claimed or not: an unclaimed one is claimed with the install check's administrator password, and a claimed one is
// signed in to with the administrator password in OPENSKYFRAME_ADMINISTRATOR_PASSWORD. The compressed rehearsal
// (--rehearsal) causes each kind of interruption its adapters can cause once, and allows 90 seconds for each recovery;
// with --prevent-recovery it causes a short network loss whose network never comes back, and must fail naming it.
//
// With --kiosk, the wall display is the kiosk session (soak-kiosk.ts), reached through the command given, which runs a
// script on the wall display's machine as root, such as "ssh root@<address>" or "docker exec -i <container>", and
// attached to through the launcher --packaged-client gives. The run then also blanks and wakes the display, and with
// --restart-client-machine restarts the wall display's machine; kept from recovering, the display is kept from waking
// instead. --causes limits the run to the kinds of interruption it names, among those its adapters can cause.
//
// It exits 0 when the run passed, 1 when it failed or was stopped early, with the reason as the log's last line, and 2
// when it was not asked properly.
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { approvePairingUnlessKept, approveShownPairingCode, launchTrustedFirefox, replaceWithNewPage, setWallIdleSettings, testAdministratorPassword, type SignalHandling } from "./browser/support.ts";
import {
  containerAdapter, dockerRunner, firefoxWallDisplay, readHealth, readInstallCheckArguments, restartDockerEngine, type InstallationAdapter,
  type Usage, type WallDisplayBrowser,
} from "./install-check.ts";
import { wallPairingStatusPath } from "../src/browser/wall-addresses.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import {
  ChangedByHousehold, couldNotRun, interruptionKinds, judgeWallDisplay, networkLossShown, putBack, recoveryWithin, runSoak, soakSchedule, type Causes, type HouseholdEvents, type InterruptionKind,
  type Look, type PuttingBack, type Sampler, type SoakResult, type WallReading, type Watcher,
} from "./soak-run.ts";
import { until } from "./client-package/kiosk-display.ts";
import { darkTimeKept, kioskAdapter, type KioskAdapter } from "./soak-kiosk.ts";

/** How long the run waits for any one thing a browser should show while it sets up and changes events. */
const shownWithin = 90_000;

/** The seed of the 72-hour run unless another is given: the spec's number, as the benchmark household's is. */
export const soakSeed = 91;

/** The recovery the rehearsal allows: shorter than the run's, to keep it to minutes. */
const rehearsalRecoversWithin = 90_000;
/** What the rehearsal that is kept from recovering allows, to fail in under a minute. */
const preventedRecoversWithin = 30_000;

/**
 * The signals that stop the run leave its browsers to it: Playwright would otherwise close them and end the process at
 * Ctrl-C, before the run removes its events and says in its log that it was stopped.
 */
const outlivesStop: SignalHandling = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };

/** Every file under a directory, with its size: what a wall display's profile holds. */
function directorySize(directory: string): number {
  let total = 0;
  for (const name of readdirSync(directory, { recursive: true })) {
    try {
      const stat = statSync(join(directory, String(name)));
      if (stat.isFile()) total += stat.size;
    } catch { /* A file Firefox removed as it was counted. */ }
  }
  return total;
}

/** The resident memory of every process whose command line names the profile directory: a Firefox and its children. */
function memoryOfProcessesNaming(directory: string) {
  let total = 0;
  let found = false;
  const named = new Set<string>();
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(directory)) named.add(pid);
    } catch { /* A process that ended as it was read. */ }
  }
  // Firefox's content processes name their parent's profile only through it: count each child of a named process too.
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const parent = status.match(/^PPid:\s+(\d+)/m)?.[1];
      if (!named.has(pid) && !(parent && named.has(parent))) continue;
      const kibibytes = Number(status.match(/^VmRSS:\s+(\d+) kB/m)?.[1]);
      if (Number.isFinite(kibibytes)) {
        total += kibibytes * 1024;
        found = true;
      }
    } catch { /* A process that ended as it was read. */ }
  }
  return found ? total : undefined;
}

/** Closes a browser of the run's, giving up after a minute: a Firefox that never answers is ended with its machine or session. */
async function closeWithin(context: BrowserContext | undefined) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([context?.close(), new Promise((resolve) => { timer = setTimeout(resolve, 60_000); })]).catch(() => undefined);
  clearTimeout(timer);
}

/**
 * The wall display the run watches: started by the browser adapter given, restarted by it, and its network to the
 * server interrupted through its browser, which then cannot reach the server while the household can.
 */
function watchedWallDisplay(browser: WallDisplayBrowser, directory: string, certificateAuthority: string, origin: string) {
  let started: { context: BrowserContext; page: Page } | undefined;
  const profile = browser.packagedClient ? directory : join(directory, "wall-display");
  return {
    get page() {
      if (!started) throw new Error("the wall display is not started");
      return started.page;
    },
    async start() {
      started = await browser.start(directory, certificateAuthority, outlivesStop);
      return started.page;
    },
    /**
     * Ends the wall display's process, calls `during` while it is gone, and starts it again, which opens the wall page
     * as a kiosk opens its saved address.
     */
    async restart(during: () => Promise<void>) {
      await closeWithin(started?.context);
      await during();
      started = await browser.start(directory, certificateAuthority, outlivesStop);
      if (!browser.packagedClient) await started.page.goto(origin + "/wall", { timeout: shownWithin }).catch(() => undefined);
    },
    /**
     * Takes the wall display's network away for the time given, calling `during` meanwhile, and gives it back unless
     * told not to. A loss that lasts longer than the wall display takes to notice it must be shown before the network
     * comes back (networkLossShown), or the interruption fails.
     */
    async loseNetwork(lasts: number, during: () => Promise<void>, { comesBack = true, isShown = false } = {}) {
      await started!.context.setOffline(true);
      const until = Date.now() + lasts;
      await during();
      let shown: string | undefined;
      while (Date.now() < until) {
        if (isShown && !shown) shown = await readCover(started!.page).then(networkLossShown, () => undefined);
        await new Promise((resolve) => setTimeout(resolve, Math.min(1_000, Math.max(0, until - Date.now()))));
      }
      if (comesBack) await started!.context.setOffline(false);
      if (isShown && !shown) throw new Error(`the wall display showed neither the disconnected calendar snapshot nor "Connection lost" over its idle picture while its network was lost for ${lasts / 1000} s`);
      return shown && `the wall display ${shown} while it lasted`;
    },
    sampler: {
      name: "wall display",
      async sample(): Promise<Usage> { return { memory: memoryOfProcessesNaming(profile), storage: directorySize(profile) }; },
    } satisfies Sampler,
    async close() { await closeWithin(started?.context); },
  };
}

/** What the disconnected calendar snapshot says of itself. */
const disconnectedSnapshot = "Disconnected · Calendar read-only";

/** Whether the wall display's page is the disconnected calendar snapshot, and what its idle module has over the page. */
async function readCover(page: Page): Promise<Pick<WallReading, "snapshot" | "picture" | "connectionLost">> {
  const layers = await page.locator(".idle-layer").evaluateAll((elements) => elements.map((element) => element.className));
  return {
    snapshot: await page.getByText(disconnectedSnapshot, { exact: true }).count() > 0,
    picture: layers.length === 0 ? undefined : layers.some((name) => name.includes("idle-dark")) ? "dark"
      : layers.some((name) => name.includes("idle-over")) ? "clear layer" : "picture",
    connectionLost: await page.locator(".idle-label").count() > 0,
  };
}

/** Today's date as the wall display's month view marks it: the household's date, in its timezone. */
async function householdToday(page: Page) {
  const today = await page.locator('time.day-number[aria-current="date"]').getAttribute("datetime", { timeout: 10_000 });
  if (!today) throw new Error("the month view marks no date as today");
  return today;
}

const dayCell = (page: Page, date: string) => page.getByRole("cell").filter({ has: page.locator(`time.day-number[datetime="${date}"]`) });

/**
 * The household's ordinary changes, made on a second wall display as a member of the household makes them there: each
 * event timed on the household's date of the moment, and renamed and removed from its details, opened from its own
 * date's cell. Only an event created here is changed or removed, and only when the last page before that shows the title
 * it was given here: the household may be a real one, and one that changed the event has made it its own.
 */
export function householdOnAWallDisplay(paired: Page, origin: string, { within = shownWithin } = {}): HouseholdEvents & { dateOf(title: string): string | undefined } {
  /** The date of each event created here, by its title, from before the household is given the event or the title. */
  const dates = new Map<string, string>();
  let current = paired;
  const open = async (address: string) => {
    // A new page each time, as a live page is never navigated.
    current = await replaceWithNewPage(current, new URL(address, origin).href);
    return current;
  };
  let closed = false;
  paired.context().on("close", () => { closed = true; });
  /**
   * Reads the live calendar at an address, asking for it anew until the server answers. While the server is down the
   * wall display's service worker answers with the disconnected calendar, which offers no event to change and says
   * nothing of what the household holds. What is read is read at once, as a live page may be replaced by that one.
   */
  async function onLiveCalendar<T>(address: string, read: (page: Page, calendar: Locator) => Promise<T>): Promise<T> {
    const deadline = Date.now() + within;
    for (;;) {
      try {
        const page = await open(address);
        const calendar = page.locator(`[${wallHooks.pairedCalendar}]`);
        await calendar.waitFor({ timeout: Math.min(10_000, within) });
        return await read(page, calendar);
      } catch (error) {
        if (closed || Date.now() >= deadline) throw new Error(`the household's wall display does not show the live calendar: ${error instanceof Error ? error.message.split("\n")[0] : error}`);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }
  /** The addresses of the events of that title on the date it was created on, those the month view does not draw as well. */
  const entriesOf = async (title: string): Promise<string[]> => {
    const date = dates.get(title);
    if (!date) return [];
    return onLiveCalendar(`/wall/calendar?month=${date.slice(0, 7)}`, (_page, calendar) => calendar.evaluate((element, asked) => {
      const cell = element.querySelector(`time.day-number[datetime="${asked.date}"]`)?.closest("td, [role=cell]");
      if (!cell) throw new Error(`the calendar has no cell for ${asked.date}`);
      return [...cell.querySelectorAll("a")].filter((link) => [...link.querySelectorAll(".event-title")].some((shown) => shown.textContent?.trim() === asked.title))
        .map((link) => link.getAttribute("href") ?? "");
    }, { date, title }, { timeout: 5_000 }));
  };
  /**
   * The details of the event of that title, at the address its entry links to: a date with more events than the month
   * view draws has the entry counted in "+N more", where it cannot be touched.
   */
  const detailsOf = async (title: string) => {
    const entries = await entriesOf(title);
    if (entries.length !== 1) throw new ChangedByHousehold(`the household shows ${entries.length} events titled "${title}" on the date it was created on`);
    return open(entries[0]);
  };
  /** Waits for what a page of an event's shows next, which is not to be when the household has changed the event. */
  const next = async (page: Page, awaited: Locator) => {
    const changed = page.getByText(/^(Another wall display changed this event|Event no longer available)/).filter({ visible: true });
    const disconnected = page.getByText(disconnectedSnapshot, { exact: true });
    await awaited.or(changed).or(disconnected).first().waitFor({ timeout: within });
    if (await disconnected.count()) throw new Error("the household's wall display lost the server");
    if (await changed.count()) throw new ChangedByHousehold(`the household's calendar says: ${(await changed.first().innerText()).trim()}`);
    return awaited;
  };
  /**
   * Follows the link of that name on the event's details, and waits for the page about to change the event to show it.
   * An event the household made repeat offers changes of one occurrence and of the series instead.
   */
  const follow = async (page: Page, title: string, name: string, shows: Locator) => {
    const link = page.getByRole("link", { name, exact: true });
    const ofSeries = page.getByRole("link", { name: `${name} entire series`, exact: true });
    await next(page, link.or(ofSeries));
    if (await ofSeries.count()) throw new ChangedByHousehold(`the event titled "${title}" repeats now`);
    await link.click();
    return next(page, shows);
  };
  /**
   * That the last page before a change shows the event as the run left it. The page also holds the event's revision, so
   * the server refuses the change of an event that has changed since that page was made.
   */
  const assertOwn = (title: string, shown: string) => {
    if (shown !== title) throw new ChangedByHousehold(`the event titled "${title}" is titled "${shown}" now`);
  };
  // Every label and name is asked for whole: an event of the household's titled "Title deeds" is a link of that name.
  return {
    dateOf: (title) => dates.get(title),
    async create(title: string) {
      const date = await onLiveCalendar("/wall/calendar", householdToday);
      const page = current;
      await page.getByRole("link", { name: "Add event", exact: true }).click();
      await page.getByLabel("Title", { exact: true }).fill(title);
      await page.getByLabel("Start", { exact: true }).fill(`${date}T12:00`);
      await page.getByLabel("End", { exact: true }).fill(`${date}T13:00`);
      dates.set(title, date);
      await page.getByRole("button", { name: "Save event", exact: true }).click();
      await next(page, page.getByRole("status").filter({ hasText: "Event saved." }));
    },
    async rename(from: string, to: string) {
      const page = await detailsOf(from);
      const field = await follow(page, from, "Edit", page.getByLabel("Title", { exact: true }));
      assertOwn(from, await field.inputValue());
      await field.fill(to);
      dates.set(to, dates.get(from)!);
      await page.getByRole("button", { name: "Save event", exact: true }).click();
      await next(page, page.getByRole("status").filter({ hasText: "Event saved." }));
      dates.delete(from);
    },
    async remove(title: string) {
      const page = await detailsOf(title);
      const reviewed = await follow(page, title, "Delete", page.locator(`[${wallHooks.reviewedEvent}]`).getByRole("heading"));
      assertOwn(title, (await reviewed.innerText()).trim());
      await page.getByRole("button", { name: "Delete event", exact: true }).click();
      await next(page, page.getByRole("status").filter({ hasText: "Event deleted." }));
      dates.delete(title);
    },
    async holds(title: string) { return (await entriesOf(title)).length > 0; },
  };
}

/**
 * The watcher, which reads the wall display's page from outside and never touches it, and judges what it read
 * (judgeWallDisplay): the live calendar, not the disconnected calendar snapshot, offering Add event, with the event
 * expected on the date it is on and without the one removed; under the idle picture or the dark, the calendar held
 * under it, whose Add event is there but inert, or the disconnected calendar page held there once the server is back.
 * A page that is being replaced as it is read is read again at the next look.
 */
function wallWatcher(wall: () => Page, dateOf: (title: string) => string | undefined): Watcher {
  return {
    async look(expected): Promise<Look> {
      const page = wall();
      try {
        const addEvent = page.locator("a.add-event").first();
        const usable = await addEvent.count() === 0 ? "none" as const
          : await addEvent.evaluate((element) => element.closest("[inert]") !== null) ? "held" as const
          : await addEvent.isVisible() ? "usable" as const : "none" as const;
        const date = dateOf(expected.shows);
        const shown = date ? dayCell(page, date).getByText(expected.shows, { exact: true }) : page.getByText(expected.shows, { exact: true });
        return judgeWallDisplay({
          ...await readCover(page),
          saysDisconnected: await page.getByRole("status").filter({ hasText: "Disconnected" }).first().isVisible(),
          addEvent: usable,
          path: new URL(page.url()).pathname,
          shows: await shown.count() > 0,
          stillShowsGone: expected.gone !== undefined && await page.getByText(expected.gone, { exact: true }).count() > 0,
        }, expected);
      } catch (error) {
        return { recovered: false, reason: `the wall display's page could not be read: ${error instanceof Error ? error.message.split("\n")[0] : error}` };
      }
    },
  };
}

export type SoakArguments = {
  address: string;
  certificateAuthority: string;
  adapter: InstallationAdapter;
  wallDisplay: WallDisplayBrowser;
  seed: number;
  hours: number;
  rehearsal: boolean;
  preventRecovery: boolean;
  log?: string;
  recoverWithin: number;
  /** The kiosk adapter, when the wall display is the kiosk session. */
  kiosk?: KioskAdapter;
  /** The kinds of interruption the run causes. */
  kinds: InterruptionKind[];
};

const soakFlags = ["--seed", "--hours", "--log", "--recover-within", "--kiosk", "--causes"];
const soakSwitches = ["--rehearsal", "--prevent-recovery", "--restart-client-machine"];

/**
 * Reads the run's arguments: its own, and the install check's for the address, the certificate authority, the adapter
 * and the wall display. The container adapter restarts the service as a server restart, and, with --restart engine,
 * the container engine as the server's machine restart. Nothing when it was not asked properly.
 */
export function readSoakArguments(args: readonly string[]): SoakArguments | undefined {
  const own = new Map<string, string | true>();
  const rest: string[] = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at];
    if (soakSwitches.includes(arg)) own.set(arg, true);
    else if (soakFlags.includes(arg)) {
      const value = args[at + 1];
      if (value === undefined || own.has(arg)) return undefined;
      own.set(arg, value);
      at += 1;
    } else rest.push(arg);
  }
  const number = (flag: string, fallback: number, pattern = /^\d+(\.\d+)?$/) => {
    const value = own.get(flag);
    if (value === undefined) return fallback;
    return typeof value === "string" && pattern.test(value) && Number(value) > 0 ? Number(value) : Number.NaN;
  };
  const rehearsal = own.has("--rehearsal");
  const preventRecovery = own.has("--prevent-recovery");
  if ((preventRecovery && !rehearsal) || (rehearsal && own.has("--hours"))) return undefined;
  const seed = number("--seed", soakSeed, /^\d{1,9}$/);
  const hours = number("--hours", 72);
  const recoverSeconds = number("--recover-within", (preventRecovery ? preventedRecoversWithin : rehearsal ? rehearsalRecoversWithin : recoveryWithin) / 1000);
  if ([seed, hours, recoverSeconds].some(Number.isNaN)) return undefined;
  const asked = readInstallCheckArguments(rest, { ownGroup: true });
  if (!asked) return undefined;
  let { adapter } = asked;
  const at = (flag: string) => rest[rest.indexOf(flag) + 1];
  if (at("--adapter") === "container") {
    adapter = containerAdapter(at("--compose-project"), rest.includes("--service") ? at("--service") : undefined, {
      docker: dockerRunner({ ownGroup: true }), restart: "service",
      restartEngine: rest.includes("--restart") && at("--restart") === "engine" ? () => restartDockerEngine({ ownGroup: true }) : undefined,
    });
  }
  let kiosk: KioskAdapter | undefined;
  const through = own.get("--kiosk");
  if (typeof through === "string") {
    const words = through.split(/\s+/).filter(Boolean);
    if (words.length === 0 || !rest.includes("--packaged-client")) return undefined;
    kiosk = kioskAdapter(words, at("--packaged-client"), { restartMachine: own.has("--restart-client-machine") });
  } else if (own.has("--restart-client-machine")) return undefined;
  const causable = causableKinds(adapter, kiosk);
  let kinds = causable;
  const causes = own.get("--causes");
  if (typeof causes === "string") {
    if (preventRecovery) return undefined;
    const named = causes.split(",").map((kind) => kind.trim());
    if (named.some((kind) => !causable.includes(kind as InterruptionKind)) || new Set(named).size !== named.length) return undefined;
    kinds = named as InterruptionKind[];
  }
  if (preventRecovery) kinds = [kiosk ? "blank and wake" : "short network loss"];
  const log = own.get("--log");
  return {
    address: asked.address, certificateAuthority: asked.certificateAuthority, adapter, wallDisplay: kiosk?.wallDisplay ?? asked.wallDisplay,
    seed, hours, rehearsal, preventRecovery, log: typeof log === "string" ? log : undefined, recoverWithin: recoverSeconds * 1000, kiosk, kinds,
  };
}

/**
 * The kinds the run's adapters can cause: those of the wall display's browser, those of the kiosk session when the
 * wall display is the kiosk, and those of the installation path.
 */
export function causableKinds(adapter: InstallationAdapter, kiosk?: KioskAdapter): InterruptionKind[] {
  const can: Record<InterruptionKind, boolean> = {
    "blank and wake": kiosk !== undefined,
    "client restart": true,
    "server restart": true,
    "short network loss": true,
    "long network loss": true,
    "client machine restart": kiosk?.machine !== undefined,
    "server machine restart": adapter.restartMachine !== undefined,
  };
  return interruptionKinds.filter((kind) => can[kind]);
}

/** The administrator's password was refused. */
class SignInRefused extends Error {}
/** How long after the run's end a server that does not answer is asked again to put back what the run changed in administration. */
const administersWithin = 90_000;

/** Runs the soak test as asked, writing its log as it goes. Resolves with the result, the log's last line. */
export async function soak(asked: SoakArguments, { write = console.log, signal }: { write?: (line: string) => void; signal?: AbortSignal } = {}): Promise<SoakResult> {
  const { address, certificateAuthority, adapter } = asked;
  const origin = new URL(address).origin;
  const log = (line: string) => {
    if (asked.log) appendFileSync(asked.log, line + "\n");
    write(line);
  };
  const header = (line: string) => log(`${new Date().toISOString()} +00:00:00 ${line}`);
  const health = await readHealth(origin, certificateAuthority);
  header(`soak test of ${origin}, version ${health.version}, build ${health.buildIdentity ?? "not reported"}, seed ${asked.seed}, ${asked.rehearsal ? "compressed rehearsal" : `${asked.hours} hours`}`);

  const directory = mkdtempSync(join(tmpdir(), "openskyframe-soak-"));
  const wall = watchedWallDisplay(asked.wallDisplay, directory, certificateAuthority, origin);
  let admin: BrowserContext | undefined;
  let editor: BrowserContext | undefined;
  /** Whether the household is the run's own to set up, which it is when the run claims it. */
  let claimedByTheRun = false;
  /** The wall displays to be unpaired when the run ends. */
  const pairedByTheRun: number[] = [];
  let password = process.env.OPENSKYFRAME_ADMINISTRATOR_PASSWORD || testAdministratorPassword;
  /** Household administration in a browser of the run's own, the administrator signed in, claiming a household that is not claimed yet. */
  async function administration() {
    admin ??= await launchTrustedFirefox(join(directory, "administrator"), certificateAuthority, outlivesStop);
    const page = await admin.newPage();
    await page.goto(origin + "/admin");
    const setup = page.getByLabel("Setup code");
    const signIn = page.getByRole("heading", { name: "Administrator sign-in" });
    const signedIn = page.getByRole("heading", { name: "Household administration" });
    await setup.or(signIn).or(signedIn).first().waitFor({ timeout: shownWithin });
    if (await setup.count()) {
      await setup.fill(await adapter.setupCode());
      await page.getByLabel("Administrator password").fill(testAdministratorPassword);
      await page.getByLabel("Household timezone").selectOption("UTC");
      await page.getByRole("button", { name: "Create administrator" }).click();
      await signIn.waitFor({ timeout: shownWithin });
      password = testAdministratorPassword;
      claimedByTheRun = true;
      header("claimed the household, with the install check's administrator password");
    }
    if (await signIn.count()) {
      await page.getByLabel("Administrator password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      const refused = page.getByRole("alert").filter({ visible: true });
      await signedIn.or(refused).first().waitFor({ timeout: shownWithin });
      if (await refused.count()) throw new SignInRefused(`the administrator's sign-in was refused: ${(await refused.first().innerText()).trim()}`);
    }
    return page;
  }
  const revokeButton = /^Revoke wall display (\d+)$/;
  /** The numbers of the paired wall displays, on a page asked for now and wholly loaded. */
  const pairedDisplays = async (page: Page) => {
    await page.goto(origin + "/admin");
    // Signed out, as after the server restarted, the page lists none, which says nothing of what is paired.
    if (!await page.getByRole("heading", { name: "Household administration" }).count()) throw new Error("Household administration did not open");
    return (await page.getByRole("button", { name: revokeButton }).evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") ?? "")))
      .map((name) => Number(name.match(revokeButton)?.[1]));
  };
  /** Does something in Household administration at the end, trying again while the server does not answer. */
  async function administerAtTheEnd(action: (page: Page) => Promise<void>) {
    const until = Date.now() + administersWithin;
    for (;;) {
      try {
        const page = await administration();
        await action(page);
        await page.close();
        return;
      } catch (error) {
        // A password that is refused is not tried again and again: the server would then keep the administrator out too.
        if (error instanceof SignInRefused || Date.now() >= until) throw error;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    }
  }
  const puttingBack: PuttingBack[] = [
    { what: "close the run's browsers", async does() { await Promise.all([closeWithin(editor), closeWithin(admin), wall.close()]); admin = undefined; } },
    {
      what: "unpair the wall displays the run paired",
      async does() {
        if (pairedByTheRun.length === 0) return;
        await administerAtTheEnd(async (page) => {
          for (const display of pairedByTheRun) {
            if (!(await pairedDisplays(page)).includes(display)) continue;
            await page.getByRole("button", { name: `Revoke wall display ${display}`, exact: true }).click();
            await page.waitForURL((url) => url.pathname === "/admin").catch(() => undefined);
          }
          const left = (await pairedDisplays(page)).filter((display) => pairedByTheRun.includes(display));
          if (left.length) throw new Error(`Household administration still lists wall display ${left.join(", ")}`);
        });
        return `unpaired the wall displays the run paired: ${pairedByTheRun.join(", ")}`;
      },
    },
    { what: "close the administrator's browser", does: () => closeWithin(admin) },
    { what: `remove the run's own files in ${directory}`, async does() { rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } },
  ];
  let putsBack = false;
  try {
    // The household: claimed by the run when it is not yet, the administrator signed in, wall editing allowed, and
    // the watched wall display and the household's own paired.
    const administrator = await administration();
    const wallEditing = administrator.getByRole("checkbox", { name: "Allow wall editing" });
    if (!await wallEditing.isChecked()) {
      if (!claimedByTheRun) {
        throw new Error('"Allow wall editing" is off in this household, and without it no wall display of the run can change its events. The run leaves the household\'s settings as they are: '
          + 'turn it on in Household administration, under "Native calendar", and start the run again, and turn it off after the run if it is to be off');
      }
      await wallEditing.check();
      await administrator.getByRole("button", { name: "Save calendar settings" }).click();
      await administrator.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
      header('turned "Allow wall editing" on in the household it claimed, where it stays on');
    }
    const pair = async (page: Page, packagedClient: boolean) => {
      if (packagedClient) {
        await page.getByLabel("Server address").fill(origin);
        await page.getByLabel("Certificate authority file").setInputFiles(certificateAuthority);
        await page.getByRole("button", { name: "Test and save" }).click();
      } else {
        await page.goto(origin + "/wall");
        await page.getByLabel("Server URL").fill(origin);
        await page.getByRole("button", { name: "Connect display" }).click();
      }
      const before = await pairedDisplays(administrator);
      const pairedSince = async () => (await pairedDisplays(administrator)).filter((display) => !before.includes(display));
      const named = (displays: number[]) => displays.length === 0 ? "no wall display was" : displays.length === 1 ? `wall display ${displays[0]} was` : `wall displays ${displays.join(" and ")} were`;
      const mayBeLeftPaired = (error: unknown) => header("a wall display of the run's own may have been left paired: the list of wall displays could not be read after its pairing "
        + `(${error instanceof Error ? error.message.split("\n")[0] : error}). Look for one the household does not know under "Wall displays" in Household administration, at ${origin}/admin, `
        + `${before.length ? `where the run found ${before.join(", ")}` : "where the run found none"} before`);
      let approved: "approved" | "kept" = "approved";
      try {
        // A kiosk used before keeps its display pairing in its own Firefox profile, and then shows no pairing code.
        if (packagedClient) approved = await approvePairingUnlessKept(administrator, page, { timeout: shownWithin });
        else await approveShownPairingCode(administrator, page, { timeout: shownWithin });
      } catch (error) {
        const displays = await pairedSince().catch(mayBeLeftPaired);
        if (displays?.length) header(`${named(displays)} paired while the run was pairing its own, which failed: the run cannot tell whose that is, and leaves it paired`);
        throw error;
      }
      if (approved === "kept") return approved;
      // The server gives each wall display a number of its own and never gives it again. The run's was not listed
      // before, and is listed now if it is still paired after the list was read; the only new one is then the run's.
      const displays = await pairedSince().catch((error) => {
        mayBeLeftPaired(error);
        throw error;
      });
      const stillPaired = await page.evaluate((path) => fetch(path).then(({ status }) => status === 200), wallPairingStatusPath).catch(() => false);
      if (displays.length === 1 && stillPaired) pairedByTheRun.push(displays[0]);
      else header(`${named(displays)} newly paired as the run paired its own: the run cannot tell which is its own, and leaves it paired`);
      return approved;
    };
    const wallPage = await wall.start();
    const watched = await pair(wallPage, asked.wallDisplay.packagedClient);
    if (asked.kiosk) {
      const { kiosk } = asked;
      if (watched === "approved") {
        // Once paired, the display goes dark by its own idle settings and not by the idle time of the setup screen (#366,
        // #405). They go with the run's display when it is unpaired. A page that is opened tells them to the client.
        const own = pairedByTheRun.at(-1);
        if (own === undefined) throw new Error("the run cannot tell which wall display is the kiosk, so it cannot have it go dark after 1 minute");
        await administrator.goto(origin + "/admin");
        await setWallIdleSettings(administrator, own, { whenIdle: "dark", darkAfterMinutes: 1 });
        await wallPage.reload();
        await until("the wall page telling the kiosk session that it goes dark after 1 minute", 120, async () => (await kiosk.idleSettings())?.darkAfterMinutes === 1 ? true : undefined);
      }
      // Only a blank and wake waits for the display to go dark.
      const minutes = await (watched === "kept" && asked.kinds.includes("blank and wake") ? darkTimeKept(kiosk.idleSettings)
        : kiosk.idleSettings().then((settings) => settings?.darkAfterMinutes ?? undefined));
      header(`the watched wall display ${minutes === undefined ? "has told the kiosk session of no time after which it goes dark" : `goes dark ${minutes} min after its last touch`}`
        + (watched === "kept" ? ", by the household's idle settings, which the run leaves as they are" : ", which the run set for its own wall display"));
    }
    editor = await launchTrustedFirefox(join(directory, "household"), certificateAuthority, outlivesStop);
    const editorPage = await editor.newPage();
    await pair(editorPage, false);
    header(watched === "kept" ? "the watched wall display kept the display pairing it had; paired the household's wall display"
      : "paired the watched wall display and the household's wall display");
    await closeWithin(admin);
    admin = undefined;

    const household = householdOnAWallDisplay(editorPage, origin);

    const { kinds, kiosk } = asked;
    if (asked.preventRecovery) {
      header(kiosk ? "the wall display is kept from recovering: its idle watcher is held, so the waking touch does not wake its display"
        : "the wall display is kept from recovering: its network does not come back after the short network loss");
    }
    const schedule = soakSchedule({ seed: asked.seed, kinds, ...(asked.rehearsal ? { eachKindOnce: true } : { hours: asked.hours }) });
    const causes: Causes = {
      "client restart": ({ during }) => wall.restart(during),
      "server restart": () => adapter.restart(),
      "short network loss": ({ lasts, during }) => wall.loseNetwork(lasts!, during, { comesBack: !asked.preventRecovery }),
      "long network loss": ({ lasts, during }) => wall.loseNetwork(lasts!, during, { isShown: true }),
      ...(adapter.restartMachine ? { "server machine restart": () => adapter.restartMachine!() } : {}),
      ...(kiosk ? { "blank and wake": kiosk.blankAndWake(() => wall.page, { keptFromWaking: asked.preventRecovery }) } : {}),
      ...(kiosk?.machine ? {
        "client machine restart": ({ during }) => wall.restart(async () => {
          await kiosk.machine!.reboot();
          await during();
          await kiosk.machine!.sessionBack();
        }),
      } satisfies Causes : {}),
    };
    const samplers: Sampler[] = [kiosk?.sampler ?? wall.sampler];
    if (adapter.usage) samplers.unshift({ name: "server", sample: () => adapter.usage!() });
    putsBack = true;
    return await runSoak({
      schedule, causes: Object.fromEntries(kinds.map((kind) => [kind, causes[kind]])), household,
      watcher: wallWatcher(() => wall.page, household.dateOf), samplers,
      health: () => readHealth(origin, certificateAuthority).then(() => ({ status: "working" }), (error: Error) => ({ status: error.message })),
      recoverWithin: asked.recoverWithin, lookEvery: 1_000, sampleEvery: asked.rehearsal ? 60_000 : 5 * 60_000, puttingBack, log, signal,
    });
  } catch (error) {
    // Once it starts, the run puts everything back itself, before it logs its result.
    if (!putsBack) {
      header(`verdict: ${couldNotRun(error)}; putting back what the run changed`);
      await putBack(puttingBack, header);
    }
    throw error;
  }
}

const usage = "Usage: npm run soak -- <address> --certificate-authority <file> "
  + "(--adapter container --compose-project <name> [--service <name>] [--restart engine] | --adapter service [--through <command>]) "
  + "[--packaged-client <launcher> [--kiosk <command> [--restart-client-machine]]] [--seed <number>] "
  + "[--hours <hours> | --rehearsal [--prevent-recovery]] [--log <file>] [--recover-within <seconds>] [--causes <kind>,<kind>...]. "
  + "The 72-hour run from seed 91 unless asked otherwise. With --kiosk the wall display is the kiosk session, reached through "
  + "<command>, such as \"ssh root@<wall display address>\", which the run also blanks and wakes. With --restart engine the server's "
  + "machine restart restarts the container engine on the machine the run is on, which must then be the server. "
  + "A claimed household is signed in to with the password in OPENSKYFRAME_ADMINISTRATOR_PASSWORD.";

/** Two signals this close, in milliseconds, are one stop: at Ctrl-C the terminal sends one, and npm passes on another. */
const sameStopWithin = 1_000;

/**
 * What the run does with each signal it is sent: the first stops it, and a later Ctrl-C or SIGTERM ends it at once. A
 * terminal that closes is never a second wish: SIGHUP may be sent by the terminal, the shell and the system in turn.
 */
export function stopOnSignals({ stop, endAtOnce, now = Date.now }: { stop(): void; endAtOnce(): void; now?: () => number }) {
  let stoppedAt: number | undefined;
  return (signal: "SIGINT" | "SIGTERM" | "SIGHUP") => {
    if (stoppedAt === undefined) {
      stoppedAt = now();
      stop();
    } else if (signal !== "SIGHUP" && now() - stoppedAt >= sameStopWithin) endAtOnce();
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const asked = readSoakArguments(process.argv.slice(2));
  if (!asked) {
    console.error(usage);
    process.exitCode = 2;
  } else {
    const controller = new AbortController();
    // A terminal that has closed, or a program the output goes to that has ended, takes no more lines. The run goes on
    // to its end without them: the log file still gets each.
    for (const stream of [process.stdout, process.stderr]) stream.on("error", () => undefined);
    const receive = stopOnSignals({
      stop() {
        controller.abort();
        console.error("Stopping: the interruption under way ends first, and then the run removes its events and puts back what else it changed. "
          + "Press Ctrl-C again to end it at once and leave them.");
      },
      endAtOnce() {
        const said = `${new Date().toISOString()} result: stopped early, at once: the household may still hold events and wall display pairings of the run`;
        if (asked.log) appendFileSync(asked.log, said + "\n");
        console.error(said);
        process.exit(1);
      },
    });
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => receive(signal));
    try {
      const result = await soak(asked, { signal: controller.signal });
      process.exitCode = result.passed ? 0 : 1;
    } catch (error) {
      const said = `${new Date().toISOString()} result: ${couldNotRun(error)}`;
      if (asked.log) appendFileSync(asked.log, said + "\n");
      console.error(said);
      process.exitCode = 1;
    }
  }
}
