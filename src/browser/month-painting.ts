// Paints the month view from what a screensaver is told of it (screensaver.ts), so that the page seems to become the
// picture. A painting is the title's row with the grid under it, laid out as the stylesheet lays out the page: the weeks
// share the room there is, each entry is one line, and a date draws as many as its week holds, then "+N more"
// (month-layout.ts). The dates and the entries are its pieces, which a screensaver can move.
// Browser source (ADR-0013). It draws on canvases of its own and knows no page.
import { drawCard, drawCount, fillRounded, lettering, middleOf, paintingOf, profileColours, typeSizes, writeLine } from "./calendar-painting.ts";
import type { EntryLook, Piece, Sight } from "./calendar-painting.ts";
import { paintGlass } from "./glass-painting.ts";
import { besideFigures, entriesFrom, heightOfDate, headingsHeight, layoutInPlace, monthLine, monthSizes, moreStandsBesideNumber, numberHeight } from "./month-layout.ts";
import type { Brush, CalendarData, CalendarDay, CalendarEntry, ScreensaverTheme } from "./screensaver.ts";

/**
 * Lays the month out at the size it has on the page and gives what paints it. The entries in `wordless`, by their `id`,
 * are cards of the same size and colour with nothing written on them. All of it is painted, or what is `inSight`.
 */
export function paintedMonth(data: CalendarData, theme: ScreensaverTheme, wordless: ReadonlySet<string>, inSight?: Sight) {
  const { colours } = theme;
  const { rem, calendar } = data.place;
  // The page's spacing is in px (design-tokens.ts).
  const type = typeSizes(rem);
  const { touch, padding, gap } = monthSizes;
  const titleRow = Math.round(5.1 * rem);
  const width = Math.max(7, calendar.width);
  const column = (width - 2) / 7;
  const entryWidth = Math.max(1, column - 17);
  const lineHeight = monthLine(rem);
  const numberTall = numberHeight(rem);
  const colourOf = profileColours(data, theme);
  const letters = lettering();
  const { widthOf, fitted, onLines } = letters;

  /** The time an entry starts, in at most half of its line, and its title in the rest. */
  function layOutEntry(entry: CalendarEntry, size: number) {
    const room = Math.min(entryWidth / 2 - 16, widthOf(entry.time, type.secondary, 600));
    return {
      size,
      time: fitted(entry.time, type.secondary, 600, room),
      title: { x: room + 24, words: fitted(entry.title, size, 600, entryWidth - room - 32) },
    };
  }

  function drawEntry(brush: Brush, entry: CalendarEntry, laid: ReturnType<typeof layOutEntry>, look: EntryLook, loose: boolean) {
    const filled = drawCard(brush, entry, { width: entryWidth, height: lineHeight, radius: lineHeight / 2 }, theme, colourOf, look, loose);
    if (wordless.has(entry.id)) return;
    writeLine(brush, laid.time, 16, middleOf(lineHeight, type.secondary), { size: type.secondary, weight: 600, colour: filled ? colours.surface : colours.secondary });
    writeLine(brush, laid.title.words, laid.title.x, middleOf(lineHeight, laid.size), { size: laid.size, weight: 600, colour: filled ? colours.surface : colours.text });
  }

  function drawDate(brush: Brush, { heading, today, weekend }: CalendarDay, { width, height }: { width: number; height: number }, loose: boolean) {
    // A loose date is a small capsule of its own.
    if (loose) paintGlass(brush, { x: 0, y: 0, width, height }, height / 2, theme, { moves: true, ...today && { fill: colours.accent } });
    else if (today) fillRounded(brush, 0, 0, width, height, height / 2, colours.accent);
    writeLine(brush, heading, width / 2, height / 2 + 0.36 * type.numeral, {
      size: type.numeral, weight: today ? 700 : weekend ? 400 : 600, colour: today ? colours.surface : weekend ? colours.secondary : colours.text, align: "center",
    });
  }

  const weeks = Math.ceil(data.days.length / 7);
  const counts = data.days.map(({ events, more }) => ({ entries: events.length, more }));
  // Where the page has laid this month out, everything is where it is on the page. Elsewhere it is reckoned.
  const onPage = calendar.weeks?.length === weeks ? calendar.weeks : undefined;
  const fit = onPage ? undefined : layoutInPlace(counts, data.place);
  const drawn = fit?.dates ?? counts;
  const wideEnough = moreStandsBesideNumber({ width, rem });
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
      const taken = Math.max(numberTall, widthOf(day.heading, type.numeral, day.today ? 700 : 600) + 2 * besideFigures(rem) + (day.today ? 4 : 0));
      // A page short of room says where the number is, and "+N more" beside it.
      const row = onPage && calendar.oneRow?.[dayIndex];
      const beside = row !== undefined || wideEnough;
      const left = 1 + index * column;
      const number = row?.number ?? { x: 8.5, y: calendar.number ?? padding, width: taken, height: numberTall };
      pieces.push({
        ...place, id: day.date, kind: "date", x: left + number.x, y: top + number.y, width: number.width, height: number.height,
        draw: (brush, _look, loose) => drawDate(brush, day, number, loose),
      });
      let y = top + entriesFrom(room);
      const addMore = () => {
        const words = `+${more} more`;
        if (row?.more) {
          const { x, y, width, height } = row.more;
          pieces.push({
            ...place, id: `${day.date} +`, kind: "more", x: left + x, y: top + y, width, height,
            draw: (brush, _look, loose) => drawCount(brush, [words], { width, height, radius: height / 2 }, theme, type.event, loose),
          });
          return;
        }
        const most = beside ? entryWidth - touch - padding : entryWidth;
        const tall = Math.max(lineHeight, onPage ? calendar.more?.[dayIndex] ?? 0 : tallestMore);
        // Its words take more than one line where the page's do.
        const lines = tall > lineHeight + 1 ? onLines(words, type.event, 600, most - 32) : [fitted(words, type.event, 600, most - 32)];
        const wide = beside ? Math.max(...lines.map((words) => widthOf(words, type.event, 600))) + 32 : most;
        pieces.push({
          ...place, id: `${day.date} +`, kind: "more", x: place.x + entryWidth - wide, y: beside ? top + padding : y, width: wide, height: tall,
          draw: (brush, _look, loose) => drawCount(brush, lines, { width: wide, height: tall, radius: tall / 2 }, theme, type.event, loose),
        });
        if (!beside) y += tall + gap;
      };
      // It is read before the entries it stands over.
      if (more > 0) addMore();
      for (const entry of day.events.slice(0, entries)) {
        const laid = layOutEntry(entry, onPage && calendar.smaller?.[dayIndex] ? type.secondary : type.event);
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
    if (data.empty && onPage && calendar.nothing) {
      // Where the page has them: at the foot of the last week, or in the dates outside the month, where they are smaller.
      const { x, y, width: wide, height: tall, size } = calendar.nothing;
      const lines = onLines(data.empty, size, 400, wide - 16);
      lines.forEach((words, line) => writeLine(brush, words, x + wide / 2, titleRow + y + tall / 2 + (line - (lines.length - 1) / 2) * 1.2 * size + 0.355 * size, { size, weight: 400, colour: colours.secondary, align: "center" }));
    } else if (data.empty) {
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

  return { ...paintingOf({ width, height, titleRow, pieces, below: 0, drawGrid }, data, theme, letters, inSight), weeks: rows.map(({ y, height: tall }) => ({ y, height: tall })) };
}
