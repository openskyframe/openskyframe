import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  largestCount, recurrenceFrequencies, seriesEndsBefore, supportsEventTimezone, weekdayNames, type EventTiming, type Period, type RecurrenceRule, type Weekday,
} from "./event-timing.ts";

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

/**
 * A series' recurrence rule as its row holds it, nothing for a single event, whose row holds none, and "invalid"
 * for a row whose rule cannot be read.
 */
function rowRecurrence(row: EventRow): RecurrenceRule | undefined | "invalid" {
  const { recurrence_frequency: frequency, recurrence_weekdays: listed, recurrence_end_date: endDate, recurrence_count: count } = row;
  if (frequency === null) return undefined;
  const weekdays = typeof listed === "string" ? listed.split(",") : [];
  const known = recurrenceFrequencies.find((offered) => offered === frequency);
  if (!known || !weekdays.every((weekday): weekday is Weekday => (weekdayNames as readonly string[]).includes(weekday))) return "invalid";
  if (endDate !== null && !validEndpoint(endDate, "all-day")) return "invalid";
  if (count !== null && (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > largestCount)) return "invalid";
  return { frequency: known, weekdays, endDate, count };
}

/** A row's timing: a single event's start and end, and with them a series' event timezone and recurrence rule. */
function rowTiming(row: EventRow): EventTiming | undefined {
  const { kind, starts_at: startsAt, ends_at: endsAt, timezone } = row;
  if ((kind !== "timed" && kind !== "all-day") || !validEndpoint(startsAt, kind) || !validEndpoint(endsAt, kind)) return undefined;
  const recurrence = rowRecurrence(row);
  if (recurrence === undefined) return { kind, startsAt, endsAt };
  if (recurrence === "invalid" || (timezone !== null && typeof timezone !== "string")) return undefined;
  // A timed series' occurrences are worked out in its event timezone, so a timed series that has none, or one
  // this runtime does not know, cannot be read. A single timed event's timing does not depend on its timezone.
  if (kind === "timed" && (timezone === null || !supportsEventTimezone(timezone))) return undefined;
  return { kind, startsAt, endsAt, timezone, recurrence };
}

/** What a recurrence rule's columns hold, in their order: a single event's hold nothing. */
function recurrenceColumns(recurrence: RecurrenceRule | undefined) {
  return recurrence
    ? [recurrence.frequency, recurrence.weekdays.length ? recurrence.weekdays.join(",") : null, recurrence.endDate, recurrence.count]
    : [null, null, null, null];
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
      revision TEXT NOT NULL DEFAULT '${initialRevision}',
      -- A series is an event with a recurrence rule: these four hold it, and a single event's hold nothing.
      -- The weekdays of a weekly series are their English names in lower case, separated by commas.
      recurrence_frequency TEXT CHECK (recurrence_frequency IN ('daily', 'weekly', 'monthly', 'yearly')),
      recurrence_weekdays TEXT,
      recurrence_end_date TEXT,
      recurrence_count INTEGER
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
  if (!eventColumn.get("recurrence_frequency")) {
    database.exec(`
      ALTER TABLE native_calendar_events
        ADD COLUMN recurrence_frequency TEXT CHECK (recurrence_frequency IN ('daily', 'weekly', 'monthly', 'yearly'));
      ALTER TABLE native_calendar_events ADD COLUMN recurrence_weekdays TEXT;
      ALTER TABLE native_calendar_events ADD COLUMN recurrence_end_date TEXT;
      ALTER TABLE native_calendar_events ADD COLUMN recurrence_count INTEGER;
    `);
  }
  database.exec("COMMIT");

  const readSettings = database.prepare("SELECT visibility, wall_editing FROM native_calendar WHERE singleton = 1");
  const saveSettings = database.prepare("UPDATE native_calendar SET visibility = ?, wall_editing = ? WHERE singleton = 1");

  const recurrenceRule = "recurrence_frequency, recurrence_weekdays, recurrence_end_date, recurrence_count";
  // The single events that overlap a period, and the series that start before it ends. Timing is stored as
  // EventTiming describes, so an all-day event is compared with the period's dates and a timed event with its
  // instants, and a single event overlaps when it ends after the period begins. When a series ends is for the
  // event timing module to say, so the series that ended before the period are left out once the rows are read.
  const readEvents = database.prepare(`
    SELECT id, kind, starts_at, ends_at, title, notes, location, timezone, ${recurrenceRule}
    FROM native_calendar_events
    WHERE (kind = 'all-day' AND starts_at <= :lastDate AND (ends_at > :firstDate OR recurrence_frequency IS NOT NULL))
       OR (kind = 'timed' AND starts_at < :endsAt AND (ends_at > :startsAt OR recurrence_frequency IS NOT NULL))
    ORDER BY starts_at, id
  `);
  const readEvent = database.prepare(`
    SELECT kind, starts_at, ends_at, title, notes, location, timezone, revision, ${recurrenceRule}
    FROM native_calendar_events WHERE id = ?
  `);

  const insertEvent = database.prepare(`
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone, ${recurrenceRule}, revision)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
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
      AND recurrence_frequency IS ? AND recurrence_weekdays IS ? AND recurrence_end_date IS ? AND recurrence_count IS ?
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
    createEvent({ id, kind, startsAt, endsAt, title, notes, location, timezone, recurrence }: NativeEvent) {
      const values = [id, kind, startsAt, endsAt, title, notes, location, timezone, ...recurrenceColumns(recurrence)];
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
    /**
     * The calendar as a wall display may see it: the single events that overlap the period, and every series that
     * starts before the period ends and has not ended before it begins, in the order of their starts.
     */
    wallView(period: Period): WallCalendar {
      const { firstDate, lastDate, startsAt, endsAt } = period;
      const policy = settings();
      const { visibility } = policy;
      if (visibility === "hidden") return { canEdit: false, events: [] };
      const events: WallCalendarEvent[] = [];
      for (const row of readEvents.all({ firstDate, lastDate, startsAt, endsAt })) {
        const timing = rowTiming(row);
        if (!timing || seriesEndsBefore(timing, period)) continue;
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
