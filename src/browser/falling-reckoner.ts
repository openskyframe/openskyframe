// What reckons the rounds of "Falling pieces" on a live page: a worker, and the page itself when the worker does not.
// The worker's script comes from the server, which may be lost, or hang, or be another version by now, while the page is
// held under the picture. So the picture goes on with the calendar it has whatever becomes of the server. ADR-0025 has why.
// Browser source (ADR-0013). Knows no browser.
import type { Reckoning, RoundReckoner } from "./falling-round.ts";
import type { WallClock } from "./wall-connection.ts";

/**
 * How many milliseconds a worker has for a round before the page begins to reckon it too. The worker goes on, so that a
 * machine that is slow and no more does not lose what it has done, and whichever is first gives the round, the same one.
 */
export const answersWithin = 5000;

/** Reckons each round in a worker, and on the page when that fails or says nothing for too long. */
export function workerOrPage(worker: RoundReckoner, page: RoundReckoner, clock: Pick<WallClock, "wait">): RoundReckoner {
  return {
    reckon(given) {
      let found: ReturnType<Reckoning["outcome"]>;
      let onPage: Reckoning | undefined;
      let over = false;
      const byPage = () => {
        if (!over) onPage ??= page.reckon(given);
      };
      const callOff = clock.wait(answersWithin, () => { if (!outcome()) byPage(); });
      const inWorker = worker.reckon(given, byPage);
      function stop() {
        over = true;
        callOff();
        inWorker.stop();
        onPage?.stop();
      }
      function outcome() {
        if (over) return found;
        found = inWorker.outcome() ?? onPage?.outcome();
        if (found) stop();
        return found;
      }
      return { outcome, stop };
    },
  };
}
