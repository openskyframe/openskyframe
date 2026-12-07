import assert from "node:assert/strict";
import { test } from "node:test";
import { showEventTypeFields } from "../src/browser/event-type-fields.ts";

/** An event editor as its page first arrives: both sets of time fields shown and enabled. */
function eventEditor(chosen: string) {
  const listeners = { change: [] as (() => void)[], pageShown: [] as (() => void)[] };
  const eventType = { value: chosen, addEventListener: (_type: "change", listener: () => void) => { listeners.change.push(listener); } };
  const timed = { hidden: false, disabled: false, dataset: { eventKind: "timed" } };
  const allDay = { hidden: false, disabled: false, dataset: { eventKind: "all-day" } };
  showEventTypeFields({
    eventType,
    timingFields: [timed, allDay],
    whenPageShown: (listener) => { listeners.pageShown.push(listener); },
  });
  const choose = (type: string) => {
    eventType.value = type;
    for (const listener of listeners.change) listener();
  };
  const state = () => ({
    timed: { hidden: timed.hidden, disabled: timed.disabled },
    allDay: { hidden: allDay.hidden, disabled: allDay.disabled },
  });
  return { eventType, choose, state, listeners };
}

const shown = { hidden: false, disabled: false };
const hiddenAndDisabled = { hidden: true, disabled: true };

test("an event editor opening on a timed event shows the timed fields and hides and disables the all-day fields", () => {
  const editor = eventEditor("timed");

  assert.deepEqual(editor.state(), { timed: shown, allDay: hiddenAndDisabled });
});

test("an event editor opening on an all-day event shows the all-day fields and hides and disables the timed fields", () => {
  const editor = eventEditor("all-day");

  assert.deepEqual(editor.state(), { timed: hiddenAndDisabled, allDay: shown });
});

test("each change of event type shows that type's fields and hides and disables the other's", () => {
  const editor = eventEditor("timed");

  editor.choose("all-day");
  assert.deepEqual(editor.state(), { timed: hiddenAndDisabled, allDay: shown });

  editor.choose("timed");
  assert.deepEqual(editor.state(), { timed: shown, allDay: hiddenAndDisabled });
});

test("an event editor shown again with a restored event type shows that type's fields", () => {
  const editor = eventEditor("timed");

  editor.eventType.value = "all-day";
  for (const listener of editor.listeners.pageShown) listener();

  assert.deepEqual(editor.state(), { timed: hiddenAndDisabled, allDay: shown });
});
