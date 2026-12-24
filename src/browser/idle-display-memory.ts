// In-memory adapters for the idle module: a wall display that exists only in a test. With the clock and the storage of
// wall-connection-memory.ts, a test builds them, hands them to startIdleDisplay, says what happens, and reads what the
// household would see. Nothing here is served to a browser.
import type { IdleInput, IdleInputs, IdleLayer, IdlePage } from "./idle-display.ts";
import type { CalendarData, CalendarPlace, Screensaver, ScreensaverNow, ScreensaverTheme, ScreenSize } from "./screensaver.ts";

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
    press({ first = true } = {}) {
      const pointer = ++pointers;
      const pressed = [reachesPage({ kind: "press", pointer, first }), reachesPage({ kind: "echo" })];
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
export function inMemoryPage({ calendar = { view: "month", title: "June 2027", weekdays: [], days: [], profiles: [], place } }: { calendar?: CalendarData | "none" } = {}) {
  let hidden = false;
  let lessMotion = false;
  let shown = calendar === "none" ? undefined : calendar;
  let focus: "field" | "nothing" = "nothing";
  let now: ScreensaverNow = { instant: 0, time: "12:20 PM", date: "Thursday, June 10" };
  let theme: ScreensaverTheme = { name: "light", colours: {} };
  const listeners: Parameters<IdlePage["listen"]>[0][] = [];
  const tell = (happened: Parameters<Parameters<IdlePage["listen"]>[0]>[0]) => { for (const listener of listeners) listener(happened); };
  const page: IdlePage = {
    hidden: () => hidden,
    calendar: () => shown,
    time: () => ({ now, untilNextMinute: 60_000 }),
    theme: () => theme,
    wantsLessMotion: () => lessMotion,
    releaseField() {
      const held = focus;
      focus = "nothing";
      return () => { focus = held; };
    },
    listen(listener) { listeners.push(listener); },
  };
  return {
    ...page,
    hide() { hidden = true; tell("hidden"); },
    show() { hidden = false; tell("shown"); },
    leave() { tell("left"); },
    /** The calendar is shown, on a page that opened without it. */
    showCalendar(data: CalendarData) { shown = data; tell("calendar shown"); },
    /** The display is set to reduced effects, or to full ones again. */
    setLessMotion(less: boolean) { lessMotion = less; tell("appearance changed"); },
    setTheme(next: ScreensaverTheme) { theme = next; tell("appearance changed"); },
    resize() { tell("resized"); },
    setTime(time: string) { now = { ...now, time }; },
    focusField() { focus = "field"; },
    focus: () => focus,
  };
}

/** The layer over the page. */
export function inMemoryLayer() {
  let over: "nothing" | "picture" | "clear layer" = "nothing";
  let size: ScreenSize = { width: 1920, height: 1080, pixelRatio: 1 };
  const drawing = new Set<(time: number) => void>();
  const layer: IdleLayer = {
    cover() {
      over = "picture";
      return { canvas: { width: size.width, height: size.height, getContext: () => null }, size };
    },
    size: () => size,
    eachFrame(draw) {
      drawing.add(draw);
      return () => { drawing.delete(draw); };
    },
    turnClear() { over = "clear layer"; },
    remove() { over = "nothing"; },
  };
  return {
    ...layer,
    /** What lies over the page. */
    over: () => over,
    /** The screen is drawn at this time. */
    draws(time: number) { for (const draw of [...drawing]) draw(time); },
    /** Whether anything still asks to be told of the next frame. */
    isDrawing: () => drawing.size > 0,
    resizeTo(next: ScreenSize) { size = next; },
  };
}

/** A screensaver that draws nothing and notes what it is told. */
export function inMemoryScreensaver({ fails }: { fails?: "start" | "frame" | "stop" } = {}) {
  const told: string[] = [];
  const failing = (call: string) => { if (call === fails) throw new Error("This screensaver fails"); };
  const screensaver: Screensaver = {
    start({ data, now }) {
      told.push(`start ${data.title} ${now.time}`);
      failing("start");
      return {
        frame(time) { told.push(`frame ${Math.round(time)}`); failing(time === 0 ? "" : "frame"); },
        clock({ time }) { told.push(`clock ${time}`); },
        resize({ width, height }) { told.push(`resize ${width}x${height}`); },
        theme({ name }) { told.push(`theme ${name}`); },
        stop() { told.push("stop"); failing("stop"); },
      };
    },
  };
  return { ...screensaver, told };
}
