// The chores widget (`chores`, titled "Chores"): how many of today's chore occurrences are completed and how many
// are overdue, in words, and in its list sizes the open ones, overdue first and oldest first, then today's by title,
// each with its completion control, which posts the chores page's completion and returns to the calendar address the
// widget is on. What does not fit is a count that leads to the chores page, as its title does. Its one option says
// whose chores it shows: everyone's, the shared chores, or one household profile's, which also tells its widgets
// apart. It keeps no content while disconnected: the frame shows its title and "Unavailable while disconnected", with
// nothing of the chores.
import { choresAddress, calendarViewOf, wallChoreCompletionPath, wallChoresPath } from "./browser/wall-addresses.ts";
import { choreFormFields, wallFormFields } from "./browser/wall-markup.ts";
import { householdDateAt } from "./browser/widget-entries.ts";
import { shortDateWithWeekday } from "./calendar-date.ts";
import { householdAssigneeValue, type ChoreOccurrence, type HouseholdToday } from "./chores.ts";
import { assigneeName, occurrenceName } from "./chores-view.ts";
import { escapeHtml } from "./page-shell.ts";
import type { WidgetExample, WidgetSize, WidgetType } from "./wall-widgets.ts";

/** Where the widget reads the household's chores: the chores module, through the household store. */
export interface ChoresWidgetSource {
  /** The household profiles, in the order they are listed. */
  profiles(): readonly { id: string; name: string }[];
  /** The occurrences the wall display shows on the household's current date, as the chores page shows them. */
  shown(household: HouseholdToday): readonly ChoreOccurrence[];
}

/** The option that says whose chores a chores widget shows: a stable wire name, stored in the placement. */
export const choresShownOption = "shows";
/** Its value for everyone's chores; the shared chores are the chore form's value for the household. */
export const everyoneValue = "everyone";

/**
 * How many open occurrences the widget lists at each size: the smallest lists none, and the others as many as have room
 * in the narrowest region with every one overdue and the line under its title wrapped onto three lines.
 */
const listed: Partial<Record<WidgetSize, number>> = { small: 0, medium: 1, large: 3 };

export const choresWidgetTitle = "Chores";

export const deletedProfileWords = "The household profile this widget showed was deleted.";
export const noChoresWords = "There are no chores today.";
/** What stands in place of today's count above the overdue count when no occurrence is due today. */
export const noneTodayWords = "No chores today";
export const everyChoreCompletedWords = "Every chore today is completed.";

const chores = (count: number) => `${count === 0 ? "No" : count} chore${count === 1 ? "" : "s"}`;

/**
 * The completion control of one open occurrence: the chores page's post, named as the page names it, by the chore's
 * title, its assignee and, for an overdue one, its due date, and returning to the calendar address given. The control
 * shows the title, whose words its name holds as they are shown (WCAG 2.5.3); under it a line says that it is overdue
 * and since when, with its date in short, and its assignee.
 */
function completion(occurrence: ChoreOccurrence, today: string, action: string, returnTo: string) {
  const { definition, title, date } = occurrence;
  const overdue = date < today;
  const assignee = escapeHtml(assigneeName(occurrence.assignee));
  const detail = overdue ? `Overdue, due <time datetime="${date}">${shortDateWithWeekday(date)}</time> · ${assignee}` : assignee;
  return `<li><form method="post" action="${escapeHtml(action)}">`
    + `<input type="hidden" name="${choreFormFields.definition}" value="${escapeHtml(definition)}">`
    + `<input type="hidden" name="${choreFormFields.date}" value="${escapeHtml(date)}">`
    + `<input type="hidden" name="${choreFormFields.state}" value="completed">`
    + `<input type="hidden" name="${wallFormFields.returnTo}" value="${escapeHtml(returnTo)}">`
    + `<button type="submit" class="widget-check" aria-label="Complete ${occurrenceName(occurrence, today)}"><span class="widget-check-box"></span>`
    + `<span class="widget-item-text">${escapeHtml(title)}</span></button></form><p class="widget-chore-detail">${detail}</p></li>`;
}

/**
 * The chores widget, reading the household's chores from the source given. `examples` are the placements the
 * conformance check renders, which name profiles of the source it is built with there.
 */
export function choresWidget(source: ChoresWidgetSource, examples: readonly WidgetExample[] = []): WidgetType {
  return {
    type: "chores",
    title: choresWidgetTitle,
    fits: { column: { small: 2, medium: 3, large: 5 } },
    repeatableBy: choresShownOption,
    options: [{
      name: choresShownOption, label: "Whose chores", kind: "choice", default: everyoneValue, goneLabel: "Deleted profile",
      values: () => [
        { value: everyoneValue, label: "Everyone" }, { value: householdAssigneeValue, label: "Shared chores" },
        ...source.profiles().map(({ id, name }) => ({ value: id, label: name })),
      ],
    }],
    available: () => true,
    keptWhileDisconnected: false,
    examples,
    render({ size, options, now, householdTimezone, returnTo }) {
      const shows = options[choresShownOption] ?? everyoneValue;
      const profile = source.profiles().find(({ id }) => id === shows);
      const view = calendarViewOf(returnTo);
      const page = choresAddress(wallChoresPath, profile?.id, view);
      const label = shows === everyoneValue ? "Everyone" : shows === householdAssigneeValue ? "Shared chores" : profile?.name ?? "Deleted profile";
      const heading = { href: page, name: `${choresWidgetTitle}: ${label}, open the chores page` };
      if (shows !== everyoneValue && shows !== householdAssigneeValue && !profile) {
        return { state: "empty", content: `<p class="widget-empty">${deletedProfileWords}</p>`, heading };
      }
      const today = householdDateAt(now, householdTimezone);
      const household = { today, dateAt: (instant: number) => householdDateAt(instant, householdTimezone) };
      const whose = ({ assignee }: ChoreOccurrence) => shows === everyoneValue
        || (shows === householdAssigneeValue ? assignee.kind === "household" : assignee.kind === "profile" && assignee.id === shows);
      const shown = source.shown(household).filter(whose);
      const isOpen = ({ completedAt, skippedAt }: ChoreOccurrence) => completedAt === undefined && skippedAt === undefined;
      // An occurrence of today that was skipped is no longer needed: it is neither completed nor in today's total.
      const due = shown.filter(({ date, skippedAt }) => date === today && skippedAt === undefined);
      const overdue = shown.filter((occurrence) => occurrence.date < today && isOpen(occurrence)).sort((one, other) => one.date.localeCompare(other.date));
      if (due.length === 0 && overdue.length === 0) return { state: "empty", content: `<p class="widget-empty">${noChoresWords}</p>`, heading };
      const completed = due.filter(({ completedAt }) => completedAt !== undefined).length;
      const counts = `<p class="widget-chores-count">${due.length === 0 ? noneTodayWords : `Today: ${completed} of ${due.length} completed`}</p>`
        + `<p class="widget-chores-count">${chores(overdue.length)} overdue</p>`;
      const count = listed[size] ?? 0;
      if (count === 0) return { state: "ready", content: counts, heading };
      const open = [...overdue, ...due.filter(isOpen)];
      if (open.length === 0) return { state: "ready", content: counts + `<p class="widget-empty">${everyChoreCompletedWords}</p>`, heading };
      const action = choresAddress(wallChoreCompletionPath, undefined, view);
      const more = open.length - Math.min(count, open.length);
      return {
        state: "ready", heading,
        content: counts + `<ol class="widget-list-items">${open.slice(0, count).map((occurrence) => completion(occurrence, today, action, returnTo)).join("")}</ol>`
          + (more > 0 ? `<a class="entries-more" href="${escapeHtml(page)}" aria-label="${more} more in ${escapeHtml(`${choresWidgetTitle}: ${label}`)}, open the chores page">${more} more</a>` : ""),
      };
    },
  };
}
