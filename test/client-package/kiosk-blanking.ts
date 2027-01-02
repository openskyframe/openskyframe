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
// before this part; and the server at a private address of the machine, as it is on a household's network, since what
// Firefox lets a page of one address space send to another is a part of what is checked. In order, it checks that:
//   - the display was never blanked in the parts before, the idle time being 0 and no idle settings remembered: the
//     pairing that the install check revoked took them with it;
//   - with no idle time saved, the next session start takes the default, 360 minutes (6 hours); and an idle time of 1
//     minute saved on the setup screen leaves the running session as it was, and the next session start takes it;
//   - while the wall display is not paired, the display is reported powered down after that minute without input and not
//     before, and a touch powers it up;
//   - approved while its screen has no power, from the list of waiting displays or by its typed code, the wall display is
//     powered up with its calendar shown, with no touch, and is not powered down by the time before (#513, kiosk-approval.ts);
//   - once paired, the wall page's idle settings reach the client's page server, under the page's own policy and with
//     nobody asked, as does a request with a preflight (#405);
//   - when the page goes dark, 360 minutes after a last touch set back that far, the display is reported powered down
//     within 1 second, and not by the session's backstop (#405);
//   - a client whose window is hidden while the display is blank, for 75 seconds counted from the blank, longer than the
//     kiosk session gives a client to show its window, is not taken for one without a window and started again (#421);
//   - a touch over the "Add event" control powers the display up and activates nothing, and neither does a second touch
//     straight after it, while the window is still hidden as the panel lights up (#90): the window is shown again only
//     once 1 second passes with no input. The page may load itself again meanwhile, for its changed calendar, which is
//     told from a touch by what it recorded (page-record.ts);
//   - an event created while the display was blank is shown with no touch beyond the waking one, and a second touch over
//     the control activates it;
//   - in the event form that touch opens, a tap on each kind of field brings up the on-screen keyboard or is answered by a
//     control of the form's own (#570, kiosk-fields.ts);
//   - when the administrator changes the wall display to Screensaver only while its screen is off, the page says that it
//     is awake, and with no input the display is on, the window shown and the page visible; the changed settings reach the
//     client (#366, #405);
//   - with night hours that the administrator gives the wall display, and no input, the page has the display powered down
//     two idle minutes later, and as they end, by the household's clock, the hidden page has it powered up, with the
//     window shown and the page visible (#367);
//   - with still no input, and Firefox stopped, the backstop powers the display down again, by the remembered night hours
//     in the timezone the page said, and not in the machine's own (#367). That the backstop goes by the remembered dark
//     time and its margin too is left to the table of times, test/display-backstop.test.ts;
//   - with Firefox stopped in the night, after the page went dark, the backstop powers the display up as the night hours
//     end (#367), and what is on the screen then is reported; and a Firefox that the session starts in place of the
//     stopped one powers the display up, as a touch does (#405).
// Last, it reports whether a page's screen wake lock keeps the session from counting as idle, and whether it does once
// the lock is released. That is a finding for ADR-0017, not a check: either answer passes.
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { firefox, type BrowserContext, type Locator, type Page } from "playwright-core";
import { clientPages, clientPort } from "../../src/client/setup-screen.ts";
import { approvedInTheDark } from "./kiosk-approval.ts";
import { everyKindOfFieldAnswersATap } from "./kiosk-fields.ts";
import { keyboardState, sessionProcessesScript } from "./kiosk-state.ts";
import { reachedByTouch, recordPage, toldRecord, type PageRecord } from "./page-record.ts";
import { launchTrustedFirefox, pairWall, setWallIdleSettings, signInTestAdministrator } from "../browser/support.ts";

const run = promisify(execFile);
const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/**
 * Settles as the call given does, or fails once the seconds given have passed, naming the call. Playwright's evaluate,
 * newPage and close take no timeout, and a page.close that Firefox never answered held the check for 14 minutes, until
 * the check's own time limit ended it (CI run 48666415949), so every such call is bounded here.
 */
async function within<T>(seconds: number, what: string, call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${seconds} seconds`)), seconds * 1_000);
  });
  try {
    return await Promise.race([call, expired]);
  } finally {
    clearTimeout(timer);
  }
}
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
  const { stdout } = await run("docker", ["exec", container as string, ...args], { timeout: 60_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 });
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

/**
 * wlopm, run while display-power changes nothing. labwc lets one program at a time have an output's power, and wlopm 0.1.0
 * exits with 0 when it is refused: a reading at the moment of a change almost certainly made the change fail (CI run 52599879703), and a
 * reading that is refused calls the display off, whatever it is.
 */
const wlopm = 'flock --wait 30 "$XDG_RUNTIME_DIR/openskyframe-display-power.lock" wlopm';

/** What labwc reports the display's power to be: "on", "off", or each output's when they differ. */
async function displayPower() {
  const modes = (await inSession(["sh", "-c", wlopm])).trim().split("\n").map((line) => line.trim().split(/\s+/).at(-1));
  if (modes.length === 0 || modes.some((mode) => !mode)) throw new Error("labwc reported no output");
  return modes.every((mode) => mode === modes[0]) ? modes[0] as string : modes.join(", ");
}

/** Whether a window of the kiosk session is minimized, as labwc reports it. */
async function windowMinimized() {
  return inSession(["wlrctl", "toplevel", "find", "state:minimized"]).then(() => true, () => false);
}

/** What the kiosk session's unit and the programs of its login session wrote to the journal since the time given. */
async function sessionJournal(since: number) {
  const uid = (await inContainer(["id", "-u", account])).trim();
  const read = (match: string[]) => inContainer(["journalctl", ...match, "--output", "cat", "--no-pager", "--since", `@${since}`]);
  return (await read(["--unit", session])) + (await read([`_UID=${uid}`]));
}

/** The idle times the session's backstop has said it blanks the display after, since the time given, while no wall page has sent it any. */
async function setupIdleTimes(since: number) {
  return [...(await sessionJournal(since)).matchAll(/^kiosk-idle: until a wall page has sent its idle settings, the display is blanked after (\d+) idle minutes\./gm)].map((said) => Number(said[1]));
}

/** What a file of the kiosk account's holds, by its path from the account's home, or nothing when it is not there. */
async function kioskFile(path: string) {
  return (await inContainer(["su", "--shell", "/bin/sh", "--command", `cat ${path} 2>/dev/null || true`, account])).trim() || undefined;
}
const rememberedSettings = () => kioskFile("~/.config/openskyframe-client/idle-settings.json");
/** What the client's page server has noted of the wall page, for the backstop. */
const notedOfPage = () => kioskFile("/run/user/$(id -u)/openskyframe-client/idle-link.json");

/**
 * Why a command failed, for a failure message: its exit status, or the signal that ended it, and the first lines of what
 * it wrote to stderr, or the error's own message when it wrote nothing there.
 */
function commandFailure(command: string, error: unknown) {
  const failed = (error ?? {}) as { code?: unknown; signal?: unknown; stderr?: unknown };
  const status = typeof failed.code === "number" ? `exit status ${failed.code}`
    : failed.signal ? `ended by ${String(failed.signal)}` : failed.code ? String(failed.code) : "";
  const stderr = typeof failed.stderr === "string"
    ? failed.stderr.trim().split("\n").filter(Boolean).slice(0, 3).map((line) => line.slice(0, 200)).join(" / ") : "";
  const said = stderr || (error instanceof Error ? error.message.split("\n")[0] : String(error));
  return `${command} failed: ${[status, said].filter(Boolean).join(", ")}`;
}

/**
 * The lines wlrctl lists for labwc's windows, with why the listing failed when it did. A failed listing lists no window,
 * so it ends no wait; its failure is kept so that a message about the windows can tell it from an empty list.
 */
type Listing = string[] & { failure?: string };
async function toplevelListing(): Promise<Listing> {
  try {
    return (await inSession(["wlrctl", "toplevel", "list"])).split("\n").filter(Boolean);
  } catch (error) {
    return Object.assign([] as string[], { failure: commandFailure("wlrctl toplevel list", error) });
  }
}

/** What labwc lists, for a failure message: its windows, or why they could not be listed. */
function listedWindows(windows: Listing) {
  if (windows.failure) return `labwc's windows could not be listed (${windows.failure})`;
  return `labwc lists ${windows.length} window(s)${windows.length ? ` (${windows.join("; ")})` : ""}`;
}

/**
 * What the session reports about its display, for a failure message, each reading by its name and asked on its own: its
 * power now, the windows labwc lists and whether one is minimized, the idle settings remembered, what the page server
 * noted of the wall page, the machine's uptime that this is told in, and what the page server, the backstop and
 * display-power wrote to the journal since the time given.
 */
function blankingReadings(since: number): Record<string, Promise<string>> {
  return {
    "the display's power": displayPower(),
    "the windows": toplevelListing().then(listedWindows),
    "whether a window is minimized": windowMinimized().then((minimized) => minimized ? "one or more are" : "none is, or labwc did not say"),
    "the remembered idle settings": rememberedSettings().then((read) => read ?? "none"),
    "what the page server noted of the page": notedOfPage().then((read) => read ?? "nothing"),
    "the machine's uptime in seconds": inContainer(["cut", "-d ", "-f1", "/proc/uptime"]).then((read) => read.trim()),
    "the journal's last lines of the display": sessionJournal(since).then((journal) =>
      journal.split("\n").filter((line) => /^(?:display-power|kiosk-idle|openskyframe-client):/.test(line)).slice(-40).map((line) => `\n  ${line}`).join("") || "none"),
  };
}

/** The same in one text, once every reading is there. */
async function blankingState(since: number) {
  const read = await Promise.all(Object.entries(blankingReadings(since)).map(async ([name, reading]) =>
    `${name}: ${await reading.catch((error) => commandFailure("reading it", error))}`));
  return read.join("; ");
}

/** The process number of the kiosk's Firefox. */
async function kioskFirefox() {
  return (await inContainer(["pgrep", "--oldest", "--uid", account, "--exact", "firefox-esr"])).trim();
}

/** Removes the saved idle time from the kiosk account's configuration, keeping the saved server address. */
async function forgetIdleTime() {
  const script = `const f = require("os").homedir() + "/.config/openskyframe-client/client.json"; const c = JSON.parse(require("fs").readFileSync(f, "utf8")); delete c.idleMinutes; require("fs").writeFileSync(f, JSON.stringify(c))`;
  await inContainer(["su", "--shell", "/bin/sh", "--command", `/usr/lib/openskyframe-client/node/bin/node -e '${script}'`, account]);
}

/**
 * Reads until the reading gives a value, for the seconds given. One reading is itself bounded, to the time left and 10
 * seconds more, so that a call in it that never settles cannot hold the wait past its time.
 */
async function until<T>(what: string, seconds: number, read: () => Promise<T | undefined>) {
  const deadline = Date.now() + seconds * 1_000;
  let last: unknown;
  for (;;) {
    try {
      const value = await within(Math.ceil(Math.max(0, deadline - Date.now()) / 1_000) + 10, `a reading of ${what}`, read());
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() >= deadline) throw new Error(`${what} did not happen within ${seconds} seconds${last ? ` (${last instanceof Error ? last.message : last})` : ""}`);
    await pause(1_000);
  }
}

/**
 * What the kiosk session's processes show, for a failure message, each reading bounded: the Wayland sockets of the kiosk
 * account, labwc and each Firefox that is not a content process with its state, kernel wait and seconds running, and
 * the newest such Firefox's Wayland display and number of child processes. It tells a Firefox that never mapped a
 * window from a listing of the windows that failed.
 */
async function sessionProcesses() {
  return within(30, "reading the kiosk session's processes", inContainer(["sh", "-c", sessionProcessesScript(account)]));
}

/** The titles of the windows labwc lists in the kiosk session, with why the listing failed when it did. */
async function kioskWindows(): Promise<Listing> {
  const listed = await toplevelListing();
  return Object.assign(listed.map((line) => line.slice(line.indexOf(": ") + 2)), { failure: listed.failure });
}

let attached = 0;
/**
 * Playwright's hold on the kiosk's Firefox, once the kiosk session runs it and its own window has loaded a page of
 * OpenSkyframe's. A session just started opens the client's start page, which the client and the server send on to
 * the wall page by redirects; until a page of the page shell's has loaded, the window has Firefox's own title.
 * Attaching while the kiosk's own window was still on its first, blank page left Playwright reporting that window too,
 * at about:blank, beside its own (CI run 48657432863), so the check waits for the window's own load first. After a
 * restart, given the time it began, the wait also needs the restarted session's Firefox to have said it listens for
 * WebDriver BiDi since then, so that nothing of the last session's can end it; restartSession has already waited for
 * the last session to end, so the windows labwc lists are the restarted session's.
 * The page keeps the size of its window. Playwright would otherwise hold it at 1280x720 whatever the window is, and the
 * on-screen keyboard, which shrinks the window, would change nothing that the page can tell (#570).
 */
async function attachKiosk(directory: string, restartedSince?: number) {
  await until("the kiosk's own window loading a page of OpenSkyframe's", 120, async () => {
    if (restartedSince !== undefined && !(await sessionJournal(restartedSince)).includes("WebDriver BiDi listening")) {
      throw new Error("the restarted session's Firefox has not said it listens for WebDriver BiDi");
    }
    const windows = await kioskWindows();
    if (windows.some((title) => title.includes(" · OpenSkyframe"))) return true;
    throw new Error(listedWindows(windows));
  });
  attached += 1;
  return firefox.launchPersistentContext(join(directory, `kiosk-${attached}`), {
    channel: "moz-firefox", executablePath: launcher, headless: true, viewport: null, ignoreHTTPSErrors: false, timeout: 180_000,
  });
}

/** The pages Playwright knows in the kiosk's Firefox, by address, for a failure message. */
function knownPages(context: BrowserContext) {
  const pages = context.pages();
  return `${pages.length} page(s)${pages.length ? ` (${pages.map((shown) => shown.url()).join(", ")})` : ""}`;
}

/**
 * Leaves the kiosk session with one window, the page Playwright drives, as a household's kiosk has one window.
 * Playwright 1.62's attach to a persistent context opens a window of its own (BidiBrowser.connect calls
 * doCreateNewPage, WebDriver BiDi's browsingContext.create of type "window"). Left open, the kiosk's own window is
 * minimized and shown again with Playwright's, last, so that it lies over Playwright's page and takes the pointer.
 *
 * Playwright's list of pages is not a record of the windows there are. Firefox reports the kiosk's own window to it or
 * not, depending on the moment of the attach (one page at 927834d; two, both about:blank, in CI run 48657432863), and
 * when that window is closed through the compositor Firefox may never report it gone (CI run 48671890200). A
 * Playwright page.close of the kiosk's own window was never answered (CI run 48666415949). So labwc's list decides:
 * the page driven is the one whose mark labwc lists, tried first among Playwright's own (the pages still blank, the
 * last first), each with a mark of its own, and every other window labwc lists is closed through the compositor, by
 * its exact title. A page Playwright still lists beside it is left as it is: it is never closed through Playwright and
 * not counted. The session is left as the check needs it once labwc lists exactly one window, that window carries the
 * mark, and the marked page answers.
 */
async function oneKioskWindow(context: BrowserContext) {
  const known = context.pages();
  if (known.length === 0) throw new Error("Playwright has no page in the kiosk's Firefox");
  const blank = (shown: Page) => shown.url() === "about:blank";
  const candidates = [...known].reverse().sort((a, b) => Number(blank(b)) - Number(blank(a)));
  const titled = (title: string, mark: string) => title === mark || title.startsWith(`${mark} `);
  let page: Page | undefined;
  let mark = "";
  const tried: string[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const candidateMark = `OpenSkyframe kiosk check ${process.pid}-${attached}-${index + 1}`;
    try {
      await within(10, "titling a page in the kiosk's Firefox", candidate.evaluate(`document.title = ${JSON.stringify(candidateMark)}; "titled"`));
      await until(`labwc listing a window titled ${candidateMark}`, 15, async () => {
        const windows = await kioskWindows();
        if (windows.some((title) => titled(title, candidateMark))) return true;
        throw new Error(listedWindows(windows));
      });
      [page, mark] = [candidate, candidateMark];
      break;
    } catch (error) {
      tried.push(`${candidate.url()}: ${error instanceof Error ? error.message : error}`);
    }
  }
  if (!page) throw new Error(`no page Playwright knows in the kiosk's Firefox is a window labwc lists (${tried.join("; ")}); ${listedWindows(await kioskWindows())}`);
  const driven = page;
  const title = () => within(10, "titling the page the check drives", driven.evaluate(`document.title = ${JSON.stringify(mark)}; "titled"`));
  await until("the kiosk session being left with the one window the check drives", 30, async () => {
    const windows = await kioskWindows();
    const listed = `${listedWindows(windows)} and Playwright knows ${knownPages(context)}`;
    if (!windows.some((shown) => titled(shown, mark))) {
      // The page kept was sent on by a navigation of its own after it was titled: it is titled again.
      await title().catch(() => undefined);
      throw new Error(`${listed}, none titled ${mark}`);
    }
    const unmarked = windows.filter((shown) => !titled(shown, mark));
    if (unmarked.length === 0 && windows.length === 1) {
      const answered = await within(10, "reading the title of the page the check drives", driven.evaluate("document.title"));
      if (answered === mark) return true;
      throw new Error(`${listed}, and the page the check drives is titled ${String(answered)}`);
    }
    for (const shown of unmarked) await inSession(["wlrctl", "toplevel", "close", `title:${shown}`]).catch(() => undefined);
    throw new Error(listed);
  });
  return driven;
}

/**
 * Wakes the display before an idle time is counted. The restarted session counts its idle time from its start, and an
 * attach and a page's load make no input, so a blank can come before the check's first touch: a move of the session's
 * pointer is input, which powers the display up and shows the window again, and the next blank is a whole idle time away.
 */
async function displayAwake() {
  await inSession(["wlrctl", "pointer", "move", "1", "1"]);
  await until("the display being reported powered up with no window minimized", 15, async () =>
    (await displayPower()) === "on" && !await windowMinimized() ? true : undefined);
}

/** Opens the current month on the kiosk's wall display, paired and allowed to edit, in the session's one window. */
async function openMonth(wall: Page) {
  // The month is opened again until it stays, in case a navigation of the page's own aborts or replaces it.
  for (let tries = 1; ; tries += 1) {
    try {
      await wall.goto(monthUrl);
      await wall.getByRole("link", { name: "Add event" }).waitFor({ timeout: 60_000 });
      return;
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
  await until("the restarted kiosk session's display answering", 120, async () => (await displayPower()) === "on" ? true : undefined);
  await until("the last kiosk session ending, leaving one login session of the kiosk account", 60, async () => {
    const logins = await kioskLogins();
    if (logins.length === 1) return true;
    throw new Error(`the kiosk account has ${logins.length} login sessions: ${logins.map((columns) => columns.join(" ")).join("; ")}`);
  });
  return since;
}

/** Moves the session's pointer, through the compositor, until it is over the centre of the control. */
async function pointAt(wall: Page, control: Locator) {
  await within(10, "listening for pointer movement in the page", wall.evaluate(`globalThis.kioskPointer = undefined;
    addEventListener("pointermove", (event) => { globalThis.kioskPointer = [event.clientX, event.clientY]; }, { capture: true }); "listening"`));
  const box = await control.boundingBox();
  if (!box) throw new Error("the control is not shown");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const scale = Number(await within(10, "reading the page's pixel ratio", wall.evaluate("devicePixelRatio"))) || 1;
  await inSession(["wlrctl", "pointer", "move", "-100000", "-100000"]);
  let at: [number, number] = [0, 0];
  let moved = false;
  for (let tries = 0; tries < 6; tries += 1) {
    const [dx, dy] = [Math.round((x - at[0]) * scale), Math.round((y - at[1]) * scale)];
    if (dx !== 0 || dy !== 0) await inSession(["wlrctl", "pointer", "move", String(dx), String(dy)]);
    await pause(300);
    const reported = JSON.parse(await within(10, "reading the pointer's place in the page", wall.evaluate("JSON.stringify(globalThis.kioskPointer ?? null)")) as string) as [number, number] | null;
    if (reported) [at, moved] = [reported, true];
    if (Math.abs(at[0] - x) <= 2 && Math.abs(at[1] - y) <= 2) break;
  }
  // A page that received no pointer movement lies under another window, or its window is not shown.
  if (!moved) throw new Error(`the page received no pointer movement, the control's centre being at ${x}, ${y}; ${listedWindows(await kioskWindows())}`);
  const over = await within(40, "reading what lies under the pointer", control.evaluate((element, [px, py]) => element.contains(document.elementFromPoint(px as number, py as number)), at, { timeout: 30_000 }));
  if (!over) throw new Error(`the pointer did not reach the control: it is at ${at.join(", ")}, the control's centre at ${x}, ${y}`);
}

/** Reads JSON that an expression in the page gives, a promise's too. Given as text, as the kiosk's own policy is not Playwright's to bend. */
async function inPage<T>(wall: Page, what: string, expression: string, seconds = 15) {
  return JSON.parse(await within(seconds, what, wall.evaluate(`(async () => JSON.stringify(await (${expression}) ?? null))()`)) as string) as T;
}

/**
 * Posts a message from the wall page to the client's page server, and says what came of it: the answer's status, or why
 * there was none, with what the page's policy refused. With `preflight` it goes as JSON, which a browser asks for first.
 */
async function postFromPage(wall: Page, message: unknown, { preflight = false } = {}) {
  return inPage<string>(wall, "posting from the wall page to the client's page server", `new Promise((resolve) => {
    const refused = [];
    const note = (event) => refused.push(event.effectiveDirective + " " + event.blockedURI);
    addEventListener("securitypolicyviolation", note);
    fetch("http://127.0.0.1:${clientPort}/idle", {
      method: "POST", body: ${JSON.stringify(JSON.stringify(message))}, signal: AbortSignal.timeout(10000),
      ${preflight ? 'headers: { "Content-Type": "application/json" },' : ""}
    }).then((answer) => "answered " + answer.status, (error) => "no answer: " + error.name + ": " + error.message)
      .then((outcome) => setTimeout(() => {
        removeEventListener("securitypolicyviolation", note);
        resolve(outcome + (refused.length ? "; the page's policy refused " + refused.join(", ") : ""));
      }, 100));
  })`);
}

/**
 * Has the client no longer watch this page for a hang (#512), so that it does not end the Firefox that a check of the
 * backstop stops for minutes: the client takes a request for its start page for the end of the page before it. The page is
 * told nothing of the answer, which allows no other origin. That a hung Firefox is ended is checked in kiosk-hang.ts.
 */
async function leaveUnwatched(wall: Page) {
  await inPage(wall, "asking for the client's start page", `fetch("http://127.0.0.1:${clientPort}${clientPages.start}", { signal: AbortSignal.timeout(10000) })
    .then(() => "answered", (error) => { if (error.name === "TimeoutError") throw error; return "refused"; })`);
}

/** Sets the last touch that the wall page keeps back by so many milliseconds, and replaces the page as it replaces itself, which is no touch. */
async function replacedUntouchedFor(wall: Page, time: number) {
  await inPage(wall, "setting the last touch back", `(localStorage.setItem("openskyframe.lastTouch", String(Date.now() - ${time})),
    sessionStorage.setItem("openskyframe.wall.replacedAt", String(Date.now())), true)`);
  await wall.reload();
}

/**
 * Has the wall page go dark by its own idle time: the last touch it keeps is set back to 360 minutes ago less a few
 * seconds, and it is replaced. Resolves with when it went dark and when labwc
 * reported the display powered down, both by the machine's clock, which the container shares.
 */
async function goDark(wall: Page) {
  const soon = 15_000;
  const poweredDown = inSession(["sh", "-c", `end=$(($(date +%s) + 50)); until ${wlopm} | grep -q " off$"; do [ "$(date +%s)" -lt "$end" ] || exit 1; sleep 0.05; done; date +%s%3N`])
    .then((at) => Number(at.trim()), (error: unknown) => commandFailure("waiting for the display to be reported powered down", error));
  await replacedUntouchedFor(wall, 360 * 60_000 - soon);
  const page = await inPage<{ at?: number; lastTouch: number; now: number; visibility: string }>(wall, "waiting for the page to go dark", `new Promise((resolve) => {
    const done = (at) => resolve({ at, lastTouch: Number(localStorage.getItem("openskyframe.lastTouch")), now: Date.now(), visibility: document.visibilityState });
    if (document.querySelector(".idle-dark")) return done(undefined);
    new MutationObserver((_changes, observer) => { if (document.querySelector(".idle-dark")) { observer.disconnect(); done(Date.now()); } })
      .observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => done(undefined), 30000);
  })`, 45);
  const display = await poweredDown;
  if (page.at === undefined) {
    throw new Error(`the page was not seen going dark: its last touch is ${((page.now - page.lastTouch) / 60_000).toFixed(1)} minutes ago, it is ${page.visibility}, and the display ${typeof display === "number" ? "was powered down" : `was not (${display})`}`);
  }
  if (typeof display !== "number") throw new Error(`the page went dark, and the display was not reported powered down within 50 seconds (${display})`);
  return { page: page.at, display };
}

/** The time that a clock of the timezone given shows at an instant, as night hours are written. */
const clockTime = (at: number, timezone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);

/** Night hours that began an hour ago and end with the first minute that begins after the instant given. */
function nightUntil(notBefore: number, timezone: string) {
  const ends = Math.ceil(notBefore / 60_000) * 60_000;
  return { ends, from: clockTime(Date.now() - 3_600_000, timezone), to: clockTime(ends, timezone) };
}

/** Waits, with no input, until the display is powered up as the night given ends, and resolves with the seconds since. */
async function poweredUpAsNightEnds(ends: number) {
  await until("the display being reported powered up as the night hours end", (ends - Date.now()) / 1_000 + 45, async () => (await displayPower()) === "on" ? true : undefined);
  const late = (Date.now() - ends) / 1_000;
  if (late < -1) throw new Error(`the display was powered up ${(-late).toFixed(0)} seconds before the night hours ended`);
  return late;
}

/** What the session wrote since the time given that says its backstop powered the display down. */
const byTheBackstop = async (since: number) => (await sessionJournal(since)).split("\n").find((line) => line.startsWith("kiosk-idle: no input for "));

/** Waits, with no input, until the display is reported powered down, and resolves with the seconds since the moment given. */
async function poweredDownAfter(from: number, notBefore: number, latest: number) {
  const seconds = await until("the display being reported powered down", latest - (Date.now() - from) / 1_000, async () => {
    const power = await displayPower();
    if (power === "on") return undefined;
    if (power !== "off") throw new Error(`labwc reported the display's power as ${power}`);
    return (Date.now() - from) / 1_000;
  });
  if (seconds < notBefore) throw new Error(`the display was powered down ${seconds.toFixed(0)} seconds after it was last touched or powered up, and not before ${notBefore} was expected`);
  return seconds;
}

const partStart = Math.floor(Date.now() / 1_000) - 1;
const directory = mkdtempSync(join(tmpdir(), "openskyframe-kiosk-blanking-"));
const contexts: BrowserContext[] = [];
let kiosk: BrowserContext | undefined;
/** Reads what the wall page recorded since the blank. */
let recorded: (() => Promise<PageRecord[]>) | undefined;

/** Prints what the session shows as the check fails: each reading as it arrives, none given more than the seconds given. */
async function printState(seconds: number) {
  const readings = { ...blankingReadings(partStart), "the kiosk session's processes": sessionProcesses().then((processes) => `\n${processes.trim()}`),
    "what the wall page recorded since the blank": recorded ? recorded().then(toldRecord) : Promise.resolve("nothing yet") };
  await Promise.all(Object.entries(readings).map(([name, reading]) => within(seconds, `reading ${name}`, reading)
    .then((read) => console.error(`When it failed, ${name}: ${read}`), (error) => console.error(`When it failed, ${name}: not known, as ${commandFailure("reading it", error)}`))));
}
// The part's time limit asks it to end with SIGTERM, and kills it 10 seconds later.
let ended = false;
process.once("SIGTERM", () => {
  ended = true;
  console.error(`FAILED: the part was ended after ${Math.round(Date.now() / 1_000 - partStart)} seconds, before it was done, as its time limit does; the last line above that says "Passed" tells how far it was.`);
  void printState(8).finally(() => process.exit(143));
});

try {
  if (/^(?:127\.|localhost$|\[?::1)/.test(new URL(origin).hostname)) throw new Error(`the server is at ${origin}, not at a private address, so nothing would be proved of a page at one`);

  // The parts before this one ran with the idle time 0, and with it the wall display was paired and its pairing revoked.
  if ((await sessionJournal(0)).includes("display-power: the display is blanked.")) throw new Error("the display was blanked before this part, with the idle time 0");
  if (!(await sessionJournal(0)).includes("kiosk-idle: the idle time is 0, so the display is never blanked")) throw new Error("the kiosk session, started with the idle time 0, did not say that it never blanks the display");
  const left = await rememberedSettings();
  if (left !== undefined) throw new Error(`the client still remembers idle settings with its pairing revoked: ${left}`);
  report("Passed: with the idle time 0 the display was never blanked, and the revoked pairing left no idle settings remembered.");

  const administrator = await launchTrustedFirefox(join(directory, "administrator"), certificateAuthority);
  contexts.push(administrator);
  const admin = await within(30, "opening the administrator's page", administrator.newPage());
  await admin.goto(origin + "/admin");
  await signInTestAdministrator(admin);
  kiosk = await attachKiosk(directory);

  // With no idle time saved, the session blanks after 360 minutes (6 hours).
  await forgetIdleTime();
  let restarted = await restartSession(kiosk);
  await until("the restarted kiosk session saying that it blanks the display after 360 minutes", 60, async () => {
    const said = await setupIdleTimes(restarted);
    if (said.join() === "360") return true;
    throw new Error(`it said ${said.join() || "nothing"}`);
  });
  report("Passed: with no idle time saved, the kiosk session blanks the display after 360 minutes.");

  // The idle time saved on the setup screen is the next session's.
  kiosk = await attachKiosk(directory, restarted);
  await saveIdleTime(kiosk, 1);
  await pause(7_000);
  const unchanged = await setupIdleTimes(restarted);
  if (unchanged.join() !== "360") throw new Error(`saving an idle time changed the running session's: it said ${unchanged.join()}`);
  restarted = await restartSession(kiosk);
  await until("the next kiosk session saying that it blanks the display after 1 minute", 60, async () => {
    const said = await setupIdleTimes(restarted);
    if (said.join() === "1") return true;
    throw new Error(`it said ${said.join() || "nothing"}`);
  });
  report("Passed: an idle time changed on the setup screen takes effect on the next session start, and not before.");

  // Not paired, the display is powered down after that idle time, and not before.
  kiosk = await attachKiosk(directory, restarted);
  const wall = await oneKioskWindow(kiosk);
  await displayAwake();
  await inSession(["wlrctl", "pointer", "move", "5", "5"]);
  const unpairedAfter = await poweredDownAfter(Date.now(), 55, 120);
  if (!await windowMinimized()) throw new Error("the wall display's window is still shown on the blank display");
  await displayAwake();
  report(`Passed: with no wall display paired, the display is reported powered down ${unpairedAfter.toFixed(0)} seconds after the last input, and a touch powers it up.`);

  // The kiosk's wall display paired, and another that creates an event while the kiosk's is blank. The client's start page
  // opens the saved server's wall page with the address handed over, so the wall page shows the pairing code without the
  // address being entered on it (#305), and is told by it that the packaged client opened it.
  // The setup screen's minute holds until the paired page has sent its settings, so it is started again on the way.
  await approvedInTheDark({
    admin, wall, displayAwake, displayPower, windowMinimized, until, report,
    startPairing: async () => { await wall.goto(`http://127.0.0.1:${clientPort}${clientPages.start}`); },
    poweredDown: () => poweredDownAfter(Date.now(), 0, 120),
  });
  await displayAwake();
  await admin.goto(origin + "/admin");
  const displays = await admin.locator(".display-name").allTextContents();
  const kioskDisplay = Number(/^Wall display (\d+)$/.exec(displays[0]?.trim() ?? "")?.[1]);
  if (displays.length !== 1 || !kioskDisplay) throw new Error(`the kiosk's wall display is not the one that is paired: administration lists ${displays.join(", ") || "none"}`);
  const otherBrowser = await launchTrustedFirefox(join(directory, "other-wall-display"), certificateAuthority);
  contexts.push(otherBrowser);
  const paired = await within(30, "opening the other wall display's page", otherBrowser.newPage());
  await pairWall(admin, paired, origin);
  // As replaceWithNewPage does, with each call bounded.
  const other = await within(30, "opening the other wall display's month page", otherBrowser.newPage());
  await within(30, "closing the other wall display's pairing page", paired.close());
  await other.goto(monthUrl);
  await openMonth(wall);
  report("The kiosk's wall display and another wall display are paired.");

  // The page's own post, a simple request under the policy the server sends, from the page's address to the loopback one.
  const pagesOwn = JSON.stringify({ darkAfterMinutes: 360, nightHours: null });
  await until("the wall page's own idle settings being remembered by the client", 90, async () => (await rememberedSettings()) === pagesOwn ? true : undefined).catch(async (error: unknown) => {
    const tried = await postFromPage(wall, { kind: "heartbeat" }).catch((reason: unknown) => String(reason));
    throw new Error(`THE WALL PAGE'S POST DID NOT REACH THE CLIENT: ${error instanceof Error ? error.message : error}. The page is at ${wall.url()}, and the same post made from it now gives "${tried}". `
      + `It knows that the packaged client opened it: ${await inPage(wall, "reading the client's mark", `localStorage.getItem("openskyframe.openedByClient") !== null`).catch(String)}. `
      + "A policy that refused it is named above. With none named and no answer, Firefox itself held it back: see network.lna in src/client/client-profile.ts");
  });
  report(`Passed: the wall page at ${origin} told the client its idle settings, ${pagesOwn}, under its own policy, with nobody asked.`);
  const simple = await postFromPage(wall, { kind: "heartbeat" });
  if (simple !== "answered 204") throw new Error(`a simple request from the wall page to the client's page server: ${simple}`);
  const withPreflight = await postFromPage(wall, { kind: "heartbeat" }, { preflight: true });
  if (withPreflight !== "answered 204") throw new Error(`a request with a preflight from the wall page to the client's page server: ${withPreflight}`);
  report("Passed: the wall page gets the answer to a simple request and to one with a preflight.");

  // The page goes dark, and the display with it.
  const record = await recordPage(wall);
  await pointAt(wall, wall.getByRole("link", { name: "Add event" }));
  const darkSince = Math.floor(Date.now() / 1_000) - 1;
  const wentDark = await goDark(wall);
  const blankSince = Date.now();
  const lag = wentDark.display - wentDark.page;
  const backstopSaid = await byTheBackstop(darkSince);
  if (backstopSaid) throw new Error(`the backstop powered the display down, and not the page: "${backstopSaid}"`);
  if (!(await sessionJournal(darkSince)).includes("The wall page went dark, so the display is powered off.")) throw new Error("the display was powered down, and the client's page server did not say that the page had it done");
  if (lag > 1_000) throw new Error(`the display was reported powered down ${lag} ms after the page went dark, more than 1 second`);
  await until("the wall display's window being hidden", 5, async () => await windowMinimized() ? true : undefined);
  report(`Passed: the display is reported powered down ${lag} ms after the page went dark, by the page and not by the backstop.`);
  // The page that went dark was loaded with the record in it.
  await record.begin();
  const recordedFrom = Date.now();
  recorded = record.read;

  // A window hidden by the blank is not a missing one (#421): the client runs on, hidden for longer than the 60 seconds
  // kiosk-client gives a client to show its window. They are counted from the blank and not from Firefox's start.
  const hiddenClient = await kioskFirefox();
  const hiddenFor75 = await until("the client's window staying hidden for 75 seconds after the blank", 120, async () => {
    const now = await kioskFirefox();
    if (now !== hiddenClient) throw new Error(`the client was started again while the display was blank (its Firefox was ${hiddenClient} and is ${now})`);
    await inSession(["wlrctl", "toplevel", "find", "state:minimized"]);
    const seconds = (Date.now() - blankSince) / 1_000;
    return seconds >= 75 ? seconds : undefined;
  });

  // While the display is blank, another wall display creates an event.
  await other.getByRole("link", { name: "Add event" }).click();
  await other.getByLabel("Title").fill(eventTitle);
  await other.getByLabel("Start", { exact: true }).fill(`${today}T15:00`);
  await other.getByLabel("End", { exact: true }).fill(`${today}T16:00`);
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  if (await displayPower() !== "off") throw new Error("the display was powered up before the touch");

  // A touch over "Add event" powers the display up and activates nothing. A second touch follows
  // at once, as a touch made while the panel is still lighting up, which on the reference hardware reached the page
  // (#90): the window stays hidden until 1 second passes with no input, so this touch too lands where no window is.
  const wakingTouch = Date.now();
  await inSession(["wlrctl", "pointer", "click"]);
  await inSession(["wlrctl", "pointer", "click"]);
  const lastTouch = Date.now();
  const between = (lastTouch - wakingTouch) / 1_000;
  if (between >= 1) throw new Error(`the second touch came ${between.toFixed(1)} seconds after the waking touch, too late to fall while the window is hidden; ${await blankingState(partStart)}`);
  await until("the display being reported powered up after the touch", 15, async () => (await displayPower()) === "on" ? true : undefined);
  report("Passed: a touch is followed by the display reported powered up.");
  await until("the wall display's window being shown again", 20, async () => await windowMinimized() ? undefined : true);
  const hiddenFor = (Date.now() - lastTouch) / 1_000;
  if (hiddenFor < 0.8) throw new Error(`the wall display's window was shown again ${hiddenFor.toFixed(1)} seconds after the last touch, before 1 second without input`);
  report(`Passed: a second touch ${between.toFixed(1)} seconds after the waking one, while the window is hidden, lands on no page, and the window is shown again ${hiddenFor.toFixed(1)} seconds after the last touch.`);
  await pause(3_000);
  const noTouchReached = async () => {
    const reached = reachedByTouch(await record.read());
    if (reached) throw new Error(`the waking touch, or the touch after it while the window was hidden, reached the page: ${reached}`);
  };
  await noTouchReached();
  // Asked again should the page load itself again just then.
  if (await until("the page answering how many title fields it has", 20, () => wall.getByLabel("Title").count()) !== 0) throw new Error("the waking touch opened the event form");

  // Current after the wake, with no touch beyond the waking one.
  // Found as the browser tests find an event: in its date's cell of the month calendar, as the wall page's widgets may
  // name it too.
  await wall.getByRole("cell").filter({ has: wall.locator(`time.day-number[datetime="${today}"]`) })
    .getByText(eventTitle, { exact: true }).waitFor({ timeout: 40_000 });
  await noTouchReached();
  report("Passed: the event created while the display was blank is shown after the wake, with no touch beyond the waking one.");
  report(`The page's own record of it, the touches being made ${wakingTouch - recordedFrom} and ${lastTouch - recordedFrom} ms after its start: ${toldRecord(await record.read())}.`);

  const wokenClient = await kioskFirefox();
  if (wokenClient !== hiddenClient) throw new Error(`the client was started again while its window was hidden (its Firefox was ${hiddenClient} and is ${wokenClient})`);
  report(`Passed: the client, whose window was still hidden ${hiddenFor75.toFixed(0)} seconds after the blank, was not started again.`);

  // A second touch activates the control.
  await pointAt(wall, wall.getByRole("link", { name: "Add event" }));
  await inSession(["wlrctl", "pointer", "click"]);
  await wall.getByLabel("Title").waitFor({ timeout: 15_000 });
  report("Passed: the touch that wakes the display leaves the control under it unactivated, and a second touch activates it.");

  // The form that touch opened, tapped field by field (#570). The keyboard takes its height from the page.
  const pageHeight = () => inPage<number>(wall, "reading the page's height", "innerHeight");
  const wholeHeight = await pageHeight();
  const tapped = await everyKindOfFieldAnswersATap({
    wall,
    async tap(control) {
      await pointAt(wall, control);
      await inSession(["wlrctl", "pointer", "click"]);
    },
    async keyboardIs(shown) {
      for (const deadline = Date.now() + 15_000; Date.now() < deadline; await pause(300)) {
        if ((await pageHeight() < wholeHeight) === shown) return true;
      }
      return false;
    },
    async silence(since) {
      const readings = {
        "the focus is on": inPage<string>(wall, "reading what has the focus", `document.activeElement?.outerHTML.slice(0, 120) + (document.hasFocus() ? "" : ", in a window without the focus")`),
        "the page's height, whole and now": pageHeight().then((height) => `${wholeHeight} and ${height}`),
        "the keyboard": keyboardState(async (args) => Buffer.from(await inSession(args))),
        "squeekboard's own lines since the tap": inContainer(["journalctl", "_COMM=squeekboard", "--output", "short-precise", "--no-pager", "--since", `@${Math.floor(since / 1_000)}`]).then((lines) => `\n${lines.trim()}`),
      };
      return (await Promise.all(Object.entries(readings).map(([name, reading]) => within(30, `reading ${name}`, reading)
        .then((read) => `${name}: ${read}`, (error) => `${name}: not known, as ${commandFailure("reading it", error)}`)))).join("\n  ");
    },
  });
  report(`Passed: a tap on each kind of field of the event form is answered: ${tapped.join("; ")}.`);

  // Awake with no input: the administrator changes the wall display to Screensaver only while its screen is off, and the
  // hidden page learns of it at its next check with the server.
  await openMonth(wall);
  await goDark(wall);
  await until("the wall display's window being hidden", 5, async () => await windowMinimized() ? true : undefined);
  const changedAt = Date.now();
  await setWallIdleSettings(admin, kioskDisplay, { whenIdle: "screensaver" });
  await until("the display being reported powered up with its window shown, with no input, after its idle settings changed to Screensaver only", 40, async () =>
    (await displayPower()) === "on" && !await windowMinimized() ? true : undefined);
  const awakeAt = Date.now();
  await until("the page being visible", 10, async () => {
    const visibility = await inPage<string>(wall, "reading the page's visibility", "document.visibilityState");
    if (visibility === "visible") return true;
    throw new Error(`it is ${visibility}`);
  });
  report(`Passed: with the display dark and its idle settings changed to Screensaver only, with no input, the display is powered up, the window shown and the page visible, ${((awakeAt - changedAt) / 1_000).toFixed(0)} seconds after the change was begun.`);
  // Waited for before the settings below, which the page's own would otherwise replace.
  await until("the changed idle settings being remembered by the client", 75, async () => (await rememberedSettings()) === JSON.stringify({ darkAfterMinutes: null, nightHours: null }) ? true : undefined);
  report("Passed: the client remembers that the display is not to go dark, from the page's next heartbeat.");

  // A night of the household's, which the administrator sets. Nobody touches the display. It ends in 6 minutes at least, since the
  // two waits before that can take 200 and 75 seconds.
  const timezone = await inPage<string>(wall, "reading the household's timezone", `document.querySelector("[data-household-timezone]").getAttribute("data-household-timezone")`);
  const nightSince = Math.floor(Date.now() / 1_000) - 1;
  const household = nightUntil(Date.now() + 360_000, timezone);
  await setWallIdleSettings(admin, kioskDisplay, { nightHours: { from: household.from, to: household.to } });
  await until("the display being reported powered down with its window hidden in the night hours", 200, async () =>
    (await displayPower()) === "off" && await windowMinimized() ? true : undefined);
  const byBackstop = await byTheBackstop(nightSince);
  if (byBackstop) throw new Error(`the backstop powered the display down in the night hours, and not the page: "${byBackstop}"`);
  if (Date.now() >= household.ends) throw new Error("the display was powered down only as the night hours ended, which shows nothing of their end");
  const pagesNight = JSON.stringify({ darkAfterMinutes: null, nightHours: { from: household.from, to: household.to, timezone } });
  await until("the night hours being remembered by the client", 75, async () => (await rememberedSettings()) === pagesNight ? true : undefined);
  report(`Passed: in the night hours the administrator set, until ${household.to} in ${timezone}, the page has the display powered down, and the client remembers them.`);
  const wokenLate = await poweredUpAsNightEnds(household.ends);
  const morningAt = Date.now();
  const morningSince = Math.floor(morningAt / 1_000) - 1;
  await until("the window being shown and the page visible after the night", 15, async () =>
    !await windowMinimized() && await inPage<string>(wall, "reading the page's visibility", "document.visibilityState") === "visible" ? true : undefined);
  const journal = await sessionJournal(nightSince);
  if (!journal.includes("The wall page is awake, so the display is powered up.")) throw new Error("the display was powered up as the night hours ended, and the client's page server did not say that the page had it done");
  if (journal.includes("the night hours are over")) throw new Error("the backstop powered the display up as the night hours ended, and not the page");
  report(`Passed: ${wokenLate.toFixed(0)} seconds after the night hours ended, with no input, the hidden page has had the display powered up, with its window shown and the page visible.`);

  // Night hours remembered, around now by the clock of another timezone, and Firefox stopped at once: one wait shows that
  // the backstop acts again after a power-up with no input, on a page that is silent, by what the page sent last.
  const { from, to } = nightUntil(Date.now() + 3_600_000, "Asia/Kolkata");
  const night = { darkAfterMinutes: 360, nightHours: { from, to, timezone: "Asia/Kolkata" } };
  const nightPost = await postFromPage(wall, { kind: "heartbeat", settings: night });
  if (nightPost !== "answered 204") throw new Error(`the idle settings with night hours: ${nightPost}`);
  await until("the settings with night hours being remembered", 10, async () => (await rememberedSettings()) === JSON.stringify(night) ? true : undefined);
  const stopped = await kioskFirefox();
  await leaveUnwatched(wall);
  await inContainer(["pkill", "--signal", "STOP", "--uid", account, "--exact", "firefox-esr"]);
  const silentAfter = await poweredDownAfter(morningAt, 225, 300);
  const said = await byTheBackstop(morningSince);
  if (!said) throw new Error("with Firefox stopped, the display was powered down, and the backstop did not say that it did it");
  report(`Passed: with still no input, and Firefox stopped, the backstop powered the display down again ${silentAfter.toFixed(0)} seconds after it was powered up, by the remembered night hours: "${said}".`);

  // A Firefox that hangs in the night, after the page has gone dark: the backstop ends that night in the page's place.
  const everyFirefox = (signal: string) => inContainer(["pkill", "--signal", signal, "--uid", account, "--exact", "firefox-esr"]);
  await everyFirefox("CONT");
  await displayAwake();
  await openMonth(wall);
  // The backstop needs 3 minutes of silence before the end, and the two waits before Firefox is stopped can take 60 and 75 seconds.
  const hung = nightUntil(Date.now() + 360_000, timezone);
  await setWallIdleSettings(admin, kioskDisplay, { nightHours: { from: hung.from, to: hung.to } });
  // In a night that has begun, a page nobody touched for 3 minutes is black as soon as it is there.
  await replacedUntouchedFor(wall, 180_000);
  await until("the display being reported powered down with its window hidden in the night in which Firefox is to hang", 60, async () =>
    (await displayPower()) === "off" && await windowMinimized() ? true : undefined);
  await until("the hung night's hours being remembered by the client", 75, async () =>
    (await rememberedSettings()) === JSON.stringify({ darkAfterMinutes: null, nightHours: { from: hung.from, to: hung.to, timezone } }) ? true : undefined);
  await leaveUnwatched(wall);
  await everyFirefox("STOP");
  const hungSince = Math.floor(Date.now() / 1_000) - 1;
  if (await displayPower() !== "off") throw new Error("the display was powered up as Firefox was stopped in the night hours");
  const endedLate = await poweredUpAsNightEnds(hung.ends);
  if (!(await sessionJournal(hungSince)).includes("the night hours are over")) throw new Error("with Firefox stopped, the display was powered up as the night hours ended, and the backstop did not say that it did it");
  report(`Passed: with Firefox stopped after the page went dark, the backstop powered the display up ${endedLate.toFixed(0)} seconds after the night hours ended, with no input.`);
  // A finding, not a check: what a household then sees of a Firefox that hangs, until the client ends it (#512).
  await pause(5_000);
  const seen = await inSession(["sh", "-c", "grim -t ppm - | tail -c +18 | od -An -v -tx1 -w3 | sort | uniq -c | sort -rn | head -3"])
    .then((lines) => lines.trim().split("\n").map((line) => line.trim()).join("; "), (error: unknown) => `not known (${error instanceof Error ? error.message : error})`);
  report(`FINDING for #367, the screen lit in the morning with Firefox hung since the page went dark, its commonest colours and their pixels: ${seen}.`);
  report(`::notice title=The morning after Firefox hung (#367)::${seen}`);

  // A Firefox that the session starts again is a touch: the display has power, and its idle time starts.
  await inSession(["sh", "-c", `${wlopm} --off "*"`]);
  if (await displayPower() !== "off") throw new Error("the display was not powered down for the client that is to be started again");
  const before = JSON.parse(await notedOfPage() ?? "{}") as { awakeAt?: number };
  const killedSince = Math.floor(Date.now() / 1_000) - 1;
  await inContainer(["kill", "-KILL", stopped]);
  await until("the display being reported powered up by the client that the session starts again", 90, async () => (await displayPower()) === "on" ? true : undefined);
  // Noted once the display has power and its window was looked for, so a moment after it is reported powered up.
  await until("the backstop's idle time starting again with the client that was started again", 30, async () => {
    const { awakeAt: startedAt } = JSON.parse(await notedOfPage() ?? "{}") as { awakeAt?: number };
    return startedAt !== undefined && startedAt !== before.awakeAt ? true : undefined;
  });
  for (const onFrom = Date.now(); Date.now() - onFrom < 30_000; await pause(2_000)) {
    if (await displayPower() !== "on") throw new Error(`the display was powered down ${((Date.now() - onFrom) / 1_000).toFixed(0)} seconds after the client was started again`);
  }
  report("Passed: the client that the session started again, with no input, powered the display up, and it stayed on.");
  await within(60, "closing Playwright's hold on the Firefox that was ended", kiosk.close()).catch(() => undefined);
  kiosk = undefined;

  // A finding, not a check: a page's screen wake lock and the session's idle time.
  kiosk = await attachKiosk(directory, killedSince);
  const locking = await oneKioskWindow(kiosk);
  await openMonth(locking);
  await displayAwake();
  const watched = (seconds: number) => inSession(["sh", "-c", `timeout ${seconds} swayidle -w timeout 4 'date +%s%3N' || true`]).then((times) => times.trim().split("\n").filter(Boolean).map(Number));
  const without = await watched(8);
  const lock = await inPage<string>(locking, "asking for a screen wake lock", `navigator.wakeLock.request("screen").then((lock) => { globalThis.kioskLock = lock; return "granted"; }, (error) => error.name + ": " + error.message)`);
  let found = `not known, as the wake lock was refused (${lock})`;
  if (lock === "granted") {
    const watching = watched(27);
    await pause(13_000);
    const releasedAt = Date.now();
    await inPage(locking, "releasing the wake lock", "globalThis.kioskLock.release().then(() => true)");
    const idled = await watching;
    found = without.length === 0 ? "not known, as swayidle did not fire within 8 seconds without the lock either"
      : `held for 13 seconds, the lock ${idled.some((at) => at < releasedAt) ? "DID NOT hold off" : "held off"} swayidle's timeout of 4 seconds, and in the 14 seconds after its release swayidle ${idled.some((at) => at >= releasedAt) ? "fired" : "DID NOT fire"}`;
  }
  report(`FINDING for ADR-0017 (#405), a page's screen wake lock in the kiosk session: ${found}.`);
  report(`::notice title=Screen wake lock and swayidle (#405)::${found}`);
} catch (error) {
  console.error(`FAILED: ${error instanceof Error ? error.message : error}`);
  // Its time limit ends the commands under way too, and the state is being printed then.
  if (!ended) await printState(60);
  process.exitCode = 1;
} finally {
  if (kiosk) await within(60, "closing Playwright's hold on the kiosk's Firefox", kiosk.close()).catch(() => undefined);
  for (const context of contexts) await within(60, "closing a Firefox of the check's", context.close()).catch(() => undefined);
  rmSync(directory, { recursive: true, force: true });
}
