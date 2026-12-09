// The meals pages of the wall display: the meal plan for one week, a main screen of the wall frame with the
// navigation bar, and a meal slot's form, which holds one line of text. Both are drawn with the one stylesheet and no
// style of their own; every form is sent by the browser and works without scripts.
import { adminPage, errorMessage } from "./admin-view.ts";
import { wallMealPlanUrl, wallMealSlotUrl, wallMealsPath, wallScriptPath } from "./browser/wall-addresses.ts";
import { mealFormFields, wallFormFields } from "./browser/wall-markup.ts";
import { largestEntryLength, weekOf, type EntryRefusal, type MealSlotName, type MealSlotState, type MealWeek } from "./meal-plan.ts";
import type { NavigationDestination } from "./navigation-bar.ts";
import { escapeHtml } from "./page-shell.ts";
import { wallFramePage, type WallFrame } from "./wall-frame.ts";

/** The navigation bar's destination for Meals, the main screen of the meal plan. */
export const mealsDestination: NavigationDestination = {
  name: "meals", label: "Meals", address: wallMealsPath, order: 30, turnedOn: () => true,
};

const slotLabels: Record<MealSlotName, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snack" };
const dayLabel = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
const fullDateLabel = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

function dateLabel(date: string, format = dayLabel) {
  return format.format(new Date(`${date}T00:00:00Z`));
}

/** The words a refused entry is shown with. */
export function entryRefusalMessage(refusal: EntryRefusal) {
  switch (refusal) {
    case "line-break": return "Enter the meal entry on one line.";
    case "length": return `Enter a meal entry of up to ${largestEntryLength} characters.`;
  }
}

export const changedSlotMessage = "Another wall display changed this meal slot. Review the current meal entry before saving yours.";
export const clearedSlotMessage = "Another wall display cleared this meal slot, which is now empty. Save to plan your meal entry in it.";

type Navigation = WallFrame["navigation"];

/**
 * The week of the meal plan: its seven dates from Sunday, each with its four meal slots in order, today marked. Each
 * slot is a link to its form, named by its date, its slot name and its entry, or "Empty" when it has none.
 */
export function mealPlanPage(week: MealWeek, today: string, navigation: Navigation) {
  const days = week.map(({ date, slots }) => {
    const dateId = `meal-date-${date}`;
    const isToday = date === today;
    const links = slots.map(({ name, entry }) => {
      const slotId = `meal-slot-${date}-${name}`;
      const shown = entry === undefined ? '<span class="meal-entry empty">Empty</span>' : `<span class="meal-entry">${escapeHtml(entry)}</span>`;
      return `
          <li><a id="${slotId}" href="${escapeHtml(wallMealSlotUrl(date, name))}" aria-labelledby="${dateId} ${slotId}"><span class="meal-slot-name">${slotLabels[name]}</span> ${shown}</a></li>`;
    }).join("");
    return `
      <section class="meal-day${isToday ? " today" : ""}" aria-labelledby="${dateId}">
        <h2 id="${dateId}"><time datetime="${date}"${isToday ? ' aria-current="date"' : ""}>${dateLabel(date)}</time>${isToday ? ' <span class="today-label">Today</span>' : ""}</h2>
        <ul class="meal-slots">${links}
        </ul>
      </section>`;
  }).join("");
  return wallFramePage({ title: "Meals", navigation, centre: `
    <header>
      <div>
        <h1>Meals</h1>
        <p class="access">Week of ${dateLabel(week[0].date, fullDateLabel)}</p>
      </div>
    </header>
    <div class="meal-plan">${days}
    </div>` });
}

/** What the slot form holds: the text as typed, and the revision the slot had when the form was given it. */
export interface MealDraft {
  typed: string;
  revision: string;
}

/**
 * A meal slot's form: one line of text and the slot's revision, with Cancel back to the slot's week. After a stale
 * save it shows the entry as it is now for review, or that the slot is now empty, above the draft as typed.
 */
export function mealSlotPage(
  date: string, slot: MealSlotName, draft: MealDraft, { error, current }: { error?: string; current?: MealSlotState } = {},
) {
  const review = !current ? "" : current.entry === undefined
    ? `<div class="current-meal"><h2>Current meal entry</h2><p>This meal slot is now empty.</p></div>`
    : `<div class="current-meal"><h2>Current meal entry</h2><p>${escapeHtml(current.entry)}</p></div>`;
  return adminPage(`${slotLabels[slot]} on ${dateLabel(date, fullDateLabel)}`, `
    <p>Meal plan</p>
    ${errorMessage(error)}
    ${review}
    <form method="post" action="${escapeHtml(wallMealSlotUrl(date, slot))}">
      <input type="hidden" name="${wallFormFields.revision}" value="${escapeHtml(draft.revision)}">
      <label>Meal entry<input name="${mealFormFields.entry}" autocomplete="off" aria-describedby="meal-entry-help" value="${escapeHtml(draft.typed)}"></label>
      <div id="meal-entry-help" class="help">One line of up to ${largestEntryLength} characters. Save an empty line to clear this meal slot.</div>
      <button type="submit">Save meal</button>
      <a class="cancel" href="${escapeHtml(wallMealPlanUrl(weekOf(date)[0]))}">Cancel</a>
    </form>`, wallScriptPath);
}

/** The answer about an address that names no meal slot: a date that is not a calendar date, or a slot name that is not one of the four. */
export function missingMealSlotPage() {
  return adminPage("Meal slot not found", `
    <p>That address names no meal slot. A meal slot is a calendar date and breakfast, lunch, dinner or snack.</p>
    <p class="actions"><a href="${wallMealsPath}">Return to Meals</a></p>`, wallScriptPath);
}
