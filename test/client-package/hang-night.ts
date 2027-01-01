// The last part of the check of a Firefox that hangs (kiosk-hang.ts): what has to come of one that was ended in the night
// hours and started again behind the display without power. It reads the kiosk session through what it is given, so that
// test/hang-night.test.ts runs it against a night that is recorded or made up, on a clock of its own.
//
// Firefox runs without a window now and then, for a reason not known (#421). The session ends such a client and starts
// another. Once in the night, that passes here with a warning on the run. What fails is a second one in a row, a client
// that had no window in any other way, a display that is lit in the night, and a morning without the calendar.

export interface Clock { now(): number; pause(milliseconds: number): Promise<void> }

/** How long a window may take when no client was ended for showing none, in seconds. */
const firstWindowWithin = 75;
/**
 * How long it may take when one was: kiosk-client gives that client 60 seconds and needs up to 12 to end it and start the
 * next, which has the rest to show its window. A second one without a window is given 120, and so is always too many.
 */
const windowWithin = 90;

/** Reads until the reading gives a value, for the seconds given. */
export async function until<T>(clock: Clock, what: string, seconds: number, read: () => Promise<T | undefined>) {
  let last = "";
  for (const deadline = clock.now() + seconds * 1_000; ;) {
    try {
      const value = await read();
      if (value !== undefined) return value;
    } catch (error) {
      last = ` (${error instanceof Error ? error.message : String(error)})`;
    }
    if (clock.now() >= deadline) throw new Error(`${what} did not happen within ${seconds} seconds${last}`);
    await clock.pause(2_000);
  }
}

/** Reads the display's power every 2 seconds until the time given or until it is ended, and says then whether it was ever on. */
export function watchedDark(clock: Clock, displayPower: () => Promise<"on" | "off">, last: number) {
  let over = false;
  let lit = false;
  let readAt = clock.now();
  let longestUnread = 0;
  let failure = "";
  const watching = (async () => {
    while (!over && clock.now() < last) {
      // One reading that fails says nothing of the display. Many in a row leave a gap, which is looked at in the end.
      try {
        const power = await displayPower();
        if (clock.now() < last) lit ||= power === "on";
        longestUnread = Math.max(longestUnread, clock.now() - readAt);
        readAt = clock.now();
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
      await clock.pause(2_000);
    }
    longestUnread = Math.max(longestUnread, Math.min(clock.now(), last) - readAt);
  })();
  return {
    /** Resolves once the last reading is over. Never rejects. */
    async end() { over = true; await watching; },
    async stayedDark() {
      await watching;
      if (lit) throw new Error("the display was powered up in the night hours, as Firefox was started again");
      if (longestUnread > 30_000) throw new Error(`the display's power could not be read for ${Math.round(longestUnread / 1_000)} seconds of the night hours, so whether it stayed off is not known (${failure})`);
    },
  };
}

const withoutWindow = /^kiosk-client: labwc listed no window for /;

/**
 * The clients that kiosk-client ended for showing no window, in the session's lines since Firefox was ended for its
 * silence: how many, and for each that is not as in #421 what its own lines tell of the reason. There, Firefox runs and
 * its page is heard, on which the client has the display powered off again, and labwc lists no window to hide. Also how
 * many clients were started, as one that exits by itself before it shows a window is in no line of kiosk-client's.
 */
export function missingWindows(lines: readonly string[]) {
  let client: string[] = [];
  let count = 0;
  let clients = 0;
  const explained: string[] = [];
  for (const line of lines) {
    if (/^OpenSkyframe client .*: opening /.test(line)) {
      client = [];
      clients += 1;
    }
    client.push(line);
    if (!withoutWindow.test(line)) continue;
    count += 1;
    if (client.some((said) => said.includes("You are running in headless mode"))) explained.push("Firefox was started headless");
    else if (client.some((said) => said.startsWith("kiosk-client: labwc's windows could not be listed"))) explained.push("labwc's windows could not be listed");
    else if (!client.includes("display-power: no window was minimized.")) explained.push("its page was not heard while labwc listed no window, so Firefox did not run as it does in #421");
  }
  return { count, clients, explained };
}

export interface HangNight {
  clock: Clock;
  /** When Firefox was seen to be started again, and when the night hours end. */
  started: number;
  nightEnds: number;
  dark: Pick<ReturnType<typeof watchedDark>, "stayedDark">;
  displayPower(): Promise<"on" | "off">;
  /** Whether kiosk-client has noted that labwc lists the window of the client started last (silentRestarts of idle-session.ts). */
  windowNoted(): Promise<boolean>;
  /** Whether labwc lists a window, and none that is minimized. */
  windowInSight(): Promise<boolean>;
  /** Waits until the page of the kiosk's Firefox is the live calendar, for the seconds given. Firefox may have no window. */
  showsLiveCalendar(seconds: number): Promise<unknown>;
  /** The session's lines since Firefox was ended for its silence. */
  lines(): Promise<string[]>;
  report(line: string): void;
  /** Prints a line that stands by itself, as the runner takes a warning. */
  print(line: string): void;
}

/** Follows the night from the start of the new Firefox until the calendar is shown once the night is over. Rejects with what was wrong. */
export async function nightAfterHang({ clock, started, nightEnds, dark, displayPower, windowNoted, windowInSight, showsLiveCalendar, lines, report, print }: HangNight) {
  await until(clock, "labwc listing the window of a Firefox that was started again while the display has no power", windowWithin, async () => await windowNoted() || undefined);
  if (clock.now() >= nightEnds) throw new Error("labwc listed the window of the Firefox that was started again only once the night was over, so nothing is shown of one that opens while the display has no power");
  const windowAfter = Math.round((clock.now() - started) / 1_000);
  const { count, clients, explained } = missingWindows(await lines());
  if (explained.length > 0) throw new Error(`behind the display without power, a client showed no window for a reason that the session tells: ${explained.join("; ")}`);
  if (clients > count + 1) throw new Error(`behind the display without power, ${clients - count - 1} client(s) ended by themselves before one showed a window`);
  if (count === 0 && windowAfter > firstWindowWithin) throw new Error(`behind the display without power, a window was there only after ${windowAfter} seconds, and the session does not say that a client had none`);
  report(`labwc listed the window, with the display still without power, within ${windowAfter} seconds of the start being seen.`);
  await dark.stayedDark();
  await until(clock, "the display being powered up as the night hours end", 60, async () => (await displayPower()) === "on" ? true : undefined);
  await showsLiveCalendar(30);
  await until(clock, "the calendar's window being in sight after the night hours", 30, async () => await windowInSight() || undefined);
  if (count > 0) print(`::warning title=The kiosk's client showed no window::Behind the display without power, the kiosk session started its client again ${count} time(s) because Firefox ran with no window, which the check had not caused (#421).`);
}
