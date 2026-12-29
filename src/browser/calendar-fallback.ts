// Says that the calendar is not shown when a calendar view's wall script did not get as far as showing it (#468). The
// centre of such a page is served hidden, for the wall script to show once it has kept the calendar. A script that
// failed never asks the server again, and has not found whether the page is older than a disconnection, so its calendar
// is taken off the page instead, with the regions around it. The wall script says so itself when it cannot keep the
// calendar. Such a page opens its calendar again by itself about once a minute (#497).
// Browser source (ADR-0013). A script of its own, in the page's head: it shares one scope with the wall script, which has
// the same functions, and must run whatever became of that one. So what it imports declares functions alone.
import { whenPageRead, type PageReadWindow } from "./page-read.ts";

type CalendarFallbackElement = {
  hidden: boolean;
  id: string;
  tabIndex: number;
  /** What a template element holds. */
  content?: { querySelector(selector: string): { textContent: string | null; href?: string; removeAttribute(name: string): void } | null };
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
export type CalendarFallbackWindow = PageReadWindow & {
  document: CalendarFallbackDocument;
  history: { state: unknown; replaceState(state: unknown, unused: "", address?: string): void };
  location: { reload(): void };
  addEventListener(type: "beforeunload" | "pointerdown" | "keydown", listener: () => void): void;
  AbortSignal: { timeout(duration: number): unknown };
  fetch(address: string, options: { cache: "no-store"; redirect: "manual"; signal: unknown }): Promise<{ status: number; type: string; text(): Promise<string> }>;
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
  /** How long a try to open the calendar again is put off after a finger or a key has come down. */
  longestPress: number;
  /** How long the page waits before each try, and how long the server then has to answer. */
  retryInterval: number;
  answerTimeout: number;
  /** What the browser keeps for a page that the page before it opened by itself. */
  openedByItself: string;
};

/**
 * Puts the message in place of the calendar, takes the regions around it off the page, and opens the page of the
 * message's button about once a minute from then on.
 */
export function putCalendarNotShown(browser: CalendarFallbackWindow, page: Omit<CalendarFallbackPage, "fallback">) {
  const { document } = browser;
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
  const button = content.querySelector("a");
  centre.replaceChildren(content);
  centre.hidden = false;
  // Its address is a whole one only once it is on the page.
  if (button?.href) openAgainByItself(browser, button.href, page);
}

/**
 * Tries once a minute to open an address, for as long as the page is there. The browser would put a page of its own in
 * place of this one if the server could not be reached, and nothing tries again from there. So the page is asked for
 * first, and opened only when all of it has come. An answer with an error of the server is none: it may be from what
 * stands before a server that is not there. Until then nothing on this page changes.
 */
function openAgainByItself(browser: CalendarFallbackWindow, address: string, page: Omit<CalendarFallbackPage, "fallback">) {
  // What the household pressed is not overtaken: the browser may be leaving for it, or about to.
  let presses = 0;
  const leaveAlone = (duration: number) => () => {
    presses += 1;
    browser.setTimeout(() => { presses -= 1; }, duration);
  };
  browser.addEventListener("beforeunload", leaveAlone(page.longestDeparture));
  browser.addEventListener("pointerdown", leaveAlone(page.longestPress));
  browser.addEventListener("keydown", leaveAlone(page.longestPress));
  const isAnswered = async () => {
    try {
      // A redirect is not followed: it is the server's answer, and is for the page that is opened.
      const reply = await browser.fetch(address, { cache: "no-store", redirect: "manual", signal: browser.AbortSignal.timeout(page.answerTimeout) });
      await reply.text();
      return reply.status < 500;
    } catch {
      return false;
    }
  };
  const tryAgain = async () => {
    if (await isAnswered() && presses === 0) {
      // Loaded again, and not gone to, so that the browser keeps this for the page that comes.
      browser.history.replaceState(page.openedByItself, "", address);
      browser.location.reload();
    }
    browser.setTimeout(tryAgain, page.retryInterval);
  };
  browser.setTimeout(tryAgain, page.retryInterval);
}

/**
 * Says it once the page is read (`whenPageRead`), when the wall script has not undertaken to show the calendar by then. A
 * calendar that is on screen already stays, whatever the wall script did after showing it.
 */
export function sayCalendarNotShown(browser: CalendarFallbackWindow, page: CalendarFallbackPage) {
  const { document } = browser;
  if (browser.history.state === page.openedByItself) {
    // The page before this one said it, and a screen reader is not told of it anew each minute.
    browser.history.replaceState(null, "");
    document.querySelector(page.message)?.content?.querySelector("[role=status]")?.removeAttribute("role");
  }
  whenPageRead(browser, page.longestDeparture, () => {
    if (document.querySelector(page.fallback) && document.querySelector("main")?.hidden !== false) putCalendarNotShown(browser, page);
  });
}
