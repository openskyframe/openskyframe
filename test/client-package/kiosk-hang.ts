// A Firefox that hangs in the kiosk session, and one that is well and silent (#512), run by check-kiosk-in-systemd.sh
// with KIOSK_CHECK=hang, on CI's runners only. It follows the install check, with the setup screen's idle time 0 and the
// kiosk waiting for approval, and does nothing to the display: no touch is made from its start to its end. It checks that
//   - Firefox stopped (SIGSTOP) after its page was heard is ended and started again within 8 minutes, and the calendar
//     shows, the display still paired;
//   - with the server lost for longer than the silence that ends a Firefox, the same Firefox shows the disconnected
//     calendar, and the live one once the server is back;
//   - in the night hours, with the screen off, Firefox whose pages' own processes were killed is ended and started again,
//     within the pause that follows the first time, with the screen off until the night ends and the calendar shown then.
// The time from the last sign of life is 5 minutes (src/client/firefox-watch.ts), so this takes about 25 minutes.
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { launchTrustedFirefox, setWallIdleSettings, signInTestAdministrator } from "../browser/support.ts";
import { kioskShows, kioskText } from "./kiosk-session.ts";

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

/** Waits until the kiosk shows the live calendar, or the disconnected one. */
async function showsCalendar(which: "live" | "disconnected", seconds: number) {
  return until(`the kiosk showing the ${which} calendar`, seconds, async () => {
    const { url } = await kioskShows(Number(port), `${origin}/wall/calendar`, 1);
    if (new URL(url).searchParams.has("disconnected") === (which === "disconnected")) return true;
    throw new Error(`it shows ${url}`);
  });
}

/** Waits until the client has ended the Firefox given for its silence and another runs. */
async function startedAgain(hung: string, times: number, seconds: number) {
  const from = Date.now();
  await until(`Firefox ${hung} being ended and another started`, seconds, async () => {
    const now = await firefox();
    return now !== undefined && now !== hung ? true : undefined;
  });
  const said = await ended();
  if (said.length !== times) throw new Error(`the journal says ${said.length} times, not ${times}, that Firefox was ended for its silence:\n${said.join("\n")}`);
  console.log(`Firefox ${hung} was ended and started again ${minutesSince(from)} minutes later: ${said.at(-1)}`);
}

const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-hang-"));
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

  const stopped = await until("the kiosk's Firefox running", 10, firefox);
  // A first sign of life within seconds of the page before it may be left out, and the next comes a minute later.
  await pause(70_000);
  await inContainer(["kill", "-STOP", stopped]);
  await startedAgain(stopped, 1, 8 * 60);
  await showsCalendar("live", 120);
  console.log("Passed: a Firefox that was stopped is ended and started again, and the calendar shows, still paired, with no touch.");

  const well = await until("the kiosk's Firefox running", 10, firefox);
  await compose("stop");
  const lostAt = Date.now();
  await showsCalendar("disconnected", 90);
  while (Date.now() - lostAt < 8 * 60_000) {
    if (await firefox() !== well) throw new Error(`Firefox ${well} was ended ${minutesSince(lostAt)} minutes after the server was lost: ${(await ended()).at(-1) ?? "the client did not say why"}`);
    await pause(10_000);
  }
  await showsCalendar("disconnected", 10);
  await compose("start");
  await showsCalendar("live", 180);
  if (await firefox() !== well) throw new Error("another Firefox runs after the server came back");
  console.log(`Passed: with the server lost for ${minutesSince(lostAt)} minutes, the same Firefox showed the disconnected calendar, and then the live one.`);

  await admin.goto(`${origin}/admin`);
  if (await admin.getByLabel("Password").count()) await signInTestAdministrator(admin);
  const display = Number(/\d+/.exec(await admin.locator(".display-name").first().innerText())?.[0]);
  const timezone = await until("the household's timezone", 10, async () =>
    await kioskText(Number(port), "[data-household-timezone]", "data-household-timezone") || undefined);
  const clockTime = (at: number) => new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  // Dark by 3 minutes from now, silent for 5 from then, and started again within one more: the night ends after that.
  const nightEnds = Math.ceil((Date.now() + 14 * 60_000) / 60_000) * 60_000;
  await setWallIdleSettings(admin, display, { nightHours: { from: clockTime(Date.now() - 3_600_000), to: clockTime(nightEnds) } });
  await until("the display being powered down in the night hours", 5 * 60, async () => (await displayPower()) === "off" ? true : undefined);
  await inContainer(["pkill", "-KILL", "--uid", account, "--full", "--", "-contentproc.* tab *$"]);
  if (await firefox() !== well) throw new Error("Firefox itself ended with its pages' processes, so nothing is shown of one that runs on");
  let lit = false;
  const watching = (async () => {
    while (Date.now() < nightEnds - 2_000 && !lit) {
      lit = (await displayPower()) === "on";
      await pause(2_000);
    }
  })();
  await startedAgain(well, 2, 8 * 60);
  if (Date.now() > nightEnds - 60_000) throw new Error("Firefox was started again too close to the end of the night hours to show anything of them");
  await watching;
  if (lit) throw new Error("the display was powered up in the night hours, as Firefox was started again");
  await until("the display being powered up as the night hours end", 60, async () => (await displayPower()) === "on" ? true : undefined);
  await showsCalendar("live", 30);
  console.log(`Passed: a Firefox whose pages' processes ended in the night is started again behind the dark screen, which has its calendar ${minutesSince(nightEnds)} minutes after the night ends, with no touch.`);
} catch (error) {
  console.error(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  console.error((await journal().catch(() => "the journal could not be read")).split("\n").slice(-60).join("\n"));
  process.exitCode = 1;
} finally {
  await compose("start").catch(() => undefined);
  await administrator.close();
  rmSync(directory, { recursive: true, force: true });
}
