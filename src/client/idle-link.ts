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
  /** Runs the kiosk session's display-power. */
  displayPower(command: "off" | "on" | "show"): Promise<void>;
  /** What the session's backstop (kiosk-idle.ts) is told. */
  backstop: {
    /** The page was heard. */
    heard(): void;
    /** The page has the screen powered off. */
    dark(): void;
    /** The screen has power with no input made: the backstop's idle time starts again. */
    restart(): void;
    /** Whether a touch is known to be seen now, and so to wake a screen that is off. */
    watched(): boolean;
  };
  /** A wait is over at once when `ended` is aborted, and leaves no timer that would keep the program from ending. */
  clock: { now(): number; wait(milliseconds: number, ended?: AbortSignal): Promise<void> };
  report?: (line: string) => void;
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

/** How often a power-up that fails is tried quickly, the time between two of those tries, and the time between any after them. A touch powers the screen up meanwhile too. */
const quickTries = 5;
const betweenQuickTries = 2_000;
const betweenTries = 60_000;

const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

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
  let given: { kind?: unknown; settings?: unknown } | null;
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

export function idleLink({ remembered, displayPower, backstop, clock, report = () => undefined }: IdleLinkAdapters) {
  let wanted: "dark" | "awake" | "client started" | undefined;
  let changing = false;
  let changedAt = -Infinity;
  const closing = new AbortController();
  /** Ends the wait between two tries of a power-up. */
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
   * Powers the screen up. The page says that it is awake until that is taken, and no longer, so a power-up that fails is
   * tried again, a few times quickly and then each minute, until the page says something newer or the page server closes.
   * Returns false when the tries ended by either.
   */
  async function powerUp() {
    for (let tries = 1; ; tries++) {
      changedAt = clock.now();
      if (await power("on", { silent: tries > quickTries })) {
        if (tries > quickTries) report(`The display is powered up after ${tries} tries.`);
        return true;
      }
      if (tries === quickTries) report("The display could not be powered up, which is tried again each minute.");
      if (wanted || closing.signal.aborted) return false;
      const waiting = new AbortController();
      endWait = () => waiting.abort();
      await clock.wait(tries < quickTries ? betweenQuickTries : betweenTries, waiting.signal);
      if (wanted || closing.signal.aborted) return false;
    }
  }

  /** Writes what is remembered or noted. A disk that takes nothing is no reason to leave the screen as it is. */
  function keep(write: () => void) {
    try {
      write();
    } catch (error) {
      report(`What the wall page says could not be kept: ${error instanceof Error ? error.message : String(error)}`);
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
    endWait();
    if (changing) return;
    changing = true;
    while (wanted) {
      const wait = changedAt + leastBetweenChanges - clock.now();
      if (wait > 0) await clock.wait(wait, closing.signal);
      // The page is gone with its page server, and the next client powers the screen up as it starts.
      if (closing.signal.aborted) return;
      const now: NonNullable<typeof wanted> = wanted;
      wanted = undefined;
      changedAt = clock.now();
      if (now === "dark") {
        // A page that is black on a lit screen wakes at a touch. A screen that is off with nobody to see the touch does not.
        if (!await watchedSoon()) continue;
        report("The wall page went dark, so the display is powered off.");
        keep(() => backstop.dark());
        await power("off");
      } else {
        if (now === "awake") report("The wall page is awake, so the display is powered up.");
        if (!await powerUp()) continue;
        await power("show");
        keep(() => backstop.restart());
      }
    }
    changing = false;
  }

  function follow(message: KioskMessage) {
    if (message.kind === "no settings") return keep(() => remembered.forget());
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
     * ended has power again, and the backstop's idle time starts.
     */
    clientStarted() {
      return change("client started");
    },
    /** Ends every wait, and begins no further change of the screen: the client ends with its page server. */
    close() {
      closing.abort();
      endWait();
    },
  };
}
