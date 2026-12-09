// The lists pages of the wall display: the index of the household's shared lists, where a list is created, and a
// list's page, where items are added, checked off and unchecked. Both are main screens of the wall frame with the
// navigation bar, drawn with the one stylesheet and no style of their own; every form is sent by the browser and
// works without scripts.
import { adminPage, errorMessage } from "./admin-view.ts";
import {
  wallListItemCheckPath, wallListItemsPath, wallListItemUncheckPath, wallListsPath, wallListUrl, wallScriptPath,
} from "./browser/wall-addresses.ts";
import { listFormFields } from "./browser/wall-markup.ts";
import type { NavigationDestination } from "./navigation-bar.ts";
import { escapeHtml } from "./page-shell.ts";
import {
  itemTextLength, largestItemCount, largestListCount, listNameLength, type ListItem, type ListRefusal, type SharedList, type SharedListSummary,
} from "./shared-lists.ts";
import { wallFramePage, type WallFrame } from "./wall-frame.ts";

/** The navigation bar's destination for Lists, the main screen of shared lists. */
export const listsDestination: NavigationDestination = {
  name: "lists", label: "Lists", address: wallListsPath, order: 20, turnedOn: () => true,
};

/** What was typed into a create or add form, with the request identifier the form carries. */
export interface ListDraft {
  requestId: string;
  typed: string;
}

/** The words a refusal is shown with. */
export function listRefusalMessage(refusal: ListRefusal) {
  switch (refusal.reason) {
    case "name-length": return `Enter a list name of ${listNameLength.min} to ${listNameLength.max} characters.`;
    case "name-taken": return `Another list is already named ${refusal.taken}. Choose a name no other list has.`;
    case "largest-list-count": return `The household has the largest number of lists, ${largestListCount}, so no other list can be created.`;
    case "text-length": return `Enter an item of ${itemTextLength.min} to ${itemTextLength.max} characters.`;
    case "largest-item-count": return `This list has the largest number of items, ${largestItemCount}, so no other item can be added.`;
  }
}

export const listConflictMessage = "This form already created a different list. Review the name before creating it again.";
export const itemConflictMessage = "This form already added a different item. Review the text before adding it again.";
export const invalidListRequestMessage = "The save request is invalid. Try saving again.";

function uncheckedCount(count: number) {
  return `${count} unchecked ${count === 1 ? "item" : "items"}`;
}

type Navigation = WallFrame["navigation"];

/**
 * The index: every shared list by name, each a link to its page that says how many of its items are unchecked, and
 * the form that creates a list, holding the draft given when it was refused.
 */
export function listsIndexPage(
  lists: readonly SharedListSummary[], navigation: Navigation, { draft, error }: { draft: ListDraft; error?: string },
) {
  const shown = lists.length
    ? `<ul class="shared-lists">${lists.map(({ id, name, uncheckedCount: count }) => `
      <li><a href="${escapeHtml(wallListUrl(id))}"><span class="list-name">${escapeHtml(name)}</span> <span class="unchecked-count">${uncheckedCount(count)}</span></a></li>`).join("")}
    </ul>`
    : "<p>The household has no lists yet. Create one by giving it a name.</p>";
  return wallFramePage({ title: "Lists", navigation, centre: `
    <header>
      <div>
        <h1>Lists</h1>
      </div>
    </header>
    <section class="lists">
      ${shown}
      <h2>Create a list</h2>
      ${errorMessage(error)}
      <form method="post" action="${wallListsPath}">
        <input type="hidden" name="${listFormFields.requestId}" value="${escapeHtml(draft.requestId)}">
        <label>List name<input name="${listFormFields.name}" required autocomplete="off" aria-describedby="list-name-help" value="${escapeHtml(draft.typed)}"></label>
        <div id="list-name-help" class="help">Up to ${listNameLength.max} characters. Each list has its own name.</div>
        <button type="submit">Create list</button>
      </form>
    </section>` });
}

/**
 * One item with the one-press control that turns it over: a check-off control on an unchecked item, an uncheck
 * control on a checked one, each named after the item. A checked item's text is struck through, so that the two are
 * told apart by more than the section they are in.
 */
function itemRow(listId: string, { id, text }: ListItem, checked: boolean) {
  const shown = escapeHtml(text);
  const [action, label] = checked ? [wallListItemUncheckPath, "Uncheck"] : [wallListItemCheckPath, "Check off"];
  return `
        <li><span class="item-text">${checked ? `<s>${shown}</s>` : shown}</span><form method="post" action="${action}">
          <input type="hidden" name="${listFormFields.list}" value="${escapeHtml(listId)}">
          <input type="hidden" name="${listFormFields.item}" value="${escapeHtml(id)}">
          <button type="submit" aria-label="${label} ${shown}">${label}</button>
        </form></li>`;
}

/**
 * A list's page: its name, its unchecked items in the manual order, the form that adds an item, holding the draft
 * given when it was refused, and its checked items, latest checked first, in a section of their own.
 */
export function listPage(list: SharedList, navigation: Navigation, { draft, error }: { draft: ListDraft; error?: string }) {
  const name = escapeHtml(list.name);
  const items = list.unchecked.length
    ? `<ol class="list-items">${list.unchecked.map((item) => itemRow(list.id, item, false)).join("")}
      </ol>`
    : list.checked.length ? "<p>Every item of this list is checked.</p>" : "<p>This list has no items yet.</p>";
  const checked = !list.checked.length ? "" : `
      <h2>Checked items</h2>
      <ol class="list-items checked-items">${list.checked.map((item) => itemRow(list.id, item, true)).join("")}
      </ol>`;
  return wallFramePage({ title: name, navigation, centre: `
    <header>
      <div>
        <h1>${name}</h1>
        <p class="access">${uncheckedCount(list.unchecked.length)}</p>
      </div>
      <nav aria-label="List navigation">
        <a href="${wallListsPath}">All lists</a>
      </nav>
    </header>
    <section class="lists">
      <h2>Unchecked items</h2>
      ${items}
      <h2>Add an item</h2>
      ${errorMessage(error)}
      <form method="post" action="${wallListItemsPath}" id="add-item">
        <input type="hidden" name="${listFormFields.list}" value="${escapeHtml(list.id)}">
        <input type="hidden" name="${listFormFields.requestId}" value="${escapeHtml(draft.requestId)}">
        <label>Item<input name="${listFormFields.text}" required autocomplete="off" aria-describedby="item-text-help" value="${escapeHtml(draft.typed)}"></label>
        <div id="item-text-help" class="help">Up to ${itemTextLength.max} characters.</div>
        <button type="submit">Add item</button>
      </form>${checked}
    </section>` });
}

/** The answer about a list the household does not have: it was never there, or it is gone. */
export function missingListPage() {
  return adminPage("List no longer available", `
    <p>That list is no longer one of the household's lists.</p>
    <p class="actions"><a href="${wallListsPath}">Return to Lists</a></p>`, wallScriptPath);
}

/** The answer about an item a list does not have: it was never there, or it was removed. */
export function missingItemPage(listId: string) {
  return adminPage("Item no longer available", `
    <p>That item is no longer on the list.</p>
    <p class="actions"><a href="${escapeHtml(wallListUrl(listId))}">Return to the list</a></p>`, wallScriptPath);
}
