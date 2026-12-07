// While a wall display shows its pairing code, checks whether the administrator has approved it.
// Browser source (ADR-0013).
import { wallCalendarPath, wallPairingPath, wallPairingStatusPath } from "./wall-addresses.ts";

const approvalCheckDelay = 3000;

export type PairingCodePage = {
  /** Asks the server; rejects when the server cannot be reached. */
  request(path: string): Promise<{ status: number }>;
  /** Replaces this page with the one at the address. */
  open(address: string): void;
  later(action: () => void, delay: number): void;
};

export function awaitPairingApproval({ request, open, later }: PairingCodePage) {
  async function checkApproval() {
    try {
      const response = await request(wallPairingStatusPath);
      if (response.status === 200) {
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
