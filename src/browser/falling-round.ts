// A round of "Falling pieces" (falling-pieces.ts), reckoned from plain values alone: where its pieces are and how large,
// what is painted on them, the screen, and a number that the rest is drawn by lot from. What comes back is where each
// piece is at each moment, and when each moment is. So it can be reckoned anywhere, such as in a worker, and the same
// values give the same round on any machine, however long that takes it: the reckoning counts its steps and no seconds.
// Browser source (ADR-0013). Calculation alone.
import { limited, planRound } from "./falling-motion.ts";
import type { Fall, FallingPiece, TimePlace } from "./falling-motion.ts";
import { bin, cells, flashesOf, paceWithin } from "./falling-pace.ts";
import type { Edges } from "./falling-pace.ts";

/** How many seconds the front of a change takes to cross the screen, and how many a place that it has reached takes to change. */
export const frontTakes = 48;
export const placeTakes = 6;

/** What a round is reckoned from. */
export type GivenRound = {
  /** Which round it is, which says in what manner the pieces fall. */
  round: number;
  /** What the rest is drawn by lot from. */
  seed: number;
  pieces: readonly FallingPiece[];
  /** What is painted on each of the pieces. */
  edges: readonly Edges[];
  lanes: number;
  screen: { width: number; height: number };
  time: TimePlace;
  /** At least so many seconds to one of the round, and at most so many counted flashes in one of them. */
  least: number;
  most: number;
  /** The round under way that this one takes the place of from a bin of it on, as the front of a change goes. */
  underWay?: ReckonedRound & { from: number };
  /** After so many steps without a round there is none. */
  steps: number;
};

export type ReckonedRound = {
  falls: readonly Fall[];
  /** What its pieces flash, and with that when each of its moments is (falling-pace.ts), in seconds from its start. */
  counts: Float32Array;
  seconds: Float64Array;
};

/** What rounds are reckoned with, away from the picture. */
export type RoundReckoner = {
  /** Has a round reckoned from now on, and says nothing of it until it is asked. One that cannot reckon at all, now or later, says so by `fails`, once. */
  reckon(given: GivenRound, fails?: () => void): Reckoning;
};
export type Reckoning = {
  /** The round, or that there is none: it was not found within its steps. Until then nothing. */
  outcome(): ReckonedRound | "none" | undefined;
  /** It is not needed any more, and ends. */
  stop(): void;
};

/**
 * How many steps a round of so many pieces may take: about six times as many as any was seen to take, which was up to 17 a
 * piece (ADR-0025). Several tries fit in the time of one round, also on a machine ten times as slow as a laptop.
 */
export const mostSteps = (pieces: number) => 100 * pieces + 2000;

function* roundOf({ round, seed, pieces, edges, lanes, screen, time, least, most, underWay }: GivenRound): Generator<void, ReckonedRound> {
  const falls = yield* planRound(pieces, { round, seed, lanes, screen, time, underWay: underWay && { falls: underWay.falls, time: underWay.from * bin } });
  const counts = yield* flashesOf(falls, pieces, edges, screen);
  return {
    falls, counts,
    seconds: yield* paceWithin(counts, least, underWay && {
      ...underWay,
      shares: (row, after) => [1 - limited((after - placeTakes) * cells / frontTakes - row), limited(after * cells / frontTakes - row)],
    }, most),
  };
}

/** Reckons a round a step at a time, each a small part of what a frame has on a laptop, until it has it or may take no more. */
export function* reckonRound(given: GivenRound): Generator<void, ReckonedRound | "none"> {
  const work = roundOf(given);
  for (let taken = 0; taken < given.steps; taken++) {
    const step = work.next();
    if (step.done) return step.value;
    yield;
  }
  return "none";
}
