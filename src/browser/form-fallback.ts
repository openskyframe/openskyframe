// Shows an event form whose wall script did not get as far as showing it (#417). Such a form is served hidden, for the
// wall script to show once it has cleared what a disconnection left behind. The script may throw before that, or not
// arrive whole.
// Browser source (ADR-0013). A script of its own, in the page before the form, which imports nothing: it shares one scope
// with the wall script, and must run whatever became of that one.

type FallbackElement = { hidden: boolean; textContent: string | null };

/** The parts of a browser window the fallback uses. A page passes its own global object. */
export type FallbackWindow = {
  document: {
    querySelector(selector: string): FallbackElement | null;
    addEventListener(type: "DOMContentLoaded", listener: () => void): void;
  };
};

/** Selectors of what the fallback looks for, which the server writes into the page from the declared hooks. */
export type FallbackSelectors = {
  /** This script, which the wall script takes off the page as it undertakes to show the form itself. */
  fallback: string;
  form: string;
  /** What the page has after its form: it is there only when the whole form is. */
  afterForm: string;
  /** The page's status line, the text in it, and its way back to the calendar. */
  status: string;
  statusText: string;
  returnToCalendar: string;
};

/**
 * Waits for the browser to have read the page to its end, however long that takes: by then the wall script has run, or
 * never will. So nothing here goes by time, and a slow script is never overtaken. It sends nothing.
 */
export function showFormWithoutWallScript({ document }: FallbackWindow, selectors: FallbackSelectors) {
  document.addEventListener("DOMContentLoaded", () => {
    const find = (selector: string) => document.querySelector(selector);
    if (!find(selectors.fallback)) return;
    const form = find(selectors.form);
    if (form && find(selectors.afterForm)) {
      form.hidden = false;
      return;
    }
    // Of a form that arrived in part, fields may be missing that it would then be sent without.
    const [status, text, link] = [selectors.status, selectors.statusText, selectors.returnToCalendar].map(find);
    if (text) text.textContent = "This page did not load completely.";
    if (link) link.hidden = false;
    if (status) status.hidden = false;
  });
}
