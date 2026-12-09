// The install check: the one check of the core flows, run from outside against any running installation (spec #90).
// Given only the installation's address, its certificate authority file and an adapter for its installation path, it
// asks the installation's health check, makes sure certificate verification is in force, and then drives a real
// Firefox through the core flows. It is what makes every installation path equivalent. It claims the first
// administrator, so it is run against a new installation whose household is not claimed yet.
//
//   npm run install-check -- <address> --certificate-authority <file> --adapter container --compose-project <name>
//
// It exits 0 when every flow passed, 1 with a line naming the step that failed, and 2 when it was not asked properly.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { get, type RequestOptions } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { firefox, type BrowserContext, type Page } from "playwright-core";
import { launchTrustedFirefox, pairWall, replaceWithNewPage, signInTestAdministrator, testAdministratorPassword } from "./browser/support.ts";

/**
 * What the check needs from an installation path: the setup code, as whoever can read the server's own files is shown
 * it, and restarting, stopping and starting the server by that path's own means. Each resolves once the path's own
 * tool reports the action done.
 */
export interface InstallationAdapter {
  setupCode(): Promise<string>;
  restart(): Promise<void>;
  stop(): Promise<void>;
  start(): Promise<void>;
}

export interface InstallCheckOptions {
  /** The installation's HTTPS address, as a browser on the LAN opens it. */
  address: string;
  /** The certificate authority file the installation's server certificate verifies against. */
  certificateAuthority: string;
  adapter: InstallationAdapter;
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

/** The check failed at the step it names. */
export class InstallCheckFailure extends Error {
  readonly step: string;
  constructor(step: string, reason: string) {
    super(`The install check failed at "${step}": ${reason}`);
    this.step = step;
  }
}

async function step<T>(name: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof InstallCheckFailure) throw error;
    throw new InstallCheckFailure(name, error instanceof Error ? error.message.split("\n")[0] : String(error));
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

async function readHealth(origin: string, certificateAuthority: string) {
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
export async function runInstallCheck({ address, certificateAuthority, adapter, report = console.log }: InstallCheckOptions) {
  const origin = new URL(address).origin;
  const reported = await step(installationAnswersHealthCheck, () => readHealth(origin, certificateAuthority));
  report(`The installation answers its health check: version ${reported.version}, build ${reported.buildIdentity ?? "not reported"}.`);

  const directory = mkdtempSync(join(tmpdir(), "openskyframe-install-check-"));
  const contexts: BrowserContext[] = [];
  try {
    await step(certificateVerificationInForce, () => assertUntrustedClientsRefuse(origin, directory));
    report(`Passed: ${certificateVerificationInForce}.`);
    const [claim, signIn, connect, create, restart, stop, start, revoke] = installCheckFlows;
    const passed = (flow: string) => report(`Passed: ${flow}.`);

    let admin!: Page;
    let wall!: Page;
    await step(claim, async () => {
      for (const role of ["administrator", "wall-display"]) {
        contexts.push(await launchTrustedFirefox(join(directory, role), certificateAuthority));
      }
      admin = await contexts[0].newPage();
      wall = await contexts[1].newPage();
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

    await step(connect, () => pairWall(admin, wall, origin));
    passed(connect);

    const { date, month } = eventDay(new Date());
    const monthUrl = `${origin}/wall/calendar?month=${month}`;
    // Each on the wall display's page of the moment.
    const title = () => wall.getByText(eventTitle, { exact: true });
    const addEvent = () => wall.getByRole("link", { name: "Add event" });
    const disconnected = () => wall.getByText("Disconnected · Read-only", { exact: true });
    async function showsLiveCalendarWithEvent() {
      await wall.getByRole("status").filter({ hasText: "Disconnected" }).waitFor({ state: "hidden", timeout: shownWithin });
      await addEvent().waitFor({ timeout: shownWithin });
      await title().waitFor({ timeout: shownWithin });
    }

    await step(create, async () => {
      await admin.getByRole("checkbox", { name: "Allow wall editing" }).check();
      await admin.getByRole("button", { name: "Save calendar settings" }).click();
      await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
      // The live wall page is never navigated by the check itself (see replaceWithNewPage).
      wall = await replaceWithNewPage(wall, monthUrl);
      await addEvent().click();
      await wall.getByLabel("Title").fill(eventTitle);
      await wall.getByLabel("Start", { exact: true }).fill(`${date}T12:00`);
      await wall.getByLabel("End", { exact: true }).fill(`${date}T13:00`);
      await wall.getByRole("button", { name: "Save event" }).click();
      await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
      await title().waitFor();
    });
    passed(create);

    await step(restart, async () => {
      await adapter.restart();
      // The wall display's first answered request to the restarted server, and then what it shows.
      await wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/snapshot" && response.status() === 200,
        { timeout: shownWithin });
      await showsLiveCalendarWithEvent();
    });
    passed(restart);

    await step(stop, async () => {
      await adapter.stop();
      await disconnected().waitFor({ timeout: shownWithin });
      await title().waitFor();
      if (await addEvent().count() !== 0) throw new Error("the disconnected calendar snapshot offers to add an event");
    });
    passed(stop);

    await step(start, async () => {
      await adapter.start();
      await showsLiveCalendarWithEvent();
    });
    passed(start);

    await step(revoke, async () => {
      // The server was restarted, so the administrator signs in again.
      await admin.goto(origin + "/admin");
      await signInTestAdministrator(admin);
      await admin.getByRole("button", { name: /^Revoke wall display/ }).click();
      await wall.getByRole("heading", { name: "Connect this wall display" }).waitFor({ timeout: shownWithin });
      if (await title().count() !== 0) throw new Error("the wall display still shows the event after its display pairing was revoked");
    });
    passed(revoke);
  } finally {
    for (const context of contexts.reverse()) await context.close();
    rmSync(directory, { recursive: true, force: true });
  }
  return reported;
}

const runProgram = promisify(execFile);

/**
 * The container adapter: the Compose path's own means, Docker Compose, for the project and service given. It names the
 * project and no Compose file, so it runs from another machine too, with DOCKER_HOST naming the server's Docker.
 */
export function containerAdapter(project: string, service = "openskyframe"): InstallationAdapter {
  async function compose(args: string[], timeout: number) {
    const directory = mkdtempSync(join(tmpdir(), "openskyframe-install-check-compose-"));
    try {
      // Run in an empty directory, so Compose reads no Compose file or .env file that happens to be where the check runs.
      const { stdout } = await runProgram("docker", ["compose", "--project-name", project, ...args], { cwd: directory, timeout });
      return stdout;
    } catch (error) {
      const said = error && typeof error === "object" && "stderr" in error && typeof error.stderr === "string" ? error.stderr.trim() : "";
      throw new Error(`docker compose ${args.join(" ")} failed${said ? `: ${said.split("\n").at(-1)}` : ""}`);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  return {
    async setupCode() {
      return (await compose(["exec", "-T", service, "node", "src/command.ts", "setup-code"], 60_000)).trim();
    },
    async restart() { await compose(["restart", service], 120_000); },
    async stop() { await compose(["stop", service], 120_000); },
    async start() { await compose(["start", "--wait", "--wait-timeout", "90", service], 120_000); },
  };
}

const usage = "Usage: npm run install-check -- <address> --certificate-authority <file> --adapter container "
  + "--compose-project <name> [--service <name>], where <address> is the installation's HTTPS address. "
  + "Run it against a new installation: it claims the first administrator.";

/** Reads the command's arguments, or nothing when it was not asked properly. */
export function readInstallCheckArguments(args: readonly string[]) {
  const [address, ...rest] = args;
  if (!address || rest.length % 2 !== 0) return undefined;
  const flags = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 2) {
    const [flag, value] = [rest[index], rest[index + 1]];
    if (!["--certificate-authority", "--adapter", "--compose-project", "--service"].includes(flag) || flags.has(flag)) return undefined;
    flags.set(flag, value);
  }
  let url;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  const certificateAuthority = flags.get("--certificate-authority");
  const project = flags.get("--compose-project");
  if (url.protocol !== "https:" || !certificateAuthority || flags.get("--adapter") !== "container" || !project) return undefined;
  return { address: url.origin, certificateAuthority, adapter: containerAdapter(project, flags.get("--service")) };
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
