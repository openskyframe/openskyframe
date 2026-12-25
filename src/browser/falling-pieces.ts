// "Falling pieces", the screensaver that comes with OpenSkyframe: the month comes loose. Its dates and entries dangle
// by a corner, let go, and heap up along the bottom of the screen while the time stands large above them. Then the
// month is dealt out again in date order, in another place. A piece is in the air, in the heap or on its own date.
// When the calendar or the theme changes, the picture goes on, and what is new comes over it from the top down.
// Browser source (ADR-0013). Written to the contract of screensaver.ts: it draws what a moment looks like from the
// moment and the calendars it was given, on the canvas it is given, and knows no page, no clock and no timer.
import { between, dealtFrom, eased, heapFrom, limited, planRound, poseAt, roundLasts, roundParts, seeded, steady, stillFrom } from "./falling-motion.ts";
import type { Fall, Pose, Spot } from "./falling-motion.ts";
import { brushOf, paintedMonth, pictureCanvas, writeLine } from "./month-painting.ts";
import type { Piece } from "./month-painting.ts";
import type { CalendarData, CalendarEntry, PaintedCanvas, RunningScreensaver, Screensaver, ScreensaverStart, ScreensaverTheme } from "./screensaver.ts";

/** The seconds before the first round: the calendar leaves its place on the page and settles in the middle of the screen. */
export const openingLasts = 12;
/** The page gives way to the picture, which at first is the calendar where the page has it. */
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
/** The front is made of strips this high, in px, each with its own share of the two pictures. */
const strip = 2;

/**
 * How many seconds a second of the opening and of a round take. The more a month holds, the more of the screen changes as
 * it moves, and a picture must not flash more than twice in any second (WCAG 2.3.1): a full month moves slower. The
 * opening moves all that is written at once, so it goes by that: a card with more profiles, or with a time that takes two
 * lines, has more on it. In a round the pieces keep out of each other's way instead (`planRound`).
 */
function pacesOf({ days, place }: CalendarData) {
  const entries = days.flatMap(({ events }) => events);
  // As wide as an entry's words may be on its card, and as a time is, at half a rem a letter.
  const room = place.calendar.width / 7 - 41;
  const written = entries.reduce((sum, { time, profiles }) => sum + 3.5 + 1.3 * profiles.length + (time.length * place.rem / 2 > room ? 1.6 : 0), 0);
  return { opening: limited(written / 36, 1, 25), rounds: limited(1.2 + entries.length / 14, 1.2, 3.6) };
}

/** Which moment of the picture a second since the start shows, and the other way round. */
export type Pace = { momentAt(second: number): number; secondAt(moment: number): number; slownessAt(moment: number): number };

/**
 * The pace of a month from the start on, or from the second at which it took the place of another. It is slower at
 * once, and faster only from the next round on, since what moves now still does.
 */
export function paceOf(data: CalendarData, before?: { pace: Pace; second: number }): Pace {
  const paces = pacesOf(data);
  const from = before?.pace.momentAt(before.second) ?? 0;
  const least = before?.pace.slownessAt(from) ?? 1;
  const inRounds = Math.max(from, openingLasts);
  const nextRound = openingLasts + (Math.floor((inRounds - openingLasts) / roundLasts) + 1) * roundLasts;
  const stretches: { from: number; at: number; slowness: number }[] = [];
  // No function here may mention `before`: this pace would then keep the one before it, and that one its own.
  const begins = before?.second ?? 0;
  const add = (from: number, slowness: number) => {
    const last = stretches.at(-1);
    stretches.push({ from, at: last ? last.at + (from - last.from) * last.slowness : begins, slowness });
  };
  if (from < openingLasts) add(from, Math.max(least, paces.opening));
  add(inRounds, Math.max(before?.pace.slownessAt(inRounds) ?? 1, paces.rounds));
  if (before) add(nextRound, paces.rounds);
  const last = <Stretch>(all: Stretch[], is: (stretch: Stretch) => boolean) => all.findLast(is) ?? all[0];
  return {
    momentAt(second) {
      const { from, at, slowness } = last(stretches, ({ at }) => at <= second);
      return from + (second - at) / slowness;
    },
    secondAt(moment) {
      const { from, at, slowness } = last(stretches, (stretch) => stretch.from <= moment);
      return at + (moment - from) * slowness;
    },
    slownessAt: (moment) => last(stretches, (stretch) => stretch.from <= moment).slowness,
  };
}

export const fallingPieces: Screensaver = { start: startFallingPieces };

function startFallingPieces({ canvas, size, data, now, theme }: ScreensaverStart): RunningScreensaver {
  let brush = brushOf(canvas);
  /** The entries that are gone from the calendar and wait, as empty cards, for the change that takes them away. */
  let wordless: ReadonlySet<string> = new Set();
  let scene = setScene();
  let bigClock = paintBigClock();
  /** The moment of the picture that is on screen, and the second since the start at which it was drawn. */
  let shown = 0;
  let shownAt = 0;
  let pace = paceOf(data);
  /** The calendar and the theme that are to come next, always the last ones told, and whether anything is to change. */
  let latest = { data, theme };
  let waits = false;
  /**
   * The picture that gives way to this one. Both are drawn, at the same moment, and what has not changed is the same in
   * both. So a change is a change of places from one picture to the other and of nothing else.
   */
  let before: { data: CalendarData; theme: ScreensaverTheme; wordless: typeof wordless; scene: typeof scene; bigClock: typeof bigClock; veil: ReturnType<typeof pictureCanvas>; at: number } | undefined;

  /** Everything painted once for a size, a calendar and a theme. The time is not among it. */
  function setScene() {
    const { width, height, pixelRatio } = size;
    const month = paintedMonth(data, theme, wordless);
    // It stands a little small and high, so that its last week has room to dangle.
    const scale = Math.min(height * 0.915 / month.height, width * 0.86 / month.width) * 0.92;
    const density = pixelRatio * scale;
    return {
      month, scale, density,
      home: { x: (width - month.width * scale) / 2, y: height * 0.012 },
      // The two pictures of the page's own size, which the opening alone needs and paints.
      onPage: {} as { plain?: PaintedCanvas; coloured?: PaintedCanvas },
      grid: month.canvas(density, { grid: true }),
      pieces: month.canvas(density, { grid: false, pieces: "coloured" }),
      title: paintTitle(month, density),
      loose: new Map<Piece, ReturnType<typeof month.loosePiece>>(),
      rounds: new Map<number, { from: Spot; to: Spot; falls: Fall[] }>(),
      standing: piecesInPlace(month.width, month.height, density),
      dealt: piecesInPlace(month.width, month.height, density),
      heap: { ...pictureCanvas(width, height, pixelRatio), holds: [] as Fall[] },
    };
  }

  function paintTitle(month: ReturnType<typeof paintedMonth>, density: number) {
    const title = pictureCanvas(month.width, month.titleRow, density);
    month.drawTitle(title.brush, now, 1);
    return title.canvas;
  }

  /** The time and the date, large, as one picture that only a new minute paints again. */
  function paintBigClock() {
    const { width, height, pixelRatio } = size;
    // On a narrow screen the time still fits the width.
    const unit = Math.min(height, width * 0.9);
    const clock = pictureCanvas(width, unit * 0.27, pixelRatio);
    clock.brush.letterSpacing = `${-unit * 0.004}px`;
    writeLine(clock.brush, now.time, width / 2, unit * 0.165, { size: Math.round(unit * 0.17), weight: 700, colour: theme.colours.text, align: "center" });
    clock.brush.letterSpacing = "0px";
    writeLine(clock.brush, now.date, width / 2, unit * 0.235, { size: Math.round(unit * 0.036), weight: 600, colour: theme.colours.secondary, align: "center" });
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

  function roundOf(round: number) {
    const planned = scene.rounds.get(round) ?? newRound(round);
    if (!scene.rounds.has(round)) {
      scene.rounds.clear();
      scene.rounds.set(round, planned);
    }
    return planned;
  }

  /** Which round a moment is in, and how far into it. The opening is the time before the first. */
  function roundAt(seconds: number) {
    const since = seconds - openingLasts;
    const round = Math.max(0, Math.floor(since / roundLasts));
    return { round, time: since - round * roundLasts };
  }

  /** Does the same for this picture and, as one gives way to it, for that one with all that is its own. */
  function inEachPicture(act: () => void) {
    act();
    if (!before) return;
    const [other, own] = [before, { data, theme, wordless, scene, bigClock, brush }];
    ({ data, theme, wordless, scene, bigClock } = other);
    brush = other.veil.brush;
    act();
    Object.assign(other, { data, theme, wordless, scene, bigClock });
    ({ data, theme, wordless, scene, bigClock, brush } = own);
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
      const { rounds } = scene;
      scene = setScene();
      scene.rounds = rounds;
    });
  }

  /** Something else is to be shown than what is, or what is has lost words. */
  function toChange() {
    return wordless.size > 0 || JSON.stringify([data, theme]) !== JSON.stringify([latest.data, latest.theme]);
  }

  /** One change at a time, none in the opening, and each over before its round is: the next one is planned for one calendar. */
  function canChange() {
    const { round } = roundAt(shown);
    return !before && shown >= openingLasts && pace.secondAt(openingLasts + (round + 1) * roundLasts) - shownAt > changeLasts;
  }

  /** Has the latest calendar and theme come, with the round that is under way going on. */
  function change() {
    const { round, time } = roundAt(shown);
    const { falls } = roundOf(round);
    before = { data, theme, wordless, scene, bigClock, veil: pictureCanvas(size.width, size.height, size.pixelRatio), at: shownAt };
    ({ data, theme } = latest);
    wordless = new Set();
    waits = false;
    pace = paceOf(data, { pace, second: shownAt });
    scene = setScene();
    scene.rounds.set(round, newRound(round, { falls, time }));
    bigClock = paintBigClock();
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

  function newRound(round: number, underWay?: { falls: Fall[]; time: number }) {
    const { month, scale } = scene;
    const [from, to] = [placeOf(round), placeOf(round + 1)];
    const middle = (month: Spot, piece: Piece) => ({ x: month.x + (piece.x + piece.width / 2) * scale, y: month.y + (piece.y + piece.height / 2) * scale });
    const falling = month.pieces.map((piece) => {
      const lane = data.profiles.findIndex(({ id }) => id === piece.profile);
      return {
        id: piece.id, kind: piece.kind, dayIndex: piece.dayIndex, width: piece.width * scale, height: piece.height * scale,
        from: middle(from, piece), to: middle(to, piece), lane: lane < 0 ? undefined : lane,
      };
    });
    return { from, to, falls: falling.length > 0 ? planRound(falling, { round, lanes: data.profiles.length, screen: size, slowness: pace.slownessAt(openingLasts + round * roundLasts + (underWay?.time ?? 0)), underWay }) : [] };
  }

  /** The ground, which sinks a little as the page's calendar becomes the picture. */
  function drawGround(seconds: number) {
    const { width, height, pixelRatio } = size;
    brush.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    brush.globalCompositeOperation = "source-over";
    brush.globalAlpha = 1;
    brush.fillStyle = theme.colours.background;
    brush.fillRect(0, 0, width, height);
    const [deeper, share] = theme.name === "dark" ? ["#000000", 0.34] : [theme.colours.border, 0.8];
    brush.globalAlpha = share * eased(seconds / (openingLasts + 2));
    brush.fillStyle = deeper;
    brush.fillRect(0, 0, width, height);
    brush.globalAlpha = 1;
  }

  /** The calendar leaves its place on the page, and its entries take on the colours of whom they are for. */
  function drawOpening(seconds: number) {
    const { month, onPage } = scene;
    const { calendar, title } = data.place;
    const { scale } = scene;
    const home = placeOf(0);
    // It shrinks by the same share of itself in every second. The smaller its words are, the more of them pass a place at
    // one speed, and what they flash would else grow towards the end.
    const goes = steady((seconds - 1.6) / (openingLasts - 1.6));
    const zoom = scale ** goes;
    const settled = Math.abs(scale - 1) < 0.01 ? goes : (zoom - 1) / (scale - 1);
    const coloured = eased((seconds - 4) / 7);
    const x = between(calendar.x, home.x, settled);
    const top = between(calendar.y, home.y + month.titleRow * scale, settled);
    const above = month.titleRow * size.pixelRatio;
    // A page that is scrolled has part of its calendar under its heading, and may have part below its end.
    const underHeading = title.y + 3.6 * data.place.rem;
    const hiddenAbove = calendar.y < underHeading ? between(underHeading, 0, settled) : 0;
    brush.save();
    brush.beginPath();
    brush.rect(0, hiddenAbove, size.width, Math.max(0, between(calendar.bottom, size.height, settled) - hiddenAbove));
    brush.clip();
    const drawMonth = (picture: PaintedCanvas) =>
      brush.drawImage(picture, 0, above, picture.width, picture.height - above, x, top, picture.width / size.pixelRatio * zoom, (picture.height - above) / size.pixelRatio * zoom);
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
    brush.translate(between(title.x - 33, home.x, settled), between(title.y - 0.65 * data.place.rem, home.y, settled));
    brush.scale(zoom, zoom);
    month.drawTitle(brush, now, eased((seconds - 3) / 4));
    brush.restore();
  }

  /** The grid without its pieces, where the month stands as a round begins, with the month's name over it. */
  function drawGrid(round: number, share: number) {
    const { grid, title } = scene;
    if (share <= 0) return;
    const { x, y } = placeOf(round);
    brush.globalAlpha = share;
    brush.drawImage(grid, x, y, grid.width / size.pixelRatio, grid.height / size.pixelRatio);
    brush.drawImage(title, x, y, title.width / size.pixelRatio, title.height / size.pixelRatio);
    brush.globalAlpha = 1;
  }

  function drawInPlace(layer: ReturnType<typeof piecesInPlace>, { x, y }: Spot, wanted: ReadonlySet<Piece>) {
    layer.hold(wanted);
    if (wanted.size > 0) brush.drawImage(layer.canvas, x, y, layer.canvas.width / size.pixelRatio, layer.canvas.height / size.pixelRatio);
  }

  /** Draws a piece where it is: as it is in the month, and over that, by how loose it is, as a piece on its own. */
  function drawPiece(on: typeof brush, piece: Piece, { x, y, angle, loose }: Pick<Pose, "x" | "y" | "angle" | "loose">) {
    const { month, scale, density, pieces } = scene;
    const [width, height] = [piece.width * scale, piece.height * scale];
    on.save();
    on.translate(x, y);
    on.rotate(angle);
    if (loose < 1) on.drawImage(pieces, piece.x * density, piece.y * density, piece.width * density, piece.height * density, -width / 2, -height / 2, width, height);
    if (loose > 0) {
      const sprite = scene.loose.get(piece) ?? month.loosePiece(piece, density);
      scene.loose.set(piece, sprite);
      const { canvas: { width: across, height: down }, room } = sprite;
      on.globalAlpha = loose;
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
    const { from, to, falls } = roundOf(round);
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
    drawGround(shown);
    if (shown < openingLasts) drawOpening(shown);
    else {
      // The pictures of the page's size are not needed again.
      scene.onPage = {};
      const { round, time } = roundAt(shown);
      drawRound(round, time);
    }
  }

  return {
    frame(time) {
      shownAt = time / 1000;
      shown = pace.momentAt(shownAt);
      if (before && shownAt - before.at >= changeLasts) before = undefined;
      if (waits && canChange()) change();
      inEachPicture(drawMoment);
      if (before) drawBefore(before);
      if (shownAt < arrivesIn) {
        brush.globalCompositeOperation = "destination-in";
        brush.globalAlpha = eased(shownAt / arrivesIn);
        brush.setTransform(size.pixelRatio, 0, 0, size.pixelRatio, 0, 0);
        brush.fillRect(0, 0, size.width, size.height);
        brush.globalCompositeOperation = "source-over";
        brush.globalAlpha = 1;
      }
    },
    update(changed) {
      latest = { ...latest, data: changed };
      takeWordsOff(changed);
      waits = toChange();
    },
    clock(next) {
      now = next;
      inEachPicture(() => {
        bigClock = paintBigClock();
        scene.title = paintTitle(scene.month, scene.density);
      });
    },
    resize(next, place) {
      size = next;
      canvas.width = Math.round(size.width * size.pixelRatio);
      canvas.height = Math.round(size.height * size.pixelRatio);
      // On a screen of another size all is new, so what waits comes with it.
      latest = { ...latest, data: { ...latest.data, place } };
      ({ data, theme } = latest);
      [before, wordless, waits] = [undefined, new Set(), false];
      pace = paceOf(data, { pace, second: shownAt });
      scene = setScene();
      bigClock = paintBigClock();
    },
    theme(next) {
      latest = { ...latest, theme: next };
      waits = toChange();
    },
    stop() {
      scene.loose.clear();
      scene.rounds.clear();
      before = undefined;
    },
  };
}
