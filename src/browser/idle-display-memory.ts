// In-memory adapters for the idle module: a wall display that exists only in a test. With the clock and the storage of
// wall-connection-memory.ts, a test builds them, hands them to startIdleDisplay, says what happens, and reads what the
// household would see. Nothing here is served to a browser.
import type { IdleInput, IdleInputs, IdleLabel, IdleLayer, IdlePage, IdleScreen, PluginRun, PluginSays } from "./idle-display.ts";
import { reckonRound } from "./falling-round.ts";
import type { GivenRound, ReckonedRound, RoundReckoner } from "./falling-round.ts";
import { defaultIdleSettings } from "./idle-settings.ts";
import { screensaverNow } from "./screensaver-now.ts";
import type { IdleSettings } from "./idle-settings.ts";
import type { PluginCall, PluginTakes } from "./screensaver-plugin.ts";
import type { CalendarData, CalendarPlace, Screensaver, ScreensaverTheme, ScreenSize } from "./screensaver.ts";
import type { StillCalendar } from "./still-calendar.ts";
import { calendarViewNamed } from "./wall-addresses.ts";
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
  let idleSettings = defaultIdleSettings;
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
    idleSettings: () => idleSettings,
    calendar: () => shown,
    // A snapshot whose calendar is written as the dates themselves, in JSON. The rest is as it was shown. A hidden page lays out a reply all the same.
    laidOut(snapshot) {
      if (!snapshot) return shown;
      // As the real page has it: a reply of another kind of view than the one on the page is not laid out.
      const view = calendarViewNamed(snapshot)?.kind;
      if (view === undefined || view !== (shown?.view ?? "month")) return undefined;
      return { view, title: snapshot.title, weekdays: shown?.weekdays ?? [], days: JSON.parse(snapshot.calendarHtml), profiles: shown?.profiles ?? [], empty: shown?.empty ?? "", place: laidOutAt };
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
    /** The page states these idle settings from now on, and the default ones for what is left out. */
    setIdleSettings(settings: Partial<IdleSettings>) { idleSettings = { ...defaultIdleSettings, ...settings }; },
    setTheme(next: ScreensaverTheme) { theme = next; tell("appearance changed"); },
    /** A reply states the appearance the display has already: the browser tells of that too. */
    stateAppearanceAgain() { tell("appearance changed"); },
    resize() { tell("resized"); },
    /** The page tells the time in Chicago by this clock, and by how far the server's is ahead of it as the page opens. */
    follow(clock: Pick<WallClock, "now">, serverAhead = 0) {
      const openedAt = clock.now();
      time = () => screensaverNow({ householdTimezone: "America/Chicago", serverTime: openedAt + serverAhead, displayTimeAtRefresh: openedAt, displayTime: clock.now() });
    },
    focusField() { focus = "field"; },
    focus: () => focus,
    /** How many times a field was given its focus back. */
    focusedTimes: () => focusedTimes,
  };
}

/** The layer over the page. With `fails`, no still calendar can be drawn on it. With `plugin`, that is the display's screensaver. */
export function inMemoryLayer({ fails = false, plugin }: { fails?: boolean; plugin?: ReturnType<typeof inMemoryPlugin> } = {}) {
  let over: "nothing" | "picture" | "plugin" | "still calendar" | "black" | "clear layer" = "nothing";
  let size: ScreenSize = { width: 1920, height: 1080, pixelRatio: 1 };
  let label: IdleLabel | undefined;
  const stills: (StillCalendar & { size: ScreenSize })[] = [];
  const drawing = new Set<(time: number) => void>();
  const layer: IdleLayer = {
    cover() {
      plugin?.leavesPage();
      over = "picture";
      return { canvas: { width: size.width, height: size.height, getContext: () => null }, size };
    },
    ...plugin && { coverWithPlugin: (says) => plugin.run(says, () => { over = "plugin"; }) },
    drawStillCalendar(still) {
      if (fails) throw new Error("This still calendar fails");
      plugin?.leavesPage();
      over = "still calendar";
      stills.push({ ...still, size });
    },
    coverInBlack() { plugin?.leavesPage(); over = "black"; },
    size: () => size,
    eachFrame(draw) {
      drawing.add(draw);
      return () => { drawing.delete(draw); };
    },
    turnClear() { plugin?.leavesPage(); over = "clear layer"; },
    remove() { plugin?.leavesPage(); over = "nothing"; },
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
  const given: unknown[][] = [];
  const failing = (call: string) => { if (call === fails) throw new Error("This screensaver fails"); };
  const screensaver: Screensaver = {
    start({ canvas: _, moved: __, ...options }) {
      const { data, now, replaces } = options;
      given.push(["start", options]);
      told.push(`start ${data.title} ${now.time}${replaces ? " in place of another picture" : ""}`);
      failing("start");
      return {
        frame(time) { given.push(["frame", time]); told.push(`frame ${Math.round(time)}`); failing(time === 0 ? "" : "frame"); },
        update(data) {
          const { title, days } = data;
          given.push(["update", data]);
          told.push(`update ${title}: ${days.flatMap(({ events }) => events.map((entry) => entry.title)).join(", ")}`);
          failing("update");
        },
        clock(now) { given.push(["clock", now]); told.push(`clock ${now.time}`); },
        resize(size, place) { given.push(["resize", size, place]); told.push(`resize ${size.width}x${size.height}`); },
        theme(theme) { given.push(["theme", theme]); told.push(`theme ${theme.name}`); },
        stop() { told.push("stop"); failing("stop"); },
      };
    },
  };
  return { ...screensaver, told, /** Each call but the end, with all that it was given besides the canvas and `moved`. */ given };
}

/**
 * A screensaver plugin that notes what it is told, as the screensaver above does. It answers nothing by itself: a test
 * says when it has done what it was asked, or what else it says. A run that is ended hears of it only while its frame is
 * on the page, which is where another run takes its place: everything else takes the frame away in the same moment.
 */
export function inMemoryPlugin({ takes = {} }: { takes?: Partial<PluginTakes> } = {}) {
  const plugin = inMemoryScreensaver();
  const runs: { says: (said: PluginSays) => void; asked: PluginCall[]; running: boolean; onPage: boolean; stop?: () => void }[] = [];
  const latest = () => runs[runs.length - 1];
  return {
    told: plugin.told,
    given: plugin.given,
    /** How many times it was started, and how many of these runs have not been ended. */
    started: () => runs.length,
    running: () => runs.filter(({ running }) => running).length,
    /** The calls that it has not answered yet. */
    asked: () => latest().asked.map(({ call }) => call),
    /** It has done what it was asked first, or all that it was asked. */
    answers(which: "first" | "all" = "all") {
      const { asked, says } = latest();
      do {
        const call = asked.shift();
        if (!call) return;
        says(call.call === "start" ? { status: "started", takes: { update: true, clock: true, resize: true, theme: true, ...takes } } : { status: "done" });
      } while (which === "all");
    },
    /** What a run says of itself, the latest unless another is named. */
    says(said: PluginSays, run = runs.length - 1) { runs[run].says(said); },
    /** What takes the frames of all runs away, before any of them has heard what it was told last. */
    leavesPage() { for (const run of runs) run.onPage = false; },
    run(says: (said: PluginSays) => void, covers: () => void): PluginRun {
      const before = runs.at(-1);
      if (before?.onPage) before.stop?.();
      const run: (typeof runs)[number] = { says, asked: [], running: true, onPage: true };
      runs.push(run);
      let drawing: ReturnType<Screensaver["start"]> | undefined;
      return {
        tell(asked) {
          if (asked.call === "stop") {
            run.stop = () => drawing?.stop?.();
            return;
          }
          run.asked.push(asked);
          switch (asked.call) {
            case "start": drawing = plugin.start({ ...asked.options, canvas: { width: 0, height: 0, getContext: () => null }, moved() {} }); break;
            case "frame": drawing?.frame(asked.time); break;
            case "update": drawing?.update?.(asked.data); break;
            case "clock": drawing?.clock?.(asked.now); break;
            case "resize": drawing?.resize?.(asked.size, asked.place); break;
            case "theme": drawing?.theme?.(asked.theme);
          }
        },
        covers,
        end() { run.running = false; },
      };
    },
  };
}

/**
 * What reckons the rounds of Falling pieces, in place of a worker. It answers as soon as it is asked, or with `waits`
 * only when a test says so. What goes in and out is copied as a worker's messages are, which fails for anything but plain values.
 */
export function inMemoryReckoner({ waits = false }: { waits?: boolean } = {}) {
  const asked: { given: GivenRound; fails?: () => void; outcome?: ReckonedRound | "none"; stopped: boolean }[] = [];
  function answer(one: (typeof asked)[number], outcome?: "none") {
    if (one.stopped) return;
    const work = reckonRound(one.given);
    let step = work.next();
    while (!outcome && !step.done) step = work.next();
    one.outcome = outcome ?? (step.done ? structuredClone(step.value) : undefined);
  }
  const reckoner: RoundReckoner = {
    reckon(given, fails) {
      const one: (typeof asked)[number] = { given: structuredClone(given), fails, stopped: false };
      // One that answers at once keeps nothing, as a worker that has ended does.
      if (waits) asked.push(one);
      else answer(one);
      return { outcome: () => one.outcome, stop() { one.stopped = true; } };
    },
  };
  const open = () => asked.filter(({ outcome, stopped }) => !outcome && !stopped);
  return {
    ...reckoner,
    /** All that one that waits was asked so far, in order, and how many of these it still has to answer. */
    asked: () => asked.map(({ given }) => given),
    open: () => open().length,
    /** It is done with what it was asked last. */
    answers() { for (const one of open()) answer(one); },
    /** It found no round. */
    fails() { for (const one of open()) answer(one, "none"); },
    /** It cannot reckon, as a worker whose script does not arrive. */
    breaks() {
      for (const one of open()) {
        one.stopped = true;
        one.fails?.();
      }
    },
  };
}
