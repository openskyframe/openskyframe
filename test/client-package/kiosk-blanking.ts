// Blank after idle and wake on touch (#237), checked in the kiosk session that check-kiosk-in-systemd.sh booted in its
// container, never on a household's machine. Playwright drives the kiosk's own Firefox through the stand-in launcher
// that attaches to it over WebDriver BiDi (kiosk-session.ts attach), and every touch is made through the compositor,
// with wlrctl's virtual pointer, so that labwc sees it as it sees a touch: as input to the surface under it, and as
// activity that ends the idle time. What the display's power is, labwc reports to wlopm.
//
//   node test/client-package/kiosk-blanking.ts <BiDi port> <kiosk Firefox launcher> <server address> <certificate authority file> <container>
//
// It expects the household the install check claimed, with wall editing allowed, the kiosk's wall display unpaired and
// the idle time 0 saved for the kiosk account, as check-kiosk-in-systemd.sh saves it so that nothing blanks the display
// before this part. In order, it checks that:
//   - the kiosk session started with no idle watcher, the idle time being 0;
//   - with no idle time saved, the next session start takes the default, 360 minutes (6 hours);
//   - an idle time of 1 minute saved on the setup screen leaves the running session as it was, and the next session
//     start takes it (criterion 6);
//   - the display is reported powered down after 1 minute without input and not before (criterion 1), the minute
//     counted from the last move of the pointer onto the control, the display woken first in case the restarted
//     session's own idle minute ran out before that move;
//   - a touch over the "Add event" control powers it up (criterion 2) and activates nothing (criterion 3), and neither
//     does a second touch straight after it, while the window is still hidden as the panel lights up (#90): the window
//     is shown again only once 1 second passes with no input;
//   - an event created by another wall display while the display was blank is shown after the wake with no other
//     touch (criterion 5);
//   - a second touch over the control activates it (criterion 3);
//   - with an idle time of 0, from the next session start, the display stays powered up (criterion 4).
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { firefox, type BrowserContext } from "playwright-core";
import { clientPages, clientPort } from "../../src/client/setup-screen.ts";
import { approveShownPairingCode, launchTrustedFirefox, pairWall, signInTestAdministrator } from "../browser/support.ts";
import {
  commandFailure, displayAwake, displayPower, kioskAccount as account, kioskSessionUnit as session, kioskWindowLoaded, kioskWindows,
  listedWindows, oneKioskWindow, pause, pointAt, recordPresses, runningIdleTimeout, until, windowMinimized, within, type KioskShell,
} from "./kiosk-display.ts";

const run = promisify(execFile);
const idleLabel = "Blank the display after this many idle minutes";
const eventTitle = "Created while the display was blank";

const [portText, launcher, address, certificateAuthority, container] = process.argv.slice(2);
if (!Number.isInteger(Number(portText)) || !launcher || !address || !certificateAuthority || !container) {
  console.error("Usage: node test/client-package/kiosk-blanking.ts <BiDi port> <kiosk Firefox launcher> <server address> <certificate authority file> <container>");
  process.exit(2);
}
const origin = new URL(address).origin;
const today = new Date().toISOString().slice(0, 10);
const monthUrl = `${origin}/wall/calendar?month=${today.slice(0, 7)}`;
const report = (line: string) => console.log(line);

/** Runs a command in the container as root, and resolves with what it printed. */
async function inContainer(args: string[]) {
  const { stdout } = await run("docker", ["exec", container as string, ...args], { timeout: 60_000, killSignal: "SIGKILL" });
  return stdout;
}

/** Runs a command in the kiosk session, as the kiosk account, with the session's Wayland display. */
async function inSession(args: string[]) {
  const uid = (await inContainer(["id", "-u", account])).trim();
  const wayland = (await inContainer(["sh", "-c", `cd /run/user/${uid} && ls wayland-* | grep -v lock | head -1`])).trim();
  if (!wayland) throw new Error("the kiosk session has no Wayland display");
  const { stdout } = await run("docker", ["exec", "--user", account, "--env", `XDG_RUNTIME_DIR=/run/user/${uid}`,
    "--env", `WAYLAND_DISPLAY=${wayland}`, container as string, ...args], { timeout: 60_000, killSignal: "SIGKILL" });
  return stdout;
}

/** The kiosk session, reached through the container. */
const shell: KioskShell = { asRoot: inContainer, inSession };

/** What the kiosk session's unit and the programs of its login session wrote to the journal since the time given. */
async function sessionJournal(since: number) {
  const uid = (await inContainer(["id", "-u", account])).trim();
  const read = (match: string[]) => inContainer(["journalctl", ...match, "--output", "cat", "--no-pager", "--since", `@${since}`]);
  return (await read(["--unit", session])) + (await read([`_UID=${uid}`]));
}

/**
 * What the session reports about its display, for a failure message: its power now, the windows labwc lists and whether
 * one is minimized, and what display-power wrote to the journal since the time given.
 */
async function blankingState(since: number) {
  const power = await displayPower(shell).catch((error) => `unknown (${error instanceof Error ? error.message : error})`);
  const windows = await kioskWindows(shell);
  const minimized = await windowMinimized(shell).then((some) => `${some ? "one or more of them" : "none of them"} minimized`,
    (error) => error instanceof Error ? error.message : String(error));
  const said = (await sessionJournal(since).catch(() => "")).split("\n").filter((line) => line.startsWith("display-power:"));
  return `the display is now reported ${power}, ${listedWindows(windows)},`
    + ` ${minimized}, and display-power wrote`
    + ` ${said.length ? said.map((line) => `"${line}"`).join(", ") : "nothing"}`;
}

/** Removes the saved idle time from the kiosk account's configuration, keeping the saved server address. */
async function forgetIdleTime() {
  const script = `const f = require("os").homedir() + "/.config/openskyframe-client/client.json"; const c = JSON.parse(require("fs").readFileSync(f, "utf8")); delete c.idleMinutes; require("fs").writeFileSync(f, JSON.stringify(c))`;
  await inContainer(["su", "--shell", "/bin/sh", "--command", `/usr/lib/openskyframe-client/node/bin/node -e '${script}'`, account]);
}

/**
 * What the kiosk session's processes show, for a failure message, each reading bounded: the Wayland sockets of the kiosk
 * account, labwc and each Firefox that is not a content process with its state, kernel wait and seconds running, and
 * the newest such Firefox's Wayland display and number of child processes. It tells a Firefox that never mapped a
 * window from a listing of the windows that failed.
 */
async function sessionProcesses() {
  const script = [
    `uid=$(id -u ${account})`,
    `echo "Wayland sockets: $(timeout -s KILL 5 ls -l /run/user/$uid/wayland-* 2>&1 | tr -s ' ' | tr '\\n' ';')"`,
    `timeout -s KILL 5 ps -u ${account} -o pid,stat,wchan:32,etimes,args --sort=start_time 2>&1`
      + ` | awk 'NR == 1 || (/labwc|firefox-esr/ && !/-contentproc/)' | cut -c1-200`,
    `newest=$(timeout -s KILL 5 ps -u ${account} -o pid=,args= --sort=start_time | awk '/firefox-esr/ && !/-contentproc/ { pid = $1 } END { print pid }')`,
    `if [ -n "$newest" ]; then`
      + ` echo "newest firefox-esr, $newest: $(timeout -s KILL 5 tr '\\0' '\\n' < /proc/$newest/environ 2>&1 | grep '^WAYLAND_DISPLAY=' || echo 'no WAYLAND_DISPLAY'),`
      + ` $(timeout -s KILL 5 ps --ppid $newest --no-headers | wc -l) child process(es)";`
      + ` else echo "no firefox-esr runs"; fi`,
  ].join("\n");
  return within(30, "reading the kiosk session's processes", inContainer(["sh", "-c", script]));
}

let attached = 0;
/**
 * Playwright's hold on the kiosk's Firefox, once the kiosk session runs it and its own window has loaded a page of
 * OpenSkyframe's (kioskWindowLoaded). After a restart, given the time it began, the wait also needs the restarted
 * session's Firefox to have said it listens for WebDriver BiDi since then, so that nothing of the last session's can end
 * it; restartSession has already waited for the last session to end, so the windows labwc lists are the restarted
 * session's.
 */
async function attachKiosk(directory: string, restartedSince?: number) {
  await kioskWindowLoaded(shell, 120, async () => {
    if (restartedSince !== undefined && !(await sessionJournal(restartedSince)).includes("WebDriver BiDi listening")) {
      throw new Error("the restarted session's Firefox has not said it listens for WebDriver BiDi");
    }
  });
  attached += 1;
  return firefox.launchPersistentContext(join(directory, `kiosk-${attached}`), {
    channel: "moz-firefox", executablePath: launcher, headless: true, ignoreHTTPSErrors: false, timeout: 180_000,
  });
}

/**
 * Opens the current month on the kiosk's wall display, paired and allowed to edit, in the session's one window. A page
 * opened with newPage would be a window of its own too, which display-power would minimize and show again beside it.
 */
async function kioskMonth(context: BrowserContext) {
  const wall = await oneKioskWindow(shell, context, `OpenSkyframe kiosk check ${process.pid}-${attached}`);
  // The month is opened again until it stays, in case a navigation of the page's own aborts or replaces it.
  for (let tries = 1; ; tries += 1) {
    try {
      await wall.goto(monthUrl);
      await wall.getByRole("link", { name: "Add event" }).waitFor({ timeout: 60_000 });
      return wall;
    } catch (error) {
      if (tries === 3) throw new Error(`the kiosk's window did not stay on the month: it shows ${wall.url()} (${error instanceof Error ? error.message : error})`);
      await pause(2_000);
    }
  }
}

/**
 * Saves the idle time given on the kiosk's own setup screen, as a household member does there: the field focused, what
 * it holds deleted key by key, and the new time typed. It does not rely on the field's text being selected, which the
 * kiosk's Firefox did not always do, so that a time typed after the saved one was saved instead (101 for 1 after 10).
 */
async function saveIdleTime(context: BrowserContext, minutes: number) {
  const setup = await within(30, "opening a page for the setup screen", context.newPage());
  await setup.goto(`http://127.0.0.1:${clientPort}${clientPages.setup}`);
  const field = setup.getByLabel(idleLabel);
  await field.focus();
  await field.press("End");
  for (let held = (await field.inputValue()).length; held > 0; held -= 1) await field.press("Backspace");
  if (await field.inputValue() !== "") throw new Error(`the idle time field still holds ${await field.inputValue()} after what it held was deleted`);
  await field.pressSequentially(String(minutes));
  if (await field.inputValue() !== String(minutes)) throw new Error(`the idle time field holds ${await field.inputValue()} after ${minutes} was typed into it`);
  const [reply] = await Promise.all([
    setup.waitForResponse((response) => new URL(response.url()).pathname === clientPages.setup && response.request().method() === "POST"),
    setup.getByRole("button", { name: "Test and save" }).click(),
  ]);
  if (reply.status() !== 200) throw new Error(`the setup screen answered ${reply.status()} to an idle time of ${minutes} minutes`);
  await within(30, "closing the setup screen's page", setup.close());
}

/** The kiosk account's login sessions, as logind lists them, the user manager's left out. */
async function kioskLogins() {
  const listed = await inContainer(["loginctl", "list-sessions", "--no-legend"]);
  return listed.split("\n").map((line) => line.trim().split(/\s+/)).filter((columns) => columns[2] === account && columns[5] === "user");
}

/**
 * Starts the kiosk session again, as a boot does; resolves once labwc answers again and the last session has ended,
 * none of its programs left behind beside the new session's.
 */
async function restartSession(context: BrowserContext) {
  // Restarting the session ends this Firefox in any case, so a close that does not finish in time is left behind.
  await within(60, "closing Playwright's hold on the kiosk's Firefox", context.close()).catch(() => undefined);
  const since = Math.floor(Date.now() / 1_000) - 1;
  await inContainer(["systemctl", "restart", session]);
  await until("the restarted kiosk session's display answering", 120, async () => (await displayPower(shell)) === "on" ? true : undefined);
  await until("the last kiosk session ending, leaving one login session of the kiosk account", 60, async () => {
    const logins = await kioskLogins();
    if (logins.length === 1) return true;
    throw new Error(`the kiosk account has ${logins.length} login sessions: ${logins.map((columns) => columns.join(" ")).join("; ")}`);
  });
  return since;
}

const partStart = Math.floor(Date.now() / 1_000) - 1;
const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-blanking-"));
const contexts: BrowserContext[] = [];
let kiosk: BrowserContext | undefined;
try {
  // The kiosk's wall display paired again, and another wall display that creates an event while the kiosk's is blank.
  const administrator = await launchTrustedFirefox(join(directory, "administrator"), certificateAuthority);
  contexts.push(administrator);
  const admin = await within(30, "opening the administrator's page", administrator.newPage());
  await admin.goto(origin + "/admin");
  await signInTestAdministrator(admin);
  kiosk = await attachKiosk(directory);
  // The kiosk's client start page opens the saved server's wall page with the address handed over, so the wall page
  // shows the pairing code without the address being entered on it (#305).
  const kioskWall = await within(30, "opening a page in the kiosk's Firefox", kiosk.newPage());
  await kioskWall.goto(`http://127.0.0.1:${clientPort}${clientPages.start}`);
  await approveShownPairingCode(admin, kioskWall);
  await admin.goto(origin + "/admin");
  const otherBrowser = await launchTrustedFirefox(join(directory, "other-wall-display"), certificateAuthority);
  contexts.push(otherBrowser);
  const paired = await within(30, "opening the other wall display's page", otherBrowser.newPage());
  await pairWall(admin, paired, origin);
  // As replaceWithNewPage does, with each call bounded.
  const other = await within(30, "opening the other wall display's month page", otherBrowser.newPage());
  await within(30, "closing the other wall display's pairing page", paired.close());
  await other.goto(monthUrl);
  report("The kiosk's wall display and another wall display are paired.");

  // The parts before this one ran with the idle time 0.
  const atStart = await runningIdleTimeout(shell);
  if (atStart !== undefined) throw new Error(`the kiosk session, started with the idle time 0, runs an idle watcher with ${atStart} seconds`);

  // With no idle time saved, the session blanks after 360 minutes (6 hours).
  await forgetIdleTime();
  let restarted = await restartSession(kiosk);
  const byDefault = await until("the restarted kiosk session's idle watcher", 60, () => runningIdleTimeout(shell));
  if (byDefault !== 21600) throw new Error(`with no idle time saved, the session started with an idle time of ${byDefault} seconds, not the default 360 minutes`);
  report("Passed: with no idle time saved, the kiosk session blanks the display after 360 minutes.");

  // Criterion 6: the idle time saved on the setup screen is the next session's.
  kiosk = await attachKiosk(directory, restarted);
  await saveIdleTime(kiosk, 1);
  const unchanged = await runningIdleTimeout(shell);
  if (unchanged !== 21600) throw new Error(`saving an idle time changed the running session's to ${unchanged} seconds`);
  restarted = await restartSession(kiosk);
  const saved = await until("the restarted kiosk session's idle watcher", 60, () => runningIdleTimeout(shell));
  if (saved !== 60) throw new Error(`the next session started with an idle time of ${saved} seconds, not the 1 minute saved`);
  report("Passed: an idle time changed on the setup screen takes effect on the next session start, and not before.");

  // Criterion 1: powered down after the idle time, and not before.
  kiosk = await attachKiosk(directory, restarted);
  let wall = await kioskMonth(kiosk);
  const addEvent = wall.getByRole("link", { name: "Add event" });
  await displayAwake(shell);
  await pointAt(shell, wall, addEvent);
  const lastInput = Date.now();
  const presses = await recordPresses(wall);
  let lastOn = 0;
  const blankAfter = await until("the display being reported powered down", 120, async () => {
    const power = await displayPower(shell);
    const elapsed = (Date.now() - lastInput) / 1_000;
    if (power === "on") {
      lastOn = elapsed;
      return undefined;
    }
    if (power !== "off") throw new Error(`labwc reported the display's power as ${power}`);
    return elapsed;
  });
  if (blankAfter < 55) throw new Error(`the display was powered down ${blankAfter} seconds after the last input, before the 1 minute idle time`);
  if (!await windowMinimized(shell)) throw new Error("the wall display's window is still shown on the blank display");
  report(`Passed: the display is reported powered down ${blankAfter.toFixed(0)} seconds after the last input, and was on ${lastOn.toFixed(0)} seconds after it.`);

  // While the display is blank, another wall display creates an event.
  await other.getByRole("link", { name: "Add event" }).click();
  await other.getByLabel("Title").fill(eventTitle);
  await other.getByLabel("Start", { exact: true }).fill(`${today}T15:00`);
  await other.getByLabel("End", { exact: true }).fill(`${today}T16:00`);
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  if (await displayPower(shell) !== "off") throw new Error("the display was powered up before the touch");

  // Criteria 2 and 3: a touch over "Add event" powers the display up and activates nothing. A second touch follows
  // at once, as a touch made while the panel is still lighting up, which on the reference hardware reached the page
  // (#90): the window stays hidden until 1 second passes with no input, so this touch too lands where no window is.
  const wakingTouch = Date.now();
  await inSession(["wlrctl", "pointer", "click"]);
  await inSession(["wlrctl", "pointer", "click"]);
  const lastTouch = Date.now();
  const between = (lastTouch - wakingTouch) / 1_000;
  if (between >= 1) throw new Error(`the second touch came ${between.toFixed(1)} seconds after the waking touch, too late to fall while the window is hidden; ${await blankingState(partStart)}`);
  await until("the display being reported powered up after the touch", 15, async () => (await displayPower(shell)) === "on" ? true : undefined);
  report("Passed: a touch is followed by the display reported powered up.");
  await until("the wall display's window being shown again", 20, async () => await windowMinimized(shell) ? undefined : true);
  const hiddenFor = (Date.now() - lastTouch) / 1_000;
  if (hiddenFor < 0.8) throw new Error(`the wall display's window was shown again ${hiddenFor.toFixed(1)} seconds after the last touch, before 1 second without input`);
  report(`Passed: a second touch ${between.toFixed(1)} seconds after the waking one, while the window is hidden, lands on no page, and the window is shown again ${hiddenFor.toFixed(1)} seconds after the last touch.`);
  await pause(3_000);
  const received = await presses();
  if (received === null || received.length !== 0) throw new Error(`the waking touch, or the touch after it while the window was hidden, reached the page: it received ${received?.join(", ") ?? "a navigation"}`);
  if (await within(10, "counting the event form's title fields", wall.getByLabel("Title").count()) !== 0) throw new Error("the waking touch opened the event form");

  // Criterion 5: current after the wake, with no touch beyond the waking one.
  // Found as the browser tests find an event: in its date's cell of the month calendar, as the wall page's widgets may
  // name it too.
  await wall.getByRole("cell").filter({ has: wall.locator(`time.day-number[datetime="${today}"]`) })
    .getByText(eventTitle, { exact: true }).waitFor({ timeout: 40_000 });
  report("Passed: the event created while the display was blank is shown after the wake, with no touch beyond the waking one.");

  // Criterion 3: a second touch activates the control.
  await pointAt(shell, wall, addEvent);
  await inSession(["wlrctl", "pointer", "click"]);
  await wall.getByLabel("Title").waitFor({ timeout: 15_000 });
  report("Passed: the touch that wakes the display leaves the control under it unactivated, and a second touch activates it.");

  // Criterion 4: with an idle time of 0, from the next session start, the display stays powered up.
  await saveIdleTime(kiosk, 0);
  const since = await restartSession(kiosk);
  kiosk = undefined;
  await until("the kiosk session's idle watcher saying it never blanks the display", 60, async () =>
    (await sessionJournal(since)).includes("the display is never blanked") ? true : undefined);
  const watcher = await runningIdleTimeout(shell);
  if (watcher !== undefined) throw new Error(`with the idle time 0, an idle watcher runs with ${watcher} seconds`);
  kiosk = await attachKiosk(directory, since);
  wall = await kioskMonth(kiosk);
  await pointAt(shell, wall, wall.getByRole("link", { name: "Add event" }));
  const stillOnFrom = Date.now();
  while (Date.now() - stillOnFrom < 90_000) {
    const power = await displayPower(shell);
    if (power !== "on") throw new Error(`with the idle time 0, the display was reported ${power} ${((Date.now() - stillOnFrom) / 1_000).toFixed(0)} seconds after the last input`);
    await pause(2_000);
  }
  report("Passed: with the idle time set to 0, the display stays powered up 90 seconds after the last input.");
} catch (error) {
  console.error(`FAILED: ${error instanceof Error ? error.message : error}`);
  console.error(`When it failed, ${await blankingState(partStart).catch((reason) => `the session's state could not be read (${reason instanceof Error ? reason.message : reason})`)}.`);
  console.error(`The kiosk session's processes then:\n${(await sessionProcesses().catch((reason) => commandFailure("reading them", reason))).trim()}`);
  process.exitCode = 1;
} finally {
  if (kiosk) await within(60, "closing Playwright's hold on the kiosk's Firefox", kiosk.close()).catch(() => undefined);
  for (const context of contexts) await within(60, "closing a Firefox of the check's", context.close()).catch(() => undefined);
  rmSync(directory, { recursive: true, force: true });
}
