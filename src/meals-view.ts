// The meals pages of the wall display: the meal plan for one week, a main screen of the wall frame with the
// navigation bar, and a meal slot's form, which holds one line of text. Both are drawn with the one stylesheet and no
// style of their own; every form is sent by the browser and works without scripts.
import { adminPage, fieldErrorAttributes, pageErrorId } from "./admin-view.ts";
import {
  calendarViewOf, carriedCalendarUrl, carryingCalendarView, wallMealOverlayPath, wallMealPlanUrl, wallMealSlotUrl, wallMealsPath, wallScriptPath, type CarriedCalendarView,
} from "./browser/wall-addresses.ts";
import { mealFormFields, wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import { isCalendarDate } from "./browser/calendar-date.ts";
import {
  adjacentWeeks, largestEntryLength, weekOf, weekRevision, type EntryRefusal, type MealSlotName, type MealSlotState, type MealWeek, type ShownMeal,
} from "./meal-plan.ts";
import type { NavigationDestination } from "./navigation-bar.ts";
import { escapeHtml } from "./page-shell.ts";
import { wallFramePage, type WallFrame } from "./wall-frame.ts";

/** The navigation bar's destination for Meals, the main screen of the meal plan. */
export const mealsDestination: NavigationDestination = {
  name: "meals", label: "Meals", address: wallMealsPath, order: 30, turnedOn: () => true,
};

/** The four slots' names as they are shown. */
export const slotLabels: Record<MealSlotName, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snack" };
const dayLabel = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
const fullDateLabel = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

function dateLabel(date: string, format = dayLabel) {
  return format.format(new Date(`${date}T00:00:00Z`));
}

const monthLabel = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" });

/**
 * The name of the meal overlay's toggle: it shows "Meals", and is named apart from the navigation bar's Meals link,
 * which leads to the meal plan, by a name that starts with the word it shows.
 */
export const mealOverlayToggleName = "Meals on the calendar";

/**
 * The meal overlay's control on a calendar view, the same on each: a toggle button that shows Meals, pressed while the
 * overlay is shown, so that it is announced as "Meals on the calendar, toggle button, pressed" or "not pressed". It is
 * a form, which the browser posts with no script: the state it asks for, the opposite of the one shown, and the
 * calendar address it was pressed on, which the answer returns to. The address it is posted to carries that calendar's
 * view, for a press that cannot reach the server. It sits after the view selector in the toolbar's row of controls,
 * short enough, with its gap, for the 122 px that spec #81 keeps there, so that the toolbar stays its fixed 145 px at
 * the reference screen (spec #86 flow-down).
 */
export function mealOverlaySwitch(shown: boolean, returnTo: string) {
  return `<form method="post" action="${escapeHtml(carryingCalendarView(wallMealOverlayPath, calendarViewOf(returnTo)))}" class="meal-overlay-switch">`
    + `<input type="hidden" name="${mealFormFields.overlay}" value="${shown ? "hidden" : "shown"}">`
    + `<input type="hidden" name="${wallFormFields.returnTo}" value="${escapeHtml(returnTo)}">`
    + `<button type="submit" aria-pressed="${shown}" aria-label="${mealOverlayToggleName}">Meals</button></form>`;
}

/**
 * The meal overlay on one date of a calendar view: the date's filled meal slots, in slot order, each its slot name
 * and its meal entry, in a list of its own named Meals, so that a meal is told from an event by its words and its
 * markup. With a calendar view, each is a link to its slot's form, which carries that view and returns to it, and is
 * named with its slot, its entry and the date it is on; without one, as the disconnected calendar snapshot keeps it,
 * there is no link. A date with no filled slot shows nothing.
 */
export function mealOverlayLines(meals: readonly ShownMeal[], date: string, linksBackTo?: CarriedCalendarView) {
  const lines = meals.filter((meal) => meal.date === date).map(({ name, entry }) => {
    const shown = `<span class="meal-slot-name">${slotLabels[name]}</span> <span class="meal-entry">${escapeHtml(entry)}</span>`;
    if (linksBackTo === undefined) return `<li>${shown}</li>`;
    const label = escapeHtml(`${slotLabels[name]}, ${entry}, ${dateLabel(date)}`);
    return `<li><a href="${escapeHtml(wallMealSlotUrl(date, name, linksBackTo, true))}" aria-label="${label}">${shown}</a></li>`;
  });
  return lines.length ? `<ul class="meals" aria-label="Meals">${lines.join("")}</ul>` : "";
}

/**
 * The dates a week covers, from its Sunday to its Saturday: "June 6 to 12, 2027", "May 30 to June 5, 2027" or
 * "December 26, 2027 to January 1, 2028".
 */
export function weekDatesLabel(first: string, last: string) {
  const [from, to] = [first, last].map((date) => {
    const at = new Date(`${date}T00:00:00Z`);
    return { year: at.getUTCFullYear(), month: monthLabel.format(at), day: at.getUTCDate() };
  });
  if (from.year !== to.year) return `${from.month} ${from.day}, ${from.year} to ${to.month} ${to.day}, ${to.year}`;
  if (from.month !== to.month) return `${from.month} ${from.day} to ${to.month} ${to.day}, ${to.year}`;
  return `${from.month} ${from.day} to ${to.day}, ${to.year}`;
}

/** A link to the week that starts on a Sunday, carrying the calendar view given, absent when that Sunday is not a date an address can name. */
function weekLink(sunday: string, label: string, view: CarriedCalendarView | undefined) {
  return isCalendarDate(sunday) ? `<a href="${escapeHtml(wallMealPlanUrl(sunday, view))}">${label}</a>` : "";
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
/** The same for a wall display that never heard what became of a save of its own, which may have made the change. */
export const changedSlotMessageAfterLostAnswer = "This meal slot has changed since you opened this form. Review the current meal entry before saving yours.";
export const clearedSlotMessageAfterLostAnswer = "This meal slot has changed since you opened this form and is now empty. Save to plan your meal entry in it.";

type Navigation = WallFrame["navigation"];

/**
 * The revision of what the meal plan page shows, which the meal plan reply gives and the page is compared with: its
 * week's (weekRevision), and whether the display may edit the calendar, which its navigation bar says, as a lists
 * page's revision holds it (listsPageRevision). An open plan page is out of date once either changes.
 */
export function mealPlanPageRevision(week: MealWeek, canEdit: boolean) {
  return `${weekRevision(week)}.${canEdit ? "editable" : "read-only"}`;
}

/**
 * The week of the meal plan: its seven dates from Sunday, each with its four meal slots in order, today marked. Each
 * slot is a link to its form, named by its date, its slot name and its entry, or "Empty" when it has none. The title
 * and the heading state the dates the week covers, and Previous week, This week and Next week move through the plan;
 * This week names no date, so it leads to the week of the household date when it is pressed. The week carries the
 * page's revision (mealPlanPageRevision), which the wall display's script compares with the meal plan reply's to
 * replace the page once a slot of the week has changed or whether the display may edit (`canEdit`), which its
 * navigation bar says, has. Every meals address on it carries the calendar view its own address carries, `view`.
 */
export function mealPlanPage(week: MealWeek, today: string, navigation: Navigation, canEdit: boolean, view?: CarriedCalendarView) {
  const days = week.map(({ date, slots }) => {
    const dateId = `meal-date-${date}`;
    const isToday = date === today;
    const links = slots.map(({ name, entry }) => {
      const slotId = `meal-slot-${date}-${name}`;
      const shown = entry === undefined ? '<span class="meal-entry empty">Empty</span>' : `<span class="meal-entry">${escapeHtml(entry)}</span>`;
      return `
          <li><a id="${slotId}" href="${escapeHtml(wallMealSlotUrl(date, name, view))}" aria-labelledby="${dateId} ${slotId}"><span class="meal-slot-name">${slotLabels[name]}</span> ${shown}</a></li>`;
    }).join("");
    return `
      <section class="meal-day${isToday ? " today" : ""}" aria-labelledby="${dateId}">
        <h2 id="${dateId}"><time datetime="${date}"${isToday ? ' aria-current="date"' : ""}>${dateLabel(date)}</time>${isToday ? ' <span class="today-label">Today</span>' : ""}</h2>
        <ul class="meal-slots">${links}
        </ul>
      </section>`;
  }).join("");
  const dates = weekDatesLabel(week[0].date, week[6].date);
  const { previous, next } = adjacentWeeks(week[0].date);
  return wallFramePage({ title: `Meals, ${dates}`, navigation, centre: `
    <header>
      <div>
        <h1>Meals, ${dates}</h1>
      </div>
      <nav aria-label="Meal plan navigation">
        <span class="week-steps">
        ${weekLink(previous, "Previous week", view)}
        <a href="${escapeHtml(wallMealPlanUrl(undefined, view))}">This week</a>
        ${weekLink(next, "Next week", view)}
        </span>
      </nav>
    </header>
    <div class="meal-plan" ${wallHooks.mealPlanRevision}="${mealPlanPageRevision(week, canEdit)}">${days}
    </div>` });
}

/** What the slot form holds: the text as typed, and the revision the slot had when the form was given it. */
export interface MealDraft {
  typed: string;
  revision: string;
}

/** A meal slot's entry as it is now, as its form shows it for review: what a stale change reply carries for its panel. */
export function currentMealContent(current: MealSlotState) {
  return `
      <h2>Current meal entry</h2>
      <p>${current.entry === undefined ? "This meal slot is now empty." : escapeHtml(current.entry)}</p>
    `;
}

/**
 * Where a meal slot's form leads back to, by its Cancel and once saved: the slot's week, carrying the calendar view the
 * form's address carries, or, for a form opened from the meal overlay of that view, the view itself.
 */
export function mealSlotReturnUrl(date: string, view: CarriedCalendarView | undefined, fromCalendar: boolean) {
  return fromCalendar ? carriedCalendarUrl(view) : wallMealPlanUrl(weekOf(date)[0], view);
}

/**
 * A meal slot's form: one line of text and the slot's revision, with Cancel back to the slot's week, or, for a form
 * opened from a calendar view's meal overlay, back to that view (mealSlotReturnUrl); its address, to which it is
 * posted, carries the view and the mark of where it was opened from. After a
 * stale save it shows the entry as it is now for review, or that the slot is now empty, above the draft as typed. After
 * a stale save and after an entry that cannot be stored (`draftRefused`) the field is marked as the one the error is about.
 *
 * It joins the wall display's connection module as a form about something else the server stores, which sends its
 * save and keeps the draft while the server is lost: the error line, the status line and the panel of what is reviewed
 * are those of the lists forms, which the script fills from a change reply.
 */
export function mealSlotPage(
  date: string, slot: MealSlotName, draft: MealDraft,
  { error, current, view, fromCalendar = false, draftRefused = false }: {
    error?: string; current?: MealSlotState; view?: CarriedCalendarView; fromCalendar?: boolean; draftRefused?: boolean;
  } = {},
) {
  const review = current ? `
    <div class="current-meal" ${wallHooks.reviewedEvent}>${currentMealContent(current)}</div>` : `
    <div class="current-meal" ${wallHooks.reviewedEvent} hidden></div>`;
  return adminPage(`${slotLabels[slot]} on ${dateLabel(date, fullDateLabel)}`, `
    <p>Meal plan</p>
    <p class="error" role="alert" id="${pageErrorId}" ${wallHooks.mutationError}${error ? "" : " hidden"}>${escapeHtml(error ?? "")}</p>
    <p ${wallHooks.mutationStatus} role="status" hidden><span></span></p>${review}
    <form method="post" action="${escapeHtml(wallMealSlotUrl(date, slot, view, fromCalendar))}" ${wallHooks.storedForm}="Meal slot">
      <input type="hidden" name="${wallFormFields.revision}" value="${escapeHtml(draft.revision)}">
      <label>Meal entry<input name="${mealFormFields.entry}" autocomplete="off"${fieldErrorAttributes(draftRefused, "meal-entry-help")} value="${escapeHtml(draft.typed)}"></label>
      <div id="meal-entry-help" class="help">One line of up to ${largestEntryLength} characters. Save an empty line to clear this meal slot.</div>
      <button type="submit">Save meal</button>
      <a class="cancel" href="${escapeHtml(mealSlotReturnUrl(date, view, fromCalendar))}">Cancel</a>
    </form>`, wallScriptPath);
}

/**
 * The answer about an address that names no meal slot: a date that is not a calendar date, or a slot name that is not
 * one of the four. Return to Meals carries the calendar view the address carries.
 */
export function missingMealSlotPage(view?: CarriedCalendarView) {
  return adminPage("Meal slot not found", `
    <p>That address names no meal slot. A meal slot is a calendar date and breakfast, lunch, dinner or snack.</p>
    <p class="actions"><a href="${escapeHtml(wallMealPlanUrl(undefined, view))}">Return to Meals</a></p>`, wallScriptPath);
}
