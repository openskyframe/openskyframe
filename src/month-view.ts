// The month view: the calendar view whose view period is one calendar month, drawn as a grid of its weeks.
import { escapeHtml } from "./admin-view.ts";
import { dateOf, dayOf } from "./browser/calendar-date.ts";
import { calendarViewUrl, type CalendarViewAddress } from "./browser/wall-addresses.ts";
import { moreEventsName, wallHooks, writtenEntries } from "./browser/wall-markup.ts";
import { dateWithWeekday, shortMonthText } from "./calendar-date.ts";
import { calendarRevisionOf } from "./calendar-revision.ts";
import type { CalendarViewKind } from "./calendar-view.ts";
import { dayViewLink } from "./day-view.ts";
import { eventCard } from "./event-card.ts";
import { householdPeriod, inDayOrder, type Period } from "./event-timing.ts";
import { emptyMessage, filteredOccurrences, filterRevision, filterStatus } from "./filtered-calendar.ts";
import type { ShownMeal } from "./meal-plan.ts";
import { mealOverlayLines } from "./meals-view.ts";
import type { WallCalendar } from "./native-calendar.ts";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const monthLabel = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", timeZone: "UTC" });

/**
 * The "+N more" entry of a date's cell, for `count` occurrences the cell does not draw. With `linksBackTo` it links to
 * the date's day view, named by its count and its date without the year, "2 more events, Wednesday, June 16", so that
 * the name differs from the date's own link's. It says nothing about the occurrences it counts.
 */
function moreOnDate(date: string, count: number, linksBackTo?: CalendarViewAddress) {
  // The words are in a span inside the link, so that unwrapping the link leaves what the snapshot writes. Counting
  // none, it is hidden, and `hidden` is its last attribute, where the script puts it back.
  const words = `<span>+${count} more</span>`;
  const hidden = count ? "" : ' hidden=""';
  return linksBackTo
    ? `<li ${wallHooks.moreOnDate}${hidden}><a href="${escapeHtml(calendarViewUrl({ kind: "day", date }))}" aria-label="${moreEventsName(count)}, ${dateWithWeekday(date)}">${words}</a></li>`
    : `<li ${wallHooks.moreOnDate}${hidden}>${words}</li>`;
}

/** An entry the server writes and does not draw, for the script to draw where its date's week has room for it. */
const undrawn = (card: string) => card.replace(/^<li\b([^>]*)>/, '<li$1 hidden="">');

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
 * revision all come from one reading of the clock. With `linksBackTo` each date's number and "+N more" link to its
 * day view, and the full-detail occurrences to their details. A date's cell lists its occurrences in the agenda's
 * order, each as one line: the time it starts and its title, its location, notes and profiles left to its details. It
 * writes every one, and draws at most `monthCell.mostEntries` entries: a date with more occurrences than that draws as
 * many of its first ones as leave room for one more entry, and that entry is "+N more" for the rest. A date with any
 * occurrence has its "+N more", hidden while it counts none, so that the wall page's script can draw as many entries
 * as the date's week has room for, and count the rest (text-size-fit.ts). "+N more" is the first item of its list,
 * where it is drawn, beside the date's number or above its entries. It draws the occurrences the wall display's
 * profile filter shows, and says what the filter hides.
 *
 * With `meals`, the meal overlay is shown: each date shows its filled meal slots after its events, in a list of their
 * own outside the date's entries, so that they count neither toward `monthCell.mostEntries` nor in "+N more"; with
 * `linksBackTo` each is a link to its slot's form, which leads back to that view. The revision covers them. Without
 * `meals` the overlay is hidden, and the revision is what it was before meals existed.
 */
export function wallMonth(
  period: Period, today: string, calendar: WallCalendar, linksBackTo?: CalendarViewAddress, meals?: readonly ShownMeal[],
) {
  const timezone = period.householdTimezone;
  const shownMonth = period.firstDate.slice(0, 7);
  // Dates in the grid are calendar dates. UTC arithmetic keeps days independent of DST and the server's timezone.
  const firstDay = new Date(`${shownMonth}-01T00:00:00Z`);
  const year = firstDay.getUTCFullYear();
  const month = firstDay.getUTCMonth();
  const offset = dayOf(`${shownMonth}-01`) - dayOf(firstDateOfWeek(`${shownMonth}-01`));
  const dayCount = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const filtered = filteredOccurrences(calendar, period);
  const { occurrences } = filtered;
  const profiles = calendar.profiles ?? [];
  const weeks = Array.from({ length: Math.ceil((offset + dayCount) / 7) }, (_, week) => {
    const days = weekdays.map((_, weekday) => {
      const date = new Date(Date.UTC(year, month, week * 7 + weekday - offset + 1));
      if (date.getUTCMonth() !== month) return '<td class="outside"></td>';
      const isoDate = date.toISOString().slice(0, 10);
      const current = isoDate === today ? ' aria-current="date"' : "";
      const listed = inDayOrder(occurrences.filter(({ dates }) => dates.includes(isoDate)));
      const drawn = writtenEntries(listed.length);
      const cards = listed.map((occurrence, at) => {
        const card = eventCard(occurrence, { date: isoDate, returnView: linksBackTo, profiles }, { line: true });
        return at < drawn ? card : undrawn(card);
      });
      if (listed.length) cards.unshift(moreOnDate(isoDate, listed.length - drawn, linksBackTo));
      const dayNumber = `<time class="day-number"${current} datetime="${isoDate}">${date.getUTCDate()}</time>`;
      const mealLines = meals ? mealOverlayLines(meals, isoDate, linksBackTo) : "";
      return `<td>${linksBackTo ? dayViewLink(isoDate, dayNumber) : dayNumber}
        ${cards.length ? `<ul class="events">${cards.join("")}</ul>` : ""}${mealLines}</td>`;
    });
    return `<tr>${days.join("")}</tr>`;
  });
  const title = monthLabel.format(firstDay);
  const calendarHtml = `${filterStatus(calendar)}
      <table aria-label="${title} calendar">
        <thead><tr>${weekdays.map((day) => `<th scope="col" abbr="${day}">${day.slice(0, 3)}</th>`).join("")}</tr></thead>
        <tbody>${weeks.join("")}</tbody>
      </table>
      ${emptyMessage(filtered, "this month")}`;
  const calendarRevision = calendarRevisionOf({
    period: shownMonth, today, timezone, canEdit: calendar.canEdit, events: occurrences.map(({ event }) => event),
    ...filterRevision(calendar, filtered),
    ...(meals ? { meals } : {}),
  });
  return { heading: title, calendarHtml, calendarRevision };
}

/** The month that is `months` months from the anchor date's, as a month view anchored on its first date. */
function monthsFrom({ date }: CalendarViewAddress, months: number): CalendarViewAddress {
  const first = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() + months);
  return { kind: "month", date: first.toISOString().slice(0, 10) };
}

export const monthView: CalendarViewKind = {
  period: ({ date }, householdTimezone) => monthPeriod(date.slice(0, 7), householdTimezone),
  calendar: wallMonth,
  shorterHeadings: ({ firstDate }) => [shortMonthText(firstDate.slice(0, 7))],
  previous: (view) => ({ view: monthsFrom(view, -1), name: "Previous month" }),
  next: (view) => ({ view: monthsFrom(view, 1), name: "Next month" }),
  showing: (date) => ({ kind: "month", date: date.slice(0, 7) + "-01" }),
  // Today when the month contains it, and otherwise the first of the month.
  addFormDate: ({ date }, today) => today.slice(0, 7) === date.slice(0, 7) ? today : date,
};

