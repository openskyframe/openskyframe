// The browser function that re-decides, from the clock, which of a widget's candidate entries are shown and how
// their days are labelled, at its own interface: entries with their instants and a clock in, shown entries and labels
// out. It runs each minute on a live page and on the disconnected page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { agendaChoices, runWidgetEntries, upcomingChoices, type EntryElements } from "../src/browser/widget-entries.ts";

const chicago = "America/Chicago";
const minute = 60_000;
const hour = 60 * minute;
const at = (iso: string) => Date.parse(iso);

// Wednesday June 9 and Thursday June 10, 2027, in Chicago (UTC-5): a timed entry at a clock time, an all-day entry
// on a date, each with its start and end instants and its first household date.
const timed = (start: string, end: string, date: string) => ({ startsAt: at(start), endsAt: at(end), date, allDay: false });
const allDay = (start: string, end: string, date: string) => ({ startsAt: at(start), endsAt: at(end), date, allDay: true });
const entries = [
  // 10:00 PM to 11:30 PM on June 9.
  timed("2027-06-10T03:00:00Z", "2027-06-10T04:30:00Z", "2027-06-09"),
  // 11:30 PM on June 9 to 12:30 AM on June 10: it crosses midnight.
  timed("2027-06-10T04:30:00Z", "2027-06-10T05:30:00Z", "2027-06-09"),
  // All day on June 10.
  allDay("2027-06-10T05:00:00Z", "2027-06-11T05:00:00Z", "2027-06-10"),
  // 9:00 AM on June 10.
  timed("2027-06-10T14:00:00Z", "2027-06-10T15:00:00Z", "2027-06-10"),
  // 9:00 AM on June 11.
  timed("2027-06-11T14:00:00Z", "2027-06-11T15:00:00Z", "2027-06-11"),
  // 9:00 AM on June 16.
  timed("2027-06-16T14:00:00Z", "2027-06-16T15:00:00Z", "2027-06-16"),
];

const shown = (choices: ReturnType<typeof upcomingChoices>) =>
  choices.flatMap((choice, index) => choice.shown ? [`${index} ${choice.day}${choice.now ? " Now" : ""}`] : []);

test("the first entries that have not ended are shown, up to the count, with an entry in progress marked Now", () => {
  // 10:30 PM on June 9: the first entry is in progress.
  const choices = upcomingChoices(entries, { instant: at("2027-06-10T03:30:00Z"), householdTimezone: chicago, lookAheadDays: 7, count: 4 });

  assert.deepEqual(shown(choices), ["0 Today Now", "1 Today", "2 Tomorrow", "3 Tomorrow"]);
  assert.equal(choices[4].shown, false);
});

test("after the clock passes a household midnight, the entries that ended are gone, the next ones are shown and every day label moves on", () => {
  // 12:10 AM on June 10: the entry that crosses midnight is in progress and is today's now.
  const choices = upcomingChoices(entries, { instant: at("2027-06-10T05:10:00Z"), householdTimezone: chicago, lookAheadDays: 7, count: 4 });

  assert.deepEqual(shown(choices), ["1 Today Now", "2 Today", "3 Today", "4 Tomorrow"]);
});

test("an all-day entry in progress says its day and is not marked Now", () => {
  const choices = upcomingChoices(entries, { instant: at("2027-06-10T16:00:00Z"), householdTimezone: chicago, lookAheadDays: 7, count: 2 });

  assert.deepEqual(shown(choices), ["2 Today", "4 Tomorrow"]);
});

test("an entry after the last date of the look-ahead is not shown, and is once the look-ahead reaches it; past tomorrow a day is labelled with its weekday and date", () => {
  const options = { householdTimezone: chicago, lookAheadDays: 7, count: 6 };

  // 11:59 PM on June 9, so June 9 to June 15: the entry on June 16 is outside.
  assert.deepEqual(shown(upcomingChoices(entries, { ...options, instant: at("2027-06-10T04:59:00Z") })),
    ["1 Today Now", "2 Tomorrow", "3 Tomorrow", "4 Friday, June 11"]);
  // June 10 to June 16, a minute later.
  assert.deepEqual(shown(upcomingChoices(entries, { ...options, instant: at("2027-06-10T05:00:00Z") })),
    ["1 Today Now", "2 Today", "3 Today", "4 Tomorrow", "5 Wednesday, June 16"]);
  // Today only.
  assert.deepEqual(shown(upcomingChoices(entries, { ...options, lookAheadDays: 1, instant: at("2027-06-10T04:00:00Z") })), ["0 Today Now", "1 Today"]);
});

test("nothing is shown once every entry has ended", () => {
  const choices = upcomingChoices(entries, { instant: at("2027-06-17T00:00:00Z"), householdTimezone: chicago, lookAheadDays: 30, count: 6 });

  assert.deepEqual(shown(choices), []);
});

/** A widget's elements as the page holds them, which the run changes. */
function fakeWidget() {
  const empty = { hidden: false };
  const widget: EntryElements = {
    householdTimezone: chicago, rule: { lookAheadDays: 7 }, count: 2, empty,
    entries: entries.map((entry) => ({ entry, element: { hidden: true }, day: { textContent: "" }, now: entry.allDay ? null : { hidden: true } })),
  };
  return { widget, view: () => ({
    empty: empty.hidden ? "hidden" : "shown",
    entries: widget.entries.flatMap(({ element, day, now }, index) => element.hidden ? [] : [`${index} ${day?.textContent}${now?.hidden === false ? " Now" : ""}`]),
  }) };
}

test("a running widget shows its entries from the server's clock at once, and again as each minute begins, past a household midnight", () => {
  const { widget, view } = fakeWidget();
  const waits: number[] = [];
  let next: (() => void) | undefined;
  // The display's clock is a day and some hours behind the server's.
  const displayAtRefresh = at("2027-06-08T20:00:00Z");
  let displayTime = displayAtRefresh;

  runWidgetEntries({
    widgets: [widget], serverTime: at("2027-06-10T04:59:20Z"), displayTimeAtRefresh: displayAtRefresh,
    displayTime: () => displayTime, later: (action, delay) => { next = action; waits.push(delay); },
  });

  assert.deepEqual(view(), { empty: "hidden", entries: ["1 Today Now", "2 Tomorrow"] });
  assert.deepEqual(waits, [40_000]);
  displayTime += 40_000;
  next?.();
  assert.deepEqual(view(), { empty: "hidden", entries: ["1 Today Now", "2 Today"] });
  assert.deepEqual(waits, [40_000, minute]);
  // A week later every entry has ended: the empty state shows.
  displayTime += 7 * 24 * hour;
  next?.();
  assert.deepEqual(view(), { empty: "shown", entries: [] });
});

// The agenda's candidates in the order it renders them, all-day first and then by start, over June 9 and June 10.
const agendaEntries = [
  // All day on June 9, and all day on June 10.
  allDay("2027-06-09T05:00:00Z", "2027-06-10T05:00:00Z", "2027-06-09"),
  allDay("2027-06-10T05:00:00Z", "2027-06-11T05:00:00Z", "2027-06-10"),
  // 8:00 PM to 9:00 PM on June 9.
  timed("2027-06-10T01:00:00Z", "2027-06-10T02:00:00Z", "2027-06-09"),
  // 10:00 PM to 11:30 PM on June 9.
  timed("2027-06-10T03:00:00Z", "2027-06-10T04:30:00Z", "2027-06-09"),
  // 11:30 PM on June 9 to 12:30 AM on June 10: it crosses midnight.
  timed("2027-06-10T04:30:00Z", "2027-06-10T05:30:00Z", "2027-06-09"),
  // 9:00 AM and 10:00 AM on June 10.
  timed("2027-06-10T14:00:00Z", "2027-06-10T15:00:00Z", "2027-06-10"),
  timed("2027-06-10T15:00:00Z", "2027-06-10T16:00:00Z", "2027-06-10"),
];

const agendaShown = ({ choices, more }: ReturnType<typeof agendaChoices>) =>
  ({ shown: choices.flatMap((choice, index) => choice.shown ? [`${index}${choice.now ? " Now" : ""}`] : []), more });

test("the agenda shows today's entries that have not ended, up to the count, and says how many more of today's remain", () => {
  // 10:30 PM on June 9: the entry at 8:00 PM has ended; tomorrow's are not today's.
  const choices = agendaChoices(agendaEntries, { instant: at("2027-06-10T03:30:00Z"), householdTimezone: chicago, count: 2 });

  assert.deepEqual(agendaShown(choices), { shown: ["0", "3 Now"], more: 1 });
});

test("after the clock passes a household midnight, the agenda shows the next date's entries, with one that crossed midnight while it lasts", () => {
  const options = { householdTimezone: chicago, count: 4 };

  // 11:59 PM on June 9.
  assert.deepEqual(agendaShown(agendaChoices(agendaEntries, { ...options, instant: at("2027-06-10T04:59:00Z") })), { shown: ["0", "4 Now"], more: 0 });
  // 12:00 AM on June 10: June 9's all-day entry has ended, and June 10's are today's.
  assert.deepEqual(agendaShown(agendaChoices(agendaEntries, { ...options, instant: at("2027-06-10T05:00:00Z") })),
    { shown: ["1", "4 Now", "5", "6"], more: 0 });
  // 12:30 AM on June 10: the entry that crossed midnight has ended.
  assert.deepEqual(agendaShown(agendaChoices(agendaEntries, { ...options, count: 2, instant: at("2027-06-10T05:30:00Z") })),
    { shown: ["1", "5"], more: 1 });
});
