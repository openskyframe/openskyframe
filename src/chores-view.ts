// The chores pages: the wall display's chores page, a main screen of the wall frame with the navigation bar, where
// today's and overdue chore occurrences are completed and undone with one press each, and the chores page of
// household administration, which lists the current chore definitions apart from the archived ones and adds one, and
// the confirmation that archives one. All are drawn with the one stylesheet and no style of their own; every form is
// sent by the browser and works without scripts.
import { adminPage, errorMessage } from "./admin-view.ts";
import { wallChoreCompletionPath, wallChoresPath } from "./browser/wall-addresses.ts";
import { choreFormFields, wallFormFields } from "./browser/wall-markup.ts";
import { weekdayNames } from "./calendar-date.ts";
import {
  choreNotesLimit, choresPaths, choreTitleLimit, emptyChoreDraft, isFinished,
  type ChoreDefinition, type ChoreDraft, type ChoreOccurrence, type ChoreRefusal, type ChoreSchedule,
} from "./chores.ts";
import type { NavigationDestination } from "./navigation-bar.ts";
import { escapeHtml } from "./page-shell.ts";
import { wallFramePage, type WallFrame } from "./wall-frame.ts";

/** The navigation bar's destination for Chores, the chores page. */
export const choresDestination: NavigationDestination = {
  name: "chores", label: "Chores", address: wallChoresPath, order: 10, turnedOn: () => true,
};

/**
 * The fields of the form that adds a chore definition. The weekdays are posted under the name, and with the values,
 * that the event editor's recurrence controls post them.
 */
export const choreDefinitionFields = {
  title: "title", notes: "notes", schedule: "schedule", date: "date", weekdays: wallFormFields.weekdays,
} as const;

/** The field of the archive confirmation, and of the address that asks for it, that names the chore to archive. */
export const choreArchiveField = "chore";

/** How every chore definition so far is assigned, in words. */
const householdAssignment = "Household";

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

/** The words a refused chore definition is shown with. */
export function choreRefusalMessage(refusal: ChoreRefusal) {
  switch (refusal) {
    case "title": return `Enter a title of 1 to ${choreTitleLimit} characters.`;
    case "notes": return `Keep the notes to ${choreNotesLimit} characters.`;
    case "schedule": return "Choose how often the chore comes round.";
    case "date": return "Choose a date of today or later for a one-time chore.";
    case "weekdays": return "Select at least one weekday for a weekly chore.";
  }
}

export const missingOccurrenceMessage = "That chore is not one of today's chores, so nothing was recorded.";

type Navigation = WallFrame["navigation"];

/**
 * One occurrence: its title, its assignee and its notes, its due date when it was due before today, then its state in
 * words and the one control that changes it, named after the chore, its assignee and, for an overdue one, its date.
 */
function occurrenceItem(occurrence: ChoreOccurrence, today: string, completionTime: Intl.DateTimeFormat) {
  const { definition, title, notes, date, completedAt } = occurrence;
  const overdue = date < today;
  const named = `${escapeHtml(title)}, ${householdAssignment}${overdue ? `, due ${fullDate(date)}` : ""}`;
  const completed = completedAt !== undefined;
  const state = completed
    ? `<p class="chore-state">Completed at <time datetime="${new Date(completedAt).toISOString()}">${completionTime.format(completedAt)}</time></p>`
    : `<p class="chore-state">${overdue ? "Overdue" : "Due today"}</p>`;
  const classes = ["chore-occurrence", ...(overdue ? ["overdue"] : []), ...(completed ? ["completed"] : [])].join(" ");
  return `
        <li class="${classes}">
          <div class="chore-text">
            <p class="chore-title">${escapeHtml(title)}</p>
            <p class="chore-assignee">${householdAssignment}</p>${notes ? `
            <p class="notes">${escapeHtml(notes)}</p>` : ""}${overdue ? `
            <p class="chore-due">Due <time datetime="${date}">${fullDate(date)}</time></p>` : ""}
            ${state}
          </div>
          <form method="post" action="${wallChoreCompletionPath}">
            <input type="hidden" name="${choreFormFields.definition}" value="${escapeHtml(definition)}">
            <input type="hidden" name="${choreFormFields.date}" value="${escapeHtml(date)}">
            <input type="hidden" name="${choreFormFields.state}" value="${completed ? "open" : "completed"}">
            <button type="submit"${completed ? ' class="undo"' : ""} aria-label="${completed ? "Undo" : "Complete"} ${named}">${completed ? "Undo" : "Complete"}</button>
          </form>
        </li>`;
}

/**
 * The chores page: today's chore occurrences under a heading for today, then, when there are any, the overdue ones
 * under a heading of their own, oldest first, each with the date it was due; each is completed or undone by one
 * press. With neither, the words that there are no chores today. A completion time is written in the household
 * timezone.
 */
export function choresPage(
  occurrences: readonly ChoreOccurrence[], today: string, timezone: string, navigation: Navigation, { error }: { error?: string } = {},
) {
  const completionTime = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" });
  const items = (shown: readonly ChoreOccurrence[]) => `<ul class="chore-occurrences">${shown.map((occurrence) => occurrenceItem(occurrence, today, completionTime)).join("")}
      </ul>`;
  const due = occurrences.filter(({ date }) => date === today);
  const overdue = occurrences.filter(({ date }) => date < today);
  const dueShown = due.length ? items(due) : overdue.length ? "<p>No chores are due today.</p>" : "<p>There are no chores today.</p>";
  return wallFramePage({ title: "Chores", navigation, centre: `
    <header>
      <div>
        <h1>Chores</h1>
      </div>
    </header>
    <section class="chores" aria-labelledby="chores-today">
      <h2 id="chores-today">Today, <time datetime="${today}">${fullDate(today)}</time></h2>
      ${errorMessage(error)}
      ${dueShown}
    </section>${overdue.length ? `
    <section class="chores" aria-labelledby="chores-overdue">
      <h2 id="chores-overdue">Overdue</h2>
      ${items(overdue)}
    </section>` : ""}` });
}

function choices(offered: Record<string, string>, chosen: string) {
  return Object.entries(offered).map(([value, label]) =>
    `<option value="${value}"${value === chosen ? " selected" : ""}>${label}</option>`).join("\n          ");
}

/**
 * The chores page of administration: every chore definition with its assignment and its schedule in words, and the
 * form that adds one, holding the draft given when it was refused. Every schedule control is shown as the server
 * sends the form, and only the ones the chosen schedule asks for are read.
 */
export function choreDefinitionsPage(
  definitions: readonly ChoreDefinition[], today: string, { draft = emptyChoreDraft, error }: { draft?: ChoreDraft; error?: string } = {},
) {
  const current = definitions.filter(({ archivedOn }) => archivedOn === undefined);
  const archived = definitions.filter(({ archivedOn }) => archivedOn !== undefined);
  const described = ({ title, schedule }: ChoreDefinition) =>
    `<span class="chore-title">${escapeHtml(title)}</span> <span class="chore-assignment">${householdAssignment}</span> <span class="chore-schedule">${scheduleWords(schedule)}</span>`;
  const list = current.length ? `<ul class="chore-definitions" aria-labelledby="chores-current">${current.map((definition) => `
      <li>${described(definition)}${isFinished(definition, today) ? ' <span class="chore-finished">Finished</span>' : ""} <a href="${choresPaths.archive}?${choreArchiveField}=${encodeURIComponent(definition.id)}" aria-label="Archive ${escapeHtml(definition.title)}">Archive</a></li>`).join("")}
    </ul>` : archived.length ? "<p>The household has no current chores.</p>" : "<p>The household has no chores yet.</p>";
  const archivedList = archived.length ? `
    <h2 id="chores-archived">Archived chores</h2>
    <p>An archived chore has no new occurrence after the date it was archived on, and cannot be edited.</p>
    <ul class="chore-definitions" aria-labelledby="chores-archived">${archived.map((definition) => `
      <li>${described(definition)} <span class="chore-archived">Archived <time datetime="${definition.archivedOn}">${fullDate(definition.archivedOn ?? "")}</time></span></li>`).join("")}
    </ul>` : "";
  const fields = choreDefinitionFields;
  return adminPage("Chores", `
    <p>A chore is work that comes round. Each date its schedule falls on has its own chore occurrence, which anyone at a paired wall display can mark completed.</p>
    <h2 id="chores-current">Chore definitions</h2>
    ${list}${archivedList}
    <h2>Add a chore</h2>
    ${errorMessage(error)}
    <form method="post" action="${choresPaths.page}">
      <label>Title<input name="${fields.title}" required maxlength="${choreTitleLimit}" autocomplete="off" value="${escapeHtml(draft.title)}"></label>
      <label>Notes<textarea name="${fields.notes}" maxlength="${choreNotesLimit}" aria-describedby="chore-notes-help">${escapeHtml(draft.notes)}</textarea></label>
      <div id="chore-notes-help" class="help">Optional. Say how the chore is done.</div>
      <label>Schedule<select name="${fields.schedule}">
          ${choices({ once: "Once on a date", daily: "Every day", weekly: "Every week on the weekdays selected" }, draft.schedule)}
        </select></label>
      <label>Date, for a chore scheduled once<input type="date" name="${fields.date}" min="${today}" value="${escapeHtml(draft.date)}" aria-describedby="chore-date-help"></label>
      <div id="chore-date-help" class="help">Today or later.</div>
      <fieldset class="chore-weekdays">
        <legend>Weekdays, for a chore scheduled every week</legend>
        ${weekdayNames.map((weekday) => `<label class="checkbox"><input type="checkbox" name="${fields.weekdays}" value="${weekday}"${
          draft.weekdays.includes(weekday) ? " checked" : ""}>${capitalized(weekday)}</label>`).join("\n        ")}
      </fieldset>
      <p>Assigned to the ${householdAssignment.toLowerCase()} as a shared chore, which one completion covers. A chore scheduled every day or every week starts today.</p>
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

/** The words an archive of a chore already archived is answered with. */
export function alreadyArchivedMessage(title: string) {
  return `${title} is already archived. Nothing was changed.`;
}

/** The answer about a chore definition the household does not have, or about one already archived. */
export function choreNotArchivablePage({ error }: { error?: string } = {}) {
  return adminPage(error ? "Chore already archived" : "Chore not found", `
    ${error ? errorMessage(error) : "<p>That chore is not in the household.</p>"}
    <p class="actions"><a href="${choresPaths.page}">Return to chores</a></p>`);
}
