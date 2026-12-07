// The markup a wall page must carry for the wall display's scripts: the half of their agreement with the server
// that is written in HTML. The other half is the snapshot reply (snapshot-reply.ts).
// Browser source (ADR-0013). The server's markup takes its names from here too, so the two sides cannot drift apart.

/**
 * Every attribute the wall scripts look for or change, by the page that carries it.
 * A test refuses any of these names written anywhere else under src/.
 */
export const wallHooks = {
  // Month view. The calendar element: its value is the month, and its content is the snapshot's calendar.
  pairedCalendar: "data-paired-calendar",
  // On the calendar element: the server's clock when the page was rendered.
  refreshedAt: "data-refreshed-at",
  // On the calendar element: compared with the snapshot reply's `revision`.
  calendarRevision: "data-calendar-revision",

  // Add, edit and delete forms. The form: its value is the word used in status messages ("Saving", "Deleting").
  eventMutation: "data-event-mutation",
  // The add and edit forms, whose timing fields follow the event type.
  eventEditor: "data-event-editor",
  // A group of timing fields: its value is the event type it belongs to.
  eventKind: "data-event-kind",
  // The edit form's fields, hidden once the event no longer exists.
  eventDraft: "data-event-draft",
  // The event as it is now, shown for review and replaced from a refused change.
  reviewedEvent: "data-reviewed-event",
  // The status line, holding a `span` for its message.
  mutationStatus: "data-mutation-status",
  // The link inside the status line that is offered when the event no longer exists.
  returnToCalendar: "data-return-to-calendar",
  // The error line, also read out of a refused change.
  mutationError: "data-mutation-error",

  // Event details. The details element, then what it says about the event it shows.
  eventDetails: "data-event-details",
  detailsEvent: "data-event",
  detailsRevision: "data-revision",
  detailsMonth: "data-month",
  detailsCanEdit: "data-can-edit",

  // Pages shown to a display without access: any kept snapshot is cleared.
  clearCalendarSnapshot: "data-clear-calendar-snapshot",
  // Pairing code page: approval is awaited.
  pairingCode: "data-pairing-code",

  // Disconnected calendar page.
  connectionMessage: "data-connection-message",
  // The time of the last refresh, holding a `time`.
  refresh: "data-refresh",
  retryWall: "data-retry-wall",
  snapshotCalendar: "data-snapshot-calendar",
} as const;

export type WallHook = (typeof wallHooks)[keyof typeof wallHooks];

/**
 * The hidden fields of the edit and delete forms that the wall scripts read and the server reads back.
 * `event` and `revision` exist only for a saved event; the scripts tell the add form by the absence of `event`.
 */
export const wallFormFields = {
  month: "month",
  event: "event",
  revision: "revision",
} as const;

/** The selector that finds the element carrying a hook. */
export function hookSelector(hook: WallHook) {
  return "[" + hook + "]";
}

/** The key under which an element's `dataset` holds a hook's value. */
export function hookDataKey(hook: WallHook) {
  return hook.slice("data-".length).replace(/-([a-z])/g, (_dash: string, letter: string) => letter.toUpperCase());
}
