// The agenda widget (`agenda`, titled "Today"): today's occurrences that have not ended, all-day first and then by
// start, from the wall display's authorized view of today and tomorrow. Its title links to today in the calendar,
// and when more remain than it shows, its last line says how many more and links the same way. It is rendered with
// tomorrow's entries too, and the entries shown are re-decided from the clock by the wall display's script
// (browser/widget-entries.ts), so that past a household midnight it shows the next date's.
import { escapeHtml } from "./page-shell.ts";
import { wallCalendarPath } from "./browser/wall-addresses.ts";
import { dayOf, dateOf } from "./browser/calendar-date.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import { agendaChoices, householdDateAt, moreTodayLine } from "./browser/widget-entries.ts";
import { entryItem, entryOf } from "./calendar-widget-entries.ts";
import { householdPeriod } from "./event-timing.ts";
import { filteredOccurrences } from "./filtered-calendar.ts";
import type { WidgetPeriodInput, WidgetSize, WidgetType } from "./wall-widgets.ts";

/** How many entries the widget shows at each size it has: it has none in a row. */
const entriesShown: Partial<Record<WidgetSize, number>> = { medium: 4, large: 8 };

/** At most this many of tomorrow's candidates are kept, for the clock to bring forward past midnight. */
const tomorrowsCandidates = 20;

/**
 * Today in the calendar: the current month, the address with no month in it, as the calendar's own Today is. The day
 * view, once the calendar has one.
 */
const todayInTheCalendar = wallCalendarPath;

/** The widget's own period: today and tomorrow, since tomorrow's entries are kept for the clock to reach. */
function agendaPeriod({ now, householdTimezone }: WidgetPeriodInput) {
  const today = householdDateAt(now, householdTimezone);
  return householdPeriod(today, dateOf(dayOf(today) + 1), householdTimezone);
}

export const agendaWidget: WidgetType = {
  type: "agenda",
  title: "Today",
  fits: { column: { medium: 3, large: 5 } },
  options: [],
  available: () => true,
  keptWhileDisconnected: true,
  examples: [
    { state: "empty" },
    {
      state: "ready",
      calendar: (now) => {
        const at = (minutes: number) => new Date(now + minutes * 60 * 1000).toISOString();
        const details = { notes: "", location: "", timezone: null };
        return {
          canEdit: false, events: [
            { visibility: "public", id: "in-progress", title: "Swimming", kind: "timed", startsAt: at(-60), endsAt: at(60), ...details },
            { visibility: "public", id: "series", title: "Piano lesson", kind: "timed", startsAt: at(70), endsAt: at(80), ...details,
              timezone: "America/Chicago", recurrence: { frequency: "daily", weekdays: [], endDate: null, count: null } },
            { visibility: "busy-only", kind: "timed", startsAt: at(90), endsAt: at(100) },
            { visibility: "public", id: "later", title: "Dinner", kind: "timed", startsAt: at(110), endsAt: at(120), ...details },
            { visibility: "public", id: "last", title: "Reading", kind: "timed", startsAt: at(130), endsAt: at(140), ...details },
            { visibility: "public", id: "all-day", title: "Field trip", kind: "all-day", startsAt: new Date(now).toISOString().slice(0, 10),
              endsAt: new Date(now + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10), ...details },
          ],
        };
      },
    },
  ],
  period: agendaPeriod,
  render({ size, householdTimezone, now, returnTo, calendar }) {
    if (!calendar) throw new Error("The agenda widget was given no calendar.");
    const period = agendaPeriod({ now, householdTimezone, options: {} });
    const today = dayOf(period.firstDate);
    const count = entriesShown[size] ?? 0;
    // What the wall display's profile filter shows of the period, as the calendar views draw it.
    const occurrences = filteredOccurrences(calendar, period).occurrences
      .map((occurrence) => ({ occurrence, entry: entryOf(occurrence, period) }))
      .filter(({ entry }) => entry.endsAt > now)
      .sort((earlier, later) => Number(later.entry.allDay) - Number(earlier.entry.allDay) || earlier.entry.startsAt - later.entry.startsAt);
    const { choices, more } = agendaChoices(occurrences.map(({ entry }) => entry), { instant: now, householdTimezone, count });
    // Every one of today's is kept, so that the last line can count them as they end; tomorrow's, up to a limit.
    let kept = 0;
    const candidates = occurrences.map((candidate, index) => ({ ...candidate, choice: choices[index] })).filter(({ entry }) => {
      if (dayOf(entry.date) <= today) return true;
      kept += 1;
      return kept <= tomorrowsCandidates;
    });
    const anyShown = candidates.some(({ choice }) => choice.shown);
    const list = candidates.length === 0 ? ""
      : `<ol class="entries" ${wallHooks.entries}="${escapeHtml(householdTimezone)}" ${wallHooks.entriesShown}="${count}">`
        + `${candidates.map(({ occurrence, entry, choice }) => entryItem(occurrence, entry, choice, { returnTo, today: householdDateAt(now, householdTimezone), day: false, profiles: calendar.profiles ?? [] })).join("")}</ol>`
        + `<a class="entries-more" href="${todayInTheCalendar}" ${wallHooks.entriesMore}${more === 0 ? " hidden" : ""}>${moreTodayLine(more)}</a>`;
    const empty = `<p class="widget-empty" ${wallHooks.entriesEmpty}${anyShown ? " hidden" : ""}>Nothing more today.</p>`;
    return { state: anyShown ? "ready" : "empty", content: list + empty, heading: { href: todayInTheCalendar, name: "Today in the calendar" } };
  },
};
