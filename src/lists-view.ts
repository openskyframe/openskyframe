// The lists pages of the wall display: the index of the household's shared lists, where a list is created, a list's
// page, where items are added, checked off, unchecked, moved and removed, the forms that rename a list and edit an
// item, and the confirmation that removes the checked items. The index and a list's page are main screens of the
// wall frame with the navigation bar, and the forms and the confirmation are sheets;
// all are drawn with the one stylesheet and no style of their own, and every form is sent by the browser and works
// without scripts.
import { adminPage, errorMessage } from "./admin-view.ts";
import {
  wallListItemCheckPath, wallListItemEditPath, wallListItemEditUrl, wallListItemMoveDownPath, wallListItemMoveUpPath, wallListItemRemovePath,
  wallListItemsPath, wallListItemUncheckPath, wallListRemoveCheckedPath, wallListRemoveCheckedUrl, wallListRenamePath, wallListRenameUrl,
  wallListsPath, wallListUrl, wallScriptPath,
} from "./browser/wall-addresses.ts";
import { listFormFields, wallHooks } from "./browser/wall-markup.ts";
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
/** What was typed into a rename or item form, with the revision of the list the form was rendered from. */
export interface ListEditDraft {
  revision: string;
  typed: string;
}

export const staleRenameMessage = "Another wall display changed this list. Review the current name before saving your changes.";
export const staleItemMessage = "Another wall display changed this list. Review the current item before saving your changes.";
/** The words a move or a removal from a page that held an older revision of the list is answered with. */
export const listChangedMessage = "Another wall display changed this list, so nothing was moved or removed. The list is shown as it is now.";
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

/** A one-press control of an item, which posts the list, the item and, when given, the revision the page held. */
function itemControl(action: string, listId: string, itemId: string, label: string, name: string, revision?: string) {
  return `<form method="post" action="${action}">
          <input type="hidden" name="${listFormFields.list}" value="${escapeHtml(listId)}">
          <input type="hidden" name="${listFormFields.item}" value="${escapeHtml(itemId)}">${revision === undefined ? "" : `
          <input type="hidden" name="${listFormFields.revision}" value="${escapeHtml(revision)}">`}
          <button type="submit" aria-label="${label} ${name}">${label}</button>
        </form>`;
}

/** Where an unchecked item stands among the unchecked items: whether one is above it and whether one is below it. */
interface Neighbours {
  above: boolean;
  below: boolean;
}

/**
 * One item with its controls, each named after the item: the link to its form; on an unchecked item, a move-up
 * control when an unchecked item is above it and a move-down control when one is below it; a remove control; and
 * the one-press control that turns it over, check off on an unchecked item and uncheck on a checked one. Moves and
 * removals carry the list's revision, so that one from a page drawn before the list changed is refused. A checked
 * item's text is struck through, so that the two are told apart by more than the section they are in.
 */
function itemRow(list: SharedList, { id, text }: ListItem, neighbours?: Neighbours) {
  const shown = escapeHtml(text);
  const [action, label] = neighbours ? [wallListItemCheckPath, "Check off"] : [wallListItemUncheckPath, "Uncheck"];
  const control = (path: string, words: string, revision?: string) => itemControl(path, list.id, id, words, shown, revision);
  return `
        <li><span class="item-text">${neighbours ? shown : `<s>${shown}</s>`}</span><a href="${
          escapeHtml(wallListItemEditUrl(list.id, id))}" aria-label="Edit ${shown}">Edit</a>${
          neighbours?.above ? control(wallListItemMoveUpPath, "Move up", list.revision) : ""}${
          neighbours?.below ? control(wallListItemMoveDownPath, "Move down", list.revision) : ""}${
          control(wallListItemRemovePath, "Remove", list.revision)}${control(action, label)}</li>`;
}

/**
 * A list's page: its name, its unchecked items in the manual order, the form that adds an item, holding the draft
 * given when it was refused, and its checked items, latest checked first, in a section of their own with the way to
 * remove them all. Answering a move or a removal refused because the list changed, it says so above the items.
 */
export function listPage(
  list: SharedList, navigation: Navigation, { draft, error, changed = false }: { draft: ListDraft; error?: string; changed?: boolean },
) {
  const name = escapeHtml(list.name);
  const last = list.unchecked.length - 1;
  const items = list.unchecked.length
    ? `<ol class="list-items">${list.unchecked.map((item, index) => itemRow(list, item, { above: index > 0, below: index < last })).join("")}
      </ol>`
    : list.checked.length ? "<p>Every item of this list is checked.</p>" : "<p>This list has no items yet.</p>";
  const checked = !list.checked.length ? "" : `
      <h2>Checked items</h2>
      <ol class="list-items checked-items">${list.checked.map((item) => itemRow(list, item)).join("")}
      </ol>
      <a href="${escapeHtml(wallListRemoveCheckedUrl(list.id))}">Remove checked items</a>`;
  return wallFramePage({ title: name, navigation, centre: `
    <header>
      <div>
        <h1>${name}</h1>
        <p class="access">${uncheckedCount(list.unchecked.length)}</p>
      </div>
      <nav aria-label="List navigation">
        <a href="${escapeHtml(wallListRenameUrl(list.id))}">Rename list</a>
        <a href="${wallListsPath}">All lists</a>
      </nav>
    </header>
    <section class="lists">${changed ? errorMessage(listChangedMessage) : ""}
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

/** The list or the item as it is now, shown for review beside a draft that was refused because the list changed. */
function reviewed(heading: string, text: string) {
  return `
    <div ${wallHooks.reviewedEvent}>
      <h2>${heading}</h2>
      <p>${escapeHtml(text)}</p>
    </div>`;
}

/**
 * The form that renames a list, holding the draft and the revision it is saved against. After a save refused
 * because the list changed, the list's current name is shown beside the draft for review.
 */
export function renameListPage(list: SharedList, { draft, error, stale = false }: { draft: ListEditDraft; error?: string; stale?: boolean }) {
  return adminPage("Rename list", `
    ${errorMessage(error)}${stale ? reviewed("Current name", list.name) : ""}
    <form method="post" action="${wallListRenamePath}">
      <input type="hidden" name="${listFormFields.list}" value="${escapeHtml(list.id)}">
      <input type="hidden" name="${listFormFields.revision}" value="${escapeHtml(draft.revision)}">
      <label>List name<input name="${listFormFields.name}" required autocomplete="off" aria-describedby="list-name-help" value="${escapeHtml(draft.typed)}"></label>
      <div id="list-name-help" class="help">Up to ${listNameLength.max} characters. Each list has its own name.</div>
      <button type="submit">Save name</button>
      <a class="cancel" href="${escapeHtml(wallListUrl(list.id))}">Cancel</a>
    </form>`, wallScriptPath);
}

/**
 * The form that edits an item's text, holding the draft and the revision of its list it is saved against. After a
 * save refused because the list changed, the item's current text is shown beside the draft for review.
 */
export function editItemPage(
  listId: string, item: ListItem, { draft, error, stale = false }: { draft: ListEditDraft; error?: string; stale?: boolean },
) {
  return adminPage("Edit item", `
    ${errorMessage(error)}${stale ? reviewed("Current item", item.text) : ""}
    <form method="post" action="${wallListItemEditPath}">
      <input type="hidden" name="${listFormFields.list}" value="${escapeHtml(listId)}">
      <input type="hidden" name="${listFormFields.item}" value="${escapeHtml(item.id)}">
      <input type="hidden" name="${listFormFields.revision}" value="${escapeHtml(draft.revision)}">
      <label>Item<input name="${listFormFields.text}" required autocomplete="off" aria-describedby="item-text-help" value="${escapeHtml(draft.typed)}"></label>
      <div id="item-text-help" class="help">Up to ${itemTextLength.max} characters.</div>
      <button type="submit">Save item</button>
      <a class="cancel" href="${escapeHtml(wallListUrl(listId))}">Cancel</a>
    </form>`, wallScriptPath);
}

function checkedCount(count: number) {
  return `${count} checked ${count === 1 ? "item" : "items"}`;
}

/**
 * The confirmation that removes every checked item of a list, which says how many there are and holds the list's
 * revision, so that confirming removes exactly the items checked when it was drawn. Cancel returns to the list.
 */
export function removeCheckedPage(list: SharedList) {
  const count = checkedCount(list.checked.length);
  return adminPage("Remove checked items", `
    <p>Remove the ${count} from ${escapeHtml(list.name)}? They cannot be restored.</p>
    <form method="post" action="${wallListRemoveCheckedPath}">
      <input type="hidden" name="${listFormFields.list}" value="${escapeHtml(list.id)}">
      <input type="hidden" name="${listFormFields.revision}" value="${escapeHtml(list.revision)}">
      <button type="submit">Remove ${count}</button>
      <a class="cancel" href="${escapeHtml(wallListUrl(list.id))}">Cancel</a>
    </form>`, wallScriptPath);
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
