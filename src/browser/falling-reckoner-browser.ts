// What reckons the rounds of "Falling pieces" in a browser, so that no frame waits for it and a touch is never kept
// waiting. A live wall page has a worker for it, as long as it gets one (falling-reckoner.ts). The disconnected calendar
// page cannot have one: its policy lets it load nothing, and the server that a worker would come from may be gone. There,
// and where no worker is to be had, it is reckoned on the page, in slices that are short and leave room between them.
// Both give the same round for the same values. ADR-0025 has why.
// Browser source (ADR-0013). The Firefox suite is what proves it.
import { reckonRound } from "./falling-round.ts";
import type { GivenRound, Reckoning, RoundReckoner } from "./falling-round.ts";

/** How long a slice lasts, in ms, and how long the page is left to itself after it. */
const sliceLasts = 8;
const sliceRests = 16;

type RoundWorker = {
  postMessage(given: GivenRound): void;
  terminate(): void;
  onmessage: ((event: { data: ReturnType<Reckoning["outcome"]> }) => void) | null;
  onmessageerror: (() => void) | null;
  onerror: ((event: { preventDefault(): void }) => void) | null;
};
/** The parts of a browser window that are used here. A page passes its own global object. */
export type ReckoningWindow = {
  Worker: new (address: string) => RoundWorker;
  performance: { now(): number };
  setTimeout(action: () => void, after: number): number;
  clearTimeout(timer: number): void;
};

/** Reckons each round in a worker of its own, which ends with it. It fails where the worker does not start, breaks off, or says what cannot be read. */
export function workerReckoner(browser: Pick<ReckoningWindow, "Worker">, address: string): RoundReckoner {
  return {
    reckon(given, fails) {
      let outcome: ReturnType<Reckoning["outcome"]>;
      let worker: RoundWorker | undefined;
      const end = () => {
        worker?.terminate();
        worker = undefined;
      };
      const failed = () => {
        end();
        fails?.();
      };
      try {
        worker = new browser.Worker(address);
        worker.onmessage = ({ data }) => {
          outcome = data;
          end();
        };
        worker.onmessageerror = failed;
        worker.onerror = (event) => {
          event.preventDefault();
          failed();
        };
        worker.postMessage(given);
      } catch {
        failed();
      }
      return { outcome: () => outcome, stop: end };
    },
  };
}

/** Reckons each round on the page itself, a slice at a time. */
export function slicedReckoner(browser: Pick<ReckoningWindow, "performance" | "setTimeout" | "clearTimeout">): RoundReckoner {
  return {
    reckon(given) {
      const work = reckonRound(given);
      let outcome: ReturnType<Reckoning["outcome"]>;
      function slice() {
        const until = browser.performance.now() + sliceLasts;
        try {
          do {
            const step = work.next();
            if (step.done) {
              outcome = step.value;
              return;
            }
          } while (browser.performance.now() < until);
        } catch {
          outcome = "none";
          return;
        }
        timer = browser.setTimeout(slice, sliceRests);
      }
      let timer = browser.setTimeout(slice, 0);
      return { outcome: () => outcome, stop: () => browser.clearTimeout(timer) };
    },
  };
}
