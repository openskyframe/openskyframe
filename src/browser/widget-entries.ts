// Entries that move with the clock: which of a calendar widget's candidate entries are shown, and how their days are
// labelled, decided from the server's clock. The server renders every candidate entry with its start and end instants
// and its first household date, and marks which are shown with this same function; on the wall display it runs again
// each minute, so an entry that has ended is not shown as next between refreshes and while disconnected.
// Browser source (ADR-0013). Node tests import it; the server decides what it renders with `upcomingChoices` and
// `agendaChoices` too.
import { dateOf, dayOf } from "./calendar-date.ts";

/** One candidate entry: its start and end instants in milliseconds, its first household date, and whether it is all day. */
export interface WidgetEntry {
  startsAt: number;
  endsAt: number;
  date: string;
  allDay: boolean;
}

/** What an entry is at a reading of the clock: shown or not, the label of its day, and whether it is in progress. */
export interface EntryChoice {
  shown: boolean;
  day: string;
  now: boolean;
}

/** The household's date at an instant, as YYYY-MM-DD. */
export function householdDateAt(instant: number, householdTimezone: string) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: householdTimezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}

const dayLabel = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });

/** "Today", "Tomorrow", then the weekday and date. An entry that began before today is labelled today. */
export function entryDayLabel(date: string, today: string) {
  const days = dayOf(date) - dayOf(today);
  if (days <= 0) return "Today";
  if (days === 1) return "Tomorrow";
  return dayLabel.format(Date.parse(date));
}

/**
 * The upcoming events widget's choice, for entries in the order of their starts: the first `count` that have not
 * ended and begin no later than the last date of the look-ahead, which is today and the dates after it up to
 * `lookAheadDays` in all. A timed entry in progress is marked now; an all-day entry says its day alone.
 */
export function upcomingChoices(entries: readonly WidgetEntry[], { instant, householdTimezone, lookAheadDays, count }: {
  instant: number;
  householdTimezone: string;
  lookAheadDays: number;
  count: number;
}): EntryChoice[] {
  const today = householdDateAt(instant, householdTimezone);
  const lastDay = dayOf(today) + lookAheadDays - 1;
  let left = count;
  return entries.map(({ startsAt, endsAt, date, allDay }) => {
    const shown = left > 0 && endsAt > instant && dayOf(date) <= lastDay;
    if (shown) left -= 1;
    return { shown, day: entryDayLabel(date < today ? today : date, today), now: !allDay && startsAt <= instant && instant < endsAt };
  });
}

/**
 * The agenda's choice, for entries in the order it renders them, all-day first and then by start: the first `count`
 * of today's entries that have not ended, today's being those whose first household date is today or before it, and
 * how many more of today's remain beyond those shown. A timed entry in progress is marked now.
 */
export function agendaChoices(entries: readonly WidgetEntry[], { instant, householdTimezone, count }: {
  instant: number;
  householdTimezone: string;
  count: number;
}): { choices: EntryChoice[]; more: number } {
  const today = dayOf(householdDateAt(instant, householdTimezone));
  let left = count;
  let more = 0;
  const choices = entries.map(({ startsAt, endsAt, date, allDay }) => {
    const todays = endsAt > instant && dayOf(date) <= today;
    const shown = todays && left > 0;
    if (shown) left -= 1;
    else if (todays) more += 1;
    return { shown, day: "Today", now: !allDay && startsAt <= instant && instant < endsAt };
  });
  return { choices, more };
}

/** The agenda's last line, when more of today's entries remain than it shows. */
export function moreTodayLine(more: number) {
  return `${more} more today`;
}

/** The parts of one widget's markup that the run changes, with what it read from the markup. */
export interface EntryElements {
  householdTimezone: string;
  /**
   * Up next's rule, by the days it looks ahead; or the agenda's, today's entries alone, with its last line, which says
   * how many more remain and is hidden when none do.
   */
  rule: { lookAheadDays: number } | { more: { hidden: boolean; textContent: string | null } };
  count: number;
  /** The empty state, shown when no entry is. */
  empty: { hidden: boolean };
  /**
   * Each entry as the markup carries it, its element, which is hidden when it is not shown, its day label, which the
   * agenda's entries have none of, and its "Now" mark, which an all-day entry has none of.
   */
  entries: { entry: WidgetEntry; element: { hidden: boolean }; day: { textContent: string | null } | null; now: { hidden: boolean } | null }[];
}

/** Shows each widget's entries as the clock decides now, and again as each minute begins. */
export function runWidgetEntries({ widgets, serverTime, displayTimeAtRefresh, displayTime, later }: {
  widgets: readonly EntryElements[];
  serverTime: number;
  displayTimeAtRefresh: number;
  displayTime: () => number;
  later: (action: () => void, delay: number) => void;
}) {
  const minute = 60 * 1000;
  function show() {
    const instant = serverTime + (displayTime() - displayTimeAtRefresh);
    for (const widget of widgets) {
      const { rule, householdTimezone, count } = widget;
      const entries = widget.entries.map(({ entry }) => entry);
      let choices: EntryChoice[];
      if ("more" in rule) {
        const agenda = agendaChoices(entries, { instant, householdTimezone, count });
        choices = agenda.choices;
        rule.more.hidden = agenda.more === 0;
        const line = moreTodayLine(agenda.more);
        if (rule.more.textContent !== line) rule.more.textContent = line;
      } else {
        choices = upcomingChoices(entries, { instant, householdTimezone, count, lookAheadDays: rule.lookAheadDays });
      }
      widget.entries.forEach((shown, index) => {
        const choice = choices[index];
        shown.element.hidden = !choice.shown;
        if (shown.day && shown.day.textContent !== choice.day) shown.day.textContent = choice.day;
        if (shown.now) shown.now.hidden = !choice.now;
      });
      widget.empty.hidden = choices.some(({ shown }) => shown);
    }
    later(show, minute - (((instant % minute) + minute) % minute));
  }
  show();
}

/** The last household date of a look-ahead of so many days from today. */
export function lookAheadLastDate(today: string, lookAheadDays: number) {
  return dateOf(dayOf(today) + lookAheadDays - 1);
}
