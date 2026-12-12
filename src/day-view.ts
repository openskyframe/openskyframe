// The day view: the calendar view of one household date, with an all-day region above a timed region in which each
// timed occurrence is a block placed against the hours of the day in the household timezone.
import { escapeHtml } from "./admin-view.ts";
import { dateOf, dayOf } from "./browser/calendar-date.ts";
import { calendarViewUrl, type CalendarViewAddress } from "./browser/wall-addresses.ts";
import { timedRegion, wallHooks } from "./browser/wall-markup.ts";
import { dateWithWeekday, dateWithWeekdayAndYear } from "./calendar-date.ts";
import { calendarRevisionOf } from "./calendar-revision.ts";
import type { CalendarViewKind } from "./calendar-view.ts";
import { eventCard } from "./event-card.ts";
import { clockParts, hourLabels, householdPeriod, inAllDayRegion, inDayOrder, minutesInADay, occurrencesIn, type Period } from "./event-timing.ts";
import type { WallCalendar } from "./native-calendar.ts";
import { arrangedBlocks, drawnExtent, hoursShown, type Extent } from "./timed-region.ts";

const stepsInAnHour = 60 / timedRegion.stepMinutes;

/**
 * A link to the day view of a date around what shows the date in another view, named by the date in full with its
 * year, as the day view is headed: "Tuesday, June 8, 2027". The year keeps the name apart from the clock widget's,
 * which shows today's date without it and leads elsewhere.
 */
export function dayViewLink(date: string, shown: string) {
  return `<a href="${escapeHtml(calendarViewUrl({ kind: "day", date }))}" aria-label="${dateWithWeekdayAndYear(date)}">${shown}</a>`;
}

/** The markup hooks that place a block, or a "N more" entry, on the timed region's grid. */
export function placed({ start, end }: Extent, column: number, columns: number) {
  return ` ${wallHooks.startStep}="${start}" ${wallHooks.endStep}="${end}" ${wallHooks.column}="${column}" ${wallHooks.columns}="${columns}"`;
}

/** What a part that continues from the day before, or into the next, says in words. */
export function continuesText({ start, end }: { start: number; end: number }, startsBefore: boolean, endsAfter: boolean) {
  const before = startsBefore && start === 0;
  const after = endsAfter && end === minutesInADay;
  if (before && after) return "Continues from the day before and into the next day";
  if (before) return "Continues from the day before";
  return after ? "Continues into the next day" : undefined;
}

/**
 * The day view of a calendar that was read for its one date: a heading for the date, its all-day region, which
 * lists its all-day occurrences and its timed ones of 24 hours or longer, then its timed region, in which every other
 * timed occurrence is a block from the clock time it starts on that date to the clock time it ends there. Today is
 * the household date the request read; with `linksBackTo` the full-detail blocks and entries link to their details.
 */
export function wallDay(period: Period, today: string, calendar: WallCalendar, linksBackTo?: CalendarViewAddress) {
  const date = period.firstDate;
  const timezone = period.householdTimezone;
  const shownDate = dateWithWeekday(date);
  const occurrences = occurrencesIn(calendar.events, period);
  const shown = { date, returnView: linksBackTo };
  const allDayRegion = inDayOrder(occurrences.filter(inAllDayRegion)).map((occurrence) => eventCard(occurrence, shown, { allDayDates: true }));
  const timed = inDayOrder(occurrences.filter((occurrence) => !inAllDayRegion(occurrence)));
  const parts = timed.map((occurrence) => clockParts(occurrence, timezone)[0]);
  const timedRegionEntries = arrangedBlocks(parts, timedRegion.mostColumns).map((entry) => {
    const hooks = placed(entry, entry.column, entry.columns);
    if ("more" in entry) {
      const text = `${entry.more} more`;
      const name = `${text}, ${shownDate}`;
      return linksBackTo
        ? `<li class="more"${hooks}><a href="${escapeHtml(calendarViewUrl({ kind: "agenda", date }))}" aria-label="${name}">${text}</a></li>`
        : `<li class="more"${hooks}><span>${text}</span></li>`;
    }
    const occurrence = timed[entry.part];
    const words = continuesText(parts[entry.part], Date.parse(occurrence.startsAt) < Date.parse(period.startsAt),
      Date.parse(occurrence.endsAt) > Date.parse(period.endsAt));
    return eventCard(occurrence, shown, { block: { hooks, continues: words } });
  });
  const hours = hoursShown(parts.map(drawnExtent));
  const labels = hourLabels(date, timezone).slice(hours.first, hours.last).map((label, index) =>
    `<li ${wallHooks.startStep}="${(hours.first + index) * stepsInAnHour}">${label ?? ""}</li>`);
  const current = date === today ? ' aria-current="date"' : "";
  const calendarHtml = `
      <div class="day-view">
        <h2><time datetime="${date}"${current}>${shownDate}</time></h2>
        <div class="all-day-region"><h3>All day</h3>${allDayRegion.length ? `<ul class="events">${allDayRegion.join("")}</ul>` : ""}</div>
        <div class="timed-region" ${wallHooks.firstHour}="${hours.first}">
          ${timedRegionEntries.length ? `<ol class="blocks" aria-label="Timed events, ${shownDate}">${timedRegionEntries.join("")}</ol>` : ""}
          <ol class="hours" aria-hidden="true">${labels.join("")}</ol>
        </div>
        ${occurrences.length ? "" : '<p class="empty">No events on this day.</p>'}
      </div>`;
  const calendarRevision = calendarRevisionOf({
    view: "day", period: [date, date], today, timezone, canEdit: calendar.canEdit, events: occurrences.map(({ event }) => event),
  });
  return { heading: dateWithWeekdayAndYear(date), calendarHtml, calendarRevision };
}

/** The day `days` days from the anchor date, which may lie outside the dates a wall display can show. */
function daysFrom({ date }: CalendarViewAddress, days: number): CalendarViewAddress {
  return { kind: "day", date: dateOf(dayOf(date) + days) };
}

export const dayView: CalendarViewKind = {
  period: ({ date }, householdTimezone) => householdPeriod(date, date, householdTimezone),
  calendar: wallDay,
  previous: (view) => ({ view: daysFrom(view, -1), name: "Previous day" }),
  next: (view) => ({ view: daysFrom(view, 1), name: "Next day" }),
  showing: (date) => ({ kind: "day", date }),
  addFormDate: ({ date }) => date,
};
