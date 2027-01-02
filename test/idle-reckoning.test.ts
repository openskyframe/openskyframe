// The idle module with Falling pieces and an in-memory worker: what the household sees while a round is being reckoned,
// when that takes long, and when none is found.
import assert from "node:assert/strict";
import { test } from "node:test";
import { changeLasts, fallingPieces, openingLasts } from "../src/browser/falling-pieces.ts";
import { heapFrom } from "../src/browser/falling-motion.ts";
import { answersWithin, workerOrPage } from "../src/browser/falling-reckoner.ts";
import { mostSteps, reckonRound, type GivenRound } from "../src/browser/falling-round.ts";
import { inMemoryInputs, inMemoryLayer, inMemoryPage, inMemoryReckoner, inMemoryScreen } from "../src/browser/idle-display-memory.ts";
import { startIdleDisplay } from "../src/browser/idle-display.ts";
import type { CalendarDay } from "../src/browser/screensaver.ts";
import { inMemoryClock, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";
import { june, themeOf } from "./june-calendar.ts";
import { standInScreen, type StandInCanvas, type Words } from "./stand-in-canvas.ts";

const minute = 60_000;
const noon = Date.UTC(2027, 5, 10, 17);
/** Every title of the month, and every date. */
const titles = june.days.flatMap(({ events }) => events.map(({ title }) => title));
const pieces = [...titles, ...Array.from({ length: 30 }, (_, at) => String(at + 1))];

/** A live page whose screensaver, Falling pieces, has just started, the worker that reckons its rounds, and the page that does when the worker does not. */
function idle() {
  const clock = inMemoryClock(noon);
  const [reckoner, onPage] = [inMemoryReckoner({ waits: true }), inMemoryReckoner({ waits: true })];
  const [inputs, shown, layer] = [inMemoryInputs(), inMemoryPage({ calendar: june }), inMemoryLayer()];
  shown.follow(clock);
  let canvas: StandInCanvas | undefined;
  const idleness = startIdleDisplay({
    clock, storage: inMemoryStorage(), session: inMemoryStorage(), inputs, screen: inMemoryScreen(), screensaver: fallingPieces(workerOrPage(reckoner, onPage, clock)),
    page: { ...shown, theme: () => themeOf("light") },
    layer: { ...layer, cover() { return { ...layer.cover(), canvas: canvas = standInScreen(layer.size(), Infinity) }; } },
  });
  clock.advance(10 * minute);
  assert.equal(layer.over(), "picture");
  let time = 0;
  layer.draws(time);
  // Until the page has given way to the picture.
  while (time < 1000) layer.draws(time += 100);
  const places = () => {
    const found = new Map<string, { x: number; y: number }[]>();
    for (const { text, x, y } of canvas?.shown(1) as Words[]) if (pieces.includes(text)) found.set(text, [...found.get(text) ?? [], { x, y }]);
    return found;
  };
  const home = places();
  assert.equal(home.size, pieces.length);
  const wall = {
    clock, inputs, page: shown, layer, idleness, reckoner, onPage, places,
    words: (share = 0) => (canvas?.shown(1, share) as Words[]).map(({ text }) => text),
    /** How many pieces are not in the place that they have on the page, or are gone. */
    away: () => {
      const now = places();
      return [...home].filter(([piece, [{ x, y }]]) => !now.get(piece)?.some((place) => Math.hypot(place.x - x, place.y - y) < 0.01)).length;
    },
    /** The picture goes on for some seconds, in frames as long as the longest there are, and each is looked at. */
    draws(seconds: number, look: () => void = () => {}) {
      for (const until = time + seconds * 1000; time < until - 1;) {
        layer.draws(time += 100);
        look();
      }
    },
    /** The same, and the calendar is whole all the while. */
    staysWhole(seconds: number) {
      wall.draws(seconds, () => assert.equal(wall.away(), 0, `pieces are away ${time / 1000} s after the start`));
    },
  };
  return wall;
}
const showsNothing = (wall: ReturnType<typeof idle>) => assert.equal(wall.layer.over(), "nothing");
const replyWith = (days: readonly CalendarDay[]) =>
  ({ version: 1, title: june.title, month: "2027-06", calendarHtml: JSON.stringify(days), refreshedAt: noon, expiresAt: noon + 24 * 60 * minute }) as const;
const withNewEvent = june.days.map((day) => day.day === 7 ? { ...day, events: [{ ...june.days[2].events[0], id: "new", title: "New event" }] } : day);
const withoutSwimming = june.days.map((day) => ({ ...day, events: day.events.filter(({ title }) => title !== "Swimming") }));

test("a touch while a round is being reckoned ends the picture at once, and the page has the next touch", () => {
  const wall = idle();
  wall.draws(openingLasts - 3);
  assert.equal(wall.reckoner.open(), 1);
  const waking = wall.inputs.press();
  assert.equal(wall.layer.over(), "clear layer");
  assert.equal(wall.reckoner.open(), 0);
  waking.lift();
  wall.clock.advance(1000);
  showsNothing(wall);
  assert.equal(waking.reachedPage(), false);
  const next = wall.inputs.press();
  next.lift();
  assert.equal(next.reachedPage(), true);
});

test("a round that is late finds the calendar whole, every piece in its place all the while, and begins when it is ready", () => {
  const wall = idle();
  wall.staysWhole(openingLasts + 200);
  assert.equal(wall.reckoner.asked().length, 1);
  wall.reckoner.answers();
  // It stands whole for the first seconds of a round as well.
  wall.staysWhole(4);
  wall.draws(2 * heapFrom);
  assert.ok(wall.away() > 0.9 * pieces.length, `${wall.away()}`);
});

test("the next round is reckoned while the present one runs, and begins with no wait", () => {
  const wall = idle();
  wall.draws(openingLasts - 3);
  wall.reckoner.answers();
  wall.draws(3 + 10);
  assert.deepEqual(wall.reckoner.asked().map(({ round }) => round), [0, 1]);
  wall.reckoner.answers();
  const whole = () => wall.away() === 0;
  let [asked, stood, longest] = [0, 0, 0];
  for (let second = 0; second < 300; second++) {
    wall.draws(1, () => { stood = whole() ? stood + 0.1 : 0; longest = Math.max(longest, stood); });
    wall.reckoner.answers();
    asked = wall.reckoner.asked().length;
  }
  assert.equal(asked, 3);
  // The end of one round and the start of the next, at the pace of June.
  assert.ok(longest > 4 && longest < 25, `${longest} s`);
});

test("when no round is found within its steps, the calendar stays whole, says nothing of it, and the next numbers are tried", () => {
  const wall = idle();
  wall.draws(openingLasts + 1);
  const before = wall.words();
  for (let times = 0; times < 8; times++) {
    assert.equal(wall.reckoner.open(), 1);
    wall.reckoner.fails();
    wall.staysWhole(61);
    assert.deepEqual(wall.words(), before);
  }
  const asked = wall.reckoner.asked();
  assert.equal(new Set(asked.map(({ seed }) => seed)).size, 9);
  assert.deepEqual(new Set(asked.map(({ round }) => round)), new Set([0]));
  wall.reckoner.answers();
  wall.draws(2 * heapFrom);
  assert.ok(wall.away() > 0.9 * pieces.length, `${wall.away()}`);
});

test("with a round that is never found, the worker is not asked again with every frame", () => {
  const wall = idle();
  for (let second = 0; second < 300; second++) {
    wall.draws(1);
    wall.reckoner.fails();
  }
  const times = wall.reckoner.asked().length;
  assert.ok(times > 5 && times < 15, `${times}`);
});

for (const [name, end, over] of [
  ["a touch", (wall) => { wall.inputs.press().lift(); }, "clear layer"],
  ["the dark", (wall) => wall.clock.advance(360 * minute), "black"],
  ["a page that is hidden", (wall) => wall.page.hide(), "nothing"],
] as [string, (wall: ReturnType<typeof idle>) => void, string][]) {
  test(`${name} ends the picture, and with it the reckoning of its first round and of a later one`, () => {
    for (const later of [false, true]) {
      const wall = idle();
      wall.draws(openingLasts - 3);
      if (later) {
        wall.reckoner.answers();
        wall.draws(20);
      }
      assert.equal(wall.reckoner.open(), 1);
      end(wall);
      assert.deepEqual([wall.layer.over(), wall.reckoner.open(), wall.layer.isDrawing()], [over, 0, false]);
    }
  });
}

test("a change reaches the screen though no round is ever found: what is added comes, and what is removed has no words from the next frame on", () => {
  const wall = idle();
  wall.draws(openingLasts + 5);
  wall.idleness.showCalendar(replyWith(withoutSwimming));
  wall.draws(0.1);
  assert.equal(wall.words().includes("Swimming"), false);
  wall.draws(changeLasts + 1);
  wall.idleness.showCalendar(replyWith(withNewEvent));
  wall.draws(changeLasts + 1);
  assert.ok(["New event", "Swimming"].every((title) => wall.words(1).includes(title)));
  assert.ok(wall.reckoner.open() <= 1);
  // The round that comes in the end is that of the calendar on screen.
  wall.draws(10);
  wall.reckoner.answers();
  wall.draws(heapFrom);
  assert.ok(wall.reckoner.asked().find(({ pieces }) => pieces.length > wall.reckoner.asked()[0].pieces.length));
  assert.notEqual(wall.away(), 0);
});

test("a round that was late begins under a calendar that never stops changing, too", () => {
  const wall = idle();
  let begins: number | undefined;
  for (let second = 0; second < 200 && begins === undefined; second++) {
    wall.idleness.showCalendar(replyWith(june.days.map((day) => day.day === 7 ? { ...day, events: [{ ...june.days[2].events[0], id: "new", title: `Number ${second}` }] } : day)));
    wall.draws(1);
    // The first answer comes once the opening is over, and any other soon.
    if (second > 20) wall.reckoner.answers();
    if (wall.away() > 10) begins = second;
  }
  assert.ok(begins !== undefined, "no round begins");
});

test("a change in a round whose plan is late waits for it: nothing jumps, the round goes on as it was, and the change comes when it is reckoned", () => {
  const wall = idle();
  wall.draws(openingLasts - 3);
  wall.reckoner.answers();
  wall.draws(3 + 15);
  wall.reckoner.answers();
  wall.idleness.showCalendar(replyWith(withNewEvent));
  let before = wall.places();
  const nothingJumps = () => {
    const now = wall.places();
    for (const [piece, from] of before) for (const { x, y } of now.get(piece) ?? []) {
      assert.ok(Math.min(...from.map((place) => Math.hypot(place.x - x, place.y - y))) < 120, piece);
    }
    before = now;
  };
  wall.draws(20, nothingJumps);
  assert.equal(wall.words().includes("New event"), false);
  const plans = wall.reckoner.asked().filter(({ underWay }) => underWay);
  assert.ok(plans.length > 1 && plans.length < 6, `${plans.length}`);
  assert.equal(wall.reckoner.open(), 1);
  wall.reckoner.answers();
  wall.draws(30 + changeLasts, nothingJumps);
  assert.ok(wall.words().includes("New event"));
});

test("a window of another size has the calendar whole at once, and the round begins when it is reckoned for that size", () => {
  const wall = idle();
  wall.draws(openingLasts - 3);
  wall.reckoner.answers();
  wall.draws(60);
  assert.notEqual(wall.away(), 0);
  wall.layer.resizeTo({ width: 1700, height: 1080, pixelRatio: 1 });
  wall.page.resize();
  wall.staysWhole(30);
  assert.deepEqual(wall.reckoner.asked().at(-1)?.screen, { width: 1700, height: 1080 });
  assert.equal(wall.reckoner.open(), 1);
  wall.reckoner.answers();
  wall.draws(heapFrom);
  assert.notEqual(wall.away(), 0);
});

test("with no worker to be had, as when the server is gone, the page reckons each round itself, and the pieces go on falling", () => {
  const wall = idle();
  wall.draws(openingLasts - 3);
  for (let round = 0; round < 3; round++) {
    assert.deepEqual([wall.reckoner.open(), wall.onPage.open()], [1, 0]);
    wall.reckoner.breaks();
    assert.deepEqual([wall.reckoner.open(), wall.onPage.open()], [0, 1]);
    wall.onPage.answers();
    // To the end of the round, when all are back.
    let away = 0;
    for (let second = 0; second < 300 && (away === 0 || wall.away() > 0); second++) {
      wall.draws(1);
      away = Math.max(away, wall.away());
    }
    assert.ok(away > 0.9 * pieces.length, `round ${round}: ${away}`);
    assert.equal(wall.away(), 0);
  }
  assert.deepEqual(wall.onPage.asked(), wall.reckoner.asked().slice(0, 3));
});

test("with no worker to be had, a change in a round that runs comes all the same, reckoned on the page", () => {
  const wall = idle();
  wall.draws(openingLasts - 3);
  wall.reckoner.breaks();
  wall.onPage.answers();
  wall.draws(3 + 15);
  wall.reckoner.breaks();
  wall.onPage.answers();
  wall.idleness.showCalendar(replyWith(withNewEvent));
  for (let second = 0; second < 20; second++) {
    wall.draws(1);
    wall.reckoner.breaks();
    wall.onPage.answers();
  }
  assert.equal(wall.reckoner.asked().filter(({ underWay }) => underWay).length, 1);
  wall.draws(changeLasts);
  assert.ok(wall.words().includes("New event"));
});

for (const [name, first] of [["the page", "onPage"], ["the worker, late", "reckoner"]] as const) {
  test(`a worker that neither answers nor fails has the page reckon as well after a while, and whichever is first gives the round: ${name}`, () => {
    const wall = idle();
    wall.draws(openingLasts + 1);
    wall.clock.advance(answersWithin - 1);
    assert.deepEqual([wall.reckoner.open(), wall.onPage.open()], [1, 0]);
    wall.clock.advance(1);
    assert.deepEqual([wall.reckoner.open(), wall.onPage.open()], [1, 1]);
    wall.staysWhole(1);
    wall[first].answers();
    wall.draws(0.1);
    // Neither goes on with what the other has done. The worker has the next round now.
    assert.deepEqual([wall.reckoner.open(), wall.onPage.open()], [1, 0]);
    assert.deepEqual(wall.reckoner.asked().map(({ round }) => round), [0, 1]);
    wall.draws(2 * heapFrom);
    assert.ok(wall.away() > 0.9 * pieces.length, `${wall.away()}`);
  });
}

test("a worker that answers in time leaves the page nothing to reckon, and a touch leaves neither anything", () => {
  const wall = idle();
  wall.draws(openingLasts - 3);
  wall.reckoner.answers();
  wall.draws(3 + 15);
  wall.reckoner.answers();
  wall.clock.advance(answersWithin);
  assert.deepEqual(wall.onPage.asked(), []);
  for (const fails of [true, false]) {
    const touched = idle();
    touched.draws(openingLasts - 3);
    if (fails) touched.reckoner.breaks();
    else touched.clock.advance(answersWithin);
    assert.equal(touched.onPage.open(), 1);
    touched.inputs.press().lift();
    assert.deepEqual([touched.reckoner.open(), touched.onPage.open()], [0, 0]);
    // Nor does one that is not wanted any more begin.
    const early = idle();
    early.draws(openingLasts - 3);
    early.inputs.press().lift();
    early.reckoner.breaks();
    early.clock.advance(answersWithin);
    assert.deepEqual(early.onPage.asked(), []);
  }
});

test("nothing that is written on the calendar is sent to be reckoned, neither for a round nor for a change of it", () => {
  const wall = idle();
  wall.draws(openingLasts - 3);
  wall.reckoner.answers();
  wall.draws(3 + 15);
  wall.reckoner.answers();
  wall.idleness.showCalendar(replyWith(withNewEvent));
  wall.draws(1.5);
  const asked = wall.reckoner.asked();
  assert.deepEqual(asked.map(({ round, underWay }) => [round, underWay !== undefined]), [[0, false], [1, false], [0, true]]);
  const words = (value: unknown): string[] => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(words) : [];
  assert.deepEqual(new Set(words(asked)), new Set(["date", "entry", "more"]));
  // A piece has the number in the change that it has in the round, and no two have the same.
  const [round, , change] = asked.map(({ pieces }) => pieces);
  const at = ({ place: { x }, dayIndex }: typeof round[number]) => `${dayIndex} ${x}`;
  const same = (data: typeof round) => data.filter(({ kind, dayIndex }) => kind === "date" && dayIndex > 14).map((piece) => [at(piece), piece.id]);
  assert.deepEqual(same(change), same(round));
  assert.equal(new Set(change.map(({ id }) => id)).size, change.length);
  const known = new Set(round.map(({ id }) => id));
  assert.equal(change.filter(({ id }) => !known.has(id)).length, 1);
});

test("a change that is not wanted any more takes its reckoning with it, and the next round of the calendar before is not reckoned beside it", () => {
  for (const ends of [
    (wall) => wall.idleness.showCalendar(replyWith(june.days)),
    (wall) => wall.inputs.press().lift(),
    (wall) => { wall.layer.resizeTo({ width: 1700, height: 1080, pixelRatio: 1 }); wall.page.resize(); },
  ] as ((wall: ReturnType<typeof idle>) => void)[]) {
    const wall = idle();
    wall.draws(openingLasts - 3);
    wall.reckoner.answers();
    wall.draws(3 + 15);
    assert.deepEqual(wall.reckoner.asked().map(({ round }) => round), [0, 1]);
    wall.idleness.showCalendar(replyWith(withNewEvent));
    wall.draws(1.5);
    // That of round 1 has ended, and that of the change is under way.
    assert.equal(wall.reckoner.asked().length, 3);
    assert.equal(wall.reckoner.open(), 1);
    ends(wall);
    assert.equal(wall.reckoner.open(), 0);
  }
});

test("a change whose round never comes is asked for again and again, and at most about half a minute passes in between", () => {
  const wall = idle();
  wall.draws(openingLasts - 3);
  wall.reckoner.answers();
  wall.draws(3 + 15);
  wall.reckoner.answers();
  wall.idleness.showCalendar(replyWith(withNewEvent));
  const asked = () => wall.reckoner.asked().filter(({ underWay }) => underWay).length;
  const at: number[] = [];
  // Rounds are reckoned, and changes are not.
  for (let second = 0; second < 600; second++) {
    const before = asked();
    wall.draws(1);
    if (asked() > before) at.push(second);
    if (!wall.reckoner.asked().at(-1)?.underWay) wall.reckoner.answers();
  }
  const waits = at.slice(1).map((second, index) => second - at[index]);
  assert.ok(at.length > 6, at.join(" "));
  assert.ok(waits.filter((wait) => wait > 30 && wait < 36).length >= 2, waits.join(" "));
});

/** Reckons a round, as far as a machine gets before it turns to something else each time. */
function reckoned(given: GivenRound, turnsAside: () => void = () => {}) {
  const work = reckonRound(given);
  for (;;) {
    const { done, value } = work.next();
    if (done) return value;
    turnsAside();
  }
}

test("the same numbers, size and calendar give the same round, whatever else the machine does and however fast it draws", () => {
  const [steady, uneven] = [idle(), idle()];
  steady.draws(openingLasts);
  for (let time = 0; time < openingLasts * 1000; time += 100 + 37 * (time % 3)) uneven.layer.draws(time + 7);
  const [[given], [other]] = [steady, uneven].map((wall) => wall.reckoner.asked());
  assert.deepEqual(other, given);
  const once = reckoned(given);
  assert.notEqual(once, "none");
  const another = reckonRound({ ...given, seed: given.seed + 1 });
  assert.deepEqual(reckoned(other, () => another.next()), once);
  assert.notDeepEqual(reckoned({ ...given, seed: given.seed + 1 }), once);
});

test("a reckoning gives up after its steps, whose number goes by how many pieces there are, and a round takes far fewer", (t) => {
  const wall = idle();
  wall.draws(openingLasts);
  const [given] = wall.reckoner.asked();
  assert.equal(given.steps, mostSteps(given.pieces.length));
  let taken = 0;
  assert.notEqual(reckoned(given, () => taken++), "none");
  t.diagnostic(`${taken} of ${given.steps} steps`);
  assert.ok(taken < given.steps / 4, `${taken}`);
  let cut = 0;
  assert.equal(reckoned({ ...given, steps: 100 }, () => cut++), "none");
  assert.equal(cut, 100);
});
