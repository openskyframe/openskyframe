// What every painting of a calendar view has in common (month-painting.ts, view-painting.ts): its canvases, its words,
// its pieces, which a screensaver can move, and the title's row above the grid.
// Browser source (ADR-0013). It draws on canvases of its own and knows no page.
import { paintGlass } from "./glass-painting.ts";
import type { Brush, CalendarData, CalendarEntry, PaintedCanvas, ScreensaverNow, ScreensaverTheme } from "./screensaver.ts";

declare const OffscreenCanvas: new (width: number, height: number) => PaintedCanvas;

/** The stylesheet's own fonts. */
const pictureFonts = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Liberation Sans", Arial, sans-serif';

/** Room round a loose piece for the shadow it casts. */
const shadowRoom = 14;

/** How an entry is coloured: as the page draws it, or filled with the colours of whom it is for. */
export type EntryLook = "plain" | "coloured";

/** A date, an entry or a "+N more", with its place in the painting in CSS px. */
export type Piece = {
  /** The same for a piece that has not changed. */
  id: string;
  kind: "date" | "entry" | "more";
  /** The place of its date in the calendar, counted from 0. */
  dayIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Its size once it has come loose, from its upper left corner, where the page has it too large to dangle. */
  loose?: { width: number; height: number };
  /** How round its corners are then. Without one it is a whole capsule. */
  radius?: number;
  /** Whom it is for first, if anyone. */
  profile?: string;
  draw(brush: Brush, look: EntryLook, loose: boolean): void;
};

/** From where to where a calendar shows on its page, or a piece in a painting, in px down from its top. */
export type Sight = { top: number; bottom: number };

/** What is in sight of a piece, cut off in its place as the page cuts it, and whole once it has come loose; or nothing. */
export function cutPiece(piece: Piece, { top, bottom }: Sight): Piece[] {
  const { x, y, width, height } = piece;
  const [from, to] = [Math.max(y, top), Math.min(y + height, bottom)];
  if (to - from < 1) return [];
  if (to - from === height) return [piece];
  return [{
    ...piece, y: from, height: to - from, loose: looseSize(piece),
    draw(brush, look, loose) {
      if (loose) return piece.draw(brush, look, true);
      brush.save();
      brush.beginPath();
      brush.rect(0, 0, width, to - from);
      brush.clip();
      brush.translate(0, y - from);
      piece.draw(brush, look, false);
      brush.restore();
    },
  }];
}

/** The size of a piece that has come loose. */
export function looseSize({ width, height, loose }: Pick<Piece, "width" | "height" | "loose">) {
  return loose ?? { width, height };
}

/** A canvas of `width` by `height` px, `density` of its own pixels to each, with a brush that measures in px. */
export function pictureCanvas(width: number, height: number, density: number, options?: { willReadFrequently: boolean }) {
  const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(width * density)), Math.max(1, Math.ceil(height * density)));
  const brush = brushOf(canvas, options);
  brush.scale(density, density);
  return { canvas, brush };
}

export function brushOf(canvas: PaintedCanvas, options?: { willReadFrequently: boolean }) {
  const brush = canvas.getContext("2d", options);
  if (!brush) throw new Error("This browser gives no canvas to draw on");
  return brush;
}

type Writing = { size: number; weight: number; colour: string; align?: "left" | "center" | "right" };

/** Writes a line of words with its baseline at `y`. */
export function writeLine(brush: Brush, words: string, x: number, y: number, { size, weight, colour, align = "left" }: Writing) {
  if (words === "") return;
  brush.font = `${weight} ${size}px ${pictureFonts}`;
  brush.fillStyle = colour;
  brush.textAlign = align;
  brush.textBaseline = "alphabetic";
  brush.fillText(words, x, y);
}

export function fillRounded(brush: Brush, x: number, y: number, width: number, height: number, radius: number, colour: unknown) {
  brush.beginPath();
  brush.roundRect(x, y, width, height, Math.min(radius, width / 2, height / 2));
  brush.fillStyle = colour;
  brush.fill();
}

/** Measures words and fits them into the room they have, each width measured once: many entries have the same names and times, and measuring takes a while. */
export function lettering() {
  const measuring = pictureCanvas(1, 1, 1).brush;

  const widths = new Map<string, number>();
  function widthOf(words: string, size: number, weight: number) {
    const font = `${weight} ${size}px ${pictureFonts}`;
    const known = widths.get(font + words);
    if (known !== undefined) return known;
    measuring.font = font;
    const { width } = measuring.measureText(words);
    widths.set(font + words, width);
    return width;
  }

  /** The words, or as many of them as fit the room with an ellipsis after. Where that has no room for a letter, the ellipsis is left off, as on the page. */
  function fitted(words: string, size: number, weight: number, room: number) {
    if (widthOf(words, size, weight) <= room) return words;
    const letters = [...words];
    const cut = (after: string) => {
      // Halved again and again, as measuring takes a while and a calendar has many titles.
      let [fits, tooMany] = [0, letters.length];
      while (tooMany - fits > 1) {
        const count = (fits + tooMany) >> 1;
        if (widthOf(letters.slice(0, count).join("") + after, size, weight) <= room) fits = count;
        else tooMany = count;
      }
      return fits > 0 ? letters.slice(0, fits).join("") + after : "";
    };
    return cut("…") || cut("");
  }

  /** The words on as many lines as they take. A word that is wider than the room goes on to the next line, as on the page. */
  function onLines(words: string, size: number, weight: number, room: number) {
    const lines: string[] = [];
    for (const word of words.split(" ")) {
      const longer = `${lines.at(-1)} ${word}`;
      if (lines.length > 0 && widthOf(longer, size, weight) <= room) {
        lines[lines.length - 1] = longer;
        continue;
      }
      for (let rest = [...word]; rest.length > 0;) {
        let count = rest.length;
        while (count > 1 && widthOf(rest.slice(0, count).join(""), size, weight) > room) count--;
        lines.push(rest.slice(0, count).join(""));
        rest = rest.slice(count);
      }
    }
    return lines;
  }
  return { widthOf, fitted, onLines };
}

/** The page's type sizes, which are in rem (design-tokens.ts), in px. */
export function typeSizes(rem: number) {
  return { secondary: 0.9375 * rem, label: rem, event: 1.0625 * rem, body: 1.125 * rem, heading: 1.5 * rem, numeral: 1.75 * rem, time: 1.5 * rem, title: 2.75 * rem };
}

/** Where a line of words in the middle of so much height stands. */
export function middleOf(height: number, size: number) {
  return height / 2 + 0.355 * size;
}

/** The colour of a profile that an entry is for. */
export function profileColours({ profiles }: Pick<CalendarData, "profiles">, { colours }: ScreensaverTheme) {
  const known = new Map(profiles.map((profile) => [profile.id, profile]));
  return (id: string) => colours[known.get(id)?.colour ?? ""] ?? colours.secondary;
}

/**
 * Paints the card of an entry: as the page has it, or filled with the colours of whom it is for; and on the page a card, but
 * once it has come loose a capsule of glass. Says whether it is filled, so that its words are in the colour for that.
 */
export function drawCard(brush: Brush, entry: CalendarEntry, { width, height, radius }: { width: number; height: number; radius: number }, theme: ScreensaverTheme, colourOf: (id: string) => string, look: EntryLook, loose: boolean) {
  const { colours } = theme;
  const round = loose ? radius : 8;
  const card = (colour?: unknown) => {
    if (loose) paintGlass(brush, { x: 0, y: 0, width, height }, round, theme, { fill: colour, moves: true });
    else fillRounded(brush, 0, 0, width, height, round, colour);
  };
  if (look === "coloured" && entry.profiles.length > 0) {
    const fill = brush.createLinearGradient(0, 0, width, height * 0.6);
    const share = 1 / entry.profiles.length;
    entry.profiles.forEach((id, index) => {
      // Each colour holds its share and gives way to the next in a short blend.
      fill.addColorStop(Math.min(1, index * share + (index > 0 ? share * 0.25 : 0)), colourOf(id));
      fill.addColorStop(Math.min(1, (index + 1) * share - (index < entry.profiles.length - 1 ? share * 0.25 : 0)), colourOf(id));
    });
    card(fill);
    return true;
  }
  if (entry.allDay) {
    card(colours.accent);
    return true;
  }
  // The bar at its start follows its corners, as the page's does: what is left of the accent under a card 4 px further on.
  card(loose ? undefined : colours.fill);
  brush.save();
  // No further along than its corners reach, so that none of the accent shows round the rest of it.
  brush.beginPath();
  brush.rect(0, 0, loose ? 7 : 12, height);
  brush.clip();
  fillRounded(brush, 0, 0, width, height, round, colours.accent);
  brush.restore();
  if (!loose) fillRounded(brush, 4, 0, width - 4, height, round, colours.fill);
  return false;
}

/** Paints a count of the entries that a date does not draw, outlined as on the page, or once loose a capsule of glass. */
export function drawCount(brush: Brush, lines: string[], { width, height, radius }: { width: number; height: number; radius: number }, theme: ScreensaverTheme, size: number, loose: boolean) {
  const { colours } = theme;
  if (loose) paintGlass(brush, { x: 0, y: 0, width, height }, radius, theme, { moves: true });
  else {
    fillRounded(brush, 0, 0, width, height, 8, colours.surface);
    brush.beginPath();
    brush.roundRect(0.75, 0.75, width - 1.5, height - 1.5, 8);
    brush.strokeStyle = colours.secondary;
    brush.lineWidth = 1.5;
    brush.stroke();
  }
  lines.forEach((words, index) => writeLine(brush, words, width / 2, middleOf(height, size) + (index - (lines.length - 1) / 2) * 1.25 * size,
    { size, weight: 600, colour: colours.text, align: "center" }));
}

/** A calendar view as it is laid out: its size with the title's row above it, its pieces, and what paints the grid under them. */
export type LaidOut = {
  width: number;
  height: number;
  titleRow: number;
  pieces: Piece[];
  /** How far below the calendar's top on the page the painting begins: more than nothing where the page has scrolled past what is left out. */
  below: number;
  drawGrid(brush: Brush): void;
};
export type PaintedCalendar = ReturnType<typeof paintingOf>;

/** Gives what paints a calendar view that is laid out, whole or piece by piece: all of it, or no more than is in sight on the page. */
export function paintingOf(all: LaidOut, data: CalendarData, theme: ScreensaverTheme, { widthOf, fitted }: ReturnType<typeof lettering>, onPage?: Sight) {
  const inSight = onPage && { top: onPage.top - all.below + all.titleRow, bottom: onPage.bottom - all.below + all.titleRow };
  const laid = inSight ? { ...all, height: Math.max(all.titleRow + 1, Math.min(all.height, inSight.bottom)), pieces: all.pieces.flatMap((piece) => cutPiece(piece, inSight)) } : all;
  const { width, height, pieces } = laid;
  const { colours } = theme;
  const { rem } = data.place;
  const type = typeSizes(rem);
  const name = data.place.title.shown ?? data.title;
  const titleSize = data.place.title.size ?? type.title;

  /** Where the page has the capsule of its heading, from the corner of the title's row. A page without one gives its name one here. */
  const { heading, title: words } = data.place;
  const capsule = heading ? { x: heading.x - words.x + 33, y: heading.y - words.y + 0.65 * rem, width: heading.width, height: heading.height }
    : { x: 0, y: 0.15 * rem, width: Math.min(width, widthOf(name, titleSize, 700) + 66), height: 4 * rem };

  function paintLoose(brush: Brush, piece: Piece, density: number) {
    brush.translate(shadowRoom, shadowRoom);
    const { width, height } = looseSize(piece);
    brush.save();
    brush.shadowColor = theme.name === "dark" ? "rgb(0 0 0 / 0.55)" : "rgb(0 0 0 / 0.24)";
    brush.shadowBlur = 10 * density;
    brush.shadowOffsetY = 3 * density;
    fillRounded(brush, 0.5, 0.5, width - 1, height - 1, piece.radius ?? height / 2, colours.surface);
    brush.restore();
    piece.draw(brush, "coloured", true);
  }

  return {
    ...laid,
    /** The grid with its weekdays and nothing on it, or on nothing every piece in its place, or both. */
    canvas(density: number, { grid, pieces: look }: { grid: boolean; pieces?: EntryLook }) {
      const { canvas, brush } = pictureCanvas(width, height, density);
      if (grid) {
        brush.save();
        if (inSight) {
          brush.beginPath();
          brush.rect(0, inSight.top, width, inSight.bottom - inSight.top);
          brush.clip();
        }
        laid.drawGrid(brush);
        brush.restore();
      }
      if (look) {
        for (const piece of pieces) {
          brush.save();
          brush.translate(piece.x, piece.y);
          piece.draw(brush, look, false);
          brush.restore();
        }
      }
      return canvas;
    },
    /** One piece as it is once it has come loose, with the shadow it casts in the room round it. */
    loosePiece(piece: Piece, density: number) {
      const { width, height } = looseSize(piece);
      const { canvas, brush } = pictureCanvas(width + 2 * shadowRoom, height + 2 * shadowRoom, density);
      paintLoose(brush, piece, density);
      return { canvas, room: shadowRoom };
    },
    /** The pixels of the same, or of the part of the painting that a box holds, for one who counts what is on it. */
    pixels(of: Piece | { x: number; y: number; width: number; height: number; draw(brush: Brush): void }, density: number) {
      const loose = "kind" in of;
      const room = loose ? 2 * shadowRoom : 0;
      const { width, height } = loose ? looseSize(of) : of;
      const { canvas, brush } = pictureCanvas(width + room, height + room, density, { willReadFrequently: true });
      if (loose) paintLoose(brush, of, density);
      else {
        brush.translate(-of.x, -of.y);
        of.draw(brush);
      }
      return brush.getImageData(0, 0, canvas.width, canvas.height);
    },
    /** The view's name, on the capsule that the page has it on, and at the other end of its row the time and the date, where there is room, on one of their own. Or one of the two. */
    drawTitle(brush: Brush, now: ScreensaverNow, part?: "name" | "time") {
      const timeTakes = Math.max(widthOf(now.date, type.label, 600), widthOf(now.time, type.time, 700)) + 66;
      const nameTakes = widthOf(name, titleSize, 700) + 66;
      const inside = capsule.x + capsule.width > width - timeTakes - 16;
      if (part !== "time") {
        paintGlass(brush, capsule, 2 * rem, theme, { atLeft: true });
        brush.save();
        brush.letterSpacing = `${-0.02 * titleSize}px`;
        // The page's letters stand closer together than they are measured here, and end only at the capsule's padding.
        const room = Math.max(width - 66, capsule.width - 41) + 0.02 * titleSize * name.length;
        writeLine(brush, fitted(name, titleSize, 700, room), 33, 0.92 * titleSize + 0.23 * type.title, { size: titleSize, weight: 700, colour: colours.text });
        brush.restore();
      }
      if (part === "name" || !now.time && !now.date) return;
      // On a page whose heading takes the whole row they stand on its capsule, and a narrow calendar has room for its name alone.
      if (nameTakes + timeTakes > width || inside && capsule.x + capsule.width < width - 2) return;
      if (!inside) paintGlass(brush, { ...capsule, x: width - timeTakes, width: timeTakes }, 2 * rem, theme);
      writeLine(brush, now.time, width - 33, 2.15 * rem, { size: type.time, weight: 700, colour: colours.text, align: "right" });
      writeLine(brush, now.date, width - 33, 3.45 * rem, { size: type.label, weight: 600, colour: colours.secondary, align: "right" });
    },
  };
}
