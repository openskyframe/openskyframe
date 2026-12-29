// How the pieces of "Falling pieces" move, by calculation alone: what a long piece does before it swings and once it is
// home, and how fast the ends of any piece go. What a screen shows of it is for falling-pieces.test.ts and falling-views.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Fall, type FallingPiece, planRound, poseAt, type Pose, roundLasts, sizeAt } from "../src/browser/falling-motion.ts";

const screen = { width: 1920, height: 1080 };
/** Where the large time stands on it, over the middle. */
const time = { left: 600, right: 1320, date: 400, bottom: 480 };
const rounds = Array.from({ length: 24 }, (_, round) => round);
type Shape = Pick<FallingPiece, "kind" | "width" | "height" | "inPlace">;

/** Twenty pieces of one shape, in five rows over the upper two thirds of a wall display, and how they fall in a round, or go on in one that is under way. */
function fallsOf(shape: Shape, round: number, underWay?: { falls: Fall[]; time: number }) {
  const pieces = Array.from({ length: 20 }, (_, at): FallingPiece => {
    const from = { x: 300 + at % 4 * 430, y: 120 + Math.floor(at / 4) * 150 };
    return { id: `${shape.kind} ${shape.inPlace?.width} ${at}`, dayIndex: at, ...shape, place: from, lane: at % 3 };
  });
  const work = planRound(pieces, { round, lanes: 3, screen, time, underWay });
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value.map((fall) => ({ fall, piece: pieces[fall.index] }));
}
/** The poses of a piece through a round, this many times a second. */
const posesOf = (fall: Fall, perSecond: number) => Array.from({ length: roundLasts * perSecond }, (_, at) => poseAt(fall, at / perSecond));
/** Where the point is that a piece hangs by at its upper left corner. */
const cornerOf = ({ x, y, angle }: Pose, { width, height }: Shape) => {
  const [across, down] = [8 - width / 2, 8 - height / 2];
  return { x: x + across * Math.cos(angle) - down * Math.sin(angle), y: y + across * Math.sin(angle) + down * Math.cos(angle) };
};

const bar: Shape = { kind: "entry", width: 380, height: 60, inPlace: { width: 1300, height: 60 } };
/** Fails where a piece is larger than a loose one and not still in a place of its own. Gives how wide it was meanwhile. */
function widthsInPlace({ fall, piece }: ReturnType<typeof fallsOf>[number]) {
  return posesOf(fall, 60).flatMap((pose) => {
    const { width } = sizeAt(piece, pose.loose);
    if (width - piece.width < 0.5) return [];
    assert.deepEqual([pose.x, pose.y, pose.angle], [piece.place.x, piece.place.y, 0], `${width} px wide`);
    return [width];
  });
}

test("a long piece lies still in its place while it folds and while it unfolds: none that is larger than a loose one ever swings", () => {
  for (const round of rounds) for (const { fall, piece } of fallsOf(bar, round)) {
    const sizes = widthsInPlace({ fall, piece });
    // It folds and unfolds in steps, with no jolt.
    for (let at = 1; at < sizes.length; at++) assert.ok(Math.abs(sizes[at] - sizes[at - 1]) < 50, `${sizes[at - 1]} to ${sizes[at]} px`);
    assert.ok(new Set(sizes).size > 60);
  }
});

test("a long piece that takes the path of a short one in the middle of a round, or a short one that of a long one, folds or does not as is its own way", () => {
  const short: Shape = { kind: "entry", width: 380, height: 60 };
  let takenOver = 0;
  for (const round of [0, 1, 3]) for (const time of [6, 15, 25, 60]) {
    const under = (shape: Shape) => ({ falls: fallsOf(shape, round).map(({ fall }) => fall), time });
    const [longer, shorter] = [fallsOf(bar, round, under(short)), fallsOf(short, round, under(bar))];
    for (const each of longer) assert.ok(widthsInPlace(each).length > 60);
    for (const { fall } of shorter) assert.notEqual(poseAt(fall, fall.releasedAt + 0.4).angle, 0);
    // It falls from where its own swing lets it go, also where it was loose before it took the path over.
    takenOver += [...longer, ...shorter].filter(({ fall }) => fall.releasedAt <= time).length;
    for (const { fall } of [...longer, ...shorter]) {
      const [before, after] = [-0.0001, 0.0001].map((aside) => poseAt(fall, fall.releasedAt + fall.hangsFor + aside));
      const jumps = Math.hypot(after.x - before.x, after.y - before.y);
      assert.ok(jumps < 0.5 && Math.abs(after.angle - before.angle) < 0.01, `it jumps ${jumps} px as it lets go, in round ${round} at ${time}`);
    }
  }
  assert.ok(takenOver > 100, `${takenOver} pieces were loose`);
});

test("a long piece hangs by its upper left corner, to which it folded", () => {
  for (const round of rounds) for (const { fall, piece } of fallsOf(bar, round)) {
    const own = cornerOf({ ...piece.place, angle: 0, state: "standing", loose: 0 }, piece);
    const hanging = posesOf(fall, 15).filter(({ state }) => state === "hanging");
    assert.ok(hanging.length > 40);
    for (const pose of hanging) {
      const { x, y } = cornerOf(pose, piece);
      assert.ok(Math.hypot(x - own.x, y - own.y) < 0.01, `${JSON.stringify({ x, y })}, not ${JSON.stringify(own)} in round ${round}`);
    }
  }
});

test("a long piece makes no whole turn on its way down unless it has the time for it, and a short one does", () => {
  /** By how much each piece turns from where it lets go to where it lands, and how fast its ends go about each other for that, in px a second. */
  const turnsOf = (shape: Shape) => rounds.flatMap((round) => fallsOf(shape, round).map(({ fall, piece }) => {
    const [letsGo, lands] = [fall.releasedAt + fall.hangsFor, fall.releasedAt + fall.hangsFor + fall.fallsFor - 0.001];
    const turned = Math.abs(poseAt(fall, lands).angle - poseAt(fall, letsGo).angle);
    return { turned, speed: turned * piece.width / fall.fallsFor };
  }));
  const [short, long] = [turnsOf({ kind: "entry", width: 200, height: 60 }), turnsOf({ kind: "entry", width: 420, height: 60 })];
  assert.ok(short.some(({ turned }) => turned > 4), "no short piece turns");
  for (const { turned, speed } of long) assert.ok(turned < 4 || speed < 1300, `${speed} px a second`);
});

test("a wide date swings as slowly as an entry as wide, and a month's small one quicker", () => {
  /** When a piece first hangs straight down, after it has come loose. */
  const downAfter = (shape: Shape) => rounds.flatMap((round) => fallsOf(shape, round).map(({ fall }) => {
    const straight = Math.PI / 2 - Math.atan2(shape.height / 2 - 8, shape.width / 2 - 8);
    for (let time = 0; time < fall.hangsFor; time += 1 / 200) if (Math.abs(poseAt(fall, fall.releasedAt + time).angle) >= straight) return time;
    return assert.fail("it never hangs straight down");
  }));
  const [entry, wide, small] = [{ kind: "entry", width: 340, height: 40 }, { kind: "date", width: 340, height: 40 }, { kind: "date", width: 48, height: 48 }].map((shape) => downAfter(shape as Shape));
  const least = Math.min(...entry);
  assert.ok(Math.min(...wide) > least * 0.95, `${Math.min(...wide)} and ${least}`);
  assert.ok(Math.max(...small) < least, `${Math.max(...small)} and ${least}`);
});

test("a piece at the foot of the screen dangles down from its corner, no lower than it will lie, and does not rise as it lets go", () => {
  for (const [name, shape] of Object.entries<Shape>({ bar, wide: { kind: "entry", width: 420, height: 116 }, line: { kind: "entry", width: 208, height: 48 }, date: { kind: "date", width: 48, height: 48 } })) {
    for (const round of rounds) {
      // Alone, so that it has the floor under it and no others to lie on.
      const work = planRound([{ id: "1", dayIndex: 0, ...shape, place: { x: 260 + round % 4 * 460, y: 965 - shape.height / 2 }, lane: 0 }], { round, lanes: 3, screen, time });
      let step = work.next();
      while (!step.done) step = work.next();
      const [fall] = step.value;
      const letsGo = fall.releasedAt + fall.hangsFor;
      const { angle } = poseAt(fall, letsGo - 0.001);
      // Its free end is lower than the corner by which it hangs.
      const free = Math.sin(Math.abs(angle)) * (shape.width - 16);
      assert.ok(Math.abs(angle) <= Math.PI / 2 + 0.3 && free > Math.min(60, shape.width / 3), `${name} hangs at an angle of ${angle} in round ${round}`);
      let lowest = -Infinity;
      for (let time = letsGo; time < letsGo + fall.fallsFor + 2; time += 1 / 30) {
        const { y } = poseAt(fall, time);
        lowest = Math.max(lowest, y);
        // A leaf sways up and down by 9 px on its way.
        assert.ok(y > lowest - 24, `${name} rises by ${lowest - y} px in round ${round}`);
      }
      assert.ok(fall.rest.y > poseAt(fall, letsGo).y - 12, `${name} comes to lie above where it let go in round ${round}`);
      assert.ok(fall.rest.y < screen.height, `${name} lies out of sight in round ${round}`);
    }
  }
});
