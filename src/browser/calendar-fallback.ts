// Says that the calendar is not shown when a calendar view's wall script did not get as far as showing it (#468). The
// centre of such a page is served hidden, for the wall script to show once it has kept the calendar. A script that
// failed never asks the server again, and has not found whether the page is older than a disconnection, so its calendar
// is taken off the page instead, with the regions around it. The wall script says so itself when it cannot keep the
// calendar.
// Browser source (ADR-0013). A script of its own, in the page's head, which imports nothing: it shares one scope with
// the wall script, which has the same functions, and must run whatever became of that one.

type CalendarFallbackElement = {
  hidden: boolean;
  id: string;
  tabIndex: number;
  /** What a template element holds. */
  content?: { querySelector(selector: string): { textContent: string | null } | null };
  remove(): void;
  replaceChildren(...nodes: unknown[]): void;
};

type CalendarFallbackDocument = {
  title: string;
  body: { append(element: CalendarFallbackElement): void };
  createElement(name: "main"): CalendarFallbackElement;
  querySelector(selector: string): CalendarFallbackElement | null;
  querySelectorAll(selector: string): Iterable<CalendarFallbackElement>;
};

/** The parts of a browser window the fallback uses. A page passes its own global object. */
export type CalendarFallbackWindow = {
  document: CalendarFallbackDocument & { addEventListener(type: "DOMContentLoaded", listener: () => void): void };
  addEventListener(type: "beforeunload", listener: () => void): void;
  setTimeout(action: () => void, delay: number): unknown;
};

/** What the fallback looks for: selectors from the declared hooks, and the id of the page's centre. */
export type CalendarFallbackPage = {
  /** The fallback's script, which the wall script takes off the page as it undertakes to show the calendar itself. */
  fallback: string;
  /** The template that holds what the centre says instead of the calendar. */
  message: string;
  regions: string;
  centreId: string;
  /** How long the browser has to leave the page once it has begun to, in milliseconds. */
  longestDeparture: number;
};

/** Puts the message in place of the calendar, and takes the regions around it off the page. It sends nothing. */
export function putCalendarNotShown(document: CalendarFallbackDocument, page: Pick<CalendarFallbackPage, "message" | "regions" | "centreId">) {
  const content = document.querySelector(page.message)?.content;
  if (!content) return;
  for (const region of document.querySelectorAll(page.regions)) region.remove();
  let centre = document.querySelector("main");
  if (!centre) {
    // The page was cut short before its centre, which the skip link leads to.
    centre = document.createElement("main");
    centre.id = page.centreId;
    centre.tabIndex = -1;
    document.body.append(centre);
  }
  document.title = content.querySelector("h1")?.textContent + " \u00b7 OpenSkyframe";
  centre.replaceChildren(content);
  centre.hidden = false;
}

/**
 * Waits for the browser to have read the page to its end, however long that takes: by then the wall script has run, or
 * never will. So nothing here goes by time, and a slow script is never overtaken. A calendar that is on screen already
 * stays, whatever the wall script did after showing it.
 * Firefox ends a page that is still arriving as it begins to leave it, for a link that was pressed or to load it again,
 * and keeps it on screen until the next page is there. Nothing has failed then: the page says nothing, unless the
 * browser has not left it after all.
 */
export function sayCalendarNotShown(browser: CalendarFallbackWindow, page: CalendarFallbackPage) {
  const { document } = browser;
  let leaving = false;
  const say = () => {
    if (document.querySelector(page.fallback) && document.querySelector("main")?.hidden !== false) putCalendarNotShown(document, page);
  };
  browser.addEventListener("beforeunload", () => { leaving = true; });
  document.addEventListener("DOMContentLoaded", () => {
    if (leaving) browser.setTimeout(say, page.longestDeparture);
    else say();
  });
}
