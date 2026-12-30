// The route of the client's page server by which the wall page tells the kiosk session what it does (#405, ADR-0017):
// that it is alive, that it goes dark, that it is awake again, and the idle settings the session goes on with while the
// page is silent. It can power the screen and replace those settings, and nothing else; it holds no credential.
//
// Any page this Firefox opens could post here, and the page's own posts are plain enough that no preflight is asked
// for them. So nothing a request says of itself is trusted: the page server refuses every other Host, and this route
// every Origin but the saved server's, before the body is read.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { KioskIdleSettings, KioskMessage } from "../browser/kiosk-link.ts";
import { longestIdleMinutes } from "./client-configuration.ts";

/** What the route can change, each an adapter, so that a test can read what a post did. Times are of a clock nobody sets. */
export interface IdleLinkAdapters {
  /** The idle settings the page sent last, kept in the client's configuration directory. */
  remembered: { read(): KioskIdleSettings | undefined; save(settings: KioskIdleSettings): void; forget(): void };
  /** Runs the kiosk session's display-power. Rejects when the screen's power was not changed, and "is-off" when it has any. */
  displayPower(command: "off" | "on" | "show" | "is-off"): Promise<void>;
  /** What the session's backstop (kiosk-idle.ts) is told. */
  backstop: {
    /** The page was heard. */
    heard(): void;
    /** The page has the screen powered off. */
    dark(): void;
    /** The screen has power with no input made: the backstop's idle time starts again. */
    restart(): void;
    /** A client started behind a screen without power, which stays so: its page does not know of it. */
    darkStart(): void;
    /** Whether a touch is known to be seen now, and so to wake a screen that is off. */
    watched(): boolean;
    /** Whether a touch is known to have begun, or the backstop to have lit the screen, at the time given or later. A page that is hidden does not say so. */
    wokenSince(at: number): boolean;
  };
  /** A wait is over at once when `ended` is aborted, and leaves no timer that would keep the program from ending. */
  clock: { now(): number; wait(milliseconds: number, ended?: AbortSignal): Promise<void> };
  report?: (line: string) => void;
  /** What tells a Firefox that hangs from a page that is silent and well (firefox-watch.ts), where the client ends the first. */
  firefox?: { alive(page: string): void; left(page?: string): void };
}

/** The largest body taken. The page's longest message is under 200 bytes. */
const largestMessage = 1024;

/** The least time between two changes of the screen's power, so that a page that does not stop asking cannot flicker it. */
const leastBetweenChanges = 1_000;

/**
 * How long the watching of the input is waited for before a page that went dark is left on a lit screen: it starts again
 * after each power-up with no input, and after a failure of its own, which takes 6 to 7 seconds.
 */
const watchedWithin = 15_000;

/** How often a change of the screen's power that fails is tried quickly, the time between two of those tries, and the time between any after them. A touch powers the screen up meanwhile too. */
const quickTries = 5;
const betweenQuickTries = 2_000;
const betweenTries = 60_000;

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** The id that a page gives itself. */
const pageId = /^[\w-]{1,64}$/;

/** Idle settings as the page sent them or as they were kept, with nothing else that came with them. Otherwise why they are none, in words of the client's own. */
function idleSettingsOrRefusal(given: unknown): KioskIdleSettings | string {
  if (typeof given !== "object" || given === null) return "they are no JSON object";
  const { darkAfterMinutes, nightHours } = given as Partial<Record<keyof KioskIdleSettings, unknown>>;
  if (darkAfterMinutes !== null
    && !(typeof darkAfterMinutes === "number" && Number.isInteger(darkAfterMinutes) && darkAfterMinutes >= 1 && darkAfterMinutes <= longestIdleMinutes)) return `darkAfterMinutes is neither null nor a whole number from 1 to ${longestIdleMinutes}`;
  if (nightHours === null) return { darkAfterMinutes, nightHours };
  const refusal = "nightHours is neither null nor two different times from 00:00 to 23:59, from and to, with their timezone";
  if (typeof nightHours !== "object" || nightHours === undefined) return refusal;
  const { from, to, timezone } = nightHours as { from?: unknown; to?: unknown; timezone?: unknown };
  if (typeof from !== "string" || typeof to !== "string" || !clockTime.test(from) || !clockTime.test(to) || from === to) return refusal;
  if (typeof timezone !== "string") return refusal;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    return "the timezone of nightHours is none that this client knows";
  }
  return { darkAfterMinutes, nightHours: { from, to, timezone } };
}

/** Idle settings as they were kept. Undefined when they are none. */
export function readIdleSettings(given: unknown): KioskIdleSettings | undefined {
  const read = idleSettingsOrRefusal(given);
  return typeof read === "string" ? undefined : read;
}

/** The page's message. Undefined when it is none, and why when it is one whose idle settings are refused. */
function readMessage(body: string): KioskMessage | { refused: string } | undefined {
  let given: { kind?: unknown; settings?: unknown; page?: unknown } | null;
  try {
    given = JSON.parse(body) as typeof given;
  } catch {
    return undefined;
  }
  switch (given?.kind) {
    case "heartbeat": {
      if (given.settings === undefined) return { kind: "heartbeat" };
      const settings = idleSettingsOrRefusal(given.settings);
      return typeof settings === "string" ? { refused: settings } : { kind: "heartbeat", settings };
    }
    case "dark": case "awake": case "no settings": return { kind: given.kind };
    case "alive": case "leaving": return typeof given.page === "string" && pageId.test(given.page) ? { kind: given.kind, page: given.page } : undefined;
    default: return undefined;
  }
}

/** The request's body, or undefined as soon as it is known to be larger than the largest message. */
function readBody(request: IncomingMessage) {
  return new Promise<string | undefined>((resolve, reject) => {
    if (Number(request.headers["content-length"] ?? 0) > largestMessage) return resolve(undefined);
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= largestMessage) chunks.push(chunk);
      else resolve(undefined);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

export function idleLink({ remembered, displayPower, backstop, clock, report = () => undefined, firefox }: IdleLinkAdapters) {
  let wanted: "dark" | "awake" | "client started" | "still dark" | undefined;
  /** When this client started behind a screen without power, and whether its page has not been heard since. */
  let darkStartAt = Infinity;
  let behindDark = false;
  /** When the page said that last. */
  let wantedAt = -Infinity;
  let changing = false;
  let changedAt = -Infinity;
  const closing = new AbortController();
  /** Ends the wait between two tries of a change of the screen's power. */
  let endWait = () => {};
  /** Why idle settings were refused since any were taken. The page sends refused ones again each minute. */
  const refusals = new Set<string>();

  /** Whether the change was made. */
  async function power(command: "off" | "on" | "show", { silent = false } = {}) {
    try {
      await displayPower(command);
      return true;
    } catch (error) {
      if (!silent) report(`The display's power could not be changed (${command}): ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /**
   * Powers the screen up or off. The page says that it is awake until that is taken, and no longer, and one that is dark
   * is hidden before the power goes, and says it no more. So a change that fails is tried again, a few times quickly and
   * then each minute, until `over`, the page says something newer or the page server closes. Returns false when the tries
   * ended by one of these. While no touch would be seen, a power-off is not tried again.
   */
  async function powered(command: "off" | "on", over = () => false) {
    const done = command === "on" ? "powered up" : "powered off";
    for (let tries = 0; ;) {
      if (tries === 0 || command === "on" || backstop.watched()) {
        tries++;
        changedAt = clock.now();
        if (await power(command, { silent: tries > quickTries })) {
          if (tries > quickTries) report(`The display is ${done} after ${tries} tries.`);
          return true;
        }
        if (tries === quickTries) report(`The display could not be ${done}, which is tried again each minute.`);
        // A screen that is lit, and only cannot be read, is not to be left without its window. One that is off stays as it is.
        if (tries === quickTries && command === "on") await power("show");
      }
      if (wanted || closing.signal.aborted || over()) return false;
      const waiting = new AbortController();
      endWait = () => waiting.abort();
      await clock.wait(tries < quickTries ? betweenQuickTries : betweenTries, waiting.signal);
      if (wanted || closing.signal.aborted || over()) return false;
    }
  }

  /**
   * Powers the screen off for a page that said so at the time given, unless it is woken meanwhile: whoever has just
   * touched it must not see it go black, and the backstop that lights it in the morning has the last word of a silent page.
   * Or keeps it off since that time, for a page that said nothing of it.
   */
  async function powerOff(saidAt: number, said = true) {
    // The page that is hidden does not know of a touch just before its word, which shows it a second after it ends at the soonest.
    const woken = () => backstop.wokenSince(saidAt - 1_000);
    if (woken()) return;
    if (said) {
      report("The wall page went dark, so the display is powered off.");
      keep(() => backstop.dark());
    }
    await powered("off", woken);
    if (wanted || closing.signal.aborted || !woken()) return;
    // The screen may have been powered up before it was powered off, also by a try that is said to have failed.
    if (!await powered("on")) return;
    // The rest of a touch is to reach no page.
    for (const until = clock.now() + watchedWithin; !backstop.watched() && clock.now() < until;) {
      await clock.wait(1_000, closing.signal);
      if (wanted || closing.signal.aborted) return;
    }
    await power("show");
  }

  /** Writes what is remembered or noted, and returns whether it was. A disk that takes nothing is no reason to leave the screen as it is. */
  function keep(write: () => void) {
    try {
      write();
      return true;
    } catch (error) {
      report(`What the wall page says could not be kept: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** Whether a touch is seen, waited for a while. Not waited for any longer once the page says something else or the page server closes. */
  async function watchedSoon() {
    for (const until = clock.now() + watchedWithin; !backstop.watched(); await clock.wait(1_000, closing.signal)) {
      if (wanted || closing.signal.aborted) return false;
      if (clock.now() >= until) {
        report("The wall page went dark, and the display is left on: nothing watches for the touch that would wake it (kiosk-idle).");
        return false;
      }
    }
    return !wanted && !closing.signal.aborted;
  }

  /** Follows the last thing wanted, one change after another: what was wanted meanwhile and is not any more is left out. */
  async function change(next: NonNullable<typeof wanted>) {
    wanted = next;
    wantedAt = clock.now();
    endWait();
    if (changing) return;
    changing = true;
    while (wanted) {
      const wait = changedAt + leastBetweenChanges - clock.now();
      if (wait > 0) await clock.wait(wait, closing.signal);
      // The page is gone with its page server, and the next client powers the screen up as it starts.
      if (closing.signal.aborted) return;
      const now: NonNullable<typeof wanted> = wanted;
      const saidAt = wantedAt;
      wanted = undefined;
      changedAt = clock.now();
      if (now === "dark") {
        // A page that is black on a lit screen wakes at a touch. A screen that is off with nobody to see the touch does not.
        if (!await watchedSoon()) continue;
        await powerOff(saidAt);
      } else if (now === "still dark") {
        await powerOff(darkStartAt, false);
      } else {
        if (now === "awake") report("The wall page is awake, so the display is powered up.");
        if (!await powered("on")) continue;
        await power("show");
        keep(() => backstop.restart());
      }
    }
    changing = false;
  }

  function follow(message: KioskMessage) {
    if (message.kind === "leaving") return firefox?.left(message.page);
    if (message.kind === "alive") firefox?.alive(message.page);
    if (behindDark) {
      behindDark = false;
      // The window that has come with the page is hidden, so that the touch that wakes the screen reaches no page.
      if (message.kind !== "dark" && message.kind !== "awake") void change("still dark");
    }
    if (message.kind === "alive") return;
    if (message.kind === "no settings") return void keep(() => remembered.forget());
    keep(() => backstop.heard());
    if (message.kind === "heartbeat") {
      // Each page that opens sends them: they are written only when they are others.
      if (message.settings) refusals.clear();
      if (message.settings && JSON.stringify(remembered.read()) !== JSON.stringify(message.settings)) keep(() => remembered.save(message.settings as KioskIdleSettings));
      return;
    }
    void change(message.kind);
  }

  return {
    /** Answers a request to the route, whose Host the page server has checked. `saved` is the saved server's origin. */
    async answer(request: IncomingMessage, response: ServerResponse, saved: string | undefined) {
      const end = (status: number, headers: Record<string, string> = {}) => {
        response.writeHead(status, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Vary: "Origin", ...headers });
        response.end();
      };
      if (saved === undefined || request.headers.origin !== saved) return end(403, { Connection: "close" });
      const cors = { "Access-Control-Allow-Origin": saved };
      if (request.method === "OPTIONS") return end(204, { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type" });
      if (request.method !== "POST") return end(405, { ...cors, Allow: "POST, OPTIONS" });
      const body = await readBody(request);
      if (body === undefined) return end(413, { ...cors, Connection: "close" });
      const message = readMessage(body);
      if (!message) return end(400, cors);
      if ("refused" in message) {
        if (!refusals.has(message.refused)) report(`The wall page's idle settings were refused, as ${message.refused}. Those kept before stay in force.`);
        refusals.add(message.refused);
        return end(400, cors);
      }
      follow(message);
      end(204, cors);
    },
    /**
     * A client that starts counts as a touch, as the page it opens does (#364): a screen that was off as the last one
     * ended has power again, and the backstop's idle time starts. One that starts after a Firefox that hung was ended
     * is nobody's touch: a screen without power stays so (#512), unless the backstop cannot be told, which would then
     * not light it as the night ends.
     */
    async clientStarted({ afterHang = false } = {}) {
      const startedAt = clock.now();
      if (!afterHang || !await displayPower("is-off").then(() => true, () => false)) return change("client started");
      if (!keep(() => backstop.darkStart())) return change("client started");
      report("Firefox is started again behind a display without power, which stays off.");
      darkStartAt = startedAt;
      behindDark = true;
    },
    /** Ends every wait, and begins no further change of the screen: the client ends with its page server. */
    close() {
      closing.abort();
      endWait();
    },
  };
}
