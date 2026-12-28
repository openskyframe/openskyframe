// How fast "Falling pieces" may go, whatever month and whatever screen it has: no second of a round may be counted to
// flash more than it is allowed to, in any part of the screen. What is counted and what a screen shows are compared in
// falling-pieces.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Fall, type FallingPiece, planRound, roundLasts, seeded } from "../src/browser/falling-motion.ts";
import { bin, cells, edgesOf, type Edges, flashesOf, type GivesWay, momentIn, mostInASecond, mostInOpening, paceWithin, secondIn } from "../src/browser/falling-pace.ts";

/** All of some work that is done a little at a time. */
function done<Result>(work: Generator<void, Result>): Result {
  while (true) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

type Screen = { width: number; height: number };
type Round = { pieces: FallingPiece[]; edges: Edges[]; falls: Fall[]; counts: Float32Array; seconds: Float64Array };

/**
 * A month by lot: of none to five entries a date, of any height, for whom it may be, and with any amount written on them.
 * Or of six to twenty, as many as a date has room for when each is a line.
 */
function monthByLot(next: () => number, screen: Screen, dense = false) {
  const scale = Math.min(screen.height / 1100, screen.width / 1800) * (0.4 + next() * 0.7);
  const perDate = dense ? 6 + Math.floor(next() * 15) : Math.floor(next() * 6);
  const [tall, written, forOne] = [dense ? 24 + next() * 40 : 50 + next() * 170, next() * 14, next() < 0.4];
  const [width, column] = [205 * scale, 225 * scale];
  const [moreAside, moreDown] = [next() * 40, next() * 20];
  const pieces: FallingPiece[] = [];
  const edges: Edges[] = [];
  const add = (id: string, kind: FallingPiece["kind"], dayIndex: number, wide: number, high: number, down: number) => {
    const from = { x: (dayIndex % 7 + 0.5) * column + (screen.width - 7 * column) / 2, y: (Math.floor(dayIndex / 7) + 0.6) * screen.height / 5.5 + down };
    pieces.push({ id, kind, dayIndex, width: wide, height: high, from, to: { x: from.x + moreAside, y: from.y + moreDown }, lane: kind === "date" || next() < 0.2 ? undefined : forOne ? 1 : Math.floor(next() * 3) });
    edges.push({ along: high * (1 + next() * written), across: wide * (1 + next() * written / 2) });
  };
  for (let day = 0; day < 31; day++) {
    add(`${day}`, "date", day, 48 * scale, 48 * scale, 0);
    for (let entry = 0; entry < perDate; entry++) if (next() < 0.9) add(`${day} ${entry} ${Math.round(tall)}`, "entry", day, width, tall * scale, (56 + entry * (tall + 4)) * scale);
  }
  return { pieces, edges };
}

function planned({ pieces, edges }: Pick<Round, "pieces" | "edges">, round: number, screen: Screen, least: number, under?: Round & Pick<GivesWay, "from" | "shares">): Round {
  const falls = done(planRound(pieces, { round, lanes: 3, screen, underWay: under && { falls: under.falls, time: under.from * bin } }));
  const counts = done(flashesOf(falls, pieces, edges, screen));
  return { pieces, edges, falls, counts, seconds: done(paceWithin(counts, least, under)) };
}

/** The most that is counted in any part of the screen in any second, reckoned anew from when each bin is shown. */
function fullestSecond({ counts, seconds }: Round, old?: Round & Pick<GivesWay, "from" | "shares">) {
  const bins = seconds.length - 1;
  /** What each cell flashes from the start of the round to a bin. */
  const sums = Array.from({ length: bins + 1 }, () => new Float64Array(cells ** 2));
  for (let at = 0; at < bins; at++) {
    const after = old ? (seconds[at] + seconds[at + 1]) / 2 - seconds[old.from] : 0;
    for (let cell = 0; cell < cells ** 2; cell++) {
      const [was, is] = !old ? [0, 1] : at < old.from ? [1, 0] : old.shares(Math.floor(cell / cells), after);
      sums[at + 1][cell] = sums[at][cell] + is * counts[at * cells ** 2 + cell] + was * (old?.counts[at * cells ** 2 + cell] ?? 0);
    }
  }
  /** What each cell flashes up to a second. */
  const upTo = (second: number) => {
    const at = Math.min(bins - 1, Math.floor(momentIn(seconds, second) / bin));
    const [before, after] = [sums[at], sums[at + 1]];
    return before.map((sum, cell) => sum + (after[cell] - sum) * (second - seconds[at]) / (seconds[at + 1] - seconds[at]));
  };
  let most = 0;
  for (let second = 0; second + 1 <= seconds[bins]; second += 0.5) {
    const [begins, inCell] = [upTo(second), upTo(second + 1)];
    for (let cell = 0; cell < inCell.length; cell++) inCell[cell] -= begins[cell];
    for (let row = 0; row + 4 <= cells; row++) {
      for (let column = 0; column + 4 <= cells; column++) {
        let sum = 0;
        for (let cell = 0; cell < 16; cell++) sum += inCell[(row + (cell >> 2)) * cells + column + cell % 4];
        most = Math.max(most, sum);
      }
    }
  }
  return most;
}

/** What a second of a round may be counted at, written out: a pace that allows more must fail here, whatever its own number says. */
const mostCounted = 1.75;

test("a round is counted at no more than 1.75 flashes a second, and the opening at no more than 1.6: what these leave up to 2 is taken (ADR-0025)", () => {
  assert.equal(mostInASecond, mostCounted);
  assert.equal(mostInOpening, 1.6);
});

const screens = [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 800, height: 480 }, { width: 360, height: 640 }];
/** The front of a change, as falling-pieces.ts has it: 48 seconds down the screen, and 6 for a place. */
const shares: GivesWay["shares"] = (row, after) => [1 - Math.min(1, Math.max(0, (after - 6) / 4 - row)), Math.min(1, Math.max(0, after / 4 - row))];

test("no second of any round is counted to flash more than it may, on any screen, for months by lot, as they are and with another month coming in the middle of the round", (t) => {
  let [slowed, longest] = [0, 0];
  // Every third pair of months is dense, before the change and after it.
  for (let seed = 0; seed < 60; seed++) {
    const next = seeded(seed + 1);
    const screen = screens[seed % screens.length];
    const least = 1.2 + next() * 1.2;
    const [first, second] = [planned(monthByLot(next, screen, seed % 3 === 0), seed % 9, screen, least), monthByLot(next, screen, seed % 3 === 0)];
    const from = Math.floor(next() * roundLasts / bin * 0.8);
    const under = { ...first, from, shares };
    const changed = planned(second, seed % 9, screen, least, under);
    for (const [name, most] of [["as it is", fullestSecond(first)], ["changed", fullestSecond(changed, under)]] as const) {
      assert.ok(most <= mostCounted * 1.001, `seed ${seed}, ${name}: ${most}`);
    }
    for (const { seconds } of [first, changed]) for (let at = 0; at < seconds.length - 1; at++) assert.ok(seconds[at + 1] - seconds[at] >= least * bin * 0.999, `seed ${seed}: it goes too fast at ${at * bin}`);
    for (let at = 0; at <= from; at++) assert.equal(changed.seconds[at], first.seconds[at], "what is over stays as it was");
    slowed += Number(first.seconds[first.seconds.length - 1] > least * roundLasts * 1.01);
    longest = Math.max(longest, first.seconds[first.seconds.length - 1]);
  }
  // Were the count empty, or all rounds as slow as can be, this would say nothing.
  assert.ok(slowed > 30, `${slowed} rounds are slowed down`);
  t.diagnostic(`${slowed} of 60 rounds are slowed down, the longest to ${longest.toFixed(0)} s`);
});

test("the pace never lurches, and a moment has one second", () => {
  const next = seeded(4);
  const { seconds } = planned(monthByLot(next, screens[0]), 3, screens[0], 1.2);
  const slowness = Array.from({ length: seconds.length - 1 }, (_, at) => (seconds[at + 1] - seconds[at]) / bin);
  for (let at = 1; at < slowness.length; at++) assert.ok(Math.abs(Math.log(slowness[at] / slowness[at - 1])) < 0.04, `at ${at * bin}: from ${slowness[at - 1]} to ${slowness[at]}`);
  for (const moment of [0, 0.06, 20.3, roundLasts]) assert.ok(Math.abs(momentIn(seconds, secondIn(seconds, moment)) - moment) < 1e-9);
});

test("a painted piece has the edges that a place sees pass: those of its stripes and its own, and more over the ground on which it stands out", () => {
  const [white, black] = [[255, 255, 255], [0, 0, 0]] as const;
  // 40 by 10 px, white with three black stripes from top to bottom.
  const striped = { width: 40, height: 10, data: new Uint8ClampedArray(1600) };
  for (let index = 0; index < 400; index++) striped.data.set(index % 40 % 10 === 5 ? [0, 0, 0, 255] : [255, 255, 255, 255], index * 4);
  // Over white: four stripes pass each of ten rows. Over black, the card itself too.
  assert.deepEqual(edgesOf(striped, [white], 1), { along: 40, across: 0 + 4 });
  assert.deepEqual(edgesOf(striped, [black], 1), { along: 50, across: 36 });
  assert.deepEqual(edgesOf(striped, [white, black], 1), { along: 50, across: 36 });
  // With two of its pixels to a px, half as many px are passed.
  assert.deepEqual(edgesOf(striped, [white, black], 2), { along: 25, across: 18 });
});
