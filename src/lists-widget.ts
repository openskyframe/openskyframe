// The lists widget (`lists`, titled "Shared list"): one chosen shared list, its name a link to the list's page, its
// count of unchecked items, and its first unchecked items in the manual order, each a control that checks it off and
// returns to the calendar address the widget is on, then how many more there are. Its one option is which list it
// shows, which also tells its widgets apart. It keeps no content while disconnected: the frame shows its title and
// "Unavailable while disconnected", with nothing of the list.
import {
  carriedCalendarView, carryingCalendarView, wallLayoutEditorPath, wallListItemCheckPath, wallListUrl, type CalendarViewAddress,
} from "./browser/wall-addresses.ts";
import { listFormFields, wallFormFields } from "./browser/wall-markup.ts";
import { itemNames, uncheckedCount } from "./lists-view.ts";
import { escapeHtml } from "./page-shell.ts";
import type { SharedList, SharedListSummary } from "./shared-lists.ts";
import type { WidgetExample, WidgetSize, WidgetType } from "./wall-widgets.ts";

/** Where the widget reads the household's lists: the shared lists module, through the household store. */
export interface ListsWidgetSource {
  lists(): readonly SharedListSummary[];
  find(id: string): SharedList | undefined;
}

/** The option that says which list a lists widget shows: a stable wire name, stored in the placement. */
export const listOption = "list";

/** How many unchecked items the widget shows at each size it has: it has none in a row. */
const itemsShown: Partial<Record<WidgetSize, number>> = { small: 1, medium: 3, large: 7 };

export const listsWidgetTitle = "Shared list";

export const deletedListWords = "The list this widget showed was deleted.";
export const noListsWords = "The household has no lists.";
export const noItemsWords = "This list has no items.";
export const everyItemCheckedWords = "Every item of this list is checked.";

/**
 * The check-off control of one item: the same post as the list page's, which returns to the calendar address given.
 * It names the item as the list page's controls do (`itemNames`), and the list. Its address carries the calendar view
 * the widget is on, as every lists address does, so that a page answering it with an error leads back to that view.
 */
function checkOff(list: SharedList, item: { id: string; text: string }, name: string, returnTo: string, view: CalendarViewAddress | undefined) {
  return `<li><form method="post" action="${escapeHtml(carryingCalendarView(wallListItemCheckPath, view))}">`
    + `<input type="hidden" name="${listFormFields.list}" value="${escapeHtml(list.id)}">`
    + `<input type="hidden" name="${listFormFields.item}" value="${escapeHtml(item.id)}">`
    + `<input type="hidden" name="${wallFormFields.returnTo}" value="${escapeHtml(returnTo)}">`
    + `<button type="submit" class="widget-check" aria-label="Check off ${escapeHtml(name)} in ${escapeHtml(list.name)}">`
    + `<span class="widget-check-box"></span><span class="widget-item-text">${escapeHtml(item.text)}</span></button></form></li>`;
}

/**
 * The lists widget, reading the household's lists from the source given. `examples` are the placements the
 * conformance check renders, which name lists of the source it is built with there.
 */
export function listsWidget(source: ListsWidgetSource, examples: readonly WidgetExample[] = []): WidgetType {
  return {
    type: "lists",
    title: listsWidgetTitle,
    fits: { column: { small: 2, medium: 3, large: 5 } },
    repeatableBy: listOption,
    options: [{
      name: listOption, label: "List", kind: "choice", default: "", goneLabel: "Deleted list",
      values: () => source.lists().map(({ id, name }) => ({ value: id, label: name })),
    }],
    available: () => true,
    keptWhileDisconnected: false,
    examples,
    render({ size, options, returnTo }) {
      const chosen = options[listOption] ?? "";
      const list = chosen === "" ? undefined : source.find(chosen);
      if (!list) {
        // Its list is gone, or there is none to show: it says which, and a list that was deleted offers the layout,
        // where another list is chosen for it.
        const noLists = source.lists().length === 0;
        const words = [chosen === "" ? "" : deletedListWords, noLists ? noListsWords : ""].filter(Boolean);
        const settings = chosen === "" ? "" : `<a href="${wallLayoutEditorPath}">Choose a list</a>`;
        return { state: "empty", content: words.map((each) => `<p class="widget-empty">${each}</p>`).join("") + settings };
      }
      const count = itemsShown[size] ?? 0;
      const names = itemNames(list);
      const shown = list.unchecked.slice(0, count);
      const more = list.unchecked.length - shown.length;
      // The list's page carries the calendar view the widget is on, as the navigation bar's link to Lists does.
      const shownView = carriedCalendarView(returnTo.slice(Math.max(0, returnTo.indexOf("?"))));
      const heading = { href: wallListUrl(list.id, shownView), name: `${listsWidgetTitle}: ${list.name}, open the list` };
      const counted = `<p class="widget-list-count">${uncheckedCount(list.unchecked.length)}</p>`;
      if (shown.length === 0) {
        const words = list.checked.length === 0 ? noItemsWords : everyItemCheckedWords;
        return { state: "empty", content: counted + `<p class="widget-empty">${words}</p>`, heading };
      }
      return {
        state: "ready", heading,
        content: counted + `<ol class="widget-list-items">${shown.map((item) => checkOff(list, item, names.get(item.id)?.name ?? item.text, returnTo, shownView)).join("")}</ol>`
          + (more > 0 ? `<p class="widget-list-more">${more} more</p>` : ""),
      };
    },
  };
}
