// "Falling pieces", the screensaver that comes with OpenSkyframe: the calendar view comes loose. Its dates and entries dangle
// by a corner, let go, and heap up along the bottom of the screen while the time stands large above them. Then the
// view is dealt out again in date order, in another place. A piece is in the air, in the heap or in its own place, which
// is on its date and, in the week and the day, at its hour. What is called the month here is the view, whichever it is.
// When the calendar or the theme changes, the picture goes on, and what is new comes over it from the top down.
// Browser source (ADR-0013). Written to the contract of screensaver.ts: it draws what a moment looks like from the
// moment and the calendars it was given, on the canvas it is given, and knows no page, no clock and no timer.
import { brushOf, looseSize, pictureCanvas, writeLine } from "./calendar-painting.ts";
import type { PaintedCalendar, Piece } from "./calendar-painting.ts";
import { between, dealtFrom, eased, heapFrom, limited, planRound, poseAt, roundLasts, roundParts, seeded, sizeAt, steady, stillFrom } from "./falling-motion.ts";
import type { Fall, Pose, Spot } from "./falling-motion.ts";
import { bin, cells, edgesByPatch, edgesOf, flashCount, flashesOf, momentIn, mostInASecond, mostInOpening, mostInOtherViews, mostInTallOpening, paceWithin, secondIn } from "./falling-pace.ts";
import type { Edges, GivesWay } from "./falling-pace.ts";
import { paintWash } from "./glass-painting.ts";
import { paintedMonth } from "./month-painting.ts";
import { paintedView } from "./view-painting.ts";
import type { Brush, CalendarData, CalendarEntry, CalendarPlace, PaintedCanvas, RunningScreensaver, Screensaver, ScreensaverNow, ScreensaverStart, ScreensaverTheme, ScreenSize } from "./screensaver.ts";

/** The seconds before the first round: the calendar leaves its place on the page and settles in the middle of the screen. */
export const openingLasts = 12;
/** The seconds at its start in which nothing moves yet. */
const openingStill = 1;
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
  /** Where the month stands as it begins, and where as it ends. */
  from: Spot;
  to: Spot;
  falls: Fall[];
  /** What its pieces flash, and with that when each of its moments is (falling-pace.ts), in seconds from its start. */
  counts: Float32Array;
  seconds: Float64Array;
};

/** The size of a piece on the screen once it is loose, and in its place where that is another. */
function sizesOf(piece: Piece, scale: number) {
  const { width, height } = looseSize(piece);
  const same = Math.abs(width - piece.width) < 1 && Math.abs(height - piece.height) < 1;
  return { width: width * scale, height: height * scale, ...!same && { inPlace: { width: piece.width * scale, height: piece.height * scale } } };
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
  /** At first the opening as it is when nothing has moved yet, while what it flashes is still counted. */
  let part = stillOpening();
  let opening: ReturnType<typeof inSteps<Part>> | undefined = inSteps(planFrom(-1));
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
    const month: PaintedCalendar = (data.view === "month" ? paintedMonth : paintedView)(data, theme, wordless);
    // It stands a little small and high, so that its last week has room to dangle.
    const scale = Math.min(height * 0.915 / month.height, width * 0.86 / month.width) * 0.92;
    const density = pixelRatio * scale;
    return {
      month, scale, density,
      home: { x: (width - month.width * scale) / 2, y: height * 0.012 },
      // The two pictures of the page's own size, which the opening alone needs and paints.
      onPage: {} as { plain?: PaintedCanvas; coloured?: PaintedCanvas; name?: PaintedCanvas; time?: PaintedCanvas },
      ground: groundOf(theme),
      grid: month.canvas(density, { grid: true }),
      pieces: month.canvas(density, { grid: false, pieces: "coloured" }),
      title: paintTitle(month, density),
      loose: new Map<Piece, ReturnType<typeof month.loosePiece>>(),
      edges: new Map<Piece, Edges>(),
      standing: piecesInPlace(month.width, month.height, density),
      dealt: piecesInPlace(month.width, month.height, density),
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

  function paintTitle(month: PaintedCalendar, density: number, part?: "name" | "time") {
    const title = pictureCanvas(month.width + 2 * titleRoom, month.titleRow, density);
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
    return { canvas: clock.canvas, top: height * 0.36 - unit * 0.165, width, height: unit * 0.27 };
  }

  /**
   * A layer of the month that holds some of its pieces, each in its place: those that still stand, or those already
   * dealt back. It is painted anew as a piece leaves it and added to as one comes, so that a frame draws one picture.
   */
  function piecesInPlace(width: number, height: number, density: number) {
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

  /** Where the month stands in a round. It is dealt back in another place than it fell from. */
  function placeOf(round: number): Spot {
    const { home } = scene;
    const next = seeded(round * 7 + 3);
    const [aside, down] = round === 0 ? [0, 0] : [next() * 2 - 1, next() * 2 - 1];
    // On whole px of the screen, so that its lines and its words stay sharp.
    const whole = (length: number) => Math.round(length * size.pixelRatio) / size.pixelRatio;
    return { x: whole(home.x + aside * Math.max(0, home.x - 40)), y: whole(home.y + down * Math.max(0, home.y - 12)) };
  }

  /** Where the calendar and the month's name are at a moment of the opening, and how large. */
  function openingAt(seconds: number) {
    const { month, scale } = scene;
    const { calendar, title, rem } = data.place;
    const home = placeOf(0);
    // It shrinks by the same share of itself in every second. The smaller its words are, the more of them pass a place at
    // one speed, and what they flash would else grow towards the end.
    const goes = steady((seconds - 1.6) / (openingLasts - 1.6));
    const zoom = scale ** goes;
    const settled = Math.abs(scale - 1) < 0.01 ? goes : (zoom - 1) / (scale - 1);
    return {
      zoom, settled, x: between(calendar.x, home.x, settled), top: between(calendar.y + month.below, home.y + month.titleRow * scale, settled),
      // The hours of a week or a day that the page has scrolled come down again to their first.
      scrolled: (month.hours?.scrolled ?? 0) * (1 - settled),
      title: { x: between(title.x - 33, home.x, settled), y: between(title.y - 0.65 * rem, home.y, settled) },
    };
  }

  /** Counts what the calendar flashes as it goes to the middle of the screen, a little at a time. */
  function* flashesOfOpening(): Generator<void, Float32Array> {
    const { month, onPage } = scene;
    const { counts, add } = flashCount(size, openingLasts);
    // It is drawn from its picture at the page's size, made smaller. As that moves, a place sees all that is in the picture
    // go by, also what is too fine to be told apart in a single frame. So its edges are those of that picture, all the way,
    // and they are counted in patches, since as it shrinks its sides move faster than its middle.
    const picture = onPage.coloured ??= month.canvas(size.pixelRatio, { grid: true, pieces: "coloured" });
    yield;
    const reader = picture.getContext("2d");
    if (!reader) throw new Error("This browser gives no canvas to read");
    const above = Math.round(month.titleRow * size.pixelRatio);
    const tall = picture.height - above;
    const [across, down] = [14, 24];
    const { patches, look } = edgesByPatch({ width: picture.width, height: tall, pixelRatio: size.pixelRatio }, across, down);
    const rowsAtOnce = Math.ceil(tall / month.pieces.length / 2);
    for (let top = 0; top < tall; top += rowsAtOnce) {
      look(reader.getImageData(0, above + top, picture.width, Math.min(rowsAtOnce, tall - top)), top);
      for (let step = 0; step < 4; step++) yield;
    }
    const [wide, high] = [month.width / across, (month.height - month.titleRow) / down];
    const onIt = [
      ...patches.map((edges, index) => ({ x: index % across * wide, y: Math.floor(index / across) * high, width: wide, height: high, edges, title: false, inHours: month.hours !== undefined && (Math.floor(index / across) + 0.5) * high > month.hours.y - month.titleRow })),
      ...Array.from({ length: 7 }, (_, column) => {
        const box = { x: column * month.width / 7, y: 0, width: month.width / 7, height: month.titleRow };
        const drawn = month.pixels({ ...box, draw: (brush: Brush) => month.drawTitle(brush, now) }, size.pixelRatio);
        return { ...box, edges: edgesOf(drawn, grounds(), size.pixelRatio), title: true, inHours: false };
      }),
    ];
    const places = Array.from({ length: Math.ceil(openingLasts / bin) + 1 }, (_, at) => openingAt(at * bin));
    for (const { edges, title: ofTitle, inHours, ...box } of onIt) {
      const at = ({ zoom, x, top, title, scrolled }: (typeof places)[number]) => ({
        x: (ofTitle ? title.x : x) + (box.x + box.width / 2) * zoom, y: (ofTitle ? title.y : top) + (box.y + box.height / 2 - (inHours ? scrolled : 0)) * zoom, angle: 0, width: box.width * zoom, height: box.height * zoom,
      });
      for (let index = 0; index < places.length - 1; index++) {
        const { zoom } = places[index];
        add(index, { along: edges.along * zoom, across: edges.across * zoom }, at(places[index]), at(places[index + 1]));
      }
      yield;
    }
    return counts;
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

  /** The opening at its fastest. Nothing moves in its first moments, in which its pace is worked out. */
  function stillOpening(): Part {
    const bins = Math.ceil(openingLasts / bin);
    return { round: -1, from: placeOf(0), to: placeOf(0), falls: [], counts: new Float32Array(bins * cells ** 2), seconds: Float64Array.from({ length: bins + 1 }, (_, at) => at * bin) };
  }

  /** Works out a part of the picture that follows on the one before it, a little at a time. */
  function planFrom(round: number) {
    return planPart(round, round < 0 ? { part: stillOpening(), from: openingStill / bin, atOnce: true } : undefined);
  }

  /**
   * Works out a part of the picture a little at a time. With one under way it goes on from a bin of that, on the same paths
   * and no faster, and takes its place as the front of a change goes, or at once.
   */
  function* planPart(round: number, underWay?: { part: Part; from: number; atOnce?: true }): Generator<void, Part> {
    const { month, scale, density, edges } = scene;
    const givesWay: GivesWay | undefined = underWay && {
      ...underWay.part, from: underWay.from,
      shares: (row, after) => underWay.atOnce ? [0, 1] : [1 - limited((after - placeTakes) * cells / frontTakes - row), limited(after * cells / frontTakes - row)],
    };
    const [from, to] = [placeOf(Math.max(0, round)), placeOf(round + 1)];
    if (round < 0) {
      const counts = yield* flashesOfOpening();
      return { round, from, to, falls: [], counts, seconds: yield* paceWithin(counts, 1, givesWay, data.place.calendar.hours?.allDay ? mostInTallOpening : mostInOpening) };
    }
    const passed = grounds();
    for (const piece of month.pieces) {
      if (edges.has(piece)) continue;
      edges.set(piece, edgesOf(month.pixels(piece, density), passed, size.pixelRatio));
      // Looking at a painted piece takes as long as so many of the other steps.
      for (let step = 0; step < 8; step++) yield;
    }
    // Of a piece that is smaller once loose, what is left of it has the same upper left corner.
    const middle = (month: Spot, piece: Piece) => {
      const { width, height } = looseSize(piece);
      return { x: month.x + (piece.x + width / 2) * scale, y: month.y + (piece.y + height / 2) * scale };
    };
    const falling = month.pieces.map((piece) => {
      const lane = data.profiles.findIndex(({ id }) => id === piece.profile);
      return {
        id: piece.id, kind: piece.kind, dayIndex: piece.dayIndex, ...sizesOf(piece, scale),
        from: middle(from, piece), to: middle(to, piece), lane: lane < 0 ? undefined : lane,
      };
    });
    const falls = yield* planRound(falling, {
      round, lanes: data.profiles.length, screen: size, underWay: underWay && { falls: underWay.part.falls, time: underWay.from * bin },
    });
    const counts = yield* flashesOf(falls, falling, month.pieces.map((piece) => edges.get(piece) ?? { along: 0, across: 0 }), size);
    // The more a month holds, the longer it stands whole, and lies in its heap.
    const least = limited(1.2 + data.days.reduce((sum, { events }) => sum + events.length, 0) / 14, 1.2, 2.4);
    return { round, from, to, falls, counts, seconds: yield* paceWithin(counts, least, givesWay, data.view === "month" ? mostInASecond : mostInOtherViews) };
  }

  const partBegan = () => began[part.round + 1];
  const partEnds = () => partBegan() + part.seconds[part.seconds.length - 1];

  /** Goes on to the part and to the change that a second is in. */
  function goOn() {
    if (opening && shownAt >= openingStill) {
      part = opening.finish();
      opening = undefined;
    }
    if (shownAt < partBegan()) part = inSteps(planFrom(began.findLastIndex((second) => second <= shownAt) - 1)).finish();
    while (true) {
      if (coming && coming.at <= shownAt) change(coming);
      else if (shownAt >= partEnds()) {
        const ends = partEnds();
        part = (ahead ?? inSteps(planFrom(part.round + 1))).finish();
        began[part.round + 1] = ends;
        ahead = before = undefined;
        // The pictures of the page's size are not needed again.
        scene.onPage = {};
      } else return;
    }
  }

  /** Works on what comes next, with each frame a little. */
  function workAhead(seconds: number) {
    const all = 16 * scene.month.pieces.length + 200;
    if (opening) opening.go(Math.ceil(all * seconds / openingStill / 0.8));
    else if (coming) {
      const { planning } = coming;
      inPicture(coming, () => planning.go(Math.ceil(all * seconds / changePrepares / 0.8)));
    } else if (!before) {
      ahead ??= inSteps(planFrom(part.round + 1));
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

  /** The ground, which in the dark theme sinks a little as the page's calendar becomes the picture. */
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

  /** The calendar leaves its place on the page, and its entries take on the colours of whom they are for. */
  function drawOpening(seconds: number) {
    const { month, onPage } = scene;
    const { calendar, title } = data.place;
    const { zoom, settled, x, top, title: name, scrolled } = openingAt(seconds);
    const coloured = eased((seconds - 4) / 7);
    const above = month.titleRow * size.pixelRatio;
    // A page that is scrolled has part of its calendar under its heading, and may have part below its end.
    const underHeading = title.y + 3.6 * data.place.rem;
    const hiddenAbove = calendar.y < underHeading ? between(underHeading, 0, settled) : 0;
    brush.save();
    brush.beginPath();
    brush.rect(0, hiddenAbove, size.width, Math.max(0, between(calendar.bottom, size.height, settled) - hiddenAbove));
    brush.clip();
    /** Draws the rows of a picture between two of its own px, with its first row under the title's where the calendar begins. */
    const drawRows = (picture: PaintedCanvas, first: number, end: number, down: number) =>
      brush.drawImage(picture, 0, first, picture.width, end - first, x, top + down * zoom, picture.width / size.pixelRatio * zoom, (end - first) / size.pixelRatio * zoom);
    const drawMonth = (picture: PaintedCanvas) => {
      if (!month.hours || scrolled < 0.01) return drawRows(picture, above, picture.height, 0);
      // What stands above the hours stays, and they go on under it.
      const hoursFrom = Math.round(month.hours.y * size.pixelRatio);
      const down = hoursFrom / size.pixelRatio - month.titleRow;
      const first = Math.min(picture.height - 1, hoursFrom + scrolled * size.pixelRatio);
      drawRows(picture, first, picture.height, down);
      drawRows(picture, above, hoursFrom, 0);
    };
    onPage.plain ??= month.canvas(size.pixelRatio, { grid: true, pieces: "plain" });
    onPage.coloured ??= month.canvas(size.pixelRatio, { grid: true, pieces: "coloured" });
    for (const [picture, share] of [[onPage.plain, coloured < 1 ? 1 : 0], [onPage.coloured, coloured]] as const) {
      if (share === 0) continue;
      brush.globalAlpha = share;
      drawMonth(picture);
    }
    brush.restore();
    brush.save();
    // The month's name starts where the page has its heading.
    for (const [part, share] of [["name", 1], ["time", eased((seconds - 3) / 4)]] as const) {
      if (share <= 0) continue;
      const picture = onPage[part] ??= paintTitle(month, size.pixelRatio, part);
      brush.globalAlpha = share;
      brush.drawImage(picture, name.x - titleRoom * zoom, name.y, picture.width / size.pixelRatio * zoom, picture.height / size.pixelRatio * zoom);
    }
    brush.restore();
  }

  /** The grid without its pieces, where the month stands as a round begins, with the month's name over it. */
  function drawGrid(round: number, share: number) {
    const { grid, title } = scene;
    if (share <= 0) return;
    const { x, y } = placeOf(round);
    brush.globalAlpha = share;
    brush.drawImage(grid, x, y, grid.width / size.pixelRatio, grid.height / size.pixelRatio);
    brush.drawImage(title, x - titleRoom * scene.scale, y, title.width / size.pixelRatio, title.height / size.pixelRatio);
    brush.globalAlpha = 1;
  }

  function drawInPlace(layer: ReturnType<typeof piecesInPlace>, { x, y }: Spot, wanted: ReadonlySet<Piece>) {
    layer.hold(wanted);
    if (wanted.size > 0) brush.drawImage(layer.canvas, x, y, layer.canvas.width / size.pixelRatio, layer.canvas.height / size.pixelRatio);
  }

  /** Draws a piece where it is: as it is in the month, and over that, by how loose it is, as a piece on its own. One that folds is that only once it has folded. */
  function drawPiece(on: typeof brush, piece: Piece, { x, y, angle, loose }: Pick<Pose, "x" | "y" | "angle" | "loose">) {
    const { month, scale, density, pieces } = scene;
    const sizes = sizesOf(piece, scale);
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
      const [across, down] = [Math.min(piece.width * scale, now.width), Math.min(piece.height * scale, now.height)];
      on.drawImage(pieces, piece.x * density, piece.y * density, across * size.pixelRatio, down * size.pixelRatio, -width / 2, -height / 2, across, down);
    }
    if (onItsOwn > 0) {
      const sprite = scene.loose.get(piece) ?? month.loosePiece(piece, density);
      scene.loose.set(piece, sprite);
      const { canvas: { width: across, height: down }, room } = sprite;
      on.globalAlpha = globalAlpha * onItsOwn;
      on.drawImage(sprite.canvas, -width / 2 - room * scale, -height / 2 - room * scale, across / size.pixelRatio, down / size.pixelRatio);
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

  function drawBigClock(round: number, time: number) {
    const share = eased((time - heapFrom + 3) / 5) * eased((dealtFrom - 0.5 - time) / 5);
    if (share <= 0) return;
    // In another place each round, and rising a little while it shows.
    const aside = (0.8 * (0.28 * seeded(round + 90)() - 0.14)) * size.width;
    brush.globalAlpha = share * 0.92;
    brush.drawImage(bigClock.canvas, aside, bigClock.top - (time - heapFrom) * 0.8, bigClock.canvas.width / size.pixelRatio, bigClock.canvas.height / size.pixelRatio);
    brush.globalAlpha = 1;
  }

  function drawRound(round: number, time: number) {
    const { month } = scene;
    const { from, to, falls } = part;
    // The empty month fades, and is there again in its next place before the first date returns.
    if (time < dealtFrom - 6) drawGrid(round, 1 - eased((time - roundParts.whole - 12) / 17));
    else drawGrid(round + 1, eased((time - dealtFrom + 5) / 9));
    drawBigClock(round, time);

    const [standing, dealt] = [new Set<Piece>(), new Set<Piece>()];
    const lying: Fall[] = [];
    const moving: [Fall, Pose][] = [];
    const flying: [Fall, Pose][] = [];
    let stillOnes = true;
    for (const fall of falls) {
      const pose = poseAt(fall, time);
      if (pose.state === "standing") standing.add(month.pieces[fall.index]);
      else if (pose.state === "home") dealt.add(month.pieces[fall.index]);
      else if (pose.state === "flying") flying.push([fall, pose]);
      // What came loose later lies over what came loose before: the heap is one picture up to the first that still moves.
      else if (stillOnes && time >= stillFrom(fall)) lying.push(fall);
      else {
        stillOnes = false;
        moving.push([fall, pose]);
      }
    }
    drawInPlace(scene.standing, from, standing);
    drawInPlace(scene.dealt, to, dealt);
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
      if (waits && !opening && !before && !coming) prepareChange();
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
        scene.title = paintTitle(scene.month, scene.density);
        scene.onPage.time = undefined;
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
      opening = undefined;
      part = inSteps(planFrom(part.round)).finish();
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
