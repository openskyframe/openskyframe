// What every live wall page runs: each small page behaviour is handed its part of the page, and then the
// connection module is started on it. The disconnected calendar page runs the connection module alone.
// Browser source (ADR-0013). With the browser adapters (wall-connection-browser.ts) this is the only place a wall
// page's script touches the browser itself. The Firefox suite is what proves it.
import { keepAllDayLength } from "./all-day-length.ts";
import { showEventTypeFields } from "./event-type-fields.ts";
import { awaitPairingApproval } from "./pairing-approval.ts";
import { showRecurrenceFields } from "./recurrence-fields.ts";
import { runWallClock } from "./wall-clock.ts";
import { runWidgetEntries } from "./widget-entries.ts";
import type { EntryElements } from "./widget-entries.ts";
import { rememberServerAddress } from "./server-address.ts";
import { connectBrowserWallDisplay, installDisconnectedCalendarPage } from "./wall-connection-browser.ts";
import { hookDataKey, hookSelector, wallFormFields, wallHooks } from "./wall-markup.ts";
import type { WallHook } from "./wall-markup.ts";
import type { BrowserWindow, PageElement } from "./wall-connection-browser.ts";

type Field = PageElement & { value: string; disabled: boolean };
type ClockPart = PageElement & { textContent: string | null; dateTime: string };
type Checkbox = Field & { checked: boolean };
type Change = "change" | "input";
type ChangingField = Field & { addEventListener(type: Change, listener: () => void): void };

/** The parts of a browser window a live wall page uses. A page passes its own global object. */
export type WallPageWindow = BrowserWindow & {
  location: { origin: string };
  fetch(path: string): Promise<{ status: number }>;
};

export function startWallPage(browser: WallPageWindow) {
  const find = (selector: string) => browser.document.querySelector(selector);
  // The display's clock when the script began, which is taken for its clock at the page's refresh.
  const displayTimeAtRefresh = browser.Date.now();

  // The clock widget, which a layout holds once, follows the server's clock from the time the page was rendered at.
  const refreshed = find(hookSelector(wallHooks.refreshedAt));
  const serverTime = Number(refreshed?.dataset[hookDataKey(wallHooks.refreshedAt)]);
  const clock = find(hookSelector(wallHooks.clock));
  const clockTime = clock?.querySelector(hookSelector(wallHooks.clockTime)) as ClockPart | null | undefined;
  const householdTimezone = clock?.dataset[hookDataKey(wallHooks.clock)];
  if (clock && clockTime && householdTimezone && refreshed && Number.isFinite(serverTime)) {
    runWallClock({
      time: clockTime,
      householdTimezone, serverTime, displayTimeAtRefresh,
      date: clock.querySelector(hookSelector(wallHooks.clockDate)) as ClockPart | null,
      displayTime: () => browser.Date.now(),
      later: (action, delay) => { browser.setTimeout(action, delay); },
    });
  }

  // The calendar widgets' entries, which move with the same server's clock: each minute, those that have ended
  // give way to the next, and their days are labelled again. A list that looks ahead is Up next's; one without is the
  // agenda's, which shows today's alone and says in its last line how many more remain.
  const entryLists = Array.from(find("body")?.querySelectorAll(hookSelector(wallHooks.entries)) ?? []);
  if (entryLists.length > 0 && refreshed && Number.isFinite(serverTime)) {
    const data = (element: PageElement, hook: WallHook) => element.dataset[hookDataKey(hook)];
    const widgets = entryLists.flatMap((list): EntryElements[] => {
      const widget = list.closest(hookSelector(wallHooks.widget));
      const empty = widget?.querySelector(hookSelector(wallHooks.entriesEmpty));
      const householdTimezone = data(list, wallHooks.entries);
      const lookAhead = data(list, wallHooks.entriesLookAhead);
      const more = widget?.querySelector(hookSelector(wallHooks.entriesMore));
      const rule = lookAhead !== undefined ? { lookAheadDays: Number(lookAhead) } : more ? { more } : undefined;
      if (!empty || !householdTimezone || !rule) return [];
      const entries = Array.from(list.querySelectorAll(hookSelector(wallHooks.entry))).flatMap((element) => {
        const day = element.querySelector(hookSelector(wallHooks.entryDay));
        const now = element.querySelector(hookSelector(wallHooks.entryNow));
        if (!day && lookAhead !== undefined) return [];
        const entry = {
          startsAt: Number(data(element, wallHooks.entryStartsAt)),
          endsAt: Number(data(element, wallHooks.entryEndsAt)),
          date: data(element, wallHooks.entryDate) ?? "",
          // An all-day entry carries no "Now" mark.
          allDay: now === null,
        };
        return [{ entry, element, day: day ?? null, now }];
      });
      return [{
        householdTimezone, empty, entries, rule,
        count: Number(data(list, wallHooks.entriesShown)),
      }];
    });
    runWidgetEntries({
      widgets, serverTime, displayTimeAtRefresh,
      displayTime: () => browser.Date.now(),
      later: (action, delay) => { browser.setTimeout(action, delay); },
    });
  }

  rememberServerAddress({
    origin: browser.location.origin,
    showsMonthView: find(hookSelector(wallHooks.pairedCalendar)) !== null,
    addressField: find('input[name="' + wallFormFields.serverUrl + '"]') as Field | null,
    // Reading `localStorage` itself can throw, so it is read where the behaviour expects that.
    storage: () => browser.localStorage,
  });

  if (find(hookSelector(wallHooks.pairingCode))) {
    // The disconnected calendar page is installed while the display waits, so that it is there once the display is paired.
    installDisconnectedCalendarPage(browser)?.catch(() => {
      // Pairing does not depend on it.
    });
    awaitPairingApproval({
      request: (path) => browser.fetch(path),
      open: (address) => browser.location.replace(address),
      later: (action, delay) => { browser.setTimeout(action, delay); },
    });
  }

  const eventEditor = find(hookSelector(wallHooks.eventEditor));
  const eventType = eventEditor?.querySelector('select[name="' + wallFormFields.kind + '"]') as Field | null | undefined;
  if (eventEditor && eventType) {
    showEventTypeFields({
      eventType,
      timingFields: eventEditor.querySelectorAll(hookSelector(wallHooks.eventKind)) as Iterable<Field>,
      whenPageShown: (listener) => browser.addEventListener("pageshow", listener),
    });
  }

  const fieldNamed = (name: string) => eventEditor?.querySelector('[name="' + name + '"]') as ChangingField | null | undefined;

  // Every event editor whose all-day fields have a last day beside the first day.
  const firstDay = fieldNamed(wallFormFields.date);
  const lastDay = fieldNamed(wallFormFields.lastDate);
  if (firstDay && lastDay) {
    keepAllDayLength({ firstDay, lastDay, whenPageShown: (listener) => browser.addEventListener("pageshow", listener) });
  }

  // Only the add form and the series form have recurrence controls.
  const repeats = fieldNamed(wallFormFields.repeats);
  const ends = fieldNamed(wallFormFields.ends);
  const weekdays = eventEditor?.querySelector(hookSelector(wallHooks.recurrenceWeekdays));
  const end = eventEditor?.querySelector(hookSelector(wallHooks.recurrenceEnd));
  const message = eventEditor?.querySelector(hookSelector(wallHooks.monthsWithoutOccurrence));
  if (eventEditor && eventType && repeats && ends && weekdays && end && message) {
    const controlsOf = (group: PageElement) => group.querySelectorAll("input, select") as Iterable<Checkbox>;
    const grouped = (group: PageElement) => Object.assign(group, { controls: controlsOf(group) });
    const startsAt = fieldNamed(wallFormFields.startsAt);
    const date = fieldNamed(wallFormFields.date);
    showRecurrenceFields({
      repeats, ends, message,
      weekdays: grouped(weekdays),
      end: grouped(end),
      endFields: Array.from(end.querySelectorAll(hookSelector(wallHooks.recurrenceEnd)), grouped),
      startDate: () => (eventType.value === "all-day" ? date?.value : startsAt?.value.slice(0, 10)) ?? "",
      whenStartChanges(listener) {
        for (const field of [eventType as ChangingField, startsAt, date]) {
          for (const change of ["change", "input"] as const) field?.addEventListener(change, listener);
        }
      },
      whenPageShown: (listener) => browser.addEventListener("pageshow", listener),
    });
  }

  connectBrowserWallDisplay(browser);
}
