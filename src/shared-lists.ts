// Shared lists: the named lists the household keeps together at the wall display, and their items in the list's
// manual order. A list is a name, its items and one revision that every change to it or to any of its items
// replaces. Grocery, to-do and custom lists are names the household gives, and nothing more. This module owns the
// lists and their ordering rules, and knows nothing about pages or wall displays.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TableDeclaration } from "./credential-registry.ts";

/** The length of a list's name and of an item's text, in characters, once trimmed and each run of white space is one space. */
export const listNameLength = { min: 1, max: 80 } as const;
export const itemTextLength = { min: 1, max: 200 } as const;
/** The most lists a household has, and the most items a list has. */
export const largestListCount = 100;
export const largestItemCount = 500;

/** The lists and their items hold no secret. A restored household keeps them, with their order, checks and revisions. */
export const sharedListTables: readonly TableDeclaration[] = [
  { table: "shared_lists", holds: "no-secret", onRestore: "kept" },
  { table: "shared_list_items", holds: "no-secret", onRestore: "kept" },
];

/** A list as the index shows it: its name and how many of its items are unchecked. */
export interface SharedListSummary {
  id: string;
  name: string;
  uncheckedCount: number;
}

export interface ListItem {
  id: string;
  text: string;
  /** When the item was checked, in milliseconds since the epoch, or nothing while it is unchecked. */
  checkedAt?: number;
}

/** One list with its items: the unchecked items in the manual order, and the checked items by when they were checked, latest first. */
export interface SharedList {
  id: string;
  name: string;
  revision: string;
  unchecked: ListItem[];
  checked: ListItem[];
}

/** Why a name or a text as typed is refused. */
export type ListRefusal =
  | { reason: "name-length" }
  | { reason: "name-taken"; taken: string }
  | { reason: "largest-list-count" }
  | { reason: "text-length" }
  | { reason: "largest-item-count" };

/** A name or a text as it is stored: trimmed, on one line, with each run of white space made one space. */
export function normalisedListText(typed: string) {
  return typed.trim().replace(/\s+/g, " ");
}

function lengthWithin(text: string, { min, max }: { min: number; max: number }) {
  const length = [...text].length;
  return length >= min && length <= max;
}

/** Two list names are the same name when they differ only by case. */
function sameName(one: string, other: string) {
  return one.toLocaleLowerCase("en-US") === other.toLocaleLowerCase("en-US");
}

/**
 * The shared lists of the household database. The caller holds each change in its own transaction, with the
 * pairing check, as the household store does; each change here refuses to run outside one.
 */
export function prepareSharedLists(database: DatabaseSync) {
  const readLists = database.prepare(`
    SELECT id, name, (SELECT COUNT(*) FROM shared_list_items WHERE list_id = shared_lists.id AND checked_at IS NULL) AS unchecked
    FROM shared_lists
  `);
  const readList = database.prepare("SELECT id, name, revision FROM shared_lists WHERE id = ?");
  const readItems = database.prepare("SELECT id, text, checked_at FROM shared_list_items WHERE list_id = ? ORDER BY position, id");
  const readItem = database.prepare("SELECT list_id, text, checked_at FROM shared_list_items WHERE id = ?");
  const markItem = database.prepare("UPDATE shared_list_items SET checked_at = ? WHERE id = ?");
  const countItems = database.prepare("SELECT COUNT(*) AS items FROM shared_list_items WHERE list_id = ?");
  const insertList = database.prepare("INSERT INTO shared_lists (id, name, revision) VALUES (?, ?, ?)");
  const insertItem = database.prepare(`
    INSERT INTO shared_list_items (id, list_id, text, position)
    VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM shared_list_items WHERE list_id = ?))
  `);
  const revise = database.prepare("UPDATE shared_lists SET revision = ? WHERE id = ?");
  const writeName = database.prepare("UPDATE shared_lists SET name = ? WHERE id = ?");
  const writeText = database.prepare("UPDATE shared_list_items SET text = ? WHERE id = ?");
  const readOrder = database.prepare("SELECT id, checked_at FROM shared_list_items WHERE list_id = ? ORDER BY position, id");
  const writePosition = database.prepare("UPDATE shared_list_items SET position = ? WHERE id = ?");
  const deleteItem = database.prepare("DELETE FROM shared_list_items WHERE id = ?");
  const deleteChecked = database.prepare("DELETE FROM shared_list_items WHERE list_id = ? AND checked_at IS NOT NULL");
  const deleteItems = database.prepare("DELETE FROM shared_list_items WHERE list_id = ?");
  const deleteList = database.prepare("DELETE FROM shared_lists WHERE id = ?");

  function inTransaction() {
    if (!database.isTransaction) throw new Error("A shared list is changed inside a transaction.");
  }

  /** Every list, by name in alphabetical order without regard to case. */
  function lists(): SharedListSummary[] {
    return readLists.all().map(({ id, name, unchecked }) => {
      if (typeof id !== "string" || typeof name !== "string" || typeof unchecked !== "number") throw new Error("A shared list is invalid.");
      return { id, name, uncheckedCount: unchecked };
    }).sort((one, other) => one.name.localeCompare(other.name, "en-US", { sensitivity: "base" }) || (one.name < other.name ? -1 : 1));
  }

  function find(id: string): SharedList | undefined {
    const row = readList.get(id);
    if (!row) return undefined;
    const { name, revision } = row;
    if (typeof name !== "string" || typeof revision !== "string") throw new Error("A shared list is invalid.");
    const items = readItems.all(id).map(({ id: itemId, text, checked_at: checkedAt }): ListItem => {
      if (typeof itemId !== "string" || typeof text !== "string" || (checkedAt !== null && typeof checkedAt !== "number")) {
        throw new Error("A list item is invalid.");
      }
      return checkedAt === null ? { id: itemId, text } : { id: itemId, text, checkedAt };
    });
    // Items checked at the same moment keep the manual order among themselves.
    const checked = items.filter((item) => item.checkedAt !== undefined).sort((one, other) => (other.checkedAt ?? 0) - (one.checkedAt ?? 0));
    return { id, name, revision, unchecked: items.filter((item) => item.checkedAt === undefined), checked };
  }

  /**
   * Checks an item off at the time given, or unchecks it with none, leaving its place in the manual order alone, so
   * that an unchecked item is back where it was among the unchecked items. An item already as asked stores nothing
   * and keeps the revision; any other change replaces it.
   */
  function mark(listId: string, itemId: string, checkedAt: number | undefined) {
    inTransaction();
    if (!readList.get(listId)) return { status: "missing" } as const;
    const item = readItem.get(itemId);
    if (!item || item.list_id !== listId) return { status: "item-missing" } as const;
    if ((item.checked_at === null) === (checkedAt === undefined)) return { status: "unchanged" } as const;
    markItem.run(checkedAt ?? null, itemId);
    revise.run(randomUUID(), listId);
    return { status: "marked" } as const;
  }

  /**
   * The list and the item a move or a removal is about, from a page that held the revision given: a missing list,
   * then a missing item, then a list that changed since that page was drawn, are answered in that order.
   */
  function current(listId: string, itemId: string, revision: string) {
    const list = readList.get(listId);
    if (!list) return { status: "missing" } as const;
    const item = readItem.get(itemId);
    if (!item || item.list_id !== listId) return { status: "item-missing" } as const;
    if (list.revision !== revision) return { status: "stale" } as const;
    return undefined;
  }

  return {
    lists,
    find,
    /**
     * Creates a list with the identity given, which is the request identifier of the form that asked for it. A
     * second request with that identifier and the same name has created it already; with another name it is a
     * conflict, and nothing is stored.
     */
    create(id: string, typedName: string) {
      inTransaction();
      const name = normalisedListText(typedName);
      if (!lengthWithin(name, listNameLength)) return { status: "refused", refusal: { reason: "name-length" } } as const;
      const existing = find(id);
      if (existing) return existing.name === name ? { status: "created" } as const : { status: "conflict" } as const;
      const stored = lists();
      const taken = stored.find((list) => sameName(list.name, name));
      if (taken) return { status: "refused", refusal: { reason: "name-taken", taken: taken.name } } as const;
      if (stored.length >= largestListCount) return { status: "refused", refusal: { reason: "largest-list-count" } } as const;
      insertList.run(id, name, randomUUID());
      return { status: "created" } as const;
    },
    /**
     * Adds an item with the identity given, which is the request identifier of the form that asked for it, after
     * every other item of the list, and replaces the list's revision. A second request with that identifier and
     * the same text has added it already; with another text, or to another list, it is a conflict.
     */
    addItem(listId: string, id: string, typedText: string) {
      inTransaction();
      if (!readList.get(listId)) return { status: "missing" } as const;
      const text = normalisedListText(typedText);
      if (!lengthWithin(text, itemTextLength)) return { status: "refused", refusal: { reason: "text-length" } } as const;
      const existing = readItem.get(id);
      if (existing) return existing.list_id === listId && existing.text === text ? { status: "added" } as const : { status: "conflict" } as const;
      if (Number(countItems.get(listId)?.items) >= largestItemCount) {
        return { status: "refused", refusal: { reason: "largest-item-count" } } as const;
      }
      insertItem.run(id, listId, text, listId);
      revise.run(randomUUID(), listId);
      return { status: "added" } as const;
    },
    /**
     * Renames a list from a form that held the revision given. A list that changed since then is stale and nothing
     * is stored; a name that is the list's already, once normalised, stores nothing and keeps the revision. A list
     * may take its own name in another case, and no other list's.
     */
    rename(listId: string, revision: string, typedName: string) {
      inTransaction();
      const list = readList.get(listId);
      if (!list) return { status: "missing" } as const;
      if (list.revision !== revision) return { status: "stale" } as const;
      const name = normalisedListText(typedName);
      if (!lengthWithin(name, listNameLength)) return { status: "refused", refusal: { reason: "name-length" } } as const;
      if (name === list.name) return { status: "unchanged" } as const;
      const taken = lists().find((other) => other.id !== listId && sameName(other.name, name));
      if (taken) return { status: "refused", refusal: { reason: "name-taken", taken: taken.name } } as const;
      writeName.run(name, listId);
      revise.run(randomUUID(), listId);
      return { status: "renamed" } as const;
    },
    /**
     * Replaces an item's text from a form that held the revision given, leaving its place in the manual order and
     * its check alone. A list that changed since then is stale and nothing is stored; a text that is the item's
     * already, once normalised, stores nothing and keeps the revision.
     */
    editItem(listId: string, itemId: string, revision: string, typedText: string) {
      inTransaction();
      const list = readList.get(listId);
      if (!list) return { status: "missing" } as const;
      const item = readItem.get(itemId);
      if (!item || item.list_id !== listId) return { status: "item-missing" } as const;
      if (list.revision !== revision) return { status: "stale" } as const;
      const text = normalisedListText(typedText);
      if (!lengthWithin(text, itemTextLength)) return { status: "refused", refusal: { reason: "text-length" } } as const;
      if (text === item.text) return { status: "unchanged" } as const;
      writeText.run(text, itemId);
      revise.run(randomUUID(), listId);
      return { status: "edited" } as const;
    },
    /**
     * Moves an unchecked item from a page that held the revision given: up, to immediately before the nearest
     * unchecked item above it, or down, to immediately after the nearest unchecked item below it. Checked items keep
     * their places relative to each other and to the items that did not move. A checked item, the first unchecked
     * item moved up and the last moved down stay where they are, and nothing is stored.
     */
    move(listId: string, itemId: string, revision: string, direction: "up" | "down") {
      inTransaction();
      const refused = current(listId, itemId, revision);
      if (refused) return refused;
      const order = readOrder.all(listId).map(({ id, checked_at: checkedAt }) => ({ id: String(id), checked: checkedAt !== null }));
      const from = order.findIndex(({ id }) => id === itemId);
      if (order[from].checked) return { status: "unmoved" } as const;
      const step = direction === "up" ? -1 : 1;
      let to = from + step;
      while (to >= 0 && to < order.length && order[to].checked) to += step;
      if (to < 0 || to >= order.length) return { status: "unmoved" } as const;
      const [moved] = order.splice(from, 1);
      // Up, the item goes in at the place of the item it passes. Down, that item has come up a place once the moved
      // item was taken out, so the place it had is the one just after it.
      order.splice(to, 0, moved);
      order.forEach(({ id }, index) => writePosition.run(index + 1, id));
      revise.run(randomUUID(), listId);
      return { status: "moved" } as const;
    },
    /** Removes an item from a page that held the revision given, leaving every other item's place alone. */
    remove(listId: string, itemId: string, revision: string) {
      inTransaction();
      const refused = current(listId, itemId, revision);
      if (refused) return refused;
      deleteItem.run(itemId);
      revise.run(randomUUID(), listId);
      return { status: "removed" } as const;
    },
    /**
     * Removes every checked item from a confirmation that held the revision given, so that exactly the items checked
     * at that revision go, and says how many went. With none checked nothing is stored and the revision is kept.
     */
    removeChecked(listId: string, revision: string) {
      inTransaction();
      const list = readList.get(listId);
      if (!list) return { status: "missing" } as const;
      if (list.revision !== revision) return { status: "stale" } as const;
      const count = Number(deleteChecked.run(listId).changes);
      if (count) revise.run(randomUUID(), listId);
      return { status: "removed", count } as const;
    },
    /**
     * Deletes a list with every one of its items, from a confirmation that held the revision given. Nothing is kept
     * of it: a later change about the list or its items finds it missing.
     */
    delete(listId: string, revision: string) {
      inTransaction();
      const list = readList.get(listId);
      if (!list) return { status: "missing" } as const;
      if (list.revision !== revision) return { status: "stale" } as const;
      deleteItems.run(listId);
      deleteList.run(listId);
      return { status: "deleted" } as const;
    },
    /** Checks an item of a list off at the time given. Checking an item that is checked already stores nothing. */
    check(listId: string, itemId: string, at: number) {
      return mark(listId, itemId, at);
    },
    /** Unchecks an item of a list. Unchecking an item that is not checked stores nothing. */
    uncheck(listId: string, itemId: string) {
      return mark(listId, itemId, undefined);
    },
  };
}
