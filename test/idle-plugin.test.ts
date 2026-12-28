// The idle module with in-memory adapters, on a wall display whose screensaver is a plugin (#368): when it is asked for
// what, what happens as it fails or hangs, and what takes its place.
import assert from "node:assert/strict";
import { test } from "node:test";
import { startIdleDisplay } from "../src/browser/idle-display.ts";
import { inMemoryInputs, inMemoryLayer, inMemoryPage, inMemoryPlugin, inMemoryScreensaver } from "../src/browser/idle-display-memory.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";
import type { CalendarSnapshot } from "../src/browser/calendar-snapshot.ts";
import type { PluginTakes } from "../src/browser/screensaver-plugin.ts";

const second = 1000;
const minute = 60 * second;
const frameTime = 34;
const noon = Date.UTC(2027, 5, 10, 17);

/** A page of a wall display whose screensaver is a plugin, or Falling pieces with `plugin: false`. */
function open({ takes, plugin: hasPlugin = true, lessMotion = false }: { takes?: Partial<PluginTakes>; plugin?: boolean; lessMotion?: boolean } = {}) {
  const clock = inMemoryClock(noon);
  const plugin = inMemoryPlugin({ takes });
  const [inputs, page, builtIn] = [inMemoryInputs(), inMemoryPage(), inMemoryScreensaver()];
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

test("a plugin is told what Falling pieces is told, at the same moments: the start, each frame, a changed calendar, a new minute, a new size, a new theme and the end", () => {
  const told = [true, false].map((plugin) => {
    const wall = open({ plugin });
    const all = plugin ? wall.plugin.told : wall.builtIn.told;
    const at: string[][] = [];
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
    now(() => wall.page.setTheme({ name: "dark", colours: {} }));
    now(() => wall.draws(5 * second));
    now(() => wall.inputs.press());
    return at;
  });
  assert.deepEqual(told[0], told[1]);
  assert.deepEqual(told[0].map((calls) => calls.map((call) => call.split(" ")[0])), [
    ["start", "frame"], [], ["frame"], ["update"], ["clock"], ["update", "resize"], ["theme"], ["frame"], ["stop"],
  ]);
});

test("a frame is asked for only after all that was asked before is done, and at most thirty times a second", () => {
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
  // A screen that is drawn 120 times a second, for ten seconds.
  const before = frames();
  for (let drawn = 0; drawn < 1200; drawn++) {
    wall.draws(1000 / 120);
    wall.plugin.answers();
  }
  assert.ok(frames() - before <= 300 && frames() - before >= 290, String(frames() - before));
});

/** The still calendar shows, the plugin's run was ended once and says no more, and a touch brings the calendar back. */
function assertFailed(wall: ReturnType<typeof open>) {
  assert.deepEqual([wall.layer.over(), wall.plugin.started(), wall.plugin.running()], ["still calendar", 1, 0]);
  assert.equal(wall.plugin.told.filter((call) => call === "stop").length, 1);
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

test("a plugin ends as the display goes dark, and as its page is hidden", () => {
  for (const [end, over] of [
    [(wall: ReturnType<typeof open>) => { for (let passed = 0; passed < 350; passed++) { wall.clock.advance(minute); wall.plugin.answers(); } }, "black"],
    [(wall: ReturnType<typeof open>) => wall.page.hide(), "nothing"],
  ] as const) {
    const wall = drawing();
    end(wall);
    assert.deepEqual([wall.layer.over(), wall.plugin.running(), wall.plugin.told.at(-1)], [over, 0, "stop"]);
  }
});
