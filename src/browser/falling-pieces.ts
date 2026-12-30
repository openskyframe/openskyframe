// "Falling pieces", the screensaver that comes with OpenSkyframe: the calendar view comes loose. Its dates and entries dangle
// by a corner, let go, and heap up along the bottom of the screen with the time large in sight. Then the
// view is dealt out again in date order. The calendar has the size and the place that it has on the page, all the while,
// and what is in sight there is all that falls. A piece is in the air, in the heap or in its own place, which is on its
// date and, in the week and the day, at its hour. What is called the month here is the view, whichever it is.
// When the calendar or the theme changes, the picture goes on, and what is new comes over it from the top down.
// Browser source (ADR-0013). Written to the contract of screensaver.ts: it draws what a moment looks like from the
// moment and the calendars it was given, on the canvas it is given, and knows no page, no clock and no timer.
import { brushOf, looseSize, pictureCanvas, writeLine } from "./calendar-painting.ts";
import type { Piece } from "./calendar-painting.ts";
import { dealtFrom, eased, heapFrom, limited, planRound, poseAt, roundLasts, roundParts, seeded, sizeAt, stillFrom } from "./falling-motion.ts";
import type { Fall, Pose, Spot } from "./falling-motion.ts";
import { bin, cells, edgesOf, flashesOf, momentIn, mostInASecond, mostInOtherViews, paceWithin, secondIn } from "./falling-pace.ts";
import type { Edges, GivesWay } from "./falling-pace.ts";
import { paintWash } from "./glass-painting.ts";
import { paintedMonth } from "./month-painting.ts";
import { headingEnds, paintedView } from "./view-painting.ts";
import type { CalendarData, CalendarEntry, CalendarPlace, PaintedCanvas, RunningScreensaver, Screensaver, ScreensaverNow, ScreensaverStart, ScreensaverTheme, ScreenSize } from "./screensaver.ts";

/** The seconds before the first round, in which nothing moves: the entries take on the colours of whom they are for, and the time comes beside the calendar's name. */
export const openingLasts = 12;
/** The page gives way to the picture, which at first is the calendar where the page has it. Another picture gives way at once. */
const arrivesIn = 0.9;

/**
 * A changed calendar and another theme come across the screen from its top to its bottom: how many seconds the front of
 * the change takes for that, and how many a place that it has reached takes to change.
 *
 * WCAG 2.3.1 counts what gets lighter and darker in a second in a part of the screen, a part being a third as high as
 * it, and a flash takes a quarter of a part doing both. Nothing but the front changes a place, once and one way, so in
 * a second it changes 3 / 48 of a part, which is a quarter of a flash. That is added to what the falling pieces make.
 */
const frontTakes = 48;
const placeTakes = 6;
export const changeLasts = frontTakes + placeTakes;
/** How many seconds a change is worked out in, a little with each frame, before it begins. */
export const changePrepares = 2;
/** The front is made of strips this high, in px, each with its own share of the two pictures. */
const strip = 2;
/** Room at both ends of the month's name and the time, in px of the page, for the shadow of their capsules. */
const titleRoom = 16;
/** How much of the light of a dark ground goes in the opening. */
const deepens = 0.34;

/** A part of the picture: the opening, which is the one before round 0, or a round. */
type Part = {
  round: number;
  falls: Fall[];
  /** What its pieces flash, and with that when each of its moments is (falling-pace.ts), in seconds from its start. */
  counts: Float32Array;
  seconds: Float64Array;
};

/** The size of a piece on the screen once it is loose, and in its place where that is another. */
function sizesOf(piece: Piece) {
  const { width, height } = looseSize(piece);
  const same = Math.abs(width - piece.width) < 1 && Math.abs(height - piece.height) < 1;
  return { width, height, ...!same && { inPlace: { width: piece.width, height: piece.height } } };
}

/** Work that is done a little at a time, or all that is left of it at once. */
function inSteps<Result>(work: Generator<void, Result>) {
  let result: IteratorResult<void, Result> | undefined;
  const go = (steps: number) => { for (let step = 0; step < steps && !result?.done; step++) result = work.next(); };
  return {
    go,
    finish(): Result {
      go(Infinity);
      if (!result?.done) throw new Error("The work is not done");
      return result.value;
    },
  };
}

export const fallingPieces = { start: startFallingPieces } satisfies Screensaver;

function startFallingPieces({ canvas, size, data, now, theme, replaces }: ScreensaverStart) {
  let brush = brushOf(canvas);
  /** The entries that are gone from the calendar and wait, as empty cards, for the change that takes them away. */
  let wordless: ReadonlySet<string> = new Set();
  let groundsPainted: { of: string; onPage: PaintedCanvas; deep: PaintedCanvas }[] = [];
  let scene = setScene();
  let bigClock = paintBigClock();
  /** The moment of the picture that is on screen, and the second since the start at which it was drawn. */
  let shown = 0;
  let shownAt = 0;
  let part = theOpening();
  /** The second at which each part so far began, the opening first. */
  const began = [0];
  /** The round after this one, which is worked out while this one goes on. */
  let ahead: ReturnType<typeof inSteps<Part>> | undefined;
  /** The calendar and the theme that are to come next, always the last ones told, and whether anything is to change. */
  let latest = { data, theme };
  let waits = false;
  /**
   * The picture that gives way to this one. Both are drawn, at the same moment, and what has not changed is the same in
   * both. So a change is a change of places from one picture to the other and of nothing else.
   */
  let before: Picture & { veil: ReturnType<typeof pictureCanvas>; at: number } | undefined;
  /** The picture that takes the place of this one next, at a second that is already known, and what is still to be worked out of it. */
  let coming: Picture & { at: number; planning: ReturnType<typeof inSteps<Part>> } | undefined;
  type Picture = { data: CalendarData; theme: ScreensaverTheme; wordless: typeof wordless; scene: typeof scene; bigClock: typeof bigClock; part: Part };

  /** Everything painted once for a size, a calendar and a theme. The time is not among it. */
  function setScene() {
    const { width, height, pixelRatio } = size;
    const { calendar, title, rem } = data.place;
    // What is in sight on the page, from the calendar's top: under the heading, where the page is scrolled, and over the calendar's end.
    const inSight = { top: Math.max(0, headingEnds(data.place) - calendar.y), bottom: Math.min(calendar.bottom, height) - calendar.y };
    const month = (data.view === "month" ? paintedMonth : paintedView)(data, theme, wordless, inSight);
    // On whole px of the screen, so that its lines and its words are as sharp as the page's.
    const whole = (length: number) => Math.round(length * pixelRatio) / pixelRatio;
    return {
      month,
      /** Where the painting stands on the screen, and the row of its name, both where the page has them. */
      home: { x: whole(calendar.x), y: whole(calendar.y + month.below - month.titleRow) },
      titleAt: { x: whole(title.x - 33), y: whole(title.y - 0.65 * rem) },
      // The calendar with all that is on it, as the page has it and in the colours of the picture, which the opening alone needs and paints.
      opening: {} as { plain?: PaintedCanvas; coloured?: PaintedCanvas },
      ground: groundOf(theme),
      grid: month.canvas(pixelRatio, { grid: true }),
      pieces: month.canvas(pixelRatio, { grid: false, pieces: "coloured" }),
      name: paintTitle(month, "name"),
      time: paintTitle(month, "time"),
      loose: new Map<Piece, ReturnType<typeof month.loosePiece>>(),
      edges: new Map<Piece, Edges>(),
      inPlace: piecesInPlace(month.width, month.height),
      heap: { ...pictureCanvas(width, height, pixelRatio), holds: [] as Fall[] },
    };
  }

  /**
   * The ground of the whole screen, painted once for a theme and a size: as the page has it, and as it is once the opening
   * is over, which in the dark theme is darker, so that the pieces stand out from it. Each frame only copies one of them.
   */
  function groundOf(theme: ScreensaverTheme) {
    const of = JSON.stringify([theme, size]);
    const known = groundsPainted.find((ground) => ground.of === of);
    if (known) return known;
    const onPage = pictureCanvas(size.width, size.height, size.pixelRatio);
    paintWash(onPage.brush, size, theme);
    const deep = theme.name === "dark" ? pictureCanvas(size.width, size.height, size.pixelRatio) : undefined;
    if (deep) {
      paintWash(deep.brush, size, theme);
      deep.brush.globalAlpha = deepens;
      deep.brush.fillStyle = "#000000";
      deep.brush.fillRect(0, 0, size.width, size.height);
    }
    const painted = { of, onPage: onPage.canvas, deep: deep?.canvas ?? onPage.canvas };
    // Two at most are ever in use: that of a theme, and that of the one that gives way to it.
    groundsPainted = [painted, ...groundsPainted.slice(0, 1)];
    return painted;
  }

  function paintTitle(month: ReturnType<typeof paintedMonth | typeof paintedView>, part: "name" | "time") {
    const title = pictureCanvas(month.width + 2 * titleRoom, month.titleRow, size.pixelRatio);
    title.brush.translate(titleRoom, 0);
    month.drawTitle(title.brush, now, part);
    return title.canvas;
  }

  /** The time and the date, large, as one picture that only a new minute paints again. Both stand on the wash itself, where the secondary text colour would be too faint. */
  function paintBigClock() {
    const { width, height, pixelRatio } = size;
    // On a narrow screen the time still fits the width.
    const unit = Math.min(height, width * 0.9);
    const clock = pictureCanvas(width, unit * 0.27, pixelRatio);
    clock.brush.letterSpacing = `${-unit * 0.004}px`;
    writeLine(clock.brush, now.time, width / 2, unit * 0.165, { size: Math.round(unit * 0.17), weight: 700, colour: theme.colours.text, align: "center" });
    clock.brush.letterSpacing = "0px";
    writeLine(clock.brush, now.date, width / 2, unit * 0.235, { size: Math.round(unit * 0.036), weight: 600, colour: theme.colours.text, align: "center" });
    return { canvas: clock.canvas, unit, top: height * 0.36 - unit * 0.165, width, height: unit * 0.27 };
  }

  /**
   * A layer of the month that holds some of its pieces, each in its place: those that still stand, and those already
   * dealt back. It is painted anew as a piece leaves it and added to as one comes, so that a frame draws one picture.
   */
  function piecesInPlace(width: number, height: number) {
    const density = size.pixelRatio;
    const layer = pictureCanvas(width, height, density);
    let held: ReadonlySet<Piece> = new Set();
    layer.brush.setTransform(1, 0, 0, 1, 0, 0);
    return {
      canvas: layer.canvas,
      hold(wanted: ReadonlySet<Piece>) {
        const leaves = [...held].some((piece) => !wanted.has(piece));
        if (leaves) layer.brush.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
        for (const piece of wanted) {
          if (!leaves && held.has(piece)) continue;
          // Whole px of the canvas, so that a piece is copied and not drawn anew.
          const [x, y] = [Math.floor(piece.x * density), Math.floor(piece.y * density)];
          const across = Math.ceil((piece.x + piece.width) * density) - x;
          const down = Math.ceil((piece.y + piece.height) * density) - y;
          layer.brush.clearRect(x, y, across, down);
          layer.brush.drawImage(scene.pieces, x, y, across, down, x, y, across, down);
        }
        held = wanted;
      },
    };
  }

  /** What a piece can pass: the lightest and the darkest there is. */
  function grounds() {
    return [theme.colours.surface, theme.colours.text].map((colour) => {
      const { canvas, brush } = pictureCanvas(1, 1, 1, { willReadFrequently: true });
      brush.fillStyle = colour;
      brush.fillRect(0, 0, 1, 1);
      const [red = 0, green = 0, blue = 0] = brush.getImageData(0, 0, canvas.width, canvas.height).data;
      return [red, green, blue] as const;
    });
  }

  /** The opening. Nothing moves in it, so it has nothing to be slowed down for. */
  function theOpening(): Part {
    const bins = Math.ceil(openingLasts / bin);
    return { round: -1, falls: [], counts: new Float32Array(bins * cells ** 2), seconds: Float64Array.from({ length: bins + 1 }, (_, at) => at * bin) };
  }

  /**
   * Works out a part of the picture a little at a time. With one under way it goes on from a bin of that, on the same paths
   * and no faster, and takes its place as the front of a change goes.
   */
  function* planPart(round: number, underWay?: { part: Part; from: number }): Generator<void, Part> {
    if (round < 0) return theOpening();
    const { month, home, edges } = scene;
    const givesWay: GivesWay | undefined = underWay && {
      ...underWay.part, from: underWay.from,
      shares: (row, after) => [1 - limited((after - placeTakes) * cells / frontTakes - row), limited(after * cells / frontTakes - row)],
    };
    const passed = grounds();
    for (const piece of month.pieces) {
      if (edges.has(piece)) continue;
      edges.set(piece, edgesOf(month.pixels(piece, size.pixelRatio), passed, size.pixelRatio));
      // Looking at a painted piece takes as long as so many of the other steps.
      for (let step = 0; step < 8; step++) yield;
    }
    // Of a piece that is smaller once loose, what is left of it has the same upper left corner.
    const middle = (piece: Piece): Spot => {
      const { width, height } = looseSize(piece);
      return { x: home.x + piece.x + width / 2, y: home.y + piece.y + height / 2 };
    };
    const falling = month.pieces.map((piece) => {
      const lane = data.profiles.findIndex(({ id }) => id === piece.profile);
      return {
        id: piece.id, kind: piece.kind, dayIndex: piece.dayIndex, ...sizesOf(piece),
        place: middle(piece), lane: lane < 0 ? undefined : lane,
      };
    });
    const falls = yield* planRound(falling, {
      round, lanes: data.profiles.length, screen: size, time: timePlace(round), underWay: underWay && { falls: underWay.part.falls, time: underWay.from * bin },
    });
    const counts = yield* flashesOf(falls, falling, month.pieces.map((piece) => edges.get(piece) ?? { along: 0, across: 0 }), size);
    // The more a month holds, the longer it stands whole, and lies in its heap.
    const least = limited(1.2 + data.days.reduce((sum, { events }) => sum + events.length, 0) / 14, 1.2, 2.4);
    return { round, falls, counts, seconds: yield* paceWithin(counts, least, givesWay, data.view === "month" ? mostInASecond : mostInOtherViews) };
  }

  const partBegan = () => began[part.round + 1];
  const partEnds = () => partBegan() + part.seconds[part.seconds.length - 1];

  /** Goes on to the part and to the change that a second is in. */
  function goOn() {
    if (shownAt < partBegan()) {
      part = inSteps(planPart(began.findLastIndex((second) => second <= shownAt) - 1)).finish();
      ahead = undefined;
    }
    while (true) {
      if (coming && coming.at <= shownAt) change(coming);
      else if (shownAt >= partEnds()) {
        const ends = partEnds();
        part = (ahead ?? inSteps(planPart(part.round + 1))).finish();
        began[part.round + 1] = ends;
        ahead = before = undefined;
        // Its two pictures are not needed again.
        scene.opening = {};
      } else return;
    }
  }

  /** Works on what comes next, with each frame a little. */
  function workAhead(seconds: number) {
    const all = 22 * scene.month.pieces.length + 200;
    if (coming) {
      const { planning } = coming;
      inPicture(coming, () => planning.go(Math.ceil(all * seconds / changePrepares / 0.8)));
    } else if (!before) {
      ahead ??= inSteps(planPart(part.round + 1));
      ahead.go(Math.ceil(all * seconds / 8));
    }
  }

  /** Does something for another picture, with all that is its own. */
  function inPicture(other: Picture & { veil?: ReturnType<typeof pictureCanvas> }, act: () => void) {
    const own = { data, theme, wordless, scene, bigClock, part, brush };
    ({ data, theme, wordless, scene, bigClock, part } = other);
    brush = other.veil?.brush ?? brush;
    act();
    Object.assign(other, { data, theme, wordless, scene, bigClock, part });
    ({ data, theme, wordless, scene, bigClock, part, brush } = own);
  }

  /** Does the same for this picture and, as one gives way to it, for that one. */
  function inEachPicture(act: () => void) {
    act();
    if (before) inPicture(before, act);
  }

  /**
   * Takes the words off every entry that the calendar has no more, or no more so: its title may be private now. The
   * empty card stays, so that nothing gets lighter or darker in its place, and is not written on again.
   */
  function takeWordsOff(calendar: CalendarData) {
    const written = ({ id, title, time }: CalendarEntry) => JSON.stringify([id, title, time]);
    const stays = new Set(calendar.days.flatMap(({ events }) => events.map(written)));
    inEachPicture(() => {
      const gone = data.days.flatMap(({ events }) => events.filter((entry) => !stays.has(written(entry)) && !wordless.has(entry.id)));
      if (gone.length === 0) return;
      wordless = new Set([...wordless, ...gone.map(({ id }) => id)]);
      scene = setScene();
      ahead = undefined;
    });
  }

  /** Something else is to be shown than what is, or what is has lost words. */
  function toChange() {
    return wordless.size > 0 || JSON.stringify([data, theme]) !== JSON.stringify([latest.data, latest.theme]);
  }

  /**
   * Has the latest calendar and theme come soon. One change at a time, and each over before its part of the picture is:
   * with less left of that than a change takes, it waits for the next.
   */
  function prepareChange() {
    const from = Math.ceil(momentIn(part.seconds, shownAt + changePrepares - partBegan()) / bin);
    const at = partBegan() + part.seconds[from];
    if (!(at + changeLasts < partEnds())) return;
    const { round } = part;
    const underWay = { part, from };
    const next = { ...latest, wordless: new Set<string>(), scene, bigClock, part };
    inPicture(next, () => {
      scene = setScene();
      bigClock = paintBigClock();
    });
    let planning: ReturnType<typeof inSteps<Part>> | undefined;
    inPicture(next, () => { planning = inSteps(planPart(round, underWay)); });
    if (planning) coming = { ...next, at, planning };
  }

  function change(next: NonNullable<typeof coming>) {
    inPicture(next, () => { part = next.planning.finish(); });
    before = { data, theme, wordless, scene, bigClock, part, veil: pictureCanvas(size.width, size.height, size.pixelRatio), at: next.at };
    ({ data, theme, wordless, scene, bigClock, part } = next);
    coming = ahead = undefined;
    // What was told since the change was begun can have taken words away.
    takeWordsOff(latest.data);
    waits = toChange();
  }

  /** Draws the picture before over this one, in strips from the front of the change down. */
  function drawBefore({ veil: { canvas: veil }, at }: NonNullable<typeof before>) {
    const { width, height } = canvas;
    const high = Math.max(1, Math.round(strip * size.pixelRatio));
    brush.setTransform(1, 0, 0, 1, 0, 0);
    for (let top = 0; top < height; top += high) {
      const left = 1 - eased((shownAt - at - (top + high / 2) / height * frontTakes) / placeTakes);
      if (left <= 0) continue;
      const tall = left < 1 ? Math.min(high, height - top) : height - top;
      brush.globalAlpha = left;
      brush.drawImage(veil, 0, top, width, tall, 0, top, width, tall);
      // Below the front all is still as it was.
      if (left === 1) break;
    }
    brush.globalAlpha = 1;
  }

  /** The ground, which in the dark theme sinks a little as the page becomes the picture. */
  function drawGround(seconds: number) {
    const { width, height, pixelRatio } = size;
    const { onPage, deep } = scene.ground;
    const sunk = eased(seconds / (openingLasts + 2));
    brush.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    brush.globalCompositeOperation = "source-over";
    brush.globalAlpha = 1;
    brush.drawImage(sunk < 1 ? onPage : deep, 0, 0, width, height);
    if (sunk === 0 || sunk === 1 || deep === onPage) return;
    brush.globalAlpha = deepens * sunk;
    brush.fillStyle = "#000000";
    brush.fillRect(0, 0, width, height);
    brush.globalAlpha = 1;
  }

  /** Draws a picture of the whole month, or of what is on it, in its place. */
  function drawMonth(picture: PaintedCanvas, share: number) {
    const { x, y } = scene.home;
    brush.globalAlpha = share;
    brush.drawImage(picture, x, y, picture.width / size.pixelRatio, picture.height / size.pixelRatio);
    brush.globalAlpha = 1;
  }

  /** The month's name, which starts where the page has its heading, and the time at the other end of its row. */
  function drawTitle(nameShare: number, timeShare: number) {
    const { x, y } = scene.titleAt;
    for (const [picture, share] of [[scene.name, nameShare], [scene.time, timeShare]] as const) {
      if (share <= 0) continue;
      brush.globalAlpha = share;
      brush.drawImage(picture, x - titleRoom, y, picture.width / size.pixelRatio, picture.height / size.pixelRatio);
    }
    brush.globalAlpha = 1;
  }

  /** The calendar as the page has it, whose entries take on the colours of whom they are for. */
  function drawOpening(seconds: number) {
    const { month, opening } = scene;
    const coloured = eased((seconds - 4) / 7);
    if (coloured < 1) drawMonth(opening.plain ??= month.canvas(size.pixelRatio, { grid: true, pieces: "plain" }), 1);
    if (coloured > 0) drawMonth(opening.coloured ??= month.canvas(size.pixelRatio, { grid: true, pieces: "coloured" }), coloured);
    drawTitle(1, eased((seconds - 3) / 4));
  }

  /** The grid without its pieces, with the month's name and the time over it. */
  function drawGrid(share: number) {
    if (share <= 0) return;
    drawMonth(scene.grid, share);
    drawTitle(share, share);
  }

  function drawInPlace(wanted: ReadonlySet<Piece>) {
    scene.inPlace.hold(wanted);
    if (wanted.size > 0) drawMonth(scene.inPlace.canvas, 1);
  }

  /** Draws a piece where it is: as it is in the month, and over that, by how loose it is, as a piece on its own. One that folds is that only once it has folded. */
  function drawPiece(on: typeof brush, piece: Piece, { x, y, angle, loose }: Pick<Pose, "x" | "y" | "angle" | "loose">) {
    const { month, pieces } = scene;
    const { pixelRatio } = size;
    const sizes = sizesOf(piece);
    const { width, height } = sizes;
    on.save();
    on.translate(x, y);
    on.rotate(angle);
    const onItsOwn = sizes.inPlace ? limited(loose * 2 - 1) : loose;
    // Its corners get rounder as it comes loose, so what it was goes once most of the capsule is there.
    const { globalAlpha } = on;
    on.globalAlpha = globalAlpha * (1 - eased((onItsOwn - 0.5) / 0.5));
    if (onItsOwn < 1) {
      // What there is of it on the page and is not folded away yet.
      const now = sizeAt(sizes, loose);
      const [across, down] = [Math.min(piece.width, now.width), Math.min(piece.height, now.height)];
      on.drawImage(pieces, piece.x * pixelRatio, piece.y * pixelRatio, across * pixelRatio, down * pixelRatio, -width / 2, -height / 2, across, down);
    }
    if (onItsOwn > 0) {
      const sprite = scene.loose.get(piece) ?? month.loosePiece(piece, pixelRatio);
      scene.loose.set(piece, sprite);
      const { canvas: { width: across, height: down }, room } = sprite;
      on.globalAlpha = globalAlpha * onItsOwn;
      on.drawImage(sprite.canvas, -width / 2 - room, -height / 2 - room, across / pixelRatio, down / pixelRatio);
    }
    on.restore();
  }

  /** Draws the pieces that lie still in the heap as one picture, which is painted again only when one of them leaves. */
  function drawHeap(lying: Fall[]) {
    const { heap, month } = scene;
    const grows = heap.holds.every((fall, index) => lying[index] === fall);
    if (!grows) {
      heap.brush.clearRect(0, 0, size.width, size.height);
      heap.holds = [];
    }
    for (const fall of lying.slice(heap.holds.length)) drawPiece(heap.brush, month.pieces[fall.index], { ...fall.rest, loose: 1 });
    heap.holds = lying;
    if (lying.length > 0) brush.drawImage(heap.canvas, 0, 0, heap.canvas.width / size.pixelRatio, heap.canvas.height / size.pixelRatio);
  }

  /** How far from the middle of the screen the large time stands: in another place each round. */
  const clockAside = (round: number) => (0.8 * (0.28 * seeded(round + 90)() - 0.14)) * size.width;

  /** What the heap is to leave in sight: the time, whose digits stand on the first line of its picture, and the date under it. */
  function timePlace(round: number) {
    const { top, unit } = bigClock;
    const middle = size.width / 2 + clockAside(round);
    return { left: middle - unit * 0.36, right: middle + unit * 0.36, date: top + unit * 0.175, bottom: top + unit * 0.245 };
  }

  function drawBigClock(round: number, time: number) {
    const share = eased((time - heapFrom + 3) / 5) * eased((dealtFrom - 0.5 - time) / 5);
    if (share <= 0) return;
    // Rising a little while it shows.
    brush.globalAlpha = share * 0.92;
    brush.drawImage(bigClock.canvas, clockAside(round), bigClock.top - (time - heapFrom) * 0.8, bigClock.canvas.width / size.pixelRatio, bigClock.canvas.height / size.pixelRatio);
    brush.globalAlpha = 1;
  }

  function drawRound(round: number, time: number) {
    const { month } = scene;
    const { falls } = part;
    // The empty month fades, and is there again before the first date returns.
    if (time < dealtFrom - 6) drawGrid(1 - eased((time - roundParts.whole - 12) / 17));
    else drawGrid(eased((time - dealtFrom + 5) / 9));
    drawBigClock(round, time);

    const inPlace = new Set<Piece>();
    const lying: Fall[] = [];
    const moving: [Fall, Pose][] = [];
    const flying: [Fall, Pose][] = [];
    let stillOnes = true;
    for (const fall of falls) {
      const pose = poseAt(fall, time);
      if (pose.state === "standing" || pose.state === "home") inPlace.add(month.pieces[fall.index]);
      else if (pose.state === "flying") flying.push([fall, pose]);
      // What came loose later lies over what came loose before: the heap is one picture up to the first that still moves.
      else if (stillOnes && time >= stillFrom(fall)) lying.push(fall);
      else {
        stillOnes = false;
        moving.push([fall, pose]);
      }
    }
    drawInPlace(inPlace);
    drawHeap(lying);
    for (const [fall, pose] of [...moving, ...flying]) drawPiece(brush, month.pieces[fall.index], pose);
  }

  function drawMoment() {
    const inOpening = part.round < 0;
    drawGround(inOpening ? shown : openingLasts + part.round * roundLasts + shown);
    if (inOpening) drawOpening(shown);
    else drawRound(part.round, shown);
  }

  return {
    frame(time: number) {
      const last = shownAt;
      shownAt = time / 1000;
      goOn();
      if (before && shownAt - before.at >= changeLasts) before = undefined;
      if (waits && !before && !coming) prepareChange();
      workAhead(Math.max(0, shownAt - last));
      shown = momentIn(part.seconds, shownAt - partBegan());
      inEachPicture(drawMoment);
      if (before) drawBefore(before);
      if (!replaces && shownAt < arrivesIn) {
        brush.globalCompositeOperation = "destination-in";
        brush.globalAlpha = eased(shownAt / arrivesIn);
        brush.setTransform(size.pixelRatio, 0, 0, size.pixelRatio, 0, 0);
        brush.fillRect(0, 0, size.width, size.height);
        brush.globalCompositeOperation = "source-over";
        brush.globalAlpha = 1;
      }
    },
    update(changed: CalendarData) {
      latest = { ...latest, data: changed };
      takeWordsOff(changed);
      waits = toChange();
      if (!waits) coming = undefined;
    },
    clock(next: ScreensaverNow) {
      now = next;
      const paintTime = () => {
        bigClock = paintBigClock();
        scene.time = paintTitle(scene.month, "time");
      };
      inEachPicture(paintTime);
      if (coming) inPicture(coming, paintTime);
    },
    resize(next: ScreenSize, place: CalendarPlace) {
      size = next;
      canvas.width = Math.round(size.width * size.pixelRatio);
      canvas.height = Math.round(size.height * size.pixelRatio);
      // On a screen of another size all is new, so what waits comes with it.
      latest = { ...latest, data: { ...latest.data, place } };
      ({ data, theme } = latest);
      [before, coming, ahead, wordless, waits] = [undefined, undefined, undefined, new Set(), false];
      scene = setScene();
      bigClock = paintBigClock();
      // It goes on from the moment that it was at.
      part = inSteps(planPart(part.round)).finish();
      began[part.round + 1] = shownAt - secondIn(part.seconds, shown);
    },
    theme(next: ScreensaverTheme) {
      latest = { ...latest, theme: next };
      waits = toChange();
      if (!waits) coming = undefined;
    },
    stop() {
      scene.loose.clear();
      before = coming = ahead = undefined;
    },
    /** Where the picture is, for one who looks at a certain moment of it: its part, and when that is. */
    now: () => ({
      round: part.round, began: partBegan(), ends: partEnds(), changesAt: coming?.at,
      secondAt: (moment: number) => partBegan() + secondIn(part.seconds, moment),
      momentAt: (second: number) => momentIn(part.seconds, second - partBegan()),
    }),
  } satisfies RunningScreensaver & Record<string, unknown>;
}
