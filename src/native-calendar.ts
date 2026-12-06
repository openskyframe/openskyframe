import type { DatabaseSync } from "node:sqlite";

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

interface EventTiming {
  kind: "timed" | "all-day";
  startsAt: string;
  endsAt: string;
}

interface EventDetails {
  title: string;
  notes: string;
  location: string;
}

export type NativeEvent = EventTiming & EventDetails & { id: string; timezone: string | null };

export type WallCalendarEvent = EventTiming & (
  | { visibility: "busy-only" }
  | ({ visibility: "public" } & EventDetails)
);

export interface WallCalendar {
  canEdit: boolean;
  events: WallCalendarEvent[];
}

function validEndpoint(value: unknown, kind: EventTiming["kind"]): value is string {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return false;
  const iso = date.toISOString();
  return kind === "all-day" ? value === iso.slice(0, 10) : value === iso;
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
      timezone TEXT
    ) STRICT;
  `);
  const timezoneColumn = database.prepare("SELECT 1 FROM pragma_table_info('native_calendar_events') WHERE name = 'timezone'");
  if (!timezoneColumn.get()) database.exec("ALTER TABLE native_calendar_events ADD COLUMN timezone TEXT");
  database.exec("COMMIT");

  const readSettings = database.prepare("SELECT visibility, wall_editing FROM native_calendar WHERE singleton = 1");
  const saveSettings = database.prepare("UPDATE native_calendar SET visibility = ?, wall_editing = ? WHERE singleton = 1");

  // Timed events use UTC ISO timestamps. All-day events use ISO calendar dates. Both use exclusive ends.
  const readEvents = database.prepare(`
    SELECT kind, starts_at, ends_at, title, notes, location
    FROM native_calendar_events
    ORDER BY starts_at, id
  `);

  const insertEvent = database.prepare(`
    INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING
  `);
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
    createEvent({ id, kind, startsAt, endsAt, title, notes, location, timezone }: NativeEvent) {
      const values = [id, kind, startsAt, endsAt, title, notes, location, timezone];
      return insertEvent.run(...values).changes === 1 || matchingEvent.get(...values) !== undefined;
    },
    wallView(): WallCalendar {
      const policy = settings();
      const { visibility } = policy;
      if (visibility === "hidden") return { canEdit: false, events: [] };
      const events: WallCalendarEvent[] = [];
      for (const { kind, starts_at: startsAt, ends_at: endsAt, title, notes, location } of readEvents.all()) {
        if ((kind !== "timed" && kind !== "all-day") || !validEndpoint(startsAt, kind) || !validEndpoint(endsAt, kind)) continue;
        const timing: EventTiming = { kind, startsAt, endsAt };
        if (visibility === "busy-only") {
          events.push({ visibility, ...timing });
        } else if (typeof title === "string" && typeof notes === "string" && typeof location === "string") {
          events.push({ visibility, ...timing, title, notes, location });
        }
      }
      return { canEdit: wallCanEdit(policy), events };
    },
    saveSettings({ visibility, wallEditing }: CalendarSettings) {
      saveSettings.run(visibility, Number(wallEditing));
    },
  };
}
