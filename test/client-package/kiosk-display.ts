// What the kiosk CI checks read of the kiosk session and do in it (#237, #400): what labwc reports of the display's
// power and its windows, the idle settings the client remembers, the one window the check drives in the kiosk's Firefox, and
// touches made through the compositor with wlrctl's virtual pointer, which labwc takes as input to the surface under
// it and as activity that ends the idle time. Used by kiosk-blanking.ts and by the soak test's kiosk adapter
// (test/soak-kiosk.ts), each with its own way of reaching the session's machine. Never used on a household's machine.
import type { BrowserContext, Locator, Page } from "playwright-core";

/** The kiosk account, which runs the kiosk session. */
export const kioskAccount = "openskyframe-kiosk";
/** The kiosk session's unit. */
export const kioskSessionUnit = "openskyframe-client-kiosk.service";

/** How a check reaches the kiosk session's machine: as root, and in the session as the kiosk account with its display. */
export interface KioskShell {
  /** `outlives` lets the command finish when the program that asked for it ends first, where the shell can. */
  asRoot(args: string[], options?: { outlives?: boolean }): Promise<string>;
  inSession(args: string[]): Promise<string>;
}

export const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/**
 * Settles as the call given does, or fails once the seconds given have passed, naming the call. Playwright's evaluate,
 * newPage and close take no timeout, and a page.close that Firefox never answered held the check for 14 minutes, until
 * the check's own time limit ended it (CI run 48666415949), so every such call is bounded here.
 */
export async function within<T>(seconds: number, what: string, call: Promise<T>): Promise<T> {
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

/**
 * Reads until the reading gives a value, for the seconds given. One reading is itself bounded, to the time left and 10
 * seconds more, so that a call in it that never settles cannot hold the wait past its time.
 */
export async function until<T>(what: string, seconds: number, read: () => Promise<T | undefined>) {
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
 * Why a command failed, for a failure message: its exit status, or the signal that ended it, and the first lines of what
 * it wrote to stderr, or the error's own message when it wrote nothing there.
 */
export function commandFailure(command: string, error: unknown) {
  const failed = (error ?? {}) as { code?: unknown; signal?: unknown; stderr?: unknown };
  const status = typeof failed.code === "number" ? `exit status ${failed.code}`
    : failed.signal ? `ended by ${String(failed.signal)}` : failed.code ? String(failed.code) : "";
  const stderr = typeof failed.stderr === "string"
    ? failed.stderr.trim().split("\n").filter(Boolean).slice(0, 3).map((line) => line.slice(0, 200)).join(" / ") : "";
  const said = stderr || (error instanceof Error ? error.message.split("\n")[0] : String(error));
  return `${command} failed: ${[status, said].filter(Boolean).join(", ")}`;
}

/**
 * wlopm, run while display-power changes nothing. labwc lets one program at a time have an output's power, and wlopm 0.1.0
 * exits with 0 when it is refused: a reading at the moment of a change almost certainly made the change fail (CI run 52599879703), and a
 * reading that is refused calls the display off, whatever it is. It is a part of a shell's command, run in the session.
 */
export const wlopm = 'flock --wait 30 "$XDG_RUNTIME_DIR/openskyframe-display-power.lock" wlopm';

/** What labwc reports the display's power to be: "on", "off", or each output's when they differ. */
export async function displayPower(shell: KioskShell) {
  const modes = (await shell.inSession(["sh", "-c", wlopm])).trim().split("\n").map((line) => line.trim().split(/\s+/).at(-1));
  if (modes.length === 0 || modes.some((mode) => !mode)) throw new Error("labwc reported no output");
  return modes.every((mode) => mode === modes[0]) ? modes[0] as string : modes.join(", ");
}

/**
 * Whether a window of the kiosk session is minimized, as labwc reports it. `wlrctl toplevel find` exits with the same
 * status when it finds none as when it could not ask, so that none is minimized is taken only from finding one that is
 * not; it fails when neither is found, as when the session cannot be reached.
 */
export async function windowMinimized(shell: KioskShell) {
  const found = (state: string) => shell.inSession(["wlrctl", "toplevel", "find", `state:${state}`]);
  if (await found("minimized").then(() => true, () => false)) return true;
  try {
    await found("-minimized");
    return false;
  } catch (error) {
    throw new Error(`whether a window is minimized could not be read: ${commandFailure("wlrctl toplevel find", error)}`);
  }
}

/** What a file of the kiosk account's holds, or nothing when there is none. The path is as the account's shell reads it. */
export async function kioskFile(shell: KioskShell, path: string) {
  return (await shell.asRoot(["su", "--shell", "/bin/sh", "--command", `cat ${path} 2>/dev/null || true`, kioskAccount])).trim() || undefined;
}

/** The idle settings that the client remembers of the wall page (#405), as it wrote them, or nothing when it remembers none. */
export const rememberedIdleSettings = (shell: KioskShell) => kioskFile(shell, "~/.config/openskyframe-client/idle-settings.json");

/**
 * The lines wlrctl lists for labwc's windows, with why the listing failed when it did. A failed listing lists no window,
 * so it ends no wait; its failure is kept so that a message about the windows can tell it from an empty list.
 */
export type Listing = string[] & { failure?: string };
async function toplevelListing(shell: KioskShell): Promise<Listing> {
  try {
    return (await shell.inSession(["wlrctl", "toplevel", "list"])).split("\n").filter(Boolean);
  } catch (error) {
    return Object.assign([] as string[], { failure: commandFailure("wlrctl toplevel list", error) });
  }
}

/** What labwc lists, for a failure message: its windows, or why they could not be listed. */
export function listedWindows(windows: Listing) {
  if (windows.failure) return `labwc's windows could not be listed (${windows.failure})`;
  return `labwc lists ${windows.length} window(s)${windows.length ? ` (${windows.join("; ")})` : ""}`;
}

/** The titles of the windows labwc lists in the kiosk session, with why the listing failed when it did. */
export async function kioskWindows(shell: KioskShell): Promise<Listing> {
  const listed = await toplevelListing(shell);
  return Object.assign(listed.map((line) => line.slice(line.indexOf(": ") + 2)), { failure: listed.failure });
}

/**
 * Waits until the kiosk's own window has loaded a page of OpenSkyframe's. A session just started opens the client's
 * start page, which the client and the server send on to the wall page by redirects; until a page of the page shell's
 * has loaded, the window has Firefox's own title. Attaching while the kiosk's own window was still on its first, blank
 * page left Playwright reporting that window too, at about:blank, beside its own (CI run 48657432863), so a check
 * waits for this before it attaches. `ready`, when given, must also pass first.
 */
export async function kioskWindowLoaded(shell: KioskShell, seconds: number, ready?: () => Promise<void>) {
  await until("the kiosk's own window loading a page of OpenSkyframe's", seconds, async () => {
    await ready?.();
    const windows = await kioskWindows(shell);
    if (windows.some((title) => title.includes(" · OpenSkyframe"))) return true;
    throw new Error(listedWindows(windows));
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
 * last first), each with a mark of its own beginning with the prefix given, and every other window labwc lists is
 * closed through the compositor, by its exact title. A page Playwright still lists beside it is left as it is: it is
 * never closed through Playwright and not counted. The session is left as the check needs it once labwc lists exactly
 * one window, that window carries the mark, and the marked page answers.
 */
export async function oneKioskWindow(shell: KioskShell, context: BrowserContext, markPrefix: string) {
  const known = context.pages();
  if (known.length === 0) throw new Error("Playwright has no page in the kiosk's Firefox");
  const blank = (shown: Page) => shown.url() === "about:blank";
  const candidates = [...known].reverse().sort((a, b) => Number(blank(b)) - Number(blank(a)));
  const titled = (title: string, mark: string) => title === mark || title.startsWith(`${mark} `);
  let page: Page | undefined;
  let mark = "";
  const tried: string[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const candidateMark = `${markPrefix}-${index + 1}`;
    try {
      await within(10, "titling a page in the kiosk's Firefox", candidate.evaluate(`document.title = ${JSON.stringify(candidateMark)}; "titled"`));
      await until(`labwc listing a window titled ${candidateMark}`, 15, async () => {
        const windows = await kioskWindows(shell);
        if (windows.some((title) => titled(title, candidateMark))) return true;
        throw new Error(listedWindows(windows));
      });
      [page, mark] = [candidate, candidateMark];
      break;
    } catch (error) {
      tried.push(`${candidate.url()}: ${error instanceof Error ? error.message : error}`);
    }
  }
  if (!page) throw new Error(`no page Playwright knows in the kiosk's Firefox is a window labwc lists (${tried.join("; ")}); ${listedWindows(await kioskWindows(shell))}`);
  const driven = page;
  const title = () => within(10, "titling the page the check drives", driven.evaluate(`document.title = ${JSON.stringify(mark)}; "titled"`));
  await until("the kiosk session being left with the one window the check drives", 30, async () => {
    const windows = await kioskWindows(shell);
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
    for (const shown of unmarked) await shell.inSession(["wlrctl", "toplevel", "close", `title:${shown}`]).catch(() => undefined);
    throw new Error(listed);
  });
  return driven;
}

/**
 * Wakes the display before the pointer is moved over a control. A session counts its idle time from its start, and a
 * check's reading of the page makes no input, so the display may be blank already: a move of the session's pointer is
 * input, which powers the display up and shows the window again, and the next blank is a whole idle time away.
 */
export async function displayAwake(shell: KioskShell) {
  await shell.inSession(["wlrctl", "pointer", "move", "1", "1"]);
  await until("the display being reported powered up with no window minimized", 15, async () =>
    (await displayPower(shell)) === "on" && !await windowMinimized(shell) ? true : undefined);
}

/** Moves the session's pointer, through the compositor, until it is over the centre of the control. */
export async function pointAt(shell: KioskShell, wall: Page, control: Locator) {
  await within(10, "listening for pointer movement in the page", wall.evaluate(`globalThis.kioskPointer = undefined;
    addEventListener("pointermove", (event) => { globalThis.kioskPointer = [event.clientX, event.clientY]; }, { capture: true }); "listening"`));
  const box = await control.boundingBox();
  if (!box) throw new Error("the control is not shown");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const scale = Number(await within(10, "reading the page's pixel ratio", wall.evaluate("devicePixelRatio"))) || 1;
  await shell.inSession(["wlrctl", "pointer", "move", "-100000", "-100000"]);
  let at: [number, number] = [0, 0];
  let moved = false;
  for (let tries = 0; tries < 6; tries += 1) {
    const [dx, dy] = [Math.round((x - at[0]) * scale), Math.round((y - at[1]) * scale)];
    if (dx !== 0 || dy !== 0) await shell.inSession(["wlrctl", "pointer", "move", String(dx), String(dy)]);
    await pause(300);
    const reported = JSON.parse(await within(10, "reading the pointer's place in the page", wall.evaluate("JSON.stringify(globalThis.kioskPointer ?? null)")) as string) as [number, number] | null;
    if (reported) [at, moved] = [reported, true];
    if (Math.abs(at[0] - x) <= 2 && Math.abs(at[1] - y) <= 2) break;
  }
  // A page that received no pointer movement lies under another window, or its window is not shown.
  if (!moved) throw new Error(`the page received no pointer movement, the control's centre being at ${x}, ${y}; ${listedWindows(await kioskWindows(shell))}`);
  const over = await within(40, "reading what lies under the pointer", control.evaluate((element, [px, py]) => element.contains(document.elementFromPoint(px as number, py as number)), at, { timeout: 30_000 }));
  if (!over) throw new Error(`the pointer did not reach the control: it is at ${at.join(", ")}, the control's centre at ${x}, ${y}`);
}

/** The session storage key in which the soak test's kiosk adapter records presses, across the pages a tab loads. */
const pressesKey = "openskyframe-soak-presses";
/** Records presses in the page it runs in, and marks that page once it listens for every kind of them. */
const pressRecorder = `(() => {
  if (globalThis.openskyframeSoakPresses) return;
  for (const type of ["pointerdown", "mousedown", "touchstart", "click"]) {
    addEventListener(type, () => {
      try {
        const held = JSON.parse(sessionStorage.getItem(${JSON.stringify(pressesKey)}) ?? "[]");
        held.push(type + " at " + location.pathname);
        sessionStorage.setItem(${JSON.stringify(pressesKey)}, JSON.stringify(held));
      } catch { /* A page whose session storage is refused records nothing. */ }
    }, { capture: true });
  }
  globalThis.openskyframeSoakPresses = true;
})()`;

/**
 * Records every press and click the page's tab receives from now on, on this page and on every page the tab loads
 * after it, as the wall display may replace its page by itself while it is blank: in the tab's session storage, which
 * a page loaded in its place keeps. Resolves with a reading of them, which fails when the page shown keeps no record,
 * as a page of another origin, and when it never installed the recorder: the record kept in the tab would then be empty
 * whatever reached the page.
 */
export async function recordPressesAcrossPages(wall: Page) {
  await within(10, "recording presses in the pages the tab loads", wall.addInitScript(pressRecorder));
  await within(10, "recording presses in the page", wall.evaluate(`sessionStorage.setItem(${JSON.stringify(pressesKey)}, "[]"); ${pressRecorder}; "recording"`));
  return async () => {
    const { recording, held } = JSON.parse(await within(10, "reading the presses the page received",
      wall.evaluate(`JSON.stringify({ recording: globalThis.openskyframeSoakPresses === true, held: sessionStorage.getItem(${JSON.stringify(pressesKey)}) })`)) as string) as { recording: boolean; held: string | null };
    const path = new URL(wall.url()).pathname;
    if (!recording) throw new Error(`the wall display's page at ${path} never installed the recorder of the presses it receives, so a touch may have reached it`);
    if (held === null) throw new Error(`the wall display's page at ${path} keeps no record of the presses it received`);
    return JSON.parse(held) as string[];
  };
}
