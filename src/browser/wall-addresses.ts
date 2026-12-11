// Every address of the wall display, declared once.
// Browser source (ADR-0013): the wall scripts are linked with it, and the server's pages and request handling take
// the addresses from here too, so neither side spells one of its own.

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
/** Where the navigation bar's button turns calendar-only mode on or off, and returns to the calendar it was pressed on. */
export const wallCalendarOnlyPath = wallRootPath + "/calendar-only";
/**
 * The layout editor at the wall display, which the navigation bar offers while a wall PIN is set: read it for the
 * editor, post to it for a draft step or a Save that carries the PIN.
 */
export const wallLayoutEditorPath = wallRootPath + "/layout";

/** The live month view of one month (YYYY-MM). */
export function wallCalendarUrl(month: string) {
  return wallCalendarPath + "?month=" + month;
}

/**
 * The address a post that names the calendar address it came from is answered with: that address when it is one of
 * the wall calendar's, on this server, whatever it asks of the calendar; otherwise the calendar's default address.
 */
export function wallCalendarReturnAddress(named: string | null) {
  const base = "https://return.invalid";
  if (!named || !named.startsWith("/") || named.startsWith("//")) return wallCalendarPath;
  let address: URL;
  try {
    address = new URL(named, base);
  } catch {
    return wallCalendarPath;
  }
  if (address.origin !== base || address.pathname !== wallCalendarPath || address.hash) return wallCalendarPath;
  return address.pathname + address.search;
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
