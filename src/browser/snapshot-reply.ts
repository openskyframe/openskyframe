// The reply to a wall display's snapshot request: the half of its agreement with the server that is written in JSON.
// The other half is the markup hooks (wall-markup.ts). Browser source (ADR-0013); the server builds the reply to this type.
import type { Appearance } from "./appearance.ts";
import type { IdleSettings } from "./idle-settings.ts";
import type { CalendarSnapshot } from "./calendar-snapshot.ts";

/**
 * What became of the event a wall page asked about.
 * `current`: it exists at the revision the page holds. `changed`: it exists at another revision.
 * `missing`: there is no such event. `restricted`: calendar visibility no longer shows event details.
 */
export type SnapshotEventState = "current" | "changed" | "missing" | "restricted";

/** A calendar snapshot the wall display may keep, with what a live wall page needs to stay truthful. */
export type SnapshotReply = CalendarSnapshot & {
  /** Whether this display may change the event asked about or, with no event, the calendar. */
  canEdit: boolean;
  /** The calendar's revision, as the calendar view carries it. Not an event's revision. */
  revision: string;
  /** The wall display's appearance, which the page is drawn in from this reply on. */
  appearance: Appearance;
  /** The wall display's idle settings, which the page follows from this reply on. */
  idleSettings: IdleSettings;
  /** Absent when the request asked about no event. */
  eventState?: SnapshotEventState;
};
