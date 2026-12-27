// The panel an event is added, edited or deleted in, as the browser has it: a dialog that Escape or a press outside it
// closes, whose form is given back the draft that was kept of it.
// Browser source (ADR-0013). The page behaviours start it before those of the form's fields, and hand it to the connection
// module's browser adapter, since the module decides whether the panel closes. The Firefox suite is what proves it.
import { draftEntries, putDraft } from "./event-drafts.ts";
import { hookSelector, wallFormFields, wallHooks } from "./wall-markup.ts";
import type { DraftField, DraftSubject, eventDrafts } from "./event-drafts.ts";
import type { EventPanel, PanelDismissal } from "./wall-connection.ts";

type PanelEvent = { type: string; target: unknown; key: string; defaultPrevented: boolean; isComposing: boolean; preventDefault(): void };
type PanelElement = {
  hidden: boolean;
  elements: Iterable<DraftField>;
  querySelector(selector: string): PanelElement | null;
  closest(selector: string): PanelElement | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  addEventListener(type: string, listener: (event: PanelEvent) => void): void;
  focus(options: { preventScroll: boolean; focusVisible: boolean }): void;
};

/** The parts of a browser window the panel uses. */
export type PanelWindow = {
  document: { querySelector(selector: string): PanelElement | null };
  addEventListener(type: string, listener: (event: PanelEvent) => void, options?: { capture: true; passive: true }): void;
};

const headingId = "panel-heading";

/** What the connection module's browser adapter needs of the panel. */
export type OpenedPanel = Pick<EventPanel, "keepDraft" | "discardDraft" | "onDismiss"> & {
  /** Takes the panel, and what dims the calendar behind it, off the screen. */
  takeOff(): void;
  focusHeading(): void;
  /** Whether what was last done on the page was done with the keyboard. */
  lastUsedKeys(): boolean;
};

/**
 * Opens the panel on a page that has one: its draft is there again. `start` is called once the fields' behaviours run:
 * from then on a field that differs was typed into.
 */
export function openEventPanel(browser: PanelWindow, drafts: ReturnType<typeof eventDrafts>) {
  const page = browser.document.querySelector(hookSelector(wallHooks.eventPanel));
  const dialog = page?.querySelector("section");
  const outside = page?.closest(".sheet");
  const heading = page?.querySelector("h1");
  const form = page?.querySelector("form" + hookSelector(wallHooks.eventMutation));
  if (!page || !dialog || !outside || !heading || !form) return undefined;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", headingId);
  heading.setAttribute("id", headingId);
  heading.setAttribute("tabindex", "-1");

  const fields = () => Array.from(form.elements);
  const stated = (name: string) => fields().find((field) => field.name === name)?.value;
  const subject: DraftSubject = {
    event: stated(wallFormFields.event), occurrence: stated(wallFormFields.occurrence), scope: stated(wallFormFields.scope),
  };
  // A deletion is confirmed and holds no draft.
  const holdsDraft = subject.event === undefined || form.querySelector(hookSelector(wallHooks.eventDraft)) !== null;
  // The server's answer to a form holds the draft that was posted, which is later than any that was kept.
  const answered = form.hasAttribute(wallHooks.draftOpen);
  const kept = holdsDraft ? drafts.take(subject) : undefined;
  if (kept && !answered) putDraft(fields(), kept);

  return {
    start(): OpenedPanel {
      const written = () => JSON.stringify(draftEntries(fields()));
      const asOpened = written();
      let usedKeys = false;
      for (const type of ["keydown", "pointerdown"]) {
        browser.addEventListener(type, () => { usedKeys = type === "keydown"; }, { capture: true, passive: true });
      }
      return {
        keepDraft(sent) {
          if (holdsDraft && (kept || answered || sent || written() !== asOpened)) drafts.keep(subject, draftEntries(fields()), sent !== undefined);
        },
        discardDraft() { if (holdsDraft) drafts.take(subject); },
        onDismiss(listener: (dismissal: PanelDismissal) => void) {
          browser.addEventListener("keydown", (event) => {
            if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
            event.preventDefault();
            listener("keeps the draft");
          });
          // A press that began in the panel, as one that selects text does, closes nothing wherever it ends.
          let beganOutside = false;
          outside.addEventListener("pointerdown", (event) => { beganOutside = event.target === outside; });
          outside.addEventListener("click", (event) => {
            if (beganOutside && event.target === outside) listener("keeps the draft");
          });
          form.querySelector("a.cancel")?.addEventListener("click", (event) => {
            event.preventDefault();
            listener("discards the draft");
          });
        },
        takeOff() { outside.hidden = true; },
        focusHeading() { heading.focus({ preventScroll: true, focusVisible: false }); },
        lastUsedKeys: () => usedKeys,
      };
    },
  };
}
