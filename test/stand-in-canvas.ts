// A canvas for Node tests: it draws what a screensaver draws, coarsely and without a browser. Every pixel is there, so
// that a test can compare two pictures or measure how the light of one changes, and every word keeps its place and
// how much of it shows, from canvas to canvas, so that a test can say where a date or an entry is on the screen.
// Words are bars of their colour, or strokes where there are pixels enough for them; corners are square, and shadows
// are not drawn. A screen of full size need not have every pixel: see `every` in onStandInScreen.
import type { Brush, PaintedCanvas, RunningScreensaver, ScreensaverStart, ScreenSize } from "../src/browser/screensaver.ts";

type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];
type Colour = [r: number, g: number, b: number, a: number];
/** Words on a canvas: the point they were written from, in the canvas's own pixels, and their share of full strength. */
export type Words = { text: string; x: number; y: number; alpha: number; colour: string };
type Spot = { x: number; y: number };
type Inside = (x: number, y: number) => boolean;

const times = ([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix =>
  [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
const at = ([a, b, c, d, e, f]: Matrix, x: number, y: number) => [a * x + c * y + e, b * x + d * y + f] as const;
function inverse([a, b, c, d, e, f]: Matrix): Matrix {
  const size = a * d - b * c;
  return [d / size, -b / size, -c / size, a / size, (c * f - d * e) / size, (b * e - a * f) / size];
}

/** The colours that have been read. There are few, and each is asked for thousands of times. */
const colours = new Map<string, Colour>();
function colourOf(value: string): Colour {
  const known = colours.get(value);
  if (known) return known;
  const [, hex, opacity = "ff"] = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value) ?? [];
  if (!hex) throw new Error(`The stand-in canvas does not know the colour ${value}`);
  const share = parseInt(opacity, 16) / 255;
  // Already multiplied by its opacity.
  const colour = [0, 2, 4].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255 * share).concat(share) as Colour;
  colours.set(value, colour);
  return colour;
}

class Gradient {
  #stops: number[] = [];
  /** Of each stop its offset and the four numbers of its colour, in one row: a list for each takes most of a test's time. */
  stops = new Float64Array(0);
  line: number[];
  /** A radial one, from a middle out to so far from it, has three numbers. */
  constructor(...line: number[]) { this.line = line; }
  addColorStop(offset: number, colour: string) { this.#stops.push(offset, ...colourOf(colour)); }
  /** It has all of its stops. */
  complete() {
    this.stops = Float64Array.from(this.#stops);
    return this;
  }
  /** The middle of a radial one, and how far from it the last stop is, where that has no colour: there is nothing to lay further out. */
  roundIt() {
    const { stops, line } = this;
    return line.length === 3 && stops.at(-1) === 0 ? { x: line[0], y: line[1], radius: (stops.at(-5) ?? 0) * line[2] } : undefined;
  }
  /** Puts the four numbers of its colour at a point where they are wanted. */
  colourAt(x: number, y: number, colour: Float64Array) {
    const { stops, line } = this;
    const [x0, y0, x1] = [line[0], line[1], line[2]];
    let share = 0;
    if (line.length === 3) share = Math.sqrt((x - x0) * (x - x0) + (y - y0) * (y - y0)) / x1;
    else {
      const [alongX, alongY] = [x1 - x0, line[3] - y0];
      share = ((x - x0) * alongX + (y - y0) * alongY) / (alongX * alongX + alongY * alongY);
    }
    let next = 0;
    while (next < stops.length && !(stops[next] >= share)) next += 5;
    // Before the first stop and after the last one it is as at that stop.
    const to = next === stops.length ? next - 5 : next;
    const from = next === 0 ? 0 : next - 5;
    const way = stops[to] === stops[from] ? 1 : (share - stops[from]) / (stops[to] - stops[from]);
    for (let channel = 0; channel < 4; channel++) colour[channel] = stops[from + 1 + channel] + (stops[to + 1 + channel] - stops[from + 1 + channel]) * way;
  }
}
/** Lays a colour, already multiplied by its opacity, over a pixel. */
function lay(pixels: Uint8ClampedArray, index: number, r: number, g: number, b: number, a: number, share: number) {
  const under = 1 - a / 255 * share;
  pixels[index] = r * share + pixels[index] * under;
  pixels[index + 1] = g * share + pixels[index + 1] * under;
  pixels[index + 2] = b * share + pixels[index + 2] * under;
  pixels[index + 3] = a * share + pixels[index + 3] * under;
}

const freshState = {
  matrix: [1, 0, 0, 1, 0, 0] as Matrix, clips: [] as { matrix: Matrix; box: readonly number[]; inside: Inside }[],
  fillStyle: "#000000" as unknown, strokeStyle: "#000000" as unknown, lineWidth: 1, globalAlpha: 1, globalCompositeOperation: "source-over",
  font: "10px sans-serif", letterSpacing: "0px", textAlign: "left", textBaseline: "alphabetic", shadowColor: "", shadowBlur: 0, shadowOffsetY: 0,
};

/**
 * The part of a row of pixels, from one to before another, in which a number that starts at `first` and grows by `step`
 * a pixel can be from `least` to `most`. A pixel too many is left on both sides, for the pixel's own look to decide.
 */
function within(from: number, to: number, first: number, step: number, least: number, most: number): readonly [from: number, to: number] {
  if (Math.abs(step) < 1e-9) return [from, to];
  const [one, other] = [(least - first) / step, (most - first) / step];
  return [Math.max(from, Math.ceil(Math.min(one, other)) - 1), Math.min(to, Math.floor(Math.max(one, other)) + 2)];
}

/** The screen in use, the last one that was started: canvases of its size are only ever laid on it whole, so that all can leave out the same pixels. */
let screen = { width: 0, height: 0, every: 1 };

/** Does work whose canvases have words and no pixels, for a test that starts no screensaver. */
export function withWordsAlone<Result>(work: () => Result): Result {
  return onScreen({ ...screen, every: Infinity }, work);
}

/** Does work whose canvases have all their pixels, whatever the last screensaver was started with: all test files of a group share one process. */
export function withEveryPixel<Result>(work: () => Result): Result {
  return onScreen({ width: 0, height: 0, every: 1 }, work);
}

function onScreen<Result>(other: typeof screen, work: () => Result): Result {
  const before = screen;
  screen = other;
  try {
    return work();
  } finally {
    screen = before;
  }
}

export class StandInCanvas implements PaintedCanvas {
  /** Four numbers for each pixel that is kept, from 0 to 255, the colour already multiplied by its opacity. */
  pixels = new Uint8ClampedArray(0);
  /** The same, a pixel to a number. */
  whole = new Uint32Array(0);
  words: Words[] = [];
  /** Filled from edge to edge, so that a picture of it hides what is under it. */
  opaque = false;
  /** One pixel is kept of so many across, and down. */
  every = 1;
  /** How many pixels are kept in a row, and how many rows. */
  across = 0;
  down = 0;
  #width = 0;
  #height = 0;
  #brush: Brush | undefined;

  constructor(width: number, height: number) {
    [this.#width, this.#height] = [width, height];
    this.#clear();
  }
  // As in a browser, a canvas given a size is empty, with a brush as new.
  #clear() {
    this.every = screen.every === Infinity || this.#width === screen.width && this.#height === screen.height ? screen.every : 1;
    [this.across, this.down] = [Math.floor(this.#width / this.every), Math.floor(this.#height / this.every)];
    this.pixels = new Uint8ClampedArray(this.across * this.down * 4);
    this.whole = new Uint32Array(this.pixels.buffer);
    this.words = [];
  }
  get width() { return this.#width; }
  set width(width) { this.#width = width; this.#clear(); }
  get height() { return this.#height; }
  set height(height) { this.#height = height; this.#clear(); }
  getContext() { return this.#brush ??= this.#newBrush(); }

  /** The words that show at least `share` of themselves, with their place in CSS px. */
  shown(pixelRatio: number, share = 0.5) {
    return this.words.filter(({ alpha }) => alpha >= share).map(({ text, x, y }) => ({ text, x: x / pixelRatio, y: y / pixelRatio }));
  }

  #newBrush(): Brush {
    const canvas = this; // for the brush, whose methods have a `this` of their own
    let state = { ...freshState };
    const saved: (typeof state)[] = [];
    let path: { inside: Inside | undefined; box: [number, number, number, number]; matrix: Matrix } | undefined;

    /**
     * The pixels, by row and column, whose middles can be in a box of the brush's own space and in the clips. `exact`
     * when all of these stand straight: then every one of them is.
     */
    function reach(matrix: Matrix, [left, top, right, bottom]: readonly number[]) {
      const { every, across, down } = canvas;
      const range = { fromX: 0, toX: across, fromY: 0, toY: down };
      let exact = true;
      for (const { matrix: of, box } of [{ matrix, box: [left, top, right, bottom] }, ...state.clips]) {
        const corners = [at(of, box[0], box[1]), at(of, box[2], box[1]), at(of, box[0], box[3]), at(of, box[2], box[3])];
        const [xs, ys] = [corners.map(([x]) => x / every), corners.map(([, y]) => y / every)];
        range.fromX = Math.max(range.fromX, Math.ceil(Math.min(...xs) - 0.5));
        range.toX = Math.min(range.toX, Math.ceil(Math.max(...xs) - 0.5));
        range.fromY = Math.max(range.fromY, Math.ceil(Math.min(...ys) - 0.5));
        range.toY = Math.min(range.toY, Math.ceil(Math.max(...ys) - 0.5));
        exact &&= of[1] === 0 && of[2] === 0;
      }
      // Those that stand straight have limited the pixels already.
      return { ...range, exact, turnedClips: state.clips.filter(({ matrix: of }) => of[1] !== 0 || of[2] !== 0) };
    }

    /** Lays a colour, or nothing, over every pixel whose middle is in a box of the brush's own space. In a `hollow` one there is nothing to lay. */
    function paint(matrix: Matrix, box: readonly number[], inside: Inside | undefined, style: Colour | Gradient, hollow?: readonly number[]) {
      const { pixels, every, across } = canvas;
      if (pixels.length === 0) return;
      const { fromX, toX, fromY, toY, exact, turnedClips } = reach(matrix, box);
      const [left, top, right, bottom] = box;
      const [a, b, c, d, e, f] = inverse(matrix);
      const { globalAlpha, globalCompositeOperation: mode } = state;
      if (exact && !inside && !(style instanceof Gradient) && style[3] * globalAlpha === 1 && mode === "source-over") {
        const [r, g, b] = new Uint8ClampedArray(style.map((channel) => channel * 255));
        for (let y = fromY; y < toY && fromX < toX; y++) canvas.whole.fill((255 << 24 | b << 16 | g << 8 | r) >>> 0, y * across + fromX, y * across + toX);
        return;
      }
      const fades = mode === "destination-in";
      // Of an outline that stands straight, the pixels well within it are passed over in one step.
      const middle = hollow && exact && hollow[0] < hollow[2] && hollow[1] < hollow[3] ? reach(matrix, hollow) : { fromX: 0, toX: 0, fromY: 0, toY: 0 };
      const gradient = style instanceof Gradient ? style : undefined;
      const colour = Float64Array.from(style instanceof Gradient ? [0, 0, 0, 0] : style);
      const round = gradient?.roundIt();
      // One that goes straight down has one colour in a row.
      const inRows = exact && gradient?.line.length === 4 && gradient.line[0] === gradient.line[2];
      for (let y = fromY; y < toY; y++) {
        const passed = y > middle.fromY && y < middle.toY - 1 && middle.toX - middle.fromX > 2;
        const py = (y + 0.5) * every;
        if (inRows) gradient?.colourAt(gradient.line[0], d * py + f, colour);
        let [startX, endX] = exact ? [fromX, toX] : inRow(fromX, toX, a * 0.5 * every + c * py + e, a * every, left, right, b * 0.5 * every + d * py + f, b * every, top, bottom);
        if (round && exact && !fades) {
          const half = Math.sqrt(Math.max(0, round.radius ** 2 - (d * py + f - round.y) ** 2));
          [startX, endX] = within(startX, endX, a * 0.5 * every + e, a * every, round.x - half, round.x + half);
        }
        for (let x = startX; x < endX; x++) {
          if (passed && x === middle.fromX + 1) x = middle.toX - 1;
          const px = (x + 0.5) * every;
          const ownX = a * px + c * py + e;
          const ownY = b * px + d * py + f;
          if (!exact && (ownX < left || ownX >= right || ownY < top || ownY >= bottom)) continue;
          if (inside && !inside(ownX, ownY)) continue;
          if (turnedClips.length > 0 && !turnedClips.every(({ inside }) => inside(px, py))) continue;
          if (!inRows) gradient?.colourAt(ownX, ownY, colour);
          if (colour[3] === 0 && !fades) continue;
          const index = (y * across + x) * 4;
          if (fades) for (let channel = 0; channel < 4; channel++) pixels[index + channel] *= colour[3] * globalAlpha;
          else lay(pixels, index, colour[0] * 255, colour[1] * 255, colour[2] * 255, colour[3] * 255, globalAlpha);
        }
      }
    }
    /** The part of a row of pixels that can be in a turned box, by where the row starts in the box's own space and how far it goes with each pixel. */
    function inRow(from: number, to: number, x: number, stepX: number, left: number, right: number, y: number, stepY: number, top: number, bottom: number) {
      const [start, end] = within(from, to, x, stepX, left, right);
      return within(start, end, y, stepY, top, bottom);
    }
    /** Lays a part of a picture over a box. Most of the time that a test takes goes by in here. */
    function paintPicture(image: StandInCanvas, [fromX, fromY, fromWidth, fromHeight]: number[], [left, top, width, height]: number[]) {
      const { pixels, every, across } = canvas;
      if (pixels.length === 0) return;
      const { matrix, globalAlpha } = state;
      const range = reach(matrix, [left, top, left + width, top + height]);
      const [a, b, c, d, e, f] = inverse(matrix);
      const [zoomX, zoomY] = [fromWidth / width / image.every, fromHeight / height / image.every];
      const [startX, startY] = [fromX / image.every, fromY / image.every];
      const [source, sourceWhole, whole] = [image.pixels, image.whole, canvas.whole];
      const { exact, turnedClips } = range;
      const [lastColumn, lastRow] = [image.across - 1, image.down - 1];
      const columnAt = (ownX: number) => Math.min(lastColumn, Math.max(0, Math.floor(startX + ownX * zoomX)));
      const rowAt = (ownY: number) => Math.min(lastRow, Math.max(0, Math.floor(startY + ownY * zoomY))) * image.across;
      /** Lays pixel `at` of the picture over one of the canvas. */
      function put(at: number, onto: number) {
        const opacity = source[at * 4 + 3];
        if (globalAlpha === 1 && opacity === 255) whole[onto] = sourceWhole[at];
        else if (opacity > 0) lay(pixels, onto * 4, source[at * 4], source[at * 4 + 1], source[at * 4 + 2], opacity, globalAlpha);
      }
      if (exact) {
        // Every row takes the same columns.
        const columns = Int32Array.from({ length: Math.max(0, range.toX - range.fromX) }, (_, index) => columnAt(a * ((range.fromX + index + 0.5) * every) + e - left));
        for (let y = range.fromY; y < range.toY; y++) {
          const row = rowAt(d * ((y + 0.5) * every) + f - top);
          for (let index = 0; index < columns.length; index++) {
            const at = row + columns[index];
            // Most of a layer has nothing on it.
            if (sourceWhole[at] !== 0) put(at, y * across + range.fromX + index);
          }
        }
        return;
      }
      for (let y = range.fromY; y < range.toY; y++) {
        const py = (y + 0.5) * every;
        const [start, end] = inRow(range.fromX, range.toX, a * 0.5 * every + c * py + e - left, a * every, 0, width, b * 0.5 * every + d * py + f - top, b * every, 0, height);
        for (let x = start; x < end; x++) {
          const px = (x + 0.5) * every;
          const ownX = a * px + c * py + e - left;
          const ownY = b * px + d * py + f - top;
          if (ownX < 0 || ownX >= width || ownY < 0 || ownY >= height) continue;
          if (turnedClips.length > 0 && !turnedClips.every(({ inside }) => inside(px, py))) continue;
          put(rowAt(ownY) + columnAt(ownX), y * across + x);
        }
      }
    }
    const colourer = (style: unknown) => style instanceof Gradient ? style.complete() : colourOf(String(style));
    const coverOf = (matrix: Matrix, [left, top, right, bottom]: number[]) => {
      const [[x0, y0], [x1, y1]] = [at(matrix, left, top), at(matrix, right, bottom)];
      if (matrix[1] === 0 && matrix[2] === 0) return ({ x, y }: Spot) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
      const back = inverse(matrix);
      return ({ x, y }: Spot) => {
        const [ownX, ownY] = at(back, x, y);
        return ownX >= left && ownX <= right && ownY >= top && ownY <= bottom;
      };
    };
    const boxPath = (x: number, y: number, width: number, height: number) => { path = { inside: undefined, box: [x, y, x + width, y + height], matrix: state.matrix }; };
    const fontSize = () => Number(/([\d.]+)px/.exec(state.font)?.[1]);

    const drawing = {
      save() { saved.push({ ...state }); },
      restore() { state = saved.pop() ?? state; },
      setTransform(...matrix: Matrix) { state.matrix = matrix; },
      translate(x: number, y: number) { state.matrix = times(state.matrix, [1, 0, 0, 1, x, y]); },
      rotate(angle: number) { state.matrix = times(state.matrix, [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0]); },
      scale(x: number, y: number) { state.matrix = times(state.matrix, [x, 0, 0, y, 0, 0]); },
      beginPath() { path = undefined; },
      rect: boxPath,
      roundRect: boxPath,
      arc(x: number, y: number, radius: number) {
        path = { inside: (px, py) => Math.hypot(px - x, py - y) <= radius, box: [x - radius, y - radius, x + radius, y + radius], matrix: state.matrix };
      },
      clip() {
        if (!path) return;
        const { box, matrix } = path;
        const [left, top, right, bottom] = box;
        const back = inverse(matrix);
        const inside: Inside = (px, py) => {
          const [x, y] = at(back, px, py);
          return x >= left && x < right && y >= top && y < bottom;
        };
        state.clips = [...state.clips, { matrix, box, inside }];
      },
      fill() { if (path) paint(path.matrix, path.box, path.inside, colourer(state.fillStyle)); },
      stroke() {
        if (!path) return;
        const { box: [left, top, right, bottom], matrix } = path;
        const half = state.lineWidth / 2;
        paint(matrix, [left - half, top - half, right + half, bottom + half],
          (x, y) => x < left + half || x > right - half || y < top + half || y > bottom - half, colourer(state.strokeStyle), [left + half, top + half, right - half, bottom - half]);
      },
      fillRect(x: number, y: number, width: number, height: number) {
        const box = [x, y, x + width, y + height];
        const colourAt = colourer(state.fillStyle);
        if (state.globalCompositeOperation === "destination-in") canvas.words = canvas.words.map((words) => ({ ...words, alpha: words.alpha * state.globalAlpha }));
        else if (state.globalAlpha === 1) {
          const covered = coverOf(state.matrix, box);
          const all = covered({ x: 0, y: 0 }) && covered({ x: canvas.width, y: canvas.height });
          // Words that hang over the edge go with the rest.
          canvas.words = all ? [] : canvas.words.filter((words) => !covered(words));
          canvas.opaque ||= all;
        }
        paint(state.matrix, box, undefined, colourAt);
      },
      clearRect(x: number, y: number, width: number, height: number) {
        const box = [x, y, x + width, y + height];
        const covered = coverOf(state.matrix, box);
        canvas.words = canvas.words.filter((words) => !covered(words));
        const kept = (edge: number) => Math.max(0, Math.round(edge / canvas.every));
        const [fromX, fromY] = at(state.matrix, x, y).map(kept);
        const [toX, toY] = at(state.matrix, x + width, y + height).map(kept);
        for (let row = fromY; row < Math.min(toY, canvas.down); row++) {
          canvas.pixels.fill(0, (row * canvas.across + fromX) * 4, (row * canvas.across + Math.min(toX, canvas.across)) * 4);
        }
      },
      fillText(text: string, x: number, y: number) {
        const { width } = drawing.measureText(text);
        const left = state.textAlign === "center" ? x - width / 2 : state.textAlign === "right" ? x - width : x;
        const colour = colourer(state.fillStyle);
        if (colour instanceof Gradient) throw new Error("The stand-in canvas writes in one colour");
        const size = fontSize();
        const [r, g, b] = colour;
        const box = [left, y - 0.72 * size, left + width, y];
        // Small letters are a third of their line in one tone. Larger ones have strokes, down and across, much like an R's:
        // they have as many edges as Firefox's letters, along a line and across it (docs/adr/0025).
        const stroke = (ownX: number, ownY: number) => {
          const [along, down] = [(ownX - left) / size % 0.54, (ownY - y) / size + 0.72];
          return along < 0.13 || along < 0.44 && down < 0.44 && (along >= 0.31 || down < 0.13 || down >= 0.31);
        };
        if (size * Math.hypot(state.matrix[0], state.matrix[1]) < 5) paint(state.matrix, box, undefined, [r * 0.35, g * 0.35, b * 0.35, 0.35]);
        else paint(state.matrix, box, stroke, colour);
        const [px, py] = at(state.matrix, left, y);
        if ((screen.every === 1 || screen.every === Infinity) && state.clips.every(({ inside }) => inside(px, py))) canvas.words.push({ text, x: px, y: py, alpha: state.globalAlpha, colour: String(state.fillStyle) });
      },
      measureText(text: string) { return { width: [...text].length * fontSize() * 0.54 }; },
      getImageData(x: number, y: number, width: number, height: number) {
        // Only whole rows of a canvas that is not a screen: one with words alone has no pixels to give.
        if (x || width !== canvas.width) throw new Error("The stand-in canvas is read by whole rows");
        const from = Math.min(y, canvas.down) * canvas.across * 4;
        const { pixels } = canvas;
        const data = new Uint8ClampedArray(Math.min(height, canvas.down - Math.min(y, canvas.down)) * canvas.across * 4);
        // A browser gives the colours as they are, not multiplied by their opacity.
        for (let index = 0; index < data.length; index += 4) {
          const opacity = data[index + 3] = pixels[from + index + 3];
          for (let channel = index; channel < index + 3; channel++) data[channel] = opacity === 255 ? pixels[from + channel] : pixels[from + channel] * 255 / (opacity || 1);
        }
        return { width: canvas.across, height: data.length / 4 / Math.max(1, canvas.across), data };
      },
      createLinearGradient: (...line: [number, number, number, number]) => new Gradient(...line),
      createRadialGradient: (x: number, y: number, _from: number, _x: number, _y: number, radius: number) => new Gradient(x, y, radius),
      drawImage(image: PaintedCanvas, ...where: number[]) {
        if (!(image instanceof StandInCanvas)) throw new Error("The stand-in canvas draws only its own kind");
        const [fromX, fromY, fromWidth, fromHeight, x, y, width, height] = where.length === 4 ? [0, 0, image.width, image.height, ...where] : where;
        const [zoomX, zoomY] = [fromWidth / width, fromHeight / height];
        paintPicture(image, [fromX, fromY, fromWidth, fromHeight], [x, y, width, height]);
        if (image.opaque) {
          const box = [x, y, x + width, y + height];
          const covered = coverOf(state.matrix, box);
          canvas.opaque ||= state.globalAlpha === 1 && covered({ x: 0, y: 0 }) && covered({ x: canvas.width, y: canvas.height });
          // As with a fill: nothing is left of what was written off its edges either.
          if (state.globalAlpha === 1 && covered({ x: 0, y: 0 }) && covered({ x: canvas.width, y: canvas.height })) canvas.words = [];
          canvas.words = canvas.words.map((words) => covered(words) ? { ...words, alpha: words.alpha * (1 - state.globalAlpha) } : words).filter(({ alpha }) => alpha > 0);
        }
        const [a, b, c, d, e, f] = state.matrix;
        for (const words of image.words) {
          if (words.x < fromX || words.x > fromX + fromWidth || words.y < fromY || words.y > fromY + fromHeight) continue;
          const [ownX, ownY] = [x + (words.x - fromX) / zoomX, y + (words.y - fromY) / zoomY];
          const [px, py] = [a * ownX + c * ownY + e, b * ownX + d * ownY + f];
          if (state.clips.every(({ inside }) => inside(px, py))) canvas.words.push({ text: words.text, x: px, y: py, alpha: words.alpha * state.globalAlpha, colour: words.colour });
        }
      },
    };
    const settings = Object.fromEntries(Object.keys(freshState).map((name) => [name, {
      get: () => state[name as keyof typeof state],
      // What is saved is a copy, so this one can be changed.
      set(value: unknown) { (state as Record<string, unknown>)[name] = value; },
    }]));
    return Object.defineProperties(drawing, settings) as unknown as Brush;
  }
}

/** The canvas of a stand-in screen, for a picture that something else starts. See onStandInScreen. */
export function standInScreen(size: ScreenSize, every = 1) {
  Object.assign(globalThis, { OffscreenCanvas: StandInCanvas });
  const [width, height] = [size.width, size.height].map((length) => Math.round(length * size.pixelRatio));
  screen = { width, height, every };
  return new StandInCanvas(width, height);
}

/**
 * Runs a screensaver on a stand-in screen, `pixelRatio` of its pixels to a CSS px, with stand-ins for the canvases it
 * makes. With `every`, one of so many of the screen's pixels is kept across, and down, and no words: each is what it is
 * on the whole screen, so that a share of them is that share of the screen, in full detail and in little time. With
 * `Infinity` there are words and no pixels. Two screens in use at once are of the same size and keep the same.
 */
export function onStandInScreen<Running extends RunningScreensaver>(screensaver: { start(options: ScreensaverStart): Running }, { size, every = 1, replaces = false, ...options }: Omit<ScreensaverStart, "canvas" | "notice" | "moved" | "replaces"> & { every?: number; replaces?: boolean }) {
  const canvas = standInScreen(size, every);
  const running = screensaver.start({ canvas, size, ...options, notice: { shown: false }, replaces, moved() {} });
  return { canvas, running, words: (share?: number) => canvas.shown(size.pixelRatio, share) };
}
