// The upcoming events widget (`upcoming`, titled "Up next"): the next occurrences that have not ended, earliest start
// first, from now to the end of its look-ahead, from the wall display's authorized view of its own period. It is
// rendered with every candidate entry to the end of the next household date, each carrying its instants, and the
// entries shown are re-decided from the clock by the wall display's script (browser/widget-entries.ts).
import { escapeHtml } from "./page-shell.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import { dayOf, dateOf } from "./browser/calendar-date.ts";
import { householdDateAt, lookAheadLastDate, upcomingChoices } from "./browser/widget-entries.ts";
import { entryItem, entryOf } from "./calendar-widget-entries.ts";
import { householdPeriod } from "./event-timing.ts";
import { filteredOccurrences } from "./filtered-calendar.ts";
import type { Orientation, WidgetSize, WidgetType } from "./wall-widgets.ts";

const lookAhead = "lookAhead";
/** The look-ahead's values: stable wire names, stored in a placement as they are written here. */
const lookAheads = [
  { value: "today", label: "Today only", days: 1 },
  { value: "7-days", label: "7 days", days: 7 },
  { value: "30-days", label: "30 days", days: 30 },
] as const;

/** How many entries the widget shows at each size it has. */
const entriesShown: Record<Orientation, Partial<Record<WidgetSize, number>>> = {
  column: { small: 2, medium: 4, large: 6 },
  row: { small: 1, medium: 2 },
};

/** At most this many candidates are kept beyond those shown, for the clock to bring forward. */
const candidatesBeyondShown = 20;

function lookAheadDays(options: Readonly<Record<string, string>>) {
  return (lookAheads.find(({ value }) => value === options[lookAhead]) ?? lookAheads[1]).days;
}

/**
 * The widget's own period: today, and the dates after it to the end of the look-ahead or the end of the next
 * household date, whichever is later, since tomorrow's entries are kept for the clock to reach.
 */
function upcomingPeriod({ now, householdTimezone, options }: { now: number; householdTimezone: string; options: Readonly<Record<string, string>> }) {
  const today = householdDateAt(now, householdTimezone);
  const lastDate = dateOf(Math.max(dayOf(lookAheadLastDate(today, lookAheadDays(options))), dayOf(today) + 1));
  return householdPeriod(today, lastDate, householdTimezone);
}

export const upcomingWidget: WidgetType = {
  type: "upcoming",
  title: "Up next",
  fits: { column: { small: 2, medium: 3, large: 4 }, row: { small: 3, medium: 4 } },
  options: [{ name: lookAhead, label: "Look ahead", kind: "choice", default: "7-days", values: () => lookAheads }],
  available: () => true,
  keptWhileDisconnected: true,
  examples: [
    { state: "empty" },
    {
      state: "ready", options: { [lookAhead]: "30-days" },
      calendar: (now) => {
        const at = (hours: number) => new Date(now + hours * 60 * 60 * 1000).toISOString();
        const details = { notes: "", location: "", timezone: null };
        return {
          canEdit: false, events: [
            { visibility: "public", id: "in-progress", title: "Swimming", kind: "timed", startsAt: at(-1), endsAt: at(1), ...details },
            { visibility: "public", id: "series", title: "Piano lesson", kind: "timed", startsAt: at(2), endsAt: at(3), ...details,
              timezone: "America/Chicago", recurrence: { frequency: "daily", weekdays: [], endDate: null, count: null } },
            { visibility: "busy-only", kind: "timed", startsAt: at(4), endsAt: at(5) },
            { visibility: "public", id: "all-day", title: "Field trip", kind: "all-day", startsAt: new Date(now).toISOString().slice(0, 10),
              endsAt: new Date(now + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10), ...details },
          ],
        };
      },
    },
  ],
  period: upcomingPeriod,
  render({ orientation, size, options, householdTimezone, now, returnTo, calendar }) {
    if (!calendar) throw new Error("The upcoming events widget was given no calendar.");
    const period = upcomingPeriod({ now, householdTimezone, options });
    const count = entriesShown[orientation][size] ?? 0;
    const days = lookAheadDays(options);
    const tomorrow = dayOf(period.firstDate) + 1;
    // What the wall display's profile filter shows of the period, as the calendar views draw it.
    const occurrences = filteredOccurrences(calendar, period).occurrences
      .map((occurrence) => ({ occurrence, entry: entryOf(occurrence, period) }))
      .filter(({ entry }) => entry.endsAt > now)
      .sort((earlier, later) => earlier.entry.startsAt - later.entry.startsAt);
    const choices = upcomingChoices(occurrences.map(({ entry }) => entry), { instant: now, householdTimezone, lookAheadDays: days, count });
    let kept = 0;
    const candidates = occurrences.map((candidate, index) => ({ ...candidate, choice: choices[index] })).filter(({ entry, choice }) => {
      if (choice.shown) return true;
      if (dayOf(entry.date) > tomorrow || kept >= candidatesBeyondShown) return false;
      kept += 1;
      return true;
    });
    const anyShown = candidates.some(({ choice }) => choice.shown);
    const entries = candidates.map(({ occurrence, entry, choice }) => entryItem(occurrence, entry, choice, { returnTo, today: householdDateAt(now, householdTimezone), day: true, profiles: calendar.profiles ?? [] }));
    const list = entries.length === 0 ? ""
      : `<ol class="entries" ${wallHooks.entries}="${escapeHtml(householdTimezone)}" ${wallHooks.entriesLookAhead}="${days}" `
        + `${wallHooks.entriesShown}="${count}">${entries.join("")}</ol>`;
    const empty = `<p class="widget-empty" ${wallHooks.entriesEmpty}${anyShown ? " hidden" : ""}>Nothing coming up.</p>`;
    return { state: anyShown ? "ready" : "empty", content: list + empty };
  },
};
