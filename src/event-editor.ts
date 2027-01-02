import { administratorPasswordField, errorMessage, escapeHtml, pageErrorId, type PageError } from "./admin-view.ts";
import {
  calendarViewUrl, changeScopes, returnViewParameters, wallEventDeletePath, wallEventDetailsPath, wallEventEditPath, wallEventsPath,
  wallEventUrl, type CalendarViewAddress,
} from "./browser/wall-addresses.ts";
import { seriesFormFields, wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import { monthsWithoutOccurrenceMessage } from "./browser/recurrence-fields.ts";
import {
  eventTimingFields, eventTimingFromFields, eventTimingText, largestCount, noSuchStartOrEnd, recurrenceRuleText,
  weekdayNames, type OccurrenceTiming, type RecurrenceFields, type UnmatchedReason,
} from "./event-timing.ts";
import { eventPanelPage } from "./event-panel.ts";
import { householdTimezones } from "./household.ts";
import { calendarViewShowing } from "./calendar-view.ts";
import { profilesNamed, type HouseholdProfile } from "./household-profiles.ts";
import { revealedWithoutScripts } from "./page-shell.ts";
import { formFallbackScript } from "./wall-view.ts";
import { notesLimit, titleLimit } from "./text-limits.ts";
import { profileLabel, profileLabels } from "./profiles-view.ts";
import {
  shownVersion, type NativeEvent, type NativeRecurrenceException, type OccurrenceReplacement, type SavedNativeEvent,
} from "./native-calendar.ts";

const locationLimit = 160;

/** The form field of the profile checkboxes, posted once for each profile ticked with the profile's identity. Only the server reads it. */
const profilesField = "profiles";

/**
 * Whether a value is a request identifier as a form that creates something is rendered with: a random UUID. The
 * calendar's add form and the lists' create and add forms carry one, so that a second post of the same form stores
 * nothing more.
 */
export function isRequestId(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

/** What the recurrence controls hold for an event that does not repeat, and what a form without them holds. */
function doesNotRepeat(): RecurrenceFields {
  return { repeats: "none", weekdays: [], ends: "never", endDate: "", count: "" };
}

/**
 * What a form without recurrence controls posted: the edit form of a single event, and the occurrence form. Such a
 * form holds an event that does not repeat, and whatever recurrence fields a post to it carries are not read at
 * all: only the add form and the series form are read with them (`readRepeatingEventFields`).
 */
export function readEventFields(form: URLSearchParams, householdTimezone: string) {
  const date = form.get(wallFormFields.date) ?? "";
  return {
    requestId: form.get("requestId") ?? "",
    kind: form.get(wallFormFields.kind) ?? "",
    title: form.get("title") ?? "",
    location: form.get("location") ?? "",
    notes: form.get("notes") ?? "",
    timezone: form.get("timezone") ?? householdTimezone,
    date,
    // A post without a last day holds an all-day event on one day: its last day is its first.
    lastDate: form.get(wallFormFields.lastDate) ?? date,
    startsAt: form.get(wallFormFields.startsAt) ?? "",
    endsAt: form.get(wallFormFields.endsAt) ?? "",
    /** The identities of the profiles ticked, as they were posted: one may be of a profile the household no longer has. */
    profiles: form.getAll(profilesField),
    recurrence: doesNotRepeat(),
  };
}

type EventFields = ReturnType<typeof readEventFields>;

/** What the add form or the series form posted, with what its recurrence controls hold. */
export function readRepeatingEventFields(form: URLSearchParams, householdTimezone: string): EventFields {
  return {
    ...readEventFields(form, householdTimezone),
    recurrence: {
      repeats: form.get(wallFormFields.repeats) ?? "none",
      weekdays: form.getAll(wallFormFields.weekdays),
      ends: form.get(wallFormFields.ends) ?? "never",
      endDate: form.get(wallFormFields.endDate) ?? "",
      count: form.get(wallFormFields.count) ?? "",
    },
  };
}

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

/**
 * The form a post came from, which decides how it is read:
 * - the add form makes an event with the id its request carries, and a series when its recurrence controls say so;
 * - the edit form of a single event leaves it a single event, whatever its form posts: its recurrence fields are
 *   not read from the post (`readEventFields`), and are not looked at here either;
 * - the occurrence form has no timezone control, and its event type and event timezone are its series';
 * - the series form has the recurrence controls: it makes a single event a series, changes a series' rule or removes it.
 */
type EventForm =
  | { form: "add" }
  | {
    form: "edit" | "occurrence" | "series";
    /** The saved event, which keeps its id and may keep a timezone the household list does not offer. */
    saved: Pick<NativeEvent, "id" | "timezone">;
    /** The start and end the form was filled from, which the event timing module reads it with. */
    filledFrom?: OccurrenceTiming;
  };

/** Why a form is refused, and the field the refusal is about when the form points to it. */
interface FormRefusal {
  error: PageError<typeof profilesField>;
}

/**
 * What a form that names a profile the household does not have is told. The form that a wall display's script sends
 * stays on the page with the removed profile's tick on it, so the message says which profiles there are.
 */
export function removedProfileRefusal(profiles: readonly HouseholdProfile[]): FormRefusal {
  const now = profiles.length ? `The profiles are now: ${profiles.map(({ name }) => name).join(", ")}.` : "It has no profiles now.";
  return {
    error: {
      message: `A profile ticked on this form was removed from the household, so nothing was saved. ${now} Check who the event is for, and save again.`,
      field: profilesField,
    },
  };
}

export function validateEvent(
  fields: EventFields, householdTimezone: string, posted: EventForm, householdProfiles: readonly HouseholdProfile[],
): { event: NativeEvent; calendarDate: string } | FormRefusal {
  const { requestId, kind, timezone, date } = fields;
  const saved = posted.form === "add" ? undefined : posted.saved;
  const title = fields.title.trim();
  const notes = fields.notes.trim();
  const location = fields.location.trim();
  if (!saved && !isRequestId(requestId)) {
    return { error: { message: "The save request is invalid. Try saving again." } };
  }
  // Every form says who the event, the series or the occurrence is for. Said before anything else that is wrong with
  // the draft: the form shown with a refusal has no box for a profile that was removed, so a tick it lost would
  // otherwise go unsaid.
  const profiles = profilesNamed(householdProfiles, fields.profiles).map(({ id }) => id);
  if (fields.profiles.some((id) => !profiles.includes(id))) return removedProfileRefusal(householdProfiles);
  if (!title || title.length > titleLimit || notes.length > notesLimit || location.length > locationLimit) {
    return { error: { message: "Enter a title and keep the event details within the field limits." } };
  }

  if ([title, notes, location].some((value) => value.includes("\0"))) {
    return { error: { message: "Remove null characters from the event details." } };
  }

  // Only a timed event has an event timezone, so an all-day event's is not looked at.
  const offered = kind === "all-day" || eventTimezones(saved?.timezone).includes(timezone);
  if ((kind !== "all-day" && kind !== "timed") || !offered) return { error: { message: "Choose a valid event type and timezone." } };

  const { startsAt, endsAt } = fields;
  const recurrence = posted.form === "add" || posted.form === "series" ? fields.recurrence : undefined;
  const filledFrom = posted.form === "add" ? undefined : posted.filledFrom;
  // The occurrence form has one date: a changed occurrence of an all-day series is on one day (ADR-0012), whatever
  // last day a post to it carries. Every other form has a first day and a last day.
  const lastDate = posted.form === "occurrence" ? undefined : fields.lastDate;
  const stored = eventTimingFromFields({ kind, date, lastDate, startsAt, endsAt, timezone, recurrence }, householdTimezone, filledFrom);
  if ("error" in stored) {
    // The occurrence form selects no timezone: its times are in its series' event timezone, which it names.
    return posted.form === "occurrence" && stored.error === noSuchStartOrEnd
      ? { error: { message: `Choose a valid start and end in the series' event timezone, ${timezone}.` } }
      : { error: { message: stored.error } };
  }
  return {
    event: { id: saved?.id ?? requestId, title, notes, location, ...stored.timing, ...(profiles.length ? { profiles } : {}) },
    calendarDate: stored.firstDate,
  };
}

// A saved event as a wall display sees it: in the household timezone, reached from a calendar view, its return view.
export interface EventView {
  event: SavedNativeEvent;
  householdTimezone: string;
  returnView: CalendarViewAddress;
  /** Every profile of the household, in its order. */
  profiles: readonly HouseholdProfile[];
  /**
   * For a series, the occurrence the wall display asked about: the date that identifies it, its own start and end,
   * and for a changed occurrence the replacement they were taken from.
   */
  occurrence?: { date: string; startsAt: string; endsAt: string; replacement?: OccurrenceReplacement };
}

/** A view of one occurrence of a series. */
export type OccurrenceView = EventView & { occurrence: NonNullable<EventView["occurrence"]> };

/**
 * A view of an entire series, or of a single event that is to repeat. Of the occurrence its page was reached from
 * it holds the date, which is in the page's address, and whether the series has that occurrence now: the series is
 * shown and changed whatever has become of that occurrence since, and Cancel leads back to it only while it occurs.
 */
export type SeriesView = Omit<EventView, "occurrence"> & { occurrence?: { date: string; occurs: boolean } };

/** The title, notes, location and profiles that are shown: a changed occurrence's own, and otherwise its event's. */
function shownDetails({ event, occurrence }: EventView) {
  return shownVersion(event, occurrence?.replacement);
}

function eventDetails(view: EventView) {
  const { event, householdTimezone, occurrence } = view;
  // An occurrence is shown with its own date and time, and with the recurrence rule of its series in words.
  const { startsAt, endsAt } = occurrence ?? event;
  const rule = occurrence ? recurrenceRuleText(event, householdTimezone) : undefined;
  const { location, notes } = shownDetails(view);
  const labels = profileLabels(profilesNamed(view.profiles, shownDetails(view).profiles));
  return `<p>Native calendar</p>
    <p>${escapeHtml(eventTimingText({ kind: event.kind, startsAt, endsAt }, householdTimezone))}</p>${rule ? `
    <p>${escapeHtml(rule)}</p>` : ""}${occurrence?.replacement ? `
    <p>This occurrence was changed and differs from the series.</p>` : ""}${labels && `
    ${labels}`}
    ${event.kind === "timed" ? `<p>Event timezone: ${escapeHtml(event.timezone ?? householdTimezone)}</p>` : ""}
    ${location ? `<p>Location: ${escapeHtml(location)}</p>` : ""}
    ${notes ? `<p class="notes">${escapeHtml(notes)}</p>` : ""}`;
}

/** The address of a page about what a view shows: a single event, or one occurrence of a series by its date. */
function viewUrl(
  path: string, { event, returnView, occurrence }: Pick<EventView, "event" | "returnView"> & { occurrence?: { date: string } },
  scope?: keyof typeof changeScopes,
) {
  return escapeHtml(wallEventUrl(path, event.id, returnView, occurrence?.date, scope));
}

/**
 * The actions an occurrence's details offer. The scope of a change to a series is chosen here, before any form
 * opens: this occurrence, or the entire series.
 */
function occurrenceActions(view: EventView) {
  return `<p class="event-actions"><a href="${viewUrl(wallEventEditPath, view, "occurrence")}">Edit this occurrence</a>
        <a href="${viewUrl(wallEventEditPath, view, "series")}">Edit entire series</a></p>
      <p class="event-actions"><a class="delete-event" href="${viewUrl(wallEventDeletePath, view, "occurrence")}">Delete this occurrence</a>
        <a class="delete-event" href="${viewUrl(wallEventDeletePath, view, "series")}">Delete entire series</a></p>`;
}

export function wallEventDetailsPage(view: EventView, canEdit: boolean) {
  const { event, returnView, occurrence } = view;
  const { month, view: kind, date } = returnViewParameters(returnView);
  const actions = !canEdit ? "" : occurrence ? occurrenceActions(view)
    : `<p class="event-actions"><a href="${viewUrl(wallEventEditPath, view)}">Edit</a>
        <a href="${viewUrl(wallEventEditPath, view, "series")}">Make this repeat</a>
        <a class="delete-event" href="${viewUrl(wallEventDeletePath, view)}">Delete</a></p>`;
  return eventPanelPage(escapeHtml(shownDetails(view).title), returnView, {
    content: `<div ${wallHooks.eventDetails} ${wallHooks.detailsEvent}="${escapeHtml(event.id)}" ${wallHooks.detailsRevision}="${escapeHtml(event.revision)}"
      ${wallHooks.detailsMonth}="${month}"${kind ? ` ${wallHooks.detailsView}="${kind}" ${wallHooks.detailsViewDate}="${date}"` : ""} ${wallHooks.detailsCanEdit}="${canEdit}"${
        occurrence ? ` ${wallHooks.detailsOccurrence}="${escapeHtml(occurrence.date)}"` : ""}>
      <div class="panel-fields" tabindex="0" role="group" aria-label="Event details">
      ${eventDetails(view)}
      </div>
      ${actions}
      <p class="event-actions"><a class="cancel" href="${escapeHtml(calendarViewUrl(returnView))}">Return to calendar</a></p>
    </div>` });
}

function mutationStatus(returnView: CalendarViewAddress) {
  const calendar = escapeHtml(calendarViewUrl(returnView));
  return `<p ${wallHooks.mutationStatus} role="status" hidden><span></span>
      <a href="${calendar}" ${wallHooks.returnToCalendar} hidden>Return to the calendar</a>
      <a href="${calendar}" target="_blank" rel="noopener">View calendar in another tab</a>
    </p>
    ${revealedWithoutScripts("form")}<script ${wallHooks.formFallback}>${formFallbackScript}</script>`;
}

/**
 * A form's hidden fields. A form about a series names the occurrence it was reached from and the scope of its
 * change: that occurrence, or the entire series. The form that makes a single event a series names the scope alone.
 * Every form names the return view, as the address of its page does: by `month`, and for a view other than the
 * month view by its kind and anchor date too.
 */
function mutationFields(returnView: CalendarViewAddress, event?: SavedNativeEvent, occurrence?: { date: string }, scope?: keyof typeof changeScopes) {
  const { month, view, date } = returnViewParameters(returnView);
  return `<input type="hidden" name="${wallFormFields.month}" value="${month}">${view ? `
    <input type="hidden" name="${wallFormFields.view}" value="${view}">
    <input type="hidden" name="${wallFormFields.viewDate}" value="${date}">` : ""}
    ${event ? `<input type="hidden" name="${wallFormFields.revision}" value="${escapeHtml(event.revision)}">
    <input type="hidden" name="${wallFormFields.event}" value="${escapeHtml(event.id)}">` : ""}${occurrence ? `
    <input type="hidden" name="${wallFormFields.occurrence}" value="${escapeHtml(occurrence.date)}">` : ""}${scope ? `
    <input type="hidden" name="${wallFormFields.scope}" value="${changeScopes[scope]}">` : ""}`;
}

/**
 * The administrator password field of the pages about an entire series. It is always empty as the server sends it:
 * a password that was posted is never written into a page. A shared wall display should not keep it either, so the
 * field is marked as one for a new password: a browser fills no saved password into such a field, which it may do
 * to one that only says "off". A browser may still offer to save what was typed, which no page can prevent: the
 * wall display's setup turns that off (README, "Pair a wall display").
 */
function passwordField(authorizes: string, refused = false) {
  return administratorPasswordField(seriesFormFields.password, authorizes, refused);
}

function mutationError(error?: string) {
  return `<p class="error" role="alert" id="${pageErrorId}" ${wallHooks.mutationError}${error ? "" : " hidden"}>${escapeHtml(error ?? "")}</p>`;
}

/** What stays under a panel's heading: the error line and the status line. */
function panelMessages(returnView: CalendarViewAddress, error?: string) {
  return `${mutationError(error)}
    ${mutationStatus(returnView)}`;
}

/** Where the script says that it put back what was typed before the panel was closed (browser/event-drafts.ts). */
const restoredDraftLine = `<p role="status" ${wallHooks.draftRestored} hidden></p>`;

/**
 * What scrolls in a deletion confirmation, as it opens. It may hold nothing but words, which the keyboard scrolls only
 * where they can take focus.
 */
const deletedFields = '<div class="panel-fields" tabindex="0" role="group" aria-label="What will be deleted">';

/** What a deletion confirmation says when its event, or the series of its occurrence, changed since it was opened. */
export function staleDeletionMessage({ occurrence }: EventView) {
  return occurrence
    ? "Another wall display changed this series. Review the current occurrence before confirming deletion."
    : "Another wall display changed this event. Review the current event before confirming deletion.";
}

/**
 * The content of a deletion confirmation's current-event panel: what will be removed, as it is now. A stale change
 * reply carries the same content (browser/change-reply.ts).
 */
export function deletionPanel(view: EventView) {
  return `<h2>${escapeHtml(shownDetails(view).title)}</h2>
      ${eventDetails(view)}
      <p>${view.occurrence ? "This removes only this occurrence. Every other occurrence of the series stays." : "This removes only this event."}</p>`;
}

/**
 * The confirmation that names what will be removed: a single event, or one occurrence of a series, which is
 * cancelled while the rest of its series stays.
 */
export function wallEventDeletionPage(view: EventView, { stale = false, error }: { stale?: boolean; error?: string } = {}) {
  const { event, returnView, occurrence } = view;
  const back = viewUrl(wallEventDetailsPath, view);
  const action = viewUrl(wallEventDeletePath, view, occurrence && "occurrence");
  return eventPanelPage(occurrence ? "Delete this occurrence" : "Delete event", returnView, {
    messages: panelMessages(returnView, stale ? staleDeletionMessage(view) : error),
    content: `<form method="post" action="${action}" ${wallHooks.eventMutation}="Deleting" hidden>
      ${mutationFields(returnView, event, occurrence, occurrence && "occurrence")}
      ${deletedFields}
      <div ${wallHooks.reviewedEvent}>
      ${deletionPanel(view)}
      </div>
      </div>
      <button class="delete-event" type="submit">${occurrence ? "Delete occurrence" : "Delete event"}</button>
      <a class="cancel" href="${back}">Cancel</a>
    </form>` });
}

/**
 * What an event editor's form holds for a saved event: its details, its timing and, for a series, what the
 * recurrence controls hold for its recurrence rule. A series' timing is its first occurrence's.
 */
export function savedEventFields(event: NativeEvent, householdTimezone: string): EventFields {
  const { title, location, notes, kind } = event;
  const timezone = event.timezone && eventTimezones(event.timezone).includes(event.timezone) ? event.timezone : householdTimezone;
  const rule = event.recurrence;
  const recurrence = {
    repeats: rule?.frequency ?? "none",
    weekdays: rule?.weekdays ?? [],
    ends: rule?.endDate ? "on-date" : rule?.count ? "after-count" : "never",
    endDate: rule?.endDate ?? "",
    count: rule?.count ? String(rule.count) : "",
  };
  return { requestId: "", kind, title, location, notes, timezone, ...eventTimingFields(event, timezone), profiles: [...event.profiles ?? []], recurrence };
}

interface EventEditorOptions {
  /**
   * The form's error, and the field it is about: the profiles, or on the series form the administrator password,
   * which the series form then has focus in.
   */
  error?: PageError<typeof profilesField | typeof seriesFormFields.password>;
  showCurrent?: boolean;
  /** Whether the form holds a draft that was posted, as one shown with an error does without saying so. */
  draftOpen?: boolean;
}

export function newEventPage(
  fields: EventFields, returnView: CalendarViewAddress, profiles: readonly HouseholdProfile[], refusal: Partial<FormRefusal> = {},
) {
  return eventEditorPage(fields, returnView, { ...refusal, profiles });
}

export function editEventPage(fields: EventFields, editing: EventView, options: EventEditorOptions = {}) {
  // A single event is its own occurrence: its form is reached from the event, and from no occurrence of a series.
  return eventEditorPage(fields, editing.returnView, { ...options, profiles: editing.profiles, editing: { ...editing, occurrence: undefined } });
}

/**
 * The series form: the edit form with the recurrence controls and the administrator password. It changes an entire
 * series, and it is what makes a single event repeat. Opened from an occurrence, it keeps that occurrence's date
 * in its address and leads back to it while the series has that occurrence.
 */
export function editSeriesPage(fields: EventFields, editing: SeriesView, options: EventEditorOptions = {}) {
  return eventEditorPage(fields, editing.returnView, { ...options, profiles: editing.profiles, editing, entireSeries: true });
}

/** A series as its own pages show it: its first occurrence, its recurrence rule in words, its profiles and its details. */
function seriesDetails({ event, householdTimezone, profiles }: SeriesView) {
  const rule = recurrenceRuleText(event, householdTimezone);
  const timing = escapeHtml(eventTimingText(event, householdTimezone));
  const labels = profileLabels(profilesNamed(profiles, event.profiles));
  return `<p>Native calendar</p>
    <p>${rule ? `First occurrence: ${timing}` : timing}</p>${rule ? `
    <p>${escapeHtml(rule)}</p>` : ""}${labels && `
    ${labels}`}
    ${event.kind === "timed" ? `<p>Event timezone: ${escapeHtml(event.timezone ?? householdTimezone)}</p>` : ""}
    ${event.location ? `<p>Location: ${escapeHtml(event.location)}</p>` : ""}
    ${event.notes ? `<p class="notes">${escapeHtml(event.notes)}</p>` : ""}`;
}

/** The address of a page about the entire series a view shows, or of the details it was reached from. */
function seriesUrl(path: string, view: SeriesView) {
  return viewUrl(path, view, path === wallEventDetailsPath ? undefined : "series");
}

/**
 * Where Cancel leads from a page about an entire series: back to the details it was reached from, which are an
 * occurrence's, or a single event's that was to repeat. An occurrence that was cancelled since, or whose date is no
 * longer part of the series, has no details to go back to, so Cancel leads to the return view's kind at the view
 * period that contains its date.
 */
function seriesCancelUrl(view: SeriesView) {
  const { occurrence, returnView } = view;
  return occurrence && !occurrence.occurs
    ? escapeHtml(calendarViewUrl(calendarViewShowing(returnView.kind, occurrence.date))) : seriesUrl(wallEventDetailsPath, view);
}

/**
 * The confirmation that names the series that will be removed with every one of its occurrences, and asks for the
 * administrator password that authorizes it.
 */
export function seriesDeletionPage(view: SeriesView, { error }: { error?: PageError<typeof seriesFormFields.password> } = {}) {
  const { event, returnView, occurrence } = view;
  return eventPanelPage("Delete entire series", returnView, {
    messages: panelMessages(returnView, error?.message),
    content: `<form method="post" action="${seriesUrl(wallEventDeletePath, view)}" ${wallHooks.eventMutation}="Deleting" hidden>
      ${mutationFields(returnView, event, occurrence, "series")}
      <div class="panel-fields">
      <div ${wallHooks.reviewedEvent}>
      <h2>${escapeHtml(event.title)}</h2>
      ${seriesDetails(view)}
      <p>This removes every occurrence of the series, including past occurrences and occurrences that were changed.</p>
      </div>
      <div class="event-fields">
      ${passwordField("this deletion", error?.field === seriesFormFields.password)}
      </div>
      </div>
      <button class="delete-event" type="submit">Delete series</button>
      <a class="cancel" href="${seriesCancelUrl(view)}">Cancel</a>
    </form>` });
}

const exceptionDate = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone: "UTC" });

/** A drafted value carried by a page that shows no control for it. */
function carried(name: string, value: string) {
  return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}

/**
 * The draft of a series form, field by field, as the form posts it: every field a page that carries the draft
 * without showing it carries, which the series review's saving form and the form its Cancel sends both do. A
 * field that is posted once for each value, as the weekdays and the profiles are, is listed once for each.
 */
function seriesDraft(fields: EventFields): [name: string, value: string][] {
  const { recurrence } = fields;
  return [
    [wallFormFields.kind, fields.kind], ["title", fields.title], ["location", fields.location], ["notes", fields.notes],
    ["timezone", fields.timezone], [wallFormFields.date, fields.date], [wallFormFields.lastDate, fields.lastDate],
    [wallFormFields.startsAt, fields.startsAt], [wallFormFields.endsAt, fields.endsAt], [wallFormFields.repeats, recurrence.repeats],
    ...recurrence.weekdays.map((weekday): [string, string] => [wallFormFields.weekdays, weekday]),
    [wallFormFields.ends, recurrence.ends], [wallFormFields.endDate, recurrence.endDate], [wallFormFields.count, recurrence.count],
    ...fields.profiles.map((profile): [string, string] => [profilesField, profile]),
  ];
}

/** What the review says of a recurrence exception that a series edit leaves unmatched, by the reason it is. */
const unmatchedReasons: Record<UnmatchedReason, string> = {
  "date no longer in series": "this date is no longer part of the series",
  "times no longer fit": "this occurrence's times no longer fit the series",
};

// The review page's second form, which its Cancel sends. That button carries the class of the Cancel link of every
// other form, and the stylesheet draws the two alike, so that it does not look like a second way to save.
const backToSeriesForm = "back-to-series-form";

/**
 * The series review: the review of the recurrence exceptions a series edit leaves unmatched. It lists each with its
 * date, why it no longer matches and what was changed, carries the drafted edit, and asks for the administrator
 * password: saving from here removes them all. There is no way to keep one as an event of its own.
 *
 * Cancel goes back to the series form with the draft kept. The pages about a series are sent by the browser, with
 * or without JavaScript, so Cancel is a button that sends a second form: the same draft, and no password field, so
 * that a password typed here goes nowhere.
 */
export function seriesReviewPage(
  fields: EventFields, editing: SeriesView, unmatched: readonly (NativeRecurrenceException & { reason: UnmatchedReason })[],
  { error }: { error?: PageError<typeof seriesFormFields.password> } = {},
) {
  const { event, householdTimezone, returnView, occurrence } = editing;
  // A changed occurrence is listed with who it is for, after its title, time and location: that goes with it too.
  const listed = unmatched.map(({ occurrenceDate, replacement, reason }) => {
    const changed = replacement && `It was changed to “${escapeHtml(replacement.title)}”, ${
      escapeHtml(eventTimingText({ kind: event.kind, startsAt: replacement.startsAt, endsAt: replacement.endsAt }, householdTimezone))}${
      replacement.location ? `, at ${escapeHtml(replacement.location)}` : ""}.${profileLabels(profilesNamed(editing.profiles, replacement.profiles))}`;
    return `<li><strong>${escapeHtml(exceptionDate.format(new Date(occurrenceDate)))}</strong>: ${unmatchedReasons[reason]}. ${
      changed ?? "It was cancelled."}</li>`;
  });
  const draft = seriesDraft(fields).map(([name, value]) => carried(name, value));
  return eventPanelPage("Review occurrences this edit removes", returnView, {
    messages: panelMessages(returnView, error?.message),
    content: `<form method="post" action="${seriesUrl(wallEventEditPath, editing)}" ${wallHooks.eventMutation}="Saving" ${wallHooks.draftOpen} hidden>
      ${mutationFields(returnView, event, occurrence, "series")}
      <div class="panel-fields">
      <p>Native calendar</p>
      <div class="event-fields" ${wallHooks.eventDraft}>
      <p>${unmatched.length === 1 ? "One occurrence" : `${unmatched.length} occurrences`} of “${escapeHtml(event.title)}” that ${
        unmatched.length === 1 ? "was" : "were"} changed or cancelled on ${unmatched.length === 1 ? "its" : "their"} own no longer ${
        unmatched.length === 1 ? "fits" : "fit"} the series as you edited it:</p>
      <ul class="unmatched">
        ${listed.join("\n        ")}
      </ul>
      <p>Saving the series removes ${unmatched.length === 1 ? "this change" : "these changes"}. ${
        unmatched.length === 1 ? "It" : "They"} cannot be kept.</p>
      ${draft.join("\n      ")}
      ${carried(seriesFormFields.reviewed, unmatched.map(({ occurrenceDate }) => occurrenceDate).join(","))}
      ${passwordField("this edit", error?.field === seriesFormFields.password)}
      </div>
      </div>
      <button type="submit">Save series and remove ${unmatched.length === 1 ? "this change" : "these changes"}</button>
      <button class="cancel" type="submit" form="${backToSeriesForm}">Cancel</button>
    </form>
    <form method="post" action="${seriesUrl(wallEventEditPath, editing)}" id="${backToSeriesForm}">
      ${mutationFields(returnView, event, occurrence, "series")}
      ${draft.join("\n      ")}
      ${carried(seriesFormFields.back, "form")}
    </form>` });
}

/**
 * What the occurrence form holds for an occurrence as it is now: its own start and end in the series' event
 * timezone, and its own details and profiles when it was changed before, or its series' when it was not.
 */
export function occurrenceFields(view: OccurrenceView): EventFields {
  const { event, householdTimezone, occurrence } = view;
  const { title, location, notes, profiles = [] } = shownDetails(view);
  const timezone = event.timezone ?? householdTimezone;
  return {
    requestId: "", kind: event.kind, title, location, notes, timezone, profiles: [...profiles], recurrence: doesNotRepeat(),
    ...eventTimingFields({ kind: event.kind, startsAt: occurrence.startsAt, endsAt: occurrence.endsAt }, timezone),
  };
}

/**
 * The content of the occurrence form's current-event panel: the occurrence as it is now. A stale change reply
 * carries the same content (browser/change-reply.ts).
 */
export function currentOccurrencePanel(view: OccurrenceView) {
  return `<h2>Current occurrence</h2>
        <p><strong>${escapeHtml(shownDetails(view).title)}</strong></p>
        ${eventDetails(view)}`;
}

/**
 * The occurrence form: it changes one occurrence of a series and leaves the rest of the series as it is. The
 * event type and the event timezone stay the series', so the form has no control for either, and it has no
 * recurrence control: those are the series'.
 */
export function editOccurrencePage(fields: EventFields, editing: OccurrenceView, { error, showCurrent }: EventEditorOptions = {}) {
  const { event, returnView, occurrence } = editing;
  const errorId = error?.field === profilesField ? pageErrorId : undefined;
  const timing = event.kind === "all-day"
    ? `<fieldset>
        <legend>Occurrence date</legend>
        <label>Date<input type="date" name="${wallFormFields.date}" required value="${escapeHtml(fields.date)}"></label>
      </fieldset>`
    : `<fieldset class="event-time">
        <legend>Occurrence time</legend>
        <label>Start<input type="datetime-local" name="${wallFormFields.startsAt}" required value="${escapeHtml(fields.startsAt)}"></label>
        <label>End<input type="datetime-local" name="${wallFormFields.endsAt}" required value="${escapeHtml(fields.endsAt)}"></label>
        <div class="help">Times are in the series' event timezone, ${escapeHtml(fields.timezone)}.</div>
      </fieldset>`;
  return eventPanelPage("Edit this occurrence", returnView, {
    messages: panelMessages(returnView, error?.message),
    content: `<form method="post" action="${viewUrl(wallEventEditPath, editing, "occurrence")}" ${wallHooks.eventEditor} ${wallHooks.eventMutation}="Saving"${error ? ` ${wallHooks.draftOpen}` : ""} hidden>
      ${mutationFields(returnView, event, occurrence, "occurrence")}
      <div class="panel-fields">
      ${restoredDraftLine}
      <p>Native calendar</p>
      <p>Only this occurrence changes. The rest of the series stays as it is.</p>
      <div ${wallHooks.reviewedEvent}${showCurrent ? "" : " hidden"}>
      ${showCurrent ? currentOccurrencePanel(editing) : ""}
      </div>
      <div class="event-fields" ${wallHooks.eventDraft}>
      <label>Title<input name="title" required maxlength="${titleLimit}" value="${escapeHtml(fields.title)}"></label>
      ${timing}${profileChoices(editing.profiles, fields.profiles, errorId)}
      <label>Location<input name="location" maxlength="${locationLimit}" value="${escapeHtml(fields.location)}"></label>
      <label>Notes<textarea name="notes" rows="3" maxlength="${notesLimit}">\n${escapeHtml(fields.notes)}</textarea></label>
      </div>
      </div>
      <button type="submit">Save occurrence</button>
      <a class="cancel" href="${viewUrl(wallEventDetailsPath, editing)}">Cancel</a>
    </form>` });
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


function choices(offered: Record<string, string>, chosen: string) {
  return Object.entries(offered).map(([value, label]) =>
    `<option value="${value}"${value === chosen ? " selected" : ""}>${label}</option>`).join("\n        ");
}

/**
 * The recurrence controls of the add form and the series form. Every control is shown as the server sends the form, so that it can be
 * filled in without JavaScript: the server reads only the ones that the chosen Repeats and Ends ask for. The
 * form's script hides the others. For the same reason no control here is one the browser can refuse to send: a
 * number left in a field that the chosen Ends does not ask for must not stop the form. The server says what is
 * wrong with a field it does read.
 */
function recurrenceControls({ kind, date, startsAt, recurrence }: EventFields) {
  const { repeats, weekdays, ends, endDate, count } = recurrence;
  const message = monthsWithoutOccurrenceMessage(repeats, kind === "all-day" ? date : startsAt.slice(0, 10));
  return `<label>Repeats<select name="${wallFormFields.repeats}">
        ${choices({ none: "Does not repeat", daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Yearly" }, repeats)}
      </select></label>
      <p class="help" role="status" ${wallHooks.monthsWithoutOccurrence}${message ? "" : " hidden"}>${message}</p>
      <noscript><p class="help">A monthly series on the 29th, 30th or 31st does not occur in a month without that date. A yearly series on February 29 occurs only in leap years.</p></noscript>
      <fieldset ${wallHooks.recurrenceWeekdays}>
        <legend>Weekdays, for a weekly series</legend>
        ${weekdayNames.map((weekday) => `<label class="checkbox"><input type="checkbox" name="${wallFormFields.weekdays}" value="${weekday}"${
          weekdays.includes(weekday) ? " checked" : ""}>${weekday[0].toUpperCase()}${weekday.slice(1)}</label>`).join("\n        ")}
        <div class="help">The start date's weekday is always included.</div>
      </fieldset>
      <fieldset ${wallHooks.recurrenceEnd}>
        <legend>End of the series</legend>
        <label>Ends<select name="${wallFormFields.ends}">
        ${choices({ never: "Never", "on-date": "On a date", "after-count": "After a number of occurrences" }, ends)}
        </select></label>
        <div ${wallHooks.recurrenceEnd}="on-date"><label>End date<input type="date" name="${wallFormFields.endDate}" value="${escapeHtml(endDate)}"></label></div>
        <div ${wallHooks.recurrenceEnd}="after-count"><label>Number of occurrences<input name="${wallFormFields.count}" inputmode="numeric" autocomplete="off" aria-describedby="count-help" value="${escapeHtml(count)}"></label>
          <div id="count-help" class="help">From 1 to ${largestCount}.</div></div>
      </fieldset>`;
}

/**
 * The profile checkboxes of every event form, in the household's order, each labelled with its profile. A household with no profiles has none. When the form was refused over a profile, the error line
 * describes the group.
 */
function profileChoices(profiles: readonly HouseholdProfile[], ticked: readonly string[], describedBy?: string) {
  if (profiles.length === 0) return "";
  return `
      <fieldset class="profile-choices"${describedBy ? ` aria-describedby="${describedBy}"` : ""}>
        <legend>For</legend>
        ${profiles.map((profile) => `<label class="checkbox"><input type="checkbox" name="${profilesField}" value="${escapeHtml(profile.id)}"${
          ticked.includes(profile.id) ? " checked" : ""}>${profileLabel(profile)}</label>`).join("\n        ")}
      </fieldset>`;
}

/**
 * The content of a single event's current-event panel on its edit form: the event as it is now. A stale change
 * reply carries the same content (browser/change-reply.ts).
 */
export function currentEventPanel(view: EventView) {
  return `<h2>Current event</h2>
        <p><strong>${escapeHtml(view.event.title)}</strong></p>
        ${eventDetails(view)}`;
}

function eventEditorPage(
  fields: EventFields, returnView: CalendarViewAddress,
  { error, showCurrent, draftOpen = false, profiles, editing, entireSeries = false }: EventEditorOptions & {
    profiles: readonly HouseholdProfile[]; editing?: SeriesView; entireSeries?: boolean;
  },
) {
  const errorId = error?.field === profilesField ? pageErrorId : undefined;
  const allDay = fields.kind === "all-day";
  // The series form is reached from an occurrence, or from a single event that is to repeat, and leads back there
  // while there is such a page.
  const back = !editing ? escapeHtml(calendarViewUrl(returnView))
    : entireSeries ? seriesCancelUrl(editing) : escapeHtml(wallEventUrl(wallEventDetailsPath, editing.event.id, returnView));
  const action = !editing ? wallEventsPath
    : entireSeries ? seriesUrl(wallEventEditPath, editing) : escapeHtml(wallEventUrl(wallEventEditPath, editing.event.id, returnView));
  const timezones = eventTimezones(editing?.event.timezone);
  const isSeries = entireSeries && editing?.event.recurrence !== undefined;
  const heading = !editing ? "Add event" : !entireSeries ? "Edit event" : isSeries ? "Edit entire series" : "Make this repeat";
  const current = !editing ? "" : `<div ${wallHooks.reviewedEvent}${showCurrent ? "" : " hidden"}>
      ${!showCurrent ? "" : !entireSeries ? currentEventPanel({ ...editing, occurrence: undefined })
        : `<h2>${isSeries ? "Current series" : "Current event"}</h2>
        <p><strong>${escapeHtml(editing.event.title)}</strong></p>
        ${seriesDetails(editing)}`}
    </div>`;
  // What saving does: to a series, and to a single event that is to repeat, which has no occurrences to speak of yet.
  const reach = isSeries
    ? "This changes every occurrence of the series, including past ones. An occurrence that was changed or cancelled on its own stays as it is. To change only later occurrences, end this series on a date and create a new one."
    : "Choose how often this event repeats: saving then makes it a series that starts on the event's own date.";
  return eventPanelPage(heading, returnView, {
    // The browser sends the add form: no script changes what its error line says.
    messages: editing ? panelMessages(returnView, error?.message) : errorMessage(error?.message) + mutationStatus(returnView),
    content: `<form method="post" action="${action}" ${wallHooks.eventEditor} ${wallHooks.eventMutation}="Saving"${error || draftOpen ? ` ${wallHooks.draftOpen}` : ""} hidden>
      ${mutationFields(returnView, editing?.event, entireSeries ? editing?.occurrence : undefined, entireSeries ? "series" : undefined)}
      ${editing ? "" : `<input type="hidden" name="requestId" value="${escapeHtml(fields.requestId)}">`}
      <div class="panel-fields">
      ${restoredDraftLine}
      <p>Native calendar</p>${entireSeries ? `
      <p>${reach}</p>` : ""}
      ${current}
      <div class="event-fields"${editing ? ` ${wallHooks.eventDraft}` : ""}>
      <label>Title<input name="title" required maxlength="${titleLimit}" value="${escapeHtml(fields.title)}"></label>
      <label>Event type<select name="${wallFormFields.kind}">
        <option value="timed">Timed</option>
        <option value="all-day"${allDay ? " selected" : ""}>All day</option>
      </select></label>
      <fieldset class="event-time" ${wallHooks.eventKind}="timed"${allDay ? " hidden disabled" : ""}>
        <legend>Event time</legend>
        <label>Start<input type="datetime-local" name="${wallFormFields.startsAt}" required value="${escapeHtml(fields.startsAt)}"></label>
        <label>End<input type="datetime-local" name="${wallFormFields.endsAt}" required value="${escapeHtml(fields.endsAt)}"></label>
        <label>Event timezone<select name="timezone" required>
          ${timezoneChoiceOption(fields.timezone, timezones, editing !== undefined)}${timezones.map((timezone) =>
            `<option${timezone === fields.timezone ? " selected" : ""}>${escapeHtml(timezone)}</option>`).join("")}
        </select></label>
      </fieldset>
      <fieldset ${wallHooks.eventKind}="all-day"${allDay ? "" : " hidden disabled"}>
        <legend>Event date</legend>
        <label>First day<input type="date" name="${wallFormFields.date}" required value="${escapeHtml(fields.date)}"></label>
        <label>Last day<input type="date" name="${wallFormFields.lastDate}" required value="${escapeHtml(fields.lastDate)}"></label>
      </fieldset>${editing && !entireSeries ? "" : `
      ${recurrenceControls(fields)}`}${profileChoices(profiles, fields.profiles, errorId)}
      <label>Location<input name="location" maxlength="${locationLimit}" value="${escapeHtml(fields.location)}"></label>
      <label>Notes<textarea name="notes" rows="3" maxlength="${notesLimit}">\n${escapeHtml(fields.notes)}</textarea></label>${entireSeries ? `
      ${passwordField("this edit", error?.field === seriesFormFields.password)}` : ""}
      </div>
      </div>
      <button type="submit">${entireSeries ? "Save series" : "Save event"}</button>
      <a class="cancel" href="${back}">Cancel</a>
    </form>` });
}
