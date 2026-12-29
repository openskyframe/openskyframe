// The idle module with in-memory adapters, on a wall display whose screensaver is a plugin (#368): when it is asked for
// what, what happens as it fails or hangs, and what takes its place.
import assert from "node:assert/strict";
import { test } from "node:test";
import { startIdleDisplay } from "../src/browser/idle-display.ts";
import { inMemoryInputs, inMemoryLayer, inMemoryPage, inMemoryPlugin, inMemoryScreensaver } from "../src/browser/idle-display-memory.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";
import type { CalendarSnapshot } from "../src/browser/calendar-snapshot.ts";
import type { IdleSettings } from "../src/browser/idle-settings.ts";
import type { PluginTakes } from "../src/browser/screensaver-plugin.ts";
import type { CalendarData } from "../src/browser/screensaver.ts";

const second = 1000;
const minute = 60 * second;
const frameTime = 34;
const noon = Date.UTC(2027, 5, 10, 17);

/** A page of a wall display whose screensaver is a plugin, or Falling pieces with `plugin: false`. */
function open({ takes, plugin: hasPlugin = true, lessMotion = false, calendar }: { takes?: Partial<PluginTakes>; plugin?: boolean; lessMotion?: boolean; calendar?: CalendarData } = {}) {
  const clock = inMemoryClock(noon);
  const plugin = inMemoryPlugin({ takes });
  const [inputs, page, builtIn] = [inMemoryInputs(), inMemoryPage({ calendar }), inMemoryScreensaver()];
  const layer = inMemoryLayer(hasPlugin ? { plugin } : {});
  page.follow(clock);
  if (lessMotion) page.setLessMotion(true);
  const idleness = startIdleDisplay({ clock, storage: inMemoryStorage(), session: inMemoryStorage(), inputs, page, layer, screensaver: builtIn });
  let time = 0;
  return {
    clock, plugin, inputs, page, layer, idleness, builtIn,
    /** The next moment that the screen is drawn at, a frame later or as much later as is said. */
    draws(after = frameTime) { layer.draws(time += after); },
    reply(changed: Partial<CalendarSnapshot>) { idleness.showCalendar({ title: "June 2027", month: "2027-06", calendarHtml: "[]", ...changed } as CalendarSnapshot); },
  };
}

/** The same page after ten minutes without a touch, with the plugin asked for its start and its first frame. */
function idle(options: Parameters<typeof open>[0] = {}) {
  const wall = open(options);
  wall.clock.advance(10 * minute);
  return wall;
}

/** The same with the plugin's first frame drawn. */
function drawing(options: Parameters<typeof open>[0] = {}) {
  const wall = idle(options);
  wall.plugin.answers();
  assert.equal(wall.layer.over(), "plugin");
  return wall;
}

test("a display with a plugin starts it after ten minutes in place of Falling pieces; the page stays on screen until its first frame is drawn, and a touch ends it at once whether that has come or not", () => {
  for (const answers of [false, true]) {
    const wall = idle();
    assert.deepEqual(wall.plugin.told, ["start June 2027 12:10 PM", "frame 0"]);
    assert.deepEqual(wall.builtIn.told, []);
    assert.equal(wall.layer.over(), "nothing");
    assert.equal(wall.idleness.holdsPage(), true);
    if (answers) wall.plugin.answers();
    assert.equal(wall.layer.over(), answers ? "plugin" : "nothing");
    const touch = wall.inputs.press();
    assert.deepEqual([wall.layer.over(), wall.plugin.running(), wall.layer.isDrawing()], ["clear layer", 0, false]);
    touch.lift();
    assert.equal(touch.reachedPage(), false);
    wall.clock.advance(minute);
    assert.equal(wall.layer.over(), "nothing");
  }
});

/** A calendar with something in every part of it. */
const calendar: CalendarData = {
  view: "month", title: "June 2027", weekdays: ["Sunday", "Monday"], empty: "No events this month.",
  days: [{
    date: "2027-06-10", day: 10, heading: "Thursday, June 10", weekend: false, today: true, more: 2,
    events: [{ id: "a", title: "Choir practice", time: "9:00 AM", allDay: false, from: null, to: null, profiles: ["Juno"] }],
  }],
  profiles: [{ id: "Juno", name: "Juno", colour: "violet" }],
  place: { rem: 20, calendar: { x: 10, y: 20, width: 300, bottom: 400, weeks: [{ y: 5, height: 60 }] }, title: { x: 7, y: 8 } },
};

test("a plugin is given all that Falling pieces is given, at the same moments: the start, each frame, a changed calendar, a new minute, a new size and a new theme", () => {
  const [ofPlugin, ofBuiltIn] = [true, false].map((plugin) => {
    const wall = open({ plugin, calendar });
    wall.page.setTheme({ name: "light", colours: { background: "white", text: "black" }, plain: true });
    const all = plugin ? wall.plugin.given : wall.builtIn.given;
    const at: unknown[][][] = [];
    const now = (act: () => void) => {
      const before = all.length;
      act();
      at.push(all.slice(before));
      if (plugin) wall.plugin.answers();
    };
    now(() => wall.clock.advance(10 * minute));
    now(() => wall.draws());
    now(() => wall.draws());
    now(() => wall.reply({ calendarHtml: JSON.stringify([{ events: [{ title: "Dentist" }] }]) }));
    now(() => wall.clock.advance(minute));
    now(() => { wall.layer.resizeTo({ width: 1080, height: 1920, pixelRatio: 1 }); wall.page.resize(); });
    now(() => wall.page.setTheme({ name: "dark", colours: { background: "black", text: "white" } }));
    now(() => wall.draws(5 * second));
    return at;
  });
  assert.deepEqual(ofPlugin, ofBuiltIn);
  assert.deepEqual(ofPlugin.map((calls) => calls.map(([call]) => call)), [
    ["start", "frame"], [], ["frame"], ["update"], ["clock"], ["update", "resize"], ["theme"], ["frame"],
  ]);
  assert.deepEqual((ofPlugin[0][0][1] as { data: CalendarData }).data, calendar);
});

test("a frame is asked for only after all that was asked before is done, and about thirty times a second at most", () => {
  const wall = drawing();
  wall.draws();
  const frames = () => wall.plugin.told.filter((call) => call.startsWith("frame")).length;
  assert.equal(frames(), 1);
  wall.draws();
  assert.equal(frames(), 2);
  for (let drawn = 0; drawn < 10; drawn++) wall.draws();
  assert.deepEqual([frames(), wall.plugin.asked()], [2, ["frame"]]);
  wall.plugin.answers();
  wall.draws();
  assert.equal(frames(), 3);
  wall.reply({ calendarHtml: JSON.stringify([{ events: [{ title: "Dentist" }] }]) });
  wall.plugin.answers("first");
  assert.deepEqual(wall.plugin.asked(), ["update"]);
  wall.draws();
  assert.equal(frames(), 3);
  wall.plugin.answers();
  // Ten seconds of a screen that is drawn so many times a second, and how many frames that are asked for in them.
  for (const [rate, most] of [[60, 300], [120, 300], [100, 334]]) {
    const before = frames();
    for (let drawn = 0; drawn < rate * 10; drawn++) {
      wall.draws(1000 / rate);
      wall.plugin.answers();
    }
    assert.ok(frames() - before <= most && frames() - before >= most - 10, `${frames() - before} at ${rate} Hz`);
  }
});

/** The still calendar shows, the plugin's run was ended without being told, and says no more, and a touch brings the calendar back. */
function assertFailed(wall: ReturnType<typeof open>) {
  assert.deepEqual([wall.layer.over(), wall.plugin.started(), wall.plugin.running()], ["still calendar", 1, 0]);
  assert.equal(wall.plugin.told.filter((call) => call === "stop").length, 0);
  assert.deepEqual(wall.builtIn.told, []);
  const drawn = wall.layer.stills.length;
  for (const status of ["failed", "done", "moved"] as const) wall.plugin.says({ status }, 0);
  wall.draws();
  assert.deepEqual([wall.layer.over(), wall.layer.stills.length, wall.plugin.running()], ["still calendar", drawn, 0]);
  // Until wake: neither minutes, nor changed calendars, nor a changed theme bring it back.
  wall.clock.advance(20 * minute);
  wall.reply({ calendarHtml: JSON.stringify([{ events: [{ title: "Dentist" }] }]) });
  wall.page.setTheme({ name: "dark", colours: {} });
  wall.page.stateAppearanceAgain();
  assert.deepEqual([wall.layer.over(), wall.plugin.started()], ["still calendar", 1]);
  assert.equal(wall.idleness.holdsPage(), true);
  const touch = wall.inputs.press();
  assert.equal(wall.layer.over(), "clear layer");
  touch.lift();
  assert.equal(touch.reachedPage(), false);
  wall.clock.advance(10 * minute);
  // The next time that nobody touches the display is another run.
  assert.equal(wall.plugin.started(), 2);
}

for (const [call, asks] of Object.entries({
  start: undefined,
  "first frame": (wall) => wall.plugin.answers("first"),
  "later frame": (wall) => { wall.plugin.answers(); wall.draws(); wall.draws(); },
  update: (wall) => { wall.plugin.answers(); wall.reply({ calendarHtml: JSON.stringify([{ events: [{ title: "Oculist" }] }]) }); },
  clock: (wall) => { wall.plugin.answers(); wall.clock.advance(minute); },
  resize: (wall) => { wall.plugin.answers(); wall.page.resize(); wall.plugin.answers("first"); },
  theme: (wall) => { wall.plugin.answers(); wall.page.setTheme({ name: "dark", colours: {} }); },
  timer: (wall) => wall.plugin.answers(),
} satisfies Record<string, ((wall: ReturnType<typeof open>) => void) | undefined>)) {
  test(`an error in a plugin's ${call} ends the run once and shows the still calendar until wake`, () => {
    const wall = idle();
    asks?.(wall);
    assert.equal(wall.plugin.asked()[0], call === "timer" ? undefined : call.endsWith("frame") ? "frame" : call);
    wall.plugin.says({ status: "failed" });
    assertFailed(wall);
  });
}

test("a plugin that has drawn no frame 5 seconds after it was started is ended, started or not, and the still calendar shows; one that draws just before goes on", () => {
  for (const started of [false, true]) {
    const wall = idle();
    if (started) wall.plugin.answers("first");
    wall.clock.advance(5 * second - 1);
    assert.equal(wall.plugin.running(), 1);
    wall.clock.advance(1);
    assertFailed(wall);
  }
  const wall = idle();
  wall.clock.advance(5 * second - 1);
  wall.plugin.answers();
  wall.clock.advance(30 * second);
  assert.deepEqual([wall.layer.over(), wall.plugin.running()], ["plugin", 1]);
});

test("a later call that takes more than 2 seconds ends the run and shows the still calendar; a frame of 1.9 seconds does not, nor do several calls that take 1.9 seconds each", () => {
  for (const ask of [
    (wall: ReturnType<typeof open>) => { wall.draws(); wall.draws(); },
    (wall: ReturnType<typeof open>) => wall.page.setTheme({ name: "dark", colours: {} }),
  ]) {
    const wall = drawing();
    ask(wall);
    wall.clock.advance(2 * second);
    assert.equal(wall.plugin.running(), 1);
    wall.clock.advance(1);
    assertFailed(wall);
  }
  const wall = drawing();
  wall.draws();
  wall.draws();
  wall.clock.advance(1900);
  wall.plugin.answers();
  wall.clock.advance(10 * second);
  wall.draws();
  wall.page.resize();
  assert.deepEqual(wall.plugin.asked(), ["frame", "update", "resize"]);
  for (let call = 0; call < 3; call++) {
    wall.clock.advance(1900);
    wall.plugin.answers("first");
  }
  wall.clock.advance(10 * second);
  assert.deepEqual([wall.layer.over(), wall.plugin.running()], ["plugin", 1]);
});

test("a plugin without update, resize or theme is started again when one is due, with what is new, and the picture before stays on screen until the new one has drawn; one without clock is not told the time", () => {
  const dentist = JSON.stringify([{ events: [{ title: "Dentist" }] }]);
  for (const [missing, act, begins] of [
    ["update", (wall) => wall.reply({ title: "July 2027", month: "2027-07", calendarHtml: dentist }), "start July 2027 12:10 PM in place of another picture"],
    ["resize", (wall) => wall.page.resize(), "start June 2027 12:10 PM in place of another picture"],
    ["theme", (wall) => wall.page.setTheme({ name: "dark", colours: {} }), "start June 2027 12:10 PM in place of another picture"],
  ] satisfies [keyof PluginTakes, (wall: ReturnType<typeof open>) => void, string][]) {
    const wall = drawing({ takes: { [missing]: false } });
    wall.plugin.told.length = 0;
    act(wall);
    assert.deepEqual(wall.plugin.told.filter((call) => /^(?:start|stop|frame)/.test(call)), ["stop", begins, "frame 0"], missing);
    assert.deepEqual([wall.plugin.started(), wall.plugin.running(), wall.layer.over()], [2, 1, "plugin"], missing);
    wall.plugin.answers();
    // The same reply again is nothing new.
    wall.plugin.told.length = 0;
    if (missing === "update") act(wall);
    wall.clock.advance(minute);
    assert.deepEqual(wall.plugin.told, ["clock 12:11 PM"], missing);
  }
  const wall = drawing({ takes: { clock: false } });
  wall.plugin.told.length = 0;
  wall.clock.advance(3 * minute);
  assert.deepEqual([wall.plugin.told, wall.plugin.started()], [[], 1]);
});

test("a window of another size does not start a plugin again that has resize and no update, unless the calendar shows something else in it", () => {
  const wall = drawing({ takes: { update: false } });
  wall.page.resize();
  assert.deepEqual([wall.plugin.started(), wall.plugin.told.at(-1)], [1, "resize 1920x1080"]);
});

test("what changes before a plugin has drawn its first frame is told once it has, as it is then", () => {
  const wall = idle();
  wall.page.setTheme({ name: "dark", colours: {} });
  wall.reply({ calendarHtml: JSON.stringify([{ events: [{ title: "Dentist" }] }]) });
  wall.reply({ calendarHtml: JSON.stringify([{ events: [{ title: "Oculist" }] }]) });
  assert.deepEqual(wall.plugin.told, ["start June 2027 12:10 PM", "frame 0"]);
  wall.plugin.answers();
  assert.deepEqual(wall.plugin.told.slice(2), ["theme dark", "update June 2027: Oculist"]);
});

test("with Reduced effects no plugin is started, one that runs gives way to the still calendar, and full effects start it anew over that", () => {
  const wall = idle({ lessMotion: true });
  assert.deepEqual([wall.layer.over(), wall.plugin.started()], ["still calendar", 0]);
  wall.page.setLessMotion(false);
  assert.deepEqual([wall.layer.over(), wall.plugin.told[0]], ["still calendar", "start June 2027 12:10 PM in place of another picture"]);
  wall.plugin.answers();
  assert.equal(wall.layer.over(), "plugin");
  wall.page.setLessMotion(true);
  assert.deepEqual([wall.layer.over(), wall.plugin.started(), wall.plugin.running()], ["still calendar", 1, 0]);
});

test("a running plugin goes on with the server lost, under \"Connection lost\"; a run that begins then is of Falling pieces, and one after the server is back is the plugin's", () => {
  const wall = drawing();
  wall.idleness.loseServer();
  wall.clock.advance(minute);
  wall.plugin.answers();
  assert.deepEqual([wall.layer.over(), wall.plugin.running(), wall.layer.says()?.words], ["plugin", 1, "Connection lost"]);
  wall.inputs.press().lift();
  wall.clock.advance(10 * minute);
  assert.deepEqual([wall.layer.over(), wall.plugin.started(), wall.builtIn.told[0]], ["picture", 1, "start June 2027 12:21 PM"]);
  wall.inputs.press().lift();
  wall.reply({});
  wall.clock.advance(10 * minute);
  assert.equal(wall.plugin.started(), 2);
});

test("a plugin whose text the server does not send has not failed: Falling pieces shows in its place until wake, and the plugin is asked for again after that", () => {
  const wall = idle();
  wall.plugin.says({ status: "unavailable" });
  assert.deepEqual([wall.layer.over(), wall.plugin.running(), wall.builtIn.told[0]], ["picture", 0, "start June 2027 12:10 PM"]);
  wall.clock.advance(20 * second);
  assert.equal(wall.layer.over(), "picture");
  wall.inputs.press().lift();
  wall.clock.advance(10 * minute);
  assert.equal(wall.plugin.started(), 2);
});

test("a plugin ends as the display goes dark, as its page is hidden, and at a touch or a key, and is not told: its frame is gone before it could hear", () => {
  for (const [end, over] of [
    [(wall: ReturnType<typeof open>) => { for (let passed = 0; passed < 350; passed++) { wall.clock.advance(minute); wall.plugin.answers(); } }, "black"],
    [(wall: ReturnType<typeof open>) => wall.page.hide(), "nothing"],
    [(wall: ReturnType<typeof open>) => { wall.inputs.press(); }, "clear layer"],
    [(wall: ReturnType<typeof open>) => { wall.inputs.key("a"); }, "nothing"],
  ] as const) {
    const wall = drawing();
    end(wall);
    assert.deepEqual([wall.layer.over(), wall.plugin.running(), wall.plugin.told.includes("stop")], [over, 0, false]);
  }
});

/** The administrator saves these idle settings, and the page is told of them with the reply that brings them, which may have another calendar. */
function administratorSaves(wall: ReturnType<typeof open>, settings: Partial<IdleSettings>, changed: Partial<CalendarSnapshot> = {}) {
  const snapshot = { title: "June 2027", month: "2027-06", calendarHtml: "[]", ...changed } as CalendarSnapshot;
  wall.idleness.showCalendar(snapshot);
  wall.page.setIdleSettings(settings);
  wall.idleness.idleSettingsChanged(snapshot);
}

test("idle settings saved while a plugin runs act as they do under Falling pieces, whether or not its first frame is there: it ends for the page or for dark, and one that is still due goes on and is not started again", () => {
  for (const [what, settings, expected] of [
    ["the screensaver's time made longer", { screensaverAfterMinutes: 30 }, "nothing"],
    ["Dark only, later than now", { whenIdle: "dark", darkAfterMinutes: 60 }, "nothing"],
    ["Dark only, at a time that has passed", { whenIdle: "dark", darkAfterMinutes: 5 }, "black"],
    ["both, at times that have passed", { screensaverAfterMinutes: 2, darkAfterMinutes: 5 }, "black"],
    ["Screensaver only", { whenIdle: "screensaver" }, "goes on"],
    ["the settings as they were", {}, "goes on"],
  ] as const) {
    for (const [picture, wall] of [["Falling pieces", idle({ plugin: false })], ["a plugin", drawing()], ["a plugin without its first frame", idle()]] as const) {
      const name = `${what}, under ${picture}`;
      const [before, released] = [wall.layer.over(), { times: 0 }];
      wall.idleness.onRelease(() => { released.times++; });
      administratorSaves(wall, settings);
      const goesOn = expected === "goes on";
      assert.equal(wall.layer.over(), goesOn ? before : expected, name);
      assert.equal(wall.idleness.holdsPage(), expected !== "nothing", name);
      assert.equal(released.times, expected === "nothing" ? 1 : 0, name);
      assert.equal(wall.layer.isDrawing(), goesOn, name);
      if (picture === "Falling pieces") continue;
      assert.deepEqual([wall.plugin.started(), wall.plugin.running(), wall.builtIn.told], [1, goesOn ? 1 : 0, []], name);
      if (!goesOn) {
        // What the plugin says or leaves unsaid after that brings nothing back.
        wall.clock.advance(20 * second);
        assert.equal(wall.layer.over(), expected, name);
      }
    }
  }
});

test("idle settings that leave a dark display its plugin have one start with no touch, the display dark until the first frame, and the plugin then has the calendar of the reply that brought them", () => {
  const wall = open();
  wall.page.setIdleSettings({ whenIdle: "dark", darkAfterMinutes: 5 });
  wall.idleness.idleSettingsChanged();
  wall.clock.advance(12 * minute);
  assert.deepEqual([wall.layer.over(), wall.plugin.started()], ["black", 0]);
  administratorSaves(wall, { whenIdle: "screensaver" }, { calendarHtml: JSON.stringify([{ events: [{ title: "Dentist" }] }]) });
  assert.deepEqual([wall.layer.over(), wall.plugin.told], ["black", ["start June 2027 12:12 PM", "frame 0"]]);
  wall.plugin.answers();
  assert.deepEqual([wall.layer.over(), wall.plugin.told.slice(2), wall.builtIn.told], ["plugin", ["update June 2027: Dentist"], []]);
});

test("a plugin that failed is not tried again by other idle settings: the still calendar shows, also after dark, until a touch", () => {
  const wall = drawing();
  wall.plugin.says({ status: "failed" });
  assert.equal(wall.layer.over(), "still calendar");
  administratorSaves(wall, { whenIdle: "screensaver", screensaverAfterMinutes: 5 });
  assert.equal(wall.layer.over(), "still calendar");
  administratorSaves(wall, { whenIdle: "dark", darkAfterMinutes: 5 });
  assert.equal(wall.layer.over(), "black");
  administratorSaves(wall, { whenIdle: "screensaver" });
  assert.deepEqual([wall.layer.over(), wall.plugin.started()], ["still calendar", 1]);
  wall.inputs.press().lift();
  wall.clock.advance(10 * minute);
  assert.equal(wall.plugin.started(), 2);
});
