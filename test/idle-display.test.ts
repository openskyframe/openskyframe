// The idle module with in-memory adapters: what the household sees at a wall display that nobody touches, and what the
// touch that wakes it does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkBrowserScript } from "../src/browser-script.ts";
import { startIdleDisplay } from "../src/browser/idle-display.ts";
import * as inMemoryAdapters from "../src/browser/idle-display-memory.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";
import { wallScript } from "../src/wall-view.ts";

const { inMemoryInputs, inMemoryLayer, inMemoryPage, inMemoryScreensaver } = inMemoryAdapters;
const second = 1000;
const minute = 60 * second;
const noon = Date.UTC(2027, 5, 10, 17);

type Display = { clock: ReturnType<typeof inMemoryClock>; storage: ReturnType<typeof inMemoryStorage> };
const newDisplay = (): Display => ({ clock: inMemoryClock(noon), storage: inMemoryStorage() });

/** Opens a page of a wall display, a new display unless it is given one. */
function open({ display = newDisplay(), page = inMemoryPage(), screensaver = inMemoryScreensaver() } = {}) {
  const inputs = inMemoryInputs();
  const layer = inMemoryLayer();
  startIdleDisplay({ ...display, inputs, page, layer, screensaver });
  return { ...display, display, inputs, page, layer, told: screensaver.told, sees: () => layer.over() === "picture" ? "screensaver" : "calendar" };
}

/** A page whose screensaver is running. */
function idle(options: Parameters<typeof open>[0] = {}) {
  const wall = open(options);
  wall.clock.advance(10 * minute);
  assert.equal(wall.sees(), "screensaver");
  return wall;
}

test("a wall display nobody has touched for ten minutes shows its screensaver, and not a millisecond sooner", () => {
  const wall = open();
  wall.clock.advance(10 * minute - 1);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "screensaver");
  assert.deepEqual(wall.told, ["start June 2027 12:20 PM", "frame 0"]);
});

for (const [name, input] of [
  ["a press", { kind: "press", pointer: 1 }], ["a wheel turn", { kind: "wheel" }],
  ["a key", { kind: "key down", key: "KeyA", repeats: false }], ["an input into a field", { kind: "input" }],
  ["a moving mouse", { kind: "move" }],
] as const) {
  test(`${name} starts the ten minutes again while the calendar shows, and reaches the page`, () => {
    const wall = open();
    wall.clock.advance(9 * minute);
    assert.equal(wall.inputs.does(input), true);
    wall.clock.advance(10 * minute - 1);
    assert.equal(wall.sees(), "calendar");
    wall.clock.advance(1);
    assert.equal(wall.sees(), "screensaver");
  });
}

test("a moving mouse neither ends a screensaver nor reaches the page under it", () => {
  const wall = idle();
  assert.equal(wall.inputs.does({ kind: "move" }), false);
  wall.clock.advance(minute);
  assert.equal(wall.inputs.does({ kind: "move" }), false);
  assert.equal(wall.sees(), "screensaver");
});

test("the last touch is kept from page to page: a page that opens with ten minutes already passed shows the screensaver at once, and one that opens sooner waits for the rest", () => {
  const first = open();
  first.clock.advance(3 * minute);
  first.inputs.press().lift();
  first.clock.advance(4 * minute);

  const second = open({ display: first.display });
  second.clock.advance(6 * minute - 1);
  assert.equal(second.sees(), "calendar");
  second.clock.advance(1);
  assert.equal(second.sees(), "screensaver");

  const third = open({ display: first.display });
  assert.equal(third.sees(), "screensaver");
});

test("a page the wall opens by itself does not start the ten minutes again, even when nobody has touched the display yet", () => {
  const first = open();
  first.clock.advance(6 * minute);
  const second = open({ display: first.display });
  second.clock.advance(4 * minute);
  assert.equal(second.sees(), "screensaver");
});

test("a touch on another page of the display counts here too", () => {
  const wall = open();
  const other = open({ display: wall.display, page: inMemoryPage({ calendar: "none" }) });
  wall.clock.advance(8 * minute);
  other.inputs.press().lift();
  wall.clock.advance(9 * minute);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(minute);
  assert.equal(wall.sees(), "screensaver");
  assert.equal(other.sees(), "calendar");
});

test("a clock set back counts the last touch as now, and the ten minutes run from there", () => {
  const wall = open();
  wall.clock.advance(9 * minute);
  wall.inputs.press().lift();
  // The display is started again with its clock an hour earlier.
  const reopened = open({ display: { clock: inMemoryClock(noon - 60 * minute), storage: wall.storage } });
  reopened.clock.advance(10 * minute - 1);
  assert.equal(reopened.sees(), "calendar");
  reopened.clock.advance(1);
  assert.equal(reopened.sees(), "screensaver");
});

test("a display whose browser refuses storage still shows its screensaver after ten minutes, and wakes", () => {
  const display = newDisplay();
  display.storage.refuse();
  const wall = idle({ display });
  wall.inputs.press().lift();
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(10 * minute);
  assert.equal(wall.sees(), "screensaver");
});

test("a press shows the calendar at once, and nothing of the touch reaches the page until a moment after it is lifted; the next one does", () => {
  const wall = idle();
  const touch = wall.inputs.press();
  assert.equal(wall.sees(), "calendar");
  assert.deepEqual(wall.told.slice(-1), ["stop"]);
  assert.equal(wall.layer.isDrawing(), false);
  wall.clock.advance(second);
  touch.lift();
  assert.equal(touch.reachedPage(), false);
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");

  const next = wall.inputs.press();
  next.lift();
  assert.equal(next.reachedPage(), true);
});

for (const [name, act] of [
  ["a long press, with what it opens and no click", (wall, touch) => { wall.clock.advance(5 * second); touch.heldLong(); wall.clock.advance(5 * second); touch.lift({ clicks: false }); }],
  ["a drag", (wall, touch) => { for (let step = 0; step < 50; step++) { wall.clock.advance(100); touch.drag(); } touch.lift({ clicks: false }); }],
  ["a second finger that stays after the first", (wall, touch) => {
    const other = wall.inputs.press();
    touch.lift({ clicks: false });
    wall.clock.advance(5 * second);
    assert.equal(wall.layer.over(), "clear layer");
    other.lift();
    assert.equal(other.reachedPage(), false);
  }],
] as [string, (wall: ReturnType<typeof idle>, touch: ReturnType<ReturnType<typeof inMemoryInputs>["press"]>) => void][]) {
  test(`${name} that wakes the display reaches nothing, however long it lasts, and the page is free after it`, () => {
    const wall = idle();
    const touch = wall.inputs.press();
    assert.equal(wall.sees(), "calendar");
    act(wall, touch);
    assert.equal(touch.reachedPage(), false);
    assert.equal(wall.layer.over(), "clear layer");
    wall.clock.advance(second);
    assert.equal(wall.layer.over(), "nothing");
    assert.equal(wall.inputs.does({ kind: "press", pointer: 90 }), true);
  });
}

test("a second tap that follows the waking one at once, as when a person taps twice to wake it, reaches nothing either", () => {
  const wall = idle();
  wall.inputs.press().lift();
  wall.clock.advance(150);
  const again = wall.inputs.press();
  wall.clock.advance(second);
  again.lift();
  assert.equal(again.reachedPage(), false);
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");
});

test("a mouse that keeps moving after its waking click does not keep the page covered", () => {
  const wall = idle();
  wall.inputs.press().lift();
  for (let step = 0; step < 20; step++) {
    wall.clock.advance(20);
    wall.inputs.does({ kind: "move" });
  }
  assert.equal(wall.layer.over(), "nothing");
});

test("a contact the panel goes on holding keeps no tap from the page for long: the next tap clears it away, and the one after reaches the page", () => {
  const wall = idle();
  // One contact is never lifted, so that no later one is the first on the glass.
  wall.inputs.press();
  wall.clock.advance(second);
  const tap = wall.inputs.press();
  wall.clock.advance(100);
  tap.lift();
  assert.equal(tap.reachedPage(), false);
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");
  const third = wall.inputs.press();
  third.lift();
  assert.equal(third.reachedPage(), true);

  // The same contact is still held when the display is idle again.
  wall.clock.advance(10 * minute);
  assert.equal(wall.sees(), "screensaver");
  wall.inputs.press().lift();
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");
});

test("with nobody touching it again, a contact that is never lifted covers the page for half a minute and no longer, moving or not", () => {
  const wall = idle();
  const held = wall.inputs.press();
  const pointer = 1;
  for (let time = 0; time < 29; time++) {
    wall.clock.advance(second);
    held.drag();
  }
  assert.equal(wall.layer.over(), "clear layer");
  assert.equal(held.reachedPage(), false);
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");
  // Its lift, and the click a browser makes of that, are still the waking touch's. The next touch is not.
  assert.equal(wall.inputs.does({ kind: "lift", pointer }), false);
  assert.equal(wall.inputs.does({ kind: "click" }), false);
  const next = wall.inputs.press();
  next.lift();
  assert.equal(next.reachedPage(), true);
});

test("a waking touch whose lift the browser never tells of does not keep the page covered after the next one", () => {
  const wall = idle();
  wall.inputs.press();
  wall.clock.advance(minute);
  wall.inputs.press().lift();
  wall.clock.advance(second);
  assert.equal(wall.layer.over(), "nothing");
});

test("a waking wheel turn scrolls nothing until it has stopped", () => {
  const wall = idle();
  for (let step = 0; step < 10; step++) {
    assert.equal(wall.inputs.does({ kind: "wheel" }), false);
    assert.equal(wall.sees(), "calendar");
    wall.clock.advance(100);
  }
  wall.clock.advance(second);
  assert.equal(wall.inputs.does({ kind: "wheel" }), true);
});

test("a control pressed with no pointer, as a screen reader presses one, wakes the display and is not pressed", () => {
  const wall = idle();
  assert.equal(wall.inputs.does({ kind: "click" }), false);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(second);
  assert.equal(wall.inputs.does({ kind: "click" }), true);
});

test("a key shows the calendar and types nothing until it is released, nor does what is pressed while it is down; the next key does", () => {
  const wall = idle();
  const down = (key: string, repeats = false) => wall.inputs.does({ kind: "key down", key, repeats });
  assert.equal(down("ShiftLeft"), false);
  assert.equal(wall.sees(), "calendar");
  assert.equal(wall.layer.over(), "nothing");
  for (const reached of [
    down("ShiftLeft", true), down("KeyA"), wall.inputs.does({ kind: "key press" }), wall.inputs.does({ kind: "key up", key: "KeyA" }),
    wall.inputs.does({ kind: "key up", key: "ShiftLeft" }),
  ]) assert.equal(reached, false);
  assert.equal(wall.inputs.key("KeyA"), true);
});

test("a waking key whose release the browser never tells of is not swallowed when it is pressed anew, or once the page has lost the keyboard", () => {
  const anew = idle();
  anew.inputs.does({ kind: "key down", key: "AltLeft", repeats: false });
  assert.equal(anew.inputs.does({ kind: "key down", key: "AltLeft", repeats: false }), true);

  const left = idle();
  left.inputs.does({ kind: "key down", key: "AltLeft", repeats: false });
  left.page.leave();
  assert.equal(left.inputs.key("KeyA"), true);
});

test("the ten minutes start again with the waking touch", () => {
  const wall = idle();
  wall.inputs.press().lift();
  wall.clock.advance(10 * minute - 1);
  assert.equal(wall.sees(), "calendar");
  wall.clock.advance(1);
  assert.equal(wall.sees(), "screensaver");
});

test("a field gives up focus when the screensaver starts and has it again when the display wakes", () => {
  const page = inMemoryPage();
  page.focusField();
  const wall = idle({ page });
  assert.equal(page.focus(), "nothing");
  wall.inputs.key("KeyA");
  assert.equal(page.focus(), "field");
});

test("a hidden page starts nothing; one hidden while its screensaver runs stops drawing, and shows the calendar when it is shown again, for ten minutes more", () => {
  const hidden = open();
  hidden.page.hide();
  hidden.clock.advance(60 * minute);
  assert.equal(hidden.sees(), "calendar");
  hidden.page.show();
  hidden.clock.advance(10 * minute - 1);
  assert.equal(hidden.sees(), "calendar");
  hidden.clock.advance(1);
  assert.equal(hidden.sees(), "screensaver");

  hidden.page.hide();
  assert.equal(hidden.layer.isDrawing(), false);
  hidden.clock.advance(60 * minute);
  hidden.page.show();
  assert.equal(hidden.sees(), "calendar");
});

test("with reduced effects, or a browser that asks for less motion, the calendar stays; a screensaver ends as the display is set to them", () => {
  const page = inMemoryPage();
  page.setLessMotion(true);
  const wall = open({ page });
  wall.clock.advance(60 * minute);
  assert.equal(wall.sees(), "calendar");
  assert.deepEqual(wall.told, []);

  page.setLessMotion(false);
  assert.equal(wall.sees(), "screensaver");
  page.setLessMotion(true);
  assert.equal(wall.sees(), "calendar");
  assert.equal(wall.layer.over(), "nothing");
});

test("a page without a calendar shows no screensaver, and one whose calendar is shown a little after it opens starts it then", () => {
  const month = inMemoryPage().calendar();
  assert.ok(month);
  const page = inMemoryPage({ calendar: "none" });
  const wall = open({ page });
  wall.clock.advance(60 * minute);
  assert.equal(wall.sees(), "calendar");
  page.showCalendar(month);
  assert.equal(wall.sees(), "screensaver");
});

test("a screensaver is told of each frame at most thirty times a second, of each new minute, of a new size and of a new theme, and never started again for them", () => {
  const wall = idle();
  // A screen that draws sixty times a second, for a second, and then stands still for five.
  for (let frame = 0; frame <= 60; frame++) wall.layer.draws(5000 + frame * 1000 / 60);
  const frames = wall.told.filter((each) => each.startsWith("frame"));
  assert.equal(frames.length, 31);
  assert.equal(frames.at(-1), "frame 1000");
  wall.layer.draws(11_000);
  assert.equal(wall.told.at(-1), "frame 1100");

  wall.page.setTime("12:21 PM");
  wall.clock.advance(minute);
  assert.equal(wall.told.at(-1), "clock 12:21 PM");
  wall.page.setTime("12:22 PM");
  wall.clock.advance(minute);
  assert.equal(wall.told.at(-1), "clock 12:22 PM");
  wall.layer.resizeTo({ width: 1280, height: 720, pixelRatio: 1 });
  wall.page.resize();
  assert.equal(wall.told.at(-1), "resize 1280x720");
  wall.page.setTheme({ name: "dark", colours: {} });
  assert.equal(wall.told.at(-1), "theme dark");
  assert.equal(wall.told.filter((each) => each.startsWith("start")).length, 1);

  wall.inputs.press().lift();
  const toldUntilWake = wall.told.length;
  wall.clock.advance(5 * minute);
  wall.page.resize();
  assert.equal(wall.told.length, toldUntilWake);
});

for (const fails of ["start", "frame", "stop"] as const) {
  test(`a screensaver that fails to ${fails === "frame" ? "draw" : fails} leaves the calendar on screen, and is tried again only after the next touch`, () => {
    const wall = open({ screensaver: inMemoryScreensaver({ fails }) });
    wall.clock.advance(10 * minute);
    if (fails === "frame") for (const time of [100, 200]) wall.layer.draws(time);
    if (fails === "stop") wall.inputs.press().lift();
    wall.clock.advance(second);
    assert.equal(wall.layer.over(), "nothing");
    assert.equal(wall.layer.isDrawing(), false);
    const starts = () => wall.told.filter((each) => each.startsWith("start")).length;
    wall.page.resize();
    wall.clock.advance(5 * minute);
    assert.equal(starts(), 1);
    wall.inputs.press().lift();
    wall.clock.advance(10 * minute);
    assert.equal(starts(), 2);
  });
}

test("the wall script holds the idle module and not its in-memory adapters", () => {
  assert.match(wallScript, /^function startIdleDisplay\(/m);
  const names = Object.keys(inMemoryAdapters);
  assert.deepEqual(names.sort(), ["inMemoryInputs", "inMemoryLayer", "inMemoryPage", "inMemoryScreensaver"]);
  assert.deepEqual(names.filter((name) => wallScript.includes(name)), []);
  assert.doesNotThrow(() => linkBrowserScript("idle-display.ts"));
});
