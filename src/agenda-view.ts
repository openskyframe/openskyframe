// The agenda view: the calendar view that lists occurrences in order under date headings, for the 28 household
// dates from its anchor date.
import { createHash } from "node:crypto";
import { dateOf, dayOf } from "./browser/calendar-date.ts";
import type { CalendarViewAddress } from "./browser/wall-addresses.ts";
import { dateRangeText } from "./calendar-date.ts";
import type { CalendarViewKind } from "./calendar-view.ts";
import { eventCard } from "./event-card.ts";
import { householdPeriod, occurrencesIn, type Occurrence, type Period } from "./event-timing.ts";
import type { WallCalendar, WallCalendarEvent } from "./native-calendar.ts";

/** The number of household dates an agenda lists, and by which Previous and Next move it. */
const agendaLength = 28;
// The dates a wall display can show: those of the years 1000 to 9999.
const firstShownDay = dayOf("1000-01-01");
const lastShownDay = dayOf("9999-12-31");
const dateHeading = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });

/**
 * The agenda's view period: the 28 household dates from its anchor date, of which only those up to the end of the
 * year 9999 when the agenda reaches past it.
 */
function agendaPeriod({ date }: CalendarViewAddress, householdTimezone: string) {
  return householdPeriod(date, dateOf(Math.min(dayOf(date) + agendaLength - 1, lastShownDay)), householdTimezone);
}

/** The order of a date's entries: all-day occurrences first, then timed ones by start, ties in the calendar's order. */
function inDayOrder(occurrences: Occurrence<WallCalendarEvent>[]) {
  const startOf = ({ event, startsAt }: Occurrence<WallCalendarEvent>) => event.kind === "all-day" ? -Infinity : Date.parse(startsAt);
  return [...occurrences].sort((one, other) => {
    const [a, b] = [startOf(one), startOf(other)];
    return a === b ? 0 : a < b ? -1 : 1;
  });
}

/**
 * The agenda of a calendar that was read for the agenda's view period: a section for each date in it with an
 * occurrence, and for today when the period contains it. Today is the household date the request read.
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
      eventCard(occurrence, linksBackTo && { returnView: linksBackTo, date }, { allDayDates: true }));
    sections.push(`<li><h2><time datetime="${date}"${isToday ? ' aria-current="date"' : ""}>${dateHeading.format(new Date(date))}</time></h2>
        ${cards.length ? `<ul class="events">${cards.join("")}</ul>` : '<p class="nothing-scheduled">Nothing scheduled today.</p>'}</li>`);
  }
  const heading = dateRangeText(period.firstDate, period.lastDate);
  const calendarHtml = `
      ${sections.length ? `<ol class="agenda" aria-label="Agenda, ${heading}">${sections.join("\n      ")}</ol>` : ""}
      ${occurrences.length ? "" : '<p class="empty">No events in these four weeks.</p>'}`;
  const calendarRevision = createHash("sha256").update(JSON.stringify({
    view: "agenda", period: [period.firstDate, period.lastDate], today, timezone: period.householdTimezone,
    canEdit: calendar.canEdit, events: occurrences.map(({ event }) => event),
  })).digest("hex");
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
  previous: (view) => ({ view: agendaFrom(view, -agendaLength), name: "Previous four weeks" }),
  next: (view) => ({ view: agendaFrom(view, agendaLength), name: "Next four weeks" }),
  showing: (date) => ({ kind: "agenda", date }),
  addFormDate: ({ date }) => date,
};
