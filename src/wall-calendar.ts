import type { EventTiming, Period } from "./event-timing.ts";
import type {
  CalendarSettings, EventDetails, NativeRecurrenceException, SavedNativeEvent,
} from "./native-calendar.ts";

/**
 * An event of a calendar with all its details, as its calendar holds it for a period: a series with the recurrence
 * exceptions the period can show or leave out. The wall calendar read path decides how much of it is shown.
 */
export type CalendarEvent = EventTiming & EventDetails & { id: string; exceptions?: readonly NativeRecurrenceException[] };

/**
 * A calendar the wall's calendar is read from: its name, its settings, and the events it holds. It applies no
 * visibility of its own: the wall calendar read path does that for every calendar, in one place.
 */
export interface CalendarSource {
  /** The calendar's name, as the pages about one of its events show it. */
  readonly name: string;
  /** Its calendar visibility and wall editing permission, as they are now. */
  settings(): CalendarSettings;
  /** The events that have a part in a period, in the order of their starts and then of their ids. */
  eventsIn(period: Period): CalendarEvent[];
  /** One of its events by id, at its revision, or nothing when it holds no event with that id. */
  findEvent(id: string): SavedNativeEvent | undefined;
  /** The recurrence exception one of its series has on a date, or nothing. */
  findException(seriesId: string, occurrenceDate: string): NativeRecurrenceException | undefined;
}

export type WallCalendarEvent = EventTiming & (
  | { visibility: "busy-only" }
  | ({ visibility: "public"; id: string; exceptions?: readonly NativeRecurrenceException[] } & EventDetails)
);

export interface WallCalendar {
  canEdit: boolean;
  events: WallCalendarEvent[];
}

/** Whether a wall display may edit a calendar's events: only when it shows full details and wall editing is on. */
export function wallCanEdit({ visibility, wallEditing }: CalendarSettings) {
  return visibility === "public" && wallEditing;
}

/** The order in which the month view shows events: by start and then by id, both compared as the database does. */
function byStartThenId(earlier: CalendarEvent, later: CalendarEvent) {
  const [a, b] = [earlier.startsAt, later.startsAt];
  return a < b ? -1 : a > b ? 1 : earlier.id < later.id ? -1 : earlier.id > later.id ? 1 : 0;
}

/** An event as a busy-only calendar shows it: when it and each changed occurrence is, and none of its details. */
function busyOnly({ id, title, notes, location, exceptions, ...timing }: CalendarEvent): WallCalendarEvent {
  const timings = exceptions?.map(({ occurrenceDate, replacement }) =>
    replacement ? { occurrenceDate, replacement: { startsAt: replacement.startsAt, endsAt: replacement.endsAt } } : { occurrenceDate });
  return { visibility: "busy-only", ...timing, ...(timings?.length ? { exceptions: timings } : {}) };
}

/**
 * The wall's calendar for a period, read from every calendar of the list in one answer: a hidden calendar adds
 * nothing, a busy-only calendar the time of its events, and a full-details calendar its events with their details.
 * The events are in the order the month view shows them. It may be edited at the wall when one of its calendars may.
 */
export function wallCalendar(calendars: readonly CalendarSource[], period: Period): WallCalendar {
  const read = calendars.flatMap((calendar) => {
    const settings = calendar.settings();
    return settings.visibility === "hidden" ? [] : calendar.eventsIn(period).map((event) => ({ event, settings }));
  });
  // A stable sort: each calendar answers in this order already, so only the calendars are interleaved.
  read.sort(({ event: earlier }, { event: later }) => byStartThenId(earlier, later));
  return {
    canEdit: calendars.some((calendar) => wallCanEdit(calendar.settings())),
    events: read.map(({ event, settings }) => settings.visibility === "busy-only" ? busyOnly(event) : { visibility: "public", ...event }),
  };
}

/**
 * An event as a wall display may see it, with the calendar it belongs to, whose settings alone decide whether it
 * may be edited at the wall. An event on a calendar that does not show full details is restricted. An event no
 * calendar holds is missing, and restricted when no calendar shows full details. A series is read with the
 * recurrence exception of the occurrence asked about, when it has one: the date is the one that identifies it.
 */
export function wallEvent(calendars: readonly CalendarSource[], id: string, occurrenceDate?: string | null) {
  for (const calendar of calendars) {
    const stored = calendar.findEvent(id);
    if (!stored) continue;
    const settings = calendar.settings();
    if (settings.visibility !== "public") return { status: "restricted" } as const;
    const exception = stored.recurrence && occurrenceDate ? calendar.findException(id, occurrenceDate) : undefined;
    const event: SavedNativeEvent = exception ? { ...stored, exceptions: [exception] } : stored;
    return { status: "visible", event, calendarName: calendar.name, canEdit: wallCanEdit(settings) } as const;
  }
  const shown = calendars.map((calendar) => calendar.settings()).filter(({ visibility }) => visibility === "public");
  if (shown.length === 0) return { status: "restricted" } as const;
  return { status: "missing", canEdit: shown.some(wallCanEdit) } as const;
}
