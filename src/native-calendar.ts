import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { nextCalendarDate } from "./calendar-date.ts";
import type { EventTiming, Period } from "./event-timing.ts";

export const calendarVisibilityLabels = {
  public: "Full details",
  "busy-only": "Busy only",
  hidden: "Hidden",
} as const;

export type CalendarVisibility = keyof typeof calendarVisibilityLabels;

export function isCalendarVisibility(value: string | null): value is CalendarVisibility {
  return value !== null && Object.hasOwn(calendarVisibilityLabels, value);
}

export interface CalendarSettings {
  visibility: CalendarVisibility;
  wallEditing: boolean;
}

interface EventDetails {
  title: string;
  notes: string;
  location: string;
}

export type NativeEvent = EventTiming & EventDetails & { id: string; timezone: string | null };
export type SavedNativeEvent = NativeEvent & { revision: string };

export function supportsEventEditing(event: NativeEvent) {
  return event.kind === "timed" || nextCalendarDate(event.startsAt) === event.endsAt;
}

export type WallCalendarEvent = EventTiming & (
  | { visibility: "busy-only" }
  | ({ visibility: "public"; id: string } & EventDetails)
);

export interface WallCalendar {
  canEdit: boolean;
  events: WallCalendarEvent[];
}

// Events stored before revisions existed carry this revision until their first update.
const initialRevision = "initial";

function validEndpoint(value: unknown, kind: EventTiming["kind"]): value is string {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return false;
  const iso = date.toISOString();
  return kind === "all-day" ? value === iso.slice(0, 10) : value === iso;
}

type EventRow = Record<string, unknown>;

function rowTiming({ kind, starts_at: startsAt, ends_at: endsAt }: EventRow): EventTiming | undefined {
  return (kind === "timed" || kind === "all-day") && validEndpoint(startsAt, kind) && validEndpoint(endsAt, kind)
    ? { kind, startsAt, endsAt }
    : undefined;
}

function rowDetails({ title, notes, location }: EventRow): EventDetails | undefined {
  return typeof title === "string" && typeof notes === "string" && typeof location === "string"
    ? { title, notes, location }
    : undefined;
}

export function prepareNativeCalendar(database: DatabaseSync) {
  database.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS native_calendar (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      visibility TEXT NOT NULL CHECK (visibility IN ('public', 'busy-only', 'hidden')),
      wall_editing INTEGER NOT NULL CHECK (wall_editing IN (0, 1))
    ) STRICT;
    INSERT INTO native_calendar (singleton, visibility, wall_editing)
    VALUES (1, 'public', 0)
    ON CONFLICT (singleton) DO NOTHING;

    CREATE TABLE IF NOT EXISTS native_calendar_events (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('timed', 'all-day')),
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      timezone TEXT,
      revision TEXT NOT NULL DEFAULT '${initialRevision}'
    ) STRICT;
    -- Deleted events are remembered indefinitely and never pruned (#24). A create request's id is the event's id
    -- and create forms never expire, so any finite retention reopens the window in which a delayed create retry
    -- brings a deleted event back. To be revisited when Google sync is designed.
    CREATE TABLE IF NOT EXISTS native_calendar_deleted_events (
      id TEXT PRIMARY KEY
    ) STRICT;
  `);
  const eventColumn = database.prepare("SELECT 1 FROM pragma_table_info('native_calendar_events') WHERE name = ?");
  if (!eventColumn.get("timezone")) database.exec("ALTER TABLE native_calendar_events ADD COLUMN timezone TEXT");
  if (!eventColumn.get("revision")) {
    database.exec(`ALTER TABLE native_calendar_events ADD COLUMN revision TEXT NOT NULL DEFAULT '${initialRevision}'`);
  }
  database.exec("COMMIT");

  const readSettings = database.prepare("SELECT visibility, wall_editing FROM native_calendar WHERE singleton = 1");
  const saveSettings = database.prepare("UPDATE native_calendar SET visibility = ?, wall_editing = ? WHERE singleton = 1");

  // The events that overlap a period. Timing is stored as EventTiming describes, so an all-day event is compared
  // with the period's dates and a timed event with its instants, and an event overlaps when it ends after the
  // period begins.
  const readEvents = database.prepare(`
    SELECT id, kind, starts_at, ends_at, title, notes, location
    FROM native_calendar_events
    WHERE (kind = 'all-day' AND starts_at <= :lastDate AND ends_at > :firstDate)
       OR (kind = 'timed' AND starts_at < :endsAt AND ends_at > :startsAt)
    ORDER BY starts_at, id
  `);
  const readEvent = database.prepare(`
    SELECT kind, starts_at, ends_at, title, notes, location, timezone, revision
    FROM native_calendar_events WHERE id = ?
  `);

  const insertEvent = database.prepare(`
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, revision)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM native_calendar_deleted_events WHERE id = ?)
    ON CONFLICT (id) DO NOTHING
  `);
  const updateEvent = database.prepare(`
    UPDATE native_calendar_events
    SET kind = ?, starts_at = ?, ends_at = ?, title = ?, notes = ?, location = ?, timezone = ?, revision = ?
    WHERE id = ? AND revision = ?
  `);
  const deleteEvent = database.prepare("DELETE FROM native_calendar_events WHERE id = ? AND revision = ?");
  const rememberDeletedEvent = database.prepare("INSERT INTO native_calendar_deleted_events (id) VALUES (?)");
  const matchingEvent = database.prepare(`
    SELECT 1 FROM native_calendar_events
    WHERE id = ? AND kind = ? AND starts_at = ? AND ends_at = ? AND title = ? AND notes = ? AND location = ? AND timezone IS ?
  `);

  function settings(): CalendarSettings {
    const row = readSettings.get();
    if (typeof row?.visibility !== "string" || !isCalendarVisibility(row.visibility)) {
      throw new Error("The native calendar visibility is invalid.");
    }
    return { visibility: row.visibility, wallEditing: row.wall_editing === 1 };
  }

  function wallCanEdit({ visibility, wallEditing } = settings()) {
    return visibility === "public" && wallEditing;
  }

  return {
    settings,
    wallCanEdit,
    findEvent(id: string): SavedNativeEvent | undefined {
      const row = readEvent.get(id);
      if (!row) return undefined;
      const timing = rowTiming(row);
      const details = rowDetails(row);
      const { timezone, revision } = row;
      if (!timing || !details || (timezone !== null && typeof timezone !== "string") || typeof revision !== "string") {
        return undefined;
      }
      return { id, ...timing, ...details, timezone, revision };
    },
    createEvent({ id, kind, startsAt, endsAt, title, notes, location, timezone }: NativeEvent) {
      const values = [id, kind, startsAt, endsAt, title, notes, location, timezone];
      return insertEvent.run(...values, randomUUID(), id).changes === 1 || matchingEvent.get(...values) !== undefined;
    },
    updateEvent({ id, kind, startsAt, endsAt, title, notes, location, timezone }: NativeEvent, revision: string) {
      return updateEvent.run(kind, startsAt, endsAt, title, notes, location, timezone, randomUUID(), id, revision).changes === 1;
    },
    deleteEvent(id: string, revision: string) {
      if (deleteEvent.run(id, revision).changes !== 1) return false;
      // A delayed retry of the original create request must not recreate a deleted event.
      rememberDeletedEvent.run(id);
      return true;
    },
    /** The calendar as a wall display may see it: the events that overlap the period, in the order of their starts. */
    wallView({ firstDate, lastDate, startsAt, endsAt }: Period): WallCalendar {
      const policy = settings();
      const { visibility } = policy;
      if (visibility === "hidden") return { canEdit: false, events: [] };
      const events: WallCalendarEvent[] = [];
      for (const row of readEvents.all({ firstDate, lastDate, startsAt, endsAt })) {
        const timing = rowTiming(row);
        if (!timing) continue;
        if (visibility === "busy-only") {
          events.push({ visibility, ...timing });
          continue;
        }
        const details = rowDetails(row);
        if (typeof row.id === "string" && details) events.push({ visibility, ...timing, id: row.id, ...details });
      }
      return { canEdit: wallCanEdit(policy), events };
    },
    saveSettings({ visibility, wallEditing }: CalendarSettings) {
      saveSettings.run(visibility, Number(wallEditing));
    },
  };
}
