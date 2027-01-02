// A form with a draft that the browser is sending, from the press until the page that answers it takes this one's place,
// or until it is known that no answer came. Nothing else is to be posted meanwhile: the browser would drop it, and the
// page could no longer say which of its posts got no answer.
// Browser source (ADR-0013). Part of the connection module (wall-connection.ts).
import { longestDeparture, postWaitShownAfter } from "./wall-connection-timing.ts";
import type { WallClock } from "./wall-connection.ts";

/** What the page says while it waits, once a quick answer would have come. */
export const waitingForAnswer = "Waiting for the server to answer.";

/**
 * `changed` is called when what the page shows of the wait has changed. `unanswered` is called with the post when no answer
 * came: when the page is told so, or when the browser has not left it for so long that it has given up going.
 */
export function followPost<Post extends string>(clock: WallClock, { changed, unanswered }: { changed(): void; unanswered(post: Post): void }) {
  let onItsWay: Post | undefined;
  let isLate = false;
  let stopWaiting = (): void => undefined;
  function end() {
    const post = onItsWay;
    if (post === undefined) return;
    stopWaiting();
    onItsWay = undefined;
    isLate = false;
    unanswered(post);
  }
  return {
    /** The post on its way, if any. While there is one, no other can be made. */
    onItsWay: () => onItsWay,
    /** What the page says of it. */
    words: () => isLate ? waitingForAnswer : "",
    begin(post: Post) {
      onItsWay = post;
      stopWaiting = clock.wait(postWaitShownAfter, () => {
        isLate = true;
        stopWaiting = clock.wait(longestDeparture - postWaitShownAfter, end);
        changed();
      });
      changed();
    },
    /** No answer came, as the service worker says. */
    end,
  };
}
