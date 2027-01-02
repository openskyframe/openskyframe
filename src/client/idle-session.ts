// What the client's page server (idle-link.ts) and the kiosk session's backstop (kiosk-idle.ts), two programs of the
// kiosk account, share: the idle settings the wall page sent last, kept with the client's configuration, and what the
// page said last in this session, kept in its runtime directory, which is in memory and is gone with the session.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import type { KioskIdleSettings } from "../browser/kiosk-link.ts";
import { writeWholeSync } from "../part-written-file.ts";
import { clientDirectories } from "./client-configuration.ts";
import type { SilentRestart } from "./firefox-watch.ts";
import { readIdleSettings, type IdleLinkAdapters } from "./idle-link.ts";

const settingsFile = "idle-settings.json";
const stateFile = "idle-link.json";

/** What a file holds in JSON, or undefined when it is not there or is not JSON. */
function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function writeJson(directory: string, file: string, contents: unknown) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeWholeSync(join(directory, file), `${JSON.stringify(contents)}\n`);
}

/** The idle settings the wall page sent last, in the client's configuration directory. */
export function rememberedSettings(configuration: string): IdleLinkAdapters["remembered"] {
  return {
    read: () => readIdleSettings(readJson(join(configuration, settingsFile))),
    save: (settings: KioskIdleSettings) => writeJson(configuration, settingsFile, settings),
    forget: () => rmSync(join(configuration, settingsFile), { force: true }),
  };
}

/** When the page was last heard, had the screen powered off, and was awake with no input or its client started, and when a client started behind a screen that stays off. */
export type LinkState = { heardAt?: number; darkAt?: number; awakeAt?: number; darkStartAt?: number };

const restartsFile = "silent-restarts.json";
/** kiosk-client leaves this once labwc lists a window of the client that it started. */
const windowShownFile = "window-shown";

/** The last time a client of this session ended a Firefox that hung (firefox-watch.ts), in the runtime directory given. */
export function silentRestarts(runtime: string) {
  const directory = join(runtime, "openskyframe-client");
  function read(): SilentRestart | undefined {
    const kept = readJson(join(directory, restartsFile)) as Partial<SilentRestart> | null | undefined;
    return typeof kept?.at === "number" && typeof kept.inRow === "number" ? { at: kept.at, inRow: kept.inRow } : undefined;
  }
  return {
    read,
    save(restart: SilentRestart) {
      // In this order: a restart that cannot be noted is not made, and the next start is then an ordinary one.
      writeJson(directory, restartsFile, restart);
      rmSync(join(directory, windowShownFile), { force: true });
    },
    /**
     * Whether no client has shown a window since one ended its Firefox for that. A client that starts only reads this:
     * it has to start whatever the directory takes.
     */
    afterHang: () => read() !== undefined && !existsSync(join(directory, windowShownFile)),
  };
}

const watchedFile = "input-watched.json";
/** How long the backstop's word that the input is watched holds. It gives it anew at each look, every 5 seconds. */
const watchedFor = 15_000;

/**
 * The backstop's word that a touch would be seen now and wake the screen, and when it was last woken, by a touch or by
 * the backstop, in the runtime directory given. The first counts only while it is fresh and the program that gave it,
 * `program`, still runs: one that was killed has not taken it back.
 */
export function watchNote(runtime: string, now: () => number, program = process.pid) {
  const directory = join(runtime, "openskyframe-client");
  return {
    note(watched: boolean, wokenAt?: number) {
      if (watched || wokenAt !== undefined) writeJson(directory, watchedFile, { ...watched && { at: now(), program }, wokenAt });
      else rmSync(join(directory, watchedFile), { force: true });
    },
    watched() {
      const { at, program: by } = (readJson(join(directory, watchedFile)) ?? {}) as { at?: unknown; program?: unknown };
      return typeof at === "number" && at <= now() && now() - at <= watchedFor && typeof by === "number" && runs(by);
    },
    wokenSince(at: number) {
      const { wokenAt } = (readJson(join(directory, watchedFile)) ?? {}) as { wokenAt?: unknown };
      return typeof wokenAt === "number" && wokenAt >= at;
    },
  };
}

/** Whether the process of the kiosk account given runs. */
export function runs(process_: number) {
  if (!Number.isInteger(process_) || process_ <= 0) return false;
  try {
    process.kill(process_, 0);
    return true;
  } catch {
    return false;
  }
}

/** What the page said last in this session, in the runtime directory given. */
export function linkState(runtime: string, now: () => number): Omit<IdleLinkAdapters["backstop"], "watched" | "wokenSince"> & { read(): LinkState } {
  const directory = join(runtime, "openskyframe-client");
  function read(): LinkState {
    const kept = (readJson(join(directory, stateFile)) ?? {}) as Record<keyof LinkState, unknown>;
    return Object.fromEntries((["heardAt", "darkAt", "awakeAt", "darkStartAt"] as const).filter((name) => typeof kept[name] === "number").map((name) => [name, kept[name]]));
  }
  const note = (what: LinkState) => writeJson(directory, stateFile, { ...read(), ...what });
  return { read, heard: () => note({ heardAt: now() }), dark: () => note({ darkAt: now() }), restart: () => note({ awakeAt: now() }), darkStart: () => note({ darkStartAt: now() }) };
}

/**
 * Milliseconds since the machine started. Every program of the machine reads the same, and setting the machine's clock,
 * as a time server does soon after a start, does not move it.
 */
export const machineUptime = () => Number(process.hrtime.bigint() / 1_000_000n);

/** The session's display-power, which the package installs beside the application's folder. */
export const displayPowerProgram = fileURLToPath(new URL("../../../display-power", import.meta.url));

const runProgram = promisify(execFile);

/** Where the lines display-power wrote on its two streams go: to the journal, with this program's own. */
const journal = { out: (text: string) => { process.stdout.write(text); }, err: (text: string) => { process.stderr.write(text); } };

/**
 * Runs the session's display-power, which bounds each of its own waits. Its lines are passed on when it fails too: they
 * say why, and the failure itself is reported by its kind alone.
 */
export async function runDisplayPower(command: Parameters<IdleLinkAdapters["displayPower"]>[0], program = displayPowerProgram, { out, err } = journal) {
  const passOn = ({ stdout = "", stderr = "" }: { stdout?: string; stderr?: string }) => {
    out(stdout);
    err(stderr);
  };
  try {
    passOn(await runProgram(program, [command], { timeout: 30_000, killSignal: "SIGKILL" }));
  } catch (error) {
    passOn(error as { stdout?: string; stderr?: string });
    throw error;
  }
}

/**
 * What the page server's route reaches: in the kiosk session, its screen and its backstop. Anywhere else, as in a desktop
 * session, the client has no screen to power: the settings are kept and nothing more is done.
 */
export function idleLinkOf(environment: Readonly<Record<string, string | undefined>>, displayPower: IdleLinkAdapters["displayPower"] = (command) => runDisplayPower(command)): IdleLinkAdapters {
  const remembered = rememberedSettings(clientDirectories(environment).configuration);
  const clock = { now: machineUptime, wait: (milliseconds: number, ended?: AbortSignal) => setTimeout(milliseconds, undefined, { signal: ended }).catch(() => undefined) };
  const runtime = environment.XDG_RUNTIME_DIR;
  if (environment.OPENSKYFRAME_CLIENT_KIOSK_SESSION !== "1" || !runtime) {
    return { remembered, clock, displayPower: async () => undefined, backstop: { heard() {}, dark() {}, restart() {}, darkStart() {}, watched: () => true, wokenSince: () => false } };
  }
  const { watched, wokenSince } = watchNote(runtime, machineUptime);
  return { remembered, clock, displayPower, backstop: { ...linkState(runtime, machineUptime), watched, wokenSince }, report: (line) => console.log(`openskyframe-client: ${line}`) };
}
