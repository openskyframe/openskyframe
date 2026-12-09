import assert from "node:assert/strict";
import { test } from "node:test";
import { keepAllDayLength } from "../src/browser/all-day-length.ts";
import { isCalendarDate } from "../src/event-timing.ts";

type Listener = () => void;

/** Stand-ins for the "First day" and "Last day" fields of an all-day editor, as its page first arrives. */
function allDayEditor(first: string, last: string) {
  const listeners = { firstDay: [] as Listener[], lastDay: [] as Listener[], pageShown: [] as Listener[] };
  const firstDay = { value: first, addEventListener: (_type: "change" | "input", listener: Listener) => { listeners.firstDay.push(listener); } };
  const lastDay = { value: last, addEventListener: (_type: "change" | "input", listener: Listener) => { listeners.lastDay.push(listener); } };
  keepAllDayLength({ firstDay, lastDay, whenPageShown: (listener) => { listeners.pageShown.push(listener); } });
  const tell = (heard: Listener[]) => { for (const listener of heard) listener(); };
  return {
    firstDay, lastDay,
    /** A person changes the first day. Returns the last day at the moment the change is heard. */
    changeFirstDay(date: string) {
      firstDay.value = date;
      tell(listeners.firstDay);
      return lastDay.value;
    },
    changeLastDay(date: string) {
      lastDay.value = date;
      tell(listeners.lastDay);
    },
    /** The browser shows the page again with these days filled in, and tells neither field that it changed. */
    restoreWith(first: string, last: string) {
      firstDay.value = first;
      lastDay.value = last;
      tell(listeners.pageShown);
    },
  };
}

test("changing the first day of a one-day event leaves the last day equal to the new first day when the change is heard", () => {
  const editor = allDayEditor("2027-06-18", "2027-06-18");

  assert.equal(editor.changeFirstDay("2027-06-25"), "2027-06-25");
  assert.equal(editor.changeFirstDay("2027-06-03"), "2027-06-03");
});

test("changing the first day of a three-day event across a month end and a year end leaves the last day two days after the new first day", () => {
  const editor = allDayEditor("2027-06-18", "2027-06-20");

  // Across a month end: June has 30 days.
  assert.equal(editor.changeFirstDay("2027-06-29"), "2027-07-01");
  // Across a year end.
  assert.equal(editor.changeFirstDay("2027-12-30"), "2028-01-01");
  // Back across a February with a leap day.
  assert.equal(editor.changeFirstDay("2028-02-28"), "2028-03-01");
  assert.equal(editor.changeFirstDay("2027-02-27"), "2027-03-01");
});

test("changing the last day leaves the first day as it was, and the event keeps its new length from then on", () => {
  const editor = allDayEditor("2027-06-18", "2027-06-20");

  editor.changeLastDay("2027-06-24");
  assert.equal(editor.firstDay.value, "2027-06-18");
  assert.equal(editor.lastDay.value, "2027-06-24");

  assert.equal(editor.changeFirstDay("2027-06-19"), "2027-06-25");
});

test("an emptied first day, or one that is not a date, leaves the last day as it was, and the next valid first day moves the last day by the length the event had before", () => {
  for (const notADate of ["", "2027-02-30", "2027-06", "next week"]) {
    const editor = allDayEditor("2027-06-18", "2027-06-20");

    assert.equal(editor.changeFirstDay(notADate), "2027-06-20", notADate);
    assert.equal(editor.firstDay.value, notADate);
    assert.equal(editor.changeFirstDay("2027-12-31"), "2028-01-02", notADate);
  }
});

test("an editor that opens without a valid first day moves nothing until it has had one", () => {
  const editor = allDayEditor("", "2027-06-20");

  assert.equal(editor.changeFirstDay("2027-06-18"), "2027-06-20");
  assert.equal(editor.changeFirstDay("2027-06-19"), "2027-06-21");
});

test("a last day that is not a date is left as it is when the first day changes", () => {
  const editor = allDayEditor("2027-06-18", "");

  assert.equal(editor.changeFirstDay("2027-06-19"), "");
});

test("a page the browser restores with its fields filled keeps the length those fields hold", () => {
  const editor = allDayEditor("2027-06-18", "2027-06-18");

  // Restored as a five-day event that starts on another day, with no change told to either field.
  editor.restoreWith("2027-08-30", "2027-09-03");
  assert.deepEqual([editor.firstDay.value, editor.lastDay.value], ["2027-08-30", "2027-09-03"]);

  assert.equal(editor.changeFirstDay("2027-09-01"), "2027-09-05");
});

test("a first day in the year 999, which the server refuses as a calendar date, leaves the last day as it was, and the next first day the server accepts moves it by the length the event had before", () => {
  assert.equal(isCalendarDate("0999-12-30"), false);
  const editor = allDayEditor("2027-06-18", "2027-06-20");

  assert.equal(editor.changeFirstDay("0999-12-30"), "2027-06-20");
  assert.equal(editor.changeFirstDay("1000-01-01"), "1000-01-03");
});

test("the last day is not moved to a date in the year 999, which the server refuses as a calendar date", () => {
  assert.equal(isCalendarDate("0999-12-29"), false);
  // Restored with its last day before its first day, so moving the first day back three days would take the last
  // day into the year 999.
  const editor = allDayEditor("1000-01-05", "1000-01-01");

  assert.equal(editor.changeFirstDay("1000-01-02"), "1000-01-01");
});
