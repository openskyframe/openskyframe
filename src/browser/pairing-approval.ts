// While a wall display shows its pairing code, checks whether the administrator has approved it.
// Browser source (ADR-0013).
import { awakeUntakenKey } from "./last-touch.ts";
import { wallCalendarPath, wallPairingPath, wallPairingStatusPath } from "./wall-addresses.ts";
import type { WallStorage } from "./wall-connection.ts";

const approvalCheckDelay = 3000;

export type PairingCodePage = {
  /** Asks the server; rejects when the server cannot be reached. */
  request(path: string): Promise<{ status: number }>;
  /** Replaces this page with the one at the address. */
  open(address: string): void;
  later(action: () => void, delay: number): void;
  /** What the browser keeps for this window alone. Reading it can throw. */
  session(): Pick<WallStorage, "setItem">;
};

export function awaitPairingApproval({ request, open, later, session }: PairingCodePage) {
  async function checkApproval() {
    try {
      const response = await request(wallPairingStatusPath);
      if (response.status === 200) {
        // Whoever approves the display is about to look at it, as whoever touches it is: the packaged client's screen may
        // have been powered off behind this page, which cannot tell, so the calendar says that it is awake (kiosk-link.ts).
        try { session().setItem(awakeUntakenKey, "1"); } catch { /* A screen without power waits for a touch. */ }
        open(wallCalendarPath);
        return;
      }
      if (response.status === 410) {
        open(wallPairingPath);
        return;
      }
    } catch {
      // Retry when the server is reachable again.
    }
    later(checkApproval, approvalCheckDelay);
  }

  checkApproval();
}
