// Paints the month view from what a screensaver is told of it (screensaver.ts), so that the page seems to become the
// picture. A painting is the title's row with the grid under it, laid out as the stylesheet lays out the page: the weeks
// share the room there is, each entry is one line, and a date draws as many as its week holds, then "+N more"
// (month-layout.ts). The dates and the entries are its pieces, which a screensaver can move.
// Browser source (ADR-0013). It draws on canvases of its own and knows no page.
import { paintGlass } from "./glass-painting.ts";
import { entriesFrom, heightOfDate, headingsHeight, layoutInPlace, monthLine, monthSizes, moreStandsBesideNumber } from "./month-layout.ts";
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
  const type = { secondary: 0.9375 * rem, label: rem, event: 1.0625 * rem, body: 1.125 * rem, numeral: 1.75 * rem, time: 1.5 * rem, title: 2.75 * rem };
  const { touch, padding, gap } = monthSizes;
  const titleRow = 5.1 * rem;
  const width = Math.max(7, calendar.width);
  const column = (width - 2) / 7;
  const entryWidth = Math.max(1, column - 17);
  const lineHeight = monthLine(rem);
  /** Where a line of words in the middle of so much height stands. */
  const middleOf = (height: number, size: number) => height / 2 + 0.355 * size;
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

  /** The words, or as many of them as fit the room with an ellipsis after. Where that has no room for a letter, the ellipsis is left off, as on the page. */
  function fitted(words: string, size: number, weight: number, room: number) {
    if (widthOf(words, size, weight) <= room) return words;
    const letters = [...words];
    const cut = (after: string) => {
      // Halved again and again, as measuring takes a while and a month has many titles.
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

  /** The time an entry starts, in at most half of its line, and its title in the rest. */
  function layOutEntry(entry: CalendarEntry) {
    const room = Math.min(entryWidth / 2 - 16, widthOf(entry.time, type.secondary, 600));
    return {
      time: fitted(entry.time, type.secondary, 600, room),
      title: { x: room + 24, words: fitted(entry.title, type.event, 600, entryWidth - room - 32) },
    };
  }

  function drawEntry(brush: Brush, entry: CalendarEntry, laid: ReturnType<typeof layOutEntry>, look: EntryLook, loose: boolean) {
    // On the page an entry is a card, and one that has come loose a capsule of glass.
    const radius = loose ? lineHeight / 2 : 8;
    const box = { x: 0, y: 0, width: entryWidth, height: lineHeight };
    const card = (colour?: unknown) => {
      if (loose) paintGlass(brush, box, radius, theme, { fill: colour, moves: true });
      else fillRounded(brush, 0, 0, entryWidth, lineHeight, radius, colour);
    };
    const inColours = look === "coloured" && entry.profiles.length > 0;
    const filled = inColours || entry.allDay;
    if (inColours) {
      const fill = brush.createLinearGradient(0, 0, entryWidth, lineHeight * 0.6);
      const share = 1 / entry.profiles.length;
      entry.profiles.forEach((id, index) => {
        // Each colour holds its share and gives way to the next in a short blend.
        fill.addColorStop(Math.min(1, index * share + (index > 0 ? share * 0.25 : 0)), colourOf(id));
        fill.addColorStop(Math.min(1, (index + 1) * share - (index < entry.profiles.length - 1 ? share * 0.25 : 0)), colourOf(id));
      });
      card(fill);
    } else if (entry.allDay) {
      card(colours.accent);
    } else {
      // The bar at its start follows its corners, as the page's does: what is left of the accent under a card 4 px further on.
      card(loose ? undefined : colours.fill);
      brush.save();
      // No further along than its corners reach, so that none of the accent shows round the rest of it.
      brush.beginPath();
      brush.rect(0, 0, loose ? 7 : 12, lineHeight);
      brush.clip();
      fillRounded(brush, 0, 0, entryWidth, lineHeight, radius, colours.accent);
      brush.restore();
      if (!loose) fillRounded(brush, 4, 0, entryWidth - 4, lineHeight, radius, colours.fill);
    }
    if (wordless.has(entry.id)) return;
    writeLine(brush, laid.time, 16, middleOf(lineHeight, type.secondary), { size: type.secondary, weight: 600, colour: filled ? colours.surface : colours.secondary });
    writeLine(brush, laid.title.words, laid.title.x, middleOf(lineHeight, type.event), { size: type.event, weight: 600, colour: filled ? colours.surface : colours.text });
  }

  function drawDate(brush: Brush, { heading, today, weekend }: CalendarDay, taken: number, loose: boolean) {
    // A loose date is a small capsule of its own.
    if (loose) paintGlass(brush, { x: 0, y: 0, width: taken, height: touch }, touch / 2, theme, { moves: true, ...today && { fill: colours.accent } });
    else if (today) fillRounded(brush, 0, 0, taken, touch, touch / 2, colours.accent);
    writeLine(brush, heading, taken / 2, touch / 2 + 0.36 * type.numeral, {
      size: type.numeral, weight: today ? 700 : weekend ? 400 : 600, colour: today ? colours.surface : weekend ? colours.secondary : colours.text, align: "center",
    });
  }

  function drawMore(brush: Brush, lines: string[], taken: number, tall: number, loose: boolean) {
    if (loose) paintGlass(brush, { x: 0, y: 0, width: taken, height: tall }, tall / 2, theme, { moves: true });
    else {
      fillRounded(brush, 0, 0, taken, tall, 8, colours.surface);
      brush.beginPath();
      brush.roundRect(0.75, 0.75, taken - 1.5, tall - 1.5, 8);
      brush.strokeStyle = colours.secondary;
      brush.lineWidth = 1.5;
      brush.stroke();
    }
    lines.forEach((words, index) => writeLine(brush, words, taken / 2, middleOf(tall, type.event) + (index - (lines.length - 1) / 2) * 1.25 * type.event,
      { size: type.event, weight: 600, colour: colours.text, align: "center" }));
  }

  const weeks = Math.ceil(data.days.length / 7);
  const counts = data.days.map(({ events, more }) => ({ entries: events.length, more }));
  // Where the page has laid this month out, everything is where it is on the page. Elsewhere it is reckoned.
  const onPage = calendar.weeks?.length === weeks ? calendar.weeks : undefined;
  const fit = onPage ? undefined : layoutInPlace(counts, data.place);
  const drawn = fit?.dates ?? counts;
  const beside = moreStandsBesideNumber({ width, rem });
  const tallestMore = Math.max(0, ...calendar.more ?? []);
  const room = { width, rem, entries: calendar.entries, more: tallestMore };
  // In a room too low for its dates, a week is as tall as its fullest date needs.
  const heights = Array.from({ length: weeks }, (_, week) => onPage?.[week].height ?? fit?.week
    ?? Math.max(monthSizes.leastWeek, ...drawn.slice(week * 7, week * 7 + 7).map((date) => heightOfDate(date, room))));
  const headings = onPage?.length ? onPage[0].y - monthSizes.border : headingsHeight;

  const pieces: Piece[] = [];
  const rows: { y: number; height: number; days: CalendarDay[] }[] = [];
  let top = titleRow + 1 + headings;
  for (const [week, height] of heights.entries()) {
    const days = data.days.slice(week * 7, week * 7 + 7);
    if (onPage) top = titleRow + onPage[week].y;
    days.forEach((day, index) => {
      if (day.date === null) return;
      const dayIndex = week * 7 + index;
      const { entries, more } = drawn[dayIndex];
      const place = { dayIndex, x: 1 + index * column + 8.5 };
      const taken = Math.max(touch, widthOf(day.heading, type.numeral, day.today ? 700 : 600) + 16 + (day.today ? 4 : 0));
      const numberTop = top + (calendar.number ?? padding);
      pieces.push({
        ...place, id: day.date, kind: "date", y: numberTop, width: taken, height: touch, draw: (brush, _look, loose) => drawDate(brush, day, taken, loose),
      });
      let y = top + entriesFrom(room);
      const addMore = () => {
        const most = beside ? entryWidth - touch - padding : entryWidth;
        const tall = Math.max(lineHeight, onPage ? calendar.more?.[dayIndex] ?? 0 : tallestMore);
        // Its words take more than one line where the page's do.
        const words = `+${more} more`;
        const lines = tall > lineHeight + 1 ? onLines(words, type.event, 600, most - 32) : [fitted(words, type.event, 600, most - 32)];
        const wide = beside ? Math.max(...lines.map((words) => widthOf(words, type.event, 600))) + 32 : most;
        pieces.push({
          ...place, id: `${day.date} +`, kind: "more", x: place.x + entryWidth - wide, y: beside ? top + padding : y, width: wide, height: tall,
          draw: (brush, _look, loose) => drawMore(brush, lines, wide, tall, loose),
        });
        if (!beside) y += tall + gap;
      };
      // It is read before the entries it stands over.
      if (more > 0) addMore();
      for (const entry of day.events.slice(0, entries)) {
        const laid = layOutEntry(entry);
        pieces.push({
          ...place, id: entry.id, kind: "entry", y, width: entryWidth, height: lineHeight, profile: entry.profiles[0],
          draw: (brush, look, loose) => drawEntry(brush, entry, laid, look, loose),
        });
        y += lineHeight + gap;
      }
    });
    rows.push({ y: top, height, days });
    top += height;
  }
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
      writeLine(brush, name, 17 + index * column, titleRow + 1 + middleOf(headings - 1, type.label), { size: type.label, weight, colour: colours.secondary });
    });
    brush.fillStyle = colours.background;
    for (const row of rows) row.days.forEach((day, index) => { if (day.date === null) brush.fillRect(1 + index * column, row.y, column, row.height); });
    brush.fillStyle = colours.border;
    for (const row of rows) brush.fillRect(0, Math.floor(row.y), width, 1);
    for (let index = 1; index < 7; index++) brush.fillRect(Math.floor(1 + index * column), titleRow, 1, tall);
    brush.fillStyle = colours.accent;
    for (const row of rows) row.days.forEach((day, index) => { if (day.today) brush.fillRect(1 + index * column, row.y, column - 1, 4); });
    if (data.empty) {
      // At the foot of the last week, on the calendar's surface.
      const words = fitted(data.empty, type.body, 400, width - 82);
      const [wide, tallEnough] = [widthOf(words, type.body, 400) + 48, 1.45 * type.body + 16];
      const [x, y] = [(width - wide) / 2, height - 1 - padding - tallEnough];
      fillRounded(brush, x, y, wide, tallEnough, tallEnough / 2, colours.surface);
      writeLine(brush, words, width / 2, y + middleOf(tallEnough, type.body), { size: type.body, weight: 400, colour: colours.secondary, align: "center" });
    }
    brush.restore();
    brush.beginPath();
    brush.roundRect(0.5, titleRow + 0.5, width - 1, tall - 1, 27.5);
    brush.strokeStyle = colours.border;
    brush.lineWidth = 1;
    brush.stroke();
  }

  /** Where the page has the capsule of its heading, from the corner of the title's row. A page without one gives its name one here. */
  const { heading, title: words } = data.place;
  const capsule = heading ? { x: heading.x - words.x + 33, y: heading.y - words.y + 0.65 * rem, width: heading.width, height: heading.height }
    : { x: 0, y: 0.15 * rem, width: Math.min(width, widthOf(data.title, type.title, 700) + 66), height: 4 * rem };

  function paintLoose(brush: Brush, piece: Piece, density: number) {
    brush.translate(shadowRoom, shadowRoom);
    brush.save();
    brush.shadowColor = theme.name === "dark" ? "rgb(0 0 0 / 0.55)" : "rgb(0 0 0 / 0.24)";
    brush.shadowBlur = 10 * density;
    brush.shadowOffsetY = 3 * density;
    fillRounded(brush, 0.5, 0.5, piece.width - 1, piece.height - 1, piece.height / 2, colours.surface);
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
    /** The month's name, on the capsule that the page has it on, and at the other end of its row the time and the date, where there is room, on one of their own. Or one of the two. */
    drawTitle(brush: Brush, now: ScreensaverNow, part?: "name" | "time") {
      const timeTakes = Math.max(widthOf(now.date, type.label, 600), widthOf(now.time, type.time, 700)) + 66;
      const nameTakes = widthOf(data.title, type.title, 700) + 66;
      const inside = capsule.x + capsule.width > width - timeTakes - 16;
      if (part !== "time") {
        paintGlass(brush, capsule, 2 * rem, theme, { atLeft: true });
        brush.save();
        brush.letterSpacing = `${-0.02 * type.title}px`;
        writeLine(brush, fitted(data.title, type.title, 700, width - 66), 33, 1.15 * type.title, { size: type.title, weight: 700, colour: colours.text });
        brush.restore();
      }
      if (part === "name" || !now.time && !now.date) return;
      // On a page whose heading takes the whole row they stand on its capsule, and a narrow month has room for its name alone.
      if (nameTakes + timeTakes > width || inside && capsule.x + capsule.width < width - 2) return;
      if (!inside) paintGlass(brush, { ...capsule, x: width - timeTakes, width: timeTakes }, 2 * rem, theme);
      writeLine(brush, now.time, width - 33, 2.15 * rem, { size: type.time, weight: 700, colour: colours.text, align: "right" });
      writeLine(brush, now.date, width - 33, 3.45 * rem, { size: type.label, weight: 600, colour: colours.secondary, align: "right" });
    },
  };
}
