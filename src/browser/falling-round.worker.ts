// The worker that reckons one round of "Falling pieces" for a live wall page (falling-reckoner-browser.ts): it is handed
// what the round is reckoned from, says what comes of it, and is ended by the page.
// Browser source (ADR-0013), with the types of a worker.
import { reckonRound } from "./falling-round.ts";

/** Answers the page. The worker's script passes its own global object. */
export function reckonForPage(worker: DedicatedWorkerGlobalScope) {
  worker.addEventListener("message", ({ data }) => {
    const work = reckonRound(data);
    let step = work.next();
    while (!step.done) step = work.next();
    worker.postMessage(step.value);
  });
}
