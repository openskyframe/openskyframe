// What a screensaver is told of the calendar (screensaver.ts), read from the markup of the calendar view itself, so
// that it cannot differ from what the view shows or say more: of an event its title, its time and whom it is for. Its
// location, its notes, its links and its identifier are not read, and neither are meals.
// Browser source (ADR-0013).
import { continuesWords, hookSelector, timedRegion, wallHooks } from "./wall-markup.ts";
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

/** Reads the entries of one calendar, whose identifiers tell them apart, and whoever they are for. */
function entryReader() {
  const profiles = new Map<string, CalendarData["profiles"][number]>();
  const seen = new Map<string, number>();

  function read(entry: ReadElement, date: string, minutesOf: (clockTimes: string[]) => Pick<CalendarEntry, "from" | "to"> = () => ({ from: null, to: null })): CalendarEntry {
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
    return { id: JSON.stringify([...shown, alike]), title, time, allDay, ...minutesOf(clockTimes), profiles: isFor };
  }
  return { read, profiles: () => [...profiles.values()] };
}

/**
 * The month view of a live page, or of a snapshot reply, whose markup is the same without links. A reply is as the
 * server wrote it until the page's script has fitted it. What is not drawn is not told.
 */
export function monthCalendar(calendar: ReadElement, title: string): Omit<CalendarData, "place"> {
  const entries = entryReader();

  const entriesOf = (cell: ReadElement) => Array.from(cell.querySelectorAll(".events li")).filter((entry) => entry.querySelector(".event-title") !== null);
  const cells = Array.from(calendar.querySelectorAll("tbody td"));

  function readDay(cell: ReadElement, index: number): CalendarDay {
    const column = index % 7;
    const number = cell.querySelector(".day-number");
    const date = number?.getAttribute("datetime") ?? null;
    // What the date draws: the entries its week holds, and its "+N more" while it counts any (text-size-fit.ts). The page
    // counts the meals it hides in that too. A picture is told of no meals, so it counts the entries alone.
    const drawn = (element: ReadElement) => !element.hasAttribute("hidden");
    const written = entriesOf(cell);
    const drawnEntries = written.filter(drawn);
    const more = Array.from(cell.querySelectorAll(hookSelector(wallHooks.moreOnDate))).find(drawn);
    return {
      date, day: number ? Number(wordsOf(number)) : null, heading: wordsOf(number),
      weekend: column === 0 || column === 6, today: number?.hasAttribute("aria-current") ?? false,
      events: date === null ? [] : drawnEntries.map((entry) => entries.read(entry, date)),
      more: more ? written.length - drawnEntries.length : 0,
    };
  }

  const days = cells.map(readDay);
  return { view: "month", title, weekdays: Array.from(calendar.querySelectorAll("thead th"), wordsOf), days, profiles: entries.profiles(), empty: wordsOf(calendar.querySelector("p.empty")) };
}

/** A view of a calendar that is not the month's. */
export type OtherView = Exclude<CalendarData["view"], "month">;

/** What a week, a day or an agenda has of a date: its heading's cell, or its row in an agenda; its heading, its entries and its counts of those it does not draw. */
export type DateElements<Element> = { row: Element | null; heading: Element | null; entries: Element[]; counts: Element[] };
type Queried<Element> = { querySelector(selector: string): Element | null; querySelectorAll(selector: string): Iterable<Element> };

/** The entries of a list, of the week's all-day region and beside the hours, in the order in which a date has them. */
const entryLists = [".events li", ".lanes li", ".blocks li"];

/** The dates of a week, a day or an agenda in their order, for who reads them and for who measures them. */
export function datesOfView<Element extends Queried<Element>>(view: OtherView, calendar: Element): DateElements<Element>[] {
  const dates = {
    week: () => calendar.querySelectorAll(hookSelector(wallHooks.dayOfWeek)),
    day: () => calendar.querySelectorAll(".day-view"),
    agenda: () => Array.from(calendar.querySelectorAll(".agenda li")).filter((item) => item.querySelector("h2") !== null),
  }[view]();
  return Array.from(dates, (whole) => ({
    row: view === "agenda" ? whole : whole.querySelector("h2"), heading: whole.querySelector("h2 time"),
    // From the lists of events alone: a date's meals stand beside them, and no screensaver is given any.
    entries: entryLists.flatMap((list) => Array.from(whole.querySelectorAll(list))).filter((item) => item.querySelector(".event-title") !== null),
    counts: Array.from(whole.querySelectorAll("li.more")),
  }));
}

const minutesInADay = 24 * 60;
/** The minutes of the day of a clock time as the page writes it, with its date or without: "4:00 PM", "Aug 11, 10:00 PM". */
function minutesOf(clockTime: string) {
  const [, hour, minute, half] = /(\d+):(\d+)\s*([AP])M$/.exec(clockTime) ?? [];
  return hour === undefined ? null : Number(hour) % 12 * 60 + Number(minute) + (half === "P" ? minutesInADay / 2 : 0);
}

/** The week view, the day view or the agenda view of a live page or of a snapshot reply. */
export function viewCalendar(view: OtherView, calendar: ReadElement, title: string): Omit<CalendarData, "place"> {
  const entries = entryReader();

  /** The part of its date that a block stands for: from midnight, or until midnight, where it goes on over it. */
  function partOf(block: ReadElement, [starts = "", ends = ""]: string[]) {
    const continues = wordsOf(block.querySelector(".continues"));
    return {
      from: continues.includes(continuesWords.before) ? 0 : minutesOf(starts),
      // A date ends at midnight, which the clock writes as it does its beginning.
      to: continues.includes(continuesWords.after) ? minutesInADay : minutesOf(ends) || minutesInADay,
    };
  }
  /** What has a place beside the hours has its first and last step of them. */
  const stepOf = (item: ReadElement, hook: string) => item.hasAttribute(hook) ? Number(item.getAttribute(hook)) * timedRegion.stepMinutes : null;

  const days = datesOfView(view, calendar).map(({ row, heading, entries: items, counts: listed }): CalendarDay => {
    const date = heading?.getAttribute("datetime") ?? "";
    const nothing = wordsOf(row?.querySelector(".nothing-scheduled") ?? null);
    const counts = listed.map((item) =>
      ({ more: Number(/\d+/.exec(wordsOf(item))?.[0] ?? 0), from: stepOf(item, wallHooks.startStep), to: stepOf(item, wallHooks.endStep) }));
    return {
      date, day: Number(date.slice(8)), heading: wordsOf(heading?.querySelector(".full-date") ?? heading),
      weekend: [0, 6].includes(new Date(date).getUTCDay()), today: heading?.hasAttribute("aria-current") ?? false,
      events: items.map((item) => entries.read(item, date, item.hasAttribute(wallHooks.startStep) ? (clockTimes) => partOf(item, clockTimes) : undefined)),
      more: counts.reduce((sum, { more }) => sum + more, 0), ...view !== "agenda" && { counts }, ...nothing && { nothing },
    };
  });
  const hours = Array.from(calendar.querySelectorAll(".hours li"));
  return {
    view, title, weekdays: [], days, profiles: entries.profiles(), empty: wordsOf(calendar.querySelector("p.empty")),
    ...hours.length > 0 && { hours: { first: Number(hours[0].getAttribute(wallHooks.startStep)) * timedRegion.stepMinutes / 60, labels: hours.map(wordsOf) } },
  };
}

/** The calendar view of a page or of a reply, whichever it is. */
export function calendarOfView(view: CalendarData["view"], calendar: ReadElement, title: string) {
  return view === "month" ? monthCalendar(calendar, title) : viewCalendar(view, calendar, title);
}
