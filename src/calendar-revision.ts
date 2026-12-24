// The calendar revision of a calendar view: what a live view compares with a snapshot reply's to know that the
// calendar it shows has changed.
import { createHash } from "node:crypto";

/** The revision of what a calendar view was drawn from, written as `JSON.stringify` writes it, in its key order. */
export function calendarRevisionOf(drawnFrom: object) {
  return createHash("sha256").update(JSON.stringify(drawnFrom)).digest("hex");
}
