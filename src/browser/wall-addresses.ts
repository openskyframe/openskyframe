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

/** The live month view of one month (YYYY-MM). */
export function wallCalendarUrl(month: string) {
  return wallCalendarPath + "?month=" + month;
}

/** How the calendar's address says that the disconnected calendar page is wanted, whether or not the server answers. */
export const disconnectedCalendarMark = { parameter: "disconnected", value: "1" };

/** The disconnected calendar page for one month (YYYY-MM). */
export function disconnectedCalendarUrl(month: string) {
  return wallCalendarPath + "?" + disconnectedCalendarMark.parameter + "=" + disconnectedCalendarMark.value + "&month=" + month;
}

/** A page about one saved event, reached from one month (YYYY-MM). */
export function wallEventUrl(path: string, id: string, month: string) {
  return path + "?" + new URLSearchParams({ event: id, month });
}
