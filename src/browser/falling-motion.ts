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
const gravity = 620;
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
  /** On its way to where the changed calendar has it. */
  glides?: boolean;
};

/** How long a piece takes to where a changed calendar has it. */
const glideLasts = 3;

/** How far a piece that began to glide `after` seconds ago has come. */
export function glided(after: number) {
  return eased(after / glideLasts);
}

/** From `at` on, a piece comes from where it `was`, or without that from above the screen. */
type Glide = { at: number; was?(time: number): Pose };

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

/** When the first piece comes loose last of all, and for how long others may follow it and still lie still in time. */
const lastRelease = { from: roundParts.whole + roundParts.loosening - 8.3, lasts: 4 };

/** How long a piece falls, from how it hangs when it lets go to where it comes to lie. */
function fallTime(letGo: ReturnType<typeof swingAt>, rest: Spot, leaf: boolean) {
  const drop = rest.y - letGo.y;
  // A leaf rocks down slowly, and on any screen lands before the pieces are dealt back. What has no way down, on a
  // heap as high as the month, is carried like one.
  const drifts = leaf || drop < 1;
  return { drifts, fallsFor: drifts ? Math.min(14, 2.6 + Math.abs(drop) / 190) : (Math.sqrt(letGo.speed.y ** 2 + 2 * gravity * drop) - letGo.speed.y) / gravity };
}

/** What a piece does in one round. */
export type Fall = {
  id: string; index: number; dayIndex: number; from: Spot; to: Spot; swing: Swing; rest: Spot & { angle: number }; letGo: ReturnType<typeof swingAt>;
  leaf: boolean; drifts: boolean; fallsFor: number; hangsFor: number; spin: number; late: number; releasedAt: number; rocksFrom: number; bow: number;
  dealtAt: number; fliesFor: number; glide?: Glide;
};

/** A piece that stays in a changed calendar goes on as it was planned. Only its place in the month can be another. */
function keptFall(old: Fall, { from, to }: FallingPiece, index: number, time: number): Fall {
  const kept = { ...old, index, to, glide: undefined };
  if (time < old.releasedAt) {
    kept.from = from;
    kept.swing = { ...old.swing, from };
    kept.letGo = swingAt(kept.swing, old.hangsFor);
    Object.assign(kept, fallTime(kept.letGo, old.rest, old.leaf));
  }
  // A glide that is over is let go of, so that a calendar that changes for days leaves nothing behind.
  const was = old.glide && time < old.glide.at + glideLasts ? old : { ...old, glide: undefined };
  const [before, now] = [poseAt(was, time), poseAt(kept, time)];
  return Math.hypot(before.x - now.x, before.y - now.y) < 0.01 ? kept : { ...kept, glide: { at: time, was: (then) => poseAt(was, then) } };
}

/** Has the pieces that still glide as a round ends go on doing so in the next. */
export function carryGlides(falls: readonly Fall[], ended: readonly Fall[]) {
  const gliding = new Map(ended.filter(({ glide }) => glide && glide.at + glideLasts > roundLasts).map((fall) => [fall.id, fall]));
  return falls.map((fall): Fall => {
    const old = gliding.get(fall.id);
    return old ? { ...fall, glide: { at: 0, was: (time) => poseAt(old, time + roundLasts) } } : fall;
  });
}

/**
 * Works out a round. The pieces are given back in the order in which they come loose, each with its `index` in what was
 * given. In a round that is under way, a piece that was in it goes on as planned. One that is new comes from above to
 * where it would be, and comes loose after all others, since it lies on them.
 */
export function planRound(pieces: readonly FallingPiece[], { round, lanes, screen, underWay }: {
  round: number;
  /** How many profiles there are, each with a heap of its own when the round sorts them. */
  lanes: number;
  screen: { width: number; height: number };
  underWay?: { falls: readonly Fall[]; time: number };
}): Fall[] {
  const next = seeded(round * 101 + 17);
  const manner = manners[round % manners.length];
  const heap = growingHeap(screen);
  const top = Math.min(...pieces.map(({ from }) => from.y));
  const extent = Math.max(1, Math.max(...pieces.map(({ from }) => from.y)) - top);
  // The last weeks come loose first, as they have the least below them; near neighbours in no set order.
  const order = pieces.map((piece, index) => ({ piece, index, turn: -(piece.from.y - top) / extent * 2.1 + next() * 0.5 }));
  order.sort((one, other) => one.turn - other.turn);

  const planned = new Map(underWay?.falls.map((fall) => [fall.id, fall]));
  const at = new Map(pieces.map((piece, index) => [piece.id, { piece, index }]));
  const kept = (underWay?.falls ?? []).flatMap((old) => {
    const now = at.get(old.id);
    if (!now) return [];
    heap.lay(old.rest.x, now.piece.width, now.piece.height, old.rest.angle);
    return [keptFall(old, now.piece, now.index, underWay?.time ?? 0)];
  });
  const added = order.filter(({ piece }) => !planned.has(piece.id)).map(({ piece, index }, turn, all): Fall => {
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
      const lane = piece.lane ?? lanes;
      aim = within((lane + 0.5) / (lanes + 1) * screen.width + (next() - 0.5) * 210);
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

    const hangsFor = 3.1 + next() * 1.1;
    const letGo = swingAt(swing, hangsFor);
    const leaf = manner !== "tumble";
    const { drifts, fallsFor } = fallTime(letGo, rest, leaf);
    const spin = next() < 0.16 && !drifts ? -side * Math.PI * 2 : 0;
    const late = next();
    return {
      id: piece.id, index, dayIndex: piece.dayIndex, from, to, swing, rest, letGo, leaf, drifts, fallsFor, hangsFor, spin, late,
      releasedAt: kept.length > 0 ? lastRelease.from + (turn + next()) / all.length * lastRelease.lasts
        : roundParts.whole + (turn / all.length) ** 0.86 * (roundParts.loosening - 9) + next() * 0.7,
      rocksFrom: next() * Math.PI * 2, bow: next() * 2 - 1, dealtAt: 0, fliesFor: 4.4 + late * 1.6,
      glide: underWay && { at: underWay.time },
    };
  });
  const falls = [...kept, ...added];
  const isNew = new Set(added);
  // Dealt back in date order, each date before what is on it.
  [...falls].sort((one, other) => one.dayIndex - other.dayIndex || one.to.y - other.to.y).forEach((fall, turn) => {
    if (isNew.has(fall)) fall.dealtAt = dealtFrom + turn / falls.length * (roundParts.dealing - 7.5) + fall.late * 0.3;
  });
  return falls;
}

/** When a piece lies still in the heap, until it is dealt back. */
export function stillFrom({ releasedAt, hangsFor, fallsFor }: Fall) {
  return releasedAt + hangsFor + fallsFor + settlesIn;
}

/** Where a piece is at a time of its round. Before the round, which the opening is, it stands. */
export function poseAt(fall: Fall, time: number): Pose {
  const pose = plannedPose(fall, time);
  const { glide } = fall;
  if (!glide || time >= glide.at + glideLasts) return pose;
  const { x, y, angle } = glide.was?.(time) ?? { x: pose.x, y: -200, angle: 0 };
  const share = glided(time - glide.at);
  return { ...pose, x: between(x, pose.x, share), y: between(y, pose.y, share), angle: between(angle, pose.angle, share), glides: true };
}

function plannedPose(fall: Fall, time: number): Pose {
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
