// Tells a Firefox that hangs from a page that is silent and well, for the kiosk session's client, which ends the first
// (#512, ADR-0017). Ending a Firefox that is well is worse than leaving one that hangs, so silence counts only after a
// page of the wall display has said that it is alive (src/browser/signs-of-life.ts), and no more once a page has said
// that it leaves: a page that waits for approval, the setup screen and the browser's own error page say nothing, for
// however long.

const minute = 60_000;

/**
 * How long a page that said it is alive says nothing before its Firefox is taken to hang. It says so each minute, and
 * hidden pages did up to 86 seconds apart: two words in a row can be lost.
 */
export const silentFor = 5 * minute;

/** How often the client looks. */
export const looksEvery = 5_000;
/** The most that one look adds to the silence: a computer that slept, or a client that was held up, heard nothing meanwhile. */
const mostPerLook = 2 * looksEvery;

/** How many pages that left are known. A page's last word arrives within seconds, if at all. */
const mostLeft = 100;

/** The least time from one restart for silence to the next, after the first, the second and so on in a row, up to the last. */
const pauses = [10, 20, 40, 60].map((minutes) => minutes * minute);
/** A Firefox that ran for this long after a restart did not hang again after its start: the next pause is the first again. */
const calmAfter = 3 * 60 * minute;

/** The last restart for silence in this session, by a clock nobody sets, and how many there were in a row. */
export type SilentRestart = { at: number; inRow: number };

export interface FirefoxWatchAdapters {
  /** Milliseconds, by a clock nobody sets. */
  now(): number;
  /** Kept from one client of the session to the next. */
  restarts: { read(): SilentRestart | undefined; save(restart: SilentRestart): void };
  report(line: string): void;
}

/** An error's code or class for the log. Its message can hold a path. */
function errorKind(error: unknown) {
  if (!(error instanceof Error)) return "no-error-object";
  return "code" in error && typeof error.code === "string" && /^\w{1,64}$/.test(error.code) ? error.code : error.constructor.name;
}

export function firefoxWatch({ now, restarts, report }: FirefoxWatchAdapters) {
  /** How long the page has been silent. Undefined while no page has said that it is alive, or the last one left. */
  let silence: number | undefined;
  let lookedAt = now();
  let saidWaits = false;
  /** The page that said last that it is alive, by the id that it gave itself. */
  let current: string | undefined;
  /** Pages that left. Each word is a request of its own, so one of these may still arrive after that. */
  const gone = new Set<string>();

  return {
    /** The page given said that it is alive. */
    alive(page: string) {
      if (gone.has(page)) return;
      current = page;
      silence = 0;
      saidWaits = false;
    },
    /**
     * The page given leaves, or, with none given, the client serves a page of its own in place of any: what comes may say nothing.
     * A page that stays open while the client's page is fetched beside it is no longer watched, which errs on the safe side.
     */
    left(page = current) {
      if (page !== undefined) gone.add(page);
      for (const oldest of gone) {
        if (gone.size <= mostLeft) break;
        gone.delete(oldest);
      }
      // The page that came in its place may have been heard before this.
      if (page !== current) return;
      current = undefined;
      silence = undefined;
      saidWaits = false;
    },
    /** Looks once. True when Firefox is to be ended, which the caller then does. */
    look() {
      const time = now();
      const passed = Math.min(Math.max(time - lookedAt, 0), mostPerLook);
      lookedAt = time;
      if (silence === undefined) return false;
      silence += passed;
      if (silence < silentFor) return false;
      const last = restarts.read();
      const inRow = last && time - last.at < calmAfter ? last.inRow : 0;
      const pause = inRow === 0 ? 0 : pauses[Math.min(inRow, pauses.length) - 1]!;
      const silentMinutes = Math.round(silence / minute);
      if (last && time - last.at < pause) {
        if (!saidWaits) report(`The wall page has said nothing for ${silentMinutes} minutes, so Firefox seems to hang again. It was started again for that ${Math.round((time - last.at) / minute)} minutes ago, so it is ended ${pause / minute} minutes after that, unless the page is heard (restarts for silence in a row: ${inRow}).`);
        saidWaits = true;
        return false;
      }
      try {
        restarts.save({ at: time, inRow: inRow + 1 });
      } catch (error) {
        // A restart that the next client does not know of could be made again and again without a pause.
        if (!saidWaits) report(`The wall page has said nothing for ${silentMinutes} minutes, so Firefox seems to hang, but it is left running, as a restart of it could not be noted (${errorKind(error)}).`);
        saidWaits = true;
        return false;
      }
      report(`The wall page has said nothing for ${silentMinutes} minutes, though it had not left, so Firefox is taken to hang: it is ended, and the kiosk session starts it again (restarts for silence in a row: ${inRow + 1}).`);
      silence = undefined;
      return true;
    },
  };
}
