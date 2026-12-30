// What the kiosk autostart CI check (check-kiosk-in-systemd.sh) asks of the kiosk session's Firefox, over WebDriver
// BiDi on the loopback port the CI check's drop-in gives that Firefox. Never used on a household's machine, whose
// kiosk session opens no such port.
//
//   node test/client-package/kiosk-session.ts shows <port> <address prefix> <seconds> [heading]
//     Waits until the kiosk's Firefox shows a page whose address starts with the prefix, loaded and showing text, and,
//     when a heading is given, with that main heading; prints its address and its main heading. Exits 1 when it does
//     not within the seconds given.
//
//   node test/client-package/kiosk-session.ts shortcuts <port> <command that runs a program in the kiosk session>
//     The keyboard shortcuts test: once the kiosk's window has the keyboard focus and a letter typed in the session
//     reaches the page, types, through the compositor as a keyboard does, Firefox's shortcuts for a new window, a new
//     tab and the address bar, and asserts that each opens nothing. After each, a letter typed must still reach the
//     page the kiosk shows, and the kiosk must show the same pages at the same addresses.
//
//   node test/client-package/kiosk-session.ts keyboard <port> <command that runs a program in the kiosk session>
//     The on-screen keyboard test: asserts that labwc does not list the kiosk's window as full-screen, and that the page
//     fills the screen, with no window decoration and no toolbar. Firefox gives a window it has no saved
//     size for a size of its own, at most 1280x1040, and ends the maximized state labwc gives it on a screen larger
//     than that (#90), so the CI check runs this on a 1920x1080 screen, as the reference machine's. It then focuses a
//     text field in the bottom half of the page the kiosk shows and asserts that the window shrinks to the space
//     squeekboard's keyboard leaves above it, as only a maximized window does, that the field can then be brought
//     into sight above the keyboard by scrolling the page, and that the strip at the bottom of the screen, a
//     screenshot taken with grim, shows something other than before and other than one colour: the keyboard, drawn
//     above the window. The field removed, the window fills the screen again.
//
//     A session with no window is named as that and not as a keyboard that does not come up (#421), and whatever fails,
//     the windows labwc lists, the active one and the keyboard's state are printed with it (kiosk-state.ts).
//
//   node test/client-package/kiosk-session.ts window <port> <seconds> <command that runs a program in the kiosk session>
//     Waits until labwc lists a window of the kiosk session, and prints it. "shows" reads the page alone, and
//     does not see that Firefox has no window (#421). Exits 1 when labwc lists none within the seconds given.
//
//   node test/client-package/kiosk-session.ts attach <port>
//     Stands in for Firefox when the install check starts its wall display: it says where the kiosk's Firefox listens,
//     as a Firefox started over WebDriver BiDi does, and exits once that Firefox has exited, so that the install
//     check's restart of the packaged client is the kiosk session starting it again.
import { execFile } from "node:child_process";
import { connect } from "node:net";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { snapshotKey } from "../../src/browser/calendar-snapshot.ts";
import { assertWindow, describedSession, sessionProcessesScript, windowListed } from "./kiosk-state.ts";

const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/** Whether something accepts a connection on the loopback port. */
function answers(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.setTimeout(2_000);
    socket.on("connect", () => { socket.destroy(); resolve(true); });
    socket.on("timeout", () => { socket.destroy(); resolve(false); });
    socket.on("error", () => resolve(false));
  });
}

interface BrowsingContext { context: string; url: string }

/** One WebDriver BiDi session with the kiosk's Firefox. Firefox allows one at a time, so each is ended when done. */
class BiDiSession {
  private next = 0;
  private readonly waiting = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  private readonly socket: WebSocket;
  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; type?: string; result?: unknown; error?: string; message?: string };
      const asked = message.id === undefined ? undefined : this.waiting.get(message.id);
      if (!asked) return;
      this.waiting.delete(message.id as number);
      if (message.type === "error") asked.reject(new Error(`${message.error}: ${message.message}`));
      else asked.resolve(message.result);
    });
    socket.addEventListener("close", () => {
      for (const asked of this.waiting.values()) asked.reject(new Error("the kiosk's Firefox closed the connection"));
      this.waiting.clear();
    });
  }

  static async open(port: number) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error(`nothing answers WebDriver BiDi on 127.0.0.1:${port}`)), { once: true });
    });
    const session = new BiDiSession(socket);
    await session.send("session.new", { capabilities: {} });
    return session;
  }

  send(method: string, params: object) {
    const id = this.next += 1;
    return new Promise<unknown>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** The tabs and windows the kiosk's Firefox has open. */
  async pages() {
    const { contexts } = await this.send("browsingContext.getTree", { maxDepth: 0 }) as { contexts: BrowsingContext[] };
    return contexts.map(({ context, url }) => ({ context, url }));
  }

  /** The value of a script run in the page, as a string. */
  async evaluate(context: string, expression: string) {
    const { result } = await this.send("script.evaluate", {
      expression, target: { context }, awaitPromise: true, resultOwnership: "none",
    }) as { result: { type: string; value?: unknown } };
    return typeof result.value === "string" ? result.value : JSON.stringify(result.value ?? null);
  }

  async end() {
    await this.send("session.end", {}).catch(() => undefined);
    this.socket.close();
  }
}

/** Waits until the kiosk shows a loaded page at an address starting with the prefix; resolves with its address and heading. */
export async function kioskShows(port: number, prefix: string, seconds: number, wanted?: string) {
  const deadline = Date.now() + seconds * 1_000;
  let seen = "nothing";
  for (;;) {
    try {
      const session = await BiDiSession.open(port);
      try {
        const pages = await session.pages();
        seen = pages.map(({ url }) => url).join(", ") || "no page";
        for (const { context, url } of pages) {
          if (!url.startsWith(prefix)) continue;
          const heading = await session.evaluate(context,
            `document.readyState === "complete" && document.body.innerText.trim() ? (document.querySelector("h1")?.textContent ?? "").trim() || "(no heading)" : ""`);
          if (heading && (wanted === undefined || heading === wanted)) return { url, heading };
          if (heading) seen = `${url}: "${heading}"`;
        }
      } finally {
        await session.end();
      }
    } catch (error) {
      seen = error instanceof Error ? error.message : String(error);
    }
    if (Date.now() >= deadline) {
      throw new Error(`the kiosk did not show a page at ${prefix}${wanted === undefined ? "" : ` headed "${wanted}"`} within ${seconds} seconds; it showed: ${seen}`);
    }
    await pause(2_000);
  }
}

/** The text of the first element of the selector on the page that the kiosk shows, or what its attribute given holds. */
export async function kioskText(port: number, selector: string, attribute?: string) {
  const session = await BiDiSession.open(port);
  try {
    const shown = (await session.pages()).find(({ url }) => url !== "about:blank");
    if (!shown) throw new Error("the kiosk's Firefox shows no page");
    return (await session.evaluate(shown.context, `document.querySelector(${JSON.stringify(selector)})?.${attribute ? `getAttribute(${JSON.stringify(attribute)})` : "textContent"} ?? ""`)).trim();
  } finally {
    await session.end();
  }
}

/** Whether the kiosk's Firefox can show the disconnected calendar: its service worker runs, and a snapshot is kept. */
export async function kioskCanLoseItsServer(port: number) {
  const session = await BiDiSession.open(port);
  try {
    const shown = (await session.pages()).find(({ url }) => url !== "about:blank");
    if (!shown) throw new Error("the kiosk's Firefox shows no page");
    return await session.evaluate(shown.context, `navigator.serviceWorker.getRegistration().then((worker) =>
      worker?.active?.state === "activated" && localStorage.getItem(${JSON.stringify(snapshotKey)}) !== null ? "yes" : "no")`) === "yes";
  } finally {
    await session.end();
  }
}

/** Types, in the kiosk session, what the wtype arguments given type. */
export type KioskKeyboard = (wtypeArgs: string[]) => Promise<void>;

/** Firefox's shortcuts that open a new window, a new tab or the address bar, as wtype arguments. */
export const openingShortcuts: Readonly<Record<string, string[]>> = {
  "Ctrl+N (new window)": ["-M", "ctrl", "-k", "n", "-m", "ctrl"],
  "Ctrl+Shift+P (new private window)": ["-M", "ctrl", "-M", "shift", "-k", "p", "-m", "shift", "-m", "ctrl"],
  "Ctrl+T (new tab)": ["-M", "ctrl", "-k", "t", "-m", "ctrl"],
  "Ctrl+L (address bar)": ["-M", "ctrl", "-k", "l", "-m", "ctrl"],
  "Alt+D (address bar)": ["-M", "alt", "-k", "d", "-m", "alt"],
  "F6 (address bar)": ["-k", "F6"],
};

/** The keyboard shortcuts test: rejects naming the first shortcut that opened something. */
export async function shortcutsOpenNothing(port: number, keyboard: KioskKeyboard, report: (line: string) => void = console.log,
  sessionWindows: () => Promise<string> = async () => "not asked") {
  const session = await BiDiSession.open(port);
  try {
    const before = await session.pages();
    const shown = before.find(({ url }) => url !== "about:blank");
    if (!shown) throw new Error(`the kiosk's Firefox shows no page (it has ${before.map(({ url }) => url).join(", ") || "nothing"})`);
    await session.send("browsingContext.activate", { context: shown.context });
    const page = shown.context;
    // What the page knows of the keyboard: whether its window has the focus, and the keys it received since the check
    // started listening, or null once the page was replaced by another document, which has no listener.
    const listen = () => session.evaluate(shown.context,
      `globalThis.kioskKeys = []; addEventListener("keydown", (event) => globalThis.kioskKeys.push(event.key), true); "listening"`);
    const keysReached = async () => JSON.parse(await session.evaluate(shown.context,
      `JSON.stringify(globalThis.kioskKeys ?? null)`)) as string[] | null;
    const focused = async () => await session.evaluate(shown.context, `String(document.hasFocus())`) === "true";
    await listen();
    /** Waits for the letter to reach the page, and rejects saying what the page received when it does not. */
    async function letterReached(letter: string, after: string, seconds: number) {
      const deadline = Date.now() + seconds * 1_000;
      for (;;) {
        const keys = await keysReached();
        if (keys === null) throw new Error(`the page the kiosk shows was replaced ${after}: it is now ${(await session.pages()).map(({ url }) => url).join(", ")}`);
        if (keys.includes(letter)) return true;
        if (Date.now() >= deadline) return false;
        await pause(250);
      }
    }
    async function notReached(letter: string, after: string) {
      const keys = await keysReached();
      const state = await session.evaluate(page,
        `JSON.stringify({ active: document.activeElement?.outerHTML.slice(0, 120), visibility: document.visibilityState, width: innerWidth, height: innerHeight })`).catch((error: Error) => error.message);
      const pages = (await session.pages().catch(() => [])).map(({ url }) => url).join(", ");
      return new Error(`the letter ${letter} typed ${after} did not reach the page the kiosk shows (it received: ${keys?.join(" ") || "nothing"}; its window ${await focused() ? "has" : "does not have"} the keyboard focus; the page: ${state}; Firefox has ${pages}; labwc lists ${await sessionWindows()})`);
    }
    /** Types a letter and resolves once the page received it, or rejects saying what took the keyboard. */
    async function letterReachesThePage(letter: string, after: string) {
      await keyboard([letter]);
      if (!await letterReached(letter, after, 5)) throw await notReached(letter, after);
    }
    // Without this, every later assertion would pass with a keyboard that reaches nothing. The client was started a
    // moment ago, and labwc gives its window the keyboard focus once Firefox has mapped it, which may come after the
    // page has loaded: the check waits for the window's focus, and types the first letter again until it arrives. The
    // letter reaching the page is what is asserted; a window that never says it has the focus is named if it does not.
    const focusDeadline = Date.now() + 30_000;
    while (!await focused() && Date.now() < focusDeadline) await pause(250);
    const firstDeadline = Date.now() + 30_000;
    for (;;) {
      await keyboard(["x"]);
      if (await letterReached("x", "before any shortcut", 3)) break;
      if (Date.now() >= firstDeadline) throw await notReached("x", "before any shortcut, again for 30 seconds,");
    }
    await listen();
    report(`The kiosk shows ${before.map(({ url }) => url).join(", ")}, and a letter typed in the session reaches it; labwc lists ${await sessionWindows()}.`);
    const letters = "abcdefghij";
    let index = 0;
    for (const [shortcut, keys] of Object.entries(openingShortcuts)) {
      await keyboard(keys);
      await pause(1_500);
      await letterReachesThePage(letters[index] as string, `after ${shortcut}`);
      index += 1;
      const after = await session.pages();
      const same = after.length === before.length && after.every(({ context, url }, at) => context === before[at]?.context && url === before[at]?.url);
      if (!same) throw new Error(`${shortcut} opened something: the kiosk's Firefox now has ${after.map(({ url }) => url).join(", ")}`);
      report(`Passed: ${shortcut} opens nothing.`);
    }
  } finally {
    await session.end();
  }
}

/** Runs a program in the kiosk session, with the arguments given, and resolves with what it printed. */
export type KioskProgram = (args: string[]) => Promise<Buffer>;

/** The distinct colours of a binary PPM (P6) image with 8 bits a channel, as grim writes it. */
export function ppmColours(image: Buffer) {
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(image.subarray(0, 64).toString("latin1"));
  if (!header) throw new Error("the screenshot is not a binary PPM image with 8 bits a channel");
  const pixels = image.subarray(header[0].length);
  const colours = new Set<number>();
  for (let at = 0; at + 2 < pixels.length; at += 3) colours.add(((pixels[at] as number) << 16) | ((pixels[at + 1] as number) << 8) | (pixels[at + 2] as number));
  return colours;
}

/**
 * The on-screen keyboard test (#90): rejects saying what it found when the kiosk's window is full-screen, decorated or
 * smaller than the screen, or when a focused text field does not bring squeekboard's keyboard up above the window.
 */
export async function keyboardShowsAboveTheWall(port: number, run: KioskProgram, report: (line: string) => void = console.log) {
  const session = await BiDiSession.open(port);
  try {
    const shown = (await session.pages()).find(({ url }) => url !== "about:blank");
    if (!shown) throw new Error("the kiosk's Firefox shows no page");
    await assertWindow(run, "before a text field is focused");
    await session.send("browsingContext.activate", { context: shown.context });
    const found = (...match: string[]) => run(["wlrctl", "toplevel", "find", "app_id:firefox-esr", ...match]).then(() => true, () => false);
    const sizes = async () => JSON.parse(await session.evaluate(shown.context,
      `JSON.stringify({ screenWidth: screen.width, screenHeight: screen.height, width: innerWidth, height: innerHeight })`)) as
      { screenWidth: number; screenHeight: number; width: number; height: number };
    const described = async () => { const now = await sizes(); return `the page is ${now.width}x${now.height} on a ${now.screenWidth}x${now.screenHeight} screen`; };
    if (await found("state:fullscreen")) throw new Error(`labwc lists the kiosk's window as full-screen, which hides its top layer, where squeekboard draws the keyboard; ${await described()}`);
    // Firefox ends the maximized state as it shows a window, and the session maximizes it again: both are given time.
    // Whether the window is maximized cannot be asked of wlrctl 0.2.2, which never matches state:maximized (the state
    // is 0 in the protocol, which wlrctl takes for none); that the window shrinks for the keyboard below is what shows it.
    const fillDeadline = Date.now() + 30_000;
    let before = await sizes();
    while ((before.width !== before.screenWidth || before.height !== before.screenHeight) && Date.now() < fillDeadline) {
      await pause(500);
      before = await sizes();
    }
    if (before.width !== before.screenWidth || before.height !== before.screenHeight) {
      throw new Error(`the page is ${before.width}x${before.height} on a ${before.screenWidth}x${before.screenHeight} screen: the window has a decoration or a toolbar, or does not cover the screen`);
    }
    report(`The kiosk's window is not full-screen, and its page fills the ${before.screenWidth}x${before.screenHeight} screen.`);
    // The bottom strip of the screen, where squeekboard anchors its keyboard.
    const strip = 24;
    const bottom = () => run(["grim", "-t", "ppm", "-g", `0,${before.screenHeight - strip} ${before.screenWidth}x${strip}`, "-"]);
    const pageStrip = await bottom();
    // A text field of the check's own, three quarters of the way down the page, where the keyboard comes up, so that
    // the check does not depend on which of the wall's pages is shown. It is placed through the style object, which
    // the pages' policy allows, unlike a style attribute.
    const fieldTop = Math.round(before.height * 0.75);
    const focus = await session.evaluate(shown.context, `(() => {
      scrollTo(0, 0);
      const field = document.createElement("input");
      field.id = "kiosk-keyboard-check";
      field.type = "text";
      field.style.position = "absolute";
      field.style.top = "${fieldTop}px";
      field.style.left = "25%";
      field.style.width = "50%";
      document.body.append(field);
      field.focus({ preventScroll: true });
      return document.activeElement === field && document.hasFocus() ? "focused" : "not focused";
    })()`);
    if (focus !== "focused") throw new Error("the check's text field did not get the focus, or the page's window has not the keyboard focus");
    const deadline = Date.now() + 60_000;
    let during = await sizes();
    while (during.height >= before.screenHeight && Date.now() < deadline) {
      await pause(500);
      during = await sizes();
    }
    if (during.height >= before.screenHeight) {
      await assertWindow(run, "with a text field focused");
      throw new Error(`a focused text field left the page ${during.width}x${during.height} for 60 seconds: squeekboard's keyboard did not come up, or the window was not shrunk to the space it leaves`);
    }
    if (await found("state:fullscreen")) throw new Error("the kiosk's window is full-screen while the keyboard shows");
    await pause(1_000);
    // The field, in the bottom half of the screen, is where the keyboard now is: the page laid out again above the
    // keyboard must let it be scrolled into sight there. Whether the page scrolls it there itself is the page's.
    const place = async (scroll: boolean) => JSON.parse(await session.evaluate(shown.context, `(() => {
      const field = document.getElementById("kiosk-keyboard-check");
      if (${scroll}) field.scrollIntoView({ block: "nearest" });
      const box = field.getBoundingClientRect();
      return JSON.stringify({ top: Math.round(box.top), bottom: Math.round(box.bottom), height: innerHeight, focused: document.activeElement === field });
    })()`)) as { top: number; bottom: number; height: number; focused: boolean };
    const unscrolled = await place(false);
    const scrolled = await place(true);
    if (!scrolled.focused || scrolled.top < 0 || scrolled.bottom > scrolled.height) {
      throw new Error(`the focused field placed at ${fieldTop} px could not be brought into sight above the keyboard: scrolled into view it spans ${scrolled.top} to ${scrolled.bottom} px of a page ${scrolled.height} px high${scrolled.focused ? "" : ", and it lost the focus"}`);
    }
    report(`Passed: the focused field in the bottom half, at ${fieldTop} px, can be scrolled into sight above the keyboard, at ${scrolled.top} to ${scrolled.bottom} px of the ${scrolled.height} px left to the page (unscrolled it spans ${unscrolled.top} to ${unscrolled.bottom} px).`);
    const keyboardStrip = await bottom();
    const colours = ppmColours(keyboardStrip);
    if (keyboardStrip.equals(pageStrip)) throw new Error("the bottom of the screen shows what it showed before the keyboard came up");
    if (colours.size < 2) throw new Error("the bottom of the screen is one colour while the keyboard is up: nothing is drawn there");
    report(`Passed: a focused text field brings squeekboard's keyboard up above the wall, ${before.screenHeight - during.height} pixels high, and the page is ${during.width}x${during.height} above it (${colours.size} colours in the bottom strip).`);
    await session.evaluate(shown.context, `document.getElementById("kiosk-keyboard-check")?.remove(); "removed"`);
    const hideDeadline = Date.now() + 30_000;
    let after = await sizes();
    while (after.height !== before.screenHeight && Date.now() < hideDeadline) {
      await pause(500);
      after = await sizes();
    }
    if (after.height !== before.screenHeight) throw new Error(`with the text field gone, the page stayed ${after.width}x${after.height}: the keyboard did not go away`);
    report("Passed: with the text field gone, the keyboard goes away and the page fills the screen again.");
  } finally {
    await session.end();
  }
}

/** Says where the kiosk's Firefox listens once it does, and resolves once it no longer does. */
export async function attach(port: number, say: (line: string) => void = (line) => process.stderr.write(`${line}\n`)) {
  while (!await answers(port)) await pause(500);
  say(`WebDriver BiDi listening on ws://127.0.0.1:${port}`);
  while (await answers(port)) await pause(500);
}

const runProgram = promisify(execFile);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, portText, ...rest] = process.argv.slice(2);
  const port = Number(portText);
  try {
    if (action === "attach" && Number.isInteger(port)) {
      for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => process.exit(0));
      await attach(port);
    } else if (action === "shows" && Number.isInteger(port) && (rest.length === 2 || rest.length === 3)) {
      const { url, heading } = await kioskShows(port, rest[0] as string, Number(rest[1]), rest[2]);
      console.log(`The kiosk shows ${url}: "${heading}".`);
    } else if (action === "shortcuts" && Number.isInteger(port) && rest.length === 1) {
      const [program, ...args] = (rest[0] as string).split(/\s+/).filter(Boolean);
      const inSession = async (programArgs: string[]) => (await runProgram(program as string, [...args, ...programArgs], { timeout: 30_000 })).stdout;
      await shortcutsOpenNothing(port, async (keys) => { await inSession(["wtype", ...keys]); }, console.log, async () => {
        const listed = await inSession(["wlrctl", "toplevel", "list"]).catch((error: Error) => error.message);
        const active = await inSession(["wlrctl", "toplevel", "find", "state:active"]).then(() => "one active", () => "none active");
        return `${listed.trim().split("\n").join("; ") || "no window"} (${active})`;
      });
      console.log("The keyboard shortcuts for a new window, a new tab and the address bar open nothing in the kiosk session.");
    } else if (action === "keyboard" && Number.isInteger(port) && rest.length === 1) {
      const [program, ...args] = (rest[0] as string).split(/\s+/).filter(Boolean);
      const inSession: KioskProgram = async (programArgs) => (await runProgram(program as string, [...args, ...programArgs],
        { timeout: 30_000, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 })).stdout;
      try {
        await keyboardShowsAboveTheWall(port, inSession);
      } catch (error) {
        throw new Error(`${error instanceof Error ? error.message : error}\nWhen it failed, ${await describedSession(inSession)}.`);
      }
      console.log("The on-screen keyboard comes up above the wall display when a text field is focused, and goes away after.");
    } else if (action === "window" && Number.isInteger(port) && rest.length === 2) {
      const [program, ...args] = (rest[1] as string).split(/\s+/).filter(Boolean);
      const inSession: KioskProgram = async (programArgs) => (await runProgram(program as string, [...args, ...programArgs],
        { timeout: 30_000, encoding: "buffer" })).stdout;
      // The healthy starts that CI's logs time had their window within about 2 seconds, and the session ends a client after 60.
      const windows = await windowListed(inSession, Number(rest[0]), () => pause(1_000), { after: 20, tell: async () => {
        const processes = await inSession(["sh", "-c", sessionProcessesScript("openskyframe-kiosk")]).then(String, (error) => `could not be read (${error})`);
        console.log(`The wall display still has no window (#421): ${await describedSession(inSession)}. The kiosk session's processes:\n${processes.trim()}`);
      } });
      console.log(`labwc lists ${windows.join("; ")}.`);
    } else {
      console.error("Usage: node test/client-package/kiosk-session.ts shows <port> <address prefix> <seconds> [heading] | shortcuts <port> <session command> | keyboard <port> <session command> | window <port> <seconds> <session command> | attach <port>");
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(`FAILED: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
