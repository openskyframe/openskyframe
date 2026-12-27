// What a screensaver is told of the calendar (screensaver.ts), read from the markup of the calendar view itself, so
// that it cannot differ from what the view shows or say more: of an event its title, its time and whom it is for. Its
// location, its notes, its links and its identifier are not read, and neither are meals.
// Browser source (ADR-0013).
import { hookSelector, wallHooks } from "./wall-markup.ts";
import type { CalendarData, CalendarDay, CalendarEntry } from "./screensaver.ts";

/** What reading a calendar uses of an element. */
export type ReadElement = {
  textContent: string | null;
  className: string;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selector: string): ReadElement | null;
  querySelectorAll(selector: string): Iterable<ReadElement>;
};

/** An element's words on one line. */
function wordsOf(element: ReadElement | null) {
  return (element?.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** How many entries each date of a month draws, and how many its "+N more" counts, of how many it has. Its meals, which take room from them, are told to nobody else. */
export type DrawsOfDates = (dates: { entries: number; more: number; meals: string[] }[]) => { entries: number; more: number }[] | undefined;

/**
 * The month view of a live page, or of a snapshot reply, whose markup is the same without links. A reply is as the
 * server wrote it, before a page's script has fitted it: `draws` then says what a page of this display draws of it. It
 * is told no other entry. Undefined from it, or left out, is what the markup itself draws.
 */
export function monthCalendar(calendar: ReadElement, title: string, draws?: DrawsOfDates): Omit<CalendarData, "place"> {
  const profiles = new Map<string, CalendarData["profiles"][number]>();
  const seen = new Map<string, number>();

  function readEntry(entry: ReadElement, date: string): CalendarEntry {
    const timing = entry.querySelector(".event-timing");
    const clockTimes = Array.from(timing?.querySelectorAll("time") ?? [], wordsOf);
    const allDay = clockTimes.length === 0;
    // The mark of an event that repeats stands beside its time.
    const time = allDay ? wordsOf(timing).replace(wordsOf(timing?.querySelector('[role="img"]') ?? null), "").trim() : clockTimes.join(" – ");
    const isFor = Array.from(entry.querySelectorAll(".profile-label"), (label) => {
      // No two profiles of a household share a name.
      const name = wordsOf(label);
      const colour = /(?:^|\s)profile-(?!label)(\w+)/.exec(label.className)?.[1] ?? "";
      profiles.set(name, { id: name, name, colour });
      return name;
    });
    const title = wordsOf(entry.querySelector(".event-title"));
    // Each part kept apart from the next, so that no title reads like another entry's title, profile or count.
    const shown = [date, time, title, isFor];
    const alike = (seen.get(JSON.stringify(shown)) ?? 0) + 1;
    seen.set(JSON.stringify(shown), alike);
    return {
      id: JSON.stringify([...shown, alike]), title, time, allDay, from: null, to: null, profiles: isFor,
    };
  }

  const entriesOf = (cell: ReadElement) => Array.from(cell.querySelectorAll(".events li")).filter((entry) => entry.querySelector(".event-title") !== null);
  const cells = Array.from(calendar.querySelectorAll("tbody td"));
  const fitted = draws?.(cells.map((cell) => ({
    entries: entriesOf(cell).length, more: 0, meals: Array.from(cell.querySelectorAll(".meals .meal-entry"), wordsOf),
  })));

  function readDay(cell: ReadElement, index: number): CalendarDay {
    const column = index % 7;
    const number = cell.querySelector(".day-number");
    const date = number?.getAttribute("datetime") ?? null;
    // What the date draws: the entries its week holds, and its "+N more" while it counts any (text-size-fit.ts).
    const drawn = (element: ReadElement) => !element.hasAttribute("hidden");
    const entries = fitted ? entriesOf(cell).slice(0, fitted[index].entries) : entriesOf(cell).filter(drawn);
    const more = Array.from(cell.querySelectorAll(hookSelector(wallHooks.moreOnDate))).find(drawn);
    return {
      date, day: number ? Number(wordsOf(number)) : null, heading: wordsOf(number),
      weekend: column === 0 || column === 6, today: number?.hasAttribute("aria-current") ?? false,
      events: date === null ? [] : entries.map((entry) => readEntry(entry, date)),
      more: fitted ? fitted[index].more : more ? Number(/\d+/.exec(wordsOf(more))?.[0] ?? 0) : 0,
    };
  }

  const days = cells.map(readDay);
  return { view: "month", title, weekdays: Array.from(calendar.querySelectorAll("thead th"), wordsOf), days, profiles: [...profiles.values()], empty: wordsOf(calendar.querySelector("p.empty")) };
}
