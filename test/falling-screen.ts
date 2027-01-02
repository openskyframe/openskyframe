// "Falling pieces" on a stand-in canvas, for its tests: a screen that is drawn at any moment of it, and how much of that
// flashes, as WCAG 2.3.1 counts it.
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { heapFrom, roundLasts, roundParts } from "../src/browser/falling-motion.ts";
import { changeLasts, fallingPieces, openingLasts } from "../src/browser/falling-pieces.ts";
import { inMemoryReckoner } from "../src/browser/idle-display-memory.ts";
import type { CalendarData, RunningScreensaver, ScreensaverNow, ScreenSize } from "../src/browser/screensaver.ts";
import type { Theme } from "../src/design-tokens.ts";
import { june, themeOf } from "./june-calendar.ts";
import { onStandInScreen, type StandInCanvas, type Words } from "./stand-in-canvas.ts";

export const noon: ScreensaverNow = { instant: Date.UTC(2027, 5, 10, 17, 20), time: "12:20 PM", date: "Thursday, June 10" };
export const wallScreen: ScreenSize = { width: 1920, height: 1080, pixelRatio: 1 / 8 };
/**
 * For where words are, with no pixels. The screen has those of a wall display all the same: the calendar stands on whole
 * ones, and on a coarser screen would be up to half of one of them away from its place on the page.
 */
export const wordsAlone = { size: { ...wallScreen, pixelRatio: 1 }, every: Infinity };

/** Falling pieces with a worker that answers as soon as it is asked, for what a picture shows at a moment whenever it is looked at. */
export const fallingAtOnce = () => fallingPieces(inMemoryReckoner());

export function start({ size = wallScreen, every, theme = "light", data = june, replaces }: { size?: ScreenSize; every?: number; theme?: Theme; data?: CalendarData; replaces?: boolean } = {}) {
  const screen = onStandInScreen(fallingAtOnce(), { size, every, data, replaces, now: noon, theme: themeOf(theme) });
  const { running } = screen;
  let second = 0;
  /** The second at which each part of the picture that has been on screen began, by its round, the opening being round -1. */
  const began = new Map<number, number>();
  /** Has the part of the picture on screen that a moment is in, going through those before it, and gives the moment in it. */
  function goTo(moment: number) {
    // Nothing is worked out of the opening before its first second.
    if (running.now().round < 0) running.frame(Math.max(1, second) * 1000);
    const round = Math.floor((moment - openingLasts) / roundLasts);
    const wanted = moment < openingLasts ? -1 : round;
    while (running.now().round !== wanted) {
      const { round: at, began: from, ends } = running.now();
      began.set(at, from);
      // A hair after its first second, which is not told to the last decimal.
      running.frame((at < wanted ? ends : began.get(wanted) ?? 1) * 1000 + 0.01);
    }
    return moment < openingLasts ? moment : moment - openingLasts - round * roundLasts;
  }
  return {
    ...screen,
    /** The second since the start at which a moment is shown, and the other way round. The picture goes as slowly at each as what is on it asks for. */
    secondAt(moment: number) {
      const inPart = goTo(moment);
      return running.now().secondAt(inPart);
    },
    momentAt(at: number) {
      running.frame(at * 1000);
      const { round, momentAt } = running.now();
      return momentAt(at) + (round < 0 ? 0 : openingLasts + round * roundLasts);
    },
    /** Draws a second since the start. */
    at(next: number) {
      second = next;
      running.frame(second * 1000);
    },
    /** Draws a moment, in seconds of a month that is not slowed down, and gives the picture's pixels. */
    draw(moment: number) {
      this.at(this.secondAt(moment));
      return screen.canvas.pixels.slice();
    },
    /** The second at which a change that has been told begins, which can have to wait for the next round. */
    changeBegins() {
      for (let waited = 0; waited < 3 * changeLasts; waited += 0.5) {
        const { changesAt } = running.now();
        if (changesAt !== undefined) return changesAt;
        this.at(second + 0.5);
      }
      return assert.fail("no change begins");
    },
    /** Changes the calendar after what was drawn last, and gives the second at which that begins. */
    update(changed: CalendarData) {
      running.update(changed);
      return this.changeBegins();
    },
    placeOf(text: string): Words | undefined {
      return screen.words().find((words) => words.text === text) as Words | undefined;
    },
  };
}
export type Screen = ReturnType<typeof start>;

/**
 * What draws thousands of pictures waits for this now and then. All test files share one process, and one that measures
 * real time, as that of a reply kept open by a line every 15 seconds does, needs its timers to go off in between.
 */
export const letOthersRun = () => wait(1);

/** A moment of a round, counted from 0. */
export const inRound = (round: number, seconds: number) => openingLasts + round * roundLasts + seconds;
export const heapUp = heapFrom + roundParts.heap / 2;

/**
 * How much of the large time can be seen while the pieces lie in the heap, of each of the first four rounds: of the pixels
 * that its digits have over an empty calendar of the same view, how many have the same colour over this one. Or how much of
 * the date under it.
 */
export function timeInSight(data: CalendarData, { width, height }: Pick<ScreenSize, "width" | "height">, of: "time" | "date" = "time") {
  const every = 4;
  const empty = { ...data, days: data.days.map((day) => ({ ...day, date: null, events: [], more: 0, counts: [] })), place: { ...data.place, calendar: { ...data.place.calendar, dates: undefined, hours: undefined, weeks: undefined } } };
  const heaps = [empty, data].map((data) => {
    const screen = start({ size: { width, height, pixelRatio: 1 }, every, data });
    return [0, 1, 2, 3].map((round) => {
      screen.draw(inRound(round, heapUp));
      return screen.canvas.whole.slice();
    });
  });
  const unit = Math.min(height, width * 0.9);
  // The digits or the letters, from their upper edge to the line they stand on.
  const [from, to] = (of === "time" ? [-0.125, -0.01] : [0.044, 0.07]).map((down) => height * 0.36 + unit * down).map((y) => Math.floor(y / every) * Math.floor(width / every));
  return heaps[0].map((alone, round) => {
    const under = alone.slice(from, to);
    const over = heaps[1][round].slice(from, to);
    const dark = (pixel: number) => (pixel & 255) + (pixel >> 8 & 255) + (pixel >> 16 & 255) < 330;
    const digits = Array.from(under.keys()).filter((at) => dark(under[at]));
    assert.ok(digits.length > (of === "time" ? 1000 : 100), `${digits.length}`);
    return digits.filter((at) => over[at] === under[at]).length / digits.length;
  });
}
/** Fails unless nearly all of the time, or of the date, can be seen in each of those rounds. */
export function assertTimeInSight(t: { diagnostic(message: string): void }, ...shown: Parameters<typeof timeInSight>) {
  const shares = timeInSight(...shown);
  t.diagnostic(`${shares.map((share) => `${Math.round(share * 100)}%`)} of the ${shown[2] ?? "time"} is in sight`);
  assert.ok(Math.min(...shares) > 0.95, `${shares}`);
}

/** A wall display, 1920 by 1080 px in full detail, of which one pixel in 11 across and down is looked at. */
export const inDetail = { size: { width: 1920, height: 1080, pixelRatio: 1 }, every: 11 };
/** The same for the opening and what changes in it, where it is asked to come nearer to the limit: one pixel in 11 may tell a sixth too much, and one in 5 a tenth. */
export const inFinerDetail = { ...inDetail, every: 3 };

/** The light of a colour channel of a pixel, by its number from 0 to 255. */
export const linear = Float32Array.from({ length: 256 }, (_, number) => {
  const value = number / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});

/**
 * As many flashes as there can have been in any second in any part of the screen, as WCAG 2.3.1 has them. A flash is
 * two opposing changes of a tenth or more in relative luminance, the darker below 0.8, of a quarter of a part of the
 * screen, a part being a third of its width by a third of its height (341 by 256 of 1024 by 768). Each flash takes a
 * quarter of the part getting lighter and a quarter getting darker within the second, wherever and whenever in it
 * those are, so there are no more flashes than quarters that did both.
 *
 * The picture is that of a wall display, 1920 by 1080 px in full detail, as a smaller one has less to flash. One pixel
 * in 11 across and down is looked at, about 700 in each part. The ADR has what Firefox makes of the same moments, and
 * `mostAllowed` what is asked here for it.
 */
export async function mostFlashes<Running extends RunningScreensaver>({ canvas, running }: { canvas: StandInCanvas; running: Running }, from: number, lasts: number,
  /** What the screensaver is told before and meanwhile, each at a second of its time, in order. */
  happens: readonly (readonly [at: number, tell: (running: Running) => void])[] = [], samplesPerSecond = 15) {
  const { across, down } = canvas;
  // Of each pixel: the last extreme of its light, and whether it was going up or down.
  const extreme = new Float32Array(across * down);
  const going = new Int8Array(across * down);
  /** Each pixel as it was at the sample before: one that is as it was then tells nothing new. */
  const before = new Uint32Array(across * down);
  // A part of the screen is four twelfths of it across and four down, wherever it begins.
  const cellOf = Uint8Array.from({ length: across * down }, (_, index) => Math.floor(Math.floor(index / across) * 12 / down) * 12 + Math.floor(index % across * 12 / across));
  const pixelsIn = new Float64Array(144);
  for (const cell of cellOf) pixelsIn[cell]++;
  const inPart = (counts: Float64Array, first: number) => {
    let sum = 0;
    for (let cell = 0; cell < 16; cell++) sum += counts[first + (cell >> 2) * 12 + cell % 4];
    return sum;
  };
  const parts = Array.from({ length: 144 }, (_, cell) => cell).filter((cell) => cell % 12 < 9 && cell < 108);
  /** For each sample of the last second, and for the whole of it: how many pixels of each twelfth by a twelfth got lighter, and darker. */
  const recent: [lighter: Float64Array, darker: Float64Array][] = [];
  const second = [new Float64Array(144), new Float64Array(144)];
  let most = 0;
  let told = 0;
  // What is told before the first look is told in its time, and the picture goes on from there.
  for (; told < happens.length && happens[told][0] < from; told++) {
    running.frame(happens[told][0] * 1000);
    happens[told][1](running);
  }
  if (told > 0) for (let time = happens[told - 1][0]; time < from; time += 3) running.frame(time * 1000);
  for (let sample = 0; sample < lasts * samplesPerSecond; sample++) {
    if (sample % 100 === 0) await letOthersRun();
    // From when the picture is there alone, without the page under it.
    const time = from + sample / samplesPerSecond;
    for (; told < happens.length && happens[told][0] <= time; told++) happens[told][1](running);
    running.frame(time * 1000);
    const { pixels, whole } = canvas;
    const [lighter, darker] = [new Float64Array(144), new Float64Array(144)];
    for (let index = 0; index < extreme.length; index++) {
      if (sample > 0 && whole[index] === before[index]) continue;
      before[index] = whole[index];
      // Its relative luminance, as `luminance` in design-tokens.ts has that of a colour.
      const light = 0.2126 * linear[pixels[index * 4]] + 0.7152 * linear[pixels[index * 4 + 1]] + 0.0722 * linear[pixels[index * 4 + 2]];
      if (sample === 0) extreme[index] = light;
      const change = light - extreme[index];
      if (change === 0) continue;
      if (Math.sign(change) === going[index]) extreme[index] = light;
      else if (Math.abs(change) >= 0.1 && Math.min(light, extreme[index]) < 0.8) {
        (change > 0 ? lighter : darker)[cellOf[index]]++;
        going[index] = Math.sign(change);
        extreme[index] = light;
      }
    }
    recent.push([lighter, darker]);
    const over = recent.length > samplesPerSecond ? recent.shift() : undefined;
    second.forEach((counts, way) => counts.forEach((_, cell) => { counts[cell] += recent.at(-1)![way][cell] - (over?.[way][cell] ?? 0); }));
    for (const part of parts) {
      const flashes = Math.min(inPart(second[0], part), inPart(second[1], part)) / inPart(pixelsIn, part) / 0.25;
      if (flashes > most) most = flashes;
    }
  }
  return most;
}

/**
 * The most that a stretch may flash here, for it to flash at most twice in any second on a wall. Rounds that came to 2.2
 * in a wall display's Firefox came to 1.6 here, and an opening comes to as much as there (ADR-0025).
 * That is with 15 looks a second, which miss some of what is there for a moment only. With 30, as a screen shows the
 * picture, the same stretch comes to up to a quarter more: `closely` is for that.
 */
export const mostAllowed = { round: 1.5, opening: 1.8, closely: 1.65 };
export async function assertFlashesLittle(t: { diagnostic(message: string): void }, screen: Screen, from: number, lasts: number, changes?: Parameters<typeof mostFlashes<Screen["running"]>>[3]) {
  const allowed = screen.running.now().round < 0 ? mostAllowed.opening : mostAllowed.round;
  const most = await mostFlashes(screen, from, lasts, changes);
  t.diagnostic(`${most.toFixed(2)} flashes in the worst second`);
  assert.ok(most <= allowed, `${most}`);
}
/** The same for a stretch of a round that flashes more than most, with 30 looks a second. */
export async function assertFlashesLittleClosely(t: { diagnostic(message: string): void }, screen: Screen, from: number, lasts: number) {
  const most = await mostFlashes(screen, from, lasts, [], 30);
  t.diagnostic(`${most.toFixed(2)} flashes in the worst second`);
  assert.ok(most <= mostAllowed.closely, `${most}`);
}
