// Every address of the wall display, declared once.
// Browser source (ADR-0013): the wall scripts are linked with it, and the server's pages and request handling take
// the addresses from here too, so neither side spells one of its own.
import { calendarMonthPattern } from "./calendar-month.ts";
import { isCalendarDate } from "./calendar-date.ts";

/** The root every address of the wall display is under. */
export const wallRootPath = "/wall";
/** Where a wall display starts: the calendar when it is paired, the connect or pairing code page when it is not. */
export const wallPairingPath = wallRootPath;
export const wallConnectPath = wallRootPath + "/connect";

/**
 * The fragment parameter by which the packaged client's setup screen hands the server address it tested and saved to
 * the wall page, whose connect page then connects with it at once (ADR-0011). The fragment is never sent to the server.
 */
export const connectHandoverParameter = "connect";

/** The fragment parameter, and its value, that tell the wall page it is opened by the packaged client (kiosk-link.ts). */
export const clientHandoverMark = { parameter: "client", value: "packaged" } as const;

/** The wall page of the server at `origin`, opened by the packaged client with `origin` handed over to its connect page. */
export function wallHandoverUrl(origin: string) {
  return origin + wallPairingPath + "#" + new URLSearchParams({ [connectHandoverParameter]: origin, [clientHandoverMark.parameter]: clientHandoverMark.value });
}
/** Where a wall display that waits to be paired, or whose pairing code expired, asks for a new code in place of its own. */
export const wallNewPairingCodePath = wallRootPath + "/pairing-code";
/** Answers whether this wall display is paired, waiting for approval, or neither. */
export const wallPairingStatusPath = wallRootPath + "/pairing-status";
export const wallCalendarPath = wallRootPath + "/calendar";
export const wallSnapshotPath = wallRootPath + "/snapshot";
export const wallSnapshotWorkerPath = wallRootPath + "/snapshot-worker.js";
export const wallScriptPath = wallRootPath + "/client.js";
/**
 * The About page, which a paired wall display opens from its navigation bar and an administrator from administration.
 * It is outside the wall's addresses because it is served to both.
 */
export const aboutPath = "/about";
/** The script of the worker that reckons the rounds of the built-in screensaver. */
export const wallFallingWorkerPath = wallRootPath + "/falling-worker.js";
/** The page of the frame that a screensaver plugin runs in, and the plugin's text, which the wall page posts into it. */
export const wallScreensaverFramePath = wallRootPath + "/screensaver/frame";
export const wallScreensaverPluginPath = wallRootPath + "/screensaver/plugin";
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

/**
 * A calendar view as an address of the wall display carries it: a view at its anchor date, which the household paged
 * to, or a kind of view with no date, the calendar's default view of today, which is that kind's view of the
 * household's current date whenever it is used. The month view of today is named
 * by no parameter at all, as the calendar's own address names it.
 */
export type CarriedCalendarView = CalendarViewAddress | { kind: CalendarViewAddress["kind"]; date?: undefined };

/**
 * The calendar view a lists page's address carries: the view the wall last showed, named as the calendar's own
 * address names it, by `month`, by `view` and `date`, or by `view` alone for a kind of view of today, and by nothing
 * for the month of today. The lists pages lead back to it, ask for its snapshot and drop to its disconnected page.
 * Like a return address (`wallCalendarReturnAddress`), it can only ever name the wall calendar on this server: a
 * carried view is read as a view a wall display can show, or a kind of view it can show with no date, or else as the
 * month of today, which carries nothing; every address built from it is the calendar's own path with its parameters.
 * Of a parameter named twice the first is read, as everywhere.
 */
export function carriedCalendarView(query: string): CarriedCalendarView {
  const parameters = namingParameters(query);
  return calendarViewNamed(parameters) ?? calendarViewFollowingToday(parameters) ?? { kind: "month" };
}

/**
 * The calendar view a calendar address on this server shows, such as the one a widget is on. It is read as
 * `carriedCalendarView` reads it, but that a kind of view with a date that is no calendar date is that kind's view of
 * today, which the calendar shows at such an address.
 */
export function calendarViewOf(address: string): CarriedCalendarView {
  const parameters = namingParameters(address.slice(Math.max(0, address.indexOf("?"))));
  return calendarViewNamed(parameters) ?? { kind: namedKind(parameters.view) ?? "month" };
}

/**
 * Meals: the meal plan one week at a time, a meal slot's form, which is posted to its own address, and where the
 * calendar's control posts whether the meal overlay is shown, which returns to the calendar it was pressed on.
 */
export const wallMealsPath = wallRootPath + "/meals";
export const wallMealSlotPath = wallMealsPath + "/slot";
export const wallMealOverlayPath = wallMealsPath + "/overlay";
/**
 * The query parameters of the meals pages: any date of the week a plan shows, and a meal slot's date and slot name.
 * The slot's date is named `meal-date`, never `date`, which names the date of the calendar view the address carries.
 * Every meals address carries that view as a lists address does (carryingCalendarView), so that Calendar, Cancel and
 * every save lead back to it and a lost connection drops to its disconnected page. A slot's form opened from the meal
 * overlay of a calendar view carries the mark `from=calendar` too, and its Save and its Cancel lead to that view in
 * place of the slot's week.
 */
export const weekParameter = "week";
export const mealDateParameter = "meal-date";
export const mealSlotParameter = "slot";
export const fromCalendarMark = { parameter: "from", value: "calendar" } as const;

/**
 * The meal plan for the week that contains a date, or with no date the current week, as This week names it, carrying
 * the calendar view given.
 */
export function wallMealPlanUrl(date: string | undefined, view?: CarriedCalendarView) {
  return carryingCalendarView(date === undefined ? wallMealsPath : wallMealsPath + "?" + new URLSearchParams({ [weekParameter]: date }), view);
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
/**
 * Chores: the chores page, and the address its completion and undo forms are posted to. Each carries the calendar
 * view as a lists address does (carryingCalendarView), so that Calendar and every completion lead back to it and a
 * lost connection drops to its disconnected page.
 */
export const wallChoresPath = wallRootPath + "/chores";
export const wallChoreCompletionPath = wallChoresPath + "/completion";
/**
 * The query parameter of the chores page, and of its completion address, that filters it to one household profile's
 * chore occurrences, by the profile's identity. It filters what is shown and nothing else.
 */
export const choreProfileParameter = "profile";

/** A chores address, the page's or its completion's, filtered to the profile given when one is, before the view it carries. */
export function choresAddress(path: typeof wallChoresPath | typeof wallChoreCompletionPath, profile: string | undefined, view: CarriedCalendarView | undefined) {
  return carryingCalendarView(profile === undefined ? path : path + "?" + new URLSearchParams({ [choreProfileParameter]: profile }), view);
}

/**
 * The form of one meal slot, carrying the calendar view given; opened from the meal overlay of that view, it carries the
 * mark that it was, and leads back to the view.
 */
export function wallMealSlotUrl(date: string, slot: string, view?: CarriedCalendarView, fromCalendar = false) {
  return carryingCalendarView(wallMealSlotPath + "?" + new URLSearchParams({
    [mealDateParameter]: date, [mealSlotParameter]: slot, ...(fromCalendar ? { [fromCalendarMark.parameter]: fromCalendarMark.value } : {}),
  }), view);
}

/** Whether a meal slot's address says its form was opened from the meal overlay of a calendar view: the first `from` is read. */
export function mealSlotOpenedFromCalendar(query: string) {
  return new URLSearchParams(query).get(fromCalendarMark.parameter) === fromCalendarMark.value;
}

/**
 * The kind of view, with no date, that parameters name when they name a kind and no date: `view` alone, or for the
 * month nothing at all. Undefined when they name anything else, a date that is no calendar date included.
 */
function calendarViewFollowingToday({ month, view, date }: NamingParameters): CarriedCalendarView | undefined {
  const kind = namedKind(view);
  if (kind) return date === null ? { kind } : undefined;
  return month === null && view === null && date === null ? { kind: "month" } : undefined;
}

/**
 * The calendar view the disconnected calendar page's address names, besides its mark, as the page returns to it when
 * the server answers again: a view at its date, or a kind of view with no date. On the calendar's own address and the
 * lists, meals, chores and calendar-only addresses, which name the month of today by naming nothing, an address naming
 * nothing is the month of today. The profile filter's address always names a view at its date. Undefined when it names
 * none of these, and the page then returns to the view of the snapshot it kept.
 */
export function disconnectedPageReturnView(path: string, query: string): CarriedCalendarView | undefined {
  const parameters = namingParameters(query);
  const followsToday = calendarViewFollowingToday(parameters);
  const namesNothingOfItsOwn = followsToday?.kind === "month" && path !== wallCalendarPath
    && path !== wallCalendarOnlyPath && !path.startsWith(wallListsPath) && !path.startsWith(wallMealsPath) && !path.startsWith(wallChoresPath);
  return calendarViewNamed(parameters) ?? (namesNothingOfItsOwn ? undefined : followsToday);
}

/** The live calendar that a disconnected calendar page returns to, by that page's address. */
export function calendarReturnedTo(disconnectedUrl: string) {
  const [path, query = ""] = disconnectedUrl.split("?");
  return carriedCalendarUrl(disconnectedPageReturnView(path, query));
}

/** The query that names a carried view: empty for the month of today. */
function carriedViewQuery(view: CarriedCalendarView) {
  return view.date === undefined
    ? view.kind === "month" ? "" : new URLSearchParams({ view: view.kind }).toString()
    : calendarViewQuery(view);
}

/**
 * An address of the wall display that carries the calendar view given: a page's, such as a list's, or one that a
 * control is posted to. The address as it is when no view is given, and for the month of today, which carries nothing.
 */
export function carryingCalendarView(address: string, view: CarriedCalendarView | undefined) {
  const query = view === undefined ? "" : carriedViewQuery(view);
  if (query === "") return address;
  return address + (address.includes("?") ? "&" : "?") + query;
}

/** The calendar a lists page leads back to: the view it carries, or the calendar's own address when it carries none. */
export function carriedCalendarUrl(view: CarriedCalendarView | undefined) {
  return view === undefined ? wallCalendarPath : view.date === undefined ? calendarViewTodayUrl(view.kind) : calendarViewUrl(view);
}

/**
 * What the snapshot request of a page about something other than the calendar, such as a lists page, names: the
 * calendar view its address carries, the view the wall last showed, so that the snapshot it keeps stays of that view,
 * never the month in place of a week, a day or an agenda. A kind of view with no date names its kind alone, and is
 * answered about that kind of view of the household's date when it is asked; the month of today names nothing.
 */
export function carriedSnapshotParameters(view: CarriedCalendarView | undefined): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(view === undefined ? "" : carriedViewQuery(view)));
}

/** The page of one shared list. */
export function wallListUrl(id: string, view?: CarriedCalendarView) {
  return carryingCalendarView(wallListPath + "?" + new URLSearchParams({ [listParameter]: id }), view);
}

/**
 * The lists reply about one list's page, or about the index when no list is named, with or without what it shows.
 * What it shows leads on with the calendar view given.
 */
export function wallListsReplyUrl(id: string | undefined, withContent = false, view?: CarriedCalendarView) {
  const query = new URLSearchParams({
    ...(id === undefined ? {} : { [listParameter]: id }),
    ...(withContent ? { [contentParameter]: "1" } : {}),
  });
  return carryingCalendarView(String(query) === "" ? wallListsReplyPath : wallListsReplyPath + "?" + query, withContent ? view : undefined);
}

/** The form that renames a shared list. */
export function wallListRenameUrl(id: string, view?: CarriedCalendarView) {
  return carryingCalendarView(wallListRenamePath + "?" + new URLSearchParams({ [listParameter]: id }), view);
}

/** The confirmation that removes every checked item of a shared list. */
export function wallListRemoveCheckedUrl(id: string, view?: CarriedCalendarView) {
  return carryingCalendarView(wallListRemoveCheckedPath + "?" + new URLSearchParams({ [listParameter]: id }), view);
}

/** The confirmation that deletes an entire shared list. */
export function wallListDeleteUrl(id: string, view?: CarriedCalendarView) {
  return carryingCalendarView(wallListDeletePath + "?" + new URLSearchParams({ [listParameter]: id }), view);
}

/** The form that edits the text of an item of a shared list. */
export function wallListItemEditUrl(listId: string, itemId: string, view?: CarriedCalendarView) {
  return carryingCalendarView(wallListItemEditPath + "?" + new URLSearchParams({ [listParameter]: listId, [itemParameter]: itemId }), view);
}
/**
 * Where the navigation bar's button turns calendar-only mode on or off, and returns to the calendar it was pressed on.
 * It is posted to with the view of that calendar, as every one-press address is (`onePressPosts`).
 */
export const wallCalendarOnlyPath = wallRootPath + "/calendar-only";
/** Where a button of the filter bar posts one change to the wall display's profile filter, and returns to the calendar view its form names. */
export const wallProfileFilterPath = wallRootPath + "/profile-filter";

/** What a wall page says of a change that was sent, when no answer to it came. */
export const mayNotBeSaved = "The change may not have been saved.";
/**
 * Every address a one-press control of a wall page posts to, with what the disconnected calendar says there when no
 * answer to the post arrived. It never says that nothing was saved: the server may have taken the press before it was
 * lost or fell silent, and the display cannot tell. The service worker answers such a post with that page, and nothing
 * is queued or sent again. Each control's address carries the calendar view that an answered press leads to
 * (carryingCalendarView), which is where that page leads. A new one-press control joins by being added here. The
 * confirmations that remove a list's checked items and that delete a list are among them: they hold no draft, and are
 * pressed once. The administrator password typed for a deletion travels in the post alone, and goes with the page. A
 * form that holds a draft is not among them (`draftPosts`).
 */
export const onePressPosts: Readonly<Record<string, string>> = {
  [wallListItemCheckPath]: mayNotBeSaved,
  [wallListItemUncheckPath]: mayNotBeSaved,
  [wallListItemMoveUpPath]: mayNotBeSaved,
  [wallListItemMoveDownPath]: mayNotBeSaved,
  [wallListItemRemovePath]: mayNotBeSaved,
  [wallListRemoveCheckedPath]: mayNotBeSaved,
  [wallListDeletePath]: mayNotBeSaved,
  [wallChoreCompletionPath]: mayNotBeSaved,
  [wallMealOverlayPath]: mayNotBeSaved,
  [wallCalendarOnlyPath]: mayNotBeSaved,
  [wallProfileFilterPath]: mayNotBeSaved,
};

/**
 * What the disconnected calendar page at this address says of the one-press post it answers, or undefined when it
 * answers none. The confirmations about a list are opened at the path they are posted to: the address one is opened at
 * names its list, while a post names it in the form.
 */
export function unansweredPressWords(path: string, query: string) {
  if (!Object.hasOwn(onePressPosts, path) || new URLSearchParams(query).has(listParameter)) return undefined;
  return onePressPosts[path];
}

/**
 * The layout editor at the wall display, which the navigation bar offers while a wall PIN is set: read it for the
 * editor, post to it for a draft step or a Save that carries the PIN.
 */
export const wallLayoutEditorPath = wallRootPath + "/layout";

/**
 * The addresses of the layout editor's form, whose every step posts the draft, and of the series form, to which the
 * series review posts its save and its Cancel. The other forms that the browser itself posts with something typed into
 * them are not among them, and are left to the browser: the add form, those that create a list and add an item to one, and
 * the confirmation that deletes a series. When no answer to such a
 * post arrives, the service worker has the browser stay on the page with the draft, and tells that page
 * (`unansweredPostMessage`). Nothing is queued or sent again.
 */
export const draftPosts: readonly string[] = [wallLayoutEditorPath, wallEventEditPath];

/** What the service worker sends the wall display's pages when a post to one of `draftPosts` got no answer. */
export const unansweredPostMessage = "openskyframe.unansweredPost";

/**
 * A calendar view as the wall display and the server name it: its kind and its anchor date (YYYY-MM-DD), from which
 * its view period follows. The month view's anchor date is the first of its month; the week view's is any date of
 * its week; the day view's is its one date; the agenda view's is the first date it lists.
 */
export type CalendarViewAddress = { kind: "month" | "week" | "day" | "agenda"; date: string };

/** The value of `view` that names each calendar view other than the month view, which is named by its month alone. */
export const calendarViewKinds = { week: "week", day: "day", agenda: "agenda" } as const;
type NamedKind = keyof typeof calendarViewKinds;

/**
 * How a calendar view is named in the calendar's address, in a snapshot request, in the snapshot reply and the kept
 * snapshot: the month view by its month alone, as before there were other kinds, and every other view by `view`
 * and `date`, its anchor date.
 */
export type CalendarViewParameters = { month: string } | { view: NamedKind; date: string };

export function calendarViewParameters(view: CalendarViewAddress): CalendarViewParameters {
  return view.kind === "month" ? { month: view.date.slice(0, 7) } : { view: view.kind, date: view.date };
}

type NamingParameters = { month?: string | null; view?: string | null; date?: string | null };

function namedKind(view: string | null | undefined): NamedKind | undefined {
  return Object.hasOwn(calendarViewKinds, view ?? "") ? view as NamedKind : undefined;
}

/**
 * The calendar view those parameters name, or undefined when they name none that a wall display can show. A `view`
 * no wall display knows is no view, and the month view is then named by `month` as before there were other kinds.
 */
export function calendarViewNamed(parameters: NamingParameters): CalendarViewAddress | undefined {
  const { month, date } = parameters;
  const kind = namedKind(parameters.view);
  if (kind) return typeof date === "string" && isCalendarDate(date) ? { kind, date } : undefined;
  return typeof month === "string" && calendarMonthPattern.test(month) ? { kind: "month", date: month + "-01" } : undefined;
}

function namingParameters(query: string): NamingParameters {
  const parameters = new URLSearchParams(query);
  return { month: parameters.get("month"), view: parameters.get("view"), date: parameters.get("date") };
}

/**
 * The calendar view an address's query (`?...`) names, or undefined when it names none. With `today`, a query that
 * names a kind of view and no date it can show names that view at `today`.
 */
export function calendarViewInQuery(query: string, today?: string) {
  const parameters = namingParameters(query);
  const kind = namedKind(parameters.view);
  return calendarViewNamed(parameters) ?? (kind && today !== undefined ? { kind, date: today } : undefined);
}

// The value of the calendar's markup hook separates a view's kind from its anchor date with this.
const markSeparator = ":";

/** The value of the calendar's markup hook (`wallHooks.pairedCalendar`) that names the calendar view a live page shows. */
export function calendarViewMark(view: CalendarViewAddress) {
  return view.kind === "month" ? view.date.slice(0, 7) : view.kind + markSeparator + view.date;
}

/** The calendar view a live page's markup hook names. The server writes it, always naming a view a wall display can show. */
export function calendarViewMarked(mark: string): CalendarViewAddress {
  const [kind, date] = mark.split(markSeparator);
  return date === undefined ? { kind: "month", date: mark + "-01" } : { kind: kind as NamedKind, date };
}

function calendarViewQuery(view: CalendarViewAddress) {
  return new URLSearchParams(calendarViewParameters(view)).toString();
}

/** The live calendar view. */
export function calendarViewUrl(view: CalendarViewAddress) {
  return wallCalendarPath + "?" + calendarViewQuery(view);
}

/**
 * The live calendar view of a kind at the household's current date, whatever that is when it is opened: the
 * calendar's own address for the month view, which the wall display opens at startup.
 */
export function calendarViewTodayUrl(kind: CalendarViewAddress["kind"]) {
  return kind === "month" ? wallCalendarPath : wallCalendarPath + "?" + new URLSearchParams({ view: kind });
}

/**
 * How the address of an event page, and of the add form, names its return view: the calendar view it leads back to.
 * `month` is always there, the month that contains the view's anchor date, so that a reader of `month` alone keeps
 * working; a view other than the month view adds its `view` and `date`.
 */
export function returnViewParameters(view: CalendarViewAddress): Record<string, string> {
  return { month: view.date.slice(0, 7), ...calendarViewParameters(view) };
}

/**
 * The return view an event page's address, or an add form's fields, name: the view `view` and `date` name, or the
 * month view of `month` when they name none that a wall display can show, as before there were other views.
 * `month` is a month the caller has already read (YYYY-MM).
 */
export function returnViewNamed(month: string, { view, date }: { view?: string | null; date?: string | null }): CalendarViewAddress {
  return calendarViewNamed({ view, date }) ?? { kind: "month", date: month + "-01" };
}

/**
 * The return view of an event page as the wall display's script reads it: the view the page names, or else the
 * month view of the month it names.
 */
export function returnViewOf({ month, returnView }: { month: string; returnView?: CalendarViewAddress }): CalendarViewAddress {
  return returnView ?? { kind: "month", date: month + "-01" };
}

/** The add form opened from a calendar view, which it returns to and whose anchor date it starts on. */
export function newWallEventUrl(view: CalendarViewAddress) {
  return newWallEventPath + "?" + new URLSearchParams(returnViewParameters(view));
}

/**
 * The disconnected calendar page that a calendar view drops to, which returns to that view when the server answers
 * again: a kind of view with no date returns to that kind's view of the household's date then. The page shows the
 * snapshot the wall display keeps, whichever view it is of.
 */
export function disconnectedCalendarViewUrl(view?: CarriedCalendarView) {
  return carryingCalendarView(wallCalendarPath + "?" + disconnectedCalendarMark.parameter + "=" + disconnectedCalendarMark.value, view);
}

/** Whether an address is that of the disconnected calendar page, as a calendar view or another page drops to it. */
export function isDisconnectedCalendarUrl(url: string) {
  return url.startsWith(disconnectedCalendarViewUrl());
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
 * A page about one saved event, reached from a calendar view, its return view. A page about an occurrence of a
 * series also carries the date that identifies the occurrence (YYYY-MM-DD): its original start date in the event
 * timezone, wherever the occurrence has since been moved. A page that changes or deletes carries the scope of the
 * change too.
 */
export function wallEventUrl(path: string, id: string, returnView: CalendarViewAddress, occurrence?: string, scope?: ChangeScope) {
  return path + "?" + new URLSearchParams({
    event: id, ...returnViewParameters(returnView),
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
