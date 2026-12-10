// The widgets' browser behaviours, started on the regions of a page: the clock, and the calendar widgets' entries,
// which move with the server's clock. The live wall pages start them on the page as the server rendered it; the
// disconnected calendar page on the regions of the kept snapshot, with the difference between the server's clock and
// the wall display's that was last learned, at the snapshot's refresh.
// Browser source (ADR-0013). The Firefox suite is what proves it.
import { fitClock } from "./text-size-fit.ts";
import { runWallClock } from "./wall-clock.ts";
import { runWidgetEntries } from "./widget-entries.ts";
import type { EntryElements } from "./widget-entries.ts";
import { hookDataKey, hookSelector, wallHooks } from "./wall-markup.ts";
import type { WallHook } from "./wall-markup.ts";
import type { PageElement } from "./wall-connection-browser.ts";

type ClockPart = PageElement & { textContent: string | null; dateTime: string };

export type WidgetBehaviourStart = {
  /** Finds the first element of the regions that matches, and every one. */
  find(selector: string): PageElement | null | undefined;
  findAll(selector: string): Iterable<PageElement>;
  /** The server's clock at the refresh, and the wall display's clock at that refresh. */
  serverTime: number;
  displayTimeAtRefresh: number;
  displayTime: () => number;
  later: (action: () => void, delay: number) => void;
  /** Calls an action whenever one of the elements changes size, as when the text size or the font changes. */
  whenResized?: (elements: PageElement[]) => (action: () => void) => void;
};

type Overflowing = PageElement & { scrollHeight: number; clientHeight: number };

export function startWidgetBehaviours({ find, findAll, serverTime, displayTimeAtRefresh, displayTime, later, whenResized }: WidgetBehaviourStart) {
  if (!Number.isFinite(serverTime)) return;
  // The clock widget, which a layout holds once.
  const clock = find(hookSelector(wallHooks.clock));
  const clockTime = clock?.querySelector(hookSelector(wallHooks.clockTime)) as ClockPart | null | undefined;
  const householdTimezone = clock?.dataset[hookDataKey(wallHooks.clock)];
  if (clock && clockTime && householdTimezone) {
    runWallClock({
      time: clockTime,
      householdTimezone, serverTime, displayTimeAtRefresh, displayTime, later,
      date: clock.querySelector(hookSelector(wallHooks.clockDate)) as ClockPart | null,
    });
    // Only a running clock shows its time, and so may leave its date to a screen reader.
    const widget = clock.closest(hookSelector(wallHooks.widget)) as Overflowing | null;
    if (widget && whenResized) fitClock({ clock, widget, attribute: wallHooks.clockShows, whenResized: whenResized([widget, clockTime]) });
  }

  // The calendar widgets' entries: each minute, those that have ended give way to the next, and their days are
  // labelled again. A list that looks ahead is Up next's; one without is the agenda's, which shows today's alone and
  // says in its last line how many more remain.
  const entryLists = Array.from(findAll(hookSelector(wallHooks.entries)));
  if (entryLists.length === 0) return;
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
  runWidgetEntries({ widgets, serverTime, displayTimeAtRefresh, displayTime, later });
}
