// How fast "Falling pieces" may go (falling-pieces.ts). A picture must not flash more than twice in any second (WCAG
// 2.3.1), and what flashes as a piece moves is its edges: those of its letters, of its card and of the card's shadow.
// Each place that an edge passes gets lighter or darker once, however fast it passes. So what the pieces flash on their
// way is known beforehand, from what is painted on them and how far they move, and the picture goes as slowly at each
// moment as the fullest part of the screen asks for. That holds for any month and any screen: there is no arrangement of
// pieces that cannot go slowly enough. ADR-0025 has how it was measured.
// Browser source (ADR-0013). Calculation alone.
import { limited, poseAt, roundLasts, sizeAt, stillFrom, turned } from "./falling-motion.ts";
import type { Fall, FallingPiece } from "./falling-motion.ts";

/**
 * The most flashes that all that moves may make in a second in a part of the screen, counted as if every place that an
 * edge passes saw all of it. What else changes (the front of a change, the big clock, the grid as it fades) and what the
 * count leaves out is little, and has the room from here to 2.
 */
export const mostInASecond = 1.75;
/** The same for a week, a day or an agenda, whose cards are larger, with more lines on each, so that the picture comes as near to its count as it never does over a month. */
export const mostInOtherViews = 1.4;
/** The same for the opening, in which all letters are on their way at once, and the entries take on their colours. */
export const mostInOpening = 1.6;
/** The same where the all-day events of a week or a day scroll away with its hours. Coarse samples had those openings at a fifth more than their count; finer ones do not, so it is lower than it needs to be (ADR-0025). */
export const mostInTallOpening = 1.45;
/** The moments of a round are looked at in bins of so many seconds. */
export const bin = 1 / 8;
/** The screen is counted in so many cells across, and down, and a part of it, a third each way, is four by four of them. */
export const cells = 12;
const partOfCells = 4;
/** How many seconds of a round it takes the picture to come to go e times as fast or as slowly: it never lurches. */
const easesIn = 4;

/** How much light changes as a piece passes: for each px that it moves along itself, and across, so many px get lighter, and as many darker. */
export type Edges = { along: number; across: number };
export type Pixels = { width: number; height: number; data: ArrayLike<number> };

const linear = Float32Array.from({ length: 256 }, (_, number) => {
  const value = number / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});

/**
 * Counts the edges of a painted piece, with its shadow, at the size it has on the screen: `pixelRatio` of its pixels to a CSS px. An edge is a change of a
 * tenth or more in relative luminance, the darker side below 0.8, as WCAG has it. It passes over what is light and what
 * is dark, and counts as it does over the one where there are more.
 */
export function edgesOf({ width, height, data }: Pixels, grounds: readonly (readonly [red: number, green: number, blue: number])[], pixelRatio: number): Edges {
  const light = new Float32Array(width * height);
  /** How often the light changes along all rows, or all columns, from the ground on one side to that on the other. */
  function changes(rows: number, length: number, betweenRows: number, betweenPixels: number, ground: number) {
    let count = 0;
    for (let row = 0; row < rows; row++) {
      let [extreme, going] = [ground, 0];
      for (let at = 0; at <= length; at++) {
        const now = at < length ? light[row * betweenRows + at * betweenPixels] : ground;
        const change = now - extreme;
        if (change === 0) continue;
        const way = change > 0 ? 1 : -1;
        if (way === going) extreme = now;
        else if (change * way >= 0.1 && Math.min(now, extreme) < 0.8) {
          [extreme, going] = [now, way];
          count++;
        }
      }
    }
    return count;
  }
  const most: Edges = { along: 0, across: 0 };
  for (const [red, green, blue] of grounds) {
    for (let index = 0; index < light.length; index++) {
      const at = index * 4;
      const under = 1 - data[at + 3] / 255;
      const over = (channel: number, ground: number) => linear[Math.round(data[at + channel] * (1 - under) + ground * under)];
      light[index] = 0.2126 * over(0, red) + 0.7152 * over(1, green) + 0.0722 * over(2, blue);
    }
    const ground = 0.2126 * linear[red] + 0.7152 * linear[green] + 0.0722 * linear[blue];
    // Half of the changes are to lighter, and half to darker.
    most.along = Math.max(most.along, changes(height, width, width, 1, ground) / 2 / pixelRatio);
    most.across = Math.max(most.across, changes(width, height, 1, width, ground) / 2 / pixelRatio);
  }
  return most;
}

/**
 * Counts the edges in each patch of a larger picture, which is looked at a few rows at a time, from its top down. Here
 * nothing is left out: what runs over from one thing on it to the next counts as it is painted.
 */
export function edgesByPatch({ width, height, pixelRatio }: { width: number; height: number; pixelRatio: number }, across: number, down: number) {
  const patches = Array.from({ length: across * down }, (): Edges => ({ along: 0, across: 0 }));
  // Of each column: the last extreme of its light, and whether it was going up or down.
  const [extremes, goings] = [new Float32Array(width), new Int8Array(width)];
  return {
    patches,
    look({ height: rows, data }: Pixels, top: number) {
      for (let row = 0; row < rows; row++) {
        const patchRow = Math.min(down - 1, Math.floor((top + row) * down / height)) * across;
        let [extreme, going] = [0, 0];
        for (let column = 0; column < width; column++) {
          const at = (row * width + column) * 4;
          const now = 0.2126 * linear[data[at]] + 0.7152 * linear[data[at + 1]] + 0.0722 * linear[data[at + 2]];
          const patch = patches[patchRow + Math.floor(column * across / width)];
          if (column === 0) extreme = now;
          if (top + row === 0) extremes[column] = now;
          const [change, fromAbove] = [now - extreme, now - extremes[column]];
          if (change !== 0) {
            const way = change > 0 ? 1 : -1;
            if (way === going) extreme = now;
            else if (change * way >= 0.1 && Math.min(now, extreme) < 0.8) {
              [extreme, going] = [now, way];
              patch.along += 0.5 / pixelRatio;
            }
          }
          if (fromAbove !== 0) {
            const way = fromAbove > 0 ? 1 : -1;
            if (way === goings[column]) extremes[column] = now;
            else if (fromAbove * way >= 0.1 && Math.min(now, extremes[column]) < 0.8) {
              [extremes[column], goings[column]] = [now, way];
              patch.across += 0.5 / pixelRatio;
            }
          }
        }
      }
    },
  };
}

/** Something on its way, by its middle: where it is, how far it is turned, and its size. */
type Moving = { x: number; y: number; angle: number; width: number; height: number };

/** Counts what flashes in each cell of the screen in each bin of a round, or of the opening, in flashes of a part. */
export function flashCount(screen: { width: number; height: number }, lasts: number) {
  const counts = new Float32Array(Math.ceil(lasts / bin) * cells ** 2);
  const [wide, tall] = [screen.width / cells, screen.height / cells];
  // A flash is a quarter of a part getting lighter, and a quarter darker.
  const flash = screen.width * screen.height / 9 / 4;
  return {
    counts,
    /** Counts what goes from one place to another within a bin. */
    add(at: number, { along, across }: Edges, from: Moving, to: Moving) {
      const { x, y, angle, width, height } = to;
      const turn = turned(from.angle, angle);
      if (x === from.x && y === from.y && turn === 0 && width === from.width) return;
      const [cos, sin] = [Math.cos((angle + from.angle) / 2), Math.sin((angle + from.angle) / 2)];
      const [movedX, movedY] = [x - from.x, y - from.y];
      // A piece that turns, or shrinks, moves at its ends, and on the whole by a quarter of how far they are apart.
      const shrinks = Math.abs(width - from.width) / Math.max(1, width);
      const flashes = (along * (Math.abs(movedX * cos + movedY * sin) + turn * height / 4 + shrinks * width / 4)
        + across * (Math.abs(movedY * cos - movedX * sin) + turn * width / 4 + shrinks * height / 4)) / flash;
      const [boxWidth, boxHeight] = [width * Math.abs(cos) + height * Math.abs(sin), width * Math.abs(sin) + height * Math.abs(cos)];
      const [left, top] = [(x + from.x - boxWidth) / 2, (y + from.y - boxHeight) / 2];
      for (let row = Math.max(0, Math.floor(top / tall)); row < cells && row * tall < top + boxHeight; row++) {
        const down = (Math.min(top + boxHeight, (row + 1) * tall) - Math.max(top, row * tall)) / boxHeight;
        for (let column = Math.max(0, Math.floor(left / wide)); column < cells && column * wide < left + boxWidth; column++) {
          const share = (Math.min(left + boxWidth, (column + 1) * wide) - Math.max(left, column * wide)) / boxWidth;
          counts[(at * cells + row) * cells + column] += flashes * down * share;
        }
      }
    },
  };
}

/** Counts what the pieces of a round flash, a little at a time. */
export function* flashesOf(falls: readonly Fall[], pieces: readonly FallingPiece[], edges: readonly Edges[], screen: { width: number; height: number }): Generator<void, Float32Array> {
  const { counts, add } = flashCount(screen, roundLasts);
  for (const fall of falls) {
    const { width, height, inPlace } = pieces[fall.index];
    /** The two sides that a piece draws in as it folds, or puts out as it unfolds, each as a line on its way. It lies still in its place meanwhile. */
    const sidesAt = (time: number) => {
      const { x, y, loose } = poseAt(fall, time);
      const size = sizeAt(pieces[fall.index], loose);
      const [left, top] = [x - width / 2, y - height / 2];
      return [
        { x: left + size.width, y: top + size.height / 2, angle: 0, width: 1, height: size.height },
        { x: left + size.width / 2, y: top + size.height, angle: 0, width: size.width, height: 1 },
      ] as const;
    };
    const placeAt = (time: number) => ({ ...poseAt(fall, time), width, height });
    for (const [from, to] of [[fall.releasedAt, stillFrom(fall)], [fall.dealtAt, fall.dealtAt + fall.fliesFor]]) {
      const first = Math.floor(from / bin);
      let last = placeAt(first * bin);
      for (let at = first; at * bin < Math.min(to, roundLasts); at++) {
        const next = placeAt((at + 1) * bin);
        add(at, edges[fall.index], last, next);
        if (inPlace && (at + 1) * bin > from) {
          const [[side, foot], [sideNext, footNext]] = [sidesAt(at * bin), sidesAt((at + 1) * bin)];
          add(at, { along: side.height, across: 0 }, side, { ...sideNext, width: side.width });
          add(at, { along: 0, across: foot.width }, foot, { ...footNext, width: foot.width });
        }
        last = next;
      }
    }
    yield;
  }
  return counts;
}

/** What gives way to another picture as a change crosses the screen: what it flashes, and when each bin of it was to begin. */
export type GivesWay = {
  counts: Float32Array;
  seconds: Float64Array;
  /** The bin in which the change begins. */
  from: number;
  /** How much of a row of cells still shows it, and how much shows the new one, so long after. Both do in the front. */
  shares(row: number, after: number): readonly [old: number, fresh: number];
};

/**
 * When each bin begins, in seconds: `least` seconds to one of the round, and more where the fullest part of the screen
 * would else flash more than `most`. With one picture giving way to another both are counted where they show,
 * and nothing goes faster than it was to.
 */
export function* paceWithin(counts: Float32Array, least: number, givesWay?: GivesWay, most = mostInASecond): Generator<void, Float64Array> {
  const bins = counts.length / cells ** 2;
  const slowness = new Float64Array(bins).fill(least);
  const from = givesWay?.from ?? 0;
  if (givesWay) for (let at = 0; at < bins; at++) slowness[at] = (givesWay.seconds[at + 1] - givesWay.seconds[at]) / bin;
  const seconds = new Float64Array(bins + 1);
  const goThrough = () => { for (let at = 0; at < bins; at++) seconds[at + 1] = seconds[at] + slowness[at] * bin; };
  goThrough();

  const columns = new Float64Array(cells);
  /** How slow a bin must be for its fullest part, if it begins when it does now. `both` counts all of both pictures. */
  function asked(at: number, both: boolean) {
    let fullest = 0;
    // The old one as it begins, and the new one as it ends: the most that shows of each.
    const [begins, ends] = [seconds[at] - seconds[from], seconds[at + 1] - seconds[from]];
    const shares = Array.from({ length: cells }, (_, row) => !givesWay ? [0, 1] : both ? [1, 1] : [givesWay.shares(row, begins)[0], givesWay.shares(row, ends)[1]]);
    const inCell = (row: number, column: number) => {
      const place = (at * cells + row) * cells + column;
      return shares[row][1] * counts[place] + (givesWay ? shares[row][0] * givesWay.counts[place] : 0);
    };
    columns.fill(0);
    for (let row = 0; row < cells; row++) {
      let inPart = 0;
      for (let column = 0; column < cells; column++) {
        columns[column] += inCell(row, column) - (row >= partOfCells ? inCell(row - partOfCells, column) : 0);
        inPart += columns[column] - (column >= partOfCells ? columns[column - partOfCells] : 0);
        fullest = Math.max(fullest, inPart);
      }
    }
    return fullest / bin / most * nearly;
  }

  /** It aims for a hair less than the most, and is content with anything from there on: else it would come closer without end. */
  const nearly = 1.005;
  const eases = Math.exp(-bin / easesIn);
  // A slower picture has the front of the change elsewhere, so it is gone through again until all is slow enough. It only
  // ever gets slower, and in the end counts all of both pictures, which is slow enough wherever the front is.
  for (let turn = 0, enough = false; !enough; turn++) {
    enough = true;
    for (let at = from; at < bins; at++) {
      const needed = asked(at, turn > 40);
      if (needed > slowness[at] * (givesWay ? nearly : 1)) {
        slowness[at] = needed;
        enough = !givesWay;
      }
      if (at % 32 === 31) yield;
    }
    for (let at = from + 1; at < bins; at++) slowness[at] = Math.max(slowness[at], slowness[at - 1] * eases);
    for (let at = bins - 2; at >= from; at--) slowness[at] = Math.max(slowness[at], slowness[at + 1] * eases);
    goThrough();
  }
  return seconds;
}

/** The moment, in seconds of the round, that a second shows, and the other way round. */
export function momentIn(seconds: Float64Array, second: number) {
  let [least, most] = [0, seconds.length - 1];
  while (most - least > 1) {
    const middle = (least + most) >> 1;
    if (seconds[middle] <= second) least = middle;
    else most = middle;
  }
  return (least + (second - seconds[least]) / (seconds[most] - seconds[least])) * bin;
}
export function secondIn(seconds: Float64Array, moment: number) {
  const at = limited(Math.floor(moment / bin), 0, seconds.length - 2);
  return seconds[at] + (moment / bin - at) * (seconds[at + 1] - seconds[at]);
}
