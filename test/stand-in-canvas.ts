// A canvas for Node tests: it draws what a screensaver draws, coarsely and without a browser. Every pixel is there, so
// that a test can compare two pictures or measure how the light of one changes, and every word keeps its place and
// how much of it shows, from canvas to canvas, so that a test can say where a date or an entry is on the screen.
// Words are bars of their colour, or strokes where there are pixels enough for them; corners are square, and shadows
// are not drawn. A screen of full size need not have every pixel: see `every` in onStandInScreen.
import type { Brush, PaintedCanvas, RunningScreensaver, ScreensaverStart } from "../src/browser/screensaver.ts";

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

function colourOf(value: string): Colour {
  const [, hex, opacity = "ff"] = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value) ?? [];
  const share = parseInt(opacity, 16) / 255;
  // Already multiplied by its opacity.
  if (hex) return [0, 2, 4].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255 * share).concat(share) as Colour;
  throw new Error(`The stand-in canvas does not know the colour ${value}`);
}

class Gradient {
  stops: [number, Colour][] = [];
  line: number[];
  #colour: Colour = [0, 0, 0, 0];
  /** A radial one, from a middle out to so far from it, has three numbers. */
  constructor(...line: number[]) { this.line = line; }
  addColorStop(offset: number, colour: string) { this.stops.push([offset, colourOf(colour)]); }
  /** The colour at a point, good until the next is asked for: a new one for each pixel takes most of a test's time. */
  colourAt(x: number, y: number): Colour {
    const { stops, line } = this;
    const [x0, y0, x1, y1] = line;
    const share = line.length === 3 ? Math.hypot(x - x0, y - y0) / x1 : ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / ((x1 - x0) ** 2 + (y1 - y0) ** 2);
    let after = 0;
    while (after < stops.length && !(stops[after][0] >= share)) after++;
    if (after === 0 || after === stops.length) return stops[after === 0 ? 0 : after - 1][1];
    const [before, next] = [stops[after - 1], stops[after]];
    const way = next[0] === before[0] ? 1 : (share - before[0]) / (next[0] - before[0]);
    for (let channel = 0; channel < 4; channel++) this.#colour[channel] = before[1][channel] + (next[1][channel] - before[1][channel]) * way;
    return this.#colour;
  }
}

const freshState = {
  matrix: [1, 0, 0, 1, 0, 0] as Matrix, clips: [] as { matrix: Matrix; box: readonly number[]; inside: Inside }[],
  fillStyle: "#000000" as unknown, strokeStyle: "#000000" as unknown, lineWidth: 1, globalAlpha: 1, globalCompositeOperation: "source-over",
  font: "10px sans-serif", letterSpacing: "0px", textAlign: "left", textBaseline: "alphabetic", shadowColor: "", shadowBlur: 0, shadowOffsetY: 0,
};

/** The screen in use, the last one that was started: canvases of its size are only ever laid on it whole, so that all can leave out the same pixels. */
let screen = { width: 0, height: 0, every: 1 };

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
      return { ...range, exact };
    }

    /** Lays a colour, or nothing, over every pixel whose middle is in a box of the brush's own space. In a `hollow` one there is nothing to lay. */
    function paint(matrix: Matrix, box: readonly number[], inside: Inside | undefined, colourAt: Colour | ((x: number, y: number) => Colour), hollow?: readonly number[]) {
      const { pixels, every, across } = canvas;
      if (pixels.length === 0) return;
      const { fromX, toX, fromY, toY, exact } = reach(matrix, box);
      const [left, top, right, bottom] = box;
      const [a, b, c, d, e, f] = inverse(matrix);
      const { globalAlpha, globalCompositeOperation: mode, clips } = state;
      if (exact && !inside && typeof colourAt !== "function" && colourAt[3] * globalAlpha === 1 && mode === "source-over") {
        const [r, g, b] = new Uint8ClampedArray(colourAt.map((channel) => channel * 255));
        for (let y = fromY; y < toY && fromX < toX; y++) canvas.whole.fill((255 << 24 | b << 16 | g << 8 | r) >>> 0, y * across + fromX, y * across + toX);
        return;
      }
      // Of an outline that stands straight, the pixels well within it are passed over in one step.
      const within = hollow && exact && hollow[0] < hollow[2] && hollow[1] < hollow[3] ? reach(matrix, hollow) : { fromX: 0, toX: 0, fromY: 0, toY: 0 };
      for (let y = fromY; y < toY; y++) {
        const passed = y > within.fromY && y < within.toY - 1 && within.toX - within.fromX > 2;
        for (let x = fromX; x < toX; x++) {
          if (passed && x === within.fromX + 1) x = within.toX - 1;
          const px = (x + 0.5) * every;
          const py = (y + 0.5) * every;
          const ownX = a * px + c * py + e;
          const ownY = b * px + d * py + f;
          if (!exact && (ownX < left || ownX >= right || ownY < top || ownY >= bottom)) continue;
          if (inside && !inside(ownX, ownY)) continue;
          if (!exact && !clips.every(({ inside }) => inside(px, py))) continue;
          const colour = typeof colourAt === "function" ? colourAt(ownX, ownY) : colourAt;
          if (colour[3] === 0 && mode === "source-over") continue;
          const index = (y * across + x) * 4;
          if (mode === "destination-in") for (let channel = 0; channel < 4; channel++) pixels[index + channel] *= colour[3] * globalAlpha;
          else lay(pixels, index, colour[0] * 255, colour[1] * 255, colour[2] * 255, colour[3] * 255, globalAlpha);
        }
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
    /** Lays a part of a picture over a box. Most of the time that a test takes goes by in here. */
    function paintPicture(image: StandInCanvas, [fromX, fromY, fromWidth, fromHeight]: number[], [left, top, width, height]: number[]) {
      const { pixels, every, across } = canvas;
      if (pixels.length === 0) return;
      const { matrix, globalAlpha, clips } = state;
      const range = reach(matrix, [left, top, left + width, top + height]);
      const [a, b, c, d, e, f] = inverse(matrix);
      const [zoomX, zoomY] = [fromWidth / width / image.every, fromHeight / height / image.every];
      const [startX, startY] = [fromX / image.every, fromY / image.every];
      const source = image.pixels;
      for (let y = range.fromY; y < range.toY; y++) {
        const py = (y + 0.5) * every;
        for (let x = range.fromX; x < range.toX; x++) {
          const px = (x + 0.5) * every;
          const ownX = a * px + c * py + e - left;
          const ownY = b * px + d * py + f - top;
          if (!range.exact && (ownX < 0 || ownX >= width || ownY < 0 || ownY >= height)) continue;
          const column = Math.min(image.across - 1, Math.max(0, Math.floor(startX + ownX * zoomX)));
          const row = Math.min(image.down - 1, Math.max(0, Math.floor(startY + ownY * zoomY)));
          const from = (row * image.across + column) * 4;
          if (source[from + 3] === 0 || (!range.exact && !clips.every(({ inside }) => inside(px, py)))) continue;
          if (globalAlpha === 1 && source[from + 3] === 255) canvas.whole[y * across + x] = image.whole[from / 4];
          else lay(pixels, (y * across + x) * 4, source[from], source[from + 1], source[from + 2], source[from + 3], globalAlpha);
        }
      }
    }
    function colourer(style: unknown): Colour | ((x: number, y: number) => Colour) {
      if (style instanceof Gradient) {
        return (x: number, y: number) => style.colourAt(x, y);
      }
      return colourOf(String(style));
    }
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
        if (typeof colour === "function") throw new Error("The stand-in canvas writes in one colour");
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
        if (screen.every === 1 || screen.every === Infinity) canvas.words.push({ text, x: px, y: py, alpha: state.globalAlpha, colour: String(state.fillStyle) });
      },
      measureText(text: string) { return { width: [...text].length * fontSize() * 0.54 }; },
      getImageData(x: number, y: number, width: number, height: number) {
        // Only whole rows of a canvas that is not a screen: one with words alone has no pixels to give.
        if (x || width !== canvas.width) throw new Error("The stand-in canvas is read by whole rows");
        const from = Math.min(y, canvas.down) * canvas.across * 4;
        const { pixels } = canvas;
        const data = new Uint8ClampedArray(Math.min(height, canvas.down - Math.min(y, canvas.down)) * canvas.across * 4);
        // A browser gives the colours as they are, not multiplied by their opacity.
        for (let index = 0; index < data.length; index++) data[index] = index % 4 === 3 ? pixels[from + index] : pixels[from + index] * 255 / (pixels[from + (index | 3)] || 1);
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
        for (const words of image.words) {
          if (words.x < fromX || words.x > fromX + fromWidth || words.y < fromY || words.y > fromY + fromHeight) continue;
          const [px, py] = at(state.matrix, x + (words.x - fromX) / zoomX, y + (words.y - fromY) / zoomY);
          if (state.clips.every(({ inside }) => inside(px, py))) canvas.words.push({ text: words.text, x: px, y: py, alpha: words.alpha * state.globalAlpha, colour: words.colour });
        }
      },
    };
    const settings = Object.fromEntries(Object.keys(freshState).map((name) => [name, {
      get: () => state[name as keyof typeof state],
      set(value: unknown) { state = { ...state, [name]: value }; },
    }]));
    return Object.defineProperties(drawing, settings) as unknown as Brush;
  }
}

/**
 * Runs a screensaver on a stand-in screen, `pixelRatio` of its pixels to a CSS px, with stand-ins for the canvases it
 * makes. With `every`, one of so many of the screen's pixels is kept across, and down, and no words: each is what it is
 * on the whole screen, so that a share of them is that share of the screen, in full detail and in little time. With
 * `Infinity` there are words and no pixels. Two screens in use at once are of the same size and keep the same.
 */
export function onStandInScreen<Running extends RunningScreensaver>(screensaver: { start(options: ScreensaverStart): Running }, { size, every = 1, replaces = false, ...options }: Omit<ScreensaverStart, "canvas" | "notice" | "moved" | "replaces"> & { every?: number; replaces?: boolean }) {
  Object.assign(globalThis, { OffscreenCanvas: StandInCanvas });
  const [width, height] = [size.width, size.height].map((length) => Math.round(length * size.pixelRatio));
  screen = { width, height, every };
  const canvas = new StandInCanvas(width, height);
  const running = screensaver.start({ canvas, size, ...options, notice: { shown: false }, replaces, moved() {} });
  return { canvas, running, words: (share?: number) => canvas.shown(size.pixelRatio, share) };
}
