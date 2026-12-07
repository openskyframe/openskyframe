import { adminPage, errorMessage, escapeHtml } from "./admin-view.ts";
import {
  wallCalendarUrl, wallEventDeletePath, wallEventDetailsPath, wallEventEditPath, wallEventsPath, wallEventUrl, wallScriptPath,
} from "./browser/wall-addresses.ts";
import { wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import { monthsWithoutOccurrenceMessage } from "./browser/recurrence-fields.ts";
import {
  eventTimingFields, eventTimingFromFields, eventTimingText, largestCount, recurrenceRuleText, supportsEventEditing, weekdayNames,
  type RecurrenceFields,
} from "./event-timing.ts";
import { householdTimezones } from "./household.ts";
import type { NativeEvent, SavedNativeEvent } from "./native-calendar.ts";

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
    date: form.get(wallFormFields.date) ?? "",
    startsAt: form.get(wallFormFields.startsAt) ?? "",
    endsAt: form.get("endsAt") ?? "",
    // What the add form's recurrence controls hold. A form without them holds an event that does not repeat.
    recurrence: {
      repeats: form.get(wallFormFields.repeats) ?? "none",
      weekdays: form.getAll(wallFormFields.weekdays),
      ends: form.get(wallFormFields.ends) ?? "never",
      endDate: form.get(wallFormFields.endDate) ?? "",
      count: form.get(wallFormFields.count) ?? "",
    } satisfies RecurrenceFields,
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

  // Only a timed event has an event timezone, so an all-day event's is not looked at.
  const offered = kind === "all-day" || eventTimezones(saved?.timezone).includes(timezone);
  if ((kind !== "all-day" && kind !== "timed") || !offered) return { error: "Choose a valid event type and timezone." };

  // Only the add form makes a series. An edit of a single event leaves it one, whatever its form posts.
  const { startsAt, endsAt } = fields;
  const recurrence = saved ? undefined : fields.recurrence;
  const stored = eventTimingFromFields({ kind, date, startsAt, endsAt, timezone, recurrence }, householdTimezone);
  if ("error" in stored) return stored;
  return { event: { id: saved?.id ?? requestId, title, notes, location, ...stored.timing }, calendarDate: stored.firstDate };
}

// A saved event as a wall display sees it: in the household timezone, reached from one calendar month.
export interface EventView {
  event: SavedNativeEvent;
  householdTimezone: string;
  month: string;
  /** For a series, the occurrence the wall display asked about: the date that identifies it, and its own start and end. */
  occurrence?: { date: string; startsAt: string; endsAt: string };
}

function eventDetails({ event, householdTimezone, occurrence }: EventView) {
  // An occurrence is shown with its own date and time, and with the recurrence rule of its series in words.
  const { startsAt, endsAt } = occurrence ?? event;
  const rule = occurrence ? recurrenceRuleText(event, householdTimezone) : undefined;
  return `<p>Native calendar</p>
    <p>${escapeHtml(eventTimingText({ kind: event.kind, startsAt, endsAt }, householdTimezone))}</p>${rule ? `
    <p>${escapeHtml(rule)}</p>` : ""}
    ${event.kind === "timed" ? `<p>Event timezone: ${escapeHtml(event.timezone ?? householdTimezone)}</p>` : ""}
    ${event.location ? `<p>Location: ${escapeHtml(event.location)}</p>` : ""}
    ${event.notes ? `<p style="white-space:pre-wrap">${escapeHtml(event.notes)}</p>` : ""}`;
}

export function wallEventDetailsPage(view: EventView, canEdit: boolean) {
  const { event, month, occurrence } = view;
  const edit = wallEventUrl(wallEventEditPath, event.id, month);
  const deletion = wallEventUrl(wallEventDeletePath, event.id, month);
  // An occurrence of a series cannot be changed or cancelled yet, so its details offer neither action.
  const offersChanges = canEdit && !occurrence;
  return adminPage(escapeHtml(event.title), `
    <div ${wallHooks.eventDetails} ${wallHooks.detailsEvent}="${escapeHtml(event.id)}" ${wallHooks.detailsRevision}="${escapeHtml(event.revision)}"
      ${wallHooks.detailsMonth}="${month}" ${wallHooks.detailsCanEdit}="${canEdit}"${
        occurrence ? ` ${wallHooks.detailsOccurrence}="${escapeHtml(occurrence.date)}"` : ""}>
      ${eventDetails(view)}
      ${offersChanges ? `<p class="event-actions">${supportsEventEditing(event) ? `<a href="${escapeHtml(edit)}">Edit</a>` : ""}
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
  const recurrence = { repeats: "none", weekdays: [], ends: "never", endDate: "", count: "" };
  return { requestId: "", kind, title, location, notes, timezone, ...eventTimingFields(event, timezone), recurrence };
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

// A recurrence control is a frequent control on a touch screen, so it is 48 px high where the page's fields are 44 px.
const touchSized = 'style="min-height:48px"';
// A field that the form's script hides is wrapped: the page's styles lay a label out as a grid, hidden or not.
const belowField = 'style="margin-top:10px"';

function choices(offered: Record<string, string>, chosen: string) {
  return Object.entries(offered).map(([value, label]) =>
    `<option value="${value}"${value === chosen ? " selected" : ""}>${label}</option>`).join("\n        ");
}

/**
 * The recurrence controls of the add form. Every control is shown as the server sends the form, so that it can be
 * filled in without JavaScript: the server reads only the ones that the chosen Repeats and Ends ask for. The
 * form's script hides the others. For the same reason no control here is one the browser can refuse to send: a
 * number left in a field that the chosen Ends does not ask for must not stop the form. The server says what is
 * wrong with a field it does read.
 */
function recurrenceControls({ kind, date, startsAt, recurrence }: EventFields) {
  const { repeats, weekdays, ends, endDate, count } = recurrence;
  const message = monthsWithoutOccurrenceMessage(repeats, kind === "all-day" ? date : startsAt.slice(0, 10));
  return `<label>Repeats<select name="${wallFormFields.repeats}" ${touchSized}>
        ${choices({ none: "Does not repeat", daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Yearly" }, repeats)}
      </select></label>
      <p class="help" role="status" ${wallHooks.monthsWithoutOccurrence}${message ? "" : " hidden"}>${message}</p>
      <noscript><p class="help">A monthly series on the 29th, 30th or 31st does not occur in a month without that date. A yearly series on February 29 occurs only in leap years.</p></noscript>
      <fieldset ${wallHooks.recurrenceWeekdays}>
        <legend>Weekdays, for a weekly series</legend>
        ${weekdayNames.map((weekday) => `<label class="checkbox" ${touchSized}><input type="checkbox" name="${wallFormFields.weekdays}" value="${weekday}"${
          weekdays.includes(weekday) ? " checked" : ""}>${weekday[0].toUpperCase()}${weekday.slice(1)}</label>`).join("\n        ")}
        <div class="help">The start date's weekday is always included.</div>
      </fieldset>
      <fieldset ${wallHooks.recurrenceEnd}>
        <legend>End of the series</legend>
        <label>Ends<select name="${wallFormFields.ends}" ${touchSized}>
        ${choices({ never: "Never", "on-date": "On a date", "after-count": "After a number of occurrences" }, ends)}
        </select></label>
        <div ${wallHooks.recurrenceEnd}="on-date" ${belowField}><label>End date<input type="date" name="${wallFormFields.endDate}" ${touchSized} value="${escapeHtml(endDate)}"></label></div>
        <div ${wallHooks.recurrenceEnd}="after-count" ${belowField}><label>Number of occurrences<input name="${wallFormFields.count}" inputmode="numeric" autocomplete="off" aria-describedby="count-help" ${touchSized} value="${escapeHtml(count)}"></label>
          <div id="count-help" class="help">From 1 to ${largestCount}.</div></div>
      </fieldset>`;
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
        <label>Start<input type="datetime-local" name="${wallFormFields.startsAt}" required value="${escapeHtml(fields.startsAt)}"></label>
        <label>End<input type="datetime-local" name="endsAt" required value="${escapeHtml(fields.endsAt)}"></label>
        <label>Event timezone<select name="timezone" required>
          ${timezoneChoiceOption(fields.timezone, timezones, editing !== undefined)}${timezones.map((timezone) =>
            `<option${timezone === fields.timezone ? " selected" : ""}>${escapeHtml(timezone)}</option>`).join("")}
        </select></label>
      </fieldset>
      <fieldset ${wallHooks.eventKind}="all-day"${allDay ? "" : " hidden disabled"}>
        <legend>Event date</legend>
        <label>Date<input type="date" name="${wallFormFields.date}" required value="${escapeHtml(fields.date)}"></label>
      </fieldset>${editing ? "" : `
      ${recurrenceControls(fields)}`}
      <label>Location<input name="location" maxlength="${locationLimit}" value="${escapeHtml(fields.location)}"></label>
      <label>Notes<textarea name="notes" rows="3" maxlength="${notesLimit}">\n${escapeHtml(fields.notes)}</textarea></label>
      </div>
      <button type="submit">Save event</button>
      <a class="cancel" href="${escapeHtml(back)}">Cancel</a>
    </form>`, wallScriptPath);
}
