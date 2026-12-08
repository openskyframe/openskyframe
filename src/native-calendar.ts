import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  largestCount, occurrenceDatesIn, recurrenceFrequencies, seriesEndsBefore, supportsEventTimezone, weekdayNames,
  type EventTiming, type OccurrenceTiming, type Period, type RecurrenceException, type RecurrenceRule, type Weekday,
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

export interface EventDetails {
  title: string;
  notes: string;
  location: string;
}

/** What a changed occurrence was replaced with: its own start and end, and its own details in place of its series'. */
export type OccurrenceReplacement = OccurrenceTiming & EventDetails;
/** A recurrence exception as the native calendar stores it. A changed occurrence is replaced completely. */
export type NativeRecurrenceException = RecurrenceException & { replacement?: OccurrenceReplacement };

export type NativeEvent = EventTiming & EventDetails & { id: string; timezone: string | null };
/** A stored event at its revision. A series may be read with the recurrence exception of one of its occurrences. */
export type SavedNativeEvent = NativeEvent & { revision: string; exceptions?: readonly NativeRecurrenceException[] };

export type WallCalendarEvent = EventTiming & (
  | { visibility: "busy-only" }
  | ({ visibility: "public"; id: string; exceptions?: readonly NativeRecurrenceException[] } & EventDetails)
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
function rowTiming(row: EventRow): Omit<EventTiming, "exceptions"> | undefined {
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

/**
 * Whether storing an event would leave what is stored for it as it is: the same timing, details, event timezone
 * and recurrence rule under the same id. The recurrence exceptions either was read with are not looked at.
 */
export function storesTheSame(event: NativeEvent, stored: NativeEvent) {
  const columns = ({ id, kind, startsAt, endsAt, title, notes, location, timezone, recurrence }: NativeEvent) =>
    [id, kind, startsAt, endsAt, title, notes, location, timezone, ...recurrenceColumns(recurrence)];
  const held = columns(stored);
  return columns(event).every((value, column) => value === held[column]);
}

function rowDetails({ title, notes, location }: EventRow): EventDetails | undefined {
  return typeof title === "string" && typeof notes === "string" && typeof location === "string"
    ? { title, notes, location }
    : undefined;
}

/**
 * A recurrence exception as its row holds it, for a series of the event type given. One whose replacement cannot
 * be read is read as a cancellation: the occurrence is left out, as an event whose timing cannot be read is.
 */
function rowException(row: EventRow, kind: EventTiming["kind"]): NativeRecurrenceException | undefined {
  const { original_date: occurrenceDate, cancelled, starts_at: startsAt, ends_at: endsAt } = row;
  if (!validEndpoint(occurrenceDate, "all-day")) return undefined;
  const details = rowDetails(row);
  if (cancelled !== 0 || !validEndpoint(startsAt, kind) || !validEndpoint(endsAt, kind) || !details) return { occurrenceDate };
  return { occurrenceDate, replacement: { startsAt, endsAt, ...details } };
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
    -- A series' recurrence exceptions: each is one occurrence that was changed or cancelled, kept under its series
    -- and the date that identifies the occurrence, which is its original start date in the event timezone, or the
    -- plain date of an all-day series. A changed occurrence is replaced completely: the row holds its own start
    -- and end, written as its series' are, and its own title, notes and location. Its event type and its event
    -- timezone are its series'. A cancelled occurrence's row holds none of them.
    CREATE TABLE IF NOT EXISTS native_calendar_recurrence_exceptions (
      series_id TEXT NOT NULL REFERENCES native_calendar_events (id) ON DELETE CASCADE,
      original_date TEXT NOT NULL,
      cancelled INTEGER NOT NULL CHECK (cancelled IN (0, 1)),
      starts_at TEXT,
      ends_at TEXT,
      title TEXT,
      notes TEXT,
      location TEXT,
      PRIMARY KEY (series_id, original_date),
      CHECK (
        (cancelled = 1 AND starts_at IS NULL AND ends_at IS NULL AND title IS NULL AND notes IS NULL AND location IS NULL)
        OR (cancelled = 0 AND starts_at IS NOT NULL AND ends_at > starts_at AND title IS NOT NULL AND notes IS NOT NULL AND location IS NOT NULL)
      )
    ) STRICT, WITHOUT ROWID;
    -- The changed occurrences by their own ends, for the period read: a replacement can be anywhere, so the series
    -- that have one in a period are found from the replacements and not from the series.
    CREATE INDEX IF NOT EXISTS native_calendar_changed_occurrences
      ON native_calendar_recurrence_exceptions (ends_at) WHERE cancelled = 0;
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
    SELECT id, kind, starts_at, ends_at, title, notes, location, timezone, revision, ${recurrenceRule}
    FROM native_calendar_events WHERE id = ?
  `);

  const exception = "original_date, cancelled, starts_at, ends_at, title, notes, location";
  const readException = database.prepare(`
    SELECT ${exception} FROM native_calendar_recurrence_exceptions WHERE series_id = ? AND original_date = ?
  `);
  // One series' exceptions from one date to another, read by the table's key. A date is stored with a four-digit
  // year, so the dates are in order as text.
  const readExceptionsBetween = database.prepare(`
    SELECT ${exception} FROM native_calendar_recurrence_exceptions
    WHERE series_id = ? AND original_date BETWEEN ? AND ?
    ORDER BY original_date
  `);
  // The changed occurrences whose replacement overlaps a period, whatever series they are of and wherever that
  // series' span lies. A replacement is compared with the period as an event of its series' type is. The read
  // starts from the replacements that end after the period begins, by the index on their ends: an end is a date or
  // an instant, and :earliest is whichever of the period's first date and first instant comes first as text.
  const readReplacementsIn = database.prepare(`
    SELECT changed.series_id, changed.original_date, changed.cancelled, changed.starts_at, changed.ends_at,
      changed.title, changed.notes, changed.location
    FROM native_calendar_recurrence_exceptions AS changed INDEXED BY native_calendar_changed_occurrences
    JOIN native_calendar_events AS series ON series.id = changed.series_id
    WHERE changed.cancelled = 0 AND changed.ends_at > :earliest
      AND ((series.kind = 'all-day' AND changed.starts_at <= :lastDate AND changed.ends_at > :firstDate)
        OR (series.kind = 'timed' AND changed.starts_at < :endsAt AND changed.ends_at > :startsAt))
  `);
  const readExceptions = database.prepare(`
    SELECT ${exception} FROM native_calendar_recurrence_exceptions WHERE series_id = ?
  `);
  const deleteException = database.prepare("DELETE FROM native_calendar_recurrence_exceptions WHERE series_id = ? AND original_date = ?");
  const deleteExceptions = database.prepare("DELETE FROM native_calendar_recurrence_exceptions WHERE series_id = ?");
  const reviseSeries = database.prepare(`
    UPDATE native_calendar_events SET revision = ? WHERE id = ? AND revision = ? AND recurrence_frequency IS NOT NULL
  `);
  const writeException = database.prepare(`
    INSERT INTO native_calendar_recurrence_exceptions (series_id, original_date, cancelled, starts_at, ends_at, title, notes, location)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (series_id, original_date) DO UPDATE SET cancelled = excluded.cancelled, starts_at = excluded.starts_at,
      ends_at = excluded.ends_at, title = excluded.title, notes = excluded.notes, location = excluded.location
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
  // A series edit writes the recurrence rule too: it is what turns an event into a series, changes a series' rule,
  // and removes it.
  const updateSeries = database.prepare(`
    UPDATE native_calendar_events
    SET kind = ?, starts_at = ?, ends_at = ?, title = ?, notes = ?, location = ?, timezone = ?,
      recurrence_frequency = ?, recurrence_weekdays = ?, recurrence_end_date = ?, recurrence_count = ?, revision = ?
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

  /**
   * The recurrence exceptions a period needs of a series, in the order of their dates: those on the dates that can
   * identify an occurrence in the period, read by those dates, and the replacements found in the period. A series
   * that ended before the period and has no replacement in it has no part in the period at all.
   */
  function seriesExceptions(id: string, series: EventTiming, period: Period, replacementRows: EventRow[]) {
    if (replacementRows.length === 0 && seriesEndsBefore(series, period)) return "none in the period";
    const dates = occurrenceDatesIn(series, period);
    const rows = new Map<unknown, EventRow>();
    if (dates) {
      for (const row of readExceptionsBetween.all(id, dates.first, dates.last)) rows.set(row.original_date, row);
    }
    for (const row of replacementRows) rows.set(row.original_date, row);
    const exceptions = Array.from(rows.values(), (row) => rowException(row, series.kind))
      .filter((exception) => exception !== undefined);
    // By date, each read as a number: text keeps no order across every year.
    return exceptions.sort((earlier, later) => Date.parse(earlier.occurrenceDate) - Date.parse(later.occurrenceDate));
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
    /** The recurrence exception a series has on a date, or nothing: the occurrence there follows the series. */
    findException(seriesId: string, occurrenceDate: string): NativeRecurrenceException | undefined {
      const kind = readEvent.get(seriesId)?.kind;
      const row = readException.get(seriesId, occurrenceDate);
      return row && (kind === "timed" || kind === "all-day") ? rowException(row, kind) : undefined;
    },
    /**
     * Changes or cancels one occurrence of a series that is at the revision given, which changes that revision: a
     * series has one, for itself and all its occurrences. Nothing else of the series is touched. The caller has
     * found the date to be one of the series' occurrences.
     *
     * The new revision and the exception are two writes that are stored together or not at all, and the revision
     * is the one the caller read its permissions and the occurrence at. So the caller's transaction holds them, as
     * the household store's holds every change, and a call outside a transaction is refused before it writes.
     */
    saveException(seriesId: string, revision: string, { occurrenceDate, replacement }: NativeRecurrenceException) {
      if (!database.isTransaction) throw new Error("A recurrence exception is saved inside a transaction.");
      if (reviseSeries.run(randomUUID(), seriesId, revision).changes !== 1) return false;
      const { startsAt = null, endsAt = null, title = null, notes = null, location = null } = replacement ?? {};
      writeException.run(seriesId, occurrenceDate, replacement ? 0 : 1, startsAt, endsAt, title, notes, location);
      return true;
    },
    /** Every recurrence exception of a series, in the order of their dates. None for a single event and for no event. */
    findExceptions(seriesId: string): NativeRecurrenceException[] {
      const kind = readEvent.get(seriesId)?.kind;
      if (kind !== "timed" && kind !== "all-day") return [];
      return readExceptions.all(seriesId).map((row) => rowException(row, kind)).filter((found) => found !== undefined)
        .sort((earlier, later) => Date.parse(earlier.occurrenceDate) - Date.parse(later.occurrenceDate));
    },
    /**
     * Stores a series edit of an event that is at the revision given: its timing, its details and its recurrence
     * rule, or none for an event that does not repeat, which is how a single event becomes a series and a series a
     * single event again. The event keeps its id. The recurrence exceptions on the dates given, which the edit left
     * unmatched, are removed with it; an event that no longer repeats keeps none. Every other exception stays.
     *
     * The edit and the removals are stored together or not at all, so the caller's transaction holds them, and a
     * call outside a transaction is refused before it writes.
     */
    saveSeriesEdit(
      { id, kind, startsAt, endsAt, title, notes, location, timezone, recurrence }: NativeEvent, revision: string,
      unmatchedDates: readonly string[],
    ) {
      if (!database.isTransaction) throw new Error("A series edit is saved inside a transaction.");
      const values = [kind, startsAt, endsAt, title, notes, location, timezone, ...recurrenceColumns(recurrence)];
      if (updateSeries.run(...values, randomUUID(), id, revision).changes !== 1) return false;
      if (!recurrence) deleteExceptions.run(id);
      else for (const date of unmatchedDates) deleteException.run(id, date);
      return true;
    },
    /**
     * Deletes an event that is at the revision given, a series with its recurrence exceptions, and remembers the
     * deletion. The deletion and its record are two writes that are stored together or not at all, so the caller's
     * transaction holds them, and a call outside a transaction is refused before it writes.
     */
    deleteEvent(id: string, revision: string) {
      if (!database.isTransaction) throw new Error("An event is deleted inside a transaction.");
      if (deleteEvent.run(id, revision).changes !== 1) return false;
      // A delayed retry of the original create request must not recreate a deleted event.
      rememberDeletedEvent.run(id);
      return true;
    },
    /**
     * The calendar as a wall display may see it: the single events that overlap the period, every series that
     * starts before the period ends and has not ended before it begins, and every series one of whose changed
     * occurrences overlaps the period by the replacement's own start and end, in the order of their starts. A
     * series comes with the recurrence exceptions the period can show or leave out, and with no other.
     */
    wallView(period: Period): WallCalendar {
      const { firstDate, lastDate, startsAt, endsAt } = period;
      const policy = settings();
      const { visibility } = policy;
      if (visibility === "hidden") return { canEdit: false, events: [] };
      const rows = readEvents.all({ firstDate, lastDate, startsAt, endsAt });
      // The replacements in the period, by their series. A series that the period lies outside of is read for them.
      const replacements = new Map<string, EventRow[]>();
      const earliest = firstDate < startsAt ? firstDate : startsAt;
      for (const row of readReplacementsIn.all({ earliest, firstDate, lastDate, startsAt, endsAt })) {
        const seriesId = String(row.series_id);
        const ofSeries = replacements.get(seriesId);
        if (ofSeries) ofSeries.push(row);
        else replacements.set(seriesId, [row]);
      }
      if (replacements.size > 0) {
        const answered = new Set(rows.map(({ id }) => id));
        const answeredBefore = rows.length;
        for (const id of replacements.keys()) {
          const row = answered.has(id) ? undefined : readEvent.get(id);
          if (row) rows.push(row);
        }
        // In the order the rows are otherwise read in: by start and then by id, both compared as the database does.
        if (rows.length > answeredBefore) {
          rows.sort((earlier, later) => {
            const [a, b] = [`${earlier.starts_at}`, `${later.starts_at}`];
            return a < b ? -1 : a > b ? 1 : `${earlier.id}` < `${later.id}` ? -1 : 1;
          });
        }
      }
      const events: WallCalendarEvent[] = [];
      for (const row of rows) {
        const timing = rowTiming(row);
        if (!timing) continue;
        const id = String(row.id);
        const exceptions = timing.recurrence ? seriesExceptions(id, timing, period, replacements.get(id) ?? []) : undefined;
        if (exceptions === "none in the period") continue;
        if (visibility === "busy-only") {
          // A busy-only calendar shows when an occurrence is, and none of its details.
          const timings = exceptions?.map(({ occurrenceDate, replacement }) =>
            replacement ? { occurrenceDate, replacement: { startsAt: replacement.startsAt, endsAt: replacement.endsAt } } : { occurrenceDate });
          events.push({ visibility, ...timing, ...(timings?.length ? { exceptions: timings } : {}) });
          continue;
        }
        const details = rowDetails(row);
        if (typeof row.id === "string" && details) {
          events.push({ visibility, ...timing, id: row.id, ...details, ...(exceptions?.length ? { exceptions } : {}) });
        }
      }
      return { canEdit: wallCanEdit(policy), events };
    },
    saveSettings({ visibility, wallEditing }: CalendarSettings) {
      saveSettings.run(visibility, Number(wallEditing));
    },
  };
}
