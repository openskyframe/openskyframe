// A Firefox that hangs in the kiosk session, and one that is well and silent (#512), run by check-kiosk-in-systemd.sh
// with KIOSK_CHECK=hang, on CI's runners only. It follows the install check, with the setup screen's idle time 0 and the
// kiosk waiting for approval, and does nothing to the display: no touch is made from its start to its end. It checks that
//   - Firefox stopped (SIGSTOP) seconds after the disconnected calendar page took the live one's place is ended and
//     started again, and the calendar shows, the display still paired. The live page had said that it left, so this one
//     is ended only if the disconnected page's own first sign of life was taken;
//   - with the server lost for longer than the silence that ends a Firefox, the same Firefox shows the disconnected
//     calendar, and the live one once the server is back;
//   - in the night hours, Firefox whose pages' own processes were killed is ended and started again, with the screen off
//     until the night ends and the calendar shown then. The window of the new one is listed by labwc while the output
//     has no power, so that kiosk-client does not end the client for showing none.
// It prints when each step was over, and in the end what the client's watch and kiosk-client wrote, with the times.
// Silence lasts 5 minutes before Firefox is ended, and 10 have to pass between the first time and the second
// (src/client/firefox-watch.ts). The lost server fills most of those 10, and the screen goes dark within the last 5, so
// this takes about 25 minutes, of which none is only waited for.
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { launchTrustedFirefox, setWallIdleSettings, signInTestAdministrator } from "../browser/support.ts";
import { kioskCanLoseItsServer, kioskShows, kioskText } from "./kiosk-session.ts";

const [port, address, certificateAuthority, container, project] = process.argv.slice(2);
if (!Number(port) || !address || !certificateAuthority || !container || !project) {
  console.error("Usage: node test/client-package/kiosk-hang.ts <BiDi port> <server address> <certificate authority file> <container> <Compose project>");
  process.exit(2);
}
const origin = new URL(address).origin;
const account = "openskyframe-kiosk";
const run = promisify(execFile);
const pause = (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds); });
const minutesSince = (from: number) => ((Date.now() - from) / 60_000).toFixed(1);
const begun = Date.now();
const report = (line: string) => { console.log(`[${minutesSince(begun)} min] ${line}`); };

async function program(name: string, args: string[]) {
  return (await run(name, args, { timeout: 90_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 })).stdout;
}
const inContainer = (args: string[]) => program("docker", ["exec", container, ...args]);
const compose = (command: "stop" | "start") => program("docker", ["compose", "--project-name", project, command, "openskyframe"]);

/** Reads until the reading gives a value, for the seconds given. */
async function until<T>(what: string, seconds: number, read: () => Promise<T | undefined>) {
  let last = "";
  for (const deadline = Date.now() + seconds * 1_000; ;) {
    try {
      const value = await read();
      if (value !== undefined) return value;
    } catch (error) {
      last = ` (${error instanceof Error ? error.message : String(error)})`;
    }
    if (Date.now() >= deadline) throw new Error(`${what} did not happen within ${seconds} seconds${last}`);
    await pause(2_000);
  }
}

/** What labwc reports the display's power to be, read while display-power changes nothing (kiosk-blanking.ts). */
async function displayPower() {
  const uid = (await inContainer(["id", "-u", account])).trim();
  const read = await inContainer(["su", "--shell", "/bin/sh", "--command",
    `export XDG_RUNTIME_DIR=/run/user/${uid}; cd "$XDG_RUNTIME_DIR"; export WAYLAND_DISPLAY=$(ls wayland-* | grep -v lock | head -1); flock --wait 30 openskyframe-display-power.lock wlopm`, account]);
  const power = read.trim().split(/\s+/).at(-1);
  if (power !== "on" && power !== "off") throw new Error(`labwc reported the display's power as ${read}`);
  return power;
}

/** The process number of the kiosk's Firefox, undefined while there is none. */
const firefox = async () => (await inContainer(["pgrep", "--oldest", "--uid", account, "--exact", "firefox-esr"]).catch(() => "")).trim() || undefined;
const journal = async () => inContainer(["sh", "-c", `journalctl _UID=$(id -u ${account}) --boot --output cat --no-pager`]);
/** What the client said each time it ended a Firefox for its silence. */
const ended = async () => (await journal()).split("\n").filter((line) => line.includes("Firefox is taken to hang"));

/**
 * What the client's watch over Firefox and kiosk-client wrote since the time given, by the machine's clock, which the
 * container shares. Nothing else is taken from the journal, as other lines hold the server's address.
 */
async function ownLines(since: number) {
  const entries = await inContainer(["sh", "-c", `journalctl _UID=$(id -u ${account}) --boot --output json --output-fields MESSAGE --no-pager`]);
  return entries.split("\n").filter(Boolean).map((entry) => JSON.parse(entry) as { MESSAGE?: unknown; __REALTIME_TIMESTAMP: string })
    .map(({ MESSAGE: line, __REALTIME_TIMESTAMP: at }) => ({ at: Number(at) / 1_000, line: String(line) }))
    .filter(({ at, line }) => at >= since && /^(?:kiosk-client: |openskyframe-client: (?:The wall page has said nothing for|Firefox is started again behind) )/.test(line));
}

/** Waits until kiosk-client has noted that labwc lists the window of the client started last (silentRestarts of idle-session.ts). */
async function windowListedInTheDark(started: number, nightEnds: number) {
  const listed = async () => inContainer(["sh", "-c", `test -e /run/user/$(id -u ${account})/openskyframe-client/window-shown`]).then(() => true as const, () => undefined);
  await until("labwc listing the window of the Firefox that was started again while the display has no power", 75, listed);
  if (Date.now() >= nightEnds) throw new Error("labwc listed the window of the Firefox that was started again only once the night was over, so nothing is shown of one that opens while the display has no power");
  report(`labwc listed the window, with the display still without power, within ${Math.round((Date.now() - started) / 1_000)} seconds of the start being seen.`);
}

/** Waits until the kiosk shows the live calendar, or the disconnected one. */
async function showsCalendar(which: "live" | "disconnected", seconds: number) {
  return until(`the kiosk showing the ${which} calendar`, seconds, async () => {
    const { url } = await kioskShows(Number(port), `${origin}/wall/calendar`, 1);
    if (new URL(url).searchParams.has("disconnected") === (which === "disconnected")) return true;
    throw new Error(`it shows ${url}`);
  });
}

/** Takes the server away once the kiosk can do without it, and waits until it shows that. */
async function serverLost() {
  await until("the kiosk being able to show the disconnected calendar", 120, async () => await kioskCanLoseItsServer(Number(port)) || undefined);
  await compose("stop");
  await showsCalendar("disconnected", 120);
  report("The server is stopped, and the kiosk shows the disconnected calendar.");
}

/** Waits until the client has ended the Firefox given for its silence and another runs. Resolves with the time. */
async function startedAgain(hung: string, times: number, seconds: number) {
  const from = Date.now();
  await until(`Firefox ${hung} being ended and another started`, seconds, async () => {
    const now = await firefox();
    return now !== undefined && now !== hung ? true : undefined;
  });
  const said = await ended();
  if (said.length !== times) throw new Error(`the journal says ${said.length} times, not ${times}, that Firefox was ended for its silence:\n${said.join("\n")}`);
  report(`Firefox ${hung} was ended and started again ${minutesSince(from)} minutes later: ${said.at(-1)}`);
  return Date.now();
}

/** Reads the display's power every 2 seconds until the time given or until it is ended, and says then whether it was ever on. */
function watchedDark(last: number) {
  let over = false;
  let lit = false;
  let readAt = Date.now();
  let longestUnread = 0;
  let failure = "";
  const watching = (async () => {
    while (!over && Date.now() < last) {
      // One reading that fails says nothing of the display. Many in a row leave a gap, which is looked at in the end.
      try {
        const power = await displayPower();
        if (Date.now() < last) lit ||= power === "on";
        longestUnread = Math.max(longestUnread, Date.now() - readAt);
        readAt = Date.now();
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
      await pause(2_000);
    }
    longestUnread = Math.max(longestUnread, Math.min(Date.now(), last) - readAt);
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

const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-hang-"));
let dark: ReturnType<typeof watchedDark> | undefined;
const administrator = await launchTrustedFirefox(join(directory, "administrator"), certificateAuthority);
try {
  const admin = await administrator.newPage();
  await admin.goto(`${origin}/admin`);
  await signInTestAdministrator(admin);

  // The kiosk waits for approval since the install check. Such a page gives no sign of life, and was not taken to hang.
  await kioskShows(Number(port), `${origin}/wall`, 120, "Pair this wall display");
  await admin.goto(`${origin}/admin`);
  await admin.getByRole("button", { name: `Approve the wall display showing ${await kioskText(Number(port), "code")}`, exact: true }).click();
  await admin.getByRole("status").filter({ hasText: /Wall display \d+ approved\./ }).waitFor();
  await showsCalendar("live", 60);
  if ((await ended()).length !== 0) throw new Error("Firefox was ended for its silence before anything hung");
  report("The wall display is approved, and the kiosk shows its calendar.");

  const stopped = await until("the kiosk's Firefox running", 10, firefox);
  await serverLost();
  // Its script has run by now. Its word is given a moment to arrive, and the next would come a minute later.
  await pause(3_000);
  await inContainer(["kill", "-STOP", stopped]);
  await compose("start");
  const first = await startedAgain(stopped, 1, 8 * 60);
  await showsCalendar("live", 120);
  report("Passed: a Firefox stopped seconds after the disconnected calendar page opened is ended and started again, and the calendar shows, still paired, with no touch.");

  const well = await until("the kiosk's Firefox running", 10, firefox);
  await serverLost();
  const lostAt = Date.now();
  while (Date.now() - lostAt < 6 * 60_000) {
    if (await firefox() !== well) throw new Error(`Firefox ${well} was ended ${minutesSince(lostAt)} minutes after it showed the disconnected calendar: ${(await ended()).at(-1) ?? "the client did not say why"}`);
    await pause(10_000);
  }
  await showsCalendar("disconnected", 10);
  await compose("start");
  await showsCalendar("live", 180);
  if (await firefox() !== well) throw new Error("another Firefox runs after the server came back");
  report(`Passed: with the disconnected calendar shown for ${minutesSince(lostAt)} minutes, the same Firefox ran on, and then showed the live one.`);

  await admin.goto(`${origin}/admin`);
  if (await admin.getByLabel("Password").count()) await signInTestAdministrator(admin);
  const display = Number(/\d+/.exec(await admin.locator(".display-name").first().innerText())?.[0]);
  const timezone = await until("the household's timezone", 10, async () =>
    await kioskText(Number(port), "[data-household-timezone]", "data-household-timezone") || undefined);
  const clockTime = (at: number) => new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  // The kiosk is told of them within 3 minutes, and Firefox is started again within 6 from then: the night ends after that.
  const nightEnds = Math.ceil((Date.now() + 10 * 60_000) / 60_000) * 60_000;
  await setWallIdleSettings(admin, display, { nightHours: { from: clockTime(Date.now() - 3_600_000), to: clockTime(nightEnds) } });
  await until("the kiosk being told of the night hours", 3 * 60, async () =>
    (await inContainer(["sh", "-c", `cat ~${account}/.config/openskyframe-client/idle-settings.json`])).includes(`"to":"${clockTime(nightEnds)}"`) ? true : undefined);
  await inContainer(["pkill", "-KILL", "--uid", account, "--full", "--", "-contentproc.* tab *$"]);
  if (await firefox() !== well) throw new Error("Firefox itself ended with its pages' processes, so nothing is shown of one that runs on");
  await until("the display being powered down in the night hours", 5 * 60, async () => (await displayPower()) === "off" ? true : undefined);
  if ((await ended()).length !== 1) throw new Error("the display was powered down only after Firefox was started again, so nothing is shown of a start behind a dark one");
  dark = watchedDark(nightEnds - 2_000);
  report(`The page processes are killed, and the display has no power. The night ends in ${((nightEnds - Date.now()) / 60_000).toFixed(1)} minutes.`);
  const second = await startedAgain(well, 2, 8 * 60);
  if (second - first < 9.5 * 60_000) throw new Error(`Firefox was ended for its silence again ${((second - first) / 60_000).toFixed(1)} minutes after the first time, and not 10`);
  if (second > nightEnds - 60_000) throw new Error("Firefox was started again too close to the end of the night hours to show anything of them");
  await windowListedInTheDark(second, nightEnds);
  await dark.stayedDark();
  await until("the display being powered up as the night hours end", 60, async () => (await displayPower()) === "on" ? true : undefined);
  await showsCalendar("live", 30);
  const without = (await ownLines(second)).filter(({ line }) => line.includes("labwc listed no window for"));
  if (without.length > 0) throw new Error(`the Firefox started again in the night, behind the display without power, had no window that labwc lists, so kiosk-client ended it and started another: "${without[0]?.line}"`);
  report(`Passed: a Firefox whose pages' processes ended in the night is started again behind the dark screen, which has its calendar ${minutesSince(nightEnds)} minutes after the night ends, with no touch.`);
  console.log("What the client's watch over Firefox and kiosk-client wrote meanwhile:");
  for (const { at, line } of await ownLines(begun)) console.log(`[${((at - begun) / 60_000).toFixed(1)} min] ${line}`);
} catch (error) {
  console.error(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  console.error((await journal().catch(() => "the journal could not be read")).split("\n").slice(-60).join("\n"));
  process.exitCode = 1;
} finally {
  await dark?.end();
  await compose("start").catch(() => undefined);
  await administrator.close();
  rmSync(directory, { recursive: true, force: true });
}
