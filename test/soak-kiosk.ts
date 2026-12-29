// The soak test's kiosk adapter (#400): the wall display is the kiosk session of ADR-0017, whose display only it can
// power off (ADR-0025), and the adapter blanks and wakes it as a household's display is blanked and woken. It blanks
// it through the session's own idle path: after a move of the session's pointer over "Add event", no input reaches the
// session until the wall page goes dark by its idle settings and has the client power the display off (#405), or the
// session's backstop does it for a silent page, and wlopm reports the display off. Calling `display-power off` itself
// would not do: it would leave the page live under a display that is off. After the time the schedule gives, a touch made through the compositor with
// wlrctl's virtual pointer wakes the display, and must reach no page; the watcher then reads the wall page with no
// further touch. With --restart-client-machine it also restarts the wall display's machine.
//
// Every command is run on the wall display's machine through the command given that reaches its shell as root and
// passes its standard input on, as `ssh root@<address>` or `docker exec -i <container>`: the command is sent as a script
// on standard input, so that each argument arrives whole, over ssh as well. Playwright drives the kiosk's Firefox
// through the stand-in launcher that attaches to it over WebDriver BiDi (test/client-package/kiosk-session.ts attach),
// which needs the debugging-port drop-in that check-kiosk-in-systemd.sh installs in CI and that README.md has installed
// for the run on the reference wall display, and removed after it. A household's machine opens no such port.
import { join } from "node:path";
import { firefox, type Page } from "playwright-core";
import type { KioskIdleSettings } from "../src/browser/kiosk-link.ts";
import { clientPages, clientPort } from "../src/client/setup-screen.ts";
import {
  commandFailure, displayAwake, displayPower, kioskAccount, kioskSessionUnit, kioskWindowLoaded, oneKioskWindow, pointAt, recordPressesAcrossPages,
  rememberedIdleSettings, until, windowMinimized, type KioskShell,
} from "./client-package/kiosk-display.ts";
import { bootIdFile, bootIdOf, realClock, type Clock, type WallDisplayBrowser } from "./install-check.ts";
import { runProgram, type CommandOptions } from "./run-program.ts";
import type { Cause, Sampler, Usage } from "./soak-run.ts";

export type { KioskShell } from "./client-package/kiosk-display.ts";

/** Runs a program with the arguments given, writing the input given to its standard input; resolves with what it printed. */
export type InputRunner = (program: string, args: string[], input: string, options?: CommandOptions) => Promise<string>;

/** As the soak test's other commands, outside the terminal's process group, which Ctrl-C ends. */
const runWithInput: InputRunner = (program, args, input, options) => runProgram(program, args, { input, timeout: 120_000, ownGroup: true, ...options });

/** A word for sh, quoted whole. */
const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * The kiosk session's machine, reached through the command given: as root, and in the kiosk session as the kiosk
 * account, with the session's runtime directory and Wayland display.
 */
export function kioskShell(through: readonly string[], { run = runWithInput }: { run?: InputRunner } = {}): KioskShell {
  const [program, ...rest] = through;
  if (!program) throw new Error("no command reaches the wall display's machine");
  const script = (lines: string[], options?: CommandOptions) => run(program, [...rest, "sh", "-s"], lines.join("\n") + "\n", options);
  return {
    asRoot: (args, options) => script([`exec ${args.map(quoted).join(" ")}`], options),
    inSession: (args) => script([
      `uid=$(id -u ${quoted(kioskAccount)}) || exit 1`,
      `export XDG_RUNTIME_DIR="/run/user/$uid"`,
      `WAYLAND_DISPLAY=$(cd "$XDG_RUNTIME_DIR" && ls wayland-* 2>/dev/null | grep -v lock | head -n 1)`,
      `[ -n "$WAYLAND_DISPLAY" ] || { echo "the kiosk session has no Wayland display" >&2; exit 1; }`,
      `export WAYLAND_DISPLAY`,
      `exec runuser -u ${quoted(kioskAccount)} -- ${args.map(quoted).join(" ")}`,
    ]),
  };
}

/** What a blank and wake reads of the kiosk session and does in it. */
export interface KioskDisplay {
  /** After how many seconds without input the display goes dark, or nothing when it is not set to, or the client was not told. */
  idleSeconds(): Promise<number | undefined>;
  /** The display's power as wlopm reports it: "on", "off", or each output's when they differ. */
  power(): Promise<string>;
  /** Whether the wall display's window is hidden, as display-power hides it while the display is blank; fails when it cannot be read. */
  windowHidden(): Promise<boolean>;
  /**
   * Moves the session's pointer, through the compositor, over the control of that name on the wall display's page:
   * input, which wakes a blank display first, and from which the idle time is counted again. When the wall page's idle
   * picture or the dark is over the page, the move ends it, and the pointer is moved over the control once the live
   * page that comes then is shown with nothing laid over it.
   */
  pointAt(control: string): Promise<void>;
  /** From now on records every press the wall display's page receives; resolves with a reading of them. */
  recordPresses(): Promise<() => Promise<string[]>>;
  /** A touch where the pointer is, made through the compositor. */
  touch(): Promise<void>;
  /** Stops the session's idle watcher, which sees the input, so that no input wakes the display, or lets it go on. */
  holdIdleWatcher(held: boolean): Promise<void>;
}

/** The control the waking touch falls on: one that a touch reaching the page would activate. */
const wakingControl = "Add event";
/** How long after the idle time the display has to be blanked, and how much earlier than it it may be. The backstop acts 2 minutes after it, later than this. */
const blankMargin = 60;
const earliestBefore = 5;
/** How long the display has to be powered up after the waking touch, and its window to be shown again. */
const powersUpWithin = 15;
const shownWithin = 20;

/**
 * The blank and wake interruption: the display blanked by the wall page's going dark once the idle time passes with no
 * input, the household's events changed while it is blank, and after the time the schedule gives, a touch over
 * "Add event" that wakes it and reaches no page. Kept from waking, the idle watcher is held before the touch, so that
 * the display stays dark, and the interruption fails; the watcher is let go on after.
 */
export function blankAndWake(display: KioskDisplay, { keptFromWaking = false, clock = realClock }: { keptFromWaking?: boolean; clock?: Clock } = {}): Cause {
  const seconds = (milliseconds: number) => Math.round(milliseconds / 1000);
  async function poll<T>(within: number, failure: string | (() => string), read: () => Promise<T | undefined>) {
    const deadline = clock.now() + within * 1000;
    for (;;) {
      const value = await read();
      if (value !== undefined) return value;
      if (clock.now() >= deadline) throw new Error(typeof failure === "string" ? failure : failure());
      await clock.pause(1000);
    }
  }
  return async ({ lasts = 0, during }) => {
    const idle = await display.idleSeconds();
    if (idle === undefined) throw new Error("the wall display is not set to go dark when idle, or its page has not told the kiosk session, so nothing blanks the display in time");
    await display.pointAt(wakingControl);
    const lastInput = clock.now();
    const presses = await display.recordPresses();
    const blankAfter = await poll(idle + blankMargin, `wlopm did not report the display powered down within ${idle + blankMargin} s of the last input`, async () => {
      const power = await display.power();
      if (power === "on") return undefined;
      if (power !== "off") throw new Error(`wlopm reported the display's power as ${power}`);
      return clock.now() - lastInput;
    });
    if (seconds(blankAfter) < idle - earliestBefore) {
      throw new Error(`wlopm reported the display powered down ${seconds(blankAfter)} s after the last input, before the idle time of ${idle} s`);
    }
    if (!await display.windowHidden()) throw new Error("the wall display's window is still shown on the blank display");
    const blanked = clock.now();
    await during();
    if (await display.power() !== "off") throw new Error("the display was powered up before the waking touch");
    const left = lasts - (clock.now() - blanked);
    if (left > 0) await clock.pause(left);
    if (keptFromWaking) await display.holdIdleWatcher(true);
    try {
      await display.touch();
      await poll(powersUpWithin, `the display was not reported powered up by wlopm within ${powersUpWithin} s of the waking touch`,
        async () => await display.power() === "on" ? true : undefined);
    } finally {
      if (keptFromWaking) await display.holdIdleWatcher(false);
    }
    // A reading that fails says nothing of the window, so it is read again until the time is up.
    let unread = "";
    await poll(shownWithin, () => `the wall display's window was not shown again within ${shownWithin} s of the waking touch${unread}`, async () => {
      try {
        const hidden = await display.windowHidden();
        unread = "";
        return hidden ? undefined : true;
      } catch (error) {
        unread = ` (${error instanceof Error ? error.message : error})`;
        return undefined;
      }
    });
    // A press reaching the page is recorded as the page receives it; what follows a touch arrives within a moment.
    await clock.pause(2000);
    const received = await presses();
    if (received.length) throw new Error(`the waking touch reached the wall display's page: it received ${received.join(", ")}`);
    return `wlopm reported the display powered down ${seconds(blankAfter)} s after the last input, and powered up by a simulated touch over "${wakingControl}" that reached no page`;
  };
}

/** The idle settings the wall page last told the client, or nothing when it told none. */
async function idleSettings(shell: KioskShell) {
  const remembered = await rememberedIdleSettings(shell);
  return remembered === undefined ? undefined : JSON.parse(remembered) as KioskIdleSettings;
}

/** The longest idle time, in minutes, that a run waits for at each blank and wake on a display whose settings it did not make. */
const longestDarkTimeKept = 5;
/** How long the page of a display just opened is given to tell the kiosk session its settings, which may have changed since. */
const settingsToldWithin = 30_000;

/**
 * After how many idle minutes a wall display that kept its pairing goes dark, by the household's idle settings, which
 * the run leaves as they are. Fails when that is late or never, or with night hours, saying what to set and where, so
 * that the run stops at its start and not after hours at a blank and wake.
 */
export async function darkTimeKept(read: () => Promise<KioskIdleSettings | undefined>, { clock = realClock }: { clock?: Clock } = {}) {
  const deadline = clock.now() + settingsToldWithin;
  for (;;) {
    const settings = await read();
    const minutes = settings?.darkAfterMinutes ?? undefined;
    const night = settings?.nightHours;
    if (minutes !== undefined && minutes <= longestDarkTimeKept && !night) return minutes;
    if (clock.now() >= deadline) {
      throw new Error(`the wall display kept its pairing and the household's idle settings: ${minutes === undefined
        ? "it is not set to go dark, or its page has not told the kiosk session when, and no blank and wake could happen"
        : minutes > longestDarkTimeKept || !night ? `it goes dark ${minutes} min after its last touch, and every blank and wake would wait that long`
        : `it has night hours from ${night.from} to ${night.to}, in which it goes dark at another time, and as they end it is powered up with no touch`}. `
        + "The run leaves the household's idle settings as they are. In Household administration, under \"Wall displays\", set \"When idle\" of this wall display "
        + "to \"Dark only\" and \"Dark after\" to 1 minute, leave \"Night starts\" and \"Night ends\" empty, start the run again, and set them back after it");
    }
    await clock.pause(1_000);
  }
}

/** The kiosk session's display, on its machine reached through the shell, with the wall display's page Playwright drives. */
export function kioskDisplay(shell: KioskShell, page: () => Page): KioskDisplay {
  return {
    async idleSeconds() {
      const minutes = (await idleSettings(shell))?.darkAfterMinutes ?? undefined;
      return minutes === undefined ? undefined : minutes * 60;
    },
    power: () => displayPower(shell),
    windowHidden: () => windowMinimized(shell),
    async pointAt(control) {
      await displayAwake(shell);
      // A picture takes every move of the pointer, and the page held under it has its controls inert until the page
      // that replaces it is in place (ADR-0025): the moves that end it are made until the page is live and uncovered.
      await until(`the wall display's page being live, with "${control}" usable and no idle picture over it`, 60, async () => {
        const wall = page();
        const covered = await wall.locator(".idle-layer").count() > 0;
        const usable = await wall.getByRole("link", { name: control, exact: true }).first().isVisible();
        if (!covered && usable) return true;
        await shell.inSession(["wlrctl", "pointer", "move", "1", "1"]);
        throw new Error(covered ? "the wall page's idle module has a layer over the page" : `the wall page offers no usable "${control}"`);
      });
      await pointAt(shell, page(), page().getByRole("link", { name: control, exact: true }).first());
    },
    recordPresses: () => recordPressesAcrossPages(page()),
    async touch() { await shell.inSession(["wlrctl", "pointer", "click"]); },
    async holdIdleWatcher(held) {
      await shell.asRoot(["pkill", held ? "--signal=STOP" : "--signal=CONT", "--uid", kioskAccount, "--exact", "swayidle"], { outlives: true });
    },
  };
}

/** How long a wall display's machine asked to reboot is given to go down, and then to have the kiosk session run again. */
const machineGoesDownWithin = 20_000;
const sessionBackWithin = 10 * 60_000;

/**
 * The wall display's machine, restarted through the shell: `systemctl reboot`, and then the kiosk session's unit active
 * again, within ten minutes, in another boot than the one that ran before. The command may fail as the machine goes
 * down, as it does when the reboot is refused; the kernel's boot id, new at every boot, tells the two apart, so that a
 * machine that never went down, whose session still runs, is not taken to be back.
 */
export function rebootingMachine(shell: KioskShell, { clock = realClock }: { clock?: Clock } = {}) {
  const boot = async () => bootIdOf("the wall display's machine", await shell.asRoot(["cat", bootIdFile]));
  let bootBefore: string | undefined;
  let commandFailed = "";
  return {
    async reboot() {
      bootBefore = await boot();
      commandFailed = "";
      await shell.asRoot(["systemctl", "reboot"], { outlives: true }).catch((error) => { commandFailed = ` (${commandFailure("systemctl reboot", error)})`; });
      await clock.pause(machineGoesDownWithin);
    },
    async sessionBack() {
      const minutes = sessionBackWithin / 60_000;
      const deadline = clock.now() + sessionBackWithin;
      for (;;) {
        let missing: string;
        try {
          if (await boot() === bootBefore) {
            missing = `the wall display's machine did not restart within ${minutes} minutes of being asked to: it still runs the boot it ran before${commandFailed}`;
          } else {
            const state = await shell.asRoot(["systemctl", "is-active", kioskSessionUnit]).catch(() => "");
            if (state.trim() === "active") return;
            missing = `${kioskSessionUnit} was not active ${minutes} minutes after the wall display's machine was restarted`;
          }
        } catch (error) {
          missing = `the wall display's machine could not be reached ${minutes} minutes after it was asked to restart (${commandFailure("reading its boot id", error)})`;
        }
        if (clock.now() >= deadline) throw new Error(missing);
        await clock.pause(5_000);
      }
    },
  };
}

/** How long the kiosk's own window has, after the session starts its Firefox, to load a page of OpenSkyframe's. */
const windowLoadsWithin = 180;

/**
 * The kiosk's Firefox as the wall display: attached to through the launcher given, which stands in for Firefox, once
 * its own window has loaded a page of OpenSkyframe's, and left with that one window, which then opens the client's
 * start page, as the packaged client's start does. A restart closes Playwright's hold on it, which ends that Firefox,
 * and the kiosk session starts it again.
 */
export function kioskWallDisplay(launcher: string, shell: KioskShell): WallDisplayBrowser {
  let starts = 0;
  return {
    packagedClient: true,
    async start(directory, _certificateAuthority, signals) {
      await kioskWindowLoaded(shell, windowLoadsWithin);
      starts += 1;
      const context = await firefox.launchPersistentContext(join(directory, `kiosk-${starts}`), {
        channel: "moz-firefox", executablePath: launcher, headless: true, ignoreHTTPSErrors: false, timeout: 180_000, ...signals,
      });
      const page = await oneKioskWindow(shell, context, `OpenSkyframe soak ${process.pid}-${starts}`);
      await page.goto(`http://127.0.0.1:${clientPort}${clientPages.start}`, { timeout: 90_000 }).catch(() => undefined);
      return { context, page };
    },
  };
}

/**
 * The wall display's memory and storage: every process of the kiosk account, and the client's own data. Each is read
 * apart, so that one that cannot be read, as when Firefox removes a file while du counts it, leaves the other.
 */
export function kioskSampler(shell: KioskShell): Sampler {
  return {
    name: "wall display",
    async sample() {
      const usage: Usage = {};
      const notRead: NonNullable<Usage["notRead"]> = {};
      try {
        const memory = Number((await shell.asRoot(["sh", "-c", `ps -u ${kioskAccount} -o rss= | awk '{ total += $1 } END { print total * 1024 }'`])).trim());
        if (Number.isFinite(memory) && memory > 0) usage.memory = memory;
        else notRead.memory = "no process of the kiosk account was found";
      } catch (error) {
        notRead.memory = commandFailure("ps", error);
      }
      try {
        const home = (await shell.asRoot(["getent", "passwd", kioskAccount])).split(":")[5];
        const kibibytes = Number.parseInt(await shell.asRoot(["du", "-sk", `${home}/.local/share/openskyframe-client`]), 10);
        if (Number.isFinite(kibibytes)) usage.storage = kibibytes * 1024;
        else notRead.storage = "du printed no size";
      } catch (error) {
        notRead.storage = commandFailure("du", error);
      }
      return Object.keys(notRead).length ? { ...usage, notRead } : usage;
    },
  };
}

/** The kiosk adapter, as the soak test is asked for it. */
export interface KioskAdapter {
  wallDisplay: WallDisplayBrowser;
  sampler: Sampler;
  blankAndWake(page: () => Page, options: { keptFromWaking: boolean }): Cause;
  /** The wall display's idle settings, as its page last told the client, or nothing when it told none. */
  idleSettings(): Promise<KioskIdleSettings | undefined>;
  /** Present when asked for: the wall display's machine, rebooted and its kiosk session waited for. */
  machine?: ReturnType<typeof rebootingMachine>;
}

export function kioskAdapter(through: readonly string[], launcher: string, { restartMachine = false } = {}): KioskAdapter {
  const shell = kioskShell(through);
  return {
    wallDisplay: kioskWallDisplay(launcher, shell),
    sampler: kioskSampler(shell),
    blankAndWake: (page, options) => blankAndWake(kioskDisplay(shell, page), options),
    idleSettings: () => idleSettings(shell),
    ...(restartMachine ? { machine: rebootingMachine(shell) } : {}),
  };
}
