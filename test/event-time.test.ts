import assert from "node:assert/strict";
import { test } from "node:test";
import { eventLengths, fittingLength, keepEventLength, localTimeAfter, minutesBetween, saidDay, saidTime, shownTime, stepDay, stepHour, stepMinutes, withHalf } from "../src/browser/event-time.ts";

type Listener = () => void;

/** Stand-ins for the "Start" and "End" fields of a timed event's form, as its page first arrives. */
function timedEditor(starts: string, ends: string, rendered: [starts: string, ends: string] = [starts, ends]) {
  const heard: Listener[] = [], shown: Listener[] = [];
  const startsAt = { value: starts, defaultValue: rendered[0], addEventListener: (_type: "change" | "input", listener: Listener) => { heard.push(listener); } };
  const endsAt = { value: ends, defaultValue: rendered[1] };
  keepEventLength({ startsAt, endsAt, whenPageShown: (listener) => { shown.push(listener); } });
  return {
    startsAt, endsAt,
    /** Changes the start, and returns the end at the moment the change is heard. */
    changeStart(value: string) {
      startsAt.value = value;
      for (const listener of heard) listener();
      return endsAt.value;
    },
    /** The browser shows the page again with these times filled in, and tells neither field that it changed. */
    restoreWith(starts: string, ends: string) {
      [startsAt.value, endsAt.value] = [starts, ends];
      for (const listener of shown) listener();
    },
  };
}

test("the end moves with the start by as much, over midnight, the end of a month and of a year, and the days the clocks change", () => {
  const cases: [from: string, ends: string, to: string, expected: string][] = [
    ["2027-06-08T09:00", "2027-06-08T10:00", "2027-06-08T16:30", "2027-06-08T17:30"],
    ["2027-06-08T09:00", "2027-06-08T10:00", "2027-06-08T08:55", "2027-06-08T09:55"],
    ["2027-06-08T09:00", "2027-06-08T10:00", "2027-06-08T23:30", "2027-06-09T00:30"],
    ["2027-06-30T09:00", "2027-06-30T10:30", "2027-06-30T23:00", "2027-07-01T00:30"],
    ["2027-12-31T09:00", "2027-12-31T10:00", "2027-12-31T23:15", "2028-01-01T00:15"],
    ["2027-06-08T22:00", "2027-06-10T01:00", "2027-02-27T22:00", "2027-03-01T01:00"],
    // Clocks go forward at 2:00 AM on March 14, 2027 and back on November 7, 2027 in America/Chicago: an hour of the
    // clock stays an hour of the clock.
    ["2027-03-13T01:30", "2027-03-13T02:30", "2027-03-14T01:30", "2027-03-14T02:30"],
    ["2027-11-06T00:30", "2027-11-06T01:30", "2027-11-07T00:30", "2027-11-07T01:30"],
  ];
  for (const [from, ends, to, expected] of cases) assert.equal(timedEditor(from, ends).changeStart(to), expected, `${from} to ${to}`);
});

test("an end that is not after the start stays where it is when the start changes, and is kept apart by its length again once it is after it", () => {
  const editor = timedEditor("2027-06-08T10:00", "2027-06-08T10:00");
  assert.equal(editor.changeStart("2027-06-08T11:00"), "2027-06-08T10:00");
  assert.equal(editor.changeStart("2027-06-08T09:30"), "2027-06-08T10:00");
  assert.equal(editor.changeStart("2027-06-08T10:30"), "2027-06-08T11:00");
});

test("a start that is no time moves nothing, and the next one that is moves the end by the length the event had", () => {
  const editor = timedEditor("2027-06-08T09:00", "2027-06-08T10:00");
  assert.equal(editor.changeStart(""), "2027-06-08T10:00");
  assert.equal(editor.changeStart("2027-06-08T12:00"), "2027-06-08T13:00");
});

test("a form that opens with no start, as an old draft can hold, gives the event the usual hour once a start is chosen, whatever its end was", () => {
  for (const ends of ["2027-06-08T10:00", "2027-06-08T09:00", "2027-06-20T18:00", ""]) {
    const editor = timedEditor("", ends);
    assert.equal(editor.changeStart(""), ends);
    assert.equal(editor.changeStart("2027-06-08T10:00"), "2027-06-08T11:00", ends);
    assert.equal(editor.changeStart("2027-06-08T23:30"), "2027-06-09T00:30", ends);
  }
});

test("a start chosen on a form that holds none gives the event the length the server rendered, and the usual hour only where that is none", () => {
  for (const [rendered, expected] of [
    [["2027-06-08T09:00", "2027-06-08T09:45"], "2027-06-09T10:45"],
    [["2027-06-08T09:00", "2027-06-10T08:00"], "2027-06-11T09:00"],
    [["2027-06-08T09:00", "2027-06-08T09:00"], "2027-06-09T11:00"],
    [["2027-06-08T09:00", ""], "2027-06-09T11:00"],
  ] as const) {
    assert.equal(timedEditor("", "2027-06-08T12:00", [...rendered]).changeStart("2027-06-09T10:00"), expected, rendered.join(" to "));
  }
});

test("a page shown again with other times filled in keeps the length they have", () => {
  const editor = timedEditor("2027-06-08T09:00", "2027-06-08T10:00");
  editor.restoreWith("2027-06-09T14:00", "2027-06-09T16:00");
  assert.equal(editor.changeStart("2027-06-09T15:00"), "2027-06-09T17:00");
});

test("a start moved past the last date a form takes leaves the end as it was", () => {
  assert.equal(timedEditor("2027-06-08T09:00", "2027-06-08T10:00").changeStart("9999-12-31T23:30"), "2027-06-08T10:00");
});

test("a step changes the hour by one and the minutes to the next multiple of 5, and the day stays at midnight", () => {
  const cases: [step: (value: string, by: 1 | -1) => string, by: 1 | -1, from: string, to: string][] = [
    [stepHour, 1, "09:00", "10:00"], [stepHour, -1, "09:00", "08:00"], [stepHour, 1, "10:07", "11:07"],
    [stepHour, 1, "11:30", "12:30"], [stepHour, -1, "12:30", "11:30"], [stepHour, 1, "23:15", "00:15"], [stepHour, -1, "00:15", "23:15"],
    [stepMinutes, 1, "10:07", "10:10"], [stepMinutes, -1, "10:07", "10:05"], [stepMinutes, 1, "10:10", "10:15"], [stepMinutes, -1, "10:10", "10:05"],
    [stepMinutes, 1, "10:55", "11:00"], [stepMinutes, 1, "10:58", "11:00"], [stepMinutes, -1, "10:00", "09:55"], [stepMinutes, -1, "10:02", "10:00"],
    [stepMinutes, 1, "11:55", "12:00"], [stepMinutes, 1, "23:55", "00:00"], [stepMinutes, -1, "00:00", "23:55"],
    // A time the clocks skip that day in some timezones is a step like any other.
    [stepHour, 1, "01:30", "02:30"],
  ];
  for (const [step, by, from, to] of cases) assert.equal(step(`2027-03-14T${from}`, by), `2027-03-14T${to}`, `${step.name} ${by} from ${from}`);
});

test("AM and PM keep the hour as it is shown and the minutes", () => {
  const cases: [from: string, half: "AM" | "PM", to: string][] = [
    ["09:10", "PM", "21:10"], ["21:10", "AM", "09:10"], ["21:10", "PM", "21:10"], ["00:07", "PM", "12:07"], ["12:07", "AM", "00:07"],
  ];
  for (const [from, half, to] of cases) assert.equal(withHalf(`2027-06-08T${from}`, half), `2027-06-08T${to}`, `${from} ${half}`);
});

test("a day is stepped over the end of a month, a leap day and a year, and not past the dates a form takes", () => {
  const cases: [from: string, by: number, to: string][] = [
    ["2027-06-30", 1, "2027-07-01"], ["2027-07-01", -1, "2027-06-30"], ["2028-02-28", 1, "2028-02-29"], ["2027-12-31", 1, "2028-01-01"],
    ["9999-12-31", 1, "9999-12-31"], ["1000-01-01", -1, "1000-01-01"],
  ];
  for (const [from, by, to] of cases) assert.equal(stepDay(from, by), to, `${from} ${by}`);
});

test("a length sets the end that long after the start, over midnight too, and the length an event has is the one that fits", () => {
  assert.deepEqual(eventLengths.map(({ minutes }) => minutes), [15, 30, 45, 60, 90, 120, 180]);
  assert.equal(localTimeAfter("2027-06-08T16:30", 90), "2027-06-08T18:00");
  assert.equal(localTimeAfter("2027-06-30T23:30", 45), "2027-07-01T00:15");
  assert.equal(minutesBetween("2027-06-30T23:30", "2027-07-01T00:15"), 45);
  assert.equal(fittingLength("2027-06-30T23:30", "2027-07-01T00:15")?.says, "45 min");
  for (const ends of ["2027-06-08T17:20", "2027-06-08T16:30", "2027-06-08T15:30", "2027-06-09T17:30", ""]) assert.equal(fittingLength("2027-06-08T16:30", ends), undefined, ends);
});

test("a time is shown with AM and PM, or as an hour from 00 to 23 when the clock is one of 24 hours", () => {
  const cases: [time: string, twelve: unknown[], twentyFour: unknown[]][] = [
    ["00:05", ["12", "05", "AM"], ["00", "05", undefined]], ["09:00", ["9", "00", "AM"], ["09", "00", undefined]],
    ["12:30", ["12", "30", "PM"], ["12", "30", undefined]], ["16:30", ["4", "30", "PM"], ["16", "30", undefined]],
  ];
  for (const [time, twelve, twentyFour] of cases) {
    const parts = (clock: 12 | 24) => { const { hour, minutes, half } = shownTime(`2027-06-08T${time}`, clock); return [hour, minutes, half]; };
    assert.deepEqual([parts(12), parts(24)], [twelve, twentyFour], time);
  }
  assert.equal(saidTime("2027-06-08T16:30", 12), "4:30 PM");
  assert.equal(saidTime("2027-06-08T16:30", 24), "16:30");
  assert.equal(saidDay("2027-06-08"), "Tue, Jun 8, 2027");
});
