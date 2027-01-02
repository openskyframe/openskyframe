// The markup a wall page must carry for the wall display's scripts: the half of their agreement with the server
// that is written in HTML. The other half is written in JSON: the snapshot reply (snapshot-reply.ts) and the
// change reply (change-reply.ts).
// Browser source (ADR-0013). The server's markup takes its names from here too, so the two sides cannot drift apart.

/**
 * Every attribute the wall scripts look for or change, by the page that carries it.
 * A test refuses any of these names written anywhere else under src/.
 */
export const wallHooks = {
  // Every page rendered for a paired wall display, on its root element: the display's appearance, its theme ("light"
  // or "dark") and its effects ("full" or "reduced"). The stylesheet draws the page by them; a page without them
  // follows the browser's preferences. The wall scripts set them again from a snapshot reply, and on the disconnected
  // calendar page from the kept snapshot.
  appearanceTheme: "data-theme",
  appearanceEffects: "data-effects",
  // Beside them, set again in the same way: the display's idle settings (idle-settings.ts), what it does when idle
  // ("both", "screensaver" or "dark") and the two times, in minutes. A page without them has the default ones.
  whenIdle: "data-when-idle",
  screensaverAfter: "data-screensaver-after",
  darkAfter: "data-dark-after",
  // Beside them while the display has night hours: their start and end ("22:00") and the household timezone they are in.
  // And on a page as the server sends it, the server's clock then, for a page with no calendar element to say it.
  nightFrom: "data-night-from",
  nightTo: "data-night-to",
  nightTimezone: "data-night-timezone",
  servedAt: "data-served-at",
  // Beside them on a live page, without a value: the display's screensaver is a plugin, which the wall page asks for.
  screensaverPlugin: "data-screensaver-plugin",

  // A calendar view. The calendar element: its value names the view (calendarViewMark in wall-addresses.ts), which for
  // the month view is its month and for another view its kind and anchor date, and its content is the snapshot's calendar.
  pairedCalendar: "data-paired-calendar",
  // On the calendar element: the server's clock when the page was rendered.
  refreshedAt: "data-refreshed-at",
  // On the calendar element: the household timezone, which the time on a screensaver is told in.
  householdTimezone: "data-household-timezone",
  // On the calendar element: compared with the snapshot reply's `revision`.
  calendarRevision: "data-calendar-revision",

  // In the head of a calendar view's page: the script that says the calendar is not shown should the wall script not get
  // as far as showing it (calendar-fallback.ts), which the wall script takes off the page as it undertakes to show the
  // calendar itself, and the template of what it says.
  calendarFallback: "data-calendar-fallback",
  calendarNotShown: "data-calendar-not-shown",

  // On the page of an event form or an event's details: the frame of the calendar view the page leads back to, which the
  // server draws behind the panel that holds them. Its value names the view as `pairedCalendar` does, and so does that of the same hook
  // on the calendar element in it, which has the hooks above beside it. Nothing in it can be used.
  calendarBehind: "data-calendar-behind",
  calendarBehindView: "data-calendar-behind-view",
  // The panel, which holds the page's heading, its messages and its form or the event's details.
  eventPanel: "data-event-panel",
  // On a form that the server rendered holding a draft that was posted, so that closing it keeps the draft.
  draftOpen: "data-draft-open",
  // The script before an event form that shows the form should the wall script not get as far (form-fallback.ts). The wall
  // script takes it off the page as it undertakes to show the form itself.
  formFallback: "data-form-fallback",
  // The line of an event form where the script says that what was typed before is there again.
  draftRestored: "data-draft-restored",

  // Add, edit and delete forms. The form: its value is the word used in status messages ("Saving", "Deleting").
  eventMutation: "data-event-mutation",
  // The add and edit forms, whose timing fields follow the event type.
  eventEditor: "data-event-editor",
  // A group of timing fields: its value is the event type it belongs to.
  eventKind: "data-event-kind",
  // The add form's weekday checkboxes, in the order of the week from Sunday: shown for a weekly series.
  recurrenceWeekdays: "data-recurrence-weekdays",
  // The add form's fields about a series' end. Without a value: the whole group, shown for an event that repeats.
  // With one: the field that belongs to that choice of Ends.
  recurrenceEnd: "data-recurrence-end",
  // The add form's message that some months, or some years, have no occurrence: empty and hidden when the draft
  // has no such month or year.
  monthsWithoutOccurrence: "data-months-without-occurrence",
  // The edit form's fields, hidden once the event no longer exists.
  eventDraft: "data-event-draft",
  // The event as it is now, shown for review and replaced from a stale change reply.
  reviewedEvent: "data-reviewed-event",
  // The status line, holding a `span` for its message.
  mutationStatus: "data-mutation-status",
  // The link inside the status line that is offered when what the form is about no longer exists: back to the
  // calendar from an event's form, and back to Lists from a list's page.
  returnToCalendar: "data-return-to-calendar",
  // The error line, which shows the message of a refused change.
  mutationError: "data-mutation-error",

  // The forms with a draft about something else the server stores: the lists forms (create a list, add an item,
  // rename a list and edit an item) and a meal slot's form. The form: its value is what its messages call what it
  // changes ("List", "Item", "Meal slot"). They share the status line, the error line and the panel of what is
  // reviewed with the calendar's forms. With storedContent, the shared hooks of a form about anything the server
  // stores other than the calendar, which the forms of chores are meant to use too.
  storedForm: "data-stored-form",
  // On the form of the index or of a list's page: the revision of what the page shows, as the lists reply gives it.
  listsRevision: "data-lists-revision",
  // An element that shows a list, or the lists, beside a form's draft: replaced by "Unavailable while disconnected"
  // while the server is lost, and asked for afresh when it answers again. Shared, as storedForm is: meals and chores
  // are meant to mark what their pages show beside a draft with it too.
  storedContent: "data-stored-content",
  // The meal plan's week: its value is the revision of the week the page shows, as the meal plan reply gives it.
  mealPlanRevision: "data-meal-plan-revision",
  // The form of a confirmation about a shared list, which holds no draft: the one that removes the checked items and
  // the one that deletes the list. Such a page leaves for the disconnected calendar page when the server is lost.
  listsConfirmation: "data-lists-confirmation",
  // The chores page's section of today's chores. The page holds no draft: it leaves for the disconnected calendar
  // page of the view its address carries when the server is lost, as a confirmation about a shared list does.
  choresPage: "data-chores-page",
  // The About page as a paired wall display is sent it, which holds no draft and leaves for the disconnected calendar
  // page when the server is lost. The page sent to any other browser carries neither this nor the wall script.
  aboutPage: "data-about-page",

  // The regions around the calendar (wall-layout.ts). A region: its value is the region's name (top, right, bottom,
  // left). Its size: narrow, medium or wide for a side region, short, medium or tall for a top or bottom region.
  region: "data-region",
  regionSize: "data-region-size",
  // A widget in a region: its value is the widget's type. Its units, a whole number, and the state it was rendered in.
  widget: "data-widget",
  // On a widget whose type keeps its content in the disconnected calendar snapshot (kept-regions.ts). Any other widget
  // is kept as its title and "Unavailable while disconnected".
  widgetKept: "data-widget-kept",
  // On a widget whose type keeps no content: its value is the type's title, which is all the disconnected calendar
  // shows of its title, since the title on the page may name what it shows, such as a shared list's name.
  widgetTitle: "data-widget-title",
  widgetUnits: "data-widget-units",
  widgetState: "data-widget-state",
  // The clock widget: its value is the household timezone it shows. Inside it, the time, empty and hidden until the
  // script shows it, and the date, which the server writes.
  clock: "data-clock",
  clockTime: "data-clock-time",
  clockDate: "data-clock-date",
  // On the clock, what it shows: `date` as the server writes it, with no time; then, from the script, `time-and-date`,
  // or `time` when its widget cannot hold the two together, as at a large text size in a widget of one unit, and the
  // date is then said to a screen reader alone.
  clockShows: "data-clock-shows",
  // A calendar widget's list of entries that move with the clock (widget-entries.ts): its value is the household
  // timezone. The number of days it looks ahead, and how many entries it shows.
  entries: "data-entries",
  entriesLookAhead: "data-entries-look-ahead",
  entriesShown: "data-entries-shown",
  // An entry, which is hidden when not shown: its start and end instants in milliseconds and its first household
  // date. Inside it, the label of its day and, but for an all-day entry, the "Now" mark, hidden unless it is in progress.
  entry: "data-entry",
  entryStartsAt: "data-entry-starts-at",
  entryEndsAt: "data-entry-ends-at",
  entryDate: "data-entry-date",
  entryDay: "data-entry-day",
  entryNow: "data-entry-now",
  // Beside the list: the widget's empty state, hidden while an entry is shown, and the agenda's last line, which says
  // how many more of today's entries remain and is hidden when none do.
  entriesEmpty: "data-entries-empty",
  entriesMore: "data-entries-more",

  // A calendar view's toolbar, which stays in sight at the top of what scrolls the calendar. The script keeps the
  // height of any main screen's header in toolbarHeightProperty, and the stylesheet keeps what is scrolled to clear of it.
  toolbar: "data-toolbar",
  // On a calendar view's heading, in half ems of its own type size: the width its full form needs, and, when it has a
  // third form, the width its short form needs (toolbar-heading.ts). The stylesheet shows the longest form that fits.
  headingNeeds: "data-heading-needs",
  shortHeadingNeeds: "data-short-heading-needs",

  // The timed region of the day view and of each date of the week view, which the one stylesheet lays out as a grid
  // of steps (timedRegion below) and no script reads. On the region: the first clock hour it shows. On a block, and on a "N more" entry: the step it
  // starts on, the step it ends on, its column and its group's column count. On an hour's label: the step it starts on.
  firstHour: "data-first-hour",
  startStep: "data-start-step",
  endStep: "data-end-step",
  column: "data-column",
  columns: "data-columns",
  // The week view, which the one stylesheet lays out as a grid of its dates (weekViewHookValues below) and no script
  // reads. On the week: how many lanes its all-day region draws. On a date: its place in the week, counted from 0 on
  // the week's first day. On an entry of the all-day region, and on its "N more" entry: its lane, and how many of
  // the week's dates it spans.
  lanes: "data-lanes",
  dayOfWeek: "data-day-of-week",
  lane: "data-lane",
  days: "data-days",
  // On a day view and a week view while their all-day events scroll away with the hours. The server writes it on each, so
  // that every hour can be reached without the script, which takes it off where those events leave the hours half of the
  // height they share (all-day-room.ts), before the view is on screen.
  allDayScrolls: "data-all-day-scrolls",
  // The month view's "+N more", the first entry of a day's cell that has an event or a meal, hidden while the cell
  // draws all of them (monthCell below).
  moreOnDate: "data-more-on-date",
  // The layout editor, whose script adds a drag handle to each widget of the draft. A region's fieldset: its value is
  // the region's name. A widget of the draft, in order: its value is its name as the editor lists it, and beside it the
  // names of the other regions it can be moved to, separated by spaces.
  layoutRegion: "data-layout-region",
  layoutWidget: "data-layout-widget",
  layoutMovesTo: "data-layout-moves-to",
  // The layout editor at the wall display. Its form: its value is the household's current month (YYYY-MM), which the
  // editor asks the server about and leaves for when the connection is lost. On it, whether the draft it holds
  // differs from the stored layout ("true" or "false"). The status line that says saving is paused, and why.
  wallLayoutEditor: "data-wall-layout-editor",
  layoutDraftChanged: "data-layout-draft-changed",
  layoutEditorStatus: "data-layout-editor-status",
  // Its hidden field that says, with "yes", that a Save of this draft got no answer.
  layoutSaveUnanswered: "data-layout-save-unanswered",

  // Event details. The details element, then what it says about the event it shows.
  eventDetails: "data-event-details",
  detailsEvent: "data-event",
  detailsRevision: "data-revision",
  detailsMonth: "data-month",
  // Only on the details reached from a calendar view other than the month view: the return view's kind and anchor
  // date, as an event page's address names them in `view` and `date`.
  detailsView: "data-view",
  detailsViewDate: "data-view-date",
  detailsCanEdit: "data-can-edit",
  // Only on the details of an occurrence of a series: the date that identifies the occurrence.
  detailsOccurrence: "data-occurrence",

  // Pages shown to a display without access: any kept snapshot is cleared.
  clearCalendarSnapshot: "data-clear-calendar-snapshot",
  // Pairing code page: approval is awaited.
  pairingCode: "data-pairing-code",
  // The status message that says how long the code still lasts, in its last minute. Its value is how many milliseconds
  // the code had left as the page was rendered.
  pairingCodeWarning: "data-pairing-code-warning",
  // The page of a wall display whose code expired: the form that asks for a new one.
  pairingCodeExpired: "data-pairing-code-expired",

  // Disconnected calendar page.
  connectionMessage: "data-connection-message",
  // The time of the last refresh, holding a `time`.
  refresh: "data-refresh",
  retryWall: "data-retry-wall",
  // The calendar element. The script gives it, with the kept snapshot, the name of its view as `pairedCalendar` has it,
  // `refreshedAt`, `householdTimezone` and `displayTimeAtRefreshAttribute`.
  snapshotCalendar: "data-snapshot-calendar",
} as const;

/** The custom property in which the script gives the page the height of its header, a calendar view's toolbar or another main screen's, in px. */
export const toolbarHeightProperty = "--toolbar-height";
/** The custom property in which the script gives the page the height of the navigation bar that floats over its foot, in px. */
export const navigationBarHeightProperty = "--navigation-bar-height";
/** The custom property in which the script gives the page the height of a day view's date, in px, which can stay in place over what the page's centre scrolls. */
export const dayDateHeightProperty = "--day-date-height";
/**
 * On the frame, set by the script alone and so on no page as the server renders it: whether its top and bottom regions
 * are "shown" or "hidden", which the script keeps where a navigation bar wrapped onto more rows leaves the calendar less
 * than its least height (text-size-fit.ts).
 */
export const endRegionsAttribute = "data-end-regions";
/**
 * The lengths of the frame that the script reads to tell whether the window holds the top and bottom regions beside the
 * calendar's least height: the frame's margin, its gap and the calendar's least height in px, and a top or bottom
 * region's height, by its size, in rem.
 */
export const frameLengthProperties = { margin: "--frame-margin", gap: "--frame-gap", calendarHeight: "--calendar-least-height" } as const;
export function endRegionProperty(size: string) {
  return `--end-region-${size}`;
}
/**
 * On the disconnected calendar page's calendar element, set by the script alone and so on no page as the server renders
 * it: the display's own clock at the kept snapshot's refresh.
 */
export const displayTimeAtRefreshAttribute = "data-display-time-at-refresh";
/**
 * The custom properties in which the idle display's script gives its label over a picture the px it is from its middle
 * place, which another minute changes.
 */
export const labelPlaceProperties = { across: "--label-across", down: "--label-down" } as const;
/**
 * The height the week view's tallest date heading needs, which the script keeps on what holds the week view (text-size-fit.ts):
 * the row of headings is the larger of this and its least height.
 */
export const weekHeadingProperty = "--week-date-heading-needed";
/** The room a focus outline takes on each side of what it surrounds: 3 px wide, 3 px from it. */
export const focusOutlineRoom = 6;

/** The height of a day view's all-day events while they stay in place, which the script keeps on the view: what is scrolled to stops clear of them. */
export const allDayHeightProperty = "--all-day-height";

export type WallHook = (typeof wallHooks)[keyof typeof wallHooks];

/**
 * The grid of the timed region (GLOSSARY.md), in the day view and in each date of the week view: a household date's
 * clock cut into steps of a quarter of an hour, numbered from 0 at midnight to 96 at the next. A block is drawn at
 * least one hour, four steps, tall, and in at most six columns, which is the day view's limit and the most any view
 * draws. The hours shown run from 7:00 to 21:00, widened in whole hours to hold every block.
 */
export const timedRegion = { stepMinutes: 15, steps: 96, leastSteps: 4, mostColumns: 6, usualHours: { first: 7, last: 21 } } as const;

/** What a block of the timed region says when its event began on the date before, and when it goes on into the next. */
export const continuesWords = { before: "from the day before", after: "into the next day" } as const;

function fromTo(first: number, last: number) {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

/** Every value the timed region's hooks can carry, for each of them. The stylesheet has a rule for each one. */
export const timedRegionHookValues = {
  [wallHooks.firstHour]: fromTo(0, timedRegion.usualHours.first),
  [wallHooks.startStep]: fromTo(0, timedRegion.steps - 1),
  [wallHooks.endStep]: fromTo(1, timedRegion.steps),
  [wallHooks.column]: fromTo(0, timedRegion.mostColumns - 1),
  [wallHooks.columns]: fromTo(1, timedRegion.mostColumns),
} as const;

/**
 * The limits of the week view: at most two columns of blocks in a date's timed region, at most three lanes in its
 * all-day region, the last of which holds a date's "N more" entry when the date has more entries than that, and
 * the seven dates of a week.
 */
export const weekLimits = { mostColumns: 2, mostLanes: 3, daysInAWeek: 7 } as const;

/**
 * A day's cell in the month view as the server writes it: every entry of its date, of which it draws at most three. A
 * date with more occurrences draws its first two and, as its third entry, "+N more" for the rest. It draws every meal.
 * Each date with an entry or a meal has its "+N more", hidden while it counts none. On a wall page the script
 * (text-size-fit.ts) then draws as many entries and meals as fit the date's week, which shares the calendar's height
 * with the others, and "+N more" for the rest.
 */
export const monthCell = { mostEntries: 3 } as const;

/** How many of a date's entries the server draws, of `count`: all of them, or as many as leave room for "+N more". */
export function writtenEntries(count: number) {
  return count > monthCell.mostEntries ? monthCell.mostEntries - 1 : count;
}

/**
 * The start of the name of a month date's "+N more", for the events and the meals it counts: the words it shows, so
 * that it can be opened by voice (WCAG 2.5.3), then what they count, "+3 more: 1 event and 2 meals".
 */
export function moreOnDateName(events: number, meals: number) {
  const said = [[events, "event"], [meals, "meal"]] as const;
  const counted = said.filter(([count]) => count > 0);
  return `+${events + meals} more: ${(counted.length ? counted : said.slice(0, 1))
    .map(([count, what]) => `${count} ${what}${count === 1 ? "" : "s"}`).join(" and ")}`;
}

/**
 * The height of each week of the month view, which the script keeps on the calendar (text-size-fit.ts): the room
 * between the calendar's weekday headings and its foot, shared by its weeks.
 */
export const monthWeekProperty = "--month-week-height";

/**
 * On a month view's calendar, set by the script alone where it has fitted the weeks (text-size-fit.ts): how each date
 * lays out what it draws. "roomy" is the stylesheet's own spacing. The others stand "+N more" beside the date's number
 * at any width: "beside" at that spacing, "close" at as much less as leaves room for one line, and "numbers" where no
 * line fits under a number. monthSpaceProperty then gives the spacing, and monthRowProperty the height of the number.
 */
export const monthRoomAttribute = "data-month-room";
export type MonthSpacing = "roomy" | "beside" | "close" | "numbers";
/** The room above and under what a date draws. Half as much lies between its lines. */
export const monthSpaceProperty = "--month-space";
export const monthRowProperty = "--month-row";
/**
 * On a date of the month with meals that is too full for text of the usual size, set by the script alone: "small", its
 * events and its meals at the least size they may have, or "one-line", each meal's entry on one line as well.
 */
export const monthTextAttribute = "data-month-text";
export type MonthText = "usual" | "small" | "one-line";
/**
 * On a month view's calendar, set by the script alone where the month would otherwise have too little room in a window in
 * which it never scrolls: "one", the profile filter over it is one row, which scrolls sideways, and the words that say
 * what is hidden are cut to one line.
 */
export const filterRowAttribute = "data-filter-row";
/** On the profile filter's buttons while they scroll sideways, set by the script alone: the ends that they go on past. */
export const goesOnAttribute = "data-goes-on";
/**
 * The windows in which the month never scrolls: 1920 x 1080 and larger at the default text size. In rem, the browser's
 * text size in a media query, so that larger text asks for a larger window.
 */
export const monthNeverScrollsIn = "(width >= 120rem) and (height >= 67.5rem)";

/** The classes of a calendar view's heading's forms, longest first, by which the stylesheet shows one. */
export const headingFormClasses = ["heading-full", "heading-short", "heading-shortest"] as const;

/** The class of each year in the figures of a week's or an agenda's heading, which is not drawn beside a receipt. */
export const headingYearClass = "heading-year";

/** The widest a calendar view's heading form is taken to need, in half ems: wider than any toolbar's row. */
export const mostHeadingNeeds = 80;

/** Every value a calendar view's heading's hooks can carry. The stylesheet has a rule for each one. */
export const toolbarHeadingHookValues = {
  [wallHooks.headingNeeds]: fromTo(1, mostHeadingNeeds),
  [wallHooks.shortHeadingNeeds]: fromTo(1, mostHeadingNeeds),
} as const;

/** Every value the week view's hooks can carry, for each of them. The stylesheet has a rule for each one. */
export const weekViewHookValues = {
  [wallHooks.lanes]: fromTo(0, weekLimits.mostLanes),
  [wallHooks.dayOfWeek]: fromTo(0, weekLimits.daysInAWeek - 1),
  [wallHooks.lane]: fromTo(0, weekLimits.mostLanes - 1),
  [wallHooks.days]: fromTo(1, weekLimits.daysInAWeek),
} as const;

/**
 * The form fields that the wall scripts find by name and the server reads back under the same name.
 * A test refuses any of these names written as a field anywhere else under src/.
 */
export const wallFormFields = {
  // Hidden fields of the add, edit and delete forms. `event` and `revision` exist only for a saved event; the
  // scripts tell the add form by the absence of `event`.
  month: "month",
  // Hidden fields of every form reached from a calendar view other than the month view: the return view's kind
  // (`view`, as in an event page's address) and its anchor date. The anchor date is not called `date`, as it is in
  // the address, because `date` is already the field of an all-day event's first day.
  view: "view",
  viewDate: "viewDate",
  event: "event",
  revision: "revision",
  // Hidden fields of the pages about a series: the date that identifies the occurrence the page was reached from,
  // which the scripts send with their snapshot request, and what the change reaches, which is `occurrence` on the
  // occurrence form and the occurrence cancellation and `series` on the series form, the review page and the
  // series deletion confirmation. The scripts leave a form whose scope is `series` for the browser to send, and
  // send that scope with its snapshot request.
  occurrence: "occurrence",
  scope: "scope",
  // The event type control of the add and edit forms, which decides the timing fields that are shown.
  kind: "kind",
  // The start and the end of a timed event and the date of an all-day event. The add form's script reads the start
  // date that a series repeats from the start or the date.
  startsAt: "startsAt",
  endsAt: "endsAt",
  date: "date",
  // The last day of an all-day event on the add form: the last calendar date the event occupies, where `date` is
  // its first day. A form posted without it holds an event on one day.
  lastDate: "lastDate",
  // The recurrence controls of the add form and the series form: how often the event repeats, the weekdays of a weekly series, how the
  // series ends, and the end date or the number of occurrences that choice asks for.
  repeats: "repeats",
  weekdays: "weekdays",
  ends: "ends",
  endDate: "endDate",
  count: "count",
  // The connect page's server address field, which is offered the address the wall display last used.
  serverUrl: "serverUrl",
  // The calendar-only switch: the state it asks for, `on` or `off`, and on the wall display the calendar address it
  // was pressed on, which the answer returns to.
  calendarOnly: "calendarOnly",
  returnTo: "returnTo",
  // The layout editor's action: the step of the draft that a button, or a drag that its script posts, asks for (layout-drag.ts).
  layoutAction: "action",
} as const;

/** What the layout editor's Save posts as its action. Every other button of the editor, and a drag, posts a step. */
export const layoutSaveAction = "save";

/**
 * The form fields of the pages about an entire series that only the server reads: the series form, the review of
 * the recurrence exceptions an edit leaves unmatched, and the series deletion confirmation. No script looks for them.
 */
export const seriesFormFields = {
  // The administrator password, typed into the form and sent with the change it authorizes.
  password: "password",
  // Hidden, on the review page only: the dates of the recurrence exceptions the page listed, separated by commas,
  // which says that the post comes from someone who was shown them.
  reviewed: "reviewed",
  // Hidden, in the form that the review page's Cancel sends: says that the post asks for the series form again,
  // holding the draft the post carries, and saves nothing. That form has no password field.
  back: "back",
  // Hidden, and in no page as the server renders it: a script adds it as it has the browser send a form whose earlier
  // save was never answered, so that the page that finds the form out of date does not say who changed it (#456).
  answerLost: "answerLost",
} as const;

/**
 * The form fields of the lists pages: the list a form is about, hidden, which the wall scripts read on a list's page
 * to ask the lists reply about it; the item a one-press action or an item's form is about, hidden; the request identifier chosen when a create or add form was rendered, hidden, which makes a second post of the same
 * form store nothing more; the revision of the list that a rename or item form was rendered from, hidden, which is
 * the calendar forms' field of that name; a list's name; an item's text, which the wall scripts read to tell
 * whether a draft is in progress; and the administrator password typed into the confirmation that deletes a list,
 * which is the series pages' field of that name and is sent with that one deletion.
 */
export const listFormFields = {
  list: "list",
  item: "item",
  requestId: "requestId",
  revision: "revision",
  name: "name",
  text: "text",
  password: "password",
} as const;

/**
 * The form fields of the meals pages: the meal entry as typed, which the wall scripts read to tell whether a draft is
 * open on a slot's form, and the state the meal overlay's control asks for, `shown` or `hidden`, which only the server
 * reads. The slot form also carries the slot's revision as it was when the page was rendered, in
 * `wallFormFields.revision`, and the overlay's control the calendar address it was pressed on, in
 * `wallFormFields.returnTo`.
 */
export const mealFormFields = {
  entry: "entry",
  overlay: "overlay",
} as const;

/**
 * The form fields of a chore occurrence's completion and undo forms, which only the server reads so far: the chore
 * definition, the due date, and the state asked for, completed or open.
 */
export const choreFormFields = {
  definition: "chore",
  date: "date",
  state: "state",
} as const;

/** The selector that finds the element carrying a hook. */
export function hookSelector(hook: WallHook) {
  return "[" + hook + "]";
}

/** The id of a main screen's centre, which the skip link leads to. */
export const centreId = "centre";

/** What says that a calendar view's calendar is not shown finds the parts of the page by (calendar-fallback.ts). */
export const calendarNotShownParts = {
  message: hookSelector(wallHooks.calendarNotShown),
  regions: "body > " + hookSelector(wallHooks.region),
  centreId,
  openedByItself: "calendar opened again by itself",
  cover: ".idle-layer",
  calendar: wallHooks.pairedCalendar,
  withoutAccess: wallHooks.clearCalendarSnapshot,
} as const;

/** The key under which an element's `dataset` holds a hook's value. */
export function hookDataKey(hook: WallHook) {
  return hook.slice("data-".length).replace(/-([a-z])/g, (_dash: string, letter: string) => letter.toUpperCase());
}
