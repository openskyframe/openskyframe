import { adminPage, errorMessage, escapeHtml } from "./admin-view.ts";
import { calendarDateFormat, isCalendarDate, nextCalendarDate, timedEventRange } from "./calendar-date.ts";
import { householdTimezones } from "./household.ts";
import type { NativeEvent } from "./native-calendar.ts";
import { wallCalendarPath, wallEventsPath, wallScriptPath } from "./wall-view.ts";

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
  fields: EventFields, householdTimezone: string,
): { event: NativeEvent; calendarDate: string } | { error: string } {
  const { requestId, kind, timezone, date } = fields;
  const title = fields.title.trim();
  const notes = fields.notes.trim();
  const location = fields.location.trim();
  if (!isEventRequestId(requestId)) return { error: "The save request is invalid. Try saving again." };
  if (!title || title.length > titleLimit || notes.length > notesLimit || location.length > locationLimit) {
    return { error: "Enter a title and keep the event details within the field limits." };
  }

  if ([title, notes, location].some((value) => value.includes("\0"))) {
    return { error: "Remove null characters from the event details." };
  }

  const details = { id: requestId, title, notes, location };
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

export function eventEditorPage(fields: EventFields, month: string, error?: string) {
  const allDay = fields.kind === "all-day";
  return adminPage("Add event", `
    <p>Native calendar</p>
    ${errorMessage(error)}
    <p data-editor-disconnected role="status" hidden><span>Calendar connection lost. Saving is unavailable.</span>
      <a href="${wallCalendarPath}?month=${month}" target="_blank" rel="noopener">View calendar in another tab</a>
    </p>
    <noscript><style>form[data-event-editor][hidden]{display:grid}</style></noscript>
    <form method="post" action="${wallEventsPath}" data-event-editor hidden>
      <input type="hidden" name="requestId" value="${escapeHtml(fields.requestId)}">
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
      <a class="cancel" href="${wallCalendarPath}?month=${month}">Cancel</a>
    </form>`, wallScriptPath);
}
