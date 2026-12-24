// The entries of the calendar widgets, Up next (upcoming-widget.ts) and the agenda (agenda-widget.ts): an occurrence
// of the wall display's authorized view as a candidate entry with its instants, and as the list item each widget
// renders, which applies Calendar visibility as the month view does.
import { escapeHtml } from "./page-shell.ts";
import { calendarViewInQuery, wallEventDetailsPath, wallEventUrl, type CalendarViewAddress } from "./browser/wall-addresses.ts";
import { dayOf, dateOf } from "./browser/calendar-date.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import type { EntryChoice, WidgetEntry } from "./browser/widget-entries.ts";
import { householdPeriod, type Occurrence, type Period } from "./event-timing.ts";
import { profilesNamed, type HouseholdProfile } from "./household-profiles.ts";
import { shownVersion, type WallCalendarEvent } from "./native-calendar.ts";
import { profileLabels } from "./profiles-view.ts";

/** An occurrence as an entry: its instants, an all-day occurrence's from the household's midnights, and its first date in the period. */
export function entryOf(occurrence: Occurrence<WallCalendarEvent>, period: Period): WidgetEntry {
  const { event, startsAt, endsAt, dates } = occurrence;
  if (event.kind === "all-day") {
    const days = householdPeriod(startsAt, dateOf(dayOf(endsAt) - 1), period.householdTimezone);
    return { startsAt: Date.parse(days.startsAt), endsAt: Date.parse(days.endsAt), date: dates[0], allDay: true };
  }
  return { startsAt: Date.parse(startsAt), endsAt: Date.parse(endsAt), date: dates[0], allDay: false };
}

const repeatMarker = '<span role="img" aria-label="Repeats">↻</span>';

/**
 * The calendar view a calendar address shows, which an event's details return to: a view at the date the address
 * names, or, when it names a kind of view and no date or nothing at all, that kind's view of `today`, the household's
 * date, as the calendar answers that address.
 */
function returnView(returnTo: string, today: string): CalendarViewAddress {
  return calendarViewInQuery(returnTo.split("?")[1] ?? "", today) ?? { kind: "month", date: today };
}

/**
 * One entry as a list item carrying its instants and first date, hidden when it is not shown: its day label when the
 * widget labels days, "Now" while a timed entry is in progress, its time and its title. On a public calendar the
 * whole entry links to its occurrence's details, and is followed by the labels of the profiles it is for, as its card
 * on the month names them from `profiles`, every profile of the household in its order. A busy-only calendar's says
 * "Busy" with its time, and nothing more.
 */
export function entryItem(occurrence: Occurrence<WallCalendarEvent>, entry: WidgetEntry, choice: EntryChoice, { returnTo, today, day, profiles }: {
  returnTo: string;
  /** The household's date when the page is rendered. */
  today: string;
  day: boolean;
  profiles: readonly HouseholdProfile[];
}) {
  const { event, clock, occurrenceDate, replacement } = occurrence;
  const time = clock
    ? `<time datetime="${escapeHtml(occurrence.startsAt)}">${clock.start}</time> – <time datetime="${escapeHtml(occurrence.endsAt)}">${clock.end}</time>`
    : "All day";
  // An all-day entry is never marked Now: it carries no mark, which tells the wall display's script it is all day.
  const nowMark = entry.allDay ? "" : `<span class="entry-now" ${wallHooks.entryNow}${choice.now ? "" : " hidden"}>Now</span> `;
  const label = day ? `<span ${wallHooks.entryDay}>${choice.day}</span> ` : "";
  const when = `<span class="entry-when">${label}${nowMark}<span class="entry-time">${time}</span></span>`;
  let body: string;
  if (event.visibility === "busy-only") {
    // A busy-only calendar shows time and availability: no link, no title and not that the time is part of a series.
    body = `<div class="entry">${when} <span class="entry-title">Busy</span></div>`;
  } else {
    // A changed occurrence is a complete replacement: its own title, not its series'.
    const title = escapeHtml(replacement && "title" in replacement ? replacement.title : event.title);
    const href = escapeHtml(wallEventUrl(wallEventDetailsPath, event.id, returnView(returnTo, today), occurrenceDate));
    // Who it is for, after the link: a changed occurrence is for its own profiles, not its series'.
    const labels = profileLabels(profilesNamed(profiles, shownVersion(event, replacement).profiles));
    body = `<a class="entry" href="${href}">${when} <span class="entry-title">${title}${occurrenceDate === undefined ? "" : ` ${repeatMarker}`}</span></a>${labels}`;
  }
  return `<li ${wallHooks.entry} ${wallHooks.entryStartsAt}="${entry.startsAt}" ${wallHooks.entryEndsAt}="${entry.endsAt}" `
    + `${wallHooks.entryDate}="${entry.date}"${choice.shown ? "" : " hidden"}>${body}</li>`;
}
