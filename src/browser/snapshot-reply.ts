// The reply to a wall display's snapshot request: the half of its agreement with the server that is written in JSON.
// The other half is the markup hooks (wall-markup.ts). Browser source (ADR-0013); the server builds the reply to this type.
import type { CalendarSnapshot } from "./calendar-snapshot.ts";

/**
 * What became of the event a wall page asked about.
 * `current`: it exists at the revision the page holds. `changed`: it exists at another revision.
 * `missing`: there is no such event. `restricted`: calendar visibility no longer shows event details.
 */
export type SnapshotEventState = "current" | "changed" | "missing" | "restricted";

/** A calendar snapshot the wall display may keep, with what a live wall page needs to stay truthful. */
export type SnapshotReply = CalendarSnapshot & {
  /**
   * The month that was rendered, which is the household's current month when the request named no view. Absent
   * from the reply for a view other than the month view, which names its view by `view` and `date` instead.
   */
  month?: string;
  view?: string;
  date?: string;
  /** Whether this display may change the event asked about or, with no event, the calendar. */
  canEdit: boolean;
  /** The calendar's revision, as the calendar view carries it. Not an event's revision. */
  revision: string;
  /** Absent when the request asked about no event. */
  eventState?: SnapshotEventState;
};
