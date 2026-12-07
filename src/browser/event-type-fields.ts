// In an event editor, shows only the time fields that match the chosen event type.
// Browser source (ADR-0013).
export type EventTypeFields = {
  /** The event type control. Its value names the chosen type. */
  eventType: { value: string; addEventListener(type: "change", listener: () => void): void };
  /** One group of time fields for each event type, named by its `data-event-kind`. */
  timingFields: Iterable<{ hidden: boolean; disabled: boolean; dataset: { eventKind?: string } }>;
  /** Calls the listener each time the page is shown, including when the browser restores it with its fields filled. */
  whenPageShown(listener: () => void): void;
};

export function showEventTypeFields({ eventType, timingFields, whenPageShown }: EventTypeFields) {
  function showTimingFields() {
    for (const fields of timingFields) {
      fields.hidden = fields.disabled = fields.dataset.eventKind !== eventType.value;
    }
  }

  eventType.addEventListener("change", showTimingFields);
  whenPageShown(showTimingFields);
  showTimingFields();
}
