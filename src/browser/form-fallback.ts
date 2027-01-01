// Shows an event form whose wall script did not get as far as showing it (#417). Such a form is served hidden, for the
// wall script to show, on a display that was disconnected once it has cleared what that left behind. The script may throw
// before that, or not arrive whole.
// Browser source (ADR-0013). A script of its own, in the page before the form, which must run whatever became of the wall
// script. It is given a scope of its own (wall-view.ts), since the wall script declares the same names.
import { whenPageRead, type PageReadWindow } from "./page-read.ts";

type FallbackElement = { hidden: boolean; textContent: string | null };

/** The parts of a browser window the fallback uses. A page passes its own global object. */
export type FallbackWindow = PageReadWindow & { document: { querySelector(selector: string): FallbackElement | null } };

/** What the server writes into the page for the fallback: selectors of what it looks for, from the declared hooks. */
export type FormFallbackPage = {
  /** This script, which the wall script takes off the page as it undertakes to show the form itself. */
  fallback: string;
  form: string;
  /** What the page has after its form: it is there only when the whole form is. */
  afterForm: string;
  /** The page's status line, the text in it, and its way back to the calendar. */
  status: string;
  statusText: string;
  returnToCalendar: string;
  /** How long the browser has to leave the page once it has begun to, in milliseconds. */
  longestDeparture: number;
};

/** Shows it once the page is read (`whenPageRead`), when the wall script has not undertaken to by then. It sends nothing. */
export function showFormWithoutWallScript(browser: FallbackWindow, page: FormFallbackPage) {
  whenPageRead(browser, page.longestDeparture, () => {
    const find = (selector: string) => browser.document.querySelector(selector);
    if (!find(page.fallback)) return;
    const form = find(page.form);
    if (form && find(page.afterForm)) {
      form.hidden = false;
      return;
    }
    // Of a form that arrived in part, fields may be missing that it would then be sent without.
    const [status, text, link] = [page.status, page.statusText, page.returnToCalendar].map(find);
    if (text) text.textContent = "This page did not load completely.";
    if (link) link.hidden = false;
    if (status) status.hidden = false;
  });
}
