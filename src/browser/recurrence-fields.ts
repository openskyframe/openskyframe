// In the add form, shows only the recurrence controls that the chosen Repeats and Ends ask for, keeps the start
// date's weekday ticked, and says when the start date means some months or some years have no occurrence.
// Browser source (ADR-0013). The server writes the same message into a form it shows again, from the same function.
import { hookDataKey, wallHooks } from "./wall-markup.ts";

type Choice = { value: string; addEventListener(type: "change", listener: () => void): void };
type Control = { disabled: boolean };
type Group = { hidden: boolean; dataset: Record<string, string | undefined>; controls: Iterable<Control> };

/** The add form's recurrence controls and what the behaviour needs of the page around them. */
type RecurrenceControls = {
  /** The Repeats control: "none", or how often the event repeats. */
  repeats: Choice;
  /** The Ends control. Its value names the field the choice asks for, if it asks for one. */
  ends: Choice;
  /** The weekday checkboxes with their group, in the order of the week from Sunday. */
  weekdays: Omit<Group, "controls"> & { controls: Iterable<Control & { checked: boolean }> };
  /** The group about the series' end, and inside it one field for each choice of Ends that asks for one. */
  end: Group;
  endFields: Iterable<Group>;
  /** The line that says some months, or some years, have no occurrence. */
  message: { hidden: boolean; textContent: string | null };
  /** The first occurrence's date as the form holds it now (YYYY-MM-DD), or text that is no date. */
  startDate(): string;
  /** Calls the listener each time the start date or the event type may have changed. */
  whenStartChanges(listener: () => void): void;
  /** Calls the listener each time the page is shown, including when the browser restores it with its fields filled. */
  whenPageShown(listener: () => void): void;
};

/**
 * What the editor says when the first occurrence's date means some months or some years have no occurrence, and
 * nothing otherwise: a monthly series on the 29th, 30th or 31st does not occur in a month without that date, and a
 * yearly series on February 29 does not occur in a year that is not a leap year.
 */
export function monthsWithoutOccurrenceMessage(repeats: string, startDate: string) {
  const dayOfMonth = /^\d{4,}-\d{2}-\d{2}$/.test(startDate) ? Number(startDate.slice(-2)) : 0;
  if (repeats === "yearly" && dayOfMonth === 29 && Number(startDate.slice(-5, -3)) === 2) {
    return "Only leap years have a February 29. This series occurs only in leap years.";
  }
  if (repeats !== "monthly" || dayOfMonth < 29 || dayOfMonth > 31) return "";
  return "Some months have no " + dayOfMonth + (dayOfMonth === 31 ? "st" : "th") + ". This series does not occur in those months.";
}

export function showRecurrenceFields(fields: RecurrenceControls) {
  const { repeats, ends, weekdays, end, endFields, message } = fields;
  const endChoice = hookDataKey(wallHooks.recurrenceEnd);
  // The checkbox this script ticked because it is the start date's weekday, and whether the person had ticked it.
  let included: { checkbox: Control & { checked: boolean }; wasTicked: boolean } | undefined;

  function showGroup(group: Omit<Group, "controls"> & { controls: Iterable<Control> }, shown: boolean) {
    group.hidden = !shown;
    for (const control of group.controls) control.disabled = !shown;
  }

  function showFields() {
    const repeating = repeats.value !== "none";
    showGroup(end, repeating);
    for (const field of endFields) showGroup(field, repeating && field.dataset[endChoice] === ends.value);
    if (included) {
      included.checkbox.checked = included.wasTicked;
      included = undefined;
    }
    showGroup(weekdays, repeats.value === "weekly");
    const startDate = fields.startDate();
    if (repeats.value === "weekly") {
      // The start date's weekday is always one of a weekly series' weekdays: it is shown ticked and cannot be unticked.
      const startWeekday = new Date(startDate + "T00:00:00Z").getUTCDay();
      const checkbox = Array.from(weekdays.controls)[startWeekday];
      if (checkbox) {
        included = { checkbox, wasTicked: checkbox.checked };
        checkbox.checked = true;
        checkbox.disabled = true;
      }
    }
    const said = monthsWithoutOccurrenceMessage(repeats.value, startDate);
    message.textContent = said;
    message.hidden = said === "";
  }

  repeats.addEventListener("change", showFields);
  ends.addEventListener("change", showFields);
  fields.whenStartChanges(showFields);
  fields.whenPageShown(showFields);
  showFields();
}
