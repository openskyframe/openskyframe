// While a wall display shows its pairing code, checks whether the administrator has approved it, and warns before the
// code expires.
// Browser source (ADR-0013).
import { awakeUntakenKey } from "./last-touch.ts";
import { wallCalendarPath, wallPairingPath, wallPairingStatusPath } from "./wall-addresses.ts";
import type { WallClock, WallStorage } from "./wall-connection.ts";

const approvalCheckDelay = 3000;
/** How long the page of the form that was sent is waited for. A page that is still there then was not replaced. */
const longestSubmission = 30_000;

export type PairingCodePage = {
  /** Asks the server; rejects when the server cannot be reached. */
  request(path: string): Promise<{ status: number }>;
  /** Replaces this page with the one at the address. */
  open(address: string): void;
  later(action: () => void, delay: number): void;
  /** What the browser keeps for this window alone. Reading it can throw. */
  session(): Pick<WallStorage, "setItem">;
  /** Calls the action each time Show a new code is on its way to the server. */
  whenSubmitted(action: () => void): void;
  /** Calls the action each time the browser shows this page again as it was, after another one. */
  whenRestored(action: () => void): void;
};

/**
 * Checks every 3 seconds whether the administrator approved the display, and leaves for the calendar when they did and for
 * the start of pairing when the code is gone. While Show a new code is on its way it goes on checking and leaves for
 * nothing: the browser would drop the press for it, and the answer to the press leads to the page that is right.
 */
export function awaitPairingApproval({ request, open, later, session, whenSubmitted, whenRestored }: PairingCodePage) {
  /** The press whose answer is waited for. */
  let submission: object | undefined;
  whenSubmitted(() => {
    const own = submission = {};
    later(() => { if (submission === own) submission = undefined; }, longestSubmission);
  });
  whenRestored(() => { submission = undefined; });

  async function checkApproval() {
    try {
      const response = await request(wallPairingStatusPath);
      if (response.status === 200) {
        // Whoever approves the display is about to look at it, as whoever touches it is: the packaged client's screen may
        // have been powered off behind this page, which cannot tell, so the calendar says that it is awake (kiosk-link.ts).
        try { session().setItem(awakeUntakenKey, "1"); } catch { /* A screen without power waits for a touch. */ }
      }
      const leadsTo = response.status === 200 ? wallCalendarPath : response.status === 410 ? wallPairingPath : undefined;
      if (leadsTo !== undefined && !submission) {
        open(leadsTo);
        return;
      }
    } catch {
      // Retry when the server is reachable again.
    }
    later(checkApproval, approvalCheckDelay);
  }

  checkApproval();
}

/** The times left at which the page says anew how long the code still lasts: often enough to act on, and never by the second. */
const warnedAt = [{ left: 60_000, time: "1 minute" }, { left: 30_000, time: "30 seconds" }, { left: 10_000, time: "10 seconds" }];

/**
 * What the page of a pairing code says of the time the code has left, in milliseconds: nothing before its last minute.
 * It stays true until the next time it changes, so that a screen reader is told three times and not of every second.
 */
export function pairingCodeWarning(left: number) {
  if (left <= 0) return "This code has expired. To go on, choose Show a new code.";
  const time = warnedAt.findLast((warned) => left <= warned.left)?.time;
  return time === undefined ? "" : `This code expires in less than ${time}. To go on, choose Show a new code.`;
}

export type ExpiringCode = {
  /** How many milliseconds the code had left as the page was rendered. */
  left: number;
  clock: Pick<WallClock, "monotonic" | "wait">;
  /** Puts what is said into the page's status message. */
  say(warning: string): void;
};

/** Says how long the code still lasts, each time that changes. Setting the display's clock moves none of it. */
export function warnBeforeCodeExpires({ left, clock, say }: ExpiringCode) {
  const expiresAt = clock.monotonic() + left;
  let said = pairingCodeWarning(left);
  function tell() {
    const leftNow = expiresAt - clock.monotonic();
    const warning = pairingCodeWarning(leftNow);
    if (warning !== said) say(warning);
    said = warning;
    if (leftNow <= 0) return;
    const next = warnedAt.find((warned) => warned.left < leftNow)?.left ?? 0;
    clock.wait(leftNow - next, tell);
  }
  tell();
}
