// The panel an event is added, edited or deleted in, as the browser has it: a dialog that Escape or a press outside it
// closes, whose form is given back the draft that was kept of it.
// Browser source (ADR-0013). The page behaviours start it before those of the form's fields, and hand it to the connection
// module's browser adapter, since the module decides whether the panel closes. The Firefox suite is what proves it.
import { draftIn, isChanged, putDraft } from "./event-drafts.ts";
import { hookSelector, wallFormFields, wallHooks } from "./wall-markup.ts";
import type { DraftField, DraftSubject, eventDrafts } from "./event-drafts.ts";
import type { EventPanel, PanelDismissal } from "./wall-connection.ts";

type PanelEvent = { type: string; target: unknown; key: string; defaultPrevented: boolean; isComposing: boolean; clientX: number; clientY: number; preventDefault(): void };
type PanelElement = {
  hidden: boolean;
  elements: Iterable<DraftField>;
  querySelector(selector: string): PanelElement | null;
  closest(selector: string): PanelElement | null;
  hasAttribute(name: string): boolean;
  matches(selector: string): boolean;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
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
const restoredId = "panel-draft-restored";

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
  // A deletion is confirmed and holds no draft, and nor does the page that asks for a second look at a series edit.
  const deletes = form.matches(`[${wallHooks.eventMutation}="Deleting"]`);
  const holdsDraft = subject.event === undefined || form.querySelector(hookSelector(wallHooks.eventDraft)) !== null;
  drafts.holdSent();
  const kept = holdsDraft ? drafts.kept(subject) : undefined;
  // The server's answer to a form holds the draft that was posted as rendered, and the one that was kept as it was sent
  // says what of it was changed. A page the browser loaded again has its fields filled in by the browser, later than any.
  const earlier = form.hasAttribute(wallHooks.draftOpen) ? kept ?? "unknown" : undefined;
  if (kept && !earlier && !fields().some(isChanged)) {
    putDraft(fields(), kept);
    const line = form.querySelector(hookSelector(wallHooks.draftRestored));
    if (line && fields().some(isChanged)) {
      line.hidden = false;
      line.setAttribute("id", restoredId);
      dialog.setAttribute("aria-describedby", restoredId);
    }
  }

  return {
    start(): OpenedPanel {
      // An event that is gone has no draft any more, whatever its form still holds.
      let gone = false;
      let usedKeys = false;
      for (const type of ["keydown", "pointerdown"]) {
        browser.addEventListener(type, () => { usedKeys = type === "keydown"; }, { capture: true, passive: true });
      }
      return {
        keepDraft(sent) {
          if (gone) return;
          if (!holdsDraft) {
            if (sent) drafts.markSent(subject, deletes ? "gone" : "saved");
            return;
          }
          const draft = draftIn(fields(), earlier);
          if (draft) drafts.keep(subject, draft, sent !== undefined);
          else drafts.forget(subject);
        },
        discardDraft(because) {
          if (because === "gone") {
            gone = true;
            drafts.forgetGone(subject);
          } else if (!deletes) drafts.forget(subject);
        },
        onDismiss(listener: (dismissal: PanelDismissal) => void) {
          browser.addEventListener("keydown", (event) => {
            if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
            event.preventDefault();
            listener("keeps the draft");
          });
          // A press closes the panel that began and ended outside it. One that selects text may do either in the panel, and
          // the browser then says that what holds both was clicked.
          let beganOutside = false;
          outside.addEventListener("pointerdown", (event) => { beganOutside = event.target === outside; });
          outside.addEventListener("click", (event) => {
            const { left, top, right, bottom } = dialog.getBoundingClientRect();
            const endedInside = event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom;
            if (beganOutside && event.target === outside && !endedInside) listener("keeps the draft");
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
