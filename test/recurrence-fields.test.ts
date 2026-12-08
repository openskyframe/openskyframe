import assert from "node:assert/strict";
import { test } from "node:test";
import { monthsWithoutOccurrenceMessage, showRecurrenceFields } from "../src/browser/recurrence-fields.ts";

type Listener = () => void;

/** The add form's recurrence controls as the page first arrives: every control shown and enabled, as without JavaScript. */
function recurrenceControls(drafted: { repeats?: string; ends?: string; startDate?: string; ticked?: number[] } = {}) {
  const listeners = { repeats: [] as Listener[], ends: [] as Listener[], start: [] as Listener[], pageShown: [] as Listener[] };
  const choice = (value: string, heard: Listener[]) => ({ value, addEventListener: (_type: "change", listener: Listener) => { heard.push(listener); } });
  const repeats = choice(drafted.repeats ?? "none", listeners.repeats);
  const ends = choice(drafted.ends ?? "never", listeners.ends);
  // In the order of the week from Sunday.
  const checkboxes = Array.from({ length: 7 }, (_, weekday) => ({ disabled: false, checked: drafted.ticked?.includes(weekday) ?? false }));
  const weekdays = { hidden: false, dataset: {}, controls: checkboxes };
  const endsControl = { disabled: false };
  const endDate = { hidden: false, dataset: { recurrenceEnd: "on-date" }, controls: [{ disabled: false }] };
  const count = { hidden: false, dataset: { recurrenceEnd: "after-count" }, controls: [{ disabled: false }] };
  const end = { hidden: false, dataset: { recurrenceEnd: "" }, controls: [endsControl, ...endDate.controls, ...count.controls] };
  const message = { hidden: false, textContent: "as the server sent it" as string | null };
  const form = { startDate: drafted.startDate ?? "2027-06-10" };
  showRecurrenceFields({
    repeats, ends, weekdays, end, endFields: [endDate, count], message,
    startDate: () => form.startDate,
    whenStartChanges: (listener) => { listeners.start.push(listener); },
    whenPageShown: (listener) => { listeners.pageShown.push(listener); },
  });
  const tell = (heard: Listener[]) => { for (const listener of heard) listener(); };
  return {
    form, message, checkboxes, listeners,
    chooseRepeats(value: string) { repeats.value = value; tell(listeners.repeats); },
    chooseEnds(value: string) { ends.value = value; tell(listeners.ends); },
    chooseStartDate(date: string) { form.startDate = date; tell(listeners.start); },
    /** The browser shows the page again with another Repeats chosen, and tells no control that it changed. */
    restoreWith(value: string) { repeats.value = value; tell(listeners.pageShown); },
    /** Which groups are shown, with every control of a hidden group disabled and of a shown one enabled. */
    shown() {
      const groups = { weekdays, end, endDate, count };
      for (const [name, group] of Object.entries(groups)) {
        // The start date's weekday is shown ticked and disabled, so the weekdays are checked apart.
        if (name === "weekdays" && !group.hidden) continue;
        const controls = name === "end" ? [endsControl] : [...group.controls];
        assert.deepEqual(controls.map((control) => control.disabled), controls.map(() => group.hidden), name);
      }
      return Object.entries(groups).filter(([, group]) => !group.hidden).map(([name]) => name);
    },
    ticked: () => checkboxes.flatMap((checkbox, weekday) => checkbox.checked ? [weekday] : []),
    disabled: () => checkboxes.flatMap((checkbox, weekday) => checkbox.disabled ? [weekday] : []),
  };
}

test("an add form opening on an event that does not repeat hides and disables the weekdays and everything about the series' end", () => {
  const controls = recurrenceControls();

  assert.deepEqual(controls.shown(), []);
  assert.deepEqual(controls.disabled(), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(controls.message.hidden, true);
  assert.equal(controls.message.textContent, "");
});

test("choosing Daily, Monthly or Yearly shows how the series ends and not the weekdays, and choosing Weekly shows the weekdays too", () => {
  const controls = recurrenceControls();

  for (const repeats of ["daily", "monthly", "yearly"]) {
    controls.chooseRepeats(repeats);
    assert.deepEqual(controls.shown(), ["end"], repeats);
  }
  controls.chooseRepeats("weekly");
  assert.deepEqual(controls.shown(), ["weekdays", "end"]);
  controls.chooseRepeats("none");
  assert.deepEqual(controls.shown(), []);
});

test("choosing how the series ends shows only the field that choice asks for", () => {
  const controls = recurrenceControls({ repeats: "daily" });

  assert.deepEqual(controls.shown(), ["end"]);
  controls.chooseEnds("on-date");
  assert.deepEqual(controls.shown(), ["end", "endDate"]);
  controls.chooseEnds("after-count");
  assert.deepEqual(controls.shown(), ["end", "count"]);
  controls.chooseEnds("never");
  assert.deepEqual(controls.shown(), ["end"]);
  // A choice of end counts for nothing once the event does not repeat.
  controls.chooseEnds("after-count");
  controls.chooseRepeats("none");
  assert.deepEqual(controls.shown(), []);
});

test("a weekly series shows the start date's weekday ticked and not to be unticked, and follows the start date", () => {
  // June 10, 2027 is a Thursday. The person ticked Monday.
  const controls = recurrenceControls({ repeats: "weekly", ticked: [1] });

  assert.deepEqual(controls.ticked(), [1, 4]);
  assert.deepEqual(controls.disabled(), [4]);

  // The start moves to Saturday June 12: Thursday is as the person left it, unticked.
  controls.chooseStartDate("2027-06-12");
  assert.deepEqual(controls.ticked(), [1, 6]);
  assert.deepEqual(controls.disabled(), [6]);

  // The start moves to Monday June 14, which the person had ticked, and on to Tuesday: Monday stays ticked.
  controls.chooseStartDate("2027-06-14");
  assert.deepEqual(controls.ticked(), [1]);
  assert.deepEqual(controls.disabled(), [1]);
  controls.chooseStartDate("2027-06-15");
  assert.deepEqual(controls.ticked(), [1, 2]);
  assert.deepEqual(controls.disabled(), [2]);

  // A start that is not a date yet ticks nothing for the person.
  controls.chooseStartDate("");
  assert.deepEqual(controls.ticked(), [1]);
  assert.deepEqual(controls.disabled(), []);

  // A series that is no longer weekly keeps what the person ticked, for when it is weekly again.
  controls.chooseStartDate("2027-06-10");
  controls.chooseRepeats("daily");
  assert.deepEqual(controls.ticked(), [1]);
  assert.deepEqual(controls.disabled(), [0, 1, 2, 3, 4, 5, 6]);
});

test("the editor says that some months have no occurrence when Monthly is chosen with a start date on the 29th, 30th or 31st, and stops saying it otherwise", () => {
  const controls = recurrenceControls({ startDate: "2027-05-31" });
  assert.equal(controls.message.hidden, true);

  controls.chooseRepeats("monthly");
  assert.equal(controls.message.hidden, false);
  assert.equal(controls.message.textContent, "Some months have no 31st. This series does not occur in those months.");

  controls.chooseStartDate("2027-05-28");
  assert.equal(controls.message.hidden, true);
  assert.equal(controls.message.textContent, "");

  controls.chooseStartDate("2027-05-29");
  assert.equal(controls.message.textContent, "Some months have no 29th. This series does not occur in those months.");
  controls.chooseRepeats("weekly");
  assert.equal(controls.message.hidden, true);
});

test("the editor says that the series occurs only in leap years when Yearly is chosen with a start date on February 29, and stops saying it otherwise", () => {
  const controls = recurrenceControls({ startDate: "2028-02-29" });
  assert.equal(controls.message.hidden, true);

  controls.chooseRepeats("yearly");
  assert.equal(controls.message.hidden, false);
  assert.equal(controls.message.textContent, "Only leap years have a February 29. This series occurs only in leap years.");

  controls.chooseStartDate("2028-02-28");
  assert.equal(controls.message.hidden, true);
  assert.equal(controls.message.textContent, "");

  controls.chooseStartDate("2028-02-29");
  assert.equal(controls.message.hidden, false);
  controls.chooseRepeats("daily");
  assert.equal(controls.message.hidden, true);
});

test("when the browser shows the page again with other fields filled, the recurrence controls follow them", () => {
  const controls = recurrenceControls({ startDate: "2027-05-30" });
  assert.deepEqual(controls.shown(), []);

  controls.restoreWith("monthly");

  assert.deepEqual(controls.shown(), ["end"]);
  assert.equal(controls.message.textContent, "Some months have no 30th. This series does not occur in those months.");
});

const messageRows: [repeats: string, startDate: string, message: string][] = [
  ["monthly", "2027-01-31", "Some months have no 31st. This series does not occur in those months."],
  ["monthly", "2027-01-30", "Some months have no 30th. This series does not occur in those months."],
  ["monthly", "2028-02-29", "Some months have no 29th. This series does not occur in those months."],
  ["monthly", "2027-01-28", ""],
  ["monthly", "2027-01-01", ""],
  ["monthly", "", ""],
  ["monthly", "2027-01-3", ""],
  ["monthly", "2027-01-99", ""],
  ["daily", "2027-01-31", ""],
  ["weekly", "2027-01-31", ""],
  ["yearly", "2027-01-31", ""],
  ["yearly", "2028-02-29", "Only leap years have a February 29. This series occurs only in leap years."],
  ["yearly", "2028-02-28", ""],
  ["yearly", "2028-03-29", ""],
  ["yearly", "2028-12-29", ""],
  ["weekly", "2028-02-29", ""],
  ["daily", "2028-02-29", ""],
  ["none", "2028-02-29", ""],
  ["none", "2027-01-31", ""],
];

for (const [repeats, startDate, message] of messageRows) {
  test(`the message about dates without an occurrence for Repeats "${repeats}" from "${startDate}" is "${message}"`, () => {
    assert.equal(monthsWithoutOccurrenceMessage(repeats, startDate), message);
  });
}
