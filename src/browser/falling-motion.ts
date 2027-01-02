// How the pieces of "Falling pieces" move (falling-pieces.ts), worked out for a whole round before it starts: when
// each comes loose, where in the heap it comes to lie, and when it is dealt back. Where a piece is at a moment then
// follows from the moment alone. Lengths are in CSS px and times in seconds from the start of the round.
// Browser source (ADR-0013). Calculation alone.

/** The parts of a round: the month whole, coming loose, in a heap that leaves the clock in sight, and dealt back. */
export const roundParts = { whole: 4, loosening: 34, heap: 16, dealing: 34 } as const;
export const roundLasts = roundParts.whole + roundParts.loosening + roundParts.heap + roundParts.dealing;
export const heapFrom = roundParts.whole + roundParts.loosening;
export const dealtFrom = heapFrom + roundParts.heap;

/** Paper falls slower than lead, in px/s², and no faster than the air lets it, in px/s: a card that shot past would flash. */
const gravity = 340;
const fastest = 130;
/** How fast the ends of a piece may turn about each other as it falls, in px/s. */
const quickestTurn = 600;
/** How far a piece turns down at least as it hangs, as an angle, however little room is under it. */
const leastDown = 0.35;
/** How long a piece that has landed hops and rocks before it lies still. */
const settlesIn = 2;
/** How long a piece that is another size in its place takes to fold, before it swings, and to unfold, once it is home. A long bar that swung would sweep over half the screen. */
const foldsIn = 0.8;

/** How the pieces of a round fall. In `people` the entries of each profile fall together, into heaps of their own. */
const manners = ["tumble", "leaves", "tumble", "people"] as const;

export type Spot = { x: number; y: number };

/** What the motion needs to know of a piece: its size, and its place in the calendar. */
export type FallingPiece = {
  /** The same for a piece that has not changed, and a number, since what is written on a piece is nothing to the motion. */
  id: number;
  kind: "date" | "entry" | "more";
  dayIndex: number;
  /** Its size once it is loose. */
  width: number;
  height: number;
  /** Its size in its place, where that is another. It folds there, towards its upper left corner, by which it then hangs. */
  inPlace?: { width: number; height: number };
  /** The middle of what it is once loose, where it leaves its place and comes back to it. */
  place: Spot;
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

/** The size of a piece by how loose it is: it has that of a loose one once it is half loose, and until then does not move from its place. */
export function sizeAt({ width, height, inPlace }: Pick<FallingPiece, "width" | "height" | "inPlace">, loose: number) {
  const share = inPlace ? limited(loose * 2) : 1;
  return { width: between(inPlace?.width ?? width, width, share), height: between(inPlace?.height ?? height, height, share) };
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
function steady(share: number) {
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

/** Paper gives a little where it lies: so many px of a piece lie over what is under it. */
const gives = 7;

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
      const y = Math.min(lowest + gives, floor + 5 - height / 2 * cos - width / 2 * Math.abs(sin));
      for (let across = -width / 2 * cos; across <= width / 2 * cos; across += step / 2) {
        const column = columnAt(x + across);
        tops[column] = Math.min(tops[column], y + across * Math.tan(angle) - height / 2 / cos + 3);
      }
      return y;
    },
    /**
     * Where a piece would lie with its middle over `x` at an angle, on the first of the heap that any part of it meets, and
     * how much of what is under it stays empty, as the height that has over its whole width.
     */
    fit(x: number, width: number, height: number, angle: number) {
      const { reach, under } = outline(width, height, angle);
      const [first, last] = [columnAt(x - reach + step / 2), columnAt(x + reach - step / 2)];
      let y = Infinity;
      for (let column = first; column <= last; column++) y = Math.min(y, tops[column] - under(column * step - x));
      let empty = 0;
      for (let column = first; column <= last; column++) empty += tops[column] - under(column * step - x) - y;
      return { y: y + gives, empty: empty / (last - first + 1) };
    },
    /** Counts a piece in the heap where `fit` has it. */
    settle(x: number, y: number, width: number, height: number, angle: number) {
      const { reach, over } = outline(width, height, angle);
      for (let column = columnAt(x - reach + step / 2); column <= columnAt(x + reach - step / 2); column++) {
        tops[column] = Math.min(tops[column], y + over(column * step - x));
      }
    },
  };
}

/** How far a piece at an angle goes to either side of its middle, and how far down and up its edge is from there at so many px aside. */
function outline(width: number, height: number, angle: number) {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const [long, high] = [width / 2, height / 2];
  const end = (aside: number, side: number) => Math.abs(sin) < 1e-6 ? side * Infinity : (side * Math.sign(sin) * long - aside * cos) / sin;
  return {
    reach: long * cos + high * Math.abs(sin),
    tall: long * Math.abs(sin) + high * cos,
    under: (aside: number) => Math.min((high + aside * sin) / cos, end(aside, 1)),
    over: (aside: number) => Math.max((aside * sin - high) / cos, end(aside, -1)),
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

/** How far a piece has fallen after a time, if it let go at some speed. */
function fallen(speed: number, time: number) {
  const takes = fastest / gravity;
  return fastest * time + (speed - fastest) * takes * (1 - Math.exp(-time / takes));
}

/** How long a piece falls, from how it hangs when it lets go to where it comes to lie. */
function fallTime(letGo: ReturnType<typeof swingAt>, rest: Spot, leaf: boolean) {
  const drop = rest.y - letGo.y;
  // A leaf rocks down slowly, and on any screen lands before the pieces are dealt back. What has no way down, on a
  // heap as high as the month, is carried like one.
  const drifts = leaf || drop < 1;
  if (drifts) return { drifts, fallsFor: Math.min(14, 2.6 + Math.abs(drop) / 190) };
  let [least, most] = [0, 14];
  for (let halving = 0; halving < 40; halving++) {
    const middle = (least + most) / 2;
    if (fallen(letGo.speed.y, middle) < drop) least = middle;
    else most = middle;
  }
  return { drifts, fallsFor: most };
}

/** How far a piece has turned, a whole turn being none. */
export function turned(from: number, to: number) {
  const turn = Math.abs(to - from) % (2 * Math.PI);
  return Math.min(turn, 2 * Math.PI - turn);
}

/** How far from its turn a piece may come loose or be dealt back, in seconds. */
const reach = 14;
/** How often the moments of all pieces are gone through for better ones. */
const passes = 3;

/** What a piece adds on its way to each of the parts of the screen: a place in the count of `traffic` if it began at 0, and how much. */
type Way = { steps: { after: number; parts: number[]; adds: number[] }[] };
/** Something that can begin earlier or later than in its turn, within bounds that depend on where the others are. */
type Begins = { way: Way; at(): number; begin(at: number): void; bounds(): readonly [least: number, most: number] };

/**
 * Counts how much moves in each part of the screen at each moment of a round. A round goes as slowly as its fullest part
 * asks for (falling-pace.ts), so the pieces keep out of each other's way: each comes loose, and is dealt back, somewhat
 * before or after its turn, when the parts that it passes have the least in them. This is about how long a round takes
 * and not about what it may flash, so what is written on a piece is only guessed at, by its size.
 */
function traffic(screen: { width: number; height: number }) {
  const step = 0.5;
  const steps = Math.ceil((roundLasts + 20) / step);
  // Parts are a third of the screen each way and overlap by half, so that there are five across and five down.
  const inARow = 5;
  const counts = new Float64Array(inARow ** 2 * steps);
  /** Of each moment, all its parts to the eighth power together: next to nothing but the fullest counts. */
  const sums = new Float64Array(steps);
  const eighth = (value: number) => ((value * value) ** 2) ** 2;
  /** How much of a length is in one of the parts along a side of the screen. */
  const shareOf = (middle: number, length: number, side: number, part: number) =>
    limited((Math.min(middle + length / 2, (part + 2) * side / 6) - Math.max(middle - length / 2, part * side / 6)) / length);

  /** A piece on its way from a moment on. */
  function wayOf({ kind, width, height }: FallingPiece, from: number, lasts: number, poseOf: (time: number) => Pose): Way {
    const way: Way = { steps: [] };
    const written = (kind === "date" ? 0 : width * height / 24) + 0.7 * (width + height);
    let last = poseOf(from);
    for (let after = 0; after * step < lasts; after++) {
      const pose = poseOf(from + (after + 1) * step);
      const adds = written * (Math.hypot(pose.x - last.x, pose.y - last.y) + turned(last.angle, pose.angle) * width / 4) / (screen.width * screen.height / 36);
      last = pose;
      const [parts, shares]: [number[], number[]] = [[], []];
      for (let row = 0; adds > 0 && row < inARow; row++) {
        const down = shareOf(pose.y, height, screen.height, row);
        for (let column = 0; down > 0 && column < inARow; column++) {
          const across = shareOf(pose.x, width, screen.width, column);
          if (across > 0) {
            parts.push(row * inARow + column);
            shares.push(adds * across * down);
          }
        }
      }
      if (parts.length > 0) way.steps.push({ after, parts, adds: shares });
    }
    return way;
  }

  function add({ steps: all }: Way, at: number, times = 1) {
    const begins = Math.round(at / step);
    for (const { after, parts, adds } of all) {
      const place = (begins + after) * inARow ** 2;
      let sum = 0;
      for (let index = 0; index < parts.length; index++) counts[place + parts[index]] = Math.max(0, counts[place + parts[index]] + times * adds[index]);
      for (let part = 0; part < inARow ** 2; part++) sum += eighth(counts[place + part]);
      sums[begins + after] = sum;
    }
  }

  /** What a way adds to the crowd if it begins then. */
  function crowd({ steps: all }: Way, at: number, tooMuch = Infinity) {
    const begins = Math.round(at / step);
    let sum = 0;
    for (let index = 0; index < all.length && sum < tooMuch; index++) {
      const { after, parts, adds } = all[index];
      const place = (begins + after) * inARow ** 2;
      let more = sums[begins + after];
      for (let at = 0; at < parts.length; at++) {
        const there = counts[place + parts[at]];
        more += eighth(there + adds[at]) - eighth(there);
      }
      sum += Math.sqrt(Math.sqrt(Math.max(0, more))) - Math.sqrt(Math.sqrt(sums[begins + after]));
    }
    return sum;
  }

  return {
    wayOf, add,
    /** Gives each of these, which are all counted as they begin in their turn, a better moment, one after another. */
    *spread(all: readonly Begins[]) {
      const turns = all.map(({ at }) => at());
      for (let pass = 0; pass < passes; pass++) {
        for (const [index, { way, at, begin, bounds }] of all.entries()) {
          add(way, at(), -1);
          const [least, most] = bounds();
          let [best, fewest] = [at(), crowd(way, at())];
          // The nearest to its turn first.
          for (let aside = 0; aside <= 2 * reach / step; aside++) {
            const other = turns[index] + (aside % 2 ? -1 : 1) * Math.ceil(aside / 2) * step;
            if (other < least || other > most) continue;
            const there = crowd(way, other, fewest);
            if (there < fewest * 0.999) [best, fewest] = [other, there];
          }
          begin(best);
          add(way, best);
          yield;
        }
      }
    },
  };
}

/** What a piece does in one round. It comes back to where it came from, unless the calendar has changed meanwhile. */
export type Fall = {
  id: number; kind: FallingPiece["kind"]; index: number; dayIndex: number; from: Spot; to: Spot; swing: Swing; rest: Spot & { angle: number }; letGo: ReturnType<typeof swingAt>;
  leaf: boolean; drifts: boolean; fallsFor: number; hangsFor: number; foldsFor: number; spin: number; late: number; releasedAt: number; rocksFrom: number; bow: number;
  dealtAt: number; fliesFor: number;
  /** When it would have come loose in its turn. The pieces of a round are in this order, each in the heap over those before it. */
  turnAt: number;
};

/** A round that is under way, and at which moment of it. */
type UnderWay = { falls: readonly Fall[]; time: number };

/** The same path for a piece that has another place in the month: all that is over, and what has begun, stay as they are. */
function goesOn(old: Fall, { id, place, inPlace }: FallingPiece, index: number, time: number): Fall {
  const foldsFor = inPlace ? foldsIn : 0;
  const kept: Fall = { ...old, id, index, to: place, foldsFor };
  const isLoose = time >= old.releasedAt;
  // One that takes the path of a piece that folded, or did not, has its own time to.
  if (isLoose && foldsFor === old.foldsFor) return kept;
  const from = isLoose ? old.from : place;
  const swing = { ...old.swing, from };
  const letGo = swingAt(swing, old.hangsFor - foldsFor);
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

/** Where the large time stands over the heap in a round, with the date under it from `date` down. */
export type TimePlace = { left: number; right: number; date: number; bottom: number };

/** How much of the floor's room under the time the pieces may take, laid side by side, for a heap in which each lies as it falls to stay under it. */
const roomy = 0.4;
/** How far from where it is to come down a piece of a crowded heap may lie, in px, and how far apart the places are that it tries. */
const looksAround = 1000;
const triesEvery = 24;
/** How often a crowded heap is laid anew, as other numbers have it, for one that leaves the time in sight. */
const packings = 6;

/**
 * Lays the heap of a round that has little room to spare: each piece tries many places, and some ways to lie in each,
 * and takes the one where the heap stays lowest and least is left empty. Beside the time the heap may rise, and over it
 * hardly: the time is what the picture is for. Pieces that have a rest already keep it.
 */
function* packTightly(pieces: readonly { piece: FallingPiece; rest?: Fall["rest"] }[], { seed, screen, time, aimOf, inside }: {
  seed: number; screen: RoundOptions["screen"]; time: TimePlace; aimOf(piece: FallingPiece, next: () => number): number; inside(x: number, width: number): number;
}): Generator<void, ReadonlyMap<FallingPiece, Fall["rest"]>> {
  let best = new Map<FallingPiece, Fall["rest"]>();
  let least = Infinity;
  for (let packing = 0; packing < packings && least > 0; packing++) {
    const next = seeded(seed * 101 + 17 + packing * 7919);
    const heap = growingHeap(screen);
    const rests = new Map<FallingPiece, Fall["rest"]>();
    /** How much of the time is covered, and of the pieces past the top of the screen, in px². The date under it counts for less. */
    let lost = 0;
    for (const { piece, rest: known } of pieces) {
      const { width, height } = piece;
      let rest = known;
      if (!rest) {
        const aim = aimOf(piece, next);
        let cheapest = Infinity;
        for (let x = inside(aim - looksAround, width); x <= inside(aim + looksAround, width); x += triesEvery) {
          // As the heap slopes there, and nearly level.
          for (const angle of [limited(heap.slopeUnder(x, width), -0.4, 0.4), ...[-1.5, -0.5, 0.5, 1.5].map((tilt) => (tilt + next() - 0.5) * 0.11)]) {
            const { y, empty } = heap.fit(x, width, height, angle);
            const { reach, tall } = outline(width, height, angle);
            const top = y - tall;
            const over = shared(x - reach, x + reach, time.left, time.right) / (2 * reach);
            const cost = empty - top + Math.abs(x - aim) * 0.05 + height * Math.abs(angle) * 0.2
              + over * (Math.max(0, time.bottom - top) * 3 + Math.max(0, time.date - top) * 20) + Math.max(0, 20 - top) * 20;
            if (cost < cheapest) [cheapest, rest] = [cost, { x, y, angle }];
          }
        }
      }
      if (!rest) continue;
      const { x, y, angle } = rest;
      const { reach, tall } = outline(width, height, angle);
      const under = shared(x - reach, x + reach, time.left, time.right);
      lost += under * (Math.max(0, time.date - y + tall) + 0.05 * Math.max(0, time.bottom - y + tall)) + 2 * reach * Math.max(0, tall - y);
      heap.settle(x, y, width, height, angle);
      rests.set(piece, rest);
      yield;
    }
    if (lost < least) [least, best] = [lost, rests];
  }
  return best;
}

/** How much of one stretch is in another. */
function shared(from: number, to: number, start: number, end: number) {
  return Math.max(0, Math.min(to, end) - Math.max(from, start));
}

type RoundOptions = {
  round: number;
  /** What its pieces draw by lot from, the number of the round unless another is given. */
  seed?: number;
  /** How many profiles there are, each with a heap of its own when the round sorts them. */
  lanes: number;
  screen: { width: number; height: number };
  time: TimePlace;
  underWay?: UnderWay;
};

/**
 * Works out how the pieces of a round fall, a little at a time, as it takes longer than a frame has. They are given back
 * in the order in which they come loose, each with its `index` in what was given. In a round that is under way, a piece
 * that was in it goes on as planned, and one that is new is where it would be had it been in it from the start.
 */
export function* planRound(pieces: readonly FallingPiece[], { round, seed = round, lanes, screen, time, underWay }: RoundOptions): Generator<void, Fall[]> {
  if (pieces.length === 0) return [];
  const next = seeded(seed * 101 + 17);
  const manner = manners[round % manners.length];
  const heap = growingHeap(screen);
  const top = Math.min(...pieces.map(({ place }) => place.y));
  const extent = Math.max(1, Math.max(...pieces.map(({ place }) => place.y)) - top);
  // The last weeks come loose first, as they have the least below them; near neighbours in no set order.
  const order = pieces.map((piece, index) => ({ piece, index, turn: -(piece.place.y - top) / extent * 2.1 + next() * 0.5 }));
  order.sort((one, other) => one.turn - other.turn);

  const releases = order.map(({ piece, index }, turn) =>
    ({ piece, index, at: roundParts.whole + (turn / order.length) ** 0.86 * (roundParts.loosening - 6) + next() * 0.3 }));
  const going = new Map((underWay ? goOn(pieces, underWay) : []).map((fall) => [fall.id, fall]));
  for (const release of releases) release.at = going.get(release.piece.id)?.turnAt ?? release.at;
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
  const inside = (x: number, width: number) => limited(x, Math.min(screen.width / 2, width / 2 + 14), Math.max(screen.width / 2, screen.width - width / 2 - 14));
  /** Where over the floor a piece is to come down, if there is room. */
  function aimOf({ kind, width, place, lane }: FallingPiece, next: () => number) {
    const aim = inside(between(place.x, screen.width / 2, 0.12) + (next() + next() + next() - 1.5) * 420, width);
    if (manner !== "people" || kind !== "entry") return aim;
    // Near where it hangs, as far as the heap that it belongs to goes there.
    const [heapStarts, heapIsWide] = heaps[lane ?? lanes];
    return inside((heapStarts + heapIsWide * limited(place.x / screen.width + (next() - 0.5) * 0.3, 0.06, 0.94)) * screen.width, width);
  }
  const area = pieces.reduce((sum, { width, height }) => sum + width * height, 0);
  const packed = area < roomy * screen.width * (screen.height - time.bottom) ? undefined : yield* packTightly(
    releases.map(({ piece }) => ({ piece, rest: going.get(piece.id)?.rest })), { seed, screen, time, aimOf, inside });
  const news: Fall[] = [];
  /** How a piece falls, over those before it. */
  function fallOf({ piece, index, at }: (typeof releases)[number]): Fall {
    const goes = going.get(piece.id);
    if (goes) {
      if (!packed) heap.lay(goes.rest.x, piece.width, piece.height, goes.rest.angle);
      return goes;
    }
    const { width, height, place } = piece;
    // It hangs by its top left corner or its top right one.
    const either = next() < 0.5 ? -1 : 1;
    const side = piece.inPlace ? -1 : either;
    const pinned = { x: side * (width / 2 - 8), y: 8 - height / 2 };
    // Until its middle is straight below the pin: clockwise from the left corner, the other way from the right.
    const straightDown = Math.PI / 2 - Math.atan2(-pinned.y, -pinned.x);
    const swing: Swing = {
      pinned, from: place, down: straightDown,
      // A date of a month is small and swings quicker.
      rate: (piece.kind === "date" && width < 200 ? 4.4 : 2.9) * (0.9 + next() * 0.2),
      damping: 0.85 + next() * 0.3,
    };
    const [pin, reaches] = [place.y + pinned.y, Math.hypot(pinned.x, pinned.y)];
    const hangsAt = pin + reaches;

    const within = (x: number) => inside(x, width);
    const aim = aimOf(piece, next);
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
    const rest = packed?.get(piece) ?? { x, y: heap.lay(x, width, height, angle), angle };
    // At the foot of the screen, or over a high heap, it hangs no lower than it will lie, with its free end on what is
    // under it or past the screen's edge: from straight down it would have to rise as it lets go.
    const slanted = Math.asin(limited((rest.y - pin) / reaches)) - Math.asin(limited(-pinned.y / reaches));
    swing.down = Math.sign(straightDown) * limited(slanted, leastDown, Math.abs(straightDown));

    // Not much longer than another: pieces that let go together, and fall past one place, would flash.
    const hangsFor = 3.5 + next() * 0.3;
    const foldsFor = piece.inPlace ? foldsIn : 0;
    const letGo = swingAt(swing, hangsFor - foldsFor);
    // A long piece with a short way down would whip round as it lands, so it is let down like a leaf.
    const whips = Math.abs(rest.angle - letGo.angle) * width / fallTime(letGo, rest, false).fallsFor > quickestTurn;
    const leaf = manner !== "tumble" || whips;
    const { drifts, fallsFor } = fallTime(letGo, rest, leaf);
    // A whole turn on the way down, where that takes long enough for so long a piece: its ends would else race.
    const turns = next() < 0.16 && !drifts && fallsFor > width / 170;
    const spin = turns ? -side * Math.PI * 2 : 0;
    const late = next();
    const fall: Fall = {
      id: piece.id, kind: piece.kind, index, dayIndex: piece.dayIndex, from: place, to: place, swing, rest, letGo, leaf, drifts, fallsFor, hangsFor, foldsFor, spin, late,
      turnAt: at, releasedAt: at, rocksFrom: next() * Math.PI * 2, bow: inwards(rest.x, next() * 2 - 1), dealtAt: 0,
      // The dates take nearly the same time, so that they come home in their order.
      fliesFor: piece.kind === "date" ? 7.3 + late * 0.2 : 6.4 + late * 1.6,
    };
    news.push(fall);
    return fall;
  }
  const falls: Fall[] = [];
  for (const release of releases) {
    falls.push(fallOf(release));
    yield;
  }
  // Dealt back in date order, each date before what is on it.
  const dealing = [...falls].sort((one, other) => one.dayIndex - other.dayIndex || one.to.y - other.to.y);
  dealing.forEach((fall, turn) => {
    if (news.includes(fall)) fall.dealtAt = dealtFrom + turn / falls.length * (roundParts.dealing - 9.5) + fall.late * 0.3;
  });
  yield;
  yield* spreadOut(falls, news, dealing, pieces, traffic(screen));
  return falls;
}

/** Moves the turns of the new pieces of a round so that no part of the screen has much more in it at a time than others. */
function* spreadOut(falls: readonly Fall[], news: readonly Fall[], dealing: readonly Fall[], pieces: readonly FallingPiece[], { wayOf, add, spread }: ReturnType<typeof traffic>) {
  const isNew = new Set(news);
  const lasts = (fall: Fall) => fall.hangsFor + fall.fallsFor;
  // The last ones are home before the round is over.
  const lastDealt = dealtFrom + roundParts.dealing - 9.2;
  const dates = dealing.filter(({ kind }) => kind === "date");
  const releases: { fall: Fall; begins: Begins }[] = [];
  for (const [place, fall] of falls.entries()) {
    // It lands after those that it lies on, and before those that lie on it.
    const touching = falls.map((other, at) => ({ other, below: at < place }))
      .filter(({ other }) => other !== fall && Math.abs(other.rest.x - fall.rest.x) < (pieces[other.index].width + pieces[fall.index].width) / 2);
    const begins: Begins = {
      way: wayOf(pieces[fall.index], fall.releasedAt, stillFrom(fall) - fall.releasedAt, (time) => poseAt({ ...fall, dealtAt: Infinity }, time)),
      at: () => fall.releasedAt, begin: (at) => { fall.releasedAt = at; },
      bounds: () => {
        const landed = (is: boolean) => touching.filter(({ below }) => below === is).map(({ other }) => other.releasedAt + lasts(other) - lasts(fall));
        return [Math.max(roundParts.whole, ...landed(true)), Math.min(heapFrom - 5.7, ...landed(false))];
      },
    };
    releases.push({ fall, begins });
    yield;
  }
  const returns: typeof releases = [];
  for (const fall of dealing) {
    const date = dates.findIndex(({ dayIndex }) => dayIndex === fall.dayIndex);
    const own = dealing.filter(({ dayIndex, kind }) => dayIndex === fall.dayIndex && kind !== "date");
    const [dateBefore, dateAfter] = [dates[date - 1], dates[date + 1]];
    /** When it would have to be dealt to come home together with another. */
    const homeWith = (other: Fall) => other.dealtAt + other.fliesFor - fall.fliesFor;
    const begins: Begins = {
      way: wayOf(pieces[fall.index], fall.dealtAt, fall.fliesFor, (time) => poseAt(fall, time)),
      at: () => fall.dealtAt, begin: (at) => { fall.dealtAt = at; },
      bounds: () => fall.kind === "date"
        ? [Math.max(dealtFrom, dateBefore ? homeWith(dateBefore) : 0), Math.min(lastDealt, dateAfter ? homeWith(dateAfter) : Infinity, ...own.map(({ dealtAt }) => dealtAt))]
        : [Math.max(dealtFrom, dates[date]?.dealtAt ?? 0), lastDealt],
    };
    returns.push({ fall, begins });
    yield;
  }
  for (const { begins } of [...releases, ...returns]) add(begins.way, begins.at());
  yield;
  for (const all of [releases, returns]) yield* spread(all.filter(({ fall }) => isNew.has(fall)).map(({ begins }) => begins));
}

/** When a piece lies still in the heap, until it is dealt back. */
export function stillFrom({ releasedAt, hangsFor, fallsFor }: Fall) {
  return releasedAt + hangsFor + fallsFor + settlesIn;
}

/** Where a piece is at a time of its round. Before the round, which the opening is, it stands. */
export function poseAt(fall: Fall, time: number): Pose {
  const { from, to, swing, rest, letGo, foldsFor } = fall;
  if (time < fall.releasedAt) return { ...from, angle: 0, state: "standing", loose: 0 };
  const hanging = time - fall.releasedAt;
  if (hanging < fall.hangsFor) {
    if (hanging < foldsFor) return { ...from, angle: 0, state: "hanging", loose: eased(hanging / foldsFor) / 2 };
    const { x, y, angle } = swingAt(swing, hanging - foldsFor);
    const loose = eased((hanging - foldsFor) / 0.8);
    return { x, y, angle, state: "hanging", loose: foldsFor > 0 ? 0.5 + loose / 2 : loose };
  }
  const falling = hanging - fall.hangsFor;
  // Either fall begins with the speed and the turning that the swing left it.
  if (falling < fall.fallsFor) return { ...(fall.drifts ? drifting : tumbling)(fall, falling), state: "falling", loose: 1 };
  const landed = falling - fall.fallsFor;
  if (time < fall.dealtAt) {
    if (landed >= settlesIn) return { ...rest, state: "lying", loose: 1 };
    // A small hop, and it rocks to rest.
    const fade = Math.exp(-landed * 4.2) * (1 - landed / settlesIn);
    const hop = fall.drifts ? 0 : Math.abs(Math.sin(landed * 7.5)) * 9;
    const rock = Math.sin(landed * 11) * (fall.drifts ? 0.03 : 0.075);
    return { x: rest.x, y: rest.y - hop * fade, angle: rest.angle + rock * fade, state: "falling", loose: 1 };
  }
  const unfolding = time - fall.dealtAt - (fall.fliesFor - foldsFor);
  if (unfolding >= foldsFor) return { ...to, angle: 0, state: "home", loose: 0 };
  if (unfolding >= 0) return { ...to, angle: 0, state: "flying", loose: 0.5 - eased(unfolding / foldsFor) / 2 };
  const share = limited((time - fall.dealtAt) / (fall.fliesFor - foldsFor));
  const along = steady(share);
  const arc = Math.sin(along * Math.PI);
  return {
    x: between(rest.x, to.x, along) + fall.bow * 140 * arc,
    y: between(rest.y, to.y, along) - (40 + fall.late * 60) * arc,
    angle: rest.angle * (1 - along) + Math.sin(along * Math.PI * 2) * 0.3 * fall.bow,
    state: "flying", loose: 1 - eased((share - 0.8) / 0.2) / (foldsFor > 0 ? 2 : 1),
  };
}

function tumbling({ rest, letGo, fallsFor, spin }: Fall, time: number) {
  const share = time / fallsFor;
  const along = share * share * (3 - 2 * share);
  // Carries the first speed, and has spent it on landing.
  const carried = time * (1 - share) ** 2;
  return {
    x: between(letGo.x, rest.x, along) + letGo.speed.x * carried,
    y: letGo.y + (rest.y - letGo.y) * fallen(letGo.speed.y, time) / fallen(letGo.speed.y, fallsFor),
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
    x: between(letGo.x, rest.x, along) + letGo.speed.x * carried + Math.sin(rocking) * 50 * free,
    y: letGo.y + (rest.y - letGo.y) * sunk(time) / sunk(fallsFor) + letGo.speed.y * carried - Math.cos(rocking * 2) * 9 * free,
    angle: between(letGo.angle, rest.angle, along) + letGo.turning * carried + Math.cos(rocking) * 0.3 * free,
  };
}
