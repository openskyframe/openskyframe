// The day view: the calendar view of one household date, with an all-day region above a timed region in which each
// timed occurrence is a block placed against the hours of the day in the household timezone.
import { escapeHtml } from "./admin-view.ts";
import { dateOf, dayOf } from "./browser/calendar-date.ts";
import { calendarViewUrl, type CalendarViewAddress } from "./browser/wall-addresses.ts";
import { timedRegion, wallHooks } from "./browser/wall-markup.ts";
import { dateWithWeekday, dateWithWeekdayAndYear } from "./calendar-date.ts";
import { calendarRevisionOf } from "./calendar-revision.ts";
import type { CalendarViewKind } from "./calendar-view.ts";
import { continuesText, eventCard } from "./event-card.ts";
import { clockParts, hourLabels, householdPeriod, inAllDayRegion, inDayOrder, type Period } from "./event-timing.ts";
import { emptyMessage, filteredOccurrences, filterRevision, filterStatus } from "./filtered-calendar.ts";
import type { ShownMeal } from "./meal-plan.ts";
import { mealOverlayLines } from "./meals-view.ts";
import type { WallCalendar } from "./native-calendar.ts";
import { arrangedBlocks, drawnExtent, hoursShown, placed, stepTime } from "./timed-region.ts";

const stepsInAnHour = 60 / timedRegion.stepMinutes;

/**
 * A link to the day view of a date around what shows the date in another view, named by the date in full with its
 * year, as the day view is headed: "Tuesday, June 8, 2027". The year keeps the name apart from the clock widget's,
 * which shows today's date without it and leads elsewhere. What it shows is the day of the month, or the date with its
 * weekday, so that the name holds the words shown (WCAG 2.5.3).
 */
export function dayViewLink(date: string, shown: string) {
  return `<a href="${escapeHtml(calendarViewUrl({ kind: "day", date }))}" aria-label="${dateWithWeekdayAndYear(date)}">${shown}</a>`;
}

/**
 * The day view of a calendar that was read for its one date: a heading for the date, its all-day region, which
 * lists its all-day occurrences and its timed ones of 24 hours or longer, then its timed region, in which every other
 * timed occurrence is a block from the clock time it starts on that date to the clock time it ends there. Today is
 * the household date the request read; with `linksBackTo` the full-detail blocks and entries link to their details.
 * It draws the occurrences the wall display's profile filter shows, each with the profiles it is for, and says what
 * the filter hides. With `meals`, the meal overlay is shown: the date's filled meal slots, in a list of their own,
 * end its all-day region and scroll away with the hours, since they have no limit and would keep the room from them.
 * All three are in the one element that scrolls, `meals-and-hours`, in which the stylesheet keeps the all-day events in place while they
 * leave the hours half of the height (browser/all-day-room.ts).
 */
export function wallDay(
  period: Period, today: string, calendar: WallCalendar, linksBackTo?: CalendarViewAddress, meals?: readonly ShownMeal[],
) {
  const date = period.firstDate;
  const timezone = period.householdTimezone;
  const shownDate = dateWithWeekday(date);
  const filtered = filteredOccurrences(calendar, period);
  const { occurrences } = filtered;
  const shown = { date, returnView: linksBackTo, profiles: calendar.profiles ?? [] };
  const allDayRegion = inDayOrder(occurrences.filter(inAllDayRegion)).map((occurrence) => eventCard(occurrence, shown, { allDayDates: true }));
  const timed = inDayOrder(occurrences.filter((occurrence) => !inAllDayRegion(occurrence)));
  const parts = timed.map((occurrence) => clockParts(occurrence, timezone)[0]);
  const timedRegionEntries = arrangedBlocks(parts, timedRegion.mostColumns).map((entry) => {
    const hooks = placed(entry, entry.column, entry.columns);
    if ("more" in entry) {
      const text = `${entry.more} more`;
      const name = `${text} from ${stepTime(entry.start)}, ${shownDate}`;
      // The words are in a span inside the link, so that unwrapping the link leaves what the snapshot writes.
      return linksBackTo
        ? `<li class="more"${hooks}><a href="${escapeHtml(calendarViewUrl({ kind: "agenda", date }))}" aria-label="${name}"><span>${text}</span></a></li>`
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
  // What scrolls is a keyboard stop with a name even when no block in it is a link (WCAG 2.1.1; the audit's
  // scrollable-region-focusable). The timed region's name is the one a screen reader announces: the list of timed events
  // in it has none of its own, so the region is not announced twice.
  const mealLines = meals ? mealOverlayLines(meals, date, linksBackTo) : "";
  const timedRegionHtml = `<div class="timed-region" ${wallHooks.firstHour}="${hours.first}" role="group" aria-label="Timed region, ${shownDate}">
          ${timedRegionEntries.length ? `<ol class="blocks">${timedRegionEntries.join("")}</ol>` : ""}
          <ol class="hours" aria-hidden="true">${labels.join("")}</ol>
        </div>`;
  const calendarHtml = `${filterStatus(calendar)}
      <div class="hours-room"><div class="day-view" ${wallHooks.allDayScrolls}>
        <h2><time datetime="${date}"${current}>${shownDate}</time></h2>
        <div class="meals-and-hours" role="group" aria-label="All-day and timed regions, ${shownDate}" tabindex="0">
        <div class="all-day-region"><h3>All day</h3>${allDayRegion.length ? `<ul class="events">${allDayRegion.join("")}</ul>` : ""}</div>
        ${mealLines}
        ${timedRegionHtml}
        </div>
        ${emptyMessage(filtered, "on this day")}
      </div></div>`;
  const calendarRevision = calendarRevisionOf({
    view: "day", period: [date, date], today, timezone, canEdit: calendar.canEdit, events: occurrences.map(({ event }) => event),
    ...filterRevision(calendar, filtered),
    ...(meals ? { meals } : {}),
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
