// The panel an event is shown, added, edited or deleted in, as the browser has it: a dialog that Escape or a press outside
// it closes, whose form, if it holds one, is given back the draft that was kept of it.
// Browser source (ADR-0013). The page behaviours start it before those of the form's fields, and hand it to the connection
// module's browser adapter, since the module decides whether the panel closes. The Firefox suite is what proves it.
import { draftIn, isChanged, putDraft, restoredMessages } from "./event-drafts.ts";
import { showLinkTrying } from "./pressed-link.ts";
import { changeScopes } from "./wall-addresses.ts";
import { hookDataKey, hookSelector, wallFormFields, wallHooks } from "./wall-markup.ts";
import type { DraftField, DraftSubject, eventDrafts } from "./event-drafts.ts";
import type { EventPanel, PanelDismissal } from "./wall-connection.ts";

type PanelEvent = { type: string; target: unknown; key: string; defaultPrevented: boolean; isComposing: boolean; clientX: number; clientY: number; button: number; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; preventDefault(): void };
type PanelElement = {
  hidden: boolean;
  textContent: string | null;
  elements: Iterable<DraftField>;
  dataset: Record<string, string | undefined>;
  querySelector(selector: string): PanelElement | null;
  closest(selector: string): PanelElement | null;
  hasAttribute(name: string): boolean;
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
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
export type OpenedPanel = Pick<EventPanel, "draftAfterLostAnswer" | "keepDraft" | "discardDraft" | "onDismiss" | "showTrying"> & {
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
  // An event's details have no form.
  const form = page?.querySelector("form" + hookSelector(wallHooks.eventMutation));
  const details = page?.querySelector(hookSelector(wallHooks.eventDetails));
  if (!page || !dialog || !outside || !heading || !(form ?? details)) return undefined;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", headingId);
  heading.setAttribute("id", headingId);
  heading.setAttribute("tabindex", "-1");

  const fields = () => Array.from(form?.elements ?? []);
  const stated = (name: string) => fields().find((field) => field.name === name)?.value;
  const subject: DraftSubject = details ? {
    event: details.dataset[hookDataKey(wallHooks.detailsEvent)], occurrence: details.dataset[hookDataKey(wallHooks.detailsOccurrence)],
    ...(details.hasAttribute(wallHooks.detailsOccurrence) ? { scope: changeScopes.occurrence } : {}),
  } : {
    event: stated(wallFormFields.event), occurrence: stated(wallFormFields.occurrence), scope: stated(wallFormFields.scope),
  };
  // Every form holds one but a deletion's: the page that reviews a series edit does too, in fields that are not seen.
  const holdsDraft = form != null && (subject.event === undefined || form.querySelector(hookSelector(wallHooks.eventDraft)) !== null);
  drafts.holdSent();
  const kept = holdsDraft ? drafts.kept(subject) : undefined;
  // The server's answer to a form holds the draft that was posted as rendered, and the one that was kept as it was sent
  // says what of it was changed. A page the browser loaded again has its fields filled in by the browser, later than any.
  const answered = form?.hasAttribute(wallHooks.draftOpen) ?? false;
  if (answered) drafts.answered(subject, stated(wallFormFields.revision));
  if (kept && !answered && !fields().some(isChanged)) {
    const restored = putDraft(fields(), kept);
    const line = page.querySelector(hookSelector(wallHooks.draftRestored));
    if (line && restored) {
      line.textContent = restoredMessages[restored];
      line.hidden = false;
      line.setAttribute("id", restoredId);
      dialog.setAttribute("aria-describedby", restoredId);
    }
  }

  // An event that is gone, or may not be shown, has no draft any more, whatever its form still holds.
  let gone = false;
  // What the draft was kept with as the connection module had the form sent: whether that is a save whose answer is awaited.
  let keptAnswerLost: boolean | undefined;
  function keepDraft(answerLost: boolean, sent?: "sent") {
    if (sent) keptAnswerLost = answerLost;
    if (gone) return;
    if (!holdsDraft) {
      if (sent) drafts.markGoneAsSent(subject);
      return;
    }
    const draft = draftIn(fields(), kept, answered);
    if (draft) drafts.keep(subject, draft, sent !== undefined, answerLost);
    else drafts.forget(subject);
  }
  // A form the browser sends by itself is sent as much as one the connection module has it send. The page may be left with
  // that alone, when its script throws after this (#417). A submission that a script takes over is prevented by now. The
  // connection module keeps the draft just before it has the form sent, and knows whether that is a save whose answer is
  // awaited: what it said stands. Of a form the browser sends alone, nobody has heard what becomes of the save (#456).
  browser.addEventListener("submit", (event) => {
    if (event.target !== form || event.defaultPrevented) return;
    keepDraft(keptAnswerLost ?? true, "sent");
    keptAnswerLost = undefined;
  });
  // So does Cancel discard the draft, as the panel says, when the browser follows the link itself and leaves the page by it.
  const cancel = page.querySelector("a.cancel");
  browser.addEventListener("click", (event) => {
    if (cancel === null || event.target !== cancel || event.defaultPrevented) return;
    const opensElsewhere = event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
    if (holdsDraft && !opensElsewhere) drafts.forget(subject);
  });

  return {
    start(): OpenedPanel {
      let usedKeys = false;
      for (const type of ["keydown", "pointerdown"]) {
        browser.addEventListener(type, () => { usedKeys = type === "keydown"; }, { capture: true, passive: true });
      }
      return {
        draftAfterLostAnswer: !answered && kept?.answerLost === true,
        keepDraft,
        discardDraft(because) {
          if (because) {
            gone = true;
            if (because === "gone") drafts.forgetGone(subject);
            else drafts.forgetEvent(subject);
          } else if (holdsDraft) drafts.forget(subject);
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
          cancel?.addEventListener("click", (event) => {
            event.preventDefault();
            listener("discards the draft");
          });
        },
        showTrying(trying) { if (cancel) showLinkTrying(cancel, trying); },
        takeOff() { outside.hidden = true; },
        focusHeading() { heading.focus({ preventScroll: true, focusVisible: false }); },
        lastUsedKeys: () => usedKeys,
      };
    },
  };
}
