// The navigation bar: the one bar, at the top or the bottom of a main screen of the wall display, that leads to the
// calendar and the other turned-on parts of OpenSkyframe, and says whether the display may edit. It is distinct from
// the calendar's own controls, which stay in the calendar's header, and it holds no link to administration (ADR-0005).
import { escapeHtml } from "./admin-view.ts";
import {
  aboutPath, calendarViewOf, carriedCalendarUrl, carryingCalendarView, wallCalendarOnlyPath, wallCalendarPath, wallLayoutEditorPath, type CarriedCalendarView,
} from "./browser/wall-addresses.ts";
import { wallFormFields } from "./browser/wall-markup.ts";
import type { WallFrame } from "./wall-frame.ts";
import type { NavigationPosition } from "./wall-layout.ts";

/**
 * The navigation destination contract: a component registers one destination for its main screen, and renders that
 * screen through the wall frame (`wallFramePage`) with the bar this module gives it.
 */
export interface NavigationDestination {
  /** A stable name, which the bar marks as current on the destination's own main screen. */
  name: string;
  /** What the bar says. */
  label: string;
  /** The destination's wall address. */
  address: string;
  /** Where it sits among the other destinations, lowest first. The calendar comes before them all. */
  order: number;
  /** Whether the destination is turned on, asked each time the bar is rendered. */
  turnedOn(): boolean;
}

/** The calendar's own destination, which is always turned on and always first. */
export const calendarDestination: NavigationDestination = {
  name: "calendar", label: "Calendar", address: wallCalendarPath, order: 0, turnedOn: () => true,
};

/** The bar's accessible name, which tells it apart from the calendar's own navigation. */
export const navigationBarName = "Navigation bar";

/** The calendar-only switch's button, named by what it will do. */
export const calendarOnlyButton = { hide: "Hide widgets", show: "Show widgets" } as const;

/**
 * The calendar-only switch as a form whose one button is named by what it will do, posting the state it asks for and
 * any hidden fields given, to the address given.
 */
export function calendarOnlySwitch(action: string, calendarOnly: boolean, fields: Readonly<Record<string, string>> = {}) {
  const hidden = Object.entries({ [wallFormFields.calendarOnly]: calendarOnly ? "off" : "on", ...fields })
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`).join("");
  return `<form method="post" action="${escapeHtml(action)}" class="calendar-only-switch">${hidden}`
    + `<button type="submit">${calendarOnly ? calendarOnlyButton.show : calendarOnlyButton.hide}</button></form>`;
}

/**
 * What the bar says of wall editing, which holds for the whole display rather than for one screen: permitted while the
 * administrator allows it on a public, writable calendar, and read-only otherwise.
 */
export const wallEditingState = { permitted: "Calendar editing permitted", readOnly: "Calendar read-only" } as const;

/** What the bar's link to the layout editor at the wall display says. */
export const editLayoutLink = "Edit layout";

/** What the bar's link to the About page says. */
export const aboutLink = "About";

/**
 * The navigation bar at the position given, for the main screen of the destination named `current`: the calendar, then
 * the registered destinations that are turned on, in their declared order. The calendar's own screen gives `calendar`,
 * and its bar ends with the calendar-only switch, which returns to the calendar address given and is posted to an
 * address that carries the view that one names, for a press that cannot reach the server. While a wall PIN is set
 * (`editLayout`), "Edit layout" comes after the destinations, beside the switch: it is no destination, and is never
 * marked current. "About" follows, on every bar, carrying the view as the destinations do: it leads to the About page,
 * which is no destination either. Last comes whether the display may edit (`canEdit`), as text that is no control: it
 * holds for every screen, and is no live region, since it does not change while a page is shown (a change to it gives
 * the page a new revision, and the page is loaded again).
 *
 * `view` is the calendar view the wall last showed, as the address of the screen names it: on the calendar's screen
 * the view its address names, and on another screen the view its address carries. A view at its date carries its
 * date; the calendar's default view of today carries only its kind, so that the wall goes back to today's. Every destination's link but the calendar's carries it, and on another screen the
 * calendar's link leads back to it, so that the wall returns to the view it left.
 */
export function navigationBar(
  registered: readonly NavigationDestination[], current: string, position: NavigationPosition,
  calendar: { calendarOnly: boolean; returnTo: string } | undefined,
  { editLayout = false, view, canEdit }: { editLayout?: boolean; view?: CarriedCalendarView; canEdit: boolean },
): NonNullable<WallFrame["navigation"]> {
  const destinations = [
    calendarDestination,
    ...registered.filter((destination) => destination.turnedOn()).sort((one, other) => one.order - other.order),
  ];
  const addressOf = ({ name, address }: NavigationDestination) => name !== calendarDestination.name ? carryingCalendarView(address, view)
    : name === current ? address : carriedCalendarUrl(view);
  const links = destinations.map((destination) => `<a href="${escapeHtml(addressOf(destination))}"${
    destination.name === current ? ' aria-current="page"' : ""}>${escapeHtml(destination.label)}</a>`);
  return {
    position,
    markup: `<nav class="navigation-bar" aria-label="${navigationBarName}">${links.join("")}${editLayout
      ? `<a href="${wallLayoutEditorPath}">${editLayoutLink}</a>` : ""}<a href="${escapeHtml(carryingCalendarView(aboutPath, view))}">${
      aboutLink}</a>${calendar
      ? calendarOnlySwitch(carryingCalendarView(wallCalendarOnlyPath, calendarViewOf(calendar.returnTo)), calendar.calendarOnly, { [wallFormFields.returnTo]: calendar.returnTo }) : ""}<p class="access">${
      canEdit ? wallEditingState.permitted : wallEditingState.readOnly}</p></nav>`,
  };
}
