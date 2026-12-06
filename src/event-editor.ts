import { adminPage, errorMessage, escapeHtml } from "./admin-view.ts";
import { calendarDateFormat, eventLocalTime, isCalendarDate, nextCalendarDate, timedEventRange } from "./calendar-date.ts";
import { householdTimezones } from "./household.ts";
import type { NativeEvent, SavedNativeEvent } from "./native-calendar.ts";
import { wallCalendarPath, wallEventDetailsPath, wallEventEditPath, wallEventsPath, wallEventUrl, wallScriptPath } from "./wall-view.ts";

const titleLimit = 120;
const locationLimit = 160;
const notesLimit = 500;

export function isEventRequestId(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function readEventFields(form: URLSearchParams, householdTimezone: string) {
  return {
    requestId: form.get("requestId") ?? "",
    kind: form.get("kind") ?? "",
    title: form.get("title") ?? "",
    location: form.get("location") ?? "",
    notes: form.get("notes") ?? "",
    timezone: form.get("timezone") ?? householdTimezone,
    date: form.get("date") ?? "",
    startsAt: form.get("startsAt") ?? "",
    endsAt: form.get("endsAt") ?? "",
  };
}

type EventFields = ReturnType<typeof readEventFields>;

export function validateEvent(
  fields: EventFields, householdTimezone: string, existingId?: string,
): { event: NativeEvent; calendarDate: string } | { error: string } {
  const { requestId, kind, timezone, date } = fields;
  const title = fields.title.trim();
  const notes = fields.notes.trim();
  const location = fields.location.trim();
  if (existingId === undefined && !isEventRequestId(requestId)) {
    return { error: "The save request is invalid. Try saving again." };
  }
  if (!title || title.length > titleLimit || notes.length > notesLimit || location.length > locationLimit) {
    return { error: "Enter a title and keep the event details within the field limits." };
  }

  if ([title, notes, location].some((value) => value.includes("\0"))) {
    return { error: "Remove null characters from the event details." };
  }

  const details = { id: existingId ?? requestId, title, notes, location };
  if (kind === "all-day") {
    if (isCalendarDate(date)) {
      const end = nextCalendarDate(date);
      if (isCalendarDate(end)) {
        return { event: { ...details, kind, startsAt: date, endsAt: end, timezone: null }, calendarDate: date };
      }
    }
    return { error: "Choose a valid date for the all-day event." };
  }
  if (kind !== "timed" || !householdTimezones.includes(timezone)) return { error: "Choose a valid event type and timezone." };

  const { startsAt, endsAt } = timedEventRange(fields.startsAt, fields.endsAt, timezone);
  if (!startsAt || !endsAt || !isCalendarDate(startsAt.slice(0, 10)) || !isCalendarDate(endsAt.slice(0, 10))) {
    return { error: "Choose a valid start and end in the selected timezone." };
  }
  if (Date.parse(endsAt) <= Date.parse(startsAt)) return { error: "The end must be after the start." };
  const householdDate = calendarDateFormat(householdTimezone);
  const calendarDate = householdDate.format(new Date(startsAt));
  const lastDate = householdDate.format(new Date(Date.parse(endsAt) - 1));
  if (!isCalendarDate(calendarDate) || !isCalendarDate(lastDate)) {
    return { error: "Choose a time within the household calendar's date range." };
  }
  return { event: { ...details, kind, startsAt, endsAt, timezone }, calendarDate };
}

function eventDetails(event: NativeEvent, householdTimezone: string) {
  const date = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });
  const time = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium", timeStyle: "short", timeZone: householdTimezone,
  });
  const when = event.kind === "all-day"
    ? `${date.format(new Date(event.startsAt))} · All day`
    : `${time.formatRange(new Date(event.startsAt), new Date(event.endsAt))} (${householdTimezone})`;
  return `<p>Native calendar</p>
    <p>${escapeHtml(when)}</p>
    ${event.location ? `<p>Location: ${escapeHtml(event.location)}</p>` : ""}
    ${event.notes ? `<p style="white-space:pre-wrap">${escapeHtml(event.notes)}</p>` : ""}`;
}

export function wallEventDetailsPage(event: SavedNativeEvent, householdTimezone: string, month: string, canEdit: boolean) {
  const edit = wallEventUrl(wallEventEditPath, event.id, month);
  return adminPage(escapeHtml(event.title), `
    <div data-event-details data-event="${escapeHtml(event.id)}" data-revision="${escapeHtml(event.revision)}"
      data-month="${month}" data-can-edit="${canEdit}">
      ${eventDetails(event, householdTimezone)}
      ${canEdit ? `<p><a href="${escapeHtml(edit)}">Edit</a></p>` : ""}
      <a href="${wallCalendarPath}?month=${month}">Return to calendar</a>
    </div>`, wallScriptPath);
}

export function savedEventFields(event: NativeEvent, householdTimezone: string): EventFields {
  const { title, location, notes, kind } = event;
  const timezone = event.timezone && householdTimezones.includes(event.timezone) ? event.timezone : householdTimezone;
  if (kind === "all-day") {
    return {
      requestId: "", kind, title, location, notes, timezone, date: event.startsAt,
      startsAt: `${event.startsAt}T09:00`, endsAt: `${event.startsAt}T10:00`,
    };
  }
  const startsAt = eventLocalTime(event.startsAt, timezone);
  return {
    requestId: "", kind, title, location, notes, timezone, date: startsAt.slice(0, 10),
    startsAt, endsAt: eventLocalTime(event.endsAt, timezone),
  };
}

interface EventEditorOptions {
  error?: string;
  editing?: { event: SavedNativeEvent; householdTimezone: string; showCurrent?: boolean };
}

export function eventEditorPage(fields: EventFields, month: string, { error, editing }: EventEditorOptions = {}) {
  const allDay = fields.kind === "all-day";
  const back = editing ? wallEventUrl(wallEventDetailsPath, editing.event.id, month) : `${wallCalendarPath}?month=${month}`;
  const action = editing ? wallEventUrl(wallEventEditPath, editing.event.id, month) : wallEventsPath;
  return adminPage(editing ? "Edit event" : "Add event", `
    <p>Native calendar</p>
    ${errorMessage(error)}
    ${editing?.showCurrent ? `<div>
      <h2>Current event</h2>
      <p><strong>${escapeHtml(editing.event.title)}</strong></p>
      ${eventDetails(editing.event, editing.householdTimezone)}
    </div>` : ""}
    <p data-editor-disconnected role="status" hidden><span>Calendar connection lost. Saving is unavailable.</span>
      <a href="${wallCalendarPath}?month=${month}" target="_blank" rel="noopener">View calendar in another tab</a>
    </p>
    <noscript><style>form[data-event-mutation][hidden]{display:grid}</style></noscript>
    <form method="post" action="${escapeHtml(action)}" data-event-editor data-event-mutation="Saving" hidden>
      ${editing ? `<input type="hidden" name="revision" value="${escapeHtml(editing.event.revision)}">
      <input type="hidden" name="event" value="${escapeHtml(editing.event.id)}">`
        : `<input type="hidden" name="requestId" value="${escapeHtml(fields.requestId)}">`}
      <input type="hidden" name="month" value="${month}">
      <label>Title<input name="title" required maxlength="${titleLimit}" value="${escapeHtml(fields.title)}"></label>
      <label>Event type<select name="kind">
        <option value="timed">Timed</option>
        <option value="all-day"${allDay ? " selected" : ""}>All day</option>
      </select></label>
      <fieldset data-event-kind="timed"${allDay ? " hidden disabled" : ""}>
        <legend>Event time</legend>
        <label>Start<input type="datetime-local" name="startsAt" required value="${escapeHtml(fields.startsAt)}"></label>
        <label>End<input type="datetime-local" name="endsAt" required value="${escapeHtml(fields.endsAt)}"></label>
        <label>Event timezone<select name="timezone" required>
          ${householdTimezones.map((timezone) =>
            `<option${timezone === fields.timezone ? " selected" : ""}>${escapeHtml(timezone)}</option>`).join("")}
        </select></label>
      </fieldset>
      <fieldset data-event-kind="all-day"${allDay ? "" : " hidden disabled"}>
        <legend>Event date</legend>
        <label>Date<input type="date" name="date" required value="${escapeHtml(fields.date)}"></label>
      </fieldset>
      <label>Location<input name="location" maxlength="${locationLimit}" value="${escapeHtml(fields.location)}"></label>
      <label>Notes<textarea name="notes" rows="3" maxlength="${notesLimit}">\n${escapeHtml(fields.notes)}</textarea></label>
      <button type="submit">Save event</button>
      <a class="cancel" href="${escapeHtml(back)}">Cancel</a>
    </form>`, wallScriptPath);
}
