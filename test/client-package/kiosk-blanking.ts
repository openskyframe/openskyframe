// Blank after idle and wake on touch (#237), checked in the kiosk session that check-kiosk-in-systemd.sh booted in its
// container, never on a household's machine. Playwright drives the kiosk's own Firefox through the stand-in launcher
// that attaches to it over WebDriver BiDi (kiosk-session.ts attach), and every touch is made through the compositor,
// with wlrctl's virtual pointer, so that labwc sees it as it sees a touch: as input to the surface under it, and as
// activity that ends the idle time. What the display's power is, labwc reports to wlopm.
//
//   node test/client-package/kiosk-blanking.ts <BiDi port> <kiosk Firefox launcher> <server address> <certificate authority file> <container>
//
// It expects the household the install check claimed, with wall editing allowed, the kiosk's wall display unpaired and
// no idle time saved on the kiosk's setup screen. In order, it checks that:
//   - the kiosk session started with the default idle time, 10 minutes;
//   - an idle time of 1 minute saved on the setup screen leaves the running session as it was, and the next session
//     start takes it (criterion 6);
//   - the display is reported powered down after 1 minute without input and not before (criterion 1);
//   - a touch over the "Add event" control powers it up (criterion 2) and activates nothing (criterion 3);
//   - an event created by another wall display while the display was blank is shown after the wake with no other
//     touch (criterion 5);
//   - a second touch over the control activates it (criterion 3);
//   - with an idle time of 0, from the next session start, the display stays powered up (criterion 4).
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { firefox, type BrowserContext, type Locator, type Page } from "playwright-core";
import { clientPages, clientPort } from "../../src/client/setup-screen.ts";
import { approveShownPairingCode, launchTrustedFirefox, pairWall, replaceWithNewPage, signInTestAdministrator } from "../browser/support.ts";

const run = promisify(execFile);
const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
const account = "openskyframe-kiosk";
const session = "openskyframe-client-kiosk.service";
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
  const { stdout } = await run("docker", ["exec", container as string, ...args], { timeout: 60_000 });
  return stdout;
}

/** Runs a command in the kiosk session, as the kiosk account, with the session's Wayland display. */
async function inSession(args: string[]) {
  const uid = (await inContainer(["id", "-u", account])).trim();
  const wayland = (await inContainer(["sh", "-c", `cd /run/user/${uid} && ls wayland-* | grep -v lock | head -1`])).trim();
  if (!wayland) throw new Error("the kiosk session has no Wayland display");
  const { stdout } = await run("docker", ["exec", "--user", account, "--env", `XDG_RUNTIME_DIR=/run/user/${uid}`,
    "--env", `WAYLAND_DISPLAY=${wayland}`, container as string, ...args], { timeout: 60_000 });
  return stdout;
}

/** What labwc reports the display's power to be: "on", "off", or each output's when they differ. */
async function displayPower() {
  const modes = (await inSession(["wlopm"])).trim().split("\n").map((line) => line.trim().split(/\s+/).at(-1));
  if (modes.length === 0 || modes.some((mode) => !mode)) throw new Error("labwc reported no output");
  return modes.every((mode) => mode === modes[0]) ? modes[0] as string : modes.join(", ");
}

/** Whether a window of the kiosk session is minimized, as labwc reports it. */
async function windowMinimized() {
  return inSession(["wlrctl", "toplevel", "find", "state:minimized"]).then(() => true, () => false);
}

/** The idle time, in seconds, of the kiosk session's running idle watcher, or nothing when none runs. */
async function runningIdleTimeout() {
  const listed = await inContainer(["pgrep", "--uid", account, "--exact", "--list-full", "swayidle"]).catch(() => "");
  const seconds = /\btimeout (\d+)\b/.exec(listed)?.[1];
  return seconds === undefined ? undefined : Number(seconds);
}

async function until<T>(what: string, seconds: number, read: () => Promise<T | undefined>) {
  const deadline = Date.now() + seconds * 1_000;
  let last: unknown;
  for (;;) {
    try {
      const value = await read();
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() >= deadline) throw new Error(`${what} did not happen within ${seconds} seconds${last ? ` (${last instanceof Error ? last.message : last})` : ""}`);
    await pause(1_000);
  }
}

let attached = 0;
/** Playwright's hold on the kiosk's Firefox, once the kiosk session runs it. */
async function attachKiosk(directory: string) {
  attached += 1;
  return firefox.launchPersistentContext(join(directory, `kiosk-${attached}`), {
    channel: "moz-firefox", executablePath: launcher, headless: true, ignoreHTTPSErrors: false, timeout: 180_000,
  });
}

/** Opens the current month on the kiosk's wall display, paired and allowed to edit. */
async function kioskMonth(context: BrowserContext) {
  const wall = await context.newPage();
  await wall.goto(monthUrl);
  await wall.getByRole("link", { name: "Add event" }).waitFor({ timeout: 60_000 });
  return wall;
}

/** Saves the idle time given on the kiosk's own setup screen, as a household member does there. */
async function saveIdleTime(context: BrowserContext, minutes: number) {
  const setup = await context.newPage();
  await setup.goto(`http://127.0.0.1:${clientPort}${clientPages.setup}`);
  await setup.getByLabel(idleLabel).fill(String(minutes));
  const [reply] = await Promise.all([
    setup.waitForResponse((response) => new URL(response.url()).pathname === clientPages.setup && response.request().method() === "POST"),
    setup.getByRole("button", { name: "Test and save" }).click(),
  ]);
  if (reply.status() !== 200) throw new Error(`the setup screen answered ${reply.status()} to an idle time of ${minutes} minutes`);
  await setup.close();
}

/** Starts the kiosk session again, as a boot does; resolves once labwc answers again. */
async function restartSession(context: BrowserContext) {
  await context.close().catch(() => undefined);
  const since = Math.floor(Date.now() / 1_000) - 1;
  await inContainer(["systemctl", "restart", session]);
  await until("the restarted kiosk session's display answering", 120, async () => (await displayPower()) === "on" ? true : undefined);
  return since;
}

/** Moves the session's pointer, through the compositor, until it is over the centre of the control. */
async function pointAt(wall: Page, control: Locator) {
  await wall.evaluate(`globalThis.kioskPointer = undefined;
    addEventListener("pointermove", (event) => { globalThis.kioskPointer = [event.clientX, event.clientY]; }, { capture: true }); "listening"`);
  const box = await control.boundingBox();
  if (!box) throw new Error("the control is not shown");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const scale = Number(await wall.evaluate("devicePixelRatio")) || 1;
  await inSession(["wlrctl", "pointer", "move", "-100000", "-100000"]);
  let at: [number, number] = [0, 0];
  for (let tries = 0; tries < 6; tries += 1) {
    const [dx, dy] = [Math.round((x - at[0]) * scale), Math.round((y - at[1]) * scale)];
    if (dx !== 0 || dy !== 0) await inSession(["wlrctl", "pointer", "move", String(dx), String(dy)]);
    await pause(300);
    at = JSON.parse(await wall.evaluate("JSON.stringify(globalThis.kioskPointer ?? null)") as string) ?? at;
    if (Math.abs(at[0] - x) <= 2 && Math.abs(at[1] - y) <= 2) break;
  }
  const over = await control.evaluate((element, [px, py]) => element.contains(document.elementFromPoint(px as number, py as number)), at);
  if (!over) throw new Error(`the pointer did not reach the control: it is at ${at.join(", ")}, the control's centre at ${x}, ${y}`);
}

/** Records, in the page, every press and click it receives from now on. */
async function recordPresses(wall: Page) {
  await wall.evaluate(`globalThis.kioskPresses = [];
    for (const type of ["pointerdown", "mousedown", "touchstart", "click"]) addEventListener(type, () => globalThis.kioskPresses.push(type), { capture: true });
    "recording"`);
  return async () => JSON.parse(await wall.evaluate("JSON.stringify(globalThis.kioskPresses ?? null)") as string) as string[] | null;
}

const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-blanking-"));
const contexts: BrowserContext[] = [];
let kiosk: BrowserContext | undefined;
try {
  // The kiosk's wall display paired again, and another wall display that creates an event while the kiosk's is blank.
  const administrator = await launchTrustedFirefox(join(directory, "administrator"), certificateAuthority);
  contexts.push(administrator);
  const admin = await administrator.newPage();
  await admin.goto(origin + "/admin");
  await signInTestAdministrator(admin);
  kiosk = await attachKiosk(directory);
  // The kiosk's client start page opens the saved server's wall page with the address handed over, so the wall page
  // shows the pairing code without the address being entered on it (#305).
  const kioskWall = await kiosk.newPage();
  await kioskWall.goto(`http://127.0.0.1:${clientPort}${clientPages.start}`);
  await approveShownPairingCode(admin, kioskWall);
  await admin.goto(origin + "/admin");
  const otherBrowser = await launchTrustedFirefox(join(directory, "other-wall-display"), certificateAuthority);
  contexts.push(otherBrowser);
  let other = await otherBrowser.newPage();
  await pairWall(admin, other, origin);
  other = await replaceWithNewPage(other, monthUrl);
  report("The kiosk's wall display and another wall display are paired.");

  // Criterion 6: the idle time saved on the setup screen is the next session's.
  const atStart = await until("the kiosk session's idle watcher", 60, runningIdleTimeout);
  if (atStart !== 600) throw new Error(`the kiosk session started with an idle time of ${atStart} seconds, not the default 10 minutes`);
  await saveIdleTime(kiosk, 1);
  const unchanged = await runningIdleTimeout();
  if (unchanged !== 600) throw new Error(`saving an idle time changed the running session's to ${unchanged} seconds`);
  await restartSession(kiosk);
  const restarted = await until("the restarted kiosk session's idle watcher", 60, runningIdleTimeout);
  if (restarted !== 60) throw new Error(`the next session started with an idle time of ${restarted} seconds, not the 1 minute saved`);
  report("Passed: an idle time changed on the setup screen takes effect on the next session start, and not before.");

  // Criterion 1: powered down after the idle time, and not before.
  kiosk = await attachKiosk(directory);
  let wall = await kioskMonth(kiosk);
  const addEvent = wall.getByRole("link", { name: "Add event" });
  await pointAt(wall, addEvent);
  const lastInput = Date.now();
  const presses = await recordPresses(wall);
  let lastOn = 0;
  const blankAfter = await until("the display being reported powered down", 120, async () => {
    const power = await displayPower();
    const elapsed = (Date.now() - lastInput) / 1_000;
    if (power === "on") {
      lastOn = elapsed;
      return undefined;
    }
    if (power !== "off") throw new Error(`labwc reported the display's power as ${power}`);
    return elapsed;
  });
  if (blankAfter < 55) throw new Error(`the display was powered down ${blankAfter} seconds after the last input, before the 1 minute idle time`);
  if (!await windowMinimized()) throw new Error("the wall display's window is still shown on the blank display");
  report(`Passed: the display is reported powered down ${blankAfter.toFixed(0)} seconds after the last input, and was on ${lastOn.toFixed(0)} seconds after it.`);

  // While the display is blank, another wall display creates an event.
  await other.getByRole("link", { name: "Add event" }).click();
  await other.getByLabel("Title").fill(eventTitle);
  await other.getByLabel("Start", { exact: true }).fill(`${today}T15:00`);
  await other.getByLabel("End", { exact: true }).fill(`${today}T16:00`);
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  if (await displayPower() !== "off") throw new Error("the display was powered up before the touch");

  // Criteria 2 and 3: a touch over "Add event" powers the display up and activates nothing.
  await inSession(["wlrctl", "pointer", "click"]);
  await until("the display being reported powered up after the touch", 15, async () => (await displayPower()) === "on" ? true : undefined);
  report("Passed: a touch is followed by the display reported powered up.");
  await until("the wall display's window being shown again", 15, async () => await windowMinimized() ? undefined : true);
  await pause(3_000);
  const received = await presses();
  if (received === null || received.length !== 0) throw new Error(`the waking touch reached the page: it received ${received?.join(", ") ?? "a navigation"}`);
  if (await wall.getByLabel("Title").count() !== 0) throw new Error("the waking touch opened the event form");

  // Criterion 5: current after the wake, with no touch beyond the waking one.
  await wall.getByText(eventTitle, { exact: true }).waitFor({ timeout: 40_000 });
  report("Passed: the event created while the display was blank is shown after the wake, with no touch beyond the waking one.");

  // Criterion 3: a second touch activates the control.
  await pointAt(wall, addEvent);
  await inSession(["wlrctl", "pointer", "click"]);
  await wall.getByLabel("Title").waitFor({ timeout: 15_000 });
  report("Passed: the touch that wakes the display leaves the control under it unactivated, and a second touch activates it.");

  // Criterion 4: with an idle time of 0, from the next session start, the display stays powered up.
  await saveIdleTime(kiosk, 0);
  const since = await restartSession(kiosk);
  kiosk = undefined;
  await until("the kiosk session's idle watcher saying it never blanks the display", 60, async () => {
    const journal = await inContainer(["journalctl", "--unit", session, "--output", "cat", "--no-pager", "--since", `@${since}`]);
    return journal.includes("the display is never blanked") ? true : undefined;
  });
  const watcher = await runningIdleTimeout();
  if (watcher !== undefined) throw new Error(`with the idle time 0, an idle watcher runs with ${watcher} seconds`);
  kiosk = await attachKiosk(directory);
  wall = await kioskMonth(kiosk);
  await pointAt(wall, wall.getByRole("link", { name: "Add event" }));
  const stillOnFrom = Date.now();
  while (Date.now() - stillOnFrom < 90_000) {
    const power = await displayPower();
    if (power !== "on") throw new Error(`with the idle time 0, the display was reported ${power} ${((Date.now() - stillOnFrom) / 1_000).toFixed(0)} seconds after the last input`);
    await pause(2_000);
  }
  report("Passed: with the idle time set to 0, the display stays powered up 90 seconds after the last input.");
} catch (error) {
  console.error(`FAILED: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  await kiosk?.close().catch(() => undefined);
  for (const context of contexts) await context.close().catch(() => undefined);
  rmSync(directory, { recursive: true, force: true });
}
