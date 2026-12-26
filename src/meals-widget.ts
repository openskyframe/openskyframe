// The meals widget (`meals`, titled "Meals today"): the current household date's filled meal slots in slot order,
// each its slot name and its meal entry, whether the meal overlay is shown or hidden. The whole widget is pressed to
// open the meal plan at the current week. It keeps no content while disconnected: the frame shows its title and
// "Unavailable while disconnected", with nothing of the plan.
import { carriedCalendarView, wallMealPlanUrl } from "./browser/wall-addresses.ts";
import { householdDateAt } from "./browser/widget-entries.ts";
import type { ShownMeal } from "./meal-plan.ts";
import { slotLabels } from "./meals-view.ts";
import { escapeHtml } from "./page-shell.ts";
import type { WidgetExample, WidgetType } from "./wall-widgets.ts";

/** Where the widget reads the household's meals: the meal plan, through the household store. */
export interface MealsWidgetSource {
  /** The filled slots from one date to another, both included, by date and then in slot order. */
  filledSlots(first: string, last: string): readonly ShownMeal[];
}

const title = "Meals today";

/** The meals widget, reading meals from the source given. `examples` are the placements the conformance check renders. */
export function mealsWidget(source: MealsWidgetSource, examples: readonly WidgetExample[] = []): WidgetType {
  return {
    type: "meals",
    title,
    // Both sizes hold all four slots: the large one gives each a longer entry.
    fits: { column: { medium: 3, large: 5 } },
    options: [],
    available: () => true,
    keptWhileDisconnected: false,
    examples,
    render({ now, householdTimezone, returnTo }) {
      const today = householdDateAt(now, householdTimezone);
      const meals = source.filledSlots(today, today);
      // The plan's address with no week in it is the current week at the moment it is pressed. It carries the view
      // the calendar shows, as the navigation bar's Meals does.
      const plan = wallMealPlanUrl(undefined, carriedCalendarView(new URL(returnTo, "https://return.invalid").search));
      const heading = { href: plan, name: `${title}, open the meal plan` };
      if (meals.length === 0) {
        return {
          state: "empty", heading,
          content: `<p class="widget-empty">Nothing planned today.</p><a class="widget-plan-meal" href="${escapeHtml(plan)}">Plan a meal</a>`,
        };
      }
      const lines = meals.map(({ name, entry }) =>
        `<li><span class="meal-slot-name">${slotLabels[name]}</span> <span class="meal-entry">${escapeHtml(entry)}</span></li>`);
      return { state: "ready", heading, content: `<ul class="widget-meals">${lines.join("")}</ul>` };
    },
  };
}
