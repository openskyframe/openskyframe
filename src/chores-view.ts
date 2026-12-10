// The chores pages: the wall display's chores page, a main screen of the wall frame with the navigation bar, where
// today's chore occurrences are completed and undone with one press each, and the chores page of household
// administration, which lists the chore definitions and adds one. All are drawn with the one stylesheet and no style
// of their own; every form is sent by the browser and works without scripts.
import { adminPage, errorMessage } from "./admin-view.ts";
import { wallChoreCompletionPath, wallChoresPath } from "./browser/wall-addresses.ts";
import { choreFormFields } from "./browser/wall-markup.ts";
import {
  choreNotesLimit, choresPaths, choreTitleLimit, type ChoreDefinition, type ChoreDraft, type ChoreOccurrence, type ChoreRefusal,
} from "./chores.ts";
import type { NavigationDestination } from "./navigation-bar.ts";
import { escapeHtml } from "./page-shell.ts";
import { wallFramePage, type WallFrame } from "./wall-frame.ts";

/** The navigation bar's destination for Chores, the chores page. */
export const choresDestination: NavigationDestination = {
  name: "chores", label: "Chores", address: wallChoresPath, order: 10, turnedOn: () => true,
};

/** How every chore definition so far is assigned and scheduled, in words. */
const householdAssignment = "Household";
const everyDaySchedule = "Every day";

const fullDateLabel = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** The words a refused chore definition is shown with. */
export function choreRefusalMessage(refusal: ChoreRefusal) {
  switch (refusal) {
    case "title": return `Enter a title of 1 to ${choreTitleLimit} characters.`;
    case "notes": return `Keep the notes to ${choreNotesLimit} characters.`;
  }
}

export const missingOccurrenceMessage = "That chore is not one of today's chores, so nothing was recorded.";

type Navigation = WallFrame["navigation"];

/** One occurrence: its title, its assignee and its notes, then its state in words and the one control that changes it. */
function occurrenceItem(occurrence: ChoreOccurrence, completionTime: Intl.DateTimeFormat) {
  const { definition, title, notes, date, completedAt } = occurrence;
  const named = `${escapeHtml(title)}, ${householdAssignment}`;
  const completed = completedAt !== undefined;
  const state = completed
    ? `<p class="chore-state">Completed at <time datetime="${new Date(completedAt).toISOString()}">${completionTime.format(completedAt)}</time></p>`
    : '<p class="chore-state">Due today</p>';
  return `
        <li class="chore-occurrence${completed ? " completed" : ""}">
          <div class="chore-text">
            <p class="chore-title">${escapeHtml(title)}</p>
            <p class="chore-assignee">${householdAssignment}</p>${notes ? `
            <p class="notes">${escapeHtml(notes)}</p>` : ""}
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
 * The chores page: today's chore occurrences under a heading for today, each completed or undone by one press, or
 * the words that there are no chores today. A completion time is written in the household timezone.
 */
export function choresPage(
  occurrences: readonly ChoreOccurrence[], today: string, timezone: string, navigation: Navigation, { error }: { error?: string } = {},
) {
  const completionTime = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" });
  const shown = occurrences.length
    ? `<ul class="chore-occurrences">${occurrences.map((occurrence) => occurrenceItem(occurrence, completionTime)).join("")}
      </ul>`
    : "<p>There are no chores today.</p>";
  return wallFramePage({ title: "Chores", navigation, centre: `
    <header>
      <div>
        <h1>Chores</h1>
      </div>
    </header>
    <section class="chores" aria-labelledby="chores-today">
      <h2 id="chores-today">Today, <time datetime="${today}">${fullDateLabel.format(new Date(`${today}T00:00:00Z`))}</time></h2>
      ${errorMessage(error)}
      ${shown}
    </section>` });
}

/**
 * The chores page of administration: every chore definition with its assignment and its schedule in words, and the
 * form that adds one, holding the draft given when it was refused.
 */
export function choreDefinitionsPage(
  definitions: readonly ChoreDefinition[], { draft = { title: "", notes: "" }, error }: { draft?: ChoreDraft; error?: string } = {},
) {
  const list = definitions.length ? `<ul class="chore-definitions">${definitions.map(({ title }) => `
      <li><span class="chore-title">${escapeHtml(title)}</span> <span class="chore-assignment">${householdAssignment}</span> <span class="chore-schedule">${everyDaySchedule}</span></li>`).join("")}
    </ul>` : "<p>The household has no chores yet.</p>";
  return adminPage("Chores", `
    <p>A chore is work that comes round. Each date its schedule falls on has its own chore occurrence, which anyone at a paired wall display can mark completed.</p>
    <h2>Chore definitions</h2>
    ${list}
    <h2>Add a chore</h2>
    ${errorMessage(error)}
    <form method="post" action="${choresPaths.page}">
      <label>Title<input name="title" required maxlength="${choreTitleLimit}" autocomplete="off" value="${escapeHtml(draft.title)}"></label>
      <label>Notes<textarea name="notes" maxlength="${choreNotesLimit}" aria-describedby="chore-notes-help">${escapeHtml(draft.notes)}</textarea></label>
      <div id="chore-notes-help" class="help">Optional. Say how the chore is done.</div>
      <p>Assigned to the ${householdAssignment.toLowerCase()} as a shared chore, which one completion covers, every day from today.</p>
      <button type="submit">Add chore</button>
    </form>
    <p class="actions"><a href="/admin">Return to administration</a></p>`);
}
