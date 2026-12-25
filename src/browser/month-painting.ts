// Paints the month view from what a screensaver is told of it (screensaver.ts), so that the page seems to become the
// picture. A painting is the title's row with the grid under it, laid out as the stylesheet lays out the page: a row
// is as tall as its fullest date needs. The dates and the entries are its pieces, which a screensaver can move.
// Browser source (ADR-0013). It draws on canvases of its own and knows no page.
import type { Brush, CalendarData, CalendarDay, CalendarEntry, PaintedCanvas, ScreensaverNow, ScreensaverTheme } from "./screensaver.ts";

declare const OffscreenCanvas: new (width: number, height: number) => PaintedCanvas;

/** The stylesheet's own fonts. */
const pictureFonts = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Liberation Sans", Arial, sans-serif';

/** Room round a loose piece for the shadow it casts. */
const shadowRoom = 14;

/** How an entry is coloured: as the page draws it, or filled with the colours of whom it is for. */
type EntryLook = "plain" | "coloured";

/** A date, an entry or a "+N more", with its place in the painting in CSS px. */
export type Piece = {
  /** The same for a piece that has not changed. */
  id: string;
  kind: "date" | "entry" | "more";
  /** The place of its date in the month, counted from 0. */
  dayIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Whom it is for first, if anyone. */
  profile?: string;
  draw(brush: Brush, look: EntryLook, loose: boolean): void;
};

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

function fillRounded(brush: Brush, x: number, y: number, width: number, height: number, radius: number, colour: unknown) {
  brush.beginPath();
  brush.roundRect(x, y, width, height, Math.min(radius, width / 2, height / 2));
  brush.fillStyle = colour;
  brush.fill();
}

/**
 * Lays the month out at the size it has on the page and gives what paints it. The entries in `wordless`, by their `id`,
 * are cards of the same size and colour with nothing written on them.
 */
export function paintedMonth(data: CalendarData, theme: ScreensaverTheme, wordless: ReadonlySet<string>) {
  const { colours } = theme;
  const { rem, calendar } = data.place;
  // The page's sizes: its type in rem, its spacing in px (design-tokens.ts).
  const type = { secondary: 0.9375 * rem, label: rem, event: 1.0625 * rem, numeral: 1.75 * rem, time: 1.5 * rem, title: 2.75 * rem };
  const touch = 48;
  const titleRow = 5.1 * rem;
  const width = Math.max(7, calendar.width);
  const column = (width - 2) / 7;
  const entryWidth = Math.max(1, column - 17);
  const headings = touch + 1;
  const timeLine = 1.25 * type.secondary;
  const label = { height: 1.25 * type.secondary + 8, gap: 4 };
  const profiles = new Map(data.profiles.map((profile) => [profile.id, profile]));
  const colourOf = (id: string) => colours[profiles.get(id)?.colour ?? ""] ?? colours.secondary;
  const measuring = pictureCanvas(1, 1, 1).brush;

  /** Measured once: many entries have the same names and times, and measuring takes a while. */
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

  /** The words, or as many of them as fit the room with an ellipsis after. */
  function fitted(words: string, size: number, weight: number, room: number) {
    if (widthOf(words, size, weight) <= room) return words;
    const letters = [...words];
    const shorter = (count: number) => letters.slice(0, count).join("").trimEnd() + "…";
    // Halved again and again, as measuring takes a while and a month has many titles.
    let [fits, tooMany] = [-1, letters.length];
    while (tooMany - fits > 1) {
      const count = (fits + tooMany) >> 1;
      if (widthOf(shorter(count), size, weight) <= room) fits = count;
      else tooMany = count;
    }
    return fits < 0 ? "" : shorter(fits);
  }

  function layOutEntry(entry: CalendarEntry) {
    const room = entryWidth - 24;
    // A time that names two dates takes a line for each.
    const whole = widthOf(entry.time, type.secondary, 600) <= room;
    const times = (whole ? [entry.time] : entry.time.split(/(?<=–) /)).map((line) => fitted(line, type.secondary, 600, room));
    const titleTop = 7 + times.length * timeLine + 3.5;
    const words = titleTop + 1.25 * type.event + 6;
    let [x, y] = [16, 0];
    const labels = entry.profiles.map((id) => {
      const name = fitted(profiles.get(id)?.name ?? "", type.secondary, 600, room - 48);
      const taken = 48 + widthOf(name, type.secondary, 600);
      if (x > 16 && x + taken > entryWidth - 8) {
        x = 16;
        y += label.height + label.gap;
      }
      const laid = { x, y: words + y, width: taken, name, colour: colourOf(id) };
      x += taken + label.gap;
      return laid;
    });
    return {
      times, title: fitted(entry.title, type.event, 600, room), titleTop, labels,
      height: Math.max(touch, words) + (labels.length ? y + label.height + 8 : 0),
    };
  }

  function drawEntry(brush: Brush, entry: CalendarEntry, laid: ReturnType<typeof layOutEntry>, look: EntryLook) {
    const inColours = look === "coloured" && entry.profiles.length > 0;
    const filled = inColours || entry.allDay;
    if (inColours) {
      const fill = brush.createLinearGradient(0, 0, entryWidth, laid.height * 0.6);
      const share = 1 / entry.profiles.length;
      entry.profiles.forEach((id, index) => {
        // Each colour holds its share and gives way to the next in a short blend.
        fill.addColorStop(Math.min(1, index * share + (index > 0 ? share * 0.25 : 0)), colourOf(id));
        fill.addColorStop(Math.min(1, (index + 1) * share - (index < entry.profiles.length - 1 ? share * 0.25 : 0)), colourOf(id));
      });
      fillRounded(brush, 0, 0, entryWidth, laid.height, 8, fill);
    } else if (entry.allDay) {
      fillRounded(brush, 0, 0, entryWidth, laid.height, 8, colours.accent);
    } else {
      fillRounded(brush, 0, 0, entryWidth, laid.height, 8, colours.fill);
      brush.save();
      brush.beginPath();
      brush.roundRect(0, 0, entryWidth, laid.height, 8);
      brush.clip();
      brush.fillStyle = colours.accent;
      brush.fillRect(0, 0, 4, laid.height);
      brush.restore();
    }
    if (wordless.has(entry.id)) return;
    laid.times.forEach((line, index) =>
      writeLine(brush, line, 16, 7 + index * timeLine + 0.98 * type.secondary, { size: type.secondary, weight: 600, colour: filled ? colours.surface : colours.secondary }));
    writeLine(brush, laid.title, 16, laid.titleTop + 0.98 * type.event, { size: type.event, weight: 600, colour: filled ? colours.surface : colours.text });
    for (const { x, y, width: taken, name, colour } of laid.labels) {
      fillRounded(brush, x, y, taken, label.height, 16, colours.surface);
      brush.beginPath();
      brush.arc(x + 20, y + label.height / 2, 8, 0, Math.PI * 2);
      brush.fillStyle = colour;
      brush.fill();
      writeLine(brush, name, x + 36, y + 4 + 0.98 * type.secondary, { size: type.secondary, weight: 600, colour });
    }
  }

  function drawDate(brush: Brush, { heading, today, weekend }: CalendarDay, taken: number, loose: boolean) {
    if (today) fillRounded(brush, 0, 0, taken, touch, touch / 2, colours.accent);
    // A loose date is a small card.
    else if (loose) fillRounded(brush, 0, 0, taken, touch, 14, weekend ? colours.weekend : colours.surface);
    writeLine(brush, heading, taken / 2, touch / 2 + 0.36 * type.numeral, {
      size: type.numeral, weight: today ? 700 : weekend ? 400 : 600, colour: today ? colours.surface : weekend ? colours.secondary : colours.text, align: "center",
    });
  }

  function drawMore(brush: Brush, count: number) {
    fillRounded(brush, 0, 0, entryWidth, touch, 8, colours.surface);
    brush.beginPath();
    brush.roundRect(0.75, 0.75, entryWidth - 1.5, touch - 1.5, 8);
    brush.strokeStyle = colours.secondary;
    brush.lineWidth = 1.5;
    brush.stroke();
    writeLine(brush, `+${count} more`, entryWidth / 2, touch / 2 + 0.36 * type.event, { size: type.event, weight: 600, colour: colours.text, align: "center" });
  }

  const pieces: Piece[] = [];
  const rows: { y: number; height: number; days: CalendarDay[] }[] = [];
  let top = titleRow + 1 + headings;
  for (let first = 0; first < data.days.length; first += 7) {
    const days = data.days.slice(first, first + 7);
    let height = 132;
    days.forEach((day, index) => {
      if (day.date === null) return;
      const place = { dayIndex: first + index, x: 1 + index * column + 8.5 };
      const taken = Math.max(touch, widthOf(day.heading, type.numeral, day.today ? 700 : 600) + 16 + (day.today ? 4 : 0));
      let y = top + 8;
      pieces.push({
        ...place, id: day.date, kind: "date", y, width: taken, height: touch, draw: (brush, _look, loose) => drawDate(brush, day, taken, loose),
      });
      y += touch + 8;
      for (const entry of day.events) {
        const laid = layOutEntry(entry);
        pieces.push({
          ...place, id: entry.id, kind: "entry", y, width: entryWidth, height: laid.height, profile: entry.profiles[0],
          draw: (brush, look) => drawEntry(brush, entry, laid, look),
        });
        y += laid.height + 4;
      }
      if (day.more > 0) {
        pieces.push({ ...place, id: `${day.date} +`, kind: "more", y, width: entryWidth, height: touch, draw: (brush) => drawMore(brush, day.more) });
        y += touch + 4;
      }
      if (day.events.length > 0 || day.more > 0) height = Math.max(height, y - 4 + 8 - top);
    });
    rows.push({ y: top, height, days });
    top += height;
  }
  // A month that leaves room on the page fills it: its headings and its weeks each take the same share more.
  const share = Math.max(0, calendar.bottom - calendar.y - (top + 1 - titleRow)) / (rows.length + 1);
  for (const [index, row] of rows.entries()) {
    row.y += (index + 1) * share;
    row.height += share;
  }
  for (const piece of pieces) piece.y += (Math.floor(piece.dayIndex / 7) + 1) * share;
  top += (rows.length + 1) * share;
  const height = Math.ceil(top + 1);

  function drawGrid(brush: Brush) {
    const tall = height - titleRow;
    brush.save();
    brush.beginPath();
    brush.roundRect(0, titleRow, width, tall, 28);
    brush.clip();
    brush.fillStyle = colours.surface;
    brush.fillRect(0, titleRow, width, tall);
    brush.fillStyle = colours.weekend;
    for (const index of [0, 6]) brush.fillRect(1 + index * column, titleRow, column, tall);
    data.weekdays.forEach((name, index) => {
      const weight = index === 0 || index === 6 ? 400 : 600;
      writeLine(brush, name, 17 + index * column, titleRow + 1 + touch / 2 + 0.36 * type.label, { size: type.label, weight, colour: colours.secondary });
    });
    brush.fillStyle = colours.background;
    for (const row of rows) row.days.forEach((day, index) => { if (day.date === null) brush.fillRect(1 + index * column, row.y, column, row.height); });
    brush.fillStyle = colours.border;
    for (const row of rows) brush.fillRect(0, Math.floor(row.y), width, 1);
    for (let index = 1; index < 7; index++) brush.fillRect(Math.floor(1 + index * column), titleRow, 1, tall);
    brush.fillStyle = colours.accent;
    for (const row of rows) row.days.forEach((day, index) => { if (day.today) brush.fillRect(1 + index * column, row.y, column - 1, 4); });
    brush.restore();
    brush.beginPath();
    brush.roundRect(0.5, titleRow + 0.5, width - 1, tall - 1, 27.5);
    brush.strokeStyle = colours.border;
    brush.lineWidth = 1;
    brush.stroke();
  }

  function paintLoose(brush: Brush, piece: Piece, density: number) {
    brush.translate(shadowRoom, shadowRoom);
    brush.save();
    brush.shadowColor = theme.name === "dark" ? "rgb(0 0 0 / 0.55)" : "rgb(0 0 0 / 0.24)";
    brush.shadowBlur = 10 * density;
    brush.shadowOffsetY = 3 * density;
    fillRounded(brush, 0.5, 0.5, piece.width - 1, piece.height - 1, piece.kind === "date" ? 14 : 8, colours.surface);
    brush.restore();
    piece.draw(brush, "coloured", true);
  }

  return {
    width, height, titleRow, pieces, weeks: rows.map(({ y, height: tall }) => ({ y, height: tall })),
    /** The grid with its weekdays and nothing on it, or on nothing every piece in its place, or both. */
    canvas(density: number, { grid, pieces: look }: { grid: boolean; pieces?: EntryLook }) {
      const { canvas, brush } = pictureCanvas(width, height, density);
      if (grid) drawGrid(brush);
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
      const { canvas, brush } = pictureCanvas(piece.width + 2 * shadowRoom, piece.height + 2 * shadowRoom, density);
      paintLoose(brush, piece, density);
      return { canvas, room: shadowRoom };
    },
    /** The pixels of the same, or of the part of the month that a box holds, for one who counts what is on it. */
    pixels(of: Piece | { x: number; y: number; width: number; height: number; draw(brush: Brush): void }, density: number) {
      const loose = "kind" in of;
      const room = loose ? 2 * shadowRoom : 0;
      const { canvas, brush } = pictureCanvas(of.width + room, of.height + room, density, { willReadFrequently: true });
      if (loose) paintLoose(brush, of, density);
      else {
        brush.translate(-of.x, -of.y);
        of.draw(brush);
      }
      return brush.getImageData(0, 0, canvas.width, canvas.height);
    },
    drawGrid,
    /** The month's name, and at the other end of its row the time and the date, which show by `share`. */
    drawTitle(brush: Brush, now: ScreensaverNow, share: number) {
      const alpha = brush.globalAlpha;
      brush.save();
      brush.letterSpacing = `${-0.02 * type.title}px`;
      writeLine(brush, fitted(data.title, type.title, 700, width - 66), 33, 1.15 * type.title, { size: type.title, weight: 700, colour: colours.text });
      brush.restore();
      // A narrow month has room for its name alone.
      if (share <= 0 || widthOf(data.title, type.title, 700) + widthOf(now.date, type.label, 600) + 99 > width) return;
      brush.globalAlpha = alpha * share;
      writeLine(brush, now.time, width - 33, 2.2 * rem, { size: type.time, weight: 700, colour: colours.text, align: "right" });
      writeLine(brush, now.date, width - 33, 3.65 * rem, { size: type.label, weight: 600, colour: colours.secondary, align: "right" });
      brush.globalAlpha = alpha;
    },
  };
}
