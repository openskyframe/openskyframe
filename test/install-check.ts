// The install check: the one check of the core flows, run from outside against any running installation (spec #90).
// Given only the installation's address, its certificate authority file and an adapter for its installation path, it
// asks the installation's health check, makes sure certificate verification is in force, and then drives a real
// Firefox through the core flows. It is what makes every installation path equivalent. It claims the first
// administrator, so it is run against a new installation whose household is not claimed yet.
//
//   npm run install-check -- <address> --certificate-authority <file> --adapter container --compose-project <name>
//   npm run install-check -- <address> --certificate-authority <file> --adapter service [--through <command>]
//     [--packaged-client <launcher>]
//
// With --packaged-client, the wall display is the packaged client, started by its launcher as the check starts a
// Firefox, headless: it is given the server's address and certificate authority on its own setup screen, and the
// check restarts it, once with the server stopped and once running.
//
// It exits 0 when every flow passed, 1 with a line naming the step that failed, and 2 when it was not asked properly.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { get, type RequestOptions } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { firefox, type BrowserContext, type BrowserContextOptions, type LaunchOptions, type Page } from "playwright-core";
import {
  approveShownPairingCode, launchTrustedFirefox, pairWall, replaceWithNewPage, signInTestAdministrator, testAdministratorPassword,
  type BrowserPreferences, type SignalHandling,
} from "./browser/support.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import { clientPages, clientPort } from "../src/client/setup-screen.ts";
import { runProgram, type CommandOptions } from "./run-program.ts";

/** Memory and storage in use, in bytes, as an installation path's own tools report them. */
export type Usage = { memory?: number; storage?: number };

/**
 * What the check needs from an installation path: the setup code, as whoever can read the server's own files is shown
 * it, and restarting, stopping and starting the server by that path's own means. Each resolves once the path's own
 * tool reports the action done. The soak test (soak.ts) also restarts the server's machine, where the path can, and
 * samples the server's memory and storage.
 */
export interface InstallationAdapter {
  setupCode(): Promise<string>;
  restart(): Promise<void>;
  stop(): Promise<void>;
  start(): Promise<void>;
  /** Restarts the machine the server runs on, and resolves once the server is up again by the path's own means. */
  restartMachine?(): Promise<void>;
  /** The server's memory, and the size of its data directory. */
  usage?(): Promise<Usage>;
}

/** The browser the wall display runs in, which the check starts and, for the packaged client, restarts. */
export interface WallDisplayBrowser {
  /**
   * Starts it, in the scratch directory given, trusting the certificate authority given; resolves with the page it shows.
   * `prepare` is given the browser before it opens that page.
   */
  start(directory: string, certificateAuthority: string, signals?: SignalHandling, prepare?: (context: BrowserContext) => Promise<unknown>):
    Promise<{ context: BrowserContext; page: Page }>;
  /** Whether it is the packaged client, which is given the server's address on its setup screen and is restarted. */
  packagedClient: boolean;
}

/** A Firefox of the check's own, trusting the installation's certificate authority, as any browser on the LAN is. */
export const firefoxWallDisplayWith = (preferences: BrowserPreferences): WallDisplayBrowser => ({
  packagedClient: false,
  async start(directory, certificateAuthority, signals, prepare) {
    const context = await launchTrustedFirefox(join(directory, "wall-display"), certificateAuthority, { ...preferences, ...signals });
    await prepare?.(context);
    return { context, page: await context.newPage() };
  },
});
export const firefoxWallDisplay = firefoxWallDisplayWith({});

/**
 * The packaged client, started by its launcher, headless unless told otherwise, as the check would start a Firefox over
 * WebDriver BiDi. The client runs on its own profile, and its start page opens what it opens on the wall: its setup screen until an
 * address is saved, then the saved server's wall page. The launcher must serve its pages on the default port.
 * `environment` gives, by the scratch directory, what the client's environment has besides this process's own.
 */
export function packagedClientWallDisplay(launcher: string, drawing: Pick<LaunchOptions & BrowserContextOptions, "headless" | "viewport"> = { headless: true },
  environment: (directory: string) => Record<string, string> = () => ({})): WallDisplayBrowser {
  let starts = 0;
  return {
    packagedClient: true,
    async start(directory, _certificateAuthority, signals, prepare) {
      starts += 1;
      // The launcher leaves out the profile given here: it is only where Playwright writes its own preferences.
      const context = await firefox.launchPersistentContext(join(directory, `packaged-client-${starts}`), {
        channel: "moz-firefox", executablePath: launcher, ...drawing, ignoreHTTPSErrors: false, ...signals,
        env: { ...process.env, ...environment(directory) },
      });
      await prepare?.(context);
      // Firefox does not report to the check the tab it opened from its command line, so the check opens the
      // client's start page itself, in the client's Firefox, as the launcher had Firefox do: the launcher's own page
      // decides whether that is the setup screen or the saved server's wall page.
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${clientPort}${clientPages.start}`, { timeout: shownWithin }).catch(() => undefined);
      return { context, page };
    },
  };
}

export interface InstallCheckOptions {
  /** The installation's HTTPS address, as a browser on the LAN opens it. */
  address: string;
  /** The certificate authority file the installation's server certificate verifies against. */
  certificateAuthority: string;
  adapter: InstallationAdapter;
  /** The wall display's browser: a Firefox of the check's own unless given. */
  wallDisplay?: WallDisplayBrowser;
  /** Where each passed step is reported. */
  report?: (line: string) => void;
}

/** The steps that come before the flows. */
export const installationAnswersHealthCheck = "the installation answers its health check";
export const certificateVerificationInForce = "certificate verification is in force";

/** The core flows, in the order the check drives them. */
export const installCheckFlows = [
  "claim the first administrator",
  "sign in",
  "connect a wall display and approve its display pairing",
  "create a native event and see it on the wall display",
  "restart the server and see the wall display return with the event",
  "stop the server and see the disconnected calendar snapshot",
  "start the server and see the wall display resume",
  "revoke the display pairing and see the wall display stop",
] as const;

/**
 * The flows the check adds when the wall display is the packaged client, each after the flow it follows. The packaged
 * client's setup screen hands the address over to the wall page (#305), so its revoke flow takes the place of the core
 * one: the wall display stops and shows a new pairing code, with no address entered, instead of the connect page.
 */
export const packagedClientFlows = {
  restartWhileStopped: "restart the packaged client while the server is stopped and see the disconnected calendar snapshot",
  restartWhileRunning: "restart the packaged client and see the current month without an address or a pairing code",
  revokeAfterHandover: "revoke the display pairing and see the wall display stop and show a new pairing code without an address entered",
} as const;

/** The flows the check drives with the wall display given, in order. */
export function installCheckFlowsFor(wallDisplay: Pick<WallDisplayBrowser, "packagedClient">): string[] {
  if (!wallDisplay.packagedClient) return [...installCheckFlows];
  const [claim, signIn, connect, create, restart, stop, start, revoke] = installCheckFlows;
  return [claim, signIn, connect, create, restart, stop, packagedClientFlows.restartWhileStopped, start,
    packagedClientFlows.restartWhileRunning, packagedClientFlows.revokeAfterHandover];
}

/** What ran against an installation failed at the step it names. */
export class StepFailure extends Error {
  readonly step: string;
  constructor(what: string, step: string, reason: string) {
    super(`${what} failed at "${step}": ${reason}`);
    this.step = step;
  }
}

/** The check failed at the step it names. */
export class InstallCheckFailure extends StepFailure {
  constructor(step: string, reason: string) { super("The install check", step, reason); }
}

/** How Playwright begins the message of a Firefox that did not launch. */
const launching = "browserType.launchPersistentContext: ";

/** Why a step failed, in one line: which of its waits it was too, which Playwright says in the log under its message. */
export function failureReason(error: unknown) {
  // Playwright writes its log in the colours of a terminal.
  const [reason, ...log] = stripVTControlCharacters(error instanceof Error ? error.message : String(error)).split("\n");
  // What a Firefox that did not launch wrote is no wait of the check's (firefoxOutput).
  const wait = reason.startsWith(launching) ? undefined : log.map((line) => /waiting for .*/.exec(line)?.[0]).find((line) => line !== undefined);
  return wait ? `${reason} (${wait})` : reason;
}

/** How many of the lines that a Firefox wrote before it failed to launch are reported, and how much of each. */
const reportedLines = 30;
const reportedLength = 300;

/**
 * What a Firefox that did not launch wrote, its last lines, each on a line of its own, and nothing for any other failure:
 * those can repeat the household's words. Playwright keeps them in the message, under its browser logs when Firefox
 * ended, or else in its call log, beside lines of its own. An address is cut before its query and its fragment, where a
 * code could be.
 */
export function firefoxOutput(error: unknown) {
  const message = stripVTControlCharacters(error instanceof Error ? error.message : "");
  if (!message.startsWith(launching)) return "";
  const [beforeCallLog, callLog = ""] = message.split("\nCall log:\n");
  const written = [...(beforeCallLog.includes("\nBrowser logs:\n") ? beforeCallLog : callLog)
    .matchAll(/^(?: {2}- )?\[pid=\d+\] ?(\[(?:out|err)\] .*|<process did exit: .*)$/gm)].map(([, line]) => line)
    .slice(-reportedLines)
    .map((line) => `  ${line.replace(/(\w+:\/\/[^\s?#]*)[?#]\S*/g, "$1").replace(/\p{Cc}/gu, "").slice(0, reportedLength)}`);
  return written.length > 0 ? `\nThe last of what Firefox wrote:\n${written.join("\n")}` : "\nFirefox wrote nothing.";
}

/** Runs a step, whose failure is one of the kind given. `seen` says, for its message, what there was to see as the step failed. */
export async function runStep<T>(Failure: new (step: string, reason: string) => StepFailure, name: string, action: () => Promise<T>, seen?: () => Promise<string>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw new Failure(name, [failureReason(error), ...seen ? [await seen()] : []].join(" ") + firefoxOutput(error));
  }
}

const step = <T>(name: string, action: () => Promise<T>, seen?: () => Promise<string>) => runStep(InstallCheckFailure, name, action, seen);

/** How long a page is given to say what it shows. One whose scripts have stopped never does. */
const describedWithin = 5_000;

/**
 * What a wall page shows and what it may be waiting for, in one line for a failure's message: its address, without the
 * values in it, which of the wall's pages it is, whether its content is hidden, and which locks are taken or waited for
 * by it and by the other pages of its browser. It repeats no words of the page, which may be the household's.
 */
export async function wallPageDescribed(page: Page): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`it did not answer within ${describedWithin / 1000} seconds`)), describedWithin);
  });
  const read = page.evaluate(async (hooks) => {
    const kinds: Record<string, string> = {
      "a live calendar view": hooks.pairedCalendar, "the disconnected calendar page": hooks.snapshotCalendar,
      "an event form": hooks.eventMutation, "an event's details": hooks.eventDetails, "a page without access": hooks.clearCalendarSnapshot,
    };
    const kind = Object.keys(kinds).find((each) => document.querySelector(`[${kinds[each]}]`)) ?? "a page without a calendar";
    const main = document.querySelector("main");
    const parameters = [...new URLSearchParams(location.search).keys()];
    // A lock of the page's own tells which client it is among those that the browser names.
    const own = "openskyframe.installCheck." + Math.random();
    const { held = [], pending = [] } = await navigator.locks.request(own, () => navigator.locks.query());
    const client = held.find(({ name }) => name === own)?.clientId;
    const of = (locks: LockInfo[]) => locks.filter(({ name }) => !name?.startsWith("openskyframe.installCheck."))
      .map(({ name, clientId }) => `${name} by ${clientId === client ? "this page" : `another page (${clientId?.slice(0, 8)})`}`);
    return {
      address: location.pathname + (parameters.length > 0 ? `?${parameters.join("&")}` : ""), kind,
      content: !document.body ? "no body yet" : !main ? "no main content" : main.hidden ? "its content hidden" : "its content shown",
      state: `${document.readyState}, ${document.visibilityState}`, held: of(held), pending: of(pending),
    };
  }, wallHooks);
  // Read too late, it is of no use to anyone, and nor is its failure.
  read.catch(() => undefined);
  try {
    const { address, kind, content, state, held, pending } = await Promise.race([read, tooLate]);
    const listed = (locks: string[]) => locks.join(", ") || "none";
    return `The wall display's page is ${address}: ${kind}, ${content} (${state}). Locks taken: ${listed(held)}. Locks waited for: ${listed(pending)}.`;
  } catch (error) {
    return `What the wall display's page shows could not be read: ${error instanceof Error ? error.message.split("\n")[0] : error}.`;
  } finally {
    clearTimeout(timer);
  }
}

/** How long the check waits for any one thing the wall display or the administrator's browser should show. */
const shownWithin = 90_000;

/** Codes with which Node reports a certificate that does not verify. */
const certificateErrorCodes = /CERT|SIGNATURE|ISSUER|SELF_SIGNED/;

function errorCode(error: unknown) {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function request(url: URL, options: RequestOptions) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const asked = get(url, { ...options, timeout: 10_000 }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      response.on("error", reject);
    });
    asked.on("timeout", () => asked.destroy(new Error("it did not answer within 10 seconds")));
    asked.on("error", reject);
  });
}

/** The installation's health reply, read over HTTPS that verifies the certificate against the authority given. */
export async function readHealth(origin: string, certificateAuthority: string) {
  let ca;
  try {
    ca = readFileSync(certificateAuthority);
  } catch {
    throw new Error(`the certificate authority file ${certificateAuthority} could not be read`);
  }
  let reply;
  try {
    reply = await request(new URL("/health", origin), { ca });
  } catch (error) {
    const code = errorCode(error);
    if (code && certificateErrorCodes.test(code)) {
      throw new Error(`the server's certificate does not verify against the certificate authority ${certificateAuthority} (${code})`);
    }
    throw new Error(`${origin} could not be asked for its health reply: ${code ?? (error instanceof Error ? error.message : error)}`);
  }
  let health: { status?: unknown; version?: unknown; buildIdentity?: unknown };
  try {
    health = JSON.parse(reply.body);
  } catch {
    throw new Error(`${origin}/health answered ${reply.status} with no health reply`);
  }
  if (reply.status !== 200 || health.status !== "working" || typeof health.version !== "string") {
    throw new Error(`the health reply is ${reply.status} ${reply.body.trim()}`);
  }
  return { version: health.version, buildIdentity: typeof health.buildIdentity === "string" ? health.buildIdentity : undefined };
}

/**
 * A client that has not been given the certificate authority must refuse the server's certificate. If it opens the
 * address, verification is turned off somewhere, and nothing the check then sees proves that a browser verifies it.
 */
async function assertUntrustedClientsRefuse(origin: string, directory: string) {
  const opened = await request(new URL("/health", origin), {}).then(() => true, (error) => {
    if (certificateErrorCodes.test(errorCode(error) ?? "")) return false;
    throw new Error(`${origin} could not be asked without the certificate authority: ${errorCode(error) ?? error}`);
  });
  if (opened) {
    throw new Error("a request that was not given the certificate authority was answered, so certificate verification is turned off");
  }
  const browser = await firefox.launchPersistentContext(join(directory, "untrusting-firefox"), { ignoreHTTPSErrors: false });
  try {
    const page = await browser.newPage();
    const loaded = await page.goto(origin + "/health").then(() => true, () => false);
    if (loaded) {
      throw new Error("a Firefox that does not trust the certificate authority opened the address, so certificate verification is turned off");
    }
  } finally {
    await browser.close();
  }
}

/** The month the check's event is in, and the event's date, in the household timezone the check chooses: UTC. */
function eventDay(now: Date) {
  const date = now.toISOString().slice(0, 10);
  return { date, month: date.slice(0, 7) };
}

const eventTitle = "Install check appointment";

/**
 * Runs the install check against the installation at `address`. Resolves with the version and build identity the
 * installation reported, once every flow has passed; rejects with an InstallCheckFailure naming the step that failed.
 */
export async function runInstallCheck({
  address, certificateAuthority, adapter, wallDisplay = firefoxWallDisplay, report = console.log,
}: InstallCheckOptions) {
  const origin = new URL(address).origin;
  const reported = await step(installationAnswersHealthCheck, () => readHealth(origin, certificateAuthority));
  report(`The installation answers its health check: version ${reported.version}, build ${reported.buildIdentity ?? "not reported"}.`);

  const directory = mkdtempSync(join(tmpdir(), "openskyframe-install-check-"));
  const contexts: BrowserContext[] = [];
  let wallContext: BrowserContext | undefined;
  try {
    await step(certificateVerificationInForce, () => assertUntrustedClientsRefuse(origin, directory));
    report(`Passed: ${certificateVerificationInForce}.`);
    const [claim, signIn, connect, create, restart, stop, start, revoke] = installCheckFlows;
    const passed = (flow: string) => report(`Passed: ${flow}.`);

    let admin!: Page;
    let wall!: Page;
    /** Whether the wall page was given the address by a `#connect=` handover rather than having it typed on it. */
    let handedOver = false;
    /** The pairing code the wall display showed when it was first connected, when the check read it. */
    let firstPairingCode: string | undefined;
    await step(claim, async () => {
      contexts.push(await launchTrustedFirefox(join(directory, "administrator"), certificateAuthority));
      admin = await contexts[0].newPage();
      ({ context: wallContext, page: wall } = await wallDisplay.start(directory, certificateAuthority));
      const setupCode = await adapter.setupCode();
      await admin.goto(origin + "/setup");
      await admin.getByLabel("Setup code").fill(setupCode);
      await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
      await admin.getByLabel("Household timezone").selectOption("UTC");
      await admin.getByRole("button", { name: "Create administrator" }).click();
      const signInPage = admin.getByRole("heading", { name: "Administrator sign-in" });
      const refusal = admin.getByRole("alert");
      await signInPage.or(refusal).first().waitFor({ timeout: shownWithin });
      if (await refusal.count() !== 0) throw new Error(`the setup page said: ${(await refusal.first().innerText()).trim()}`);
    });
    passed(claim);

    await step(signIn, () => signInTestAdministrator(admin));
    passed(signIn);

    /** A step on the wall display, whose failure says what the wall display's page of the moment shows. */
    const wallStep = (name: string, action: () => Promise<void>) => step(name, action, () => wallPageDescribed(wall));
    await wallStep(connect, async () => {
      if (!wallDisplay.packagedClient) return pairWall(admin, wall, origin);
      // The packaged client's setup screen: the address and the certificate authority file, tested and saved, and
      // then the wall page, which shows the pairing code without asking for the address again (#305).
      await wall.getByLabel("Server address").fill(origin);
      await wall.getByLabel("Certificate authority file").setInputFiles(certificateAuthority);
      await wall.getByRole("button", { name: "Test and save" }).click();
      handedOver = true;
      await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor({ timeout: shownWithin });
      firstPairingCode = (await wall.locator("code").innerText()).trim();
      await approveShownPairingCode(admin, wall, { timeout: shownWithin });
    });
    passed(connect);

    const { date, month } = eventDay(new Date());
    const monthUrl = `${origin}/wall/calendar?month=${month}`;
    // Each on the wall display's page of the moment. The event is found as the browser tests find it: in its date's
    // cell of the month calendar, as the wall page's widgets may name it too.
    const title = () => wall.getByRole("cell").filter({ has: wall.locator(`time.day-number[datetime="${date}"]`) })
      .getByText(eventTitle, { exact: true });
    const addEvent = () => wall.getByRole("link", { name: "Add event", exact: true });
    const disconnected = () => wall.getByText("Disconnected · Calendar read-only", { exact: true });
    /** Ends the packaged client's process and starts it again: what the wall display shows is then its own doing. */
    async function restartPackagedClient() {
      await wallContext?.close();
      wallContext = undefined;
      ({ context: wallContext, page: wall } = await wallDisplay.start(directory, certificateAuthority));
    }
    async function showsLiveCalendarWithEvent() {
      await wall.getByRole("status").filter({ hasText: "Disconnected" }).waitFor({ state: "hidden", timeout: shownWithin });
      await addEvent().waitFor({ timeout: shownWithin });
      await title().waitFor({ timeout: shownWithin });
    }

    await wallStep(create, async () => {
      await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
      await admin.getByRole("button", { name: "Save calendar settings" }).click();
      await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
      // The live wall page is never navigated by the check itself (see replaceWithNewPage).
      wall = await replaceWithNewPage(wall, monthUrl);
      await addEvent().click();
      await wall.getByLabel("Title", { exact: true }).fill(eventTitle);
      await wall.getByLabel("Start", { exact: true }).fill(`${date}T12:00`);
      await wall.getByLabel("End", { exact: true }).fill(`${date}T13:00`);
      await wall.getByRole("button", { name: "Save event", exact: true }).click();
      await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
      await title().waitFor();
    });
    passed(create);

    await wallStep(restart, async () => {
      await adapter.restart();
      // The wall display's first answered request to the restarted server, and then what it shows.
      await wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/snapshot" && response.status() === 200,
        { timeout: shownWithin });
      await showsLiveCalendarWithEvent();
    });
    passed(restart);

    await wallStep(stop, async () => {
      await adapter.stop();
      await disconnected().waitFor({ timeout: shownWithin });
      await title().waitFor();
      if (await addEvent().count() !== 0) throw new Error("the disconnected calendar snapshot offers to add an event");
    });
    passed(stop);

    if (wallDisplay.packagedClient) {
      await wallStep(packagedClientFlows.restartWhileStopped, async () => {
        await restartPackagedClient();
        await disconnected().waitFor({ timeout: shownWithin });
        await title().waitFor();
      });
      passed(packagedClientFlows.restartWhileStopped);
    }

    await wallStep(start, async () => {
      await adapter.start();
      await showsLiveCalendarWithEvent();
    });
    passed(start);

    if (wallDisplay.packagedClient) {
      await wallStep(packagedClientFlows.restartWhileRunning, async () => {
        await restartPackagedClient();
        const currentMonth = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
        await wall.getByRole("heading", { name: currentMonth, exact: true }).waitFor({ timeout: shownWithin });
        await showsLiveCalendarWithEvent();
        for (const asked of [wall.getByLabel("Server address"), wall.getByLabel("Server URL"), wall.getByRole("heading", { name: "Pair this wall display" })]) {
          if (await asked.count() !== 0) throw new Error("the restarted packaged client asked for an address or showed a pairing code");
        }
      });
      passed(packagedClientFlows.restartWhileRunning);
    }

    // With the address handed over, the wall page remembers it for the browser session and asks for a new pairing code
    // by itself (#305); a wall page that was given the address by typing it returns to the connect page.
    const revokeFlow = handedOver ? packagedClientFlows.revokeAfterHandover : revoke;
    await wallStep(revokeFlow, async () => {
      // The server was restarted, so the administrator signs in again.
      await admin.goto(origin + "/admin");
      await signInTestAdministrator(admin);
      await admin.getByRole("button", { name: /^Revoke wall display/ }).click();
      if (!handedOver) {
        await wall.getByRole("heading", { name: "Connect this wall display" }).waitFor({ timeout: shownWithin });
      } else {
        await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor({ timeout: shownWithin });
        const newPairingCode = (await wall.locator("code").innerText()).trim();
        if (!newPairingCode || newPairingCode === firstPairingCode) {
          throw new Error(`the wall display shows the pairing code it was first approved with, ${newPairingCode}, not a new one`);
        }
        for (const asked of [wall.getByLabel("Server address"), wall.getByLabel("Server URL")]) {
          if (await asked.count() !== 0) throw new Error("the wall display asks for an address again after its display pairing was revoked");
        }
      }
      if (await wall.getByText(eventTitle, { exact: true }).count() !== 0) {
        throw new Error("the wall display still shows the event after its display pairing was revoked");
      }
      if (await wall.locator("[data-paired-calendar]").count() !== 0) {
        throw new Error("the wall display still shows the calendar after its display pairing was revoked");
      }
    });
    passed(revokeFlow);
  } finally {
    await wallContext?.close();
    for (const context of contexts.reverse()) await context.close();
    rmSync(directory, { recursive: true, force: true });
  }
  return reported;
}

/** Runs `docker` with the arguments given, within the time given in milliseconds, and resolves with what it printed. */
export type DockerRunner = (args: string[], timeout: number, options?: CommandOptions) => Promise<string>;

/** Runs `docker`, in a process group of its own when told to (runProgram). */
export const dockerRunner = ({ ownGroup = false } = {}): DockerRunner => async (args, timeout, options) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-install-check-docker-"));
  const remove = () => rmSync(directory, { recursive: true, force: true });
  // Also when this process ends first: docker has looked for its files by then, or fails before it does anything.
  process.once("exit", remove);
  try {
    // Run in an empty directory, so Compose reads no Compose file or .env file that happens to be where the check runs.
    return await runProgram("docker", args, { cwd: directory, timeout, ownGroup, ...options });
  } finally {
    process.off("exit", remove);
    remove();
  }
};

/** Restarts the Docker engine of this machine through its service manager, as a reboot would stop and start it. */
export async function restartDockerEngine({ ownGroup = false, run = runProgram }: { ownGroup?: boolean; run?: typeof runProgram } = {}) {
  await run("sudo", ["--non-interactive", "systemctl", "restart", "docker.service"], { timeout: 180_000, ownGroup, outlives: true });
}

/** How long the container adapter waits for a started server's container to report itself healthy. */
const healthyWithin = 90_000;

/** Bytes, from a size as Docker writes it, such as 52.5MiB. */
function dockerBytes(size: string) {
  const [, number, unit = "B"] = size.trim().match(/^([\d.]+)\s*([KMGT]i?B|B)?$/i) ?? [];
  const powers: Record<string, number> = { b: 0, kib: 1, kb: 1, mib: 2, mb: 2, gib: 3, gb: 3, tib: 4, tb: 4 };
  const power = powers[unit.toLowerCase()];
  if (number === undefined || power === undefined) throw new Error(`Docker reported a size that could not be read: ${size}`);
  return Number(number) * (unit.toLowerCase().includes("i") || unit.length === 1 ? 1024 : 1000) ** power;
}

/** Bytes, from what du -sk prints: kibibytes, then the path. */
const duBytes = (printed: string) => {
  const kibibytes = Number(printed.trim().match(/^\d+/)?.[0] ?? Number.NaN);
  if (!Number.isFinite(kibibytes)) throw new Error(`du printed a size that could not be read: ${printed.trim()}`);
  return kibibytes * 1024;
};

/**
 * The container adapter: the Compose path's own means, Docker Compose, for the project and service given. It names the
 * project and no Compose file, so it runs from another machine too, with DOCKER_HOST naming the server's Docker. It
 * uses only commands and flags that the Compose releases on hosted CI runners have: `start` there has no `--wait`, and
 * `up --wait` needs the Compose file, so after `start` it reads the container's health from Docker itself.
 */
export function containerAdapter(project: string, service = "openskyframe", {
  docker = dockerRunner(),
  pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)),
  restartEngine,
  restart: restarts = restartEngine ? "engine" : "service",
}: {
  docker?: DockerRunner;
  pause?: (milliseconds: number) => Promise<void>;
  /**
   * Restarts the container engine itself. Given, the adapter's restart restarts the engine instead of the service,
   * and the server must come back by its restart policy alone, as it does when the machine boots.
   */
  restartEngine?: () => Promise<void>;
  /**
   * What the adapter's restart restarts when it is given restartEngine: the engine, as the install check asks, or the
   * service, as the soak test asks, which restarts the engine as the server's machine restart.
   */
  restart?: "service" | "engine";
} = {}): InstallationAdapter {
  const compose = (args: string[], timeout: number, options?: CommandOptions) => docker(["compose", "--project-name", project, ...args], timeout, options);
  async function healthOfService() {
    const containers = await containersOfService();
    // A container without a health check is as ready as Compose's own --wait takes it to be once it is running.
    return (await docker(["inspect", "--format", "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}",
      ...containers], 30_000)).split("\n").filter(Boolean);
  }
  async function containersOfService() {
    const containers = (await docker(["ps", "--all", "--quiet", "--filter", `label=com.docker.compose.project=${project}`,
      "--filter", `label=com.docker.compose.service=${service}`], 30_000)).split("\n").filter(Boolean);
    if (containers.length === 0) throw new Error(`Docker has no container for service ${service} of Compose project ${project}`);
    return containers;
  }
  async function restartTheEngine() {
    await restartEngine!();
    await healthyAgain("after the container engine restarted");
  }
  /** Resolves once the service's container reports itself healthy, reading Docker's own health status once a second. */
  async function healthyAgain(after: string) {
    const deadline = Date.now() + healthyWithin;
    for (;;) {
      const health = await healthOfService();
      if (health.every((status) => status === "healthy" || status === "running")) return;
      if (health.some((status) => status === "unhealthy" || status === "exited" || status === "dead")) {
        throw new Error(`service ${service} of Compose project ${project} is ${health.join(", ")} ${after}`);
      }
      if (Date.now() >= deadline) {
        throw new Error(`service ${service} of Compose project ${project} is still ${health.join(", ")} ${healthyWithin / 1000} seconds ${after}`);
      }
      await pause(1_000);
    }
  }
  return {
    async setupCode() {
      return (await compose(["exec", "-T", service, "node", "src/command.ts", "setup-code"], 60_000)).trim();
    },
    async restart() {
      if (!restartEngine || restarts === "service") {
        await compose(["restart", service], 120_000, { outlives: true });
        return;
      }
      await restartTheEngine();
    },
    async stop() { await compose(["stop", service], 120_000, { outlives: true }); },
    async start() {
      await compose(["start", service], 120_000, { outlives: true });
      await healthyAgain("after starting");
    },
    // The container engine restarted, as a reboot stops and starts it: the server comes back by its restart policy alone.
    ...(restartEngine ? { restartMachine: restartTheEngine } : {}),
    async usage() {
      const [container] = await containersOfService();
      const memory = dockerBytes((await docker(["stats", "--no-stream", "--format", "{{.MemUsage}}", container], 30_000)).split("/")[0]);
      const storage = duBytes(await compose(["exec", "-T", service, "sh", "-c", 'du -sk "$OPENSKYFRAME_DATA_DIR"'], 60_000));
      return { memory, storage };
    },
  };
}

/** Runs a program with the arguments given, within the time given in milliseconds, and resolves with what it printed. */
export type ProgramRunner = (program: string, args: string[], timeout: number, options?: CommandOptions) => Promise<string>;

/** The time, and waiting for some of it to pass: replaced in a test, which then reaches a limit without waiting for it. */
export type Clock = { now(): number; pause(milliseconds: number): Promise<void> };
export const realClock: Clock = { now: () => Date.now(), pause: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)) };

/** Where a machine's kernel gives the id of the boot it runs, a UUID that is new at every boot. */
export const bootIdFile = "/proc/sys/kernel/random/boot_id";

/** The boot id a machine printed. Anything else, such as a login message, tells no two boots apart, and fails. */
export function bootIdOf(machine: string, printed: string) {
  const id = printed.trim();
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw new Error(`${machine} gave no boot id: it said ${JSON.stringify(id.slice(0, 80))}`);
  return id;
}

/** The native server package's service unit. */
const serviceUnit = "openskyframe.service";
/** How long a machine asked to reboot is given to go down, and then to have the server's unit active again. */
const machineGoesDownWithin = 20_000;
const machineUpWithin = 10 * 60_000;

/**
 * The service adapter: the native server package's own means, systemd and the package's `openskyframe` command, which
 * runs the setup-code command as the service account. Each is run through the command given to reach the server, such
 * as `ssh root@<address>` or `docker exec <container>`, or on this machine when none is given. Starting the unit
 * resolves only once its own health check after start passes, so the adapter waits for nothing more.
 */
export function serviceAdapter(through: readonly string[], {
  run = (program, args, timeout, options) => runProgram(program, args, { timeout, ...options }), clock = realClock,
}: { run?: ProgramRunner; clock?: Clock } = {}): InstallationAdapter {
  const onServer = (args: string[], timeout: number, options?: CommandOptions) => {
    const [program, ...rest] = [...through, ...args];
    return run(program, rest, timeout, options);
  };
  /** The boot the server's machine runs: the kernel's boot id, new at every boot. */
  const bootOfMachine = async () => bootIdOf("the server's machine", await onServer(["cat", bootIdFile], 30_000));
  /**
   * Restarts the server's machine, and resolves once it runs another boot than before with the server's unit active,
   * within ten minutes. The command that asks for the reboot may fail as the machine goes down, as it does when the
   * reboot is refused: only another boot id tells that the machine restarted, as the unit is active in the old boot too.
   */
  async function restartMachine() {
    const minutes = machineUpWithin / 60_000;
    const saidBy = (error: unknown) => error instanceof Error ? error.message : String(error);
    const bootBefore = await bootOfMachine();
    let commandFailed = "";
    await onServer(["systemctl", "reboot"], 60_000, { outlives: true }).catch((error) => { commandFailed = ` (${saidBy(error)})`; });
    await clock.pause(machineGoesDownWithin);
    const deadline = clock.now() + machineUpWithin;
    const notActive = `${serviceUnit} was not active ${minutes} minutes after the server's machine was asked to restart`;
    for (;;) {
      let missing: string;
      let boot: string | undefined;
      let unread = "";
      try {
        boot = await bootOfMachine();
      } catch (error) {
        unread = saidBy(error);
      }
      if (boot === undefined) {
        missing = `${notActive}: the machine could not be reached (${unread})`;
      } else if (boot === bootBefore) {
        missing = `the server's machine did not restart within ${minutes} minutes of being asked to: it still runs the boot it ran before${commandFailed}`;
      } else {
        try {
          const state = (await onServer(["systemctl", "is-active", serviceUnit], 30_000)).trim();
          if (state === "active") return;
          missing = `${notActive}: its state was "${state}"`;
        } catch (error) {
          missing = `${notActive}: ${saidBy(error)}`;
        }
      }
      if (clock.now() >= deadline) throw new Error(missing);
      await clock.pause(5_000);
    }
  }
  return {
    async setupCode() {
      return (await onServer(["openskyframe", "setup-code"], 60_000)).trim();
    },
    async restart() { await onServer(["systemctl", "restart", serviceUnit], 180_000, { outlives: true }); },
    async stop() { await onServer(["systemctl", "stop", serviceUnit], 120_000, { outlives: true }); },
    async start() { await onServer(["systemctl", "start", serviceUnit], 180_000, { outlives: true }); },
    // Only a machine reached through a command can be restarted: never the one the check runs on.
    ...(through.length ? { restartMachine } : {}),
    async usage() {
      const memory = Number((await onServer(["systemctl", "show", serviceUnit, "--property", "MemoryCurrent", "--value"], 30_000)).trim());
      const storage = duBytes(await onServer(["du", "-sk", "/var/lib/openskyframe"], 60_000));
      return { memory: Number.isFinite(memory) ? memory : undefined, storage };
    },
  };
}

const usage = "Usage: npm run install-check -- <address> --certificate-authority <file> "
  + "(--adapter container --compose-project <name> [--service <name>] [--restart service | engine] | --adapter service [--through <command>]), "
  + "where <address> is the installation's HTTPS address and <command> reaches the server's shell, such as \"ssh root@192.168.50.20\". "
  + "With --restart engine, the restart step restarts the container engine (sudo systemctl restart docker.service) "
  + "on the machine the check runs on, which must then be the server. "
  + "With --packaged-client, <launcher> starts the packaged client, which is then the wall display. "
  + "Run it against a new installation: it claims the first administrator.";

/** The flags each adapter is asked for with. */
const adapterFlags: Record<string, readonly string[]> = {
  container: ["--compose-project", "--service", "--restart"],
  service: ["--through"],
};

/**
 * Reads the command's arguments, or nothing when it was not asked properly. With `ownGroup`, as the soak test asks, the
 * adapter's commands run outside the terminal's process group (runProgram).
 */
export function readInstallCheckArguments(args: readonly string[], { ownGroup = false } = {}) {
  const [address, ...rest] = args;
  if (!address || rest.length % 2 !== 0) return undefined;
  const flags = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 2) {
    const [flag, value] = [rest[index], rest[index + 1]];
    if (flags.has(flag)) return undefined;
    flags.set(flag, value);
  }
  let url;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  const certificateAuthority = flags.get("--certificate-authority");
  const adapterName = flags.get("--adapter") ?? "";
  const allowed = Object.hasOwn(adapterFlags, adapterName) ? adapterFlags[adapterName] : undefined;
  if (url.protocol !== "https:" || !certificateAuthority || !allowed) return undefined;
  const anyAdapter = ["--certificate-authority", "--adapter", "--packaged-client"];
  if ([...flags.keys()].some((flag) => !anyAdapter.includes(flag) && !allowed.includes(flag))) return undefined;
  let adapter;
  if (adapterName === "container") {
    const project = flags.get("--compose-project");
    if (!project) return undefined;
    const restart = flags.get("--restart") ?? "service";
    if (restart !== "service" && restart !== "engine") return undefined;
    const restartEngine = restart === "engine" ? () => restartDockerEngine({ ownGroup }) : undefined;
    adapter = containerAdapter(project, flags.get("--service"), { docker: dockerRunner({ ownGroup }), restartEngine });
  } else {
    const through = flags.get("--through")?.split(/\s+/).filter(Boolean) ?? [];
    if (flags.has("--through") && through.length === 0) return undefined;
    adapter = serviceAdapter(through, { run: (program, programArgs, timeout, options) => runProgram(program, programArgs, { timeout, ownGroup, ...options }) });
  }
  const launcher = flags.get("--packaged-client");
  return {
    address: url.origin, certificateAuthority, adapter,
    wallDisplay: launcher ? packagedClientWallDisplay(launcher) : firefoxWallDisplay,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const asked = readInstallCheckArguments(process.argv.slice(2));
  if (!asked) {
    console.error(usage);
    process.exitCode = 2;
  } else {
    try {
      await runInstallCheck(asked);
      console.log("The install check passed.");
    } catch (error) {
      console.error(error instanceof InstallCheckFailure ? error.message : `The install check could not run: ${error}`);
      process.exitCode = 1;
    }
  }
}
