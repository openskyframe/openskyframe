// The chores pages: the wall display's chores page, a main screen of the wall frame with the navigation bar, where
// today's and overdue chore occurrences are completed and undone with one press each, and the chores page of
// household administration, which lists the current chore definitions apart from the archived ones and adds one, the
// form that edits one, the confirmation that archives one, the overdue occurrences with their skip controls, and chore
// history by month. All are drawn with the one stylesheet and no style of their own; every form is sent by the browser
// and works without scripts.
import { adminPage, errorMessage, fieldErrorAttributes, type PageError } from "./admin-view.ts";
import { choresAddress, wallChoreCompletionPath, wallChoresPath, type CarriedCalendarView } from "./browser/wall-addresses.ts";
import { choreFormFields, wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import { weekdayNames } from "./calendar-date.ts";
import {
  choreNotesLimit, choresPaths, choreTitleLimit, emptyChoreDraft, householdAssigneeValue, isFinished,
  type ChoreAssignee, type ChoreDefinition, type ChoreDraft, type ChoreOccurrence, type ChoreRefusal, type ChoreSchedule,
} from "./chores.ts";
import type { HouseholdProfile } from "./household-profiles.ts";
import type { NavigationDestination } from "./navigation-bar.ts";
import { escapeHtml } from "./page-shell.ts";
import { wallFramePage, type WallFrame } from "./wall-frame.ts";

/** The navigation bar's destination for Chores, the chores page. */
export const choresDestination: NavigationDestination = {
  name: "chores", label: "Chores", address: wallChoresPath, order: 10, turnedOn: () => true,
};

/**
 * The fields of the forms that add and edit a chore definition. The weekdays are posted under the name, and with the values,
 * that the event editor's recurrence controls post them.
 */
export const choreDefinitionFields = {
  title: "title", notes: "notes", schedule: "schedule", date: "date", weekdays: wallFormFields.weekdays, assignee: "assignee",
} as const;

/**
 * The field of the archive confirmation and of the edit form, and of the addresses that ask for them, that names the
 * chore to archive or edit.
 */
export const choreArchiveField = "chore";

/** The field of the edit form that holds the revision of the chore definition it was filled from. */
export const choreRevisionField = "revision";

/**
 * The fields of the skip and undo-skip posts and of the history address: the occurrence's chore and due date, the
 * month history shows, and the chore history is narrowed to, which an undo of a skip posts to return to it.
 */
export const choreSkipFields = { chore: "chore", date: "date", month: "month", narrowedTo: "narrowed-to" } as const;

/** How a shared chore is assigned, in words. */
const householdAssignment = "Household";

/**
 * Whose a chore or an occurrence is, in words: the household's, a household profile's by its name now, or a deleted
 * profile's by the name it had, kept as text. Never told by colour alone.
 */
export function assigneeName(assignee: ChoreAssignee) {
  return assignee.kind === "household" ? householdAssignment : assignee.name;
}

const fullDateLabel = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

function fullDate(date: string) {
  return fullDateLabel.format(new Date(`${date}T00:00:00Z`));
}

function capitalized(word: string) {
  return word[0].toUpperCase() + word.slice(1);
}

/** Words joined as a list is read: "Monday", "Monday and Thursday", "Monday, Wednesday and Friday". */
function listed(words: readonly string[]) {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** A chore's schedule in words, as the list of chore definitions gives it. */
export function scheduleWords(schedule: ChoreSchedule) {
  switch (schedule.kind) {
    case "once": return `Once on ${fullDate(schedule.date)}`;
    case "daily": return "Every day";
    case "weekly": return `Every week on ${listed(schedule.weekdays.map(capitalized))}`;
  }
}

/**
 * The words a refused chore definition is shown with. An edit's one-time date is refused when it is a new date of today
 * or earlier, as a changed schedule applies from tomorrow.
 */
export function choreRefusalMessage(refusal: ChoreRefusal, editing = false) {
  switch (refusal) {
    case "title": return `Enter a title of 1 to ${choreTitleLimit} characters.`;
    case "notes": return `Keep the notes to ${choreNotesLimit} characters.`;
    case "schedule": return "Choose how often the chore comes round.";
    case "date": return editing
      ? "Choose a date after today for a one-time chore, or keep the date it has: a changed schedule applies from tomorrow."
      : "Choose a date of today or later for a one-time chore.";
    case "weekdays": return "Select at least one weekday for a weekly chore.";
    case "assignee": return "Choose a household profile or the household.";
  }
}

export const missingOccurrenceMessage = "That chore is not one of today's chores, so nothing was recorded.";

export const skippedOccurrenceMessage = "That chore occurrence was skipped, so nothing was recorded.";

type Navigation = WallFrame["navigation"];

/**
 * An occurrence as its completion control names it, escaped for markup, on the chores page and in the chores widget:
 * by its chore's title, its assignee and, when it was due before today, its due date.
 */
export function occurrenceName({ title, assignee, date }: ChoreOccurrence, today: string) {
  return `${escapeHtml(title)}, ${escapeHtml(assigneeName(assignee))}${date < today ? `, due ${fullDate(date)}` : ""}`;
}

/**
 * One occurrence: its title, its assignee and its notes, its due date when it was due before today, then its state in
 * words and the one control that changes it, named after the chore, its assignee and, for an overdue one, its date. A
 * skipped occurrence says so and has no control.
 */
function occurrenceItem(occurrence: ChoreOccurrence, today: string, completionTime: Intl.DateTimeFormat, action: string) {
  const { definition, title, notes, date, completedAt, skippedAt } = occurrence;
  const overdue = date < today;
  const assignee = escapeHtml(assigneeName(occurrence.assignee));
  const completed = completedAt !== undefined;
  const skipped = skippedAt !== undefined;
  const state = completed
    ? `<p class="chore-state">Completed at <time datetime="${new Date(completedAt).toISOString()}">${completionTime.format(completedAt)}</time></p>`
    : `<p class="chore-state">${skipped ? "Skipped" : overdue ? "Overdue" : "Due today"}</p>`;
  const classes = ["chore-occurrence", ...(overdue ? ["overdue"] : []), ...(completed ? ["completed"] : []), ...(skipped ? ["skipped"] : [])].join(" ");
  return `
        <li class="${classes}">
          <div class="chore-text">
            <p class="chore-title">${escapeHtml(title)}</p>
            <p class="chore-assignee">${assignee}</p>${notes ? `
            <p class="notes">${escapeHtml(notes)}</p>` : ""}${overdue ? `
            <p class="chore-due">Due <time datetime="${date}">${fullDate(date)}</time></p>` : ""}
            ${state}
          </div>${skipped ? "" : `
          <form method="post" action="${escapeHtml(action)}">
            <input type="hidden" name="${choreFormFields.definition}" value="${escapeHtml(definition)}">
            <input type="hidden" name="${choreFormFields.date}" value="${escapeHtml(date)}">
            <input type="hidden" name="${choreFormFields.state}" value="${completed ? "open" : "completed"}">
            <button type="submit"${completed ? ' class="undo"' : ""} aria-label="${completed ? "Undo" : "Complete"} ${occurrenceName(occurrence, today)}">${completed ? "Undo" : "Complete"}</button>
          </form>`}
        </li>`;
}

/**
 * The groups occurrences are shown in, by assignee: one for each household profile, in the order profiles are listed,
 * then one for shared chores, labelled for the household, then one for each profile deleted since, by the name kept
 * as text and marked "(deleted profile)", so it cannot be taken for a live profile of the same name, in the order of
 * the alphabet. A group with no occurrence is left out.
 */
function byAssignee(occurrences: readonly ChoreOccurrence[], profiles: readonly HouseholdProfile[]) {
  const deleted = [...new Set(occurrences.flatMap(({ assignee }) => assignee.kind === "deleted-profile" ? [assignee.name] : []))]
    .sort((one, other) => one.localeCompare(other, "en-US"));
  const groups: { name: string; occurrences: ChoreOccurrence[] }[] = [
    ...profiles.map(({ id, name }) => ({ name, occurrences: occurrences.filter(({ assignee }) => assignee.kind === "profile" && assignee.id === id) })),
    { name: householdAssignment, occurrences: occurrences.filter(({ assignee }) => assignee.kind === "household") },
    ...deleted.map((name) => ({ name: `${name} (deleted profile)`, occurrences: occurrences.filter(({ assignee }) => assignee.kind === "deleted-profile" && assignee.name === name) })),
  ];
  return groups.filter((group) => group.occurrences.length);
}

/**
 * The profile filter of the chores page, offered while the household has profiles: a link for each profile, in the
 * order profiles are listed, to the page filtered to it, the shown one marked current; while it is filtered, the words
 * that say whose chores are shown and Show everyone. Each link carries the calendar view the page does.
 */
function choreFilter(profiles: readonly HouseholdProfile[], shown: HouseholdProfile | undefined, view: CarriedCalendarView | undefined) {
  if (!profiles.length) return "";
  const links = profiles.map((profile) => {
    const name = escapeHtml(profile.name);
    return `
        <a href="${escapeHtml(choresAddress(wallChoresPath, profile.id, view))}"${profile.id === shown?.id ? ' aria-current="true"' : ""} aria-label="Show the chores of ${name}">${name}</a>`;
  });
  const everyone = shown ? `
        <a href="${escapeHtml(choresAddress(wallChoresPath, undefined, view))}" class="show-everyone">Show everyone</a>` : "";
  return `
      <nav class="chore-filter" aria-label="Chores of one profile">${links.join("")}${everyone}
      </nav>${shown ? `
      <p class="chore-filter-status">Showing the chores of ${escapeHtml(shown.name)}.</p>` : ""}`;
}

/**
 * The chores page: today's chore occurrences under a heading for today, then, when there are any, the overdue ones
 * under a heading of their own, oldest first, each with the date it was due; in each, the occurrences are grouped by
 * assignee under a heading that names it (byAssignee). Each is completed or undone by one press. With neither, the
 * words that there are no chores today. A completion time is written in the household timezone. Filtered to a
 * profile, only that profile's occurrences are shown. Every completion is posted with the profile filter and the
 * calendar view the page's own address carries, `view`, as a lists page's forms are, and leads back to the page as it
 * was; the section of today's chores tells the wall display's script that this is the chores page.
 */
export function choresPage(
  occurrences: readonly ChoreOccurrence[], today: string, timezone: string, navigation: Navigation,
  { error, view, profiles = [], shownProfile }: {
    error?: string; view?: CarriedCalendarView; profiles?: readonly HouseholdProfile[];
    /** The profile the page is filtered to, one of `profiles`, or nothing when it shows everyone's chores. */
    shownProfile?: HouseholdProfile;
  } = {},
) {
  const completionTime = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" });
  const action = choresAddress(wallChoreCompletionPath, shownProfile?.id, view);
  const shown = shownProfile
    ? occurrences.filter(({ assignee }) => assignee.kind === "profile" && assignee.id === shownProfile.id) : occurrences;
  const groups = (section: string, listed: readonly ChoreOccurrence[]) => byAssignee(listed, profiles).map((group, index) => `
      <h3 id="chores-${section}-${index + 1}">${escapeHtml(group.name)}</h3>
      <ul class="chore-occurrences" aria-labelledby="chores-${section}-${index + 1}">${group.occurrences.map((occurrence) => occurrenceItem(occurrence, today, completionTime, action)).join("")}
      </ul>`).join("");
  const due = shown.filter(({ date }) => date === today);
  const overdue = shown.filter(({ date }) => date < today);
  const dueShown = due.length ? groups("today", due) : overdue.length ? "<p>No chores are due today.</p>" : "<p>There are no chores today.</p>";
  return wallFramePage({ title: "Chores", navigation, centre: `
    <header>
      <div>
        <h1>Chores</h1>
      </div>${choreFilter(profiles, shownProfile, view)}
    </header>
    <section class="chores" ${wallHooks.choresPage} aria-labelledby="chores-today">
      <h2 id="chores-today">Today, <time datetime="${today}">${fullDate(today)}</time></h2>
      ${errorMessage(error)}
      ${dueShown}
    </section>${overdue.length ? `
    <section class="chores" aria-labelledby="chores-overdue">
      <h2 id="chores-overdue">Overdue</h2>${groups("overdue", overdue)}
    </section>` : ""}` });
}

function choices(offered: Record<string, string>, chosen: string) {
  return Object.entries(offered).map(([value, label]) =>
    `<option value="${value}"${value === chosen ? " selected" : ""}>${label}</option>`).join("\n          ");
}

/**
 * The fields of a chore definition holding a draft: its title, its notes, and every schedule control as the server
 * sends the form, of which only the ones the chosen schedule asks for are read. The date has the earliest date the
 * form offers, when there is one, and a help text.
 */
/**
 * The fields of a chore definition, filled with the draft. The field the page's error is about, if any, takes the
 * error (fieldErrorAttributes); for the weekdays, that is the first weekday's checkbox.
 */
function definitionFields(draft: ChoreDraft, profiles: readonly HouseholdProfile[], date: { min?: string; help: string }, error?: PageError<ChoreRefusal>) {
  const fields = choreDefinitionFields;
  const assignees = [
    `<option value="${householdAssigneeValue}"${draft.assignee === householdAssigneeValue ? " selected" : ""}>${householdAssignment}</option>`,
    ...profiles.map(({ id, name }) => `<option value="${escapeHtml(id)}"${draft.assignee === id ? " selected" : ""}>${escapeHtml(name)}</option>`),
  ];
  return `<label>Title<input name="${fields.title}" required maxlength="${choreTitleLimit}" autocomplete="off" value="${escapeHtml(draft.title)}"${fieldErrorAttributes(error?.field === "title")}></label>
      <label>Notes<textarea name="${fields.notes}" maxlength="${choreNotesLimit}"${fieldErrorAttributes(error?.field === "notes", "chore-notes-help")}>${escapeHtml(draft.notes)}</textarea></label>
      <div id="chore-notes-help" class="help">Optional. Say how the chore is done.</div>
      <label>Assigned to<select name="${fields.assignee}"${fieldErrorAttributes(error?.field === "assignee", "chore-assignee-help")}>
          ${assignees.join("\n          ")}
        </select></label>
      <div id="chore-assignee-help" class="help">A household profile, or the household for a shared chore, which one completion covers. A chore each person must do is one chore for each.</div>
      <label>Schedule<select name="${fields.schedule}"${fieldErrorAttributes(error?.field === "schedule")}>
          ${choices({ once: "Once on a date", daily: "Every day", weekly: "Every week on the weekdays selected" }, draft.schedule)}
        </select></label>
      <label>Date, for a chore scheduled once<input type="date" name="${fields.date}"${date.min ? ` min="${date.min}"` : ""} value="${escapeHtml(draft.date)}"${fieldErrorAttributes(error?.field === "date", "chore-date-help")}></label>
      <div id="chore-date-help" class="help">${date.help}</div>
      <fieldset class="chore-weekdays">
        <legend>Weekdays, for a chore scheduled every week</legend>
        ${weekdayNames.map((weekday, index) => `<label class="checkbox"><input type="checkbox" name="${fields.weekdays}" value="${weekday}"${
          draft.weekdays.includes(weekday) ? " checked" : ""}${fieldErrorAttributes(error?.field === "weekdays" && index === 0)}>${capitalized(weekday)}</label>`).join("\n        ")}
      </fieldset>`;
}

/**
 * The chores page of administration: every chore definition with its assignment and its schedule in words, and the
 * form that adds one, holding the draft given when it was refused. Every schedule control is shown as the server
 * sends the form, and only the ones the chosen schedule asks for are read.
 */
export function choreDefinitionsPage(
  definitions: readonly ChoreDefinition[], today: string,
  { draft = emptyChoreDraft, error, profiles = [] }: { draft?: ChoreDraft; error?: PageError<ChoreRefusal>; profiles?: readonly HouseholdProfile[] } = {},
) {
  const current = definitions.filter(({ archivedOn }) => archivedOn === undefined);
  const archived = definitions.filter(({ archivedOn }) => archivedOn !== undefined);
  const described = ({ title, schedule, assignee }: ChoreDefinition) =>
    `<span class="chore-title">${escapeHtml(title)}</span> <span class="chore-assignment">${escapeHtml(assigneeName(assignee))}</span> <span class="chore-schedule">${scheduleWords(schedule)}</span>`;
  const list = current.length ? `<ul class="chore-definitions" aria-labelledby="chores-current">${current.map((definition) => `
      <li>${described(definition)}${isFinished(definition, today) ? ' <span class="chore-finished">Finished</span>' : ""} <a href="${choresPaths.edit}?${choreArchiveField}=${encodeURIComponent(definition.id)}" aria-label="Edit ${escapeHtml(definition.title)}">Edit</a> <a href="${choresPaths.archive}?${choreArchiveField}=${encodeURIComponent(definition.id)}" aria-label="Archive ${escapeHtml(definition.title)}">Archive</a></li>`).join("")}
    </ul>` : archived.length ? "<p>The household has no current chores.</p>" : "<p>The household has no chores yet.</p>";
  const archivedList = archived.length ? `
    <h2 id="chores-archived">Archived chores</h2>
    <p>An archived chore has no new occurrence after the date it was archived on, and cannot be edited.</p>
    <ul class="chore-definitions" aria-labelledby="chores-archived">${archived.map((definition) => `
      <li>${described(definition)} <span class="chore-archived">Archived <time datetime="${definition.archivedOn}">${fullDate(definition.archivedOn ?? "")}</time></span></li>`).join("")}
    </ul>` : "";
  return adminPage("Chores", `
    <p>A chore is work that comes round. Each date its schedule falls on has its own chore occurrence, which anyone at a paired wall display can mark completed.</p>
    <p class="actions"><a href="${choresPaths.overdue}">Overdue chores</a> <a href="${choresPaths.history}">Chore history</a></p>
    <h2 id="chores-current">Chore definitions</h2>
    ${list}${archivedList}
    <h2>Add a chore</h2>
    ${errorMessage(error?.message)}
    <form method="post" action="${choresPaths.page}">
      ${definitionFields(draft, profiles, { min: today, help: "Today or later." }, error)}
      <p>A chore scheduled every day or every week starts today.</p>
      <button type="submit">Add chore</button>
    </form>
    <p class="actions"><a href="/admin">Return to administration</a></p>`);
}

/**
 * The confirmation that archives a chore definition: it names the chore and says what stays, which is today's and
 * every earlier occurrence, still completable, and what does not, which is any new occurrence.
 */
export function choreArchivePage({ id, title }: ChoreDefinition, { error }: { error?: string } = {}) {
  const named = escapeHtml(title);
  return adminPage(`Archive ${named}?`, `
    ${errorMessage(error)}
    <p class="archive-consequence">Today's and earlier occurrences of ${named} are kept, and can still be completed at a wall display.</p>
    <p class="archive-consequence">No new occurrence of it will appear from tomorrow. An archived chore cannot be edited or restored.</p>
    <form method="post" action="${choresPaths.archive}">
      <input type="hidden" name="${choreArchiveField}" value="${escapeHtml(id)}">
      <button type="submit">Archive ${named}</button>
      <a class="cancel" href="${choresPaths.page}">Cancel</a>
    </form>`);
}

/** What an edit form says when its chore definition changed after the form was filled. */
export const changedChoreMessage = "This chore was changed after the form was opened, so nothing was saved. Check your changes against it and save again.";

/**
 * The form that edits a chore definition, filled with the draft given, which is the stored definition until a post is
 * refused, and the revision it was filled from. It says that a change to the schedule or the assignment applies from
 * tomorrow, while a new title or notes show at once. The date has no earliest date, as a one-time chore may keep a
 * date that has passed.
 */
export function choreEditPage(
  { id, title }: ChoreDefinition,
  { draft, revision, error, profiles = [] }: { draft: ChoreDraft; revision: string; error?: PageError<ChoreRefusal>; profiles?: readonly HouseholdProfile[] },
) {
  return adminPage(`Edit ${escapeHtml(title)}`, `
    <p class="edit-consequence">Changes to the schedule and the assignment apply from tomorrow: today's and earlier occurrences keep the schedule and the assignment they have.</p>
    <p class="edit-consequence">A new title or new notes show on today's and earlier occurrences at once.</p>
    ${errorMessage(error?.message)}
    <form method="post" action="${choresPaths.edit}">
      <input type="hidden" name="${choreArchiveField}" value="${escapeHtml(id)}">
      <input type="hidden" name="${choreRevisionField}" value="${escapeHtml(revision)}">
      ${definitionFields(draft, profiles, { help: "A new date must be after today." }, error)}
      <button type="submit">Save chore</button>
      <a class="cancel" href="${choresPaths.page}">Cancel</a>
    </form>`);
}

/** The words an edit of an archived chore is answered with. */
export function archivedChoreMessage(title: string) {
  return `${title} is archived and cannot be edited. Nothing was changed.`;
}

/** The words an archive of a chore already archived is answered with. */
export function alreadyArchivedMessage(title: string) {
  return `${title} is already archived. Nothing was changed.`;
}

/**
 * The answer about a chore definition the household does not have, or about one archived, to an archive or an edit.
 */
export function choreNotArchivablePage({ error, heading = "Chore already archived" }: { error?: string; heading?: string } = {}) {
  return adminPage(error ? heading : "Chore not found", `
    ${error ? errorMessage(error) : "<p>That chore is not in the household.</p>"}
    <p class="actions"><a href="${choresPaths.page}">Return to chores</a></p>`);
}

/** A skip or an undo-skip post names an occurrence by its chore and its due date. */
function occurrenceFields(definition: string, date: string) {
  return `<input type="hidden" name="${choreSkipFields.chore}" value="${escapeHtml(definition)}">
          <input type="hidden" name="${choreSkipFields.date}" value="${escapeHtml(date)}">`;
}

/**
 * The overdue occurrences of administration: for each chore with an open overdue occurrence, under its title, a control
 * that skips all of them, then each one, oldest first, with its assignee, its due date and a control that skips it,
 * named after the chore and the date.
 */
export function overdueChoresPage(overdue: readonly ChoreOccurrence[], { error }: { error?: string } = {}) {
  const chores = new Map<string, ChoreOccurrence[]>();
  for (const occurrence of overdue) chores.set(occurrence.definition, [...chores.get(occurrence.definition) ?? [], occurrence]);
  const sections = Array.from(chores.values(), (occurrences, index) => {
    const { definition, title } = occurrences[0];
    const named = escapeHtml(title);
    return `
    <section class="overdue-chore" aria-labelledby="overdue-chore-${index}">
      <h2 id="overdue-chore-${index}">${named}</h2>
      <form method="post" action="${choresPaths.skipAll}">
        <input type="hidden" name="${choreSkipFields.chore}" value="${escapeHtml(definition)}">
        <button type="submit">Skip all ${occurrences.length} overdue occurrence${occurrences.length === 1 ? "" : "s"} of ${named}</button>
      </form>
      <ul class="chore-overdue-occurrences">${occurrences.map(({ date, assignee }) => `
        <li><span class="chore-due">Due <time datetime="${date}">${fullDate(date)}</time></span> <span class="chore-assignment">${escapeHtml(assigneeName(assignee))}</span>
        <form method="post" action="${choresPaths.skip}">
          ${occurrenceFields(definition, date)}
          <button type="submit" aria-label="Skip ${named}, ${escapeHtml(assigneeName(assignee))}, due ${fullDate(date)}">Skip</button>
        </form></li>`).join("")}
      </ul>
    </section>`;
  }).join("");
  return adminPage("Overdue chores", `
    <p>An overdue chore occurrence is one that nobody completed by its date. Skip one that no longer needs doing: the wall display shows it as skipped for the rest of today, and chore history keeps it as skipped. A skip can be undone from chore history.</p>
    ${errorMessage(error)}${sections || "\n    <p>No chore occurrence is overdue.</p>"}
    <p class="actions"><a href="${choresPaths.history}">Chore history</a> <a href="${choresPaths.page}">Return to chores</a></p>`);
}

export const notOverdueMessage = "That chore occurrence is not overdue and open, so nothing was skipped.";

export const notSkippedMessage = "That chore occurrence is not skipped, so nothing was changed.";

const monthName = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

/** The calendar month a number of months from another, such as 2027-05 for one before 2027-06. */
function monthFrom(month: string, step: number) {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number - 1 + step, 1)).toISOString().slice(0, 7);
}

/** The address of chore history for a month, narrowed to a chore when one is given. */
export function choreHistoryAddress(month: string, narrowedTo?: string) {
  const query = new URLSearchParams({ [choreSkipFields.month]: month, ...(narrowedTo ? { [choreSkipFields.chore]: narrowedTo } : {}) });
  return `${choresPaths.history}?${query}`;
}

/**
 * Chore history for a month: each occurrence due in it, newest first, with its due date, its chore's title, its
 * assignee and its state in words, which is completed with the time in the household timezone, skipped, overdue or
 * due. It says nothing of who completed or skipped one. A skipped occurrence has a control that undoes the skip. The
 * history is narrowed to one chore, current or archived, by a form, and the links to the month before and, until the
 * current month, the month after keep the narrowing.
 */
export function choreHistoryPage(
  occurrences: readonly ChoreOccurrence[], definitions: readonly ChoreDefinition[],
  { month, narrowedTo, today, timezone, error }: { month: string; narrowedTo?: string; today: string; timezone: string; error?: string },
) {
  const completionTime = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  });
  const named = monthName.format(new Date(`${month}-01T00:00:00Z`));
  const status = ({ date, completedAt, skippedAt }: ChoreOccurrence) => completedAt !== undefined
    ? `Completed <time datetime="${new Date(completedAt).toISOString()}">${completionTime.format(completedAt)}</time>`
    : skippedAt !== undefined ? "Skipped" : date < today ? "Overdue" : "Due";
  const entries = occurrences.map((occurrence) => {
    const { definition, title, date, completedAt, skippedAt } = occurrence;
    const assignee = escapeHtml(assigneeName(occurrence.assignee));
    const state = completedAt !== undefined ? "completed" : skippedAt !== undefined ? "skipped" : date < today ? "overdue" : "due";
    return `
      <li class="${state}"><span class="chore-due"><time datetime="${date}">${fullDate(date)}</time></span> <span class="chore-title">${escapeHtml(title)}</span> <span class="chore-assignment">${assignee}</span> <span class="chore-status">${status(occurrence)}</span>${skippedAt === undefined ? "" : `
        <form method="post" action="${choresPaths.unskip}">
          ${occurrenceFields(definition, date)}${narrowedTo ? `
          <input type="hidden" name="${choreSkipFields.narrowedTo}" value="${escapeHtml(narrowedTo)}">` : ""}
          <button type="submit" aria-label="Undo skip of ${escapeHtml(title)}, ${assignee}, due ${fullDate(date)}">Undo skip</button>
        </form>`}</li>`;
  }).join("");
  const options = definitions.map(({ id, title, archivedOn }) =>
    `<option value="${escapeHtml(id)}"${id === narrowedTo ? " selected" : ""}>${escapeHtml(title)}${archivedOn === undefined ? "" : " (archived)"}</option>`);
  const steps = [
    `<a href="${escapeHtml(choreHistoryAddress(monthFrom(month, -1), narrowedTo))}">Previous month</a>`,
    ...(month < today.slice(0, 7) ? [`<a href="${escapeHtml(choreHistoryAddress(monthFrom(month, 1), narrowedTo))}">Next month</a>`] : []),
  ];
  return adminPage("Chore history", `
    <p>Each chore occurrence of the month, newest first, with the assignee it had on its date and whether it was completed, skipped or left overdue.</p>
    ${errorMessage(error)}
    <form method="get" action="${choresPaths.history}">
      <input type="hidden" name="${choreSkipFields.month}" value="${month}">
      <label>Chore<select name="${choreSkipFields.chore}">
          <option value="">Every chore</option>
          ${options.join("\n          ")}
        </select></label>
      <button type="submit">Show</button>
    </form>
    <h2 id="chore-history-month">${named}</h2>
    <p class="actions">${steps.join(" ")}</p>${entries ? `
    <ul class="chore-history" aria-labelledby="chore-history-month">${entries}
    </ul>` : `
    <p>No chore occurrence was due in ${named}.</p>`}
    <p class="actions"><a href="${choresPaths.overdue}">Overdue chores</a> <a href="${choresPaths.page}">Return to chores</a></p>`);
}
