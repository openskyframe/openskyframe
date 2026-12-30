// When the browser has read a page to its end, for the two scripts that stand in for a wall script that failed
// (form-fallback.ts, calendar-fallback.ts).
// Browser source (ADR-0013). It is in each of those scripts, and in the wall script.

/** The parts of a browser window this uses. A page passes its own global object. */
export type PageReadWindow = {
  document: { addEventListener(type: "DOMContentLoaded", listener: () => void): void };
  addEventListener(type: "beforeunload", listener: () => void): void;
  setTimeout(action: () => void, delay: number): unknown;
};

/**
 * Does something once the browser has read the page to its end, however long that takes: by then the wall script has
 * run, or never will. So nothing goes by time, and a slow script is never overtaken.
 * Firefox ends a page that is still arriving as it begins to leave it, for a link that was pressed, a form that was sent
 * or to load it again, and keeps it on screen until the next page is there. Nothing has failed then: nothing is done,
 * unless the browser has not left the page after all.
 * `longestDeparture`: how long the browser has to leave the page once it has begun to, in milliseconds.
 */
export function whenPageRead(browser: PageReadWindow, longestDeparture: number, action: () => void) {
  let leaving = false;
  browser.addEventListener("beforeunload", () => { leaving = true; });
  browser.document.addEventListener("DOMContentLoaded", () => {
    if (leaving) browser.setTimeout(action, longestDeparture);
    else action();
  });
}
