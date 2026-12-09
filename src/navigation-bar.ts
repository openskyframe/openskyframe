// The navigation bar: the one bar, at the top or the bottom of a main screen of the wall display, that leads to the
// calendar and the other turned-on parts of OpenSkyframe. It is distinct from the calendar's own controls, which stay
// in the calendar's header, and it holds no link to administration (ADR-0005).
import { escapeHtml } from "./admin-view.ts";
import { wallCalendarPath } from "./browser/wall-addresses.ts";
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

/**
 * The navigation bar at the position given, for the main screen of the destination named `current`: the calendar,
 * then the registered destinations that are turned on, in their declared order.
 */
export function navigationBar(
  registered: readonly NavigationDestination[], current: string, position: NavigationPosition,
): NonNullable<WallFrame["navigation"]> {
  const destinations = [
    calendarDestination,
    ...registered.filter((destination) => destination.turnedOn()).sort((one, other) => one.order - other.order),
  ];
  const links = destinations.map(({ name, label, address }) =>
    `<a href="${escapeHtml(address)}"${name === current ? ' aria-current="page"' : ""}>${escapeHtml(label)}</a>`);
  return {
    position,
    markup: `<nav class="navigation-bar" aria-label="${navigationBarName}">${links.join("")}</nav>`,
  };
}
