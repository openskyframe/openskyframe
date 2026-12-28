// Where focus returns to as an event panel closes: the control of the calendar it was opened with, on the page that comes
// in place of the panel's. Browser source (ADR-0013).
import { occurrenceParameter, wallEventDetailsPath } from "./wall-addresses.ts";
import type { WallStorage } from "./wall-connection.ts";

const focusKey = "openskyframe.wall.focus";
const entryKey = "openskyframe.wall.entry";

/** The event the panel was about, none for a new one, and whether the household uses the keyboard, which is shown where focus is. */
export type FocusLeft = { event?: string; occurrence?: string; visible: boolean };

type Control = {
  getAttribute(name: string): string | null;
  getClientRects(): { length: number };
  focus(options: { preventScroll: boolean; focusVisible: boolean }): void;
};
/** What the browser keeps for this one window. */
type Session = Pick<WallStorage, "getItem" | "setItem" | "removeItem">;
type Controls = { querySelectorAll(selector: string): Iterable<unknown> };
type OpenedEvent = Pick<FocusLeft, "event" | "occurrence">;

const inSight = (document: Controls, selector: string) => (Array.from(document.querySelectorAll(selector)) as Control[])
  .filter((control) => control.getClientRects().length > 0);

/** The event whose details a link opens. Undefined for any other link. */
function openedBy(link: Control): OpenedEvent | undefined {
  const [path, query] = (link.getAttribute("href") ?? "").split("?");
  const parameters = new URLSearchParams(query);
  if (path !== wallEventDetailsPath) return undefined;
  return { event: parameters.get("event") ?? undefined, occurrence: parameters.get(occurrenceParameter) ?? undefined };
}

/** Every entry in sight that opens the event: the calendar can have one in each week it lasts, and widgets have theirs. */
const entriesOf = (document: Controls, { event, occurrence }: OpenedEvent, selector = "a[href]") => inSight(document, selector).filter((link) => {
  const opened = openedBy(link);
  return opened !== undefined && opened.event === event && (occurrence === undefined || opened.occurrence === occurrence);
});

/** Remembers which entry of a calendar view was pressed, of all that open its event, until a page other than a panel's comes. */
export function rememberEntry(document: Controls, session: Session, pressed: Control) {
  const opened = openedBy(pressed);
  if (!opened) return;
  try { session.setItem(entryKey, JSON.stringify({ ...opened, at: entriesOf(document, opened).indexOf(pressed) })); } catch { /* The event's first entry is taken. */ }
}

export function leaveFocusOn(session: Session, left: FocusLeft) {
  try { session.setItem(focusKey, JSON.stringify(left)); } catch { /* The next page has focus where it starts. */ }
}

/** It is left for the next page alone, whichever that is. The entry that was pressed is kept from one panel to the next. */
export function forgetFocusLeft(session: Session, isPanel: boolean) {
  try {
    session.removeItem(focusKey);
    if (!isPanel) session.removeItem(entryKey);
  } catch { /* Nothing was left. */ }
}

/**
 * What gives focus back on a calendar view, once that is on screen: the entry the event was opened with, or another of the
 * event's, one in the calendar before one of a widget, and where it has none in sight, as
 * one that was deleted, or for a new event, the control that adds one. Undefined when no panel was closed just before.
 */
export function controlToFocus(document: Controls, session: Session): (() => void) | undefined {
  let left: FocusLeft | null;
  let pressed: OpenedEvent & { at: number } | null;
  try {
    left = JSON.parse(session.getItem(focusKey) ?? "null");
    pressed = JSON.parse(session.getItem(entryKey) ?? "null");
  } catch { return undefined; }
  if (!left) return undefined;
  const { event, occurrence, visible } = left;
  return () => {
    const entries = event === undefined ? [] : entriesOf(document, { event, occurrence });
    const opener = pressed?.event === event && (occurrence === undefined || pressed?.occurrence === occurrence) ? entries[pressed?.at ?? -1] : undefined;
    const inCalendar = () => entriesOf(document, { event, occurrence }, "main a[href]")[0];
    const entry = event === undefined ? undefined : opener ?? inCalendar() ?? entries[0];
    (entry ?? inSight(document, "a.add-event")[0])?.focus({ preventScroll: !visible, focusVisible: visible });
  };
}
