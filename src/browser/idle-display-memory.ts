// In-memory adapters for the idle module: a wall display that exists only in a test. With the clock and the storage of
// wall-connection-memory.ts, a test builds them, hands them to startIdleDisplay, says what happens, and reads what the
// household would see. Nothing here is served to a browser.
import type { IdleInput, IdleInputs, IdleLabel, IdleLayer, IdlePage, IdleScreen } from "./idle-display.ts";
import { screensaverNow } from "./screensaver-now.ts";
import type { CalendarData, CalendarPlace, Screensaver, ScreensaverTheme, ScreenSize } from "./screensaver.ts";
import type { StillCalendar } from "./still-calendar.ts";
import type { WallClock } from "./wall-connection.ts";

/** What is done at the display. A thing done is answered with whether the page is told of it. */
export function inMemoryInputs() {
  const listeners: ((input: IdleInput) => "swallow" | undefined)[] = [];
  const reachesPage = (input: IdleInput) => listeners.map((listener) => listener(input)).every((answer) => answer !== "swallow");
  let pointers = 0;
  const inputs: IdleInputs = { listen(listener) { listeners.push(listener); } };
  return {
    ...inputs,
    /** One thing the browser tells of, and whether the page is told too. */
    does: reachesPage,
    /** A finger goes down, and what then happens to it. */
    press() {
      const pointer = ++pointers;
      const pressed = [reachesPage({ kind: "press", pointer }), reachesPage({ kind: "echo" })];
      return {
        reachedPage: () => pressed.some(Boolean),
        drag() { pressed.push(reachesPage({ kind: "move" }), reachesPage({ kind: "echo" })); },
        /** What a browser opens for a long press. */
        heldLong() { pressed.push(reachesPage({ kind: "echo" })); },
        lift({ clicks = true } = {}) {
          pressed.push(reachesPage({ kind: "lift", pointer }), reachesPage({ kind: "echo" }));
          if (clicks) pressed.push(reachesPage({ kind: "click" }));
        },
      };
    },
    /** A key is pressed and released: whether the page is told of any of it. */
    key(key: string) {
      return [reachesPage({ kind: "key down", key, repeats: false }), reachesPage({ kind: "key press" }), reachesPage({ kind: "key up", key })].some(Boolean);
    },
  };
}

const place: CalendarPlace = { rem: 18, calendar: { x: 24, y: 269, width: 1576, bottom: 960 }, title: { x: 57, y: 50 } };

/** A page of the display. It shows a month with nothing on it, unless it is given another calendar, or none. */
export function inMemoryPage({ calendar = { view: "month", title: "June 2027", weekdays: [], days: [], profiles: [], empty: "", place }, paired = true }: { calendar?: CalendarData | "none"; paired?: boolean } = {}) {
  let hidden = false;
  let lessMotion = false;
  let shown = calendar === "none" ? undefined : calendar;
  /** Where the calendar was when it was last shown. */
  let laidOutAt = shown?.place ?? place;
  let focus: "field" | "nothing" = "nothing";
  let focusedTimes = 0;
  let time = (): ReturnType<IdlePage["time"]> => ({ now: { instant: 0, time: "12:20 PM", date: "Thursday, June 10" }, untilNextMinute: 60_000 });
  let theme: ScreensaverTheme = { name: "light", colours: {} };
  const listeners: Parameters<IdlePage["listen"]>[0][] = [];
  const tell = (happened: Parameters<Parameters<IdlePage["listen"]>[0]>[0]) => { for (const listener of listeners) listener(happened); };
  const page: IdlePage = {
    hidden: () => hidden,
    paired: () => paired,
    calendar: () => shown,
    // A snapshot whose calendar is written as the dates themselves, in JSON. A hidden page lays out a reply all the same.
    laidOut(snapshot) {
      if (!snapshot) return shown;
      if (snapshot.month === undefined) return undefined;
      return { view: "month", title: snapshot.title, weekdays: [], days: JSON.parse(snapshot.calendarHtml), profiles: [], empty: "", place: laidOutAt };
    },
    time: () => time(),
    theme: ({ profiles }) => ({ ...theme, colours: { ...theme.colours, ...Object.fromEntries(profiles.map(({ colour }) => [colour, `the display's ${colour}`])) } }),
    wantsLessMotion: () => lessMotion,
    releaseField() {
      const held = focus;
      focus = "nothing";
      return () => {
        focus = held;
        if (held === "field") focusedTimes++;
      };
    },
    listen(listener) { listeners.push(listener); },
  };
  return {
    ...page,
    hide() { hidden = true; tell("hidden"); },
    show() { hidden = false; tell("shown"); },
    leave() { tell("left"); },
    /** The calendar is shown, on a page that opened without it. */
    showCalendar(data: CalendarData) { shown = data; laidOutAt = data.place; tell("calendar shown"); },
    /** The page is hidden by its script: it shows no calendar any more. */
    hideCalendar() { shown = undefined; },
    /** The display is set to reduced effects, or to full ones again. */
    setLessMotion(less: boolean) { lessMotion = less; tell("appearance changed"); },
    setTheme(next: ScreensaverTheme) { theme = next; tell("appearance changed"); },
    /** A reply states the appearance the display has already: the browser tells of that too. */
    stateAppearanceAgain() { tell("appearance changed"); },
    resize() { tell("resized"); },
    /** The page tells the time in Chicago by this clock, which is right as the page opens. */
    follow(clock: Pick<WallClock, "now">) {
      const openedAt = clock.now();
      time = () => screensaverNow({ householdTimezone: "America/Chicago", serverTime: openedAt, displayTimeAtRefresh: openedAt, displayTime: clock.now() });
    },
    focusField() { focus = "field"; },
    focus: () => focus,
    /** How many times a field was given its focus back. */
    focusedTimes: () => focusedTimes,
  };
}

/** The layer over the page. With `fails`, no still calendar can be drawn on it. */
export function inMemoryLayer({ fails = false } = {}) {
  let over: "nothing" | "picture" | "still calendar" | "black" | "clear layer" = "nothing";
  let size: ScreenSize = { width: 1920, height: 1080, pixelRatio: 1 };
  let label: IdleLabel | undefined;
  const stills: (StillCalendar & { size: ScreenSize })[] = [];
  const drawing = new Set<(time: number) => void>();
  const layer: IdleLayer = {
    cover() {
      over = "picture";
      return { canvas: { width: size.width, height: size.height, getContext: () => null }, size };
    },
    drawStillCalendar(still) {
      if (fails) throw new Error("This still calendar fails");
      over = "still calendar";
      stills.push({ ...still, size });
    },
    coverInBlack() { over = "black"; },
    size: () => size,
    eachFrame(draw) {
      drawing.add(draw);
      return () => { drawing.delete(draw); };
    },
    turnClear() { over = "clear layer"; },
    remove() { over = "nothing"; },
    label(said) { label = said; },
  };
  return {
    ...layer,
    /** What lies over the page. */
    over: () => over,
    /** What is said over the picture, and how far from its middle place. */
    says: () => label,
    /** Every drawing of a still calendar so far. */
    stills,
    /** The screen is drawn at this time. */
    draws(time: number) { for (const draw of [...drawing]) draw(time); },
    /** Whether anything still asks to be told of the next frame. */
    isDrawing: () => drawing.size > 0,
    resizeTo(next: ScreenSize) { size = next; },
  };
}

/** What powers the screen behind the page, and notes what it is told. With `fails`, it throws each time. */
export function inMemoryScreen({ fails = false } = {}) {
  const told: string[] = [];
  const note = (what: string) => () => {
    told.push(what);
    if (fails) throw new Error("This screen fails");
  };
  const screen: IdleScreen = { dark: note("dark"), awake: note("awake"), revoked: note("revoked") };
  return { ...screen, told };
}

/** A screensaver that draws nothing and notes what it is told. */
export function inMemoryScreensaver({ fails }: { fails?: "start" | "frame" | "update" | "stop" } = {}) {
  const told: string[] = [];
  const failing = (call: string) => { if (call === fails) throw new Error("This screensaver fails"); };
  const screensaver: Screensaver = {
    start({ data, now, replaces }) {
      told.push(`start ${data.title} ${now.time}${replaces ? " in place of another picture" : ""}`);
      failing("start");
      return {
        frame(time) { told.push(`frame ${Math.round(time)}`); failing(time === 0 ? "" : "frame"); },
        update({ title, days }) {
          told.push(`update ${title}: ${days.flatMap(({ events }) => events.map((entry) => entry.title)).join(", ")}`);
          failing("update");
        },
        clock({ time }) { told.push(`clock ${time}`); },
        resize({ width, height }) { told.push(`resize ${width}x${height}`); },
        theme({ name }) { told.push(`theme ${name}`); },
        stop() { told.push("stop"); failing("stop"); },
      };
    },
  };
  return { ...screensaver, told };
}
