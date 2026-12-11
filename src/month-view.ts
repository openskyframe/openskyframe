import { createHash } from "node:crypto";
import { escapeHtml } from "./admin-view.ts";
import {
  newWallEventPath, wallCalendarPath, wallCalendarUrl, wallEventDetailsPath, wallEventUrl,
} from "./browser/wall-addresses.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import { isCalendarMonth } from "./calendar-date.ts";
import { householdPeriod, occurrencesIn, type Occurrence, type Period } from "./event-timing.ts";
import type { ShownMeal } from "./meal-plan.ts";
import { mealOverlayLines, mealOverlaySwitch } from "./meals-view.ts";
import type { WallCalendar, WallCalendarEvent } from "./native-calendar.ts";
import { wallFramePage, type WallFrame } from "./wall-frame.ts";
import { calendarPageRevision, type RegionName, type WallLayout } from "./wall-layout.ts";

// What a wall display is told after its change to an event, to one occurrence of a series, or to an entire series succeeds.
const receipts = {
  saved: "Event saved.",
  deleted: "Event deleted.",
  "occurrence saved": "Occurrence saved.",
  "occurrence cancelled": "Occurrence cancelled.",
  "series saved": "Series saved.",
  "series deleted": "Series deleted.",
};
export type EventReceiptKind = keyof typeof receipts;

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const monthLabel = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", timeZone: "UTC" });

function monthLink(date: Date, label: string) {
  const month = date.toISOString().slice(0, 7);
  return isCalendarMonth(month) ? `<a href="${wallCalendarUrl(month)}">${label}</a>` : "";
}

const repeatMarker = '<span role="img" aria-label="Repeats">↻</span>';

// The day an entry is shown on, in the words a screen reader says it in.
const dayLabel = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });

/**
 * An event's entry on one day of the month: its title, its time and, when it has any, its details behind a
 * disclosure. A card is rendered once for each day its occurrence is shown on, and an occurrence of a series on each
 * day of the series, so its link and its disclosure are named, for a screen reader, with its title, the day it is shown
 * on and the time it starts: that is what tells the entries of one event apart. With `month`, the title is a link to
 * the event's details.
 */
function eventCard(
  { event, startsAt, endsAt, clock, occurrenceDate, replacement }: Occurrence<WallCalendarEvent>, date: string, month?: string,
) {
  const clockTimes = clock ? `
    <time datetime="${escapeHtml(startsAt)}">${clock.start}</time>
    <span aria-hidden="true">–</span>
    <time datetime="${escapeHtml(endsAt)}">${clock.end}</time>` : "All day";
  if (event.visibility === "busy-only") {
    // A busy-only calendar shows time and availability: not that the time is part of a series.
    return `<li><strong><span class="event-title">Busy</span></strong><div class="event-timing">${clockTimes}</div></li>`;
  }
  // The repeat marker: an occurrence of a series carries it, and a single event's card does not.
  const timing = occurrenceDate === undefined ? clockTimes : `${clockTimes} ${repeatMarker}`;
  // A changed occurrence is a complete replacement: the card shows its own title, location and notes, not its series'.
  const shown = replacement && "title" in replacement ? replacement : event;
  const shownOn = `${dayLabel.format(new Date(`${date}T00:00:00Z`))}${clock ? `, starting ${clock.start}` : ""}`;
  // The name is given whole as a label: Firefox reads a space into a name between a title and text hidden after it.
  const name = escapeHtml(`${shown.title}, ${shownOn}`);
  const title = `<span class="event-title">${escapeHtml(shown.title)}</span>`;
  const details = [shown.location, shown.notes].filter(Boolean).map((value) => `<p>${escapeHtml(value)}</p>`).join("");
  // A link never sits inside a summary: one tap would both follow it and toggle the disclosure.
  const linked = month === undefined ? title
    : `<a href="${escapeHtml(wallEventUrl(wallEventDetailsPath, event.id, month, occurrenceDate))}" aria-label="${name}">${title}</a>`;
  if (!details) return `<li><strong>${linked}</strong>
    <div class="event-timing">${timing}</div></li>`;
  return `<li><strong>${linked}</strong>
    <div class="event-timing">${timing}</div>
    <details><summary aria-label="${name} Details">Details</summary>${details}</details></li>`;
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
 * revision all come from one reading of the clock. With `meals`, the meal overlay is shown: each date shows its
 * filled meal slots after its events, as links to their forms when the events are links, and the revision covers
 * them; without, it is hidden, and the revision is what it was before meals existed.
 */
export function wallMonth(period: Period, today: string, calendar: WallCalendar, linkEvents = false, meals?: readonly ShownMeal[]) {
  const timezone = period.householdTimezone;
  const shownMonth = period.firstDate.slice(0, 7);
  // Dates in the grid are calendar dates. UTC arithmetic keeps days independent of DST and the server's timezone.
  const firstDay = new Date(`${shownMonth}-01T00:00:00Z`);
  const year = firstDay.getUTCFullYear();
  const month = firstDay.getUTCMonth();
  const offset = firstDay.getUTCDay();
  const dayCount = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const occurrences = occurrencesIn(calendar.events, period);
  const weeks = Array.from({ length: Math.ceil((offset + dayCount) / 7) }, (_, week) => {
    const days = weekdays.map((_, weekday) => {
      const date = new Date(Date.UTC(year, month, week * 7 + weekday - offset + 1));
      if (date.getUTCMonth() !== month) return '<td class="outside"></td>';
      const isoDate = date.toISOString().slice(0, 10);
      const current = isoDate === today ? ' aria-current="date"' : "";
      const cards = occurrences.filter(({ dates }) => dates.includes(isoDate))
        .map((occurrence) => eventCard(occurrence, isoDate, linkEvents ? shownMonth : undefined));
      const mealLines = meals ? mealOverlayLines(meals, isoDate, linkEvents ? wallCalendarUrl(shownMonth) : undefined) : "";
      return `<td><time class="day-number"${current} datetime="${isoDate}">${date.getUTCDate()}</time>
        ${cards.length ? `<ul class="events">${cards.join("")}</ul>` : ""}${mealLines}</td>`;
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
    ...(meals ? { meals } : {}),
  })).digest("hex");
  return { title, shownMonth, year, month, calendarHtml, calendarRevision };
}

/**
 * The month view in the wall frame, arranged as the layout says, with the navigation bar and the regions given. Its
 * toolbar holds the meal overlay's control, which returns to `returnTo`, and with `meals` the overlay is shown.
 */
export function monthPage(
  period: Period, today: string, calendar: WallCalendar, refreshedAt: number, receipt: EventReceiptKind | undefined,
  { layout, navigation, regions, offersEditLayout = false, meals, returnTo }: {
    layout: WallLayout; navigation: WallFrame["navigation"]; regions: Partial<Record<RegionName, string>>;
    /** Whether the navigation bar offers "Edit layout", which the page's revision covers. */
    offersEditLayout?: boolean;
    /** The filled meal slots of the month while the meal overlay is shown; absent while it is hidden. */
    meals?: readonly ShownMeal[];
    /** The calendar address the meal overlay's control returns to: this page's own, by default its month's. */
    returnTo?: string;
  },
) {
  const { title, shownMonth, year, month, calendarHtml, calendarRevision } = wallMonth(period, today, calendar, true, meals);
  const revision = calendarPageRevision(calendarRevision, layout, regions, offersEditLayout);
  return wallFramePage({ title, guardLiveView: true, navigation, regions, centre: `
    <header ${wallHooks.toolbar}>
      <div>
        <h1>${title}</h1>
        <p class="access">${calendar.canEdit ? "Wall editing permitted" : "Read-only"}</p>
        ${receipt ? `<p class="receipt" role="status">${receipts[receipt]}</p>` : ""}
      </div>
      <nav aria-label="Calendar navigation">
        <span class="month-steps">
        ${monthLink(new Date(Date.UTC(year, month - 1, 1)), "Previous month")}
        <a href="${wallCalendarPath}">Today</a>
        ${monthLink(new Date(Date.UTC(year, month + 1, 1)), "Next month")}
        </span>
        ${mealOverlaySwitch(meals !== undefined, returnTo ?? wallCalendarUrl(shownMonth))}
        ${calendar.canEdit ? `<a class="add-event" href="${newWallEventPath}?month=${shownMonth}">Add event</a>` : ""}
      </nav>
    </header>
    <div class="calendar" ${wallHooks.pairedCalendar}="${shownMonth}" ${wallHooks.refreshedAt}="${refreshedAt}" ${wallHooks.calendarRevision}="${revision}">${calendarHtml}</div>` });
}

/** The disconnected calendar page: it carries its script and the stylesheet whole, since it is shown when the server cannot be asked for either. */
export function disconnectedMonthPage(script: string, styles: string) {
  return wallFramePage({ title: "Connection lost", script, styles, centre: `
    <header>
      <div>
        <h1>Connection lost</h1>
        <p class="connection" ${wallHooks.connectionMessage} role="status">The local server is unreachable.</p>
        <p class="connection" ${wallHooks.refresh} hidden>Last refreshed <time></time></p>
      </div>
      <a class="retry" href="${wallCalendarPath}" ${wallHooks.retryWall}>Try again</a>
    </header>
    <div class="calendar" ${wallHooks.snapshotCalendar} hidden></div>` });
}
