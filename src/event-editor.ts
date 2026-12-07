import { adminPage, errorMessage, escapeHtml } from "./admin-view.ts";
import {
  wallCalendarUrl, wallEventDeletePath, wallEventDetailsPath, wallEventEditPath, wallEventsPath, wallEventUrl, wallScriptPath,
} from "./browser/wall-addresses.ts";
import { wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import { calendarDateFormat, eventLocalDateTime, isCalendarDate, nextCalendarDate, timedEventRange } from "./calendar-date.ts";
import { householdTimezones } from "./household.ts";
import { supportsEventEditing, type NativeEvent, type SavedNativeEvent } from "./native-calendar.ts";

const titleLimit = 120;
const locationLimit = 160;
const notesLimit = 500;

export function isEventRequestId(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function readEventFields(form: URLSearchParams, householdTimezone: string) {
  return {
    requestId: form.get("requestId") ?? "",
    kind: form.get(wallFormFields.kind) ?? "",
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

function runtimeSupportsTimezone(timeZone: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

// An event keeps the timezone it was saved with, even one the household timezone list does not offer.
function eventTimezones(savedTimezone?: string | null) {
  return savedTimezone && !householdTimezones.includes(savedTimezone) && runtimeSupportsTimezone(savedTimezone)
    ? [savedTimezone, ...householdTimezones]
    : householdTimezones;
}

// Editing passes the saved event, which keeps its id and may keep a timezone the household list does not offer.
export function validateEvent(
  fields: EventFields, householdTimezone: string, saved?: Pick<NativeEvent, "id" | "timezone">,
): { event: NativeEvent; calendarDate: string } | { error: string } {
  const { requestId, kind, timezone, date } = fields;
  const title = fields.title.trim();
  const notes = fields.notes.trim();
  const location = fields.location.trim();
  if (!saved && !isEventRequestId(requestId)) {
    return { error: "The save request is invalid. Try saving again." };
  }
  if (!title || title.length > titleLimit || notes.length > notesLimit || location.length > locationLimit) {
    return { error: "Enter a title and keep the event details within the field limits." };
  }

  if ([title, notes, location].some((value) => value.includes("\0"))) {
    return { error: "Remove null characters from the event details." };
  }

  const details = { id: saved?.id ?? requestId, title, notes, location };
  if (kind === "all-day") {
    if (isCalendarDate(date)) {
      const end = nextCalendarDate(date);
      if (isCalendarDate(end)) {
        return { event: { ...details, kind, startsAt: date, endsAt: end, timezone: null }, calendarDate: date };
      }
    }
    return { error: "Choose a valid date for the all-day event." };
  }
  if (kind !== "timed" || !eventTimezones(saved?.timezone).includes(timezone)) return { error: "Choose a valid event type and timezone." };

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

// A saved event as a wall display sees it: in the household timezone, reached from one calendar month.
export interface EventView {
  event: SavedNativeEvent;
  householdTimezone: string;
  month: string;
}

function eventDetails({ event, householdTimezone }: EventView) {
  const date = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });
  const time = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium", timeStyle: "short", timeZone: householdTimezone,
  });
  const endDate = new Date(Date.parse(event.endsAt) - 1);
  const when = event.kind === "all-day"
    ? `${date.formatRange(new Date(event.startsAt), endDate)} · All day`
    : `${time.formatRange(new Date(event.startsAt), new Date(event.endsAt))} (${householdTimezone})`;
  return `<p>Native calendar</p>
    <p>${escapeHtml(when)}</p>
    ${event.kind === "timed" ? `<p>Event timezone: ${escapeHtml(event.timezone ?? householdTimezone)}</p>` : ""}
    ${event.location ? `<p>Location: ${escapeHtml(event.location)}</p>` : ""}
    ${event.notes ? `<p style="white-space:pre-wrap">${escapeHtml(event.notes)}</p>` : ""}`;
}

export function wallEventDetailsPage(view: EventView, canEdit: boolean) {
  const { event, month } = view;
  const edit = wallEventUrl(wallEventEditPath, event.id, month);
  const deletion = wallEventUrl(wallEventDeletePath, event.id, month);
  return adminPage(escapeHtml(event.title), `
    <div ${wallHooks.eventDetails} ${wallHooks.detailsEvent}="${escapeHtml(event.id)}" ${wallHooks.detailsRevision}="${escapeHtml(event.revision)}"
      ${wallHooks.detailsMonth}="${month}" ${wallHooks.detailsCanEdit}="${canEdit}">
      ${eventDetails(view)}
      ${canEdit ? `<p class="event-actions">${supportsEventEditing(event) ? `<a href="${escapeHtml(edit)}">Edit</a>` : ""}
        <a href="${escapeHtml(deletion)}">Delete</a></p>` : ""}
      <p class="event-actions"><a href="${wallCalendarUrl(month)}">Return to calendar</a></p>
    </div>`, wallScriptPath);
}

function mutationStatus(month: string) {
  const calendar = wallCalendarUrl(month);
  return `<p ${wallHooks.mutationStatus} role="status" hidden><span></span>
      <a href="${calendar}" ${wallHooks.returnToCalendar} hidden>Return to the calendar</a>
      <a href="${calendar}" target="_blank" rel="noopener">View calendar in another tab</a>
    </p>
    <noscript><style>form[${wallHooks.eventMutation}][hidden]{display:grid}</style></noscript>`;
}

function mutationFields(month: string, event?: SavedNativeEvent) {
  return `<input type="hidden" name="${wallFormFields.month}" value="${month}">
    ${event ? `<input type="hidden" name="${wallFormFields.revision}" value="${escapeHtml(event.revision)}">
    <input type="hidden" name="${wallFormFields.event}" value="${escapeHtml(event.id)}">` : ""}`;
}

function mutationError(error?: string) {
  return `<p class="error" role="alert" ${wallHooks.mutationError}${error ? "" : " hidden"}>${escapeHtml(error ?? "")}</p>`;
}

export function wallEventDeletionPage(view: EventView, { stale = false } = {}) {
  const { event, month } = view;
  const back = wallEventUrl(wallEventDetailsPath, event.id, month);
  const action = wallEventUrl(wallEventDeletePath, event.id, month);
  return adminPage("Delete event", `
    ${mutationError(stale ? "Another wall display changed this event. Review the current event before confirming deletion." : undefined)}
    <div ${wallHooks.reviewedEvent}>
      <h2>${escapeHtml(event.title)}</h2>
      ${eventDetails(view)}
      <p>This removes only this event.</p>
    </div>
    ${mutationStatus(month)}
    <form method="post" action="${escapeHtml(action)}" ${wallHooks.eventMutation}="Deleting" hidden>
      ${mutationFields(month, event)}
      <button class="delete-event" type="submit">Delete event</button>
      <a class="cancel" href="${escapeHtml(back)}">Cancel</a>
    </form>`, wallScriptPath);
}

export function savedEventFields(event: NativeEvent, householdTimezone: string): EventFields {
  const { title, location, notes, kind } = event;
  const timezone = event.timezone && eventTimezones(event.timezone).includes(event.timezone) ? event.timezone : householdTimezone;
  if (kind === "all-day") {
    return {
      requestId: "", kind, title, location, notes, timezone, date: event.startsAt,
      startsAt: `${event.startsAt}T09:00`, endsAt: `${event.startsAt}T10:00`,
    };
  }
  const startsAt = eventLocalDateTime(event.startsAt, timezone);
  return {
    requestId: "", kind, title, location, notes, timezone, date: startsAt.slice(0, 10),
    startsAt, endsAt: eventLocalDateTime(event.endsAt, timezone),
  };
}

interface EventEditorOptions {
  error?: string;
  showCurrent?: boolean;
}

export function newEventPage(fields: EventFields, month: string, error?: string) {
  return eventEditorPage(fields, month, { error });
}

export function editEventPage(fields: EventFields, editing: EventView, options: EventEditorOptions = {}) {
  return eventEditorPage(fields, editing.month, { ...options, editing });
}

/**
 * The empty first option of the event timezone select when the draft's timezone is not offered, and nothing otherwise.
 * Selecting nothing would let the browser send the first listed timezone unasked, so the option makes the required
 * select wait for a choice. On the edit form the draft can hold a timezone the event has lost since the form was
 * opened, and the option says so. The add form has no event that ever offered the timezone, and an empty value names
 * none, so there the option only asks.
 */
function timezoneChoiceOption(drafted: string, offered: string[], editing: boolean) {
  if (offered.includes(drafted)) return "";
  const asks = editing && drafted
    ? `Choose a timezone: ${drafted} is no longer available for this event`
    : "Choose a timezone";
  return `<option value="" selected>${escapeHtml(asks)}</option>
          `;
}

function eventEditorPage(
  fields: EventFields, month: string, { error, showCurrent, editing }: EventEditorOptions & { editing?: EventView },
) {
  const allDay = fields.kind === "all-day";
  const back = editing ? wallEventUrl(wallEventDetailsPath, editing.event.id, month) : wallCalendarUrl(month);
  const action = editing ? wallEventUrl(wallEventEditPath, editing.event.id, month) : wallEventsPath;
  const timezones = eventTimezones(editing?.event.timezone);
  return adminPage(editing ? "Edit event" : "Add event", `
    <p>Native calendar</p>
    ${editing ? mutationError(error) : errorMessage(error)}
    ${editing ? `<div ${wallHooks.reviewedEvent}${showCurrent ? "" : " hidden"}>
      ${showCurrent ? `<h2>Current event</h2>
        <p><strong>${escapeHtml(editing.event.title)}</strong></p>
        ${eventDetails(editing)}` : ""}
    </div>` : ""}
    ${mutationStatus(month)}
    <form method="post" action="${escapeHtml(action)}" ${wallHooks.eventEditor} ${wallHooks.eventMutation}="Saving" hidden>
      ${mutationFields(month, editing?.event)}
      ${editing ? "" : `<input type="hidden" name="requestId" value="${escapeHtml(fields.requestId)}">`}
      <div class="event-fields"${editing ? ` ${wallHooks.eventDraft}` : ""}>
      <label>Title<input name="title" required maxlength="${titleLimit}" value="${escapeHtml(fields.title)}"></label>
      <label>Event type<select name="${wallFormFields.kind}">
        <option value="timed">Timed</option>
        <option value="all-day"${allDay ? " selected" : ""}>All day</option>
      </select></label>
      <fieldset ${wallHooks.eventKind}="timed"${allDay ? " hidden disabled" : ""}>
        <legend>Event time</legend>
        <label>Start<input type="datetime-local" name="startsAt" required value="${escapeHtml(fields.startsAt)}"></label>
        <label>End<input type="datetime-local" name="endsAt" required value="${escapeHtml(fields.endsAt)}"></label>
        <label>Event timezone<select name="timezone" required>
          ${timezoneChoiceOption(fields.timezone, timezones, editing !== undefined)}${timezones.map((timezone) =>
            `<option${timezone === fields.timezone ? " selected" : ""}>${escapeHtml(timezone)}</option>`).join("")}
        </select></label>
      </fieldset>
      <fieldset ${wallHooks.eventKind}="all-day"${allDay ? "" : " hidden disabled"}>
        <legend>Event date</legend>
        <label>Date<input type="date" name="date" required value="${escapeHtml(fields.date)}"></label>
      </fieldset>
      <label>Location<input name="location" maxlength="${locationLimit}" value="${escapeHtml(fields.location)}"></label>
      <label>Notes<textarea name="notes" rows="3" maxlength="${notesLimit}">\n${escapeHtml(fields.notes)}</textarea></label>
      </div>
      <button type="submit">Save event</button>
      <a class="cancel" href="${escapeHtml(back)}">Cancel</a>
    </form>`, wallScriptPath);
}
