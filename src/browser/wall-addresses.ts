// Every address of the wall display, declared once.
// Browser source (ADR-0013): the wall scripts are linked with it, and the server's pages and request handling take
// the addresses from here too, so neither side spells one of its own.
import { calendarMonthPattern } from "./calendar-month.ts";

/** The root every address of the wall display is under. */
export const wallRootPath = "/wall";
/** Where a wall display starts: the calendar when it is paired, the connect or pairing code page when it is not. */
export const wallPairingPath = wallRootPath;
export const wallConnectPath = wallRootPath + "/connect";
/** Answers whether this wall display is paired, waiting for approval, or neither. */
export const wallPairingStatusPath = wallRootPath + "/pairing-status";
export const wallCalendarPath = wallRootPath + "/calendar";
export const wallSnapshotPath = wallRootPath + "/snapshot";
export const wallSnapshotWorkerPath = wallRootPath + "/snapshot-worker.js";
export const wallScriptPath = wallRootPath + "/client.js";
export const wallEventsPath = wallRootPath + "/events";
export const newWallEventPath = wallEventsPath + "/new";
export const wallEventDetailsPath = wallEventsPath + "/view";
export const wallEventEditPath = wallEventsPath + "/edit";
export const wallEventDeletePath = wallEventsPath + "/delete";

/** The live month view of one month (YYYY-MM). */
export function wallCalendarUrl(month: string) {
  return wallCalendarPath + "?month=" + month;
}

/**
 * A calendar view as the wall display and the server name it: its kind and its anchor date (YYYY-MM-DD), from which
 * its view period follows. The month view is the one kind so far; its anchor date is the first of its month.
 */
export type CalendarViewAddress = { kind: "month"; date: string };

/**
 * How a calendar view is named in the calendar's address, in a snapshot request, in the snapshot reply and the kept
 * snapshot, and in the calendar's markup hook: the month view by its month alone, as before there were other kinds.
 */
export type CalendarViewParameters = { month: string };

export function calendarViewParameters(view: CalendarViewAddress): CalendarViewParameters {
  return { month: view.date.slice(0, 7) };
}

/** The calendar view those parameters name, or undefined when they name none that a wall display can show. */
export function calendarViewNamed(parameters: { [name in keyof CalendarViewParameters]?: string | null }): CalendarViewAddress | undefined {
  const { month } = parameters;
  return typeof month === "string" && calendarMonthPattern.test(month) ? { kind: "month", date: month + "-01" } : undefined;
}

/** The calendar view an address's query (`?...`) names, or undefined when it names none. */
export function calendarViewInQuery(query: string) {
  const parameters = new URLSearchParams(query);
  return calendarViewNamed({ month: parameters.get("month") });
}

/** The value of the calendar's markup hook (`wallHooks.pairedCalendar`) that names the calendar view a live page shows. */
export function calendarViewMark(view: CalendarViewAddress) {
  return calendarViewParameters(view).month;
}

/** The calendar view a live page's markup hook names. The server writes it, always naming a view a wall display can show. */
export function calendarViewMarked(mark: string): CalendarViewAddress {
  return { kind: "month", date: mark + "-01" };
}

/** The live calendar view. */
export function calendarViewUrl(view: CalendarViewAddress) {
  return wallCalendarUrl(calendarViewParameters(view).month);
}

/** The disconnected calendar page that a calendar view drops to. */
export function disconnectedCalendarViewUrl(view: CalendarViewAddress) {
  return disconnectedCalendarUrl(calendarViewParameters(view).month);
}

/** How the calendar's address says that the disconnected calendar page is wanted, whether or not the server answers. */
export const disconnectedCalendarMark = { parameter: "disconnected", value: "1" };

/** The disconnected calendar page for one month (YYYY-MM). */
export function disconnectedCalendarUrl(month: string) {
  return wallCalendarPath + "?" + disconnectedCalendarMark.parameter + "=" + disconnectedCalendarMark.value + "&month=" + month;
}

/**
 * A page about one saved event, reached from one month (YYYY-MM). A page about an occurrence of a series also
 * carries the date that identifies the occurrence (YYYY-MM-DD): its original start date in the event timezone,
 * wherever the occurrence has since been moved. A page that changes or deletes carries the scope of the change too.
 */
export function wallEventUrl(path: string, id: string, month: string, occurrence?: string, scope?: ChangeScope) {
  return path + "?" + new URLSearchParams({
    event: id, month,
    ...(occurrence === undefined ? {} : { [occurrenceParameter]: occurrence }),
    ...(scope === undefined ? {} : { [scopeParameter]: scope }),
  });
}

/** The query parameter of a snapshot request and of an event's address that names an occurrence of a series. */
export const occurrenceParameter = "occurrence";

/**
 * The query parameter by which the addresses of "Edit this occurrence" and "Edit entire series" differ, and those
 * of the delete pair: what a change to a series reaches. A form posts the same word in its `scope` field, and a
 * page about an entire series sends `series` with its snapshot request, which is then answered about the series
 * and not about the occurrence the page was reached from.
 */
export const scopeParameter = "scope";
export const changeScopes = { occurrence: "occurrence", series: "series" } as const;
export type ChangeScope = (typeof changeScopes)[keyof typeof changeScopes];
