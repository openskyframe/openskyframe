// "Falling pieces", the screensaver that comes with OpenSkyframe: the month comes loose. Its dates and entries dangle
// by a corner, let go, and heap up along the bottom of the screen while the time stands large above them. Then the
// month is dealt out again in date order, in another place. A piece is in the air, in the heap or on its own date.
// When the calendar changes, what has not changed goes on as it was, and what is new fades in.
// Browser source (ADR-0013). Written to the contract of screensaver.ts: it draws what a moment looks like from the
// moment and the calendars it was given, on the canvas it is given, and knows no page, no clock and no timer.
import { between, carryOver, dealtFrom, eased, glideLasts, heapFrom, limited, planRound, poseAt, roundLasts, roundParts, seeded, stillFrom } from "./falling-motion.ts";
import type { Fall, Pose, Spot } from "./falling-motion.ts";
import { brushOf, paintedMonth, pictureCanvas, writeLine } from "./month-painting.ts";
import type { Piece } from "./month-painting.ts";
import type { CalendarData, PaintedCanvas, RunningScreensaver, Screensaver, ScreensaverStart, ScreensaverTheme } from "./screensaver.ts";

/** The seconds before the first round: the calendar leaves its place on the page and settles in the middle of the screen. */
export const openingLasts = 12;
/** The page gives way to the picture, which at first is the calendar where the page has it. */
const arrivesIn = 0.9;

/** How long one theme takes to give way to the other. The grid of one calendar gives way to the next as the pieces glide. */
const themeLasts = 16;
/**
 * What a changed calendar has no more is gone at once, on much of the screen it may be. A theme that went on giving way
 * as before would make a flash of that, so it goes this much slower for a while: slower and not still, so that it gets
 * there however often the calendar changes.
 */
const themeSlowsFor = 2;
const themeSlowness = 5;

/** The month without its pieces, as one calendar has it. */
type Grid = { data: CalendarData; month: ReturnType<typeof paintedMonth>; scale: number; home: Spot; canvas: PaintedCanvas; onPage?: PaintedCanvas };

/**
 * How many seconds a second of the opening and of a round take. The more a month holds, the more of the screen changes as
 * it moves, and a picture must not flash more than twice in any second (WCAG 2.3.1): a full month moves slower.
 */
function pacesOf({ days }: CalendarData) {
  const entries = days.reduce((sum, { events }) => sum + events.length, 0);
  return { opening: limited(entries / 9, 1, 10), rounds: limited(1.2 + entries / 14, 1.2, 3.6) };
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
  let scene = setScene();
  let bigClock = paintBigClock();
  /** The moment of the picture that is on screen, and the second since the start at which it was drawn. */
  let shown = 0;
  let shownAt = 0;
  let pace = paceOf(data);
  /** The theme that is to come after this one. */
  let wanted = theme;
  /** The grid on screen, and the one before as it gives way to it. The scene's own can still be to come. */
  let grids: { now: Grid; before?: Grid; at: number } = { now: scene.grid, at: 0 };
  /** How the month stood in the middle of the screen until the calendar changed, which can make it taller. */
  let stood = { until: -Infinity, lasts: glideLasts, scale: scene.scale, home: scene.home };
  /**
   * The theme before, as it gives way to this one: the same moment is drawn with what it has painted, and that picture
   * laid over this one, ever less of it. So whatever changes meanwhile changes in both, and what is gone is in neither.
   */
  let fading: { theme: ScreensaverTheme; scene: typeof scene; grids: typeof grids; bigClock: typeof bigClock; veil: ReturnType<typeof pictureCanvas>; at: number; done: number; slowsFor: number } | undefined;

  /** Everything painted once for a size, a calendar and a theme. The time is not among it. */
  function setScene() {
    const { width, height, pixelRatio } = size;
    const month = paintedMonth(data, theme);
    // It stands a little small and high, so that its last week has room to dangle.
    const scale = Math.min(height * 0.915 / month.height, width * 0.86 / month.width) * 0.92;
    const density = pixelRatio * scale;
    const home = { x: (width - month.width * scale) / 2, y: height * 0.012 };
    return {
      month, scale, density, home,
      // The two pictures of the page's own size, which the opening alone needs and paints.
      onPage: {} as { plain?: PaintedCanvas; coloured?: PaintedCanvas; loosePlain?: PaintedCanvas; looseColoured?: PaintedCanvas },
      grid: { data, month, scale, home, canvas: month.canvas(density, { grid: true }) } as Grid,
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
  function placeOf(round: number, home = scene.home): Spot {
    const next = seeded(round * 7 + 3);
    const [aside, down] = round === 0 ? [0, 0] : [next() * 2 - 1, next() * 2 - 1];
    // On whole px of the screen, so that its lines and its words stay sharp.
    const whole = (length: number) => Math.round(length * size.pixelRatio) / size.pixelRatio;
    return { x: whole(home.x + aside * Math.max(0, home.x - 40)), y: whole(home.y + down * Math.max(0, home.y - 12)) };
  }

  function roundOf(round: number) {
    const planned = scene.rounds.get(round);
    if (planned) return planned;
    const ended = scene.rounds.get(round - 1);
    const plan = newRound(round);
    if (ended) plan.falls = carryOver(plan.falls, ended.falls);
    scene.rounds.clear();
    scene.rounds.set(round, plan);
    return plan;
  }

  /** Which round a moment is in, and how far into it. The opening is the time before the first. */
  function roundAt(seconds: number) {
    const since = seconds - openingLasts;
    const round = Math.max(0, Math.floor(since / roundLasts));
    return { round, time: since - round * roundLasts };
  }

  /** How the month stands in the middle of the screen, or as good as does on its way there from the calendar before. */
  function standsAt(seconds: number) {
    const share = eased((seconds - stood.until) / stood.lasts);
    const home = placeOf(0);
    return {
      scale: between(stood.scale, scene.scale, share),
      home: { x: between(stood.home.x, home.x, share), y: between(stood.home.y, home.y, share) },
    };
  }

  /** Paints the scene anew for a changed calendar, with the round that is under way going on. */
  function changeScene() {
    const { round, time } = roundAt(shown);
    const { falls } = roundOf(round);
    scene = setScene();
    scene.rounds.set(round, newRound(round, { falls, time, slowness: pace.slownessAt(shown) }));
  }

  /** Paints the calendar and the grids anew in the colours of the theme. The pieces go on as they are. */
  function repaint() {
    const { rounds } = scene;
    scene = setScene();
    scene.rounds = rounds;
    const calendar = data;
    const inTheme = (grid: Grid) => {
      if (grid.data === calendar) return scene.grid;
      data = grid.data;
      const painted = setScene().grid;
      data = calendar;
      return painted;
    };
    grids = { ...grids, now: inTheme(grids.now), before: grids.before && inTheme(grids.before) };
    bigClock = paintBigClock();
  }

  /** Does the same for the theme on screen and, as one gives way to it, for that one with all that it has painted. */
  function inEachTheme(act: () => void) {
    act();
    if (!fading) return;
    const [before, now] = [fading, { theme, scene, grids, bigClock, brush }];
    ({ theme, scene, grids, bigClock } = before);
    brush = before.veil.brush;
    act();
    Object.assign(before, { theme, scene, grids, bigClock });
    ({ theme, scene, grids, bigClock, brush } = now);
  }

  /** Has the grid of a changed calendar come, slowly and after any that still does: rows that grow and shrink would flash. */
  function followGrid() {
    if (grids.before && shownAt - grids.at >= glideLasts) grids = { now: grids.now, at: 0 };
    if (grids.before || grids.now === scene.grid) return;
    const shape = ({ data: { days }, month }: Grid) => JSON.stringify([month.weeks, month.width, days.map(({ date, today }) => [date === null, today])]);
    grids = shape(grids.now) === shape(scene.grid) ? { now: scene.grid, at: 0 } : { now: scene.grid, before: grids.now, at: shownAt };
  }

  /** The grids on screen, each with how much of it there is. */
  function gridsNow(): [Grid, number][] {
    const { now, before, at } = grids;
    const share = eased((shownAt - at) / glideLasts);
    return before ? [[before, 1 - share ** 3], [now, share]] : [[now, 1]];
  }

  function newRound(round: number, underWay?: { falls: Fall[]; time: number; slowness: number }) {
    const { month, scale } = scene;
    const [from, to] = [placeOf(round), placeOf(round + 1)];
    const middle = (month: Spot, piece: Piece) => ({ x: month.x + (piece.x + piece.width / 2) * scale, y: month.y + (piece.y + piece.height / 2) * scale });
    const falling = month.pieces.map((piece) => {
      const lane = data.profiles.findIndex(({ id }) => id === piece.profile);
      return {
        id: piece.id, kind: piece.kind, look: piece.look, dayIndex: piece.dayIndex, width: piece.width * scale, height: piece.height * scale,
        from: middle(from, piece), to: middle(to, piece), lane: lane < 0 ? undefined : lane,
      };
    });
    return { from, to, falls: falling.length > 0 ? planRound(falling, { round, lanes: data.profiles.length, screen: size, underWay }) : [] };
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
    const { scale, home } = standsAt(seconds);
    const settled = eased((seconds - 1.6) / (openingLasts - 1.6));
    const coloured = eased((seconds - 4) / 7);
    const zoom = between(1, scale, settled);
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
    const gliding = scene.rounds.get(0)?.falls.map((fall) => ({ piece: month.pieces[fall.index], pose: poseAt(fall, seconds - openingLasts) }));
    if (gliding && (grids.before || gliding.some(({ pose }) => pose.changes))) {
      // The calendar has just changed: its pieces are on the way to their places, each as far as it is in the month to come.
      for (const [grid, share] of gridsNow()) {
        const picture = grid.onPage ??= grid.month.canvas(size.pixelRatio, { grid: true });
        // Where this calendar's own month stands, as the round that follows has it.
        const [stands, zoom] = [placeOf(0, grid.home), between(1, grid.scale, settled)];
        brush.globalAlpha = share;
        brush.drawImage(picture, 0, above, picture.width, picture.height - above,
          between(calendar.x, stands.x, settled), between(calendar.y, stands.y + month.titleRow * grid.scale, settled),
          picture.width / size.pixelRatio * zoom, (picture.height - above) / size.pixelRatio * zoom);
      }
      onPage.loosePlain ??= month.canvas(size.pixelRatio, { grid: false, pieces: "plain" });
      onPage.looseColoured ??= month.canvas(size.pixelRatio, { grid: false, pieces: "coloured" });
      const density = size.pixelRatio;
      for (const [picture, share] of [[onPage.loosePlain, coloured < 1 ? 1 : 0], [onPage.looseColoured, coloured]] as const) {
        if (share === 0) continue;
        for (const { piece, pose } of gliding) {
          if (pose.shows === 0) continue;
          brush.globalAlpha = share * pose.shows;
          const [left, down] = [(pose.x - home.x) / scale - piece.width / 2, (pose.y - home.y) / scale - piece.height / 2 - month.titleRow];
          brush.drawImage(picture, piece.x * density, piece.y * density, piece.width * density, piece.height * density,
            x + left * zoom, top + down * zoom, piece.width * zoom, piece.height * zoom);
        }
      }
    } else {
      onPage.plain ??= month.canvas(size.pixelRatio, { grid: true, pieces: "plain" });
      onPage.coloured ??= month.canvas(size.pixelRatio, { grid: true, pieces: "coloured" });
      for (const [picture, share] of [[onPage.plain, coloured < 1 ? 1 : 0], [onPage.coloured, coloured]] as const) {
        if (share === 0) continue;
        brush.globalAlpha = share;
        drawMonth(picture);
      }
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
    const { title } = scene;
    if (share <= 0) return;
    for (const [{ canvas: grid, home }, there] of gridsNow()) {
      const { x, y } = placeOf(round, home);
      brush.globalAlpha = share * there;
      brush.drawImage(grid, x, y, grid.width / size.pixelRatio, grid.height / size.pixelRatio);
    }
    const { x, y } = placeOf(round);
    brush.globalAlpha = share;
    brush.drawImage(title, x, y, title.width / size.pixelRatio, title.height / size.pixelRatio);
    brush.globalAlpha = 1;
  }

  function drawInPlace(layer: ReturnType<typeof piecesInPlace>, { x, y }: Spot, wanted: ReadonlySet<Piece>) {
    layer.hold(wanted);
    if (wanted.size > 0) brush.drawImage(layer.canvas, x, y, layer.canvas.width / size.pixelRatio, layer.canvas.height / size.pixelRatio);
  }

  /** Draws a piece where it is: as it is in the month, and over that, by how loose it is, as a piece on its own. */
  function drawPiece(on: typeof brush, piece: Piece, { x, y, angle, loose, shows }: Pick<Pose, "x" | "y" | "angle" | "loose" | "shows">) {
    const { month, scale, density, pieces } = scene;
    const [width, height] = [piece.width * scale, piece.height * scale];
    on.save();
    on.translate(x, y);
    on.rotate(angle);
    on.globalAlpha = shows;
    if (loose < 1) on.drawImage(pieces, piece.x * density, piece.y * density, piece.width * density, piece.height * density, -width / 2, -height / 2, width, height);
    if (loose > 0) {
      const sprite = scene.loose.get(piece) ?? month.loosePiece(piece, density);
      scene.loose.set(piece, sprite);
      const { canvas: { width: across, height: down }, room } = sprite;
      on.globalAlpha = loose * shows;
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
    for (const fall of lying.slice(heap.holds.length)) drawPiece(heap.brush, month.pieces[fall.index], { ...fall.rest, loose: 1, shows: 1 });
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
      if (pose.changes) {
        stillOnes = false;
        (pose.state === "flying" || pose.state === "home" ? flying : moving).push([fall, pose]);
      } else if (pose.state === "standing") standing.add(month.pieces[fall.index]);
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
      grids.now.onPage = undefined;
      if (grids.before) grids.before.onPage = undefined;
      const { round, time } = roundAt(shown);
      drawRound(round, time);
    }
  }

  /** For how many of its seconds a theme has been giving way to the next. */
  function givenWay({ at, done, slowsFor }: NonNullable<typeof fading>) {
    const since = shownAt - at;
    return done + Math.max(0, since - slowsFor) + Math.min(since, slowsFor) / themeSlowness;
  }

  /** Goes over to a theme, slowly if it is another. */
  function turnTo(next: ScreensaverTheme) {
    if (next.name !== theme.name) fading = { theme, scene, grids, bigClock, veil: pictureCanvas(size.width, size.height, size.pixelRatio), at: shownAt, done: 0, slowsFor: 0 };
    theme = next;
    repaint();
  }

  return {
    frame(time) {
      shownAt = time / 1000;
      shown = pace.momentAt(shownAt);
      if (fading && givenWay(fading) >= themeLasts) fading = undefined;
      // One theme after the other: two that change places in quick succession would flash.
      if (!fading && wanted !== theme) turnTo(wanted);
      inEachTheme(() => {
        followGrid();
        drawMoment();
      });
      if (fading) {
        brush.setTransform(1, 0, 0, 1, 0, 0);
        brush.globalAlpha = 1 - eased(givenWay(fading) / themeLasts);
        const { canvas: veil } = fading.veil;
        brush.drawImage(veil, 0, 0, veil.width, veil.height);
        brush.globalAlpha = 1;
      }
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
      // The round as it was planned for the calendar until now.
      inEachTheme(() => roundOf(roundAt(shown).round));
      data = changed;
      // The colours of whoever is new in it. Another theme waits for the next frame.
      theme = wanted.name === theme.name ? wanted : theme;
      pace = paceOf(data, { pace, second: shownAt });
      stood = { until: shown, lasts: glideLasts / pace.slownessAt(shown), ...standsAt(shown) };
      inEachTheme(changeScene);
      if (fading) Object.assign(fading, { at: shownAt, done: givenWay(fading), slowsFor: themeSlowsFor });
    },
    clock(next) {
      now = next;
      inEachTheme(() => {
        bigClock = paintBigClock();
        scene.title = paintTitle(scene.month, scene.density);
      });
    },
    resize(next, place) {
      size = next;
      data = { ...data, place };
      canvas.width = Math.round(size.width * size.pixelRatio);
      canvas.height = Math.round(size.height * size.pixelRatio);
      if (fading) fading.veil = pictureCanvas(size.width, size.height, size.pixelRatio);
      inEachTheme(() => {
        scene = setScene();
        grids = { now: scene.grid, at: 0 };
        bigClock = paintBigClock();
      });
      stood = { until: -Infinity, lasts: glideLasts, scale: scene.scale, home: scene.home };
    },
    theme(next) {
      wanted = next;
    },
    stop() {
      scene.loose.clear();
      scene.rounds.clear();
    },
  };
}
