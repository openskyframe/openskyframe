// PROTOTYPE, throwaway. The calendar painted from data alone, with what the three screensavers share.
//
// THE CONTRACT each screensaver module is written to (none of them touches the page, the network or a timer):
//   const saver = start({ canvas, size: { width, height, pixelRatio }, data, theme })
//   saver.frame(time)   draws the picture for `time`, in milliseconds since the start; the same time gives the same picture
//   saver.update(data)  the calendar changed, or the minute did
//   saver.resize(size)
//   saver.stop()
//   data   { view, title, weekdays, days: [{ date, day, weekend, today, events: [{ id, title, time, allDay, profiles }], more }],
//            profiles: [{ id, name, colour }], now: { instant, time, date }, place }
//   theme  { name: "light" | "dark", colours: { background, surface, ... , teal, rose, ... } }
// `data.place` and `theme.colours` are NOT in the decision of #321. They were needed: see the hand-over notes.
export const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
export const lerp = (from, to, at) => from + (to - from) * at;
export const smooth = (at) => { at = clamp(at); return at * at * at * (at * (at * 6 - 15) + 10); };
/** Up over `rise`, held, and down over `fall`, for `at` seconds into `length` seconds. */
export const envelope = (at, length, rise, fall = rise) => smooth(at / rise) * smooth((length - at) / fall);
export function random(seed) {
  let state = (seed * 2654435761) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
export function mix(from, to, at) {
  const part = (hex, index) => parseInt(hex.slice(1 + index * 2, 3 + index * 2), 16);
  return "#" + [0, 1, 2].map((index) => Math.round(lerp(part(from, index), part(to, index), at)).toString(16).padStart(2, "0")).join("");
}

export const family = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", sans-serif';
/** Height of the title's row above the grid in the painted picture. */
export const titleRow = 92;

/**
 * Paints the calendar once, at the size it has on the page. The picture is the title's row with the grid under it.
 *   plain  as the page draws it          colour  each event filled with its people's colours
 *   board  the grid without its pieces   ink     the pieces alone, on nothing
 *   pieces { kind, x, y, width, height, sprite, pad } of every date and event, by its place in the picture
 */
export function paint(data, theme, pixelRatio) {
  const c = theme.colours;
  const { rem, calendar } = data.place;
  const width = calendar.width;
  const column = (width - 2) / 7;
  const [secondary, eventSize, numeral] = [0.9375 * rem, 1.0625 * rem, 1.75 * rem];
  const probe = new OffscreenCanvas(8, 8).getContext("2d");
  const measure = (text, size, weight) => { probe.font = `${weight} ${size}px ${family}`; return probe.measureText(text).width; };
  const people = new Map(data.profiles.map((profile) => [profile.id, profile]));

  // Lay out as the page's stylesheet does: a row is as tall as its fullest day.
  const inner = column - 17;
  const layOut = (event) => {
    const labels = [];
    let [x, y] = [16, 0];
    for (const id of event.profiles) {
      const { name, colour } = people.get(id);
      const w = 48 + measure(name, secondary, 600);
      if (x > 16 && x + w > inner - 6) { x = 16; y += 33.1; }
      labels.push({ x, y, w, name, colour });
      x += w + 4;
    }
    return { labels, height: 61.5 + (labels.length ? y + 37.1 : 0) };
  };
  const rows = [];
  let top = titleRow + 49;
  for (let first = 0; first < data.days.length; first += 7) {
    const cells = data.days.slice(first, first + 7).map((day, index) => {
      let y = 64.5;
      const entries = day.events.map((event) => {
        const laid = { event, y, ...layOut(event) };
        y += laid.height + 4.1;
        return laid;
      });
      const more = day.more ? { y, height: 48 } : null;
      if (more) y += 52.1;
      return { day, x: 1 + index * column, entries, more, needs: day.day ? y + 4.6 : 0 };
    });
    const height = Math.max(120, ...cells.map((cell) => cell.needs));
    rows.push({ y: top, height, cells });
    top += height;
  }
  const height = Math.ceil(top + 1);

  const layer = (w, h) => {
    const canvas = new OffscreenCanvas(Math.ceil(w * pixelRatio), Math.ceil(h * pixelRatio));
    const g = canvas.getContext("2d");
    g.scale(pixelRatio, pixelRatio);
    return { canvas, g };
  };
  const text = (g, words, x, y, size, weight, fill, align = "left") => {
    g.font = `${weight} ${size}px ${family}`;
    g.fillStyle = fill;
    g.textAlign = align;
    g.textBaseline = "alphabetic";
    g.fillText(words, x, y);
  };
  const box = (g, x, y, w, h, radius) => { g.beginPath(); g.roundRect(x, y, w, h, radius); };

  function drawEvent(g, { event, labels, height: h }, coloured) {
    const w = inner;
    let [front, soft] = event.allDay ? [c.surface, c.surface] : [c.text, c.secondary];
    if (coloured && event.profiles.length) {
      const fill = g.createLinearGradient(0, 0, w, h * 0.6);
      const colours = event.profiles.map((id) => c[people.get(id).colour]);
      colours.forEach((colour, index) => {
        fill.addColorStop(clamp(index / colours.length + (index ? 0.12 : 0)), colour);
        fill.addColorStop(clamp((index + 1) / colours.length - (index < colours.length - 1 ? 0.12 : 0)), colour);
      });
      g.fillStyle = fill;
      [front, soft] = [c.surface, c.surface];
    } else g.fillStyle = event.allDay ? c.accent : c.fill;
    box(g, 0, 0, w, h, 8);
    g.fill();
    if (!event.allDay && !(coloured && event.profiles.length)) {
      g.save();
      g.clip();
      g.fillStyle = c.accent;
      g.fillRect(0, 0, 12, h);
      g.fillStyle = c.fill;
      box(g, 4, 0, w, h, 8);
      g.fill();
      g.restore();
    }
    text(g, event.time, 16, 23.6, secondary, 600, soft);
    let title = event.title;
    while (measure(title, eventSize, 600) > w - 24) title = title.replace(/.…?$/u, "…");
    text(g, title, 16, 50, eventSize, 600, front);
    for (const label of labels) {
      g.fillStyle = c.surface;
      box(g, label.x, 61.5 + label.y, label.w, 29.1, 14.5);
      g.fill();
      g.fillStyle = c[label.colour];
      g.beginPath();
      g.arc(label.x + 20, 76 + label.y, 8, 0, 7);
      g.fill();
      text(g, label.name, label.x + 36, 82.2 + label.y, secondary, 600, c[label.colour]);
    }
  }

  // The board: the grid and its headings, with nothing on it.
  const board = layer(width, height);
  {
    const { g } = board;
    g.save();
    box(g, 0, titleRow, width, height - titleRow, 24);
    g.clip();
    g.fillStyle = c.surface;
    g.fillRect(0, titleRow, width, height);
    for (const index of [0, 6]) { g.fillStyle = c.weekend; g.fillRect(1 + index * column, titleRow, column, height); }
    data.weekdays.forEach((name, index) => {
      text(g, name, 17 + index * column, titleRow + 31.4, rem, index % 6 ? 600 : 400, c.secondary);
    });
    for (const row of rows) for (const cell of row.cells) {
      if (!cell.day.day) { g.fillStyle = c.background; g.fillRect(cell.x, row.y, column, row.height); }
    }
    g.fillStyle = c.border;
    for (const row of rows) g.fillRect(0, Math.floor(row.y), width, 1);
    for (let index = 1; index < 7; index++) g.fillRect(Math.floor(1 + index * column), titleRow, 1, height);
    for (const row of rows) for (const cell of row.cells) {
      if (cell.day.today) { g.fillStyle = c.accent; g.fillRect(cell.x, row.y, column - 1, 4); }
    }
    g.restore();
    g.strokeStyle = c.border;
    box(g, 0.5, titleRow + 0.5, width - 1, height - titleRow - 1, 23.5);
    g.stroke();
  }

  // The pieces. Each sprite has room round it for the shadow it casts once it is loose.
  const pad = 14;
  const pieces = [];
  const piece = (kind, x, y, w, h, draw, fields) => {
    const sprite = (coloured, shadow) => {
      const { canvas, g } = layer(w + pad * 2, h + pad * 2);
      g.translate(pad, pad);
      if (shadow) {
        g.save();
        g.shadowColor = theme.name === "dark" ? "rgb(0 0 0 / 0.55)" : "rgb(23 35 55 / 0.28)";
        g.shadowBlur = 10 * pixelRatio;
        g.shadowOffsetY = 3 * pixelRatio;
        g.fillStyle = c.surface;
        box(g, 0.5, 0.5, w - 1, h - 1, kind === "date" ? 14 : 8);
        g.fill();
        g.restore();
      }
      draw(g, coloured, shadow);
      return canvas;
    };
    x = Math.round(x * pixelRatio) / pixelRatio;
    y = Math.round(y * pixelRatio) / pixelRatio;
    pieces.push({ kind, x, y, width: w, height: h, pad, plain: sprite(false, false), colour: sprite(true, false), loose: sprite(true, true), ...fields });
  };
  for (const row of rows) for (const { day, x, entries, more } of row.cells) {
    if (!day.day) continue;
    const words = String(day.day);
    const weight = day.weekend && !day.today ? 400 : 600;
    const w = Math.max(48, measure(words, numeral, weight) + 16 + (day.today ? 4 : 0));
    piece("date", x + 8.5, row.y + 8.5, w, 48, (g, _, shadow) => {
      if (day.today) { g.fillStyle = c.accent; box(g, 0, 0, w, 48, 24); g.fill(); }
      else if (shadow) { g.fillStyle = day.weekend ? c.weekend : c.surface; box(g, 0, 0, w, 48, 14); g.fill(); }
      text(g, words, w / 2, 35.2, numeral, weight, day.today ? c.surface : day.weekend ? c.secondary : c.text, "center");
    }, { id: day.date, day: day.day });
    for (const entry of entries) {
      piece("event", x + 8.5, row.y + entry.y, inner, entry.height, (g, coloured) => drawEvent(g, entry, coloured), { id: entry.event.id, day: day.day, colours: entry.labels.map((label) => label.colour) });
    }
    if (more) {
      piece("more", x + 8.5, row.y + more.y, inner, 48, (g) => {
        g.fillStyle = c.surface;
        box(g, 0.5, 0.5, inner - 1, 47, 8);
        g.fill();
        g.strokeStyle = c.secondary;
        g.stroke();
        text(g, `+${day.more} more`, inner / 2, 30.6, eventSize, 600, c.text, "center");
      }, { id: day.date + ":more", day: day.day });
    }
  }

  const titleSize = 2.75 * rem;
  const drawTitle = (g, alpha = 1) => {
    g.save();
    g.letterSpacing = `${-0.02 * titleSize}px`;
    text(g, data.title, 33, 57, titleSize, 700, c.text);
    g.restore();
    g.globalAlpha = alpha;
    text(g, data.now.time, width - 33, 40, 1.5 * rem, 700, c.text, "right");
    text(g, data.now.date, width - 33, 66, rem, 600, c.secondary, "right");
    g.globalAlpha = 1;
  };
  const compose = (which, ground = board.canvas) => {
    const { canvas, g } = layer(width, height);
    if (ground) g.drawImage(ground, 0, 0, width, height);
    for (const { x, y, width: w, height: h, [which]: sprite } of pieces) g.drawImage(sprite, x - pad, y - pad, w + pad * 2, h + pad * 2);
    drawTitle(g);
    return canvas;
  };
  return { width, height, rows, column, pad, pieces, board: board.canvas, plain: compose("plain"), colour: compose("colour"), ink: compose("colour", null), layer, drawTitle, titleSize };
}

/** The seconds of the opening: the calendar leaves its place on the page and settles in the middle of the screen. */
export const opening = 12;

/**
 * What every screensaver here begins with, so that the page seems to become the picture. At time 0 the calendar is
 * exactly where the page has it. Then the camera steps back until the whole month is in view, the ground dims a
 * little, and events take on their people's colours.
 */
export function stage({ canvas, size, data, theme }) {
  const c = theme.colours;
  const g = canvas.getContext("2d", { alpha: false });
  const self = { g, theme, c };
  const ground = theme.name === "dark" ? "#0B111C" : mix(c.background, c.border, 0.8);
  self.ground = ground;
  self.fit = (next, latest) => {
    size = next;
    data = latest;
    self.size = size;
    self.data = data;
    canvas.width = Math.round(size.width * size.pixelRatio);
    canvas.height = Math.round(size.height * size.pixelRatio);
    self.art = paint(data, theme, size.pixelRatio);
    self.scale = Math.min((size.height * 0.915) / self.art.height, (size.width * 0.86) / self.art.width);
    self.home = { x: (size.width - self.art.width * self.scale) / 2, y: (size.height - self.art.height * self.scale) / 2 - 6 };
    self.picture = null;
  };
  self.fit(size, data);
  /** Clears to the ground of `seconds` and leaves the context in CSS pixels. */
  self.clear = (seconds) => {
    g.setTransform(size.pixelRatio, 0, 0, size.pixelRatio, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = "source-over";
    g.fillStyle = mix(c.background, ground, smooth(seconds / 14));
    g.fillRect(0, 0, size.width, size.height);
  };
  /** The month as one picture: as the page draws it at first, in people's colours from `opening` on. */
  self.current = (seconds) => {
    if (seconds >= opening + 2) return self.art.colour;
    const at = smooth((seconds - 4) / 7);
    if (at === 0) return self.art.plain;
    self.picture ??= self.art.layer(self.art.width, self.art.height);
    const p = self.picture.g;
    p.globalAlpha = 1;
    p.drawImage(self.art.plain, 0, 0, self.art.width, self.art.height);
    p.globalAlpha = at;
    p.drawImage(self.art.colour, 0, 0, self.art.width, self.art.height);
    return self.picture.canvas;
  };
  /** Draws the opening, and says whether it is still going on. */
  self.open = (seconds) => {
    if (seconds >= opening) return false;
    const { art, scale, home } = self;
    const { calendar, title } = data.place;
    const at = smooth((seconds - 1.6) / (opening - 1.6));
    const s = lerp(1, scale, at);
    const x = lerp(calendar.x, home.x, at);
    const gridTop = lerp(calendar.y, home.y + titleRow * scale, at);
    const picture = self.current(seconds);
    const r = size.pixelRatio;
    self.clear(seconds);
    g.save();
    g.beginPath();
    g.rect(0, 0, size.width, lerp(calendar.bottom, size.height + 200, at));
    g.clip();
    g.drawImage(picture, 0, titleRow * r, picture.width, picture.height - titleRow * r, x, gridTop, art.width * s, (art.height - titleRow) * s);
    g.restore();
    // The title starts where the page's toolbar has it.
    g.save();
    g.translate(lerp(title.x - 33, home.x, at), lerp(title.y - 12, home.y, at));
    g.scale(s, s);
    art.drawTitle(g, smooth((seconds - 3) / 4));
    g.restore();
    return true;
  };
  /** Where the month stands at rest: it wanders slowly, so that nothing bright stays in one place. */
  self.rest = (seconds) => {
    const t = Math.max(0, seconds - opening);
    const ease = smooth(t / 30);
    const room = Math.max(0, self.home.x - 30);
    return {
      x: self.home.x + Math.sin(t / 47) * room * 0.55 * ease,
      y: self.home.y + Math.sin(t / 31) * Math.max(0, self.home.y - 10) * 0.7 * ease,
      s: self.scale,
    };
  };
  self.update = (next) => {
    const same = JSON.stringify([next.days, next.title, next.place, next.now.time]) === JSON.stringify([data.days, data.title, data.place, data.now.time]);
    if (!same) self.fit(size, next);
  };
  return self;
}
