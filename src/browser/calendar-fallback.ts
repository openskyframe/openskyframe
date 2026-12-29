// Says that the calendar is not shown when a calendar view's wall script did not get as far as showing it (#468). The
// centre of such a page is served hidden, for the wall script to show once it has kept the calendar. A script that
// failed never asks the server again, and has not found whether the page is older than a disconnection, so its calendar
// is taken off the page instead, with the regions around it.
// Browser source (ADR-0013). A script of its own, in the page's head, which imports nothing: it shares one scope with
// the wall script, and must run whatever became of that one.

type CalendarFallbackElement = {
  hidden: boolean;
  /** What a template element holds. */
  content?: unknown;
  remove(): void;
  replaceChildren(...nodes: unknown[]): void;
};

/** The parts of a browser window the fallback uses. A page passes its own global object. */
export type CalendarFallbackWindow = {
  document: {
    title: string;
    body: { append(element: CalendarFallbackElement): void };
    createElement(name: "main"): CalendarFallbackElement;
    querySelector(selector: string): CalendarFallbackElement | null;
    querySelectorAll(selector: string): Iterable<CalendarFallbackElement>;
    addEventListener(type: "DOMContentLoaded", listener: () => void): void;
  };
};

/** What the server writes into the page for the fallback: selectors from the declared hooks, and the page's title. */
export type CalendarFallbackPage = {
  /** This script, which the wall script takes off the page as it undertakes to show the calendar itself. */
  fallback: string;
  /** The template that holds what the centre says instead of the calendar. */
  message: string;
  regions: string;
  title: string;
};

/**
 * Waits for the browser to have read the page to its end, however long that takes: by then the wall script has run, or
 * never will. So nothing here goes by time, and a slow script is never overtaken. It sends nothing. A calendar that is
 * on screen already stays, whatever the wall script did after showing it.
 */
export function sayCalendarNotShown({ document }: CalendarFallbackWindow, page: CalendarFallbackPage) {
  document.addEventListener("DOMContentLoaded", () => {
    const message = document.querySelector(page.message);
    let centre = document.querySelector("main");
    if (!document.querySelector(page.fallback) || !message || centre && !centre.hidden) return;
    for (const region of document.querySelectorAll(page.regions)) region.remove();
    if (!centre) {
      // The page was cut short before its centre.
      centre = document.createElement("main");
      document.body.append(centre);
    }
    centre.replaceChildren(message.content);
    centre.hidden = false;
    document.title = page.title;
  });
}
