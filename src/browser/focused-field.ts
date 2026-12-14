// What the wall page does when the on-screen keyboard opens. On the reference wall display the keyboard shrinks
// Firefox's maximised window to the space above it, and Firefox leaves a focused field where it was, which may now be
// behind the keyboard (#329).
// Browser source (ADR-0013). The page behaviours (wall-page-behaviours.ts) hand it the page.

/** What a form field is: one that takes typing or a choice, as opposed to a button. */
export const formFieldSelector = "input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]), select, textarea";

export type FocusedElement = {
  matches(selector: string): boolean;
  scrollIntoView(options: { block: "center"; inline: "nearest" }): void;
};

/**
 * Each time the page is resized while a form field has focus, scrolls that field to the middle of the view, so that the
 * label above it is in view as well.
 * A resize with no form field focused scrolls nothing.
 */
export function keepFocusedFieldInView({ focused, whenResized }: {
  focused: () => FocusedElement | null;
  whenResized: (action: () => void) => void;
}) {
  whenResized(() => {
    const field = focused();
    if (field && field.matches(formFieldSelector)) field.scrollIntoView({ block: "center", inline: "nearest" });
  });
}
