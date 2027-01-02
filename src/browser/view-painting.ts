// Paints the week, the day and the agenda view from what a screensaver is told of them (screensaver.ts), as
// month-painting.ts paints the month. Where everything stands is what the page has measured (CalendarPlace): this knows
// how each thing looks and not how the page lays it out. A painting has all the hours, also those that the page has
// scrolled out of sight, or only what is in sight, with the hours scrolled as the page has them. Of an agenda it never has
// more than the dates that are in sight, as four weeks of them would be too small to read.
// Browser source (ADR-0013). It draws on canvases of its own and knows no page.
import { cutPiece, drawCard, drawCount, fillRounded, lettering, middleOf, paintingOf, profileColours, typeSizes, writeLine } from "./calendar-painting.ts";
import type { EntryLook, Piece, Sight } from "./calendar-painting.ts";
import { paintGlass } from "./glass-painting.ts";
import type { Brush, CalendarData, CalendarDay, CalendarEntry, CalendarPlace, EntryPlace, PlaceBox, ScreensaverTheme } from "./screensaver.ts";

/** The page's sizes, in px (design-tokens.ts): the room at the sides of a view, the gap and the hours at the left of a week and of a day, and the least height of a line that can be touched. */
export const viewSizes = { side: 24, gap: 8, hourAxis: 88, touch: 48, weekHeading: 88 } as const;

/** An entry is as large as this at most once it is loose, and as high as this at least: a bar across a week, or a block of a whole day, has no room to dangle, and one of a quarter of an hour none for its words. */
const largestLoose = { width: 420, height: 116 };
const leastLoose = 52;
const looseRadius = 18;
/** The room of an entry's time on a block or a bar. */
const timeRoom = { top: 7, side: 16 } as const;

type DatePlace = NonNullable<CalendarPlace["calendar"]["dates"]>[number];
type LaidDate = { day: CalendarDay; dayIndex: number; row: PlaceBox; heading: PlaceBox; words: string; lines?: DatePlace["lines"]; entries: { entry: CalendarEntry; box: PlaceBox; beyond: number; words?: EntryPlace["words"] }[]; counts: { more: number; stays: boolean; box: PlaceBox }[] };

/** Where the page's heading ends over a calendar that is scrolled under it, from the window's top. */
export function headingEnds({ title, rem }: CalendarPlace) {
  return title.y + 3.6 * rem;
}

/** A calendar that no page has laid out: each date's heading with the count of its entries, in columns or in rows. */
function reckoned(data: CalendarData): LaidDate[] {
  const { rem, calendar: { width } } = data.place;
  const { side, hourAxis, touch, weekHeading, gap } = viewSizes;
  const { heading: size } = typeSizes(rem);
  return data.days.map((day, dayIndex) => {
    const more = day.more + day.events.length;
    const column = (width - 2 * side - hourAxis) / 7;
    const [row, heading, count] = data.view === "week" ? [
      { x: side + hourAxis + dayIndex * column, y: 0, width: column, height: weekHeading },
      { x: side + hourAxis + dayIndex * column + gap, y: gap, width: column - 2 * gap, height: 2.4 * size + gap },
      { x: side + hourAxis + dayIndex * column + gap, y: weekHeading + gap, width: column - 2 * gap, height: touch },
    ] : [
      { x: 0, y: dayIndex * (touch + 2 * gap), width, height: touch + 2 * gap },
      { x: side, y: dayIndex * (touch + 2 * gap) + gap, width: width / 2 - side, height: 1.2 * size + gap },
      { x: width / 2 + side, y: dayIndex * (touch + 2 * gap) + gap, width: width / 2 - 2 * side, height: touch },
    ];
    return { day, dayIndex, row, heading, words: day.heading, entries: [], counts: more > 0 ? [{ more, stays: true, box: count }] : [] };
  });
}

/** A box as the browser draws it, its edges at whole px of the page: between them they would be soft here. */
function onWholePixels({ x, y, width, height }: PlaceBox, { x: left, y: top }: { x: number; y: number }): PlaceBox {
  const [from, to] = [Math.round(left + x), Math.round(left + x + width)];
  const [above, below] = [Math.round(top + y), Math.round(top + y + height)];
  return { x: from - left, y: above - top, width: to - from, height: below - above };
}

/** The dates as the page has them, or in an agenda those of them that are in sight on it. */
function measured(data: CalendarData, places: DatePlace[]): LaidDate[] {
  const { calendar } = data.place;
  const top = Math.max(0, headingEnds(data.place) - calendar.y);
  return data.days.flatMap((day, dayIndex) => {
    const { row, heading, shown, lines, events, counts } = places[dayIndex];
    if (data.view === "agenda" && (row.y + row.height <= top || row.y >= calendar.bottom - calendar.y)) return [];
    // What the page does not draw has no size.
    const drawn = <Item, Box extends PlaceBox>(items: readonly Item[], boxes: readonly Box[]) => items.flatMap((item, at) => boxes[at]?.width > 0 ? [{ item, box: onWholePixels(boxes[at], calendar), from: boxes[at] }] : []);
    return [{
      day, dayIndex, row, heading, words: shown ?? day.heading, lines,
      entries: drawn(day.events, events).map(({ item, box, from }) => ({ entry: item, box, beyond: from.y - box.y, words: from.words })),
      counts: drawn(day.counts ?? [], counts).map(({ item, box }) => ({ more: item.more, stays: item.from === null, box })),
    }];
  });
}

/** The same calendar on a page that is `times` as wide. Its words and its heights stay as they are. */
export function widened(data: CalendarData, times: number): CalendarData {
  const wide = (box: PlaceBox) => ({ ...box, x: box.x * times, width: box.width * times });
  const { calendar } = data.place;
  const dates = calendar.dates?.map((date) => ({ ...date, row: wide(date.row), heading: { ...date.heading, x: date.heading.x * times }, events: date.events.map(wide), counts: date.counts.map(wide) }));
  return { ...data, place: { ...data.place, calendar: { ...calendar, width: calendar.width * times, dates } } };
}

/** Lays a week, a day or an agenda out as the page has it and gives what paints it. `wordless` and `inSight` as for the month. */
export function paintedView(data: CalendarData, theme: ScreensaverTheme, wordless: ReadonlySet<string>, inSight?: Sight) {
  const { colours } = theme;
  const { rem, calendar } = data.place;
  const type = typeSizes(rem);
  const { gap, hourAxis } = viewSizes;
  /** A week too narrow for its text has no room at its sides. */
  const side = calendar.dates && calendar.hours?.narrow !== undefined ? 0 : viewSizes.side;
  const titleRow = Math.round(5.1 * rem);
  const width = Math.max(7, calendar.width);
  const colourOf = profileColours(data, theme);
  const letters = lettering();
  const { widthOf, fitted, onLines } = letters;
  const names = new Map(data.profiles.map(({ id, name }) => [id, name]));
  const ofWeek = data.view === "week";

  // The places of another calendar are of no use for this one: the page could not lay it out.
  const isOfThese = calendar.dates?.length === data.days.length
    && calendar.dates.every((date, at) => date.events.length === data.days[at].events.length && date.counts.length === (data.days[at].counts?.length ?? 0));
  const places = isOfThese ? calendar.dates : undefined;
  const dates = places ? measured(data, places) : reckoned(data);
  const below = data.view === "agenda" && places ? dates[0]?.row.y ?? 0 : 0;
  /** From the calendar's top on the page to the same place in the painting. */
  const down = titleRow - below;
  const axis = places && calendar.hours && data.hours ? { ...calendar.hours, labels: data.hours.labels, top: calendar.hours.y + down - (inSight ? calendar.hours.scrolled : 0) } : undefined;
  // Where what scrolls begins, under what stays: at the first hour, or over it at the room of the planned meals or at the all-day region.
  const scrollsFrom = calendar.hours ? calendar.hours.y + down - calendar.hours.above : 0;
  /** Where that region ends, which has no weekend's shading and no lines between its dates: under what stays, or out of sight there. */
  const datesFrom = axis ? Math.max(scrollsFrom, axis.top - axis.above + (axis.allDay ?? 0)) : scrollsFrom;
  /** How far the all-day region has gone up with the hours. */
  const allDayUp = inSight && axis?.allDay ? axis.scrolled : 0;
  const hoursEnd = axis ? axis.top + axis.labels.length * axis.height : 0;

  const pieces: Piece[] = [];
  /** Adds a piece that is so far below the calendar's top on the page. What stands beside the hours goes with them, under what stands above. */
  function add(stays: boolean, piece: Piece) {
    if (stays || !axis || !inSight) pieces.push({ ...piece, y: piece.y + down });
    else pieces.push(...cutPiece({ ...piece, y: piece.y + down - axis.scrolled }, { top: scrollsFrom, bottom: Infinity }));
  }

  /**
   * The words of an entry from its card's upper left corner, line by line: on a block or a bar the title over the time,
   * and in a list under it. Each line stands at whole px, as the browser sets it. `beyond` is how far under the card's
   * edge, which is at whole px too, the page has its place.
   */
  function wordsOf(entry: CalendarEntry, inList: boolean, box: { width: number; height: number }, isLoose: boolean, beyond = 0, words?: EntryPlace["words"]) {
    const start = words?.start ?? 16;
    const room = Math.max(1, box.width - start - (words?.end ?? 8));
    // The time has room above it and at its sides, which in a list the title has too.
    const besides = inList ? 0 : words?.indent ?? timeRoom.side;
    // A bar of the week's all-day region has its two lines in its middle, and on the page a gap after its time.
    const bar = ofWeek && entry.from === null;
    // An entry too narrow for a letter has an ellipsis alone, no larger than its room.
    const alone = words?.title === 0;
    const titleSize = alone ? Math.min(type.event, room) : words?.title ?? type.event;
    const tall = 1.25 * (type.event + type.secondary);
    const top = bar ? timeRoom.top / 2 : timeRoom.top;
    // The page cuts the time of a short block. On its own it has less room above it instead.
    const above = inList ? 0 : isLoose ? Math.min(top, Math.max(0, box.height - tall - 8)) : top;
    const timeLines = inList ? onLines(entry.time, type.secondary, 600, room) : alone ? [] : [fitted(entry.time, type.secondary, 600, Math.max(1, room - 1.5 * besides - (words && bar ? gap : 0)))];
    let titleLines = inList ? onLines(entry.title, type.event, 600, room) : [alone ? "…" : fitted(entry.title, titleSize, 600, room)];
    // On the page a card in a list is as tall as its title. A loose one has as many lines of it as there is room for.
    const holds = Math.max(1, Math.floor((box.height - 14 - 1.25 * type.secondary * timeLines.length) / (1.25 * type.event)));
    if (inList && isLoose && titleLines.length > holds) titleLines = [...titleLines.slice(0, holds - 1), fitted(titleLines.slice(holds - 1).join(" "), type.event, 600, room)];
    const [title, time] = [{ size: titleSize, lines: titleLines, first: true }, { size: type.secondary, lines: timeLines, first: false }];
    let y = inList ? 7 : bar ? Math.max(0, (box.height - tall) / 2) : 4;
    // A smaller title stands at the top of the usual one's room on a block, and in the middle of it on a bar.
    const over = bar ? 0.625 * (type.event - titleSize) : 0;
    const lines = (inList ? [time, title] : [title, time]).flatMap(({ size, lines, first }, at) => {
      if (at === 1) y += inList ? 3.5 : above;
      return lines.map((words) => {
        const top = y + (first ? over : 0);
        y += 1.25 * (first ? type.event : size);
        return { words, size, x: first ? start : start + besides, y: Math.round(beyond + top + middleOf(1.25 * size, size)), title: first };
      });
    });
    // Whom it is for, each name on a surface of its own, as far as there is room beside each other.
    const chip = { height: (inList ? 1.25 * type.secondary + 8 : 1.25 * type.secondary), pad: inList ? 12 : 8 };
    const besideTime = !inList && bar;
    let x = besideTime ? start + besides + widthOf(lines[1]?.words ?? "", type.secondary, 600) + 2 * gap : start;
    const chips = entry.profiles.flatMap((id) => {
      const name = names.get(id) ?? "";
      const wide = widthOf(name, type.secondary, 600) + 24 + 2 * chip.pad;
      const top = besideTime ? y - chip.height : y + (inList ? 6 : 0);
      if (x + wide > box.width - gap || top + chip.height > box.height) return [];
      x += wide + 4;
      return [{ id, name, x: x - wide - 4, y: top, width: wide }];
    });
    return { lines, chips, chip };
  }

  function addEntry({ entry, box, beyond, words }: LaidDate["entries"][number], dayIndex: number) {
    const { width: across, height } = box;
    const inList = data.view === "agenda" || data.view === "day" && entry.from === null;
    const loose = { width: Math.min(across, largestLoose.width), height: Math.min(largestLoose.height, Math.max(leastLoose, height)) };
    const radius = Math.min(looseRadius, loose.height / 2);
    const [onPage, onItsOwn] = [wordsOf(entry, inList, box, false, beyond, words), wordsOf(entry, inList, loose, true, 0, words)];
    add(entry.from === null && !axis?.allDay, {
      id: entry.id, kind: "entry", dayIndex, x: box.x, y: box.y, width: across, height, loose, radius, profile: entry.profiles[0],
      draw(brush: Brush, look: EntryLook, isLoose: boolean) {
        const size = isLoose ? loose : box;
        const filled = drawCard(brush, entry, { ...size, radius }, theme, colourOf, look, isLoose);
        if (wordless.has(entry.id)) return;
        const { lines, chips, chip } = isLoose ? onItsOwn : onPage;
        brush.save();
        brush.beginPath();
        brush.rect(0, 0, size.width, size.height);
        brush.clip();
        for (const { words, size, x, y, title } of lines) {
          writeLine(brush, words, x, y, { size, weight: 600, colour: filled ? colours.surface : title ? colours.text : colours.secondary });
        }
        for (const { id, name, x, y, width: wide } of chips) {
          fillRounded(brush, x, y, wide, chip.height, 14, colours.surface);
          fillRounded(brush, x + chip.pad, y + chip.height / 2 - 8, 16, 16, 8, colourOf(id));
          writeLine(brush, name, x + chip.pad + 24, y + middleOf(chip.height, type.secondary), { size: type.secondary, weight: 600, colour: colourOf(id) });
        }
        brush.restore();
      },
    });
  }

  function addHeading({ day, dayIndex, heading, words, lines: onPage, row }: LaidDate) {
    const weight = day.today ? 700 : ofWeek && day.weekend ? 400 : 600;
    const colour = day.today ? colours.surface : ofWeek && day.weekend ? colours.secondary : colours.text;
    // A loose date is a piece of glass with room round its words, which on the page only today's has.
    const inside = day.today ? ofWeek ? 4 : 16 : 8;
    const reach = day.today ? 0 : inside;
    const room = Math.max(1, ofWeek ? Math.min(heading.width, row.width) - 2 * (inside - reach) + 1 : heading.width - 2 * (inside - reach) + 1);
    const lines = onPage ?? onLines(words, type.heading, weight, room).map((words) => ({ words, size: type.heading }));
    const tall = lines.reduce((sum, { size }) => sum + 1.2 * size, 0);
    const taken = Math.min(heading.width, Math.max(...lines.map(({ words, size }) => widthOf(words, size, weight))) + 2 * (inside - reach));
    // The page's own box, where that is no wider than its words.
    const across = (places ? heading.width : taken) + 2 * reach;
    const radius = lines.length > 1 ? Math.min(14, across / 5) : heading.height / 2;
    add(true, {
      id: day.date ?? "", kind: "date", dayIndex, x: heading.x - reach, y: heading.y, width: across, height: heading.height, radius,
      draw(brush, _look, loose) {
        const box = { x: 0, y: 0, width: across, height: heading.height };
        if (loose) paintGlass(brush, box, radius, theme, { moves: true, ...day.today && { fill: colours.accent } });
        else if (day.today) fillRounded(brush, 0, 0, across, heading.height, radius, colours.accent);
        const centred = day.today && ofWeek;
        let y = (heading.height - tall) / 2;
        for (const { words, size } of lines) {
          writeLine(brush, words, centred ? across / 2 : inside, y + middleOf(1.2 * size, size), { size, weight, colour, align: centred ? "center" : "left" });
          y += 1.2 * size;
        }
      },
    });
  }

  for (const date of dates) {
    addHeading(date);
    for (const entry of date.entries) addEntry(entry, date.dayIndex);
    date.counts.forEach(({ more, stays, box }, at) => {
      const loose = { width: Math.min(box.width, largestLoose.width / 2), height: Math.min(leastLoose, Math.max(leastLoose / 2, box.height)) };
      const radius = loose.height / 2;
      add(stays && !axis?.allDay, {
        id: `${date.day.date} +${at}`, kind: "more", dayIndex: date.dayIndex, x: box.x, y: box.y, width: box.width, height: box.height, loose, radius,
        draw(brush, _look, isLoose) {
          const size = isLoose ? loose : box;
          drawCount(brush, [fitted(`${more} more`, type.event, 600, size.width - 4)], { width: size.width, height: size.height, radius }, theme, type.event, isLoose);
        },
      });
    });
  }

  const emptyLines = data.empty ? onLines(data.empty, type.label, 400, width - 2 * side - 2) : [];
  const emptyTakes = emptyLines.length > 0 ? 33 + 1.45 * type.label * emptyLines.length : 0;
  const ends = Math.max(titleRow + 1, hoursEnd + (axis ? 16 : 0), ...dates.map(({ row }) => row.y + row.height + down),
    ...pieces.map(({ y, height }) => y + height + gap)) + emptyTakes + 1;
  // As tall as the page has it, where all of it is in sight.
  const whole = Math.ceil(places ? Math.max(ends, calendar.bottom - calendar.y - below + titleRow) : ends);
  // A week or a day whose hours scroll ends where the page has its foot, with its corners and what is written there.
  const height = inSight && axis ? Math.min(whole, Math.round(inSight.bottom + down)) : whole;

  function drawGrid(brush: Brush) {
    const tall = height - titleRow;
    brush.save();
    brush.beginPath();
    brush.roundRect(0, titleRow, width, tall, 28);
    brush.clip();
    brush.fillStyle = colours.surface;
    brush.fillRect(0, titleRow, width, tall);
    if (ofWeek) {
      brush.fillStyle = colours.weekend;
      const foot = axis ? hoursEnd : height;
      for (const { day, row } of dates) {
        if (!day.weekend) continue;
        brush.fillRect(row.x, row.y + down, row.width, row.height);
        if (axis) brush.fillRect(row.x, datesFrom, row.width, foot - datesFrom);
      }
    }
    brush.fillStyle = colours.border;
    if (axis) {
      const line = (y: number) => brush.fillRect(ofWeek ? side + 1 : 0, y - 2, ofWeek ? width - 2 * side - 2 : width, 2);
      line(scrollsFrom);
      brush.save();
      brush.beginPath();
      brush.rect(0, scrollsFrom, width, height - 1 - emptyTakes - scrollsFrom);
      brush.clip();
      // The page has no line between the all-day region of a week and its meals where both scroll.
      if (!ofWeek && axis.allDay) line(axis.top - axis.above + axis.allDay);
      if (axis.above > 0) line(axis.top);
      axis.labels.forEach((label, at) => {
        const y = axis.top + at * axis.height;
        brush.fillStyle = colours.border;
        brush.fillRect(side + 1, Math.round(y), width - 2 * side - 2, 1);
        const size = axis.narrow ?? type.secondary;
        (axis.narrow === undefined ? [label] : label.split(" ")).forEach((words, line) => writeLine(brush, words, side + 1 + (axis.narrow === undefined ? gap : 2),
          y + 1 + 1.45 * size * line + middleOf(1.45 * size, size), { size, weight: 600, colour: colours.secondary }));
      });
      brush.fillStyle = colours.border;
      if (ofWeek) for (const { row } of dates) brush.fillRect(Math.round(row.x), datesFrom, 1, hoursEnd - datesFrom);
      brush.restore();
    }
    if (data.view === "agenda") for (const { row } of dates.slice(1)) brush.fillRect(0, Math.round(row.y + down), width, 1);
    if (data.view === "day" && places) {
      brush.save();
      brush.beginPath();
      brush.rect(0, allDayUp > 0 ? scrollsFrom : 0, width, height);
      brush.clip();
      for (const { row } of dates) {
        onLines("All day", type.label, 600, hourAxis).forEach((words, at) => writeLine(brush, words, side + 1, row.y + row.height + down - allDayUp + gap + 12 + 1.45 * type.label * at + middleOf(1.45 * type.label, type.label),
          { size: type.label, weight: 600, colour: colours.secondary }));
      }
      brush.restore();
    }
    brush.fillStyle = colours.accent;
    for (const { day, row } of dates) if (day.today) brush.fillRect(row.x, row.y + down, ofWeek ? row.width : 4, ofWeek ? 4 : row.height);
    if (data.view === "agenda") {
      for (const { day, row } of dates) {
        if (!day.nothing) continue;
        const x = (width - 2 * side - side) / 4 + 2 * side;
        writeLine(brush, fitted(day.nothing, type.label, 400, width - x - side), x, row.y + down + 16 + gap + middleOf(1.45 * type.label, type.label), { size: type.label, weight: 400, colour: colours.secondary });
      }
    }
    if (emptyLines.length > 0) {
      const top = data.view === "agenda" ? ends - 1 - emptyTakes : height - 1 - emptyTakes;
      brush.fillStyle = colours.surface;
      brush.fillRect(0, Math.floor(top), width, emptyTakes);
      brush.fillStyle = colours.border;
      brush.fillRect(0, Math.floor(top), width, 1);
      emptyLines.forEach((words, at) => writeLine(brush, words, side + 1, top + 17 + 1.45 * type.label * at + middleOf(1.45 * type.label, type.label), { size: type.label, weight: 400, colour: colours.secondary }));
    }
    brush.restore();
    brush.beginPath();
    brush.roundRect(0.5, titleRow + 0.5, width - 1, tall - 1, 27.5);
    brush.strokeStyle = colours.border;
    brush.lineWidth = 1;
    brush.stroke();
  }

  return paintingOf({ width, height, titleRow, pieces, below, drawGrid }, data, theme, letters, inSight);
}
