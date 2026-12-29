// The lists pages of the wall display: the index of the household's shared lists, where a list is created, a list's
// page, where items are added, checked off, unchecked, moved and removed, the forms that rename a list and edit an
// item, the confirmation that removes the checked items, and the one that deletes the list with the administrator
// password. The index and a list's page are main screens of the wall frame with the navigation bar, and the forms
// and the confirmations are sheets;
// all are drawn with the one stylesheet and no style of their own, and every form is sent by the browser and works
// without scripts.
import { createHash } from "node:crypto";
import {
  adminPage, administratorPasswordField, errorMessage, fieldErrorAttributes, pageErrorId, type PageError, wallPasswordRefusalPeriodMessage,
} from "./admin-view.ts";
import {
  wallListItemCheckPath, wallListItemEditUrl, wallListItemMoveDownPath, wallListItemMoveUpPath, wallListItemRemovePath,
  wallListItemsPath, wallListItemUncheckPath, wallListRemoveCheckedPath, wallListRemoveCheckedUrl, wallListRenameUrl, wallListDeletePath,
  wallListDeleteUrl,
  wallListsPath, wallListUrl, wallScriptPath, carryingCalendarView, type CarriedCalendarView,
} from "./browser/wall-addresses.ts";
import { listFormFields, wallHooks } from "./browser/wall-markup.ts";
import type { ListsContent } from "./browser/lists-reply.ts";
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
/** The same for a wall display that never heard what became of a save of its own, which may have made the change. */
export const staleRenameMessageAfterLostAnswer = "This list has changed since you opened this form. Review the current name before saving your changes.";
export const staleItemMessageAfterLostAnswer = "This list has changed since you opened this form. Review the current item before saving your changes.";
/** The words a move or a removal from a page that held an older revision of the list is answered with. */
export const listChangedMessage = "Another wall display changed this list, so nothing was moved or removed. The list is shown as it is now.";
export const invalidListRequestMessage = "The save request is invalid. Try saving again.";

/** How many of a list's items are unchecked, in words, as the index and the lists widget say it. */
export function uncheckedCount(count: number) {
  return `${count} unchecked ${count === 1 ? "item" : "items"}`;
}

type Navigation = WallFrame["navigation"];

/**
 * The error line and the status line of a lists form with a draft, which the wall display's script fills: the error
 * line with what the server said when it refused the draft, and the status line with what the connection allows. On
 * a list's page the status line holds the link back to Lists, hidden, which it offers once the list is gone.
 */
function draftLines(error?: string, { offersLists = false, view }: { offersLists?: boolean; view?: CarriedCalendarView } = {}) {
  const lists = offersLists ? `
        <a href="${escapeHtml(carryingCalendarView(wallListsPath, view))}" ${wallHooks.returnToCalendar} hidden>Return to Lists</a>
      ` : "";
  return `<p class="error" role="alert" id="${pageErrorId}" ${wallHooks.mutationError}${error ? "" : " hidden"}>${escapeHtml(error ?? "")}</p>
      <p ${wallHooks.mutationStatus} role="status" hidden><span></span>${lists}</p>`;
}

/** A part of the index or a list's page that shows the lists, by its name: what the lists reply carries of the page. */
function contentPart(name: string, content: string, element = "div") {
  return `<${element} ${wallHooks.storedContent}="${name}">${content}</${element}>`;
}

/**
 * The revision of what the index shows: every list's name and count of unchecked items, in the order shown. The
 * index is out of date once it is another.
 */
export function listsIndexRevision(lists: readonly SharedListSummary[]) {
  const shown = lists.map(({ id, name, uncheckedCount: count }) => [id, name, count]);
  return createHash("sha256").update(JSON.stringify(shown)).digest("base64url");
}

/**
 * What a lists page's navigation bar says beyond its links: whether the display may edit the calendar, and whether it
 * offers Edit layout, which it does while a wall PIN is set.
 */
export type ListsBarState = { canEdit: boolean; editLayout: boolean };

/**
 * The revision of what a lists page shows, which the lists reply gives and the page is compared with: what its content
 * shows (its list's revision, or the index's), and what its navigation bar says. An open page is out of date, and is
 * replaced when it holds no draft, once any of them changes (#315).
 */
export function listsPageRevision(contentRevision: string, { canEdit, editLayout }: ListsBarState) {
  return `${contentRevision}.${canEdit ? "editable" : "read-only"}.${editLayout ? "edit-layout" : "no-edit-layout"}`;
}

/**
 * What the index shows of the lists, by the name of each part: every list by name, each a link to its page that says
 * how many of its items are unchecked. Each link carries the calendar view the index carries, as every address of the
 * lists pages does.
 */
function indexParts(lists: readonly SharedListSummary[], view?: CarriedCalendarView) {
  return {
    lists: lists.length
      ? `<ul class="shared-lists">${lists.map(({ id, name, uncheckedCount: count }) => `
      <li><a href="${escapeHtml(wallListUrl(id, view))}"><span class="list-name">${escapeHtml(name)}</span> <span class="unchecked-count">${uncheckedCount(count)}</span></a></li>`).join("")}
    </ul>`
      : "<p>The household has no lists yet. Create one by giving it a name.</p>",
  };
}

/** What the lists reply carries of the index: its tab's title and its parts. */
export function listsIndexContent(lists: readonly SharedListSummary[], view?: CarriedCalendarView): ListsContent {
  return { title: "Lists \u00b7 OpenSkyframe", parts: indexParts(lists, view) };
}

/**
 * The index: every shared list by name, each a link to its page that says how many of its items are unchecked, and
 * the form that creates a list, holding the draft given when it was refused. A draft refused for what it holds marks
 * the name field in error (`draftRefused`). Its links and its form carry the calendar view given: the view the wall
 * last showed.
 */
export function listsIndexPage(
  lists: readonly SharedListSummary[], navigation: Navigation,
  { draft, error, draftRefused = false, view, bar }: { draft: ListDraft; error?: string; draftRefused?: boolean; view?: CarriedCalendarView; bar: ListsBarState },
) {
  return wallFramePage({ title: "Lists", navigation, centre: `
    <header>
      <div>
        <h1>Lists</h1>
      </div>
    </header>
    <section class="lists">
      ${contentPart("lists", indexParts(lists, view).lists)}
      <h2>Create a list</h2>
      ${draftLines(error)}
      <form method="post" action="${escapeHtml(carryingCalendarView(wallListsPath, view))}" ${wallHooks.storedForm}="List" ${wallHooks.listsRevision}="${listsPageRevision(listsIndexRevision(lists), bar)}">
        <input type="hidden" name="${listFormFields.requestId}" value="${escapeHtml(draft.requestId)}">
        <label>List name<input name="${listFormFields.name}" required autocomplete="off"${fieldErrorAttributes(draftRefused, "list-name-help")} value="${escapeHtml(draft.typed)}"></label>
        <div id="list-name-help" class="help">Up to ${listNameLength.max} characters. Each list has its own name.</div>
        <button type="submit">Create list</button>
      </form>
    </section>` });
}

/** A whole number as an ordinal: 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st. */
function ordinal(count: number) {
  const tens = count % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ["th", "st", "nd", "rd"][count % 10] ?? "th";
  return `${count}${suffix}`;
}

/**
 * What the controls of each item of a list name it by, by the item's identity, so that no two controls of a list's
 * page, nor of the lists widget, share a name: the item's text alone while no other item of its section has that
 * text, and otherwise the text with the item's place among the items of its section that share it, as "Milk, 2nd".
 * A checked item's name says that it is checked: "Milk, checked", "Milk, checked, 2nd". Its uncheck control says
 * so by its own word, and names it by the rest.
 */
export function itemNames(list: SharedList) {
  const names = new Map<string, { name: string; uncheck?: string }>();
  const taken = new Set<string>();
  const uncheckTaken = new Set<string>();
  /** Gives an item a name, unless another item's control has it already. */
  function give({ id, text, checkedAt }: ListItem, place: string) {
    const checked = checkedAt !== undefined;
    const name = checked ? `${text}, checked${place}` : text + place;
    const uncheck = text + place;
    if (taken.has(name) || (checked && uncheckTaken.has(uncheck))) return false;
    taken.add(name);
    if (checked) uncheckTaken.add(uncheck);
    names.set(id, checked ? { name, uncheck } : { name });
    return true;
  }
  const sections = [list.unchecked, list.checked];
  // Texts no other item of the section has are named first, so that each keeps its plain name. One whose plain name
  // is taken, as by an unchecked item with the text "Milk, checked" beside a checked "Milk", is given a place too.
  const placed = sections.map((items) => items.filter((item) =>
    items.some(({ id, text }) => id !== item.id && text === item.text) || !give(item, "")));
  for (const items of placed) {
    const places = new Map<string, number>();
    for (const item of items) {
      let place = (places.get(item.text) ?? 0) + 1;
      // A place another item's own text already spells, as "Milk, 2nd" does, is passed over.
      while (!give(item, `, ${ordinal(place)}`)) place += 1;
      places.set(item.text, place);
    }
  }
  return names;
}

/** A one-press control of an item, which posts the list, the item and, when given, the revision the page held. */
function itemControl(
  action: string, listId: string, itemId: string, label: string, name: string, revision?: string, view?: CarriedCalendarView,
) {
  return `<form method="post" action="${escapeHtml(carryingCalendarView(action, view))}">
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
 * One item with its controls, each named after the item as `itemNames` gives it: the link to its form; on an
 * unchecked item, a move-up control when an unchecked item is above it and a move-down control when one is below it;
 * a remove control; and the one-press control that turns it over, check off on an unchecked item and uncheck on a
 * checked one. Moves and removals carry the list's revision, so that one from a page drawn before the list changed
 * is refused. A checked item's text is struck through, so that the two are told apart by more than the section they
 * are in.
 */
function itemRow(
  list: SharedList, names: ReturnType<typeof itemNames>, { id, text }: ListItem, neighbours?: Neighbours, view?: CarriedCalendarView,
) {
  const shown = escapeHtml(text);
  const named = names.get(id) ?? { name: text };
  const name = escapeHtml(named.name);
  const [action, label, turnedName] = neighbours
    ? [wallListItemCheckPath, "Check off", name] : [wallListItemUncheckPath, "Uncheck", escapeHtml(named.uncheck ?? named.name)];
  const control = (path: string, words: string, revision?: string) => itemControl(path, list.id, id, words, name, revision, view);
  return `
        <li><span class="item-text">${neighbours ? shown : `<s>${shown}</s>`}</span><a href="${
          escapeHtml(wallListItemEditUrl(list.id, id, view))}" aria-label="Edit ${name}">Edit</a>${
          neighbours?.above ? control(wallListItemMoveUpPath, "Move up", list.revision) : ""}${
          neighbours?.below ? control(wallListItemMoveDownPath, "Move down", list.revision) : ""}${
          control(wallListItemRemovePath, "Remove", list.revision)}${itemControl(action, list.id, id, label, turnedName, undefined, view)}</li>`;
}

/**
 * What a list's page shows of the list, by the name of each part: its name and count of unchecked items, its
 * unchecked items in the manual order, and its checked items, latest checked first, with the way to remove them all.
 * Every link and control carries the calendar view given.
 */
function listParts(list: SharedList, view?: CarriedCalendarView) {
  const last = list.unchecked.length - 1;
  const names = itemNames(list);
  const items = list.unchecked.length
    ? `<ol class="list-items">${list.unchecked.map((item, index) => itemRow(list, names, item, { above: index > 0, below: index < last }, view)).join("")}
      </ol>`
    : list.checked.length ? "<p>Every item of this list is checked.</p>" : "<p>This list has no items yet.</p>";
  return {
    heading: escapeHtml(list.name),
    count: uncheckedCount(list.unchecked.length),
    items: `
      <h2>Unchecked items</h2>
      ${items}
      `,
    checked: !list.checked.length ? "" : `
      <h2>Checked items</h2>
      <ol class="list-items checked-items">${list.checked.map((item) => itemRow(list, names, item, undefined, view)).join("")}
      </ol>
      <a href="${escapeHtml(wallListRemoveCheckedUrl(list.id, view))}">Remove checked items</a>`,
  };
}

/** What the lists reply carries of a list's page: its tab's title and its parts. */
export function listContent(list: SharedList, view?: CarriedCalendarView): ListsContent {
  return { title: list.name + " \u00b7 OpenSkyframe", parts: listParts(list, view) };
}

/**
 * A list's page: its name, its unchecked items in the manual order, the form that adds an item, holding the draft
 * given when it was refused, and its checked items, latest checked first, in a section of their own with the way to
 * remove them all. A draft refused for what it holds marks the item field in error (`draftRefused`). Answering a
 * move or a removal refused because the list changed, it says so under the list's name, before any control. Its
 * links, forms and controls carry the calendar view given: the view the wall last showed.
 */
export function listPage(
  list: SharedList, navigation: Navigation,
  { draft, error, draftRefused = false, changed = false, view, bar }: {
    draft: ListDraft; error?: string; draftRefused?: boolean; changed?: boolean; view?: CarriedCalendarView; bar: ListsBarState;
  },
) {
  const parts = listParts(list, view);
  // The heading's text is a part of its own, so that the page keeps one main heading when the words "Unavailable
  // while disconnected" replace the list's name.
  return wallFramePage({ title: escapeHtml(list.name), navigation, centre: `
    <header>
      <div>
        <h1 ${wallHooks.storedContent}="heading">${parts.heading}</h1>
        <p class="access" ${wallHooks.storedContent}="count">${parts.count}</p>
      </div>${changed ? `
      ${errorMessage(listChangedMessage)}` : ""}
      <nav aria-label="List navigation">
        <a href="${escapeHtml(wallListRenameUrl(list.id, view))}">Rename list</a>
        <a href="${escapeHtml(wallListDeleteUrl(list.id, view))}">Delete list</a>
        <a href="${escapeHtml(carryingCalendarView(wallListsPath, view))}">All lists</a>
      </nav>
    </header>
    <section class="lists">
      ${contentPart("items", parts.items)}
      <h2>Add an item</h2>
      ${draftLines(error, { offersLists: true, view })}
      <form method="post" action="${escapeHtml(carryingCalendarView(wallListItemsPath, view))}" id="add-item" ${wallHooks.storedForm}="Item" ${wallHooks.listsRevision}="${listsPageRevision(list.revision, bar)}">
        <input type="hidden" name="${listFormFields.list}" value="${escapeHtml(list.id)}">
        <input type="hidden" name="${listFormFields.requestId}" value="${escapeHtml(draft.requestId)}">
        <label>Item<input name="${listFormFields.text}" required autocomplete="off"${fieldErrorAttributes(draftRefused, "item-text-help")} value="${escapeHtml(draft.typed)}"></label>
        <div id="item-text-help" class="help">Up to ${itemTextLength.max} characters.</div>
        <button type="submit">Add item</button>
      </form>
      ${contentPart("checked", parts.checked, "section")}
    </section>` });
}

/** The list or the item as it is now, shown for review beside a draft that was refused because the list changed. */
function reviewed(heading: string, text: string) {
  return `
      <h2>${heading}</h2>
      <p>${escapeHtml(text)}</p>
    `;
}

/** The panel of what is reviewed, which the wall display's script fills from a stale change reply: hidden and empty until then. */
function reviewedPanel(content?: string) {
  return content === undefined ? `
    <div ${wallHooks.reviewedEvent} hidden></div>` : `
    <div ${wallHooks.reviewedEvent}>${content}</div>`;
}

/** A list's name as it is now, as the rename form shows it for review: what a stale change reply carries for its panel. */
export function currentNameContent(list: SharedList) {
  return reviewed("Current name", list.name);
}

/** An item's text as it is now, as the item form shows it for review: what a stale change reply carries for its panel. */
export function currentItemContent(item: ListItem) {
  return reviewed("Current item", item.text);
}

/**
 * The form that renames a list, holding the draft and the revision it is saved against. After a save refused
 * because the list changed, the list's current name is shown beside the draft for review. A draft refused for what
 * it holds, or because the list changed, marks the name field in error (`draftRefused`).
 */
export function renameListPage(
  list: SharedList,
  { draft, error, draftRefused = false, stale = false, view }: {
    draft: ListEditDraft; error?: string; draftRefused?: boolean; stale?: boolean; view?: CarriedCalendarView;
  },
) {
  return adminPage("Rename list", `
    ${draftLines(error)}${reviewedPanel(stale ? currentNameContent(list) : undefined)}
    <form method="post" action="${escapeHtml(wallListRenameUrl(list.id, view))}" ${wallHooks.storedForm}="List">
      <input type="hidden" name="${listFormFields.list}" value="${escapeHtml(list.id)}">
      <input type="hidden" name="${listFormFields.revision}" value="${escapeHtml(draft.revision)}">
      <label>List name<input name="${listFormFields.name}" required autocomplete="off"${fieldErrorAttributes(draftRefused, "list-name-help")} value="${escapeHtml(draft.typed)}"></label>
      <div id="list-name-help" class="help">Up to ${listNameLength.max} characters. Each list has its own name.</div>
      <button type="submit">Save name</button>
      <a class="cancel" href="${escapeHtml(wallListUrl(list.id, view))}">Cancel</a>
    </form>`, wallScriptPath);
}

/**
 * The form that edits an item's text, holding the draft and the revision of its list it is saved against. After a
 * save refused because the list changed, the item's current text is shown beside the draft for review. A draft
 * refused for what it holds, or because the list changed, marks the item field in error (`draftRefused`).
 */
export function editItemPage(
  listId: string, item: ListItem,
  { draft, error, draftRefused = false, stale = false, view }: {
    draft: ListEditDraft; error?: string; draftRefused?: boolean; stale?: boolean; view?: CarriedCalendarView;
  },
) {
  return adminPage("Edit item", `
    ${draftLines(error)}${reviewedPanel(stale ? currentItemContent(item) : undefined)}
    <form method="post" action="${escapeHtml(wallListItemEditUrl(listId, item.id, view))}" ${wallHooks.storedForm}="Item">
      <input type="hidden" name="${listFormFields.list}" value="${escapeHtml(listId)}">
      <input type="hidden" name="${listFormFields.item}" value="${escapeHtml(item.id)}">
      <input type="hidden" name="${listFormFields.revision}" value="${escapeHtml(draft.revision)}">
      <label>Item<input name="${listFormFields.text}" required autocomplete="off"${fieldErrorAttributes(draftRefused, "item-text-help")} value="${escapeHtml(draft.typed)}"></label>
      <div id="item-text-help" class="help">Up to ${itemTextLength.max} characters.</div>
      <button type="submit">Save item</button>
      <a class="cancel" href="${escapeHtml(wallListUrl(listId, view))}">Cancel</a>
    </form>`, wallScriptPath);
}

function checkedCount(count: number) {
  return `${count} checked ${count === 1 ? "item" : "items"}`;
}

/**
 * The confirmation that removes every checked item of a list, which says how many there are and holds the list's
 * revision, so that confirming removes exactly the items checked when it was drawn. Cancel returns to the list. It
 * leaves for the disconnected calendar page when the server is lost.
 */
export function removeCheckedPage(list: SharedList, view?: CarriedCalendarView) {
  const count = checkedCount(list.checked.length);
  return adminPage("Remove checked items", `
    <p>Remove the ${count} from ${escapeHtml(list.name)}? They cannot be restored.</p>
    <form method="post" action="${escapeHtml(carryingCalendarView(wallListRemoveCheckedPath, view))}" ${wallHooks.listsConfirmation}>
      <input type="hidden" name="${listFormFields.list}" value="${escapeHtml(list.id)}">
      <input type="hidden" name="${listFormFields.revision}" value="${escapeHtml(list.revision)}">
      <button type="submit">Remove ${count}</button>
      <a class="cancel" href="${escapeHtml(wallListUrl(list.id, view))}">Cancel</a>
    </form>`, wallScriptPath);
}

/** What the confirmation that deletes a list says when the list changed after it was drawn. */
export const staleListDeletionMessage = "Another wall display changed this list. Review it before confirming deletion.";

/**
 * Why the administrator password posted with a list deletion did not authorize it, as the lists pages word it: the
 * password was wrong, a refusal period of this wall display is running with so many minutes left, or another
 * password was being checked.
 */
export type ListDeletionRefusal = { reason: "wrong" } | { reason: "refusal-period"; minutes: number } | { reason: "busy" };

export function listDeletionRefusalMessage(refusal: ListDeletionRefusal) {
  switch (refusal.reason) {
    case "wrong": return "The administrator password is incorrect. Nothing was deleted.";
    case "refusal-period": return wallPasswordRefusalPeriodMessage(refusal.minutes, "deleted");
    case "busy": return "Another password is being checked. Nothing was deleted. Try again.";
  }
}

/**
 * The confirmation that deletes an entire list: it names the list, says how many items go with it, holds the list's
 * revision, so that a confirmation drawn before the list changed deletes nothing, and asks for the administrator
 * password, which authorizes this one deletion and signs nothing in. Cancel returns to the list. It leaves for the
 * disconnected calendar page when the server is lost, with whatever password was typed: that is no draft to keep.
 * The page's error may be about the password field.
 */
export function deleteListPage(
  list: SharedList, { error, view }: { error?: PageError<typeof listFormFields.password>; view?: CarriedCalendarView } = {},
) {
  const count = list.unchecked.length + list.checked.length;
  const name = escapeHtml(list.name);
  const removes = count
    ? `Delete ${name}? This removes the list and its ${count} ${count === 1 ? "item" : "items"}. None of them can be restored.`
    : `Delete ${name}? The list has no items. It cannot be restored.`;
  return adminPage("Delete list", `
    ${errorMessage(error?.message)}
    <p>${removes}</p>
    <form method="post" action="${escapeHtml(carryingCalendarView(wallListDeletePath, view))}" ${wallHooks.listsConfirmation}>
      <input type="hidden" name="${listFormFields.list}" value="${escapeHtml(list.id)}">
      <input type="hidden" name="${listFormFields.revision}" value="${escapeHtml(list.revision)}">
      ${administratorPasswordField(listFormFields.password, "this deletion", error?.field === listFormFields.password)}
      <button type="submit">Delete list</button>
      <a class="cancel" href="${escapeHtml(wallListUrl(list.id, view))}">Cancel</a>
    </form>`, wallScriptPath);
}

/** The answer about a list the household does not have: it was never there, or it is gone. */
export function missingListPage(view?: CarriedCalendarView) {
  return adminPage("List no longer available", `
    <p>That list is no longer one of the household's lists.</p>
    <p class="actions"><a href="${escapeHtml(carryingCalendarView(wallListsPath, view))}">Return to Lists</a></p>`, wallScriptPath);
}

/** The answer about an item a list does not have: it was never there, or it was removed. */
export function missingItemPage(listId: string, view?: CarriedCalendarView) {
  return adminPage("Item no longer available", `
    <p>That item is no longer on the list.</p>
    <p class="actions"><a href="${escapeHtml(wallListUrl(listId, view))}">Return to the list</a></p>`, wallScriptPath);
}
