// The kiosk session's backstop (#405, ADR-0017), which packaging/client/kiosk-idle runs for as long as the session lasts.
// The wall page is the clock: it says when it goes dark, and the client's page server powers the screen off (idle-link.ts).
// This program powers it off when the page does not, by the settings the page sent last, and up again as remembered night
// hours end. When, is one function of times (display-backstop.ts).
//
// swayidle tells it of input, and powers the screen up by itself on the first input after a pause, and shows the window
// once input stops, whoever powered the screen off (display-power): the touch that wakes a display waits for no more than that.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import type { IdleSettings } from "../browser/kiosk-link.ts";
import { systemClock } from "../system-clock.ts";
import { clientDirectories, savedIdleMinutes } from "./client-configuration.ts";
import { backstopDecides } from "./display-backstop.ts";
import type { IdleLinkAdapters } from "./idle-link.ts";
import { displayPowerProgram, linkState, machineUptime, rememberedSettings, runDisplayPower, type LinkState } from "./idle-session.ts";

/** How long input stops before swayidle says so. */
const pauseSeconds = 1;
/** How often the backstop looks: often enough for the minutes it counts, and little work. */
const looksEvery = 5_000;

export interface KioskBackstopAdapters {
  /** The idle time saved on the setup screen, as it was when the session started. */
  savedIdleMinutes: number;
  remembered(): IdleSettings | undefined;
  /** What the page server was told, in the times of `clock.now`. */
  link(): LinkState;
  /** Calls the listener as input begins after a pause, and once it has stopped for a second. Returns what ends it. */
  watchInput(listener: (happened: "input" | "idle") => void): () => void;
  displayPower: IdleLinkAdapters["displayPower"];
  /** `now` is a clock nobody sets. `timeOfDay` is the machine's clock, in milliseconds since midnight. */
  clock: { now(): number; timeOfDay(): number };
  report(line: string): void;
}

export function kioskBackstop({ savedIdleMinutes, remembered, link, watchInput, displayPower, clock, report }: KioskBackstopAdapters) {
  let lastInput = 0;
  /** Someone is touching the display, or something keeps the compositor from calling it idle. */
  let inputGoesOn = false;
  /** When the backstop powered the screen off, until it has power again. */
  let offSince: number | undefined;
  let endWatching = () => {};

  /** Counts this moment as input, and starts watching anew. swayidle does not report a pause twice with no input between. */
  function startAgain() {
    endWatching();
    lastInput = clock.now();
    inputGoesOn = true;
    offSince = undefined;
    endWatching = watchInput((happened) => {
      inputGoesOn = happened === "input";
      lastInput = clock.now() - (inputGoesOn ? 0 : pauseSeconds * 1_000);
      if (inputGoesOn) offSince = undefined;
    });
  }

  // What an earlier client of this session said is over.
  let { awakeAt } = link();
  startAgain();

  return {
    /** Looks once whether the screen is to be powered off or up, and does it. */
    async look() {
      const said = link();
      if (said.awakeAt !== awakeAt) {
        ({ awakeAt } = said);
        startAgain();
      }
      const now = clock.now();
      if (inputGoesOn) lastInput = now;
      const decided = backstopDecides({
        sinceInput: now - lastInput, sinceHeard: said.heardAt === undefined ? undefined : now - said.heardAt, timeOfDay: clock.timeOfDay(),
        settings: remembered(), savedIdleMinutes,
        screen: offSince !== undefined ? { offFor: now - offSince } : (said.darkAt ?? -Infinity) > lastInput ? "off by the page" : "on",
      });
      if (decided === "power off") {
        const heard = said.heardAt === undefined ? "was never heard" : `was last heard ${Math.round((now - said.heardAt) / 1_000)} seconds ago`;
        report(`no input for ${Math.round((now - lastInput) / 1_000)} seconds, and the wall page, which ${heard}, has not gone dark: the display is powered off.`);
        offSince = now;
        await displayPower("off");
        // Input that came while the screen was being powered off has powered it up already, or was too early to.
        if (offSince === undefined) await powerUp();
      } else if (decided === "power up") {
        report("the night hours are over: the display is powered up with no input.");
        await powerUp();
        startAgain();
      }
    },
    end: () => endWatching(),
  };

  async function powerUp() {
    await displayPower("on");
    await displayPower("show");
  }
}

/** Whether the session's compositor, labwc, whose process ID it gives what it starts, still runs. */
function compositorRuns(environment: Readonly<Record<string, string | undefined>>) {
  try {
    process.kill(Number(environment.LABWC_PID), 0);
    return true;
  } catch {
    return false;
  }
}

/** Watches the session's input with swayidle, started again when it ends before the session does. */
function watchWithSwayidle(listener: (happened: "input" | "idle") => void) {
  let ended = false;
  let child: ReturnType<typeof spawn> | undefined;
  function start() {
    child = spawn("swayidle", [
      "-w", "timeout", String(pauseSeconds), `echo idle; '${displayPowerProgram}' show`, "resume", `echo input; '${displayPowerProgram}' on`,
    ], { stdio: ["ignore", "pipe", "inherit"] });
    createInterface({ input: child.stdout! }).on("line", (line) => {
      if (line !== "idle" && line !== "input") console.log(line);
      else if (!ended) listener(line);
    });
    let gone = false;
    const again = (why: string) => {
      if (ended || gone) return;
      gone = true;
      console.error(`kiosk-idle: swayidle ended (${why}), so it is started again.`);
      setTimeout(() => { if (!ended) start(); }, looksEvery);
    };
    child.on("error", (error) => again(error.message));
    child.on("exit", (code, signal) => again(signal ?? `exit status ${code}`));
  }
  start();
  return () => {
    ended = true;
    child?.kill("SIGTERM");
  };
}

async function runKioskBackstop(environment: Readonly<Record<string, string | undefined>>) {
  const { configuration } = clientDirectories(environment);
  const runtime = environment.XDG_RUNTIME_DIR;
  if (!runtime || !environment.LABWC_PID) throw new Error("it runs in the kiosk session, where XDG_RUNTIME_DIR and LABWC_PID are set.");
  let saved = 0;
  try {
    saved = savedIdleMinutes(configuration, "refused");
    console.log(saved === 0 ? "kiosk-idle: the idle time is 0, so the display is never blanked until a wall page has sent its idle settings."
      : `kiosk-idle: until a wall page has sent its idle settings, the display is blanked after ${saved} idle minutes.`);
  } catch (error) {
    console.error(`kiosk-idle: ${error instanceof Error ? error.message : String(error)}`);
    console.error("kiosk-idle: the idle time could not be read, so the display is never blanked until a wall page has sent its idle settings.");
  }
  const settings = rememberedSettings(configuration);
  const backstop = kioskBackstop({
    savedIdleMinutes: saved, remembered: settings.read, link: linkState(runtime, machineUptime).read, watchInput: watchWithSwayidle,
    displayPower: runDisplayPower, report: (line) => console.log(`kiosk-idle: ${line}`),
    clock: {
      now: machineUptime,
      timeOfDay() {
        const time = new Date(systemClock());
        return ((time.getHours() * 60 + time.getMinutes()) * 60 + time.getSeconds()) * 1_000;
      },
    },
  });
  while (compositorRuns(environment)) {
    await backstop.look().catch((error: unknown) => console.error(`kiosk-idle: ${error instanceof Error ? error.message : String(error)}`));
    await new Promise((resolve) => { setTimeout(resolve, looksEvery); });
  }
  backstop.end();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runKioskBackstop(process.env);
  } catch (error) {
    console.error(`kiosk-idle: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
