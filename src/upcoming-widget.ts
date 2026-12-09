// The upcoming events widget (`upcoming`, titled "Up next"): the next occurrences that have not ended, earliest start
// first, from now to the end of its look-ahead, from the wall display's authorized view of its own period. It is
// rendered with every candidate entry to the end of the next household date, each carrying its instants, and the
// entries shown are re-decided from the clock by the wall display's script (browser/widget-entries.ts).
import { escapeHtml } from "./page-shell.ts";
import { wallEventDetailsPath, wallEventUrl } from "./browser/wall-addresses.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import { dayOf, dateOf } from "./browser/calendar-date.ts";
import { householdDateAt, lookAheadLastDate, upcomingChoices, type WidgetEntry } from "./browser/widget-entries.ts";
import { householdPeriod, occurrencesIn, type Occurrence, type Period } from "./event-timing.ts";
import type { WallCalendarEvent } from "./native-calendar.ts";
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

/** An occurrence as an entry: its instants, an all-day occurrence's from the household's midnights, and its first date in the period. */
function entryOf(occurrence: Occurrence<WallCalendarEvent>, period: Period): WidgetEntry {
  const { event, startsAt, endsAt, dates } = occurrence;
  if (event.kind === "all-day") {
    const days = householdPeriod(startsAt, dateOf(dayOf(endsAt) - 1), period.householdTimezone);
    return { startsAt: Date.parse(days.startsAt), endsAt: Date.parse(days.endsAt), date: dates[0], allDay: true };
  }
  return { startsAt: Date.parse(startsAt), endsAt: Date.parse(endsAt), date: dates[0], allDay: false };
}

const repeatMarker = '<span role="img" aria-label="Repeats">↻</span>';

/** The month a calendar address shows, which an event's details return to; the entry's own month when it names none. */
function returnMonth(returnTo: string, date: string) {
  return new URLSearchParams(returnTo.split("?")[1] ?? "").get("month") ?? date.slice(0, 7);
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
    const occurrences = occurrencesIn(calendar.events, period)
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
    const entries = candidates.map(({ occurrence, entry, choice }) => {
      const { event, clock, occurrenceDate, replacement } = occurrence;
      const time = clock
        ? `<time datetime="${escapeHtml(occurrence.startsAt)}">${clock.start}</time> – <time datetime="${escapeHtml(occurrence.endsAt)}">${clock.end}</time>`
        : "All day";
      // An all-day entry is never marked Now: it carries no mark, which tells the wall display's script it is all day.
      const nowMark = entry.allDay ? "" : `<span class="entry-now" ${wallHooks.entryNow}${choice.now ? "" : " hidden"}>Now</span> `;
      const when = `<span class="entry-when"><span ${wallHooks.entryDay}>${choice.day}</span> ${nowMark}<span class="entry-time">${time}</span></span>`;
      let body: string;
      if (event.visibility === "busy-only") {
        // A busy-only calendar shows time and availability: no link, no title and not that the time is part of a series.
        body = `<div class="entry">${when} <span class="entry-title">Busy</span></div>`;
      } else {
        // A changed occurrence is a complete replacement: its own title, not its series'.
        const title = escapeHtml(replacement && "title" in replacement ? replacement.title : event.title);
        const href = escapeHtml(wallEventUrl(wallEventDetailsPath, event.id, returnMonth(returnTo, entry.date), occurrenceDate));
        body = `<a class="entry" href="${href}">${when} <span class="entry-title">${title}${occurrenceDate === undefined ? "" : ` ${repeatMarker}`}</span></a>`;
      }
      return `<li ${wallHooks.entry} ${wallHooks.entryStartsAt}="${entry.startsAt}" ${wallHooks.entryEndsAt}="${entry.endsAt}" `
        + `${wallHooks.entryDate}="${entry.date}"${choice.shown ? "" : " hidden"}>${body}</li>`;
    });
    const list = entries.length === 0 ? ""
      : `<ol class="entries" ${wallHooks.entries}="${escapeHtml(householdTimezone)}" ${wallHooks.entriesLookAhead}="${days}" `
        + `${wallHooks.entriesShown}="${count}">${entries.join("")}</ol>`;
    const empty = `<p class="widget-empty" ${wallHooks.entriesEmpty}${anyShown ? " hidden" : ""}>Nothing coming up.</p>`;
    return { state: anyShown ? "ready" : "empty", content: list + empty };
  },
};
