// The packaged client's launcher (ADR-0017): it prepares the client's own Firefox profile and opens the saved server's
// wall page full-screen in the distribution's Firefox ESR, or the setup screen when no address is saved yet or the
// setup screen is asked for.
//
//   openskyframe-client           opens the wall display, or the setup screen on first launch
//   openskyframe-client --setup   opens the setup screen, to change the server address; the next launch uses it
//
// A launch also opens the setup screen once when a setup request was left in the client's configuration, as
// openskyframe-client-kiosk-setup leaves one for the kiosk account, whose client the kiosk session starts.
//
// In the kiosk session, which sets OPENSKYFRAME_CLIENT_KIOSK_SESSION, Firefox keeps its --kiosk lockdown inside its window,
// which labwc maximizes, rather than asking labwc for the full-screen state, behind which labwc would keep the on-screen keyboard.
//
// Firefox opens the client's own start page, which sends it on to the saved server's wall page. Any other option
// starting with "-" is passed to Firefox, such as --headless. A --profile option and its value are
// left out: the client always runs on its own profile. The install check starts the client the way it starts a
// Firefox, and the client then behaves as it does on the wall.
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { applicationVersion } from "../application-version.ts";
import { reportCrashes } from "../error-name.ts";
import { nodeVersionRefusal } from "../node-runtime.ts";
import { clientDirectories, readClientConfiguration, savedCertificateAuthority, takeSetupRequest } from "./client-configuration.ts";
import { certutil, prepareClientProfile, trustCertificateAuthority, type CertificateTool } from "./client-profile.ts";
import { firefoxWatch, looksEvery } from "./firefox-watch.ts";
import { idleLinkOf, machineUptime, silentRestarts } from "./idle-session.ts";
import type { IdleLinkAdapters } from "./idle-link.ts";
import { clientPages, clientPort, startSetupScreen } from "./setup-screen.ts";

export const clientUsage = [
  "Usage: openskyframe-client [--setup] [Firefox option...]",
  "Opens this wall display full-screen at the saved server address, or the setup screen on first launch.",
  "  --setup   open the setup screen to change the server address; the next launch uses the address saved there.",
  "Close the wall display before opening the setup screen.",
  `The client serves its own pages on 127.0.0.1:${clientPort}.`,
].join("\n");

/** The distribution's Firefox ESR, which the client launches and does not ship. */
export const firefoxProgram = "firefox-esr";

/** Starts Firefox with the arguments given and resolves with its exit status once it has exited. It is ended when `hangs` is aborted. */
export type FirefoxStarter = (args: string[], hangs?: AbortSignal) => Promise<number>;

/** `longestEnd` is how long a Firefox that hangs is given to end once it is asked to. */
export const startFirefox = (args: string[], hangs?: AbortSignal, longestEnd = 15_000) => new Promise<number>((resolve, reject) => {
  const firefox = spawn(firefoxProgram, args, { stdio: "inherit" });
  const forward = (signal: NodeJS.Signals) => () => { firefox.kill(signal); };
  const forwarded = (["SIGTERM", "SIGINT", "SIGHUP"] as const).map((signal) => [signal, forward(signal)] as const);
  for (const [signal, handler] of forwarded) process.on(signal, handler);
  // Asked first, so that it saves its profile, which holds the display pairing.
  let killing: ReturnType<typeof setTimeout> | undefined;
  hangs?.addEventListener("abort", () => {
    firefox.kill("SIGTERM");
    killing = setTimeout(() => { firefox.kill("SIGKILL"); }, longestEnd);
  });
  firefox.on("error", reject);
  firefox.on("exit", (code, signal) => {
    clearTimeout(killing);
    for (const [name, handler] of forwarded) process.off(name, handler);
    resolve(code ?? (signal ? 128 : 1));
  });
});

/** What the launcher was asked, or nothing when it was not asked properly. */
export function readClientArguments(args: readonly string[]) {
  let setup = false;
  let help = false;
  const firefox: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg === "--setup") setup = true;
    else if (arg === "--help") help = true;
    else if (arg === "--profile" || arg === "-profile") index += 1;
    else if (arg.startsWith("-")) firefox.push(arg);
    else return undefined;
  }
  return { setup, help, firefox };
}

export interface ClientOptions {
  environment?: Readonly<Record<string, string | undefined>>;
  firefox?: FirefoxStarter;
  certificateTool?: CertificateTool;
  nodeVersion?: string;
  report?: (line: string) => void;
  /** Runs the kiosk session's display-power, and the clock by which its Firefox is watched. */
  displayPower?: IdleLinkAdapters["displayPower"];
  clock?: { now(): number; every(milliseconds: number, does: () => void): () => void };
}

const watchClock = {
  now: machineUptime,
  every(milliseconds: number, does: () => void) {
    const timer = setInterval(does, milliseconds);
    return () => { clearInterval(timer); };
  },
};

/** Runs the launcher with its arguments. Resolves with the exit status: Firefox's own once it has exited. */
export async function runClient(args: readonly string[], {
  environment = process.env, firefox = startFirefox, certificateTool = certutil, nodeVersion, report = console.error, displayPower, clock = watchClock,
}: ClientOptions = {}) {
  const refused = nodeVersionRefusal(nodeVersion);
  if (refused) {
    report(refused);
    return 1;
  }
  const asked = readClientArguments(args);
  if (!asked || asked.help) {
    report(clientUsage);
    return asked ? 0 : 2;
  }
  const { configuration, profile } = clientDirectories(environment);
  await prepareClientProfile(profile, certificateTool, { kioskSession: environment.OPENSKYFRAME_CLIENT_KIOSK_SESSION === "1" });
  const certificateAuthority = savedCertificateAuthority(configuration);
  if (certificateAuthority) await trustCertificateAuthority(profile, certificateAuthority, certificateTool);
  const firefoxArgs = (page: string) => ["--kiosk", "--profile", profile, ...asked.firefox, page];

  // The port is fixed, as the wall pages' policy names it (#405). Only a test's client is given another, to run beside others.
  const port = environment.OPENSKYFRAME_CLIENT_PORT === undefined ? clientPort : Number(environment.OPENSKYFRAME_CLIENT_PORT);
  // Only the kiosk session starts a client again that ends.
  const runtime = environment.OPENSKYFRAME_CLIENT_KIOSK_SESSION === "1" ? environment.XDG_RUNTIME_DIR : undefined;
  const restarts = runtime ? silentRestarts(runtime) : undefined;
  const watch = restarts && firefoxWatch({ now: clock.now, restarts, report: (line) => report(`openskyframe-client: ${line}`) });
  let pages;
  try {
    pages = await startSetupScreen({ configuration, profile, certificateTool, port, idle: { ...idleLinkOf(environment, displayPower), firefox: watch } });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) throw error;
    report(`The OpenSkyframe client is running already, or another program uses port ${port} of 127.0.0.1.`);
    return 1;
  }
  const hangs = new AbortController();
  const stopLooking = watch && clock.every(looksEvery, () => { if (watch.look()) hangs.abort(); });
  try {
    // A request is used only by a launch that opens Firefox: not by one that found the client running already.
    const setup = takeSetupRequest(configuration) || asked.setup;
    const saved = readClientConfiguration(configuration, { report });
    if (setup || !saved) report(`OpenSkyframe client ${applicationVersion}: opening the setup screen at ${pages.origin}.`);
    else report(`OpenSkyframe client ${applicationVersion}: opening the wall display at ${saved.serverAddress}.`);
    // Firefox does not wait for the screen.
    void pages.clientStarted({ afterHang: restarts?.afterHang() ?? false });
    return await firefox(firefoxArgs(pages.origin + (setup ? clientPages.setup : clientPages.start)), hangs.signal);
  } finally {
    stopLooking?.();
    await pages.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  reportCrashes("The OpenSkyframe client");
  process.exitCode = await runClient(process.argv.slice(2), { nodeVersion: process.versions.node });
}
