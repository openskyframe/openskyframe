// How the pieces of "Falling pieces" move (falling-pieces.ts), worked out for a whole round before it starts: when
// each comes loose, where in the heap it comes to lie, and when it is dealt back. Where a piece is at a moment then
// follows from the moment alone. Lengths are in CSS px and times in seconds from the start of the round.
// Browser source (ADR-0013). Calculation alone.

/** The parts of a round: the month whole, coming loose, in a heap under the clock, and dealt back. */
export const roundParts = { whole: 4, loosening: 34, heap: 16, dealing: 34 } as const;
export const roundLasts = roundParts.whole + roundParts.loosening + roundParts.heap + roundParts.dealing;
export const heapFrom = roundParts.whole + roundParts.loosening;
export const dealtFrom = heapFrom + roundParts.heap;

/** Paper falls slower than lead: px/s². */
const gravity = 340;
/** How long a piece that has landed hops and rocks before it lies still. */
const settlesIn = 2;

/** How the pieces of a round fall. In `people` the entries of each profile fall together, into heaps of their own. */
const manners = ["tumble", "leaves", "tumble", "people"] as const;

export type Spot = { x: number; y: number };

/** What the motion needs to know of a piece: its middle in the month it leaves and in the one it is dealt back to. */
type FallingPiece = {
  /** The same for a piece that has not changed. */
  id: string;
  kind: "date" | "entry" | "more";
  dayIndex: number;
  width: number;
  height: number;
  from: Spot;
  to: Spot;
  /** The place among the profiles of whom it is for first. Undefined when it is for nobody. */
  lane?: number;
};

export type Pose = Spot & {
  angle: number;
  /** `standing` and `home`: in its place in the month. `lying`: at rest in the heap. */
  state: "standing" | "hanging" | "falling" | "lying" | "flying" | "home";
  /** From 0, as it is in the month, to 1, a piece on its own. */
  loose: number;
};

export function limited(value: number, least = 0, most = 1) {
  return Math.min(most, Math.max(least, value));
}

export function between(from: number, to: number, share: number) {
  return from + (to - from) * share;
}

/** From 0 to 1 with no jolt at either end. */
export function eased(share: number) {
  const at = limited(share);
  return at ** 3 * (at * (at * 6 - 15) + 10);
}

/** From 0 to 1 at one speed but for a soft start and a soft end, so that it is never much faster than on the whole. */
export function steady(share: number) {
  const soft = 0.15;
  const at = limited(share);
  if (at < soft) return at ** 2 / (2 * soft * (1 - soft));
  if (at > 1 - soft) return 1 - (1 - at) ** 2 / (2 * soft * (1 - soft));
  return (at - soft / 2) / (1 - soft);
}

/** Numbers from 0 to 1 that are the same for the same seed. */
export function seeded(seed: number) {
  let state = Math.imul(seed, 0x9e3779b1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** The top of the heap as it grows, in columns across the screen. */
function growingHeap(screen: { width: number; height: number }) {
  const step = 8;
  const floor = screen.height - 10;
  const tops = new Array<number>(Math.ceil(screen.width / step) + 2).fill(floor);
  const columnAt = (x: number) => limited(Math.round(x / step), 0, tops.length - 1);
  const topAt = (x: number) => tops[columnAt(x)];

  return {
    /** The highest point of the heap under a piece. */
    peakUnder(x: number, width: number) {
      let peak = Infinity;
      for (let share = -4; share <= 4; share++) peak = Math.min(peak, topAt(x + share * width / 8));
      return peak;
    },
    /** How the heap slopes under a piece, as an angle. */
    slopeUnder(x: number, width: number) {
      const near = (centre: number) => {
        let sum = 0;
        for (let share = -3; share <= 3; share++) sum += topAt(centre + share * 9);
        return sum / 7;
      };
      const reach = width * 0.36;
      return Math.atan2(near(x + reach) - near(x - reach), 2 * reach);
    },
    /** Lets a piece down onto the heap at an angle. Returns how high its middle lies, and counts it in the heap. */
    lay(x: number, width: number, height: number, angle: number) {
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      let lowest = Infinity;
      for (let share = -5; share <= 5; share++) {
        const along = share / 5 * (width / 2 - 4);
        lowest = Math.min(lowest, topAt(x + along * cos) - along * sin - height / 2 / cos);
      }
      // Paper gives a little where it lies.
      const y = Math.min(lowest + 7, floor + 5 - height / 2 * cos - width / 2 * Math.abs(sin));
      for (let across = -width / 2 * cos; across <= width / 2 * cos; across += step / 2) {
        const column = columnAt(x + across);
        tops[column] = Math.min(tops[column], y + across * Math.tan(angle) - height / 2 / cos + 3);
      }
      return y;
    },
  };
}

/**
 * How a piece hangs by one corner: a damped pendulum let go at rest. Its middle swings down past the lowest point and
 * back ever less, until it dangles straight below the pin.
 */
type Swing = { pinned: Spot; from: Spot; down: number; rate: number; damping: number };

function swingAt({ pinned, from, down, rate, damping }: Swing, time: number) {
  const fade = Math.exp(-damping * time);
  const angle = down * (1 - fade * (Math.cos(rate * time) + damping / rate * Math.sin(rate * time)));
  const turning = down * fade * (rate + damping ** 2 / rate) * Math.sin(rate * time);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  // From the pin to the middle.
  const x = pinned.y * sin - pinned.x * cos;
  const y = -pinned.x * sin - pinned.y * cos;
  return { x: from.x + pinned.x + x, y: from.y + pinned.y + y, angle, turning, speed: { x: -turning * y, y: turning * x } };
}

/** How long a piece falls, from how it hangs when it lets go to where it comes to lie. */
function fallTime(letGo: ReturnType<typeof swingAt>, rest: Spot, leaf: boolean) {
  const drop = rest.y - letGo.y;
  // A leaf rocks down slowly, and on any screen lands before the pieces are dealt back. What has no way down, on a
  // heap as high as the month, is carried like one.
  const drifts = leaf || drop < 1;
  return { drifts, fallsFor: drifts ? Math.min(14, 2.6 + Math.abs(drop) / 190) : (Math.sqrt(letGo.speed.y ** 2 + 2 * gravity * drop) - letGo.speed.y) / gravity };
}

/** How far from its turn a piece may come loose or be dealt back, in seconds. */
const reach = 14;
/**
 * The most flashes that the pieces on their way may be counted to make in a part of the screen in one second (WCAG
 * 2.3.1). What a piece makes is counted as if it were written on in full, whatever its title is. What the pieces of a
 * full month made came to 1.35 times the count at the most where the count was near this: under 1.8.
 */
const mostAtOnce = 1.3;
/** The same for a round that is under way, so that what stays in the calendar goes on as it was, but for good reason. */
const tooFull = 1.05 * mostAtOnce;
/** How often all moments of a round are gone through for better ones to stay below that, and how many rounds are tried. */
const passes = 6;
const tries = 4;

/** What a piece flashes on its way, and where: a place in the count of `traffic` if it began at 0, and how much. */
type Way = { places: number[]; flashes: number[] };
/** Something that can begin earlier or later than in its turn, within bounds that depend on where the others are. */
type Begins = { way: Way; at(): number; begin(at: number): void; bounds(): readonly [least: number, most: number] };

/**
 * Counts what flashes in each part of the screen in each second of a round that is so much slowed down. Pieces that pass
 * one place together flash there (WCAG 2.3.1, whose parts are a third of the screen each way), so each comes loose, and
 * is dealt back, somewhat before or after its turn: when the parts that it passes have the least in them.
 */
function traffic(screen: { width: number; height: number }, slowness: number, now: number) {
  // Half a second as it is seen, so that a place of the count is one second of a part.
  const step = 0.5 / slowness;
  const steps = Math.ceil((roundLasts + 20) / step);
  // Parts overlap by half, so that there are five across and five down.
  const inARow = 5;
  const seconds = new Float64Array(inARow ** 2 * steps);
  /** How much of a length is in one of the parts along a side of the screen. */
  const shareOf = (middle: number, length: number, side: number, part: number) =>
    limited((Math.min(middle + length / 2, (part + 2) * side / 6) - Math.max(middle - length / 2, part * side / 6)) / length);

  /**
   * What a piece flashes in half a second, for a part of the screen that holds all of it. It has lines of words along it,
   * so it flashes by its height, more when it moves across its lines than along them; and not much more the faster it is,
   * once its words are past before they are seen. The figures are those that fit best what the pictures were measured to
   * flash (ADR-0025).
   */
  function flashesOf({ kind, width, height }: Pick<FallingPiece, "kind" | "width" | "height">, last: Pose, pose: Pose) {
    const [x, y, cos, sin] = [pose.x - last.x, pose.y - last.y, Math.cos(pose.angle), Math.sin(pose.angle)];
    const across = Math.abs(y * cos - x * sin);
    const far = across + Math.abs(x * cos + y * sin) + Math.abs(pose.angle - last.angle) * width / 4;
    if (far < 1e-6) return 0;
    const written = kind === "date" ? 2.2 * width : width + 100 + 200 * across / far;
    return 5 * height * written * far / (far + 60) / (screen.width * screen.height / 9);
  }

  /** A piece on its way from a moment on. */
  function wayOf(piece: FallingPiece, from: number, lasts: number, poseOf: (time: number) => Pose): Way {
    const way: Way = { places: [], flashes: [] };
    let last = poseOf(from);
    for (let after = 1; (after - 1) * step < lasts; after++) {
      const pose = poseOf(from + after * step);
      const all = flashesOf(piece, last, pose);
      last = pose;
      if (all === 0) continue;
      for (let row = 0; row < inARow; row++) {
        const down = shareOf(pose.y, piece.height, screen.height, row);
        for (let column = 0; down > 0 && column < inARow; column++) {
          const flashes = all * shareOf(pose.x, piece.width, screen.width, column) * down;
          if (flashes === 0) continue;
          // In the second that ends then and in the one that ends half a second later.
          const place = (row * inARow + column) * steps + after;
          way.places.push(place, place + 1);
          way.flashes.push(flashes, flashes);
        }
      }
    }
    return way;
  }

  function add({ places, flashes }: Way, at: number, times = 1) {
    const begins = Math.floor(at / step);
    for (let index = 0; index < places.length; index++) seconds[places[index] + begins] += times * flashes[index];
  }

  /** So steep that a second that is full counts for more than all the others together. */
  function costs(flashes: number) {
    const squared = (flashes / mostAtOnce) ** 2;
    const fourth = squared * squared;
    return fourth * fourth;
  }

  /** What a way adds to the crowd if it begins then. It is not counted further than up to what is too much. */
  function crowd({ places, flashes }: Way, at: number, tooMuch = Infinity) {
    const begins = Math.floor(at / step);
    let sum = 0;
    for (let index = 0; index < places.length && sum < tooMuch; index++) {
      const there = seconds[places[index] + begins];
      sum += costs(there + flashes[index]) - costs(there);
    }
    return sum;
  }

  /** What the fullest second between two moments is counted to flash, of those that are still to come. */
  function fullest(from = 0, to = Infinity) {
    let most = 0;
    for (let place = 0; place < seconds.length; place++) {
      const at = place % steps * step;
      if (at > Math.max(from, now) && at <= to) most = Math.max(most, seconds[place]);
    }
    return most;
  }

  return {
    wayOf, add, fullest,
    /**
     * Gives each of these, which are all counted as they begin in their turn, a better moment, one after another, over and
     * over until no second between two moments is too full.
     */
    spread(all: readonly Begins[], tooFull: number, from: number, to?: number) {
      const turns = all.map(({ at }) => at());
      for (let pass = 0; pass < passes && fullest(from, to) > tooFull; pass++) {
        all.forEach(({ way, at, begin, bounds }, index) => {
          add(way, at(), -1);
          const [least, most] = bounds();
          let [best, fewest] = [at(), crowd(way, at())];
          // A second as it is seen apart, and the nearest to its turn first.
          for (let aside = 0; aside <= reach / step; aside++) {
            const other = turns[index] + (aside % 2 ? -1 : 1) * Math.ceil(aside / 2) * 2 * step;
            if (other < least || other > most) continue;
            const there = crowd(way, other, fewest);
            if (there < fewest * 0.999) [best, fewest] = [other, there];
          }
          begin(best);
          add(way, best);
        });
      }
    },
  };
}

/** What a piece does in one round. */
export type Fall = {
  id: string; kind: FallingPiece["kind"]; index: number; dayIndex: number; from: Spot; to: Spot; swing: Swing; rest: Spot & { angle: number }; letGo: ReturnType<typeof swingAt>;
  leaf: boolean; drifts: boolean; fallsFor: number; hangsFor: number; spin: number; late: number; releasedAt: number; rocksFrom: number; bow: number;
  dealtAt: number; fliesFor: number;
  /** When it would have come loose in its turn. The pieces of a round are in this order, each in the heap over those before it. */
  turnAt: number;
};

/** A round that is under way, and at which moment of it. */
type UnderWay = { falls: readonly Fall[]; time: number };

/** The same path for a piece that has another place in the month: all that is over, and what has begun, stay as they are. */
function goesOn(old: Fall, { id, from, to }: FallingPiece, index: number, time: number): Fall {
  const kept: Fall = { ...old, id, index, to };
  if (time >= old.releasedAt) return kept;
  const swing = { ...old.swing, from };
  const letGo = swingAt(swing, old.hangsFor);
  return { ...kept, from, swing, letGo, ...fallTime(letGo, old.rest, old.leaf) };
}

/**
 * What goes on in a round that is under way when the calendar changes: every piece that is still there, and on the
 * path of each that is gone the one that its date has instead, if any. A path that has not begun is not taken over:
 * cards of a month with less on it are larger, and too many at once at the pace of the month before.
 */
function goOn(pieces: readonly FallingPiece[], { falls, time }: UnderWay) {
  const planned = new Map(falls.map((fall) => [fall.id, fall]));
  const stays = new Set(pieces.map(({ id }) => id));
  const freed = new Map<string, Fall[]>();
  for (const fall of [...falls].sort((one, other) => one.to.y - other.to.y)) {
    if (!stays.has(fall.id) && fall.releasedAt <= time) freed.set(`${fall.kind} ${fall.dayIndex}`, [...freed.get(`${fall.kind} ${fall.dayIndex}`) ?? [], fall]);
  }
  return pieces.flatMap((piece, index) => {
    const goes = planned.get(piece.id) ?? freed.get(`${piece.kind} ${piece.dayIndex}`)?.shift();
    return goes ? [goesOn(goes, piece, index, time)] : [];
  });
}

type RoundOptions = {
  round: number;
  /** How many profiles there are, each with a heap of its own when the round sorts them. */
  lanes: number;
  screen: { width: number; height: number };
  /** How many seconds a second of the round takes. */
  slowness: number;
  underWay?: UnderWay;
};

/**
 * Works out a round in which no second is too full (`mostAtOnce`): of a few that differ in where each piece falls, the
 * first that is so, or else the one that is nearest to it. The pieces are given back in the order in which they come
 * loose, each with its `index` in what was given. In a round that is under way, a piece that was in it goes on as
 * planned, unless that is too full, and one that is new is where it would be had it been in it from the start.
 */
export function planRound(pieces: readonly FallingPiece[], options: RoundOptions): Fall[] {
  let best = planOnce(pieces, options, 0);
  for (let attempt = 1; attempt < tries && best.fullest > (options.underWay ? tooFull : mostAtOnce); attempt++) {
    const other = planOnce(pieces, options, attempt);
    if (other.fullest < best.fullest) best = other;
  }
  return best.falls;
}

function planOnce(pieces: readonly FallingPiece[], { round, lanes, screen, slowness, underWay }: RoundOptions, attempt: number) {
  const next = seeded(round * 101 + 17 + attempt * 7919);
  const now = underWay?.time ?? 0;
  const manner = manners[round % manners.length];
  const heap = growingHeap(screen);
  const top = Math.min(...pieces.map(({ from }) => from.y));
  const extent = Math.max(1, Math.max(...pieces.map(({ from }) => from.y)) - top);
  // The last weeks come loose first, as they have the least below them; near neighbours in no set order.
  const order = pieces.map((piece, index) => ({ piece, index, turn: -(piece.from.y - top) / extent * 2.1 + next() * 0.5 }));
  order.sort((one, other) => one.turn - other.turn);

  const releases = order.map(({ piece, index }, turn) =>
    ({ piece, index, at: roundParts.whole + (turn / order.length) ** 0.86 * (roundParts.loosening - 6) + next() * 0.3 }));
  // What was to fall in a round that is too full with it falls somewhere else, though not before now.
  const going = new Map((underWay ? goOn(pieces, underWay) : []).filter(({ releasedAt }) => attempt === 0 || releasedAt <= now).map((fall) => [fall.id, fall]));
  for (const release of releases) release.at = going.get(release.piece.id)?.turnAt ?? (attempt === 0 ? release.at : Math.max(release.at, now));
  releases.sort((one, other) => one.at - other.at);
  // The heap of a profile is as wide as it has entries: one with nearly all of them has nearly the whole floor, since
  // they would else all pass one place.
  const shares = Array.from({ length: lanes + 1 }, (_, lane) => {
    const entries = pieces.filter(({ kind }) => kind === "entry");
    return entries.filter((piece) => (piece.lane ?? lanes) === lane).length / Math.max(1, entries.length);
  });
  const heaps = shares.map((share, lane) => [shares.slice(0, lane).reduce((sum, other) => sum + other, 0), share] as const);
  /** Which way a piece flies in a bow, and how far: from the edge of the screen only away from it. */
  const inwards = (x: number, bow: number) => x < 160 ? Math.abs(bow) : x > screen.width - 160 ? -Math.abs(bow) : bow;
  const news: Fall[] = [];
  const falls = releases.map(({ piece, index, at }): Fall => {
    const goes = going.get(piece.id);
    if (goes) {
      heap.lay(goes.rest.x, piece.width, piece.height, goes.rest.angle);
      return goes;
    }
    const { width, height, from, to } = piece;
    // It hangs by its top left corner or its top right one.
    const side = next() < 0.5 ? -1 : 1;
    const pinned = { x: side * (width / 2 - 8), y: 8 - height / 2 };
    const swing: Swing = {
      pinned, from,
      // Until its middle is straight below the pin: clockwise from the left corner, the other way from the right.
      down: Math.PI / 2 - Math.atan2(-pinned.y, -pinned.x),
      // A date is small and swings quicker.
      rate: (piece.kind === "date" ? 5.2 : 3.5) * (0.9 + next() * 0.2),
      damping: 0.85 + next() * 0.3,
    };
    const hangsAt = from.y + pinned.y + Math.hypot(pinned.x, pinned.y);

    const within = (x: number) => limited(x, Math.min(screen.width / 2, width / 2 + 14), Math.max(screen.width / 2, screen.width - width / 2 - 14));
    let aim = within(between(from.x, screen.width / 2, 0.12) + (next() + next() + next() - 1.5) * 420);
    if (manner === "people" && piece.kind === "entry") {
      // Near where it hangs, as far as the heap that it belongs to goes there.
      const [heapStarts, heapIsWide] = heaps[piece.lane ?? lanes];
      aim = within((heapStarts + heapIsWide * limited(from.x / screen.width + (next() - 0.5) * 0.3, 0.06, 0.94)) * screen.width);
    }
    // Like a card that slides, it finds a low place near where it falls, and none above where it hangs.
    let x = aim;
    let least = Infinity;
    for (let step = -9; step <= 9; step++) {
      const candidate = within(aim + step * 38 + (next() - 0.5) * 20);
      const peak = heap.peakUnder(candidate, width);
      const cost = -peak + Math.abs(candidate - aim) * 0.12 + Math.max(0, hangsAt + 70 + height / 2 - peak) * 12;
      if (cost < least) [least, x] = [cost, candidate];
    }
    const angle = limited(heap.slopeUnder(x, width) * 0.85 + (next() - 0.5) * 0.3, -0.5, 0.5);
    const rest = { x, y: heap.lay(x, width, height, angle), angle };

    // Not much longer than another: pieces that let go together, and fall past one place, would flash.
    const hangsFor = 3.5 + next() * 0.3;
    const letGo = swingAt(swing, hangsFor);
    const leaf = manner !== "tumble";
    const { drifts, fallsFor } = fallTime(letGo, rest, leaf);
    const spin = next() < 0.16 && !drifts ? -side * Math.PI * 2 : 0;
    const late = next();
    const fall: Fall = {
      id: piece.id, kind: piece.kind, index, dayIndex: piece.dayIndex, from, to, swing, rest, letGo, leaf, drifts, fallsFor, hangsFor, spin, late,
      turnAt: at, releasedAt: at, rocksFrom: next() * Math.PI * 2, bow: inwards(rest.x, next() * 2 - 1), dealtAt: 0,
      // The dates take nearly the same time, so that they come home in their order.
      fliesFor: piece.kind === "date" ? 5.1 + late * 0.2 : 4.4 + late * 1.6,
    };
    news.push(fall);
    return fall;
  });
  // Dealt back in date order, each date before what is on it.
  const dealing = [...falls].sort((one, other) => one.dayIndex - other.dayIndex || one.to.y - other.to.y);
  dealing.forEach((fall, turn) => {
    if (news.includes(fall)) fall.dealtAt = dealtFrom + turn / falls.length * (roundParts.dealing - 7.5) + fall.late * 0.3;
  });
  return { falls, fullest: spreadOut(falls, news, dealing, pieces, traffic(screen, slowness, now), now, attempt === 0 ? 0 : now) };
}

/**
 * Moves the turns of the pieces of a round so that no part of the screen has too much in it at a time, and returns what
 * the fullest second is counted to flash. In a round that is under way that is done to the new pieces, and only if it
 * does not suffice, since the cards of a month with fewer entries are larger, to those too that have yet to begin.
 * None of these begins before now, and no new piece before `least`.
 */
function spreadOut(falls: readonly Fall[], news: readonly Fall[], dealing: readonly Fall[], pieces: readonly FallingPiece[], { wayOf, add, spread, fullest }: ReturnType<typeof traffic>, now: number, least: number) {
  const isNew = new Set(news);
  const lasts = (fall: Fall) => fall.hangsFor + fall.fallsFor;
  // The last ones are home before the round is over.
  const lastDealt = dealtFrom + roundParts.dealing - 7.2;
  const dates = dealing.filter(({ kind }) => kind === "date");
  const releases = falls.map((fall, place) => {
    // It lands after those that it lies on, and before those that lie on it.
    const touching = falls.map((other, at) => ({ other, below: at < place }))
      .filter(({ other }) => other !== fall && Math.abs(other.rest.x - fall.rest.x) < (pieces[other.index].width + pieces[fall.index].width) / 2);
    const begins: Begins = {
      way: wayOf(pieces[fall.index], fall.releasedAt, stillFrom(fall) - fall.releasedAt, (time) => poseAt({ ...fall, dealtAt: Infinity }, time)),
      at: () => fall.releasedAt, begin: (at) => { fall.releasedAt = at; },
      bounds: () => {
        const landed = (is: boolean) => touching.filter(({ below }) => below === is).map(({ other }) => other.releasedAt + lasts(other) - lasts(fall));
        return [Math.max(roundParts.whole, isNew.has(fall) ? least : now, ...landed(true)), Math.min(heapFrom - 5.7, ...landed(false))];
      },
    };
    return { fall, begins };
  });
  const returns = dealing.map((fall) => {
    const date = dates.findIndex(({ dayIndex }) => dayIndex === fall.dayIndex);
    const own = dealing.filter(({ dayIndex, kind }) => dayIndex === fall.dayIndex && kind !== "date");
    const first = Math.max(dealtFrom, isNew.has(fall) ? 0 : now);
    const [dateBefore, dateAfter] = [dates[date - 1], dates[date + 1]];
    /** When it would have to be dealt to come home together with another. */
    const homeWith = (other: Fall) => other.dealtAt + other.fliesFor - fall.fliesFor;
    const begins: Begins = {
      way: wayOf(pieces[fall.index], fall.dealtAt, fall.fliesFor, (time) => poseAt(fall, time)),
      at: () => fall.dealtAt, begin: (at) => { fall.dealtAt = at; },
      bounds: () => fall.kind === "date"
        ? [Math.max(first, dateBefore ? homeWith(dateBefore) : 0), Math.min(lastDealt, dateAfter ? homeWith(dateAfter) : Infinity, ...own.map(({ dealtAt }) => dealtAt))]
        : [Math.max(first, dates[date]?.dealtAt ?? 0), lastDealt],
    };
    return { fall, begins };
  });
  for (const { begins } of [...releases, ...returns]) add(begins.way, begins.at());
  const movable = (all: typeof releases, is: (fall: Fall) => boolean) => all.filter(({ fall }) => is(fall)).map(({ begins }) => begins);
  spread(movable(releases, (fall) => isNew.has(fall)), mostAtOnce, 0, dealtFrom);
  spread(movable(returns, (fall) => isNew.has(fall)), mostAtOnce, dealtFrom);
  if (news.length < falls.length) {
    spread(movable(releases, (fall) => isNew.has(fall) || fall.releasedAt > now), tooFull, 0, dealtFrom);
    spread(movable(returns, (fall) => isNew.has(fall) || fall.dealtAt > now), tooFull, dealtFrom);
  }
  return fullest();
}

/** When a piece lies still in the heap, until it is dealt back. */
export function stillFrom({ releasedAt, hangsFor, fallsFor }: Fall) {
  return releasedAt + hangsFor + fallsFor + settlesIn;
}

/** Where a piece is at a time of its round. Before the round, which the opening is, it stands. */
export function poseAt(fall: Fall, time: number): Pose {
  const { from, to, swing, rest, letGo } = fall;
  if (time < fall.releasedAt) return { ...from, angle: 0, state: "standing", loose: 0 };
  const hanging = time - fall.releasedAt;
  if (hanging < fall.hangsFor) {
    const { x, y, angle } = swingAt(swing, hanging);
    return { x, y, angle, state: "hanging", loose: eased(hanging / 0.8) };
  }
  const falling = hanging - fall.hangsFor;
  // Either fall begins with the speed and the turning that the swing left it.
  if (falling < fall.fallsFor) return { ...(fall.drifts ? drifting : tumbling)(fall, falling), state: "falling", loose: 1 };
  const landed = falling - fall.fallsFor;
  if (time < fall.dealtAt) {
    if (landed >= settlesIn) return { ...rest, state: "lying", loose: 1 };
    // A small hop, and it rocks to rest.
    const fade = Math.exp(-landed * 4.2) * (1 - landed / settlesIn);
    const hop = fall.drifts ? 0 : Math.abs(Math.sin(landed * 7.5)) * 15;
    const rock = Math.sin(landed * 11) * (fall.drifts ? 0.03 : 0.075);
    return { x: rest.x, y: rest.y - hop * fade, angle: rest.angle + rock * fade, state: "falling", loose: 1 };
  }
  const share = limited((time - fall.dealtAt) / fall.fliesFor);
  if (share >= 1) return { ...to, angle: 0, state: "home", loose: 0 };
  const along = eased(share);
  const arc = Math.sin(along * Math.PI);
  return {
    x: between(rest.x, to.x, along) + fall.bow * 230 * arc,
    y: between(rest.y, to.y, along) - (60 + fall.late * 90) * arc,
    angle: rest.angle * (1 - along) + Math.sin(along * Math.PI * 2) * 0.3 * fall.bow,
    state: "flying", loose: 1 - eased((share - 0.8) / 0.2),
  };
}

function tumbling({ rest, letGo, fallsFor, spin }: Fall, time: number) {
  const share = time / fallsFor;
  const along = share * share * (3 - 2 * share);
  // Carries the first speed, and has spent it on landing.
  const carried = time * (1 - share) ** 2;
  return {
    x: between(letGo.x, rest.x, along) + letGo.speed.x * carried,
    y: letGo.y + letGo.speed.y * time + gravity / 2 * time * time,
    angle: between(letGo.angle, rest.angle + spin, along) + letGo.turning * carried,
  };
}

function drifting({ rest, letGo, fallsFor, rocksFrom }: Fall, time: number) {
  const share = time / fallsFor;
  const along = share * share * (3 - 2 * share);
  const carried = time * (1 - share) ** 2;
  // It gathers speed until the air holds it, and rocks from side to side on the way.
  const sunk = (after: number) => after - 0.7 * (1 - Math.exp(-after / 0.7));
  const rocking = time * 1.9 + rocksFrom;
  const free = eased(share / 0.3) * eased((1 - share) / 0.3);
  return {
    x: between(letGo.x, rest.x, along) + letGo.speed.x * carried + Math.sin(rocking) * 74 * free,
    y: letGo.y + (rest.y - letGo.y) * sunk(time) / sunk(fallsFor) + letGo.speed.y * carried - Math.cos(rocking * 2) * 9 * free,
    angle: between(letGo.angle, rest.angle, along) + letGo.turning * carried + Math.cos(rocking) * 0.42 * free,
  };
}
