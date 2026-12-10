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
/** The query parameter of a list's page that names the list. */
export const listParameter = "list";

/** The page of one shared list. */
export function wallListUrl(id: string) {
  return wallListPath + "?" + new URLSearchParams({ [listParameter]: id });
}
/** Meals: the meal plan one week at a time, and a meal slot's form, which is posted to its own address. */
export const wallMealsPath = wallRootPath + "/meals";
export const wallMealSlotPath = wallMealsPath + "/slot";
/** The query parameters of the meals pages: any date of the week a plan shows, and a meal slot's date and slot name. */
export const weekParameter = "week";
export const mealDateParameter = "date";
export const mealSlotParameter = "slot";

/** The meal plan for the week that contains a date. */
export function wallMealPlanUrl(date: string) {
  return wallMealsPath + "?" + new URLSearchParams({ [weekParameter]: date });
}

/** The form of one meal slot. */
export function wallMealSlotUrl(date: string, slot: string) {
  return wallMealSlotPath + "?" + new URLSearchParams({ [mealDateParameter]: date, [mealSlotParameter]: slot });
}
/** Chores: the chores page, and the address its completion and undo forms are posted to. */
export const wallChoresPath = wallRootPath + "/chores";
export const wallChoreCompletionPath = wallChoresPath + "/completion";

/** The live month view of one month (YYYY-MM). */
export function wallCalendarUrl(month: string) {
  return wallCalendarPath + "?month=" + month;
}

/** How the calendar's address says that the disconnected calendar page is wanted, whether or not the server answers. */
export const disconnectedCalendarMark = { parameter: "disconnected", value: "1" };

/** The disconnected calendar page for one month (YYYY-MM). */
export function disconnectedCalendarUrl(month: string) {
  return wallCalendarPath + "?" + disconnectedCalendarMark.parameter + "=" + disconnectedCalendarMark.value + "&month=" + month;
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
