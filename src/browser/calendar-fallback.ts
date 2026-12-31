// Says that the calendar is not shown when a calendar view's wall script did not get as far as showing it (#468). The
// centre of such a page is served hidden, for the wall script to show once it has asked to keep the calendar. A script that
// failed never asks the server again, and has not found whether the page is older than a disconnection, so its calendar
// is taken off the page instead, with the regions around it. The wall script says so itself when it cannot keep the
// calendar. Such a page opens its calendar again by itself about once a minute (#497).
// Browser source (ADR-0013). A script of its own, in the page's head, which must run whatever became of the wall script.
// It is given a scope of its own (wall-view.ts), since the wall script declares the same names.
import { markReplacements } from "./last-touch.ts";
import { whenPageRead, type PageReadWindow } from "./page-read.ts";
import type { ReplacementMark } from "./last-touch.ts";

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
  hidden: boolean;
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
  sessionStorage: ReplacementMark["session"];
  Date: { now(): number };
  addEventListener(type: "beforeunload" | "pointerdown" | "keydown", listener: () => void): void;
  AbortSignal: { timeout(duration: number): unknown };
  MutationObserver: new (listener: () => void) => { observe(target: unknown, options: { childList: true }): void };
  fetch(address: string, options: { cache: "no-store"; redirect: "follow"; signal: unknown }): Promise<{ status: number; text(): Promise<string> }>;
};

/** What the fallback looks for: selectors from the declared hooks, and the id of the page's centre. */
export type CalendarFallbackPage = {
  /** The fallback's script, which the wall script takes off the page as it undertakes to show the calendar itself. */
  fallback: string;
  /** The template that holds what the centre says instead of the calendar. */
  message: string;
  regions: string;
  centreId: string;
  /** What the idle display lays over the page. */
  cover: string;
  /** What a calendar view of this server has, and what each of its pages for a display without access has. */
  calendar: string;
  withoutAccess: string;
  /** How long the browser has to leave the page once it has begun to, or once something was pressed, in milliseconds. */
  longestDeparture: number;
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
 * first, and opened only when all of it has come and it is a calendar, or a page of this server for a display without
 * access: anything else may be from what stands before a server that is not there. Until then nothing on this page changes.
 * Nobody touched the display for this. The page is marked as the wall display's other replacements are, so that the one
 * that comes does not count as opened, and none is made while the display is dark, which the next page would light. The
 * touch that wakes the display begins one at once.
 */
function openAgainByItself(browser: CalendarFallbackWindow, address: string, page: Omit<CalendarFallbackPage, "fallback">) {
  // What the household pressed is not overtaken: the browser may be leaving for it, or about to.
  let presses = 0;
  const leaveAlone = () => {
    presses += 1;
    browser.setTimeout(() => { presses -= 1; }, page.longestDeparture);
  };
  for (const event of ["beforeunload", "pointerdown", "keydown"] as const) browser.addEventListener(event, leaveAlone);
  const isCovered = () => browser.document.querySelector(page.cover) !== null;
  const isFree = () => presses === 0 && !isCovered();
  const { reload } = markReplacements({ goTo() {}, reload: () => browser.location.reload() }, () => browser.document.hidden, {
    clock: { now: () => browser.Date.now() },
    // Reading `sessionStorage` itself can throw, so it is read where the mark expects that.
    session: {
      getItem: (key) => browser.sessionStorage.getItem(key),
      setItem: (key, value) => browser.sessionStorage.setItem(key, value),
      removeItem: (key) => browser.sessionStorage.removeItem(key),
    },
  });
  const isAnswered = async () => {
    try {
      const reply = await browser.fetch(address, { cache: "no-store", redirect: "follow", signal: browser.AbortSignal.timeout(page.answerTimeout) });
      const text = await reply.text();
      // A display that was never paired, or waits for approval, is refused with such a page.
      return reply.status === 200 && text.includes(page.calendar) || [200, 403].includes(reply.status) && text.includes(page.withoutAccess);
    } catch {
      return false;
    }
  };
  let asking = false;
  const tryOnce = async () => {
    if (asking || !isFree()) return;
    asking = true;
    const answered = await isAnswered();
    asking = false;
    if (!answered || !isFree()) return;
    // Loaded again, and not gone to, so that the browser keeps this for the page that comes.
    browser.history.replaceState(page.openedByItself, "", address);
    reload();
  };
  const tryAgain = async () => {
    await tryOnce();
    browser.setTimeout(tryAgain, page.retryInterval);
  };
  browser.setTimeout(tryAgain, page.retryInterval);
  // The idle display keeps the touch that wakes it from the page, and its cover there until that touch is over. So the
  // touch is no press here, and whatever is pressed next is one.
  let covered = isCovered();
  new browser.MutationObserver(() => {
    const wasCovered = covered;
    covered = isCovered();
    if (wasCovered && !covered) void tryOnce();
  }).observe(browser.document.body, { childList: true });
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
