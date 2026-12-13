// A calendar view of the wall display, described by its kind and its anchor date. From that description follow its
// view period, its heading, the addresses of Previous, Today and Next, where Add event leads, its calendar markup and
// its calendar revision. Request handling, the snapshot reply and the pages deal with the description and leave the
// rest to the view's kind, so that they never ask which kind it is. The kinds are the month view (month-view.ts), the
// week view (week-view.ts), the day view (day-view.ts) and the agenda view (agenda-view.ts).
import { escapeHtml } from "./admin-view.ts";
import { agendaView } from "./agenda-view.ts";
import {
  calendarViewInQuery, calendarViewMark, calendarViewNamed, calendarViewParameters, calendarViewTodayUrl, calendarViewUrl,
  newWallEventUrl, wallCalendarPath, type CalendarViewAddress,
} from "./browser/wall-addresses.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import { dayView } from "./day-view.ts";
import type { Period } from "./event-timing.ts";
import type { ShownMeal } from "./meal-plan.ts";
import { mealOverlaySwitch } from "./meals-view.ts";
import { monthView } from "./month-view.ts";
import { toolbarHeading } from "./toolbar-heading.ts";
import type { WallCalendar } from "./native-calendar.ts";
import { wallFramePage, type WallFrame } from "./wall-frame.ts";
import { calendarPageRevision, type RegionName, type WallLayout } from "./wall-layout.ts";
import { weekView } from "./week-view.ts";

/** What one kind of calendar view decides for a view of that kind. */
export type CalendarViewKind = {
  /** The view period: the household dates the view shows. */
  period(view: CalendarViewAddress, householdTimezone: string): Period;
  /**
   * The view's heading, its calendar and the calendar's revision, from the wall calendar as it was read for the
   * view period. `today` is the household date the request read; with `linksBackTo` the full-detail occurrences
   * link to their details, which lead back to that view. With `meals`, which only the month view is given, the
   * meal overlay is drawn. Reads no clock and no store.
   */
  calendar(period: Period, today: string, calendar: WallCalendar, linksBackTo: CalendarViewAddress | undefined, meals?: readonly ShownMeal[]): {
    heading: string;
    calendarHtml: string;
    calendarRevision: string;
  };
  /**
   * The shorter forms of the view's heading, longest first, which its toolbar shows where the full heading does not
   * fit (toolbar-heading.ts): "Sep 2027" for a month, "Sep 26 – Oct 2, 2027" then "9/26 – 10/2/27" for a week.
   */
  shorterHeadings(period: Period): readonly [string] | readonly [string, string];
  /** The view that Previous and Next open, and their names, which say what they move by. */
  previous(view: CalendarViewAddress): { view: CalendarViewAddress; name: string };
  next(view: CalendarViewAddress): { view: CalendarViewAddress; name: string };
  /** The view of this kind that a person switching to it from another view lands on, carrying `date`. */
  showing(date: string): CalendarViewAddress;
  /** The date the add form opened from the view starts on. */
  addFormDate(view: CalendarViewAddress, today: string): string;
};

/** The kinds of calendar view, in the order the view selector names them, with the name it gives each. */
const kinds: Record<CalendarViewAddress["kind"], CalendarViewKind & { name: string }> = {
  month: { ...monthView, name: "Month" },
  week: { ...weekView, name: "Week" },
  day: { ...dayView, name: "Day" },
  agenda: { ...agendaView, name: "Agenda" },
};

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
  return calendarViewInQuery(query, today) ?? { kind: "month", date: today };
}

/** The date the add form starts on when it is opened from a calendar view, its return view. */
export function addFormDate(view: CalendarViewAddress, today: string) {
  return kinds[view.kind].addFormDate(view, today);
}

/** The calendar view of a kind whose view period contains a date. */
export function calendarViewShowing(kind: CalendarViewAddress["kind"], date: string) {
  return kinds[kind].showing(date);
}

/** The view period of a calendar view, for which the wall calendar is read. */
export function calendarViewPeriod(view: CalendarViewAddress, householdTimezone: string) {
  return kinds[view.kind].period(view, householdTimezone);
}

/**
 * A calendar view's heading, its calendar without links, as the disconnected calendar snapshot keeps it, and the
 * calendar's revision, with the parameters that name the view in a snapshot reply. With `meals`, the meal overlay is
 * drawn on the month view, and on no other.
 */
export function calendarViewSnapshot(
  view: CalendarViewAddress, period: Period, today: string, calendar: WallCalendar, meals?: readonly ShownMeal[],
) {
  const { heading, calendarHtml, calendarRevision } = kinds[view.kind].calendar(period, today, calendar, undefined, monthOnly(view, meals));
  return { title: heading, parameters: calendarViewParameters(view), calendarHtml, calendarRevision };
}

/** A link to another view, or nothing when that view lies outside the dates a wall display can show. */
function stepLink({ view, name }: { view: CalendarViewAddress; name: string }) {
  return calendarViewNamed(calendarViewParameters(view)) ? `<a href="${escapeHtml(calendarViewUrl(view))}">${name}</a>` : "";
}

/**
 * The view selector: a link to each kind of view, the open one marked as current. Switching carries the household's
 * current date when the open view period contains it, and the period's first date otherwise.
 */
function viewSelector(view: CalendarViewAddress, period: Period, today: string) {
  const carried = period.firstDate <= today && today <= period.lastDate ? today : period.firstDate;
  const links = Object.entries(kinds).map(([kind, { name, showing }]) => kind === view.kind
    ? `<a href="${escapeHtml(calendarViewUrl(view))}" aria-current="page">${name}</a>`
    : `<a href="${escapeHtml(calendarViewUrl(showing(carried)))}">${name}</a>`);
  return `<span class="view-selector" role="group" aria-label="Calendar view">
        ${links.join("\n        ")}
        </span>`;
}

/**
 * The meals a view draws: the month view's, and none for the week, day and agenda views, which carry no meal overlay
 * and no control to show or hide it until #179 decides how they show meals, as decided in the spec #86 flow-down.
 * Their pages and snapshots are drawn as if the overlay were hidden.
 */
function monthOnly(view: CalendarViewAddress, meals: readonly ShownMeal[] | undefined) {
  return view.kind === "month" ? meals : undefined;
}

/**
 * The live page of a calendar view, drawn in the wall frame, arranged as the layout says, with the navigation bar and
 * the regions given. The month view's toolbar holds the meal overlay's control, which returns to `returnTo`, this
 * page's own address, and with `meals` the overlay is shown; the week, day and agenda views have neither (monthOnly).
 */
export function calendarViewPage(
  view: CalendarViewAddress, period: Period, today: string, calendar: WallCalendar, refreshedAt: number,
  receipt: EventReceiptKind | undefined,
  { layout, navigation, regions, offersEditLayout = false, meals, returnTo }: {
    layout: WallLayout; navigation: WallFrame["navigation"]; regions: Partial<Record<RegionName, string>>;
    /** Whether the navigation bar offers "Edit layout", which the page's revision covers. */
    offersEditLayout?: boolean;
    /** The filled meal slots of the view period while the meal overlay is shown; absent while it is hidden. */
    meals?: readonly ShownMeal[];
    /** The calendar address the meal overlay's control returns to: by default the view's own. */
    returnTo?: string;
  },
) {
  const kind = kinds[view.kind];
  const { heading, calendarHtml, calendarRevision } = kind.calendar(period, today, calendar, view, monthOnly(view, meals));
  const revision = calendarPageRevision(calendarRevision, layout, regions, offersEditLayout);
  const addEventUrl = escapeHtml(newWallEventUrl(view));
  return wallFramePage({ title: heading, guardLiveView: true, navigation, regions, centre: `
    <header ${wallHooks.toolbar}>
      <div>
        ${toolbarHeading(heading, kind.shorterHeadings(period))}
        ${receipt ? `<p class="receipt" role="status">${receipts[receipt]}</p>` : ""}
      </div>
      <nav aria-label="Calendar navigation">
        ${viewSelector(view, period, today)}
        ${view.kind === "month" ? mealOverlaySwitch(meals !== undefined, returnTo ?? calendarViewUrl(view)) : ""}
        <span class="month-steps">
        ${stepLink(kind.previous(view))}
        <a href="${escapeHtml(calendarViewTodayUrl(view.kind))}">Today</a>
        ${stepLink(kind.next(view))}
        </span>
        ${calendar.canEdit ? `<a class="add-event" href="${addEventUrl}">Add event</a>` : ""}
      </nav>
    </header>
    <div class="calendar" ${wallHooks.pairedCalendar}="${calendarViewMark(view)}" ${wallHooks.refreshedAt}="${refreshedAt}" ${wallHooks.calendarRevision}="${revision}">${calendarHtml}</div>` });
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
