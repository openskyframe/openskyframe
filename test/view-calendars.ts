// A week, a day and an agenda as a screensaver is given them, each laid out as the stylesheet lays its page out, for the
// tests that draw them on a stand-in canvas. How Firefox itself lays them out is for test/browser/idle-views.test.ts.
import type { CalendarData, CalendarDay, CalendarEntry, CalendarPlace, PlaceBox, ScreenSize } from "../src/browser/screensaver.ts";
import { widened } from "../src/browser/view-painting.ts";
import { june } from "./june-calendar.ts";

export type OtherView = "week" | "day" | "agenda";
export const otherViews: readonly OtherView[] = ["week", "day", "agenda"];

type Written = { title: string; isFor?: string[]; from?: number; to?: number; time?: string; column?: number; columns?: number; lane?: number; days?: number };
type Counted = { more: number; from?: number; to?: number; column?: number; columns?: number };
type WrittenDate = { date: string; entries: Written[]; counts?: Counted[] };

const today = "2027-06-10";
const [rem, touch, side, axis, hourHeight] = [18, 48, 24, 88, 64];
const calendar = { ...june.place.calendar };
const clock = (minutes: number) => `${Math.floor(minutes / 60) % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${Math.floor(minutes / 60) % 24 < 12 ? "AM" : "PM"}`;
const hourName = (hour: number) => clock(hour * 60).replace(":00", "");
const named = (date: string) => new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(date));

/** Lays the dates of a view out in the page's calendar, with its hours scrolled so far. */
export function viewOf(view: OtherView, title: string, dates: WrittenDate[], { scrolled = 0, first = 7, last = 21 } = {}): CalendarData {
  const inside = calendar.width - 2 - 2 * side;
  const start = 1 + side;
  const column = (inside - axis) / 7;
  const beside = view !== "agenda";
  const lanes = Math.max(0, ...dates.flatMap(({ entries }) => entries.map(({ from, lane = 0 }) => from === undefined ? lane + 1 : 0)));
  const rows = (count: number) => Math.ceil(count / 3) * (99 + 4);
  const allDay = dates[0]?.entries.filter(({ from }) => from === undefined).length ?? 0;
  const hoursFrom = view === "week" ? 1 + 88 + 56 * lanes + 2 : 1 + 64 + 8 + Math.max(touch, rows(allDay)) + 16 + 2;
  let down = 1;
  const places: NonNullable<CalendarPlace["calendar"]["dates"]> = [];
  const days = dates.map(({ date, entries, counts = [] }, index): CalendarDay => {
    const listed = view === "agenda" ? entries : entries.filter(({ from }) => from === undefined);
    const listFrom = view === "agenda" ? { x: start + (inside - side) / 4 + side, y: down + 16 } : { x: start + axis + 8, y: 1 + 64 + 8 };
    const listWide = (1 + side + inside - listFrom.x - 8) / 3;
    const boxOf = ({ from, to = 0, column: at = 0, columns = 1, lane = 0, days = 1 }: Omit<Written, "title">, inList: number): PlaceBox => {
      if (view === "week" && from === undefined) return { x: start + axis + index * column + 2, y: 1 + 88 + lane * 56 + 2, width: days * column - 4, height: 52 };
      if (view === "agenda" || from === undefined) return { x: listFrom.x + inList % 3 * (listWide + 4), y: listFrom.y + Math.floor(inList / 3) * 103, width: listWide, height: 99 };
      const [left, wide] = view === "week" ? [start + axis + index * column + 1, column - 1] : [start + axis, inside - axis];
      return { x: left + at * wide / columns + 2, y: hoursFrom + (from / 60 - first) * hourHeight + 1, width: wide / columns - 4, height: (to - from) / 60 * hourHeight - 2 };
    };
    const tall = 16 + Math.max(touch, rows(listed.length)) + 16 + 1;
    places.push({
      row: view === "week" ? { x: start + axis + index * column, y: 1, width: column, height: 88 } : { x: 1, y: view === "day" ? 1 : down, width: calendar.width - 2, height: view === "day" ? 64 : tall },
      heading: view === "week" ? { x: start + axis + index * column + 8, y: 1 + (88 - 72.8) / 2, width: column - 16, height: 72.8 } : { x: start, y: (view === "day" ? 1 : down) + 16, width: 340, height: 40.4 },
      events: entries.map((entry) => boxOf(entry, listed.indexOf(entry))),
      counts: counts.map((count) => boxOf(count.from === undefined ? { ...count, lane: 2 } : count, 0)),
    });
    down += tall;
    const weekday = new Date(date).getUTCDay();
    return {
      date, day: Number(date.slice(8)), heading: named(date), weekend: weekday === 0 || weekday === 6, today: date === today,
      events: entries.map(({ title, isFor = [], from, to, time }, at): CalendarEntry => ({
        id: `${date} ${title} ${at}`, title, time: time ?? (from === undefined || to === undefined ? "All day" : `${clock(from)} – ${clock(to)}`), allDay: from === undefined && time === undefined,
        from: beside ? from ?? null : null, to: beside ? to ?? null : null, profiles: isFor,
      })),
      more: counts.reduce((sum, { more }) => sum + more, 0),
      ...!beside && entries.length === 0 && { nothing: "Nothing scheduled today." },
      ...beside && { counts: counts.map(({ more, from = null, to = null }) => ({ more, from, to })) },
    };
  });
  return {
    view, title, weekdays: [], days, profiles: june.profiles, empty: "",
    ...beside && { hours: { first, labels: Array.from({ length: last - first }, (_, index) => hourName(first + index)) } },
    place: { ...june.place, rem, calendar: { ...calendar, dates: places, ...beside && { hours: { y: hoursFrom, height: hourHeight, scrolled, above: 0 } } } },
  };
}

const timed = (title: string, from: number, to: number, isFor: string[] = [], more: Partial<Written> = {}): Written => ({ title, from: from * 60, to: to * 60, isFor, ...more });

/** The week, the day and the agenda of a household, each entry with a title of its own, but for one that crosses midnight and has a part on each date. */
export const views: Record<OtherView, CalendarData> = {
  week: viewOf("week", "June 6 – 12, 2027", [
    { date: "2027-06-06", entries: [{ title: "Grandparents stay", isFor: ["Maren", "Otis"], days: 3 }, timed("Church", 9, 10.5)] },
    { date: "2027-06-07", entries: [timed("Clarinet", 15.5, 16.25, ["Juno"]), timed("Parents", 18.5, 20, ["Maren"])] },
    { date: "2027-06-08", entries: [timed("Swim", 15.5, 17, ["Juno"], { columns: 2 }), timed("Goal", 15.75, 17.5, ["Otis"], { column: 1, columns: 2 })] },
    { date: "2027-06-09", entries: [{ title: "Recycling" }, timed("Night shift", 22, 24, ["Maren"])], counts: [{ more: 2 }] },
    { date: "2027-06-10", entries: [timed("Night shift", 0, 6, ["Maren"]), timed("Bins out", 7, 7.75), timed("Dentist", 11, 12, ["Otis"])], counts: [{ more: 3, from: 14 * 60, to: 16 * 60 }] },
    { date: "2027-06-11", entries: [timed("Film night", 19, 21.5, ["Maren", "Otis"])] },
    { date: "2027-06-12", entries: [{ title: "Lake day", isFor: ["Maren", "Otis", "Juno"] }] },
  ], { first: 0, last: 24, scrolled: 7 * hourHeight }),
  day: viewOf("day", "Thursday, June 10, 2027", [
    { date: today, entries: [
      { title: "Field day", isFor: ["Juno", "Otis"] }, { title: "Compost" }, timed("Bins out", 7, 7.75), timed("Dentist", 11, 12, ["Otis"]), timed("Swimming", 15.5, 17, ["Juno"], { columns: 3 }),
      timed("Eye test", 15.75, 16.5, ["Maren"], { column: 1, columns: 3 }), timed("Inspection", 18, 20.5, ["Maren"]),
    ], counts: [{ more: 2, from: 15.5 * 60, to: 17 * 60, column: 2, columns: 3 }] },
  ], { scrolled: 60 }),
  agenda: viewOf("agenda", "June 10 – July 7, 2027", [
    { date: today, entries: [] },
    { date: "2027-06-11", entries: [timed("Dentist", 15.75, 16.5, ["Otis"]), timed("Film night", 19, 21.5, ["Maren", "Otis"])] },
    { date: "2027-06-12", entries: [{ title: "Lake day", isFor: ["Maren", "Otis", "Juno"] }] },
    { date: "2027-06-14", entries: [timed("Football", 17, 18, ["Otis"]), timed("Choir", 18, 19, ["Maren"]), timed("Swimming", 18, 19, ["Juno"]), timed("Book club", 19.5, 21, ["Maren"])] },
    { date: "2027-06-17", entries: [{ title: "Recycling" }] },
    { date: "2027-06-22", entries: [timed("Inspection", 9, 10)] },
    { date: "2027-06-26", entries: [timed("Birthday", 16, 18, ["Otis"])] },
    { date: "2027-06-30", entries: [timed("Clarinet", 15.5, 16, ["Juno"])] },
  ]),
};

/** The same calendar on the page of another window: as much of its width as on a wall display, and down to as far above its end. */
export function inWindow(data: CalendarData, { width, height }: Pick<ScreenSize, "width" | "height">): CalendarData {
  const wide = widened(data, width / 1920);
  return { ...wide, place: { ...wide.place, calendar: { ...wide.place.calendar, bottom: height - 1080 + calendar.bottom } } };
}

/** The same week or day with room for planned meals over its hours, so many px high, with which the page scrolls them. */
export function withMeals(data: CalendarData, above: number, scrolled = data.place.calendar.hours?.scrolled ?? 0): CalendarData {
  const { calendar } = data.place;
  if (!calendar.hours || !calendar.dates) throw new Error("It has no hours");
  const { y, height } = calendar.hours;
  const lower = <Item extends { from: number | null }>(items: readonly Item[], boxes: PlaceBox[]) => boxes.map((box, at) => items[at].from === null ? box : { ...box, y: box.y + above });
  const dates = calendar.dates.map((date, at) => ({ ...date, events: lower(data.days[at].events, date.events), counts: lower(data.days[at].counts ?? [], date.counts) }));
  return { ...data, place: { ...data.place, calendar: { ...calendar, dates, hours: { y: y + above, height, scrolled, above } } } };
}

/** The same week or day on a page whose all-day events scroll away with its meals and its hours, scrolled so far (all-day-room.ts). */
export function withAllDayScrolling(data: CalendarData, scrolled: number): CalendarData {
  const { calendar } = data.place;
  if (!calendar.hours) throw new Error("It has no hours");
  // They go up under the week's date headings and the line under them, or under the day's date, which has its line inside.
  const above = calendar.hours.y - (data.view === "week" ? 1 + 88 + 2 : 1 + 64);
  return { ...data, place: { ...data.place, calendar: { ...calendar, hours: { ...calendar.hours, scrolled, above, allDay: above - calendar.hours.above } } } };
}

const isFor = [["Maren"], ["Otis"], ["Juno"], ["Juno", "Otis"], []];
/** The same views of a busy household: as many blocks beside the hours, bars above them and cards in a list as a page draws. */
export const fullViews: Record<OtherView, CalendarData> = {
  week: viewOf("week", "June 6 – 12, 2027", Array.from({ length: 7 }, (_, day) => ({
    date: `2027-06-${String(6 + day).padStart(2, "0")}`,
    entries: [
      ...[0, 1].map((lane): Written => ({ title: `Quarterly planning ${day} ${lane}`, isFor: isFor[(day + lane) % 5], lane })),
      ...Array.from({ length: 7 }, (_, row) => [0, 1].map((column) => timed(`Neighbourhood committee ${day} ${row} ${column}`, 7 + 2 * row, 8.75 + 2 * row, isFor[(day + row + column) % 5], { column, columns: 2 }))).flat(),
    ],
    counts: [{ more: 2 }],
  }))),
  day: viewOf("day", "Thursday, June 10, 2027", [{ date: today, entries: [
    ...Array.from({ length: 6 }, (_, at): Written => ({ title: `Quarterly planning meeting with the neighbourhood ${at}`, isFor: isFor[at % 5] })),
    ...Array.from({ length: 7 }, (_, row) => Array.from({ length: 5 }, (_, column) => timed(`Neighbourhood committee ${row} ${column}`, 7 + 2 * row, 8.75 + 2 * row, isFor[(row + column) % 5], { column, columns: 6 }))).flat(),
  ], counts: Array.from({ length: 7 }, (_, row) => ({ more: 3, from: (7 + 2 * row) * 60, to: (8.75 + 2 * row) * 60, column: 5, columns: 6 })) }]),
  agenda: viewOf("agenda", "June 10 – July 7, 2027", Array.from({ length: 20 }, (_, day) => ({
    date: `2027-06-${String(10 + day).padStart(2, "0")}`,
    entries: Array.from({ length: 6 }, (_, at) => timed(`Quarterly planning meeting ${day} ${at}`, 8 + at, 9 + at, isFor[(day + at) % 5])),
  }))),
};

/** The fullest day and week whose all-day events scroll away with all 24 hours: so many rows of them, three in a week as it draws no more, and a block in each column of each hour. */
export function fullAllDay(view: "week" | "day", rows: number, scrolled: number): CalendarData {
  const [dates, columns] = view === "week" ? [7, 2] : [1, 6];
  return withAllDayScrolling(viewOf(view, views[view].title, Array.from({ length: dates }, (_, day) => ({
    date: view === "day" ? today : `2027-06-${String(6 + day).padStart(2, "0")}`,
    entries: [
      ...Array.from({ length: view === "week" ? rows : 3 * rows }, (_, at): Written => ({ title: `Quarterly planning meeting with the neighbourhood ${day} ${at}`, isFor: isFor[(day + at) % 5], lane: at })),
      ...Array.from({ length: 24 }, (_, hour) => Array.from({ length: columns }, (_, column) => timed(`Neighbourhood committee ${day} ${hour} ${column}`, hour, hour + 0.9, isFor[(day + hour + column) % 5], { column, columns }))).flat(),
    ],
  })), { first: 0, last: 24 }), scrolled);
}
