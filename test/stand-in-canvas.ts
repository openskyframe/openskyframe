// A canvas for Node tests: it draws what a screensaver draws, coarsely and without a browser. Every pixel is there, so
// that a test can compare two pictures or measure how the light of one changes, and every word keeps its place and
// how much of it shows, from canvas to canvas, so that a test can say where a date or an entry is on the screen.
// Words are bars of their colour, corners are square, and shadows are not drawn.
import type { Brush, PaintedCanvas, Screensaver, ScreensaverStart } from "../src/browser/screensaver.ts";

type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];
type Colour = [r: number, g: number, b: number, a: number];
/** Words on a canvas: the point they were written from, in the canvas's own pixels, and their share of full strength. */
export type Words = { text: string; x: number; y: number; alpha: number };
type Inside = (x: number, y: number) => boolean;

const times = ([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix =>
  [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
const at = ([a, b, c, d, e, f]: Matrix, x: number, y: number) => [a * x + c * y + e, b * x + d * y + f] as const;
function inverse([a, b, c, d, e, f]: Matrix): Matrix {
  const size = a * d - b * c;
  return [d / size, -b / size, -c / size, a / size, (c * f - d * e) / size, (b * e - a * f) / size];
}

function colourOf(value: string): Colour {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)?.[1];
  if (hex) return [0, 2, 4].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255).concat(1) as Colour;
  throw new Error(`The stand-in canvas does not know the colour ${value}`);
}

class Gradient {
  stops: [number, Colour][] = [];
  line: number[];
  constructor(...line: number[]) { this.line = line; }
  addColorStop(offset: number, colour: string) { this.stops.push([offset, colourOf(colour)]); }
  colourAt(x: number, y: number): Colour {
    const [x0, y0, x1, y1] = this.line;
    const share = ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / ((x1 - x0) ** 2 + (y1 - y0) ** 2);
    const after = this.stops.findIndex(([offset]) => offset >= share);
    return (this.stops[Math.max(0, after)] ?? this.stops[0])[1];
  }
}

const freshState = {
  matrix: [1, 0, 0, 1, 0, 0] as Matrix, clips: [] as Inside[],
  fillStyle: "#000000" as unknown, strokeStyle: "#000000" as unknown, lineWidth: 1, globalAlpha: 1, globalCompositeOperation: "source-over",
  font: "10px sans-serif", letterSpacing: "0px", textAlign: "left", textBaseline: "alphabetic", shadowColor: "", shadowBlur: 0, shadowOffsetY: 0,
};

export class StandInCanvas implements PaintedCanvas {
  /** Four numbers for each pixel, from 0 to 1, the colour already multiplied by its opacity. */
  pixels = new Float32Array(0);
  words: Words[] = [];
  /** Filled from edge to edge, so that a picture of it hides what is under it. */
  opaque = false;
  #width = 0;
  #height = 0;
  #brush: Brush | undefined;

  constructor(width: number, height: number) {
    [this.#width, this.#height] = [width, height];
    this.#clear();
  }
  // As in a browser, a canvas given a size is empty, with a brush as new.
  #clear() {
    this.pixels = new Float32Array(this.#width * this.#height * 4);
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
    let path: { inside: Inside; box: [number, number, number, number]; matrix: Matrix } | undefined;

    /** Lays a colour, or nothing, over every pixel whose middle is in a box of the brush's own space. */
    function paint(matrix: Matrix, [left, top, right, bottom]: readonly number[], inside: Inside, colourAt: (x: number, y: number) => Colour) {
      const corners = [at(matrix, left, top), at(matrix, right, top), at(matrix, left, bottom), at(matrix, right, bottom)];
      const range = (axis: 0 | 1, most: number) => {
        const ends = corners.map((corner) => corner[axis]);
        return [Math.max(0, Math.floor(Math.min(...ends))), Math.min(most, Math.ceil(Math.max(...ends)))];
      };
      const [[fromX, toX], [fromY, toY]] = [range(0, canvas.width), range(1, canvas.height)];
      const [a, b, c, d, e, f] = inverse(matrix);
      const { pixels } = canvas;
      const { globalAlpha, globalCompositeOperation: mode, clips } = state;
      for (let y = fromY; y < toY; y++) {
        for (let x = fromX; x < toX; x++) {
          const [px, py] = [x + 0.5, y + 0.5];
          const [ownX, ownY] = [a * px + c * py + e, b * px + d * py + f];
          if (ownX < left || ownX >= right || ownY < top || ownY >= bottom || !inside(ownX, ownY)) continue;
          if (clips.length > 0 && !clips.every((clip) => clip(px, py))) continue;
          const colour = colourAt(ownX, ownY);
          const alpha = colour[3] * globalAlpha;
          const index = (y * canvas.width + x) * 4;
          for (let channel = 0; channel < 4; channel++) {
            const under = pixels[index + channel];
            const over = channel === 3 ? alpha : colour[channel] * globalAlpha;
            pixels[index + channel] = mode === "destination-in" ? under * alpha : over + under * (1 - alpha);
          }
        }
      }
    }
    const everywhere: Inside = () => true;
    function colourer(style: unknown) {
      if (style instanceof Gradient) {
        return (x: number, y: number) => style.colourAt(x, y);
      }
      const colour = colourOf(String(style));
      return () => colour;
    }
    const covers = (matrix: Matrix, [left, top, right, bottom]: number[], { x, y }: Words) => {
      const [ownX, ownY] = at(inverse(matrix), x, y);
      return ownX >= left && ownX <= right && ownY >= top && ownY <= bottom;
    };
    const boxPath = (x: number, y: number, width: number, height: number) => { path = { inside: everywhere, box: [x, y, x + width, y + height], matrix: state.matrix }; };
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
        const { box: [left, top, right, bottom], matrix } = path;
        const back = inverse(matrix);
        state.clips = [...state.clips, (px, py) => {
          const [x, y] = at(back, px, py);
          return x >= left && x < right && y >= top && y < bottom;
        }];
      },
      fill() { if (path) paint(path.matrix, path.box, path.inside, colourer(state.fillStyle)); },
      stroke() {
        if (!path) return;
        const { box: [left, top, right, bottom], matrix } = path;
        const half = state.lineWidth / 2;
        paint(matrix, [left - half, top - half, right + half, bottom + half],
          (x, y) => x < left + half || x > right - half || y < top + half || y > bottom - half, colourer(state.strokeStyle));
      },
      fillRect(x: number, y: number, width: number, height: number) {
        const box = [x, y, x + width, y + height];
        const colourAt = colourer(state.fillStyle);
        if (state.globalCompositeOperation === "destination-in") canvas.words = canvas.words.map((words) => ({ ...words, alpha: words.alpha * state.globalAlpha }));
        else if (state.globalAlpha === 1) {
          canvas.words = canvas.words.filter((words) => !covers(state.matrix, box, words));
          canvas.opaque ||= [[0, 0], [canvas.width, canvas.height]].every(([px, py]) => covers(state.matrix, box, { text: "", x: px, y: py, alpha: 1 }));
        }
        paint(state.matrix, box, everywhere, colourAt);
      },
      clearRect(x: number, y: number, width: number, height: number) {
        const box = [x, y, x + width, y + height];
        canvas.words = canvas.words.filter((words) => !covers(state.matrix, box, words));
        const [fromX, fromY] = at(state.matrix, x, y).map((edge) => Math.max(0, Math.round(edge)));
        const [toX, toY] = at(state.matrix, x + width, y + height).map(Math.round);
        for (let row = fromY; row < Math.min(toY, canvas.height); row++) {
          canvas.pixels.fill(0, (row * canvas.width + fromX) * 4, (row * canvas.width + Math.min(toX, canvas.width)) * 4);
        }
      },
      fillText(text: string, x: number, y: number) {
        const { width } = drawing.measureText(text);
        const left = state.textAlign === "center" ? x - width / 2 : state.textAlign === "right" ? x - width : x;
        // Letters cover about a third of their line.
        const [r, g, b] = colourer(state.fillStyle)(0, 0);
        paint(state.matrix, [left, y - 0.72 * fontSize(), left + width, y], everywhere, () => [r * 0.35, g * 0.35, b * 0.35, 0.35]);
        const [px, py] = at(state.matrix, left, y);
        canvas.words.push({ text, x: px, y: py, alpha: state.globalAlpha });
      },
      measureText(text: string) { return { width: [...text].length * fontSize() * 0.54 }; },
      createLinearGradient: (...line: [number, number, number, number]) => new Gradient(...line),
      drawImage(image: PaintedCanvas, ...where: number[]) {
        if (!(image instanceof StandInCanvas)) throw new Error("The stand-in canvas draws only its own kind");
        const [fromX, fromY, fromWidth, fromHeight, x, y, width, height] = where.length === 4 ? [0, 0, image.width, image.height, ...where] : where;
        const { pixels, width: across, height: down } = image;
        const [zoomX, zoomY] = [fromWidth / width, fromHeight / height];
        paint(state.matrix, [x, y, x + width, y + height], everywhere, (ownX, ownY) => {
          const column = Math.min(across - 1, Math.max(0, Math.floor(fromX + (ownX - x) * zoomX)));
          const row = Math.min(down - 1, Math.max(0, Math.floor(fromY + (ownY - y) * zoomY)));
          const index = (row * across + column) * 4;
          return [pixels[index], pixels[index + 1], pixels[index + 2], pixels[index + 3]];
        });
        if (image.opaque) {
          const box = [x, y, x + width, y + height];
          canvas.words = canvas.words.map((words) => covers(state.matrix, box, words) ? { ...words, alpha: words.alpha * (1 - state.globalAlpha) } : words).filter(({ alpha }) => alpha > 0);
        }
        for (const words of image.words) {
          if (words.x < fromX || words.x > fromX + fromWidth || words.y < fromY || words.y > fromY + fromHeight) continue;
          const [px, py] = at(state.matrix, x + (words.x - fromX) / zoomX, y + (words.y - fromY) / zoomY);
          if (state.clips.every((clip) => clip(px, py))) canvas.words.push({ text: words.text, x: px, y: py, alpha: words.alpha * state.globalAlpha });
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

/** Runs a screensaver on a stand-in screen, `pixelRatio` of its pixels to a CSS px, with stand-ins for the canvases it makes. */
export function onStandInScreen(screensaver: Screensaver, { size, ...options }: Omit<ScreensaverStart, "canvas" | "notice" | "moved">) {
  Object.assign(globalThis, { OffscreenCanvas: StandInCanvas });
  const canvas = new StandInCanvas(Math.round(size.width * size.pixelRatio), Math.round(size.height * size.pixelRatio));
  const running = screensaver.start({ canvas, size, ...options, notice: { shown: false }, moved() {} });
  return { canvas, running, words: (share?: number) => canvas.shown(size.pixelRatio, share) };
}
