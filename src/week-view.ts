// The week view: the calendar view of the seven household dates from Sunday to Saturday, as columns against one
// shared set of hours. Its all-day region draws each all-day occurrence as one entry across the dates it occupies in
// the week, in lanes; below it each date has the day view's timed region, with at most two columns of blocks.
import { escapeHtml } from "./admin-view.ts";
import { dateOf, dayOf } from "./browser/calendar-date.ts";
import { firstDateOfWeek, shownDates } from "./browser/calendar-heading.ts";
import { calendarViewUrl, type CalendarViewAddress } from "./browser/wall-addresses.ts";
import { timedRegion, wallHooks, weekLimits } from "./browser/wall-markup.ts";
import { dateRangeText, dateWithWeekday, firstShownDay } from "./calendar-date.ts";
import { calendarRevisionOf } from "./calendar-revision.ts";
import type { CalendarViewKind } from "./calendar-view.ts";
import { dayViewLink } from "./day-view.ts";
import { continuesText, eventCard } from "./event-card.ts";
import {
  allDayLastDate, clockParts, hourLabels, householdPeriod, inAllDayRegion, inDayOrder, type ClockPart, type Occurrence, type Period,
} from "./event-timing.ts";
import { emptyMessage, filteredOccurrences, filterRevision, filterStatus } from "./filtered-calendar.ts";
import type { ShownMeal } from "./meal-plan.ts";
import { mealOverlayLines } from "./meals-view.ts";
import type { WallCalendar, WallCalendarEvent } from "./native-calendar.ts";
import { arrangedBlocks, drawnExtent, hoursShown, placed, stepTime } from "./timed-region.ts";

const { mostColumns, mostLanes, daysInAWeek } = weekLimits;
// A date's short heading, its weekday short and its day of the month, "Tue 8", which fits a narrow column at any text
// size; the heading is named with the date in full, "Tuesday, June 8".
const shortWeekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
const stepsInAnHour = 60 / timedRegion.stepMinutes;

/** The week's view period: the seven household dates from the Sunday of its anchor date's week, cut to the dates shown. */
function weekPeriod(view: CalendarViewAddress, householdTimezone: string) {
  const { firstDate, lastDate } = shownDates(view);
  return householdPeriod(firstDate, lastDate, householdTimezone);
}

type WallOccurrence = Occurrence<WallCalendarEvent>;

/** An entry of the all-day region: its occurrence, the place in the week of its first date and of its last, and its lane. */
interface Spanning {
  occurrence: WallOccurrence;
  first: number;
  last: number;
  lane: number;
}

/**
 * The lanes of the all-day region. Entries are taken in order of their first date in the week, then the longer
 * first, then the order of the calendar's answer, and each takes the first lane free on all its dates. An entry
 * in a lane past the last, or in the last lane on a date with more entries than there are lanes, is not drawn: each
 * date it occupies counts it in its "N more" entry, which takes the last lane there.
 */
function laidInLanes(occurrences: readonly WallOccurrence[], sunday: number) {
  const entries = occurrences.map((occurrence, order) => ({
    occurrence, order, first: dayOf(occurrence.dates[0]) - sunday, last: dayOf(occurrence.dates.at(-1) ?? "") - sunday,
  })).sort((one, other) => one.first - other.first || (other.last - other.first) - (one.last - one.first) || one.order - other.order);
  const taken: boolean[][] = [];
  const laid: Spanning[] = entries.map(({ occurrence, first, last }) => {
    const dates = Array.from({ length: last - first + 1 }, (_, index) => first + index);
    let lane = 0;
    while (dates.some((day) => taken[lane]?.[day])) lane++;
    for (const day of dates) (taken[lane] ??= [])[day] = true;
    return { occurrence, first, last, lane };
  });
  const covering = (day: number, entries: readonly Spanning[]) => entries.filter(({ first, last }) => first <= day && day <= last);
  const crowded = (day: number) => covering(day, laid).length > mostLanes;
  const hidden = (entry: Spanning) => entry.lane >= mostLanes
    || (entry.lane === mostLanes - 1 && Array.from({ length: entry.last - entry.first + 1 }, (_, index) => entry.first + index).some(crowded));
  const drawn = laid.filter((entry) => !hidden(entry));
  const more = Array.from({ length: daysInAWeek }, (_, day) => covering(day, laid.filter(hidden)).length);
  const lanes = Math.max(0, ...drawn.map(({ lane }) => lane + 1), ...more.map((count) => count ? mostLanes : 0));
  return { drawn, more, lanes };
}

/** What an entry of the all-day region that began before the week, or continues after it, says in words. */
function continuesOutside(startsBefore: boolean, endsAfter: boolean) {
  if (startsBefore && endsAfter) return "Continues from before the week and after it";
  if (startsBefore) return "Continues from before the week";
  return endsAfter ? "Continues after the week" : undefined;
}

/**
 * The week view of a calendar that was read for its week. For each date in order: its heading, the entries of the
 * all-day region whose first date in the week it is, then its timed region, in which every timed occurrence shorter
 * than 24 hours is a block from the clock time it starts on that date to the clock time it ends there. The seven
 * timed regions share one set of hours. Today is the household date the request read; with `linksBackTo` the
 * full-detail blocks and entries link to their details, and each date's heading to its day view. It draws the
 * occurrences the wall display's profile filter shows, each with the profiles it is for, and says what the filter hides.
 *
 * With `meals`, the meal overlay is shown: each date's filled meal slots are the last of its all-day region, after its
 * all-day entries, in a list of their own that takes no lane and that "N more" does not count, as in the month view.
 */
export function wallWeek(
  period: Period, today: string, calendar: WallCalendar, linksBackTo?: CalendarViewAddress, meals?: readonly ShownMeal[],
) {
  const timezone = period.householdTimezone;
  const sunday = dayOf(firstDateOfWeek(period.firstDate));
  const days = Array.from({ length: dayOf(period.lastDate) - dayOf(period.firstDate) + 1 }, (_, index) => dayOf(period.firstDate) + index);
  const filtered = filteredOccurrences(calendar, period);
  const { occurrences } = filtered;
  const profiles = calendar.profiles ?? [];

  const { drawn, more, lanes } = laidInLanes(occurrences.filter(inAllDayRegion), sunday);
  const startsBefore = ({ event, startsAt }: WallOccurrence) => event.kind === "all-day"
    ? dayOf(startsAt) < dayOf(period.firstDate) : Date.parse(startsAt) < Date.parse(period.startsAt);
  const endsAfter = ({ event, endsAt }: WallOccurrence) => event.kind === "all-day"
    ? dayOf(allDayLastDate({ endsAt })) > dayOf(period.lastDate) : Date.parse(endsAt) > Date.parse(period.endsAt);

  // Each timed occurrence's part on each date it is shown on, with what it says when it continues past that date.
  const timed = inDayOrder(occurrences.filter((occurrence) => !inAllDayRegion(occurrence)));
  const partsOn = new Map<string, { occurrence: WallOccurrence; part: ClockPart; continues: string | undefined }[]>();
  for (const occurrence of timed) {
    const parts = clockParts(occurrence, timezone);
    parts.forEach((part, index) => {
      const words = continuesText(part, index > 0 || Date.parse(occurrence.startsAt) < Date.parse(period.startsAt),
        index < parts.length - 1 || Date.parse(occurrence.endsAt) > Date.parse(period.endsAt));
      (partsOn.get(part.date) ?? partsOn.set(part.date, []).get(part.date))?.push({ occurrence, part, continues: words });
    });
  }
  const hours = hoursShown([...partsOn.values()].flat().map(({ part }) => drawnExtent(part)));

  const dates = days.map((day) => {
    const date = dateOf(day);
    const dayOfWeek = day - sunday;
    const shownDate = dateWithWeekday(date);
    const link = { date, returnView: linksBackTo, profiles };
    const dayView = escapeHtml(calendarViewUrl({ kind: "day", date }));
    // The words are in a span inside the link, so that unwrapping the link leaves what the snapshot writes.
    const moreEntry = (hooks: string, count: number, name: string) => linksBackTo
      ? `<li class="more"${hooks}><a href="${dayView}" aria-label="${count} more ${name}, ${shownDate}"><span>${count} more</span></a></li>`
      : `<li class="more"${hooks}><span>${count} more</span></li>`;

    const spanning = drawn.filter(({ first }) => first === dayOfWeek).map(({ occurrence, first, last, lane }) => eventCard(occurrence, link, {
      allDayDates: true,
      block: {
        hooks: ` ${wallHooks.lane}="${lane}" ${wallHooks.days}="${last - first + 1}"`,
        continues: continuesOutside(startsBefore(occurrence), endsAfter(occurrence)),
        withoutLocation: true,
      },
    }));
    if (more[dayOfWeek]) {
      spanning.push(moreEntry(` ${wallHooks.lane}="${mostLanes - 1}" ${wallHooks.days}="1"`, more[dayOfWeek], "all-day events"));
    }

    const parts = partsOn.get(date) ?? [];
    const blocks = arrangedBlocks(parts.map(({ part }) => part), mostColumns).map((entry) => {
      const hooks = placed(entry, entry.column, entry.columns);
      if ("more" in entry) return moreEntry(hooks, entry.more, `from ${stepTime(entry.start)}`);
      const { occurrence, continues } = parts[entry.part];
      return eventCard(occurrence, link, { block: { hooks, continues, withoutLocation: true } });
    });

    const current = date === today ? ' aria-current="date"' : "";
    // The heading shows the date's weekday and date in full, which the link's name (its date with the year) holds
    // (WCAG 2.5.3), where its column has room for it, and its short form, "Wed 9", where the column is narrower: at the
    // calendar's least size and at large text. The stylesheet shows one of the two by the heading's width.
    // Of its weekday the narrowest columns show two letters, "We".
    const weekday = shortWeekday.format(new Date(date));
    const shortDate = `<span class="short-weekday">${weekday.slice(0, 2)}<span class="third-letter">${weekday.slice(2)}</span></span> ${Number(date.slice(8))}`;
    const shown = `<time datetime="${date}"${current}><span class="full-date">${shownDate}</span><span class="short-date">${shortDate}</span></time>`;
    return `<li ${wallHooks.dayOfWeek}="${dayOfWeek}"><h2 aria-label="${shownDate}">${linksBackTo ? dayViewLink(date, shown) : shown}</h2>
          ${spanning.length ? `<ul class="lanes" aria-label="All day, ${shownDate}">${spanning.join("")}</ul>` : ""}${meals ? mealOverlayLines(meals, date, linksBackTo) : ""}
          <ol class="blocks" ${wallHooks.firstHour}="${hours.first}" aria-label="Timed events, ${shownDate}">${blocks.join("")}</ol></li>`;
  });

  // The hours are labelled as any date of the week writes them: an hour the clocks skip on one date is there on another.
  const labelsOfDates = days.map((day) => hourLabels(dateOf(day), timezone));
  const labels = Array.from({ length: hours.last - hours.first }, (_, index) => {
    const hour = hours.first + index;
    const label = labelsOfDates.map((labels) => labels[hour]).find((each) => each !== undefined);
    return `<li ${wallHooks.startStep}="${hour * stepsInAnHour}">${label ?? ""}</li>`;
  });
  const heading = dateRangeText(period.firstDate, period.lastDate);
  const calendarHtml = `${filterStatus(calendar)}
      <div class="hours-room"><div class="week-view" ${wallHooks.lanes}="${lanes}" role="group" aria-label="Week, ${heading}" tabindex="0" ${wallHooks.allDayScrolls}>
        <ol class="week">
          ${dates.join("\n          ")}
        </ol>
        <ol class="hours" ${wallHooks.firstHour}="${hours.first}" aria-hidden="true">${labels.join("")}</ol>
      </div>
      ${emptyMessage(filtered, "this week")}</div>`;
  const calendarRevision = calendarRevisionOf({
    view: "week", period: [period.firstDate, period.lastDate], today, timezone, canEdit: calendar.canEdit,
    events: occurrences.map(({ event }) => event), ...filterRevision(calendar, filtered),
    ...(meals ? { meals } : {}),
  });
  return { heading, calendarHtml, calendarRevision };
}

/**
 * The week `weeks` weeks from the anchor date's, anchored on its Sunday. A week that begins before the first date a
 * wall display can show and ends after it is anchored on that date; a week wholly outside the dates shown is anchored
 * on a date no address can name, so that no link leads to it.
 */
function weeksFrom({ date }: CalendarViewAddress, weeks: number): CalendarViewAddress {
  const sunday = dayOf(firstDateOfWeek(date)) + weeks * daysInAWeek;
  const partlyShown = sunday < firstShownDay && sunday + daysInAWeek - 1 >= firstShownDay;
  return { kind: "week", date: dateOf(partlyShown ? firstShownDay : sunday) };
}

export const weekView: CalendarViewKind = {
  period: weekPeriod,
  calendar: wallWeek,
  previous: (view) => ({ view: weeksFrom(view, -1), name: "Previous week" }),
  next: (view) => ({ view: weeksFrom(view, 1), name: "Next week" }),
  showing: (date) => ({ kind: "week", date }),
  // Today when the week contains it, and otherwise the week's first date.
  addFormDate: (view, today) => {
    const { firstDate, lastDate } = shownDates(view);
    return firstDate <= today && today <= lastDate ? today : firstDate;
  },
};
