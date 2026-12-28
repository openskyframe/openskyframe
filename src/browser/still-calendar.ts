// The still calendar: what an idle wall display shows in place of a screensaver with reduced effects, or in a browser
// that asks for less motion. The month fills the screen with the time large above it, and nothing in it moves. The idle
// module (idle-display.ts) has it drawn again as each minute begins, a few px from where it was, so that no line stays
// in one place on the panel. No screensaver has a say in it.
// Browser source (ADR-0013). It draws on the canvas it is given and knows no page, no clock and no timer.
import { paintGlass, paintWash } from "./glass-painting.ts";
import { layoutInPlace } from "./month-layout.ts";
import { brushOf, paintedMonth, pictureCanvas, writeLine } from "./month-painting.ts";
import type { CalendarData, PaintedCanvas, ScreensaverNow, ScreensaverTheme, ScreenSize } from "./screensaver.ts";

/** How far a still calendar is from its middle place on the screen, in CSS px. */
export type StillPlace = { x: number; y: number };

/** One drawing of the still calendar. */
export type StillCalendar = { data: CalendarData; theme: ScreensaverTheme; now: ScreensaverNow; place: StillPlace };

/**
 * Where the still calendar is in a minute, counted from any other. It goes to and fro across, 3 px a minute and up to 8
 * from the middle, and up and down, 5 px a minute and up to 7. The steps are odd and the turns even, so in no two
 * minutes in a row is it as far across, or as far down: every line moves. It is in the same place again after 224
 * minutes, and until then it has been on every px of its way in both directions.
 */
export function stillPlace(minute: number): StillPlace {
  const toAndFro = (way: number, most: number) => {
    const round = 4 * most;
    return most - Math.abs(((way % round) + round) % round - 2 * most);
  };
  return { x: toAndFro(minute * 3, 8), y: toAndFro(minute * 5, 7) };
}

/** The room round the picture when it is in its middle place, in px. */
const roomRound = 24;
/** The room inside its heading, at either end. */
const inside = 28;

/** Gives what draws the still calendar on a canvas, whole each time. The month is painted anew only when it is another. */
export function stillCalendarOn(canvas: PaintedCanvas) {
  let painted: { of: string; ground: PaintedCanvas; month: PaintedCanvas; titleRow: number; width: number } | undefined;

  /**
   * The month as large as the room for it, with its words as large as on the page. Where that leaves a week no room for
   * an entry, it is laid out on a page that is only as much larger as that takes, and made smaller.
   */
  function paintMonth(data: CalendarData, theme: ScreensaverTheme, pixelRatio: number, room: { width: number; height: number }) {
    // Its weeks have a room of their own. What grows with the text is as the page measured it.
    const roomFor = (scale: number) => ({ ...data.place.calendar, x: 0, y: 0, width: room.width / scale, bottom: room.height / scale, weeks: undefined });
    const laidOut = (scale: number) => paintedMonth({ ...data, place: { ...data.place, calendar: roomFor(scale) } }, theme, new Set());
    const tall = ({ height, titleRow }: ReturnType<typeof paintedMonth>) => height - titleRow;
    const dates = data.days.map(({ events, more }) => ({ entries: events.length, more }));
    const holdsAnEntry = (scale: number) => {
      const drawn = layoutInPlace(dates, { ...data.place, calendar: roomFor(scale) })?.dates;
      return drawn !== undefined && drawn.every(({ entries }, at) => entries > 0 || dates[at].entries === 0);
    };
    let size = 1;
    if (!holdsAnEntry(size)) {
      let tooLarge = size;
      for (size = 0; tooLarge - size > 0.001;) {
        const between = (size + tooLarge) / 2;
        if (holdsAnEntry(between)) size = between;
        else tooLarge = between;
      }
      size = Math.max(size, 0.05);
    }
    const month = laidOut(size);
    const scale = Math.min(1, room.width / month.width, room.height / (tall(month) - 2));
    return { month: month.canvas(pixelRatio * scale, { grid: true, pieces: "plain" }), titleRow: month.titleRow * scale, width: month.width * scale };
  }

  return (size: ScreenSize, { data, theme: { plain: _, ...theme }, now, place }: StillCalendar) => {
    const { width, height, pixelRatio } = size;
    // On a narrow screen the time and the month's name still fit beside each other.
    const unit = Math.min(height, width * 0.9);
    const heading = 0.125 * unit;
    const of = JSON.stringify([size, data, theme]);
    if (painted?.of !== of) {
      const room = { width: Math.max(7, width - 2 * roomRound), height: Math.max(1, height - 2 * roomRound - heading) };
      const ground = pictureCanvas(width, height, pixelRatio);
      paintWash(ground.brush, size, theme);
      painted = { of, ground: ground.canvas, ...paintMonth(data, theme, pixelRatio, room) };
    }

    const brush = brushOf(canvas);
    const [across, down] = [Math.round(width * pixelRatio), Math.round(height * pixelRatio)];
    if (canvas.width !== across || canvas.height !== down) [canvas.width, canvas.height] = [across, down];
    brush.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    // Neither moves with the rest: the wash has no line that could stay on the panel.
    brush.drawImage(painted.ground, 0, 0, width, height);

    // On whole px of the screen, so that lines and words stay sharp, and never further from the middle than was said.
    const whole = (length: number) => Math.round(length * pixelRatio) / pixelRatio;
    const moved = (length: number) => Math.trunc(length * pixelRatio) / pixelRatio;
    const [left, top] = [moved(place.x), moved(place.y)];
    const [start, end] = [roomRound + inside + left, width - roomRound - inside + left];
    // Its heading is a capsule of glass as wide as the month, as the page's toolbar is.
    paintGlass(brush, { x: whole((width - painted.width) / 2) + left, y: roomRound - 8 + top, width: painted.width, height: whole(heading - 4) }, 36, theme);
    const line = (share: number) => whole(roomRound + share * unit) + top;
    writeLine(brush, data.title, start, line(0.045), { size: 0.045 * unit, weight: 700, colour: theme.colours.text });
    writeLine(brush, now.date, start, line(0.088), { size: 0.028 * unit, weight: 600, colour: theme.colours.secondary });
    writeLine(brush, now.time, end, line(0.088), { size: 0.1 * unit, weight: 700, colour: theme.colours.text, align: "right" });
    // The picture of the month has an empty row for its name above it.
    const { month, titleRow } = painted;
    brush.drawImage(month, whole((width - painted.width) / 2) + left, whole(roomRound + heading - titleRow) + top, month.width / pixelRatio, month.height / pixelRatio);
  };
}
