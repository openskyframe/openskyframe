// A calendar view of the wall display, described by its kind and its anchor date. From that description follow its
// view period, its heading, the addresses of Previous, Today and Next, where Add event leads, its calendar markup and
// its calendar revision. Request handling, the snapshot reply and the pages deal with the description and leave the
// rest to the view's kind, so that they never ask which kind it is. The month view (month-view.ts) is the one kind so far.
import {
  calendarViewInQuery, calendarViewMark, calendarViewNamed, calendarViewParameters, calendarViewUrl, newWallEventPath,
  wallCalendarPath, type CalendarViewAddress,
} from "./browser/wall-addresses.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import type { Period } from "./event-timing.ts";
import { monthView } from "./month-view.ts";
import type { WallCalendar } from "./native-calendar.ts";
import { wallFramePage } from "./wall-frame.ts";

/** What one kind of calendar view decides for a view of that kind. */
export type CalendarViewKind = {
  /** The view period: the household dates the view shows. */
  period(view: CalendarViewAddress, householdTimezone: string): Period;
  /**
   * The view's heading, its calendar and the calendar's revision, from the wall calendar as it was read for the
   * view period. `today` is the household date the request read; with `linkEvents` the full-detail occurrences
   * link to their details. Reads no clock and no store.
   */
  calendar(period: Period, today: string, calendar: WallCalendar, linkEvents: boolean): {
    heading: string;
    calendarHtml: string;
    calendarRevision: string;
  };
  /** The view that Previous and Next open, and their names, which say what they move by. */
  previous(view: CalendarViewAddress): { view: CalendarViewAddress; name: string };
  next(view: CalendarViewAddress): { view: CalendarViewAddress; name: string };
};

const kinds: Record<CalendarViewAddress["kind"], CalendarViewKind> = { month: monthView };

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

/**
 * The calendar view a calendar address or a snapshot request names (`query` is its query, `?...`). An absent or
 * unknown `view` is the month view, and an address that names no view a wall display can show is the month view of
 * `today`, the household's current date: nothing is refused.
 */
export function requestedCalendarView(query: string, today: string): CalendarViewAddress {
  return calendarViewInQuery(query) ?? { kind: "month", date: today };
}

/** The view period of a calendar view, for which the wall calendar is read. */
export function calendarViewPeriod(view: CalendarViewAddress, householdTimezone: string) {
  return kinds[view.kind].period(view, householdTimezone);
}

/**
 * A calendar view's heading, its calendar without links, as the disconnected calendar snapshot keeps it, and the
 * calendar's revision, with the parameters that name the view in a snapshot reply.
 */
export function calendarViewSnapshot(view: CalendarViewAddress, period: Period, today: string, calendar: WallCalendar) {
  const { heading, calendarHtml, calendarRevision } = kinds[view.kind].calendar(period, today, calendar, false);
  return { title: heading, parameters: calendarViewParameters(view), calendarHtml, calendarRevision };
}

/** A link to another view, or nothing when that view lies outside the dates a wall display can show. */
function stepLink({ view, name }: { view: CalendarViewAddress; name: string }) {
  return calendarViewNamed(calendarViewParameters(view)) ? `<a href="${calendarViewUrl(view)}">${name}</a>` : "";
}

/** The live page of a calendar view, drawn in the wall frame. */
export function calendarViewPage(
  view: CalendarViewAddress, period: Period, today: string, calendar: WallCalendar, refreshedAt: number, receipt?: EventReceiptKind,
) {
  const kind = kinds[view.kind];
  const { heading, calendarHtml, calendarRevision } = kind.calendar(period, today, calendar, true);
  const addEventUrl = `${newWallEventPath}?month=${calendarViewParameters(view).month}`;
  return wallFramePage({ title: heading, guardLiveView: true, centre: `
    <header>
      <div>
        <h1>${heading}</h1>
        <p class="access">${calendar.canEdit ? "Wall editing permitted" : "Read-only"}</p>
        ${receipt ? `<p class="receipt" role="status">${receipts[receipt]}</p>` : ""}
      </div>
      <nav aria-label="Calendar navigation">
        <span class="month-steps">
        ${stepLink(kind.previous(view))}
        <a href="${wallCalendarPath}">Today</a>
        ${stepLink(kind.next(view))}
        </span>
        ${calendar.canEdit ? `<a class="add-event" href="${addEventUrl}">Add event</a>` : ""}
      </nav>
    </header>
    <div class="calendar" ${wallHooks.pairedCalendar}="${calendarViewMark(view)}" ${wallHooks.refreshedAt}="${refreshedAt}" ${wallHooks.calendarRevision}="${calendarRevision}">${calendarHtml}</div>` });
}

/**
 * The disconnected calendar page, which shows the kept snapshot of whichever calendar view it holds. It carries its
 * script and the stylesheet whole, since it is shown when the server cannot be asked for either.
 */
export function disconnectedCalendarPage(script: string, styles: string) {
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
