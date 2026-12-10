// What the kiosk autostart CI check (check-kiosk-in-systemd.sh) asks of the kiosk session's Firefox, over WebDriver
// BiDi on the loopback port the CI check's drop-in gives that Firefox. Never used on a household's machine, whose
// kiosk session opens no such port.
//
//   node test/client-package/kiosk-session.ts shows <port> <address prefix> <seconds> [heading]
//     Waits until the kiosk's Firefox shows a page whose address starts with the prefix, loaded and showing text, and,
//     when a heading is given, with that main heading; prints its address and its main heading. Exits 1 when it does
//     not within the seconds given.
//
//   node test/client-package/kiosk-session.ts shortcuts <port> <command that runs wtype in the kiosk session>
//     The keyboard shortcuts test: once the kiosk's window has the keyboard focus and a letter typed in the session
//     reaches the page, types, through the compositor as a keyboard does, Firefox's shortcuts for a new window, a new
//     tab and the address bar, and asserts that each opens nothing. After each, a letter typed must still reach the
//     page the kiosk shows, and the kiosk must show the same pages at the same addresses.
//
//   node test/client-package/kiosk-session.ts attach <port>
//     Stands in for Firefox when the install check starts its wall display: it says where the kiosk's Firefox listens,
//     as a Firefox started over WebDriver BiDi does, and exits once that Firefox has exited, so that the install
//     check's restart of the packaged client is the kiosk session starting it again.
import { execFile } from "node:child_process";
import { connect } from "node:net";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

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
export async function shortcutsOpenNothing(port: number, keyboard: KioskKeyboard, report: (line: string) => void = console.log) {
  const session = await BiDiSession.open(port);
  try {
    const before = await session.pages();
    const shown = before.find(({ url }) => url !== "about:blank");
    if (!shown) throw new Error(`the kiosk's Firefox shows no page (it has ${before.map(({ url }) => url).join(", ") || "nothing"})`);
    await session.send("browsingContext.activate", { context: shown.context });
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
      return new Error(`the letter ${letter} typed ${after} did not reach the page the kiosk shows (it received: ${keys?.join(" ") || "nothing"}; its window ${await focused() ? "has" : "does not have"} the keyboard focus)`);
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
    report(`The kiosk shows ${before.map(({ url }) => url).join(", ")}, and a letter typed in the session reaches it.`);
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
      await shortcutsOpenNothing(port, async (keys) => { await runProgram(program as string, [...args, ...keys], { timeout: 30_000 }); });
      console.log("The keyboard shortcuts for a new window, a new tab and the address bar open nothing in the kiosk session.");
    } else {
      console.error("Usage: node test/client-package/kiosk-session.ts shows <port> <address prefix> <seconds> [heading] | shortcuts <port> <wtype command> | attach <port>");
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(`FAILED: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
