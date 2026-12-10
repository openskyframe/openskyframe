// The month view: the calendar view whose view period is one calendar month, drawn as a grid of its weeks.
import { createHash } from "node:crypto";
import { dateOf, dayOf } from "./browser/calendar-date.ts";
import type { CalendarViewAddress } from "./browser/wall-addresses.ts";
import type { CalendarViewKind } from "./calendar-view.ts";
import { dayViewLink } from "./day-view.ts";
import { eventCard } from "./event-card.ts";
import { householdPeriod, occurrencesIn, type Period } from "./event-timing.ts";
import type { WallCalendar } from "./native-calendar.ts";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const monthLabel = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", timeZone: "UTC" });

/**
 * The first date of the week that contains a date: its Sunday. The one place a calendar view says which day a week
 * starts on, so that the rows of the month view and the week view start on the same day. The date returned can lie
 * before the year 1000.
 */
export function firstDateOfWeek(date: string) {
  return dateOf(dayOf(date) - new Date(date).getUTCDay());
}

/** The period a wall display's month view shows: every date of one calendar month in the household timezone. */
export function monthPeriod(month: string, householdTimezone: string) {
  const lastDay = new Date(`${month}-01T00:00:00Z`);
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
  return householdPeriod(`${month}-01`, lastDay.toISOString().slice(0, 10), householdTimezone);
}

/**
 * The month view of a calendar that was read for the same period, which is one calendar month. Today is the
 * household date the request read when it chose the month, so that the month, the date marked as today and the
 * revision all come from one reading of the clock. With `linksBackTo` each date's number links to its day view.
 */
export function wallMonth(period: Period, today: string, calendar: WallCalendar, linksBackTo?: CalendarViewAddress) {
  const timezone = period.householdTimezone;
  const shownMonth = period.firstDate.slice(0, 7);
  // Dates in the grid are calendar dates. UTC arithmetic keeps days independent of DST and the server's timezone.
  const firstDay = new Date(`${shownMonth}-01T00:00:00Z`);
  const year = firstDay.getUTCFullYear();
  const month = firstDay.getUTCMonth();
  const offset = dayOf(`${shownMonth}-01`) - dayOf(firstDateOfWeek(`${shownMonth}-01`));
  const dayCount = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const occurrences = occurrencesIn(calendar.events, period);
  const weeks = Array.from({ length: Math.ceil((offset + dayCount) / 7) }, (_, week) => {
    const days = weekdays.map((_, weekday) => {
      const date = new Date(Date.UTC(year, month, week * 7 + weekday - offset + 1));
      if (date.getUTCMonth() !== month) return '<td class="outside"></td>';
      const isoDate = date.toISOString().slice(0, 10);
      const current = isoDate === today ? ' aria-current="date"' : "";
      const cards = occurrences.filter(({ dates }) => dates.includes(isoDate))
        .map((occurrence) => eventCard(occurrence, { date: isoDate, returnView: linksBackTo }));
      const dayNumber = `<time class="day-number"${current} datetime="${isoDate}">${date.getUTCDate()}</time>`;
      return `<td>${linksBackTo ? dayViewLink(isoDate, dayNumber) : dayNumber}
        ${cards.length ? `<ul class="events">${cards.join("")}</ul>` : ""}</td>`;
    });
    return `<tr>${days.join("")}</tr>`;
  });
  const title = monthLabel.format(firstDay);
  const calendarHtml = `
      <table aria-label="${title} calendar">
        <thead><tr>${weekdays.map((day) => `<th scope="col" abbr="${day}">${day.slice(0, 3)}</th>`).join("")}</tr></thead>
        <tbody>${weeks.join("")}</tbody>
      </table>
      ${occurrences.length ? "" : '<p class="empty">No events this month.</p>'}`;
  const calendarRevision = createHash("sha256").update(JSON.stringify({
    period: shownMonth, today, timezone, canEdit: calendar.canEdit, events: occurrences.map(({ event }) => event),
  })).digest("hex");
  return { title, calendarHtml, calendarRevision };
}

/** The month that is `months` months from the anchor date's, as a month view anchored on its first date. */
function monthsFrom({ date }: CalendarViewAddress, months: number): CalendarViewAddress {
  const first = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() + months);
  return { kind: "month", date: first.toISOString().slice(0, 10) };
}

export const monthView: CalendarViewKind = {
  period: ({ date }, householdTimezone) => monthPeriod(date.slice(0, 7), householdTimezone),
  calendar(period, today, calendar, linksBackTo) {
    const { title, calendarHtml, calendarRevision } = wallMonth(period, today, calendar, linksBackTo);
    return { heading: title, calendarHtml, calendarRevision };
  },
  previous: (view) => ({ view: monthsFrom(view, -1), name: "Previous month" }),
  next: (view) => ({ view: monthsFrom(view, 1), name: "Next month" }),
  showing: (date) => ({ kind: "month", date: date.slice(0, 7) + "-01" }),
  // Today when the month contains it, and otherwise the first of the month.
  addFormDate: ({ date }, today) => today.slice(0, 7) === date.slice(0, 7) ? today : date,
};

