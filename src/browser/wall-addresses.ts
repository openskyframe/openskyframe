// Every address of the wall display, declared once.
// Browser source (ADR-0013): the wall scripts are linked with it, and the server's pages and request handling take
// the addresses from here too, so neither side spells one of its own.

/** Where a wall display starts: the calendar when it is paired, the connect or pairing code page when it is not. */
export const wallPairingPath = "/wall";
export const wallConnectPath = wallPairingPath + "/connect";
/** Answers whether this wall display is paired, waiting for approval, or neither. */
export const wallPairingStatusPath = wallPairingPath + "/pairing-status";
export const wallCalendarPath = wallPairingPath + "/calendar";
export const wallSnapshotPath = wallPairingPath + "/snapshot";
export const wallSnapshotWorkerPath = wallPairingPath + "/snapshot-worker.js";
export const wallScriptPath = wallPairingPath + "/client.js";
export const wallEventsPath = wallPairingPath + "/events";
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
