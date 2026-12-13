// The agenda view: the calendar view that lists occurrences in order under date headings, for the 28 household
// dates from its anchor date.
import { dateOf, dayOf } from "./browser/calendar-date.ts";
import type { CalendarViewAddress } from "./browser/wall-addresses.ts";
import { dateRangeText, dateWithWeekday, firstShownDay, lastShownDay, numericDateRangeText, shortDateRangeText } from "./calendar-date.ts";
import { calendarRevisionOf } from "./calendar-revision.ts";
import type { CalendarViewKind } from "./calendar-view.ts";
import { dayViewLink } from "./day-view.ts";
import { eventCard } from "./event-card.ts";
import { householdPeriod, inDayOrder, occurrencesIn, type Period } from "./event-timing.ts";
import type { WallCalendar } from "./native-calendar.ts";

/** The number of household dates an agenda lists, and by which Previous and Next move it. */
const agendaLength = 28;

/**
 * The agenda's view period: the 28 household dates from its anchor date, of which only those up to the end of the
 * year 9999 when the agenda reaches past it.
 */
function agendaPeriod({ date }: CalendarViewAddress, householdTimezone: string) {
  return householdPeriod(date, dateOf(lastAgendaDay(date)), householdTimezone);
}

/** The day count of an agenda's last date: 27 dates after its first, or the last date a wall display can show. */
function lastAgendaDay(firstDate: string) {
  return Math.min(dayOf(firstDate) + agendaLength - 1, lastShownDay);
}

/**
 * The agenda of a calendar that was read for the agenda's view period: a section for each date in it with an
 * occurrence, and for today when the period contains it. Today is the household date the request read. With
 * `linksBackTo` the occurrences link to their details and each date's heading to its day view.
 */
export function wallAgenda(period: Period, today: string, calendar: WallCalendar, linksBackTo?: CalendarViewAddress) {
  const occurrences = occurrencesIn(calendar.events, period);
  const sections: string[] = [];
  for (let day = dayOf(period.firstDate); day <= dayOf(period.lastDate); day++) {
    const date = dateOf(day);
    const listed = inDayOrder(occurrences.filter(({ dates }) => dates.includes(date)));
    const isToday = date === today;
    if (!listed.length && !isToday) continue;
    const cards = listed.map((occurrence) =>
      eventCard(occurrence, { date, returnView: linksBackTo }, { allDayDates: true }));
    const shown = `<time datetime="${date}"${isToday ? ' aria-current="date"' : ""}>${dateWithWeekday(date)}</time>`;
    sections.push(`<li><h2>${linksBackTo ? dayViewLink(date, shown) : shown}</h2>
        ${cards.length ? `<ul class="events">${cards.join("")}</ul>` : '<p class="nothing-scheduled">Nothing scheduled today.</p>'}</li>`);
  }
  const heading = dateRangeText(period.firstDate, period.lastDate);
  const calendarHtml = `
      ${sections.length ? `<ol class="agenda" aria-label="Agenda, ${heading}">${sections.join("\n      ")}</ol>` : ""}
      ${occurrences.length ? "" : '<p class="empty">No events in these four weeks.</p>'}`;
  const calendarRevision = calendarRevisionOf({
    view: "agenda", period: [period.firstDate, period.lastDate], today, timezone: period.householdTimezone,
    canEdit: calendar.canEdit, events: occurrences.map(({ event }) => event),
  });
  return { heading, calendarHtml, calendarRevision };
}

/**
 * The agenda 28 dates before or after. Before the first date a wall display can show, it starts on that date, so
 * that the dates in between can be reached; when the agenda starts there, the one before lies wholly outside.
 */
function agendaFrom({ date }: CalendarViewAddress, dates: number): CalendarViewAddress {
  const day = dayOf(date);
  const moved = day + dates;
  return { kind: "agenda", date: dateOf(moved < firstShownDay && day > firstShownDay ? firstShownDay : moved) };
}

export const agendaView: CalendarViewKind = {
  period: agendaPeriod,
  calendar: wallAgenda,
  shorterHeadings: ({ firstDate, lastDate }) => [shortDateRangeText(firstDate, lastDate), numericDateRangeText(firstDate, lastDate)],
  previous: (view) => ({ view: agendaFrom(view, -agendaLength), name: "Previous four weeks" }),
  next: (view) => ({ view: agendaFrom(view, agendaLength), name: "Next four weeks" }),
  showing: (date) => ({ kind: "agenda", date }),
  // Today when the agenda's dates contain it, as for the week view, and otherwise the agenda's first date.
  addFormDate: ({ date }, today) => dayOf(date) <= dayOf(today) && dayOf(today) <= lastAgendaDay(date) ? today : date,
};
