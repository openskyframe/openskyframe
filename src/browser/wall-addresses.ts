// Every address of the wall display, declared once.
// Browser source (ADR-0013): the wall scripts are linked with it, and the server's pages and request handling take
// the addresses from here too, so neither side spells one of its own.

/** The root every address of the wall display is under. */
export const wallRootPath = "/wall";
/** Where a wall display starts: the calendar when it is paired, the connect or pairing code page when it is not. */
export const wallPairingPath = wallRootPath;
export const wallConnectPath = wallRootPath + "/connect";
/** Answers whether this wall display is paired, waiting for approval, or neither. */
export const wallPairingStatusPath = wallRootPath + "/pairing-status";
export const wallCalendarPath = wallRootPath + "/calendar";
export const wallSnapshotPath = wallRootPath + "/snapshot";
export const wallSnapshotWorkerPath = wallRootPath + "/snapshot-worker.js";
export const wallScriptPath = wallRootPath + "/client.js";
export const wallEventsPath = wallRootPath + "/events";
export const newWallEventPath = wallEventsPath + "/new";
export const wallEventDetailsPath = wallEventsPath + "/view";
export const wallEventEditPath = wallEventsPath + "/edit";
export const wallEventDeletePath = wallEventsPath + "/delete";
/** Lists: the index of the household's shared lists, which a new list is posted to, a list's page, and where an item is posted. */
export const wallListsPath = wallRootPath + "/lists";
export const wallListPath = wallListsPath + "/view";
export const wallListItemsPath = wallListsPath + "/items";
/** Where one press checks an item off, and where one press unchecks it. */
export const wallListItemCheckPath = wallListItemsPath + "/check";
export const wallListItemUncheckPath = wallListItemsPath + "/uncheck";
/** The form that renames a list, which the new name is posted to, and the form that edits an item's text, likewise. */
export const wallListRenamePath = wallListsPath + "/rename";
export const wallListItemEditPath = wallListItemsPath + "/edit";
/** Where one press moves an item up or down among the unchecked items, and where one press removes an item. */
export const wallListItemMoveUpPath = wallListItemsPath + "/move-up";
export const wallListItemMoveDownPath = wallListItemsPath + "/move-down";
export const wallListItemRemovePath = wallListItemsPath + "/remove";
/** The confirmation that removes every checked item of a list, which the confirmation is posted to. */
export const wallListRemoveCheckedPath = wallListsPath + "/remove-checked";
/** The confirmation that deletes an entire list with the administrator password, which the confirmation is posted to. */
export const wallListDeletePath = wallListsPath + "/delete";
/**
 * The lists reply (lists-reply.ts): the revision of what the index or a list's page shows, which an open one of them
 * asks for to learn whether what it shows has changed, and asked with the content parameter, what it shows. Asked
 * with the list's query parameter, it is about that list's page; without it, about the index.
 */
export const wallListsReplyPath = wallListsPath + "/reply";
/** The query parameter of the lists reply that asks for what the page shows beside its revision. */
export const contentParameter = "content";
/** The query parameter of a list's page that names the list, and of an item's form that names the item. */
export const listParameter = "list";
export const itemParameter = "item";

/** The page of one shared list. */
export function wallListUrl(id: string) {
  return wallListPath + "?" + new URLSearchParams({ [listParameter]: id });
}
/**
 * Meals: the meal plan one week at a time, a meal slot's form, which is posted to its own address, and where the
 * calendar's control posts whether the meal overlay is shown, which returns to the calendar it was pressed on.
 */
export const wallMealsPath = wallRootPath + "/meals";
export const wallMealSlotPath = wallMealsPath + "/slot";
export const wallMealOverlayPath = wallMealsPath + "/overlay";
/**
 * The query parameters of the meals pages: any date of the week a plan shows, a meal slot's date and slot name, and,
 * for a slot form opened from a calendar view, the calendar address its Save and its Cancel return to.
 */
export const weekParameter = "week";
export const mealDateParameter = "date";
export const mealSlotParameter = "slot";
export const returnToParameter = "returnTo";

/** The meal plan for the week that contains a date. */
export function wallMealPlanUrl(date: string) {
  return wallMealsPath + "?" + new URLSearchParams({ [weekParameter]: date });
}

/**
 * The meal plan reply (meal-plan-reply.ts): the revision of a week of the plan, which an open plan page asks for to
 * learn whether its week has changed. Asked with the week parameter it is about the week that contains that date, and
 * without it, as the plan's own address is, about the current week.
 */
export const wallMealPlanReplyPath = wallMealsPath + "/reply";

/** The meal plan reply about the week a plan page's address names, as written there: null names none. */
export function wallMealPlanReplyUrl(week: string | null) {
  return week === null ? wallMealPlanReplyPath : wallMealPlanReplyPath + "?" + new URLSearchParams({ [weekParameter]: week });
}

/** The form of one meal slot, and with a calendar address, the form opened from that calendar view, which returns to it. */
export function wallMealSlotUrl(date: string, slot: string, returnTo?: string) {
  return wallMealSlotPath + "?" + new URLSearchParams({
    [mealDateParameter]: date, [mealSlotParameter]: slot, ...(returnTo === undefined ? {} : { [returnToParameter]: returnTo }),
  });
}

/** The lists reply about one list's page, or about the index when no list is named, with or without what it shows. */
export function wallListsReplyUrl(id: string | undefined, withContent = false) {
  const query = new URLSearchParams({
    ...(id === undefined ? {} : { [listParameter]: id }),
    ...(withContent ? { [contentParameter]: "1" } : {}),
  });
  return String(query) === "" ? wallListsReplyPath : wallListsReplyPath + "?" + query;
}

/** The form that renames a shared list. */
export function wallListRenameUrl(id: string) {
  return wallListRenamePath + "?" + new URLSearchParams({ [listParameter]: id });
}

/** The confirmation that removes every checked item of a shared list. */
export function wallListRemoveCheckedUrl(id: string) {
  return wallListRemoveCheckedPath + "?" + new URLSearchParams({ [listParameter]: id });
}

/** The confirmation that deletes an entire shared list. */
export function wallListDeleteUrl(id: string) {
  return wallListDeletePath + "?" + new URLSearchParams({ [listParameter]: id });
}

/** The form that edits the text of an item of a shared list. */
export function wallListItemEditUrl(listId: string, itemId: string) {
  return wallListItemEditPath + "?" + new URLSearchParams({ [listParameter]: listId, [itemParameter]: itemId });
}
/** Where the navigation bar's button turns calendar-only mode on or off, and returns to the calendar it was pressed on. */
export const wallCalendarOnlyPath = wallRootPath + "/calendar-only";
/**
 * The layout editor at the wall display, which the navigation bar offers while a wall PIN is set: read it for the
 * editor, post to it for a draft step or a Save that carries the PIN.
 */
export const wallLayoutEditorPath = wallRootPath + "/layout";

/** The live month view of one month (YYYY-MM). */
export function wallCalendarUrl(month: string) {
  return wallCalendarPath + "?month=" + month;
}

/**
 * The address a post that names the calendar address it came from is answered with: that address when it is one of
 * the wall calendar's, on this server, whatever it asks of the calendar; otherwise the calendar's default address.
 */
export function wallCalendarReturnAddress(named: string | null) {
  const base = "https://return.invalid";
  if (!named || !named.startsWith("/") || named.startsWith("//")) return wallCalendarPath;
  let address: URL;
  try {
    address = new URL(named, base);
  } catch {
    return wallCalendarPath;
  }
  if (address.origin !== base || address.pathname !== wallCalendarPath || address.hash) return wallCalendarPath;
  return address.pathname + address.search;
}

/** How the calendar's address says that the disconnected calendar page is wanted, whether or not the server answers. */
export const disconnectedCalendarMark = { parameter: "disconnected", value: "1" };

/**
 * The disconnected calendar page for one month (YYYY-MM). Without a month, the page shows the month of the snapshot
 * the wall display keeps.
 */
export function disconnectedCalendarUrl(month?: string) {
  const address = wallCalendarPath + "?" + disconnectedCalendarMark.parameter + "=" + disconnectedCalendarMark.value;
  return month === undefined ? address : address + "&month=" + month;
}

/**
 * A page about one saved event, reached from one month (YYYY-MM). A page about an occurrence of a series also
 * carries the date that identifies the occurrence (YYYY-MM-DD): its original start date in the event timezone,
 * wherever the occurrence has since been moved. A page that changes or deletes carries the scope of the change too.
 */
export function wallEventUrl(path: string, id: string, month: string, occurrence?: string, scope?: ChangeScope) {
  return path + "?" + new URLSearchParams({
    event: id, month,
    ...(occurrence === undefined ? {} : { [occurrenceParameter]: occurrence }),
    ...(scope === undefined ? {} : { [scopeParameter]: scope }),
  });
}

/** The query parameter of a snapshot request and of an event's address that names an occurrence of a series. */
export const occurrenceParameter = "occurrence";

/**
 * The query parameter by which the addresses of "Edit this occurrence" and "Edit entire series" differ, and those
 * of the delete pair: what a change to a series reaches. A form posts the same word in its `scope` field, and a
 * page about an entire series sends `series` with its snapshot request, which is then answered about the series
 * and not about the occurrence the page was reached from.
 */
export const scopeParameter = "scope";
export const changeScopes = { occurrence: "occurrence", series: "series" } as const;
export type ChangeScope = (typeof changeScopes)[keyof typeof changeScopes];
