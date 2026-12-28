// Where focus returns to as an event panel closes: the control of the calendar it was opened with, on the page that comes
// in place of the panel's. Browser source (ADR-0013).
import { occurrenceParameter, wallEventDetailsPath } from "./wall-addresses.ts";
import type { WallStorage } from "./wall-connection.ts";

const focusKey = "openskyframe.wall.focus";

/** The event the panel was about, none for a new one, and whether the household uses the keyboard, which is shown where focus is. */
export type FocusLeft = { event?: string; occurrence?: string; visible: boolean };

type Control = {
  getAttribute(name: string): string | null;
  getClientRects(): { length: number };
  focus(options: { preventScroll: boolean; focusVisible: boolean }): void;
};
/** What the browser keeps for this one window. */
type Session = Pick<WallStorage, "getItem" | "setItem" | "removeItem">;

export function leaveFocusOn(session: Session, left: FocusLeft) {
  try { session.setItem(focusKey, JSON.stringify(left)); } catch { /* The next page has focus where it starts. */ }
}

/** It is left for the next page alone, whichever that is. */
export function forgetFocusLeft(session: Session) {
  try { session.removeItem(focusKey); } catch { /* Nothing was left. */ }
}

/**
 * What gives focus back on a calendar view, once that is on screen: the event's entry, and where it has none in sight, as
 * one that was deleted, or for a new event, the control that adds one. Undefined when no panel was closed just before.
 */
export function controlToFocus(document: { querySelectorAll(selector: string): Iterable<unknown> }, session: Session): (() => void) | undefined {
  let left: FocusLeft;
  try { left = JSON.parse(session.getItem(focusKey) ?? "null"); } catch { return undefined; }
  if (!left) return undefined;
  const inSight = (selector: string) => (Array.from(document.querySelectorAll(selector)) as Control[])
    .filter((control) => control.getClientRects().length > 0);
  const opens = (control: Control) => {
    const [path, query] = (control.getAttribute("href") ?? "").split("?");
    const parameters = new URLSearchParams(query);
    return path === wallEventDetailsPath && parameters.get("event") === left.event
      && (left.occurrence === undefined || parameters.get(occurrenceParameter) === left.occurrence);
  };
  return () => {
    const entry = left.event === undefined ? undefined : inSight("main a[href]").find(opens);
    (entry ?? inSight("a.add-event")[0])?.focus({ preventScroll: !left.visible, focusVisible: left.visible });
  };
}
