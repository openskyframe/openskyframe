// PROTOTYPE, throwaway. A, Glitch: the month is a picture that will not quite hold. It slips, tears, rolls and smears,
// one fault at a time, and settles between them. Every move is eased and no part blinks: nothing here strobes.
import { clamp, envelope, lerp, opening, random, smooth, stage, titleRow } from "./calendar.js";

const settle = 5; // seconds whole between two faults
const faults = { slip: 17, tear: 17, reels: 27, smear: 22, echo: 18, ripple: 15 };
const names = Object.keys(faults);
export const cycle = names.reduce((sum, name) => sum + faults[name] + settle, 0);

export function start(options) {
  const st = stage(options);
  const { g } = st;
  let W, H, r, art, inks, soft;
  const softness = 36; // px of the picture to one of `soft`
  const prepare = () => {
    ({ width: W, height: H, pixelRatio: r } = st.size);
    art = st.art;
    // Two plates of the pieces in one colour each, which show at the edges of a part that is out of register.
    // The threads of a smear are drawn from a picture blurred along its lines: sharp type would make them flicker.
    soft = new OffscreenCanvas(Math.ceil(art.width / softness), art.colour.height);
    const s = soft.getContext("2d");
    s.imageSmoothingQuality = "high";
    s.drawImage(art.colour, 0, 0, soft.width, soft.height);
    inks = ["teal", "rose"].map((name) => {
      const { canvas, g: p } = art.layer(art.width, art.height);
      p.drawImage(art.ink, 0, 0, art.width, art.height);
      p.globalCompositeOperation = "source-in";
      p.fillStyle = st.c[name];
      p.fillRect(0, 0, art.width, art.height);
      return canvas;
    });
  };
  prepare();
  /** Draws a part of the picture, given in the picture's own units, moved by (dx, dy) on the screen. */
  const part = (image, at, sx, sy, sw, sh, dx = 0, dy = 0) => {
    const x0 = clamp(sx, 0, art.width), y0 = clamp(sy, 0, art.height);
    const w = clamp(sx + sw, 0, art.width) - x0, h = clamp(sy + sh, 0, art.height) - y0;
    if (w <= 0 || h <= 0) return;
    g.drawImage(image, x0 * r, y0 * r, w * r, h * r, at.x + x0 * at.s + dx, at.y + y0 * at.s + dy, w * at.s, h * at.s);
  };
  const whole = (image, at) => part(image, at, 0, 0, art.width, art.height);
  /** From one held value to the next in quick eased steps: a slip, not a slide. */
  const steps = (seconds, every, quick, value) => {
    const index = Math.floor(seconds / every);
    return lerp(value(index - 1), value(index), smooth((seconds - index * every) / quick));
  };

  const show = {
    /** Bands lose their grip and jump sideways, out of register with their own colours. */
    slip(v, at, seed, image) {
      const next = random(seed);
      let y = 0;
      while (y < art.height) {
        const h = 26 + next() ** 2 * 190;
        const loose = next() < 0.72;
        const late = next() * 3.4;
        const every = 2.1 + next() * 2.4;
        const key = Math.floor(next() * 1e6);
        const hold = loose ? envelope(v - late, faults.slip - late - next() * 3, 0.7, 1.3) : 0;
        const dx = hold && hold * steps(v, every, 0.55, (index) => (random(key + index)() - 0.5) * 460);
        if (Math.abs(dx) > 0.5) {
          const apart = clamp(Math.abs(dx) / 14, 0, 11) * Math.sign(dx);
          g.globalAlpha = 0.5 * Math.min(1, Math.abs(apart) / 5);
          part(inks[0], at, 0, y, art.width, h, dx - apart * 1.6);
          part(inks[1], at, 0, y, art.width, h, dx + apart * 1.6);
          g.globalAlpha = 1;
          part(image, at, 0, y, art.width, h, dx);
          g.globalAlpha = 0.14 * Math.min(1, Math.abs(apart) / 5);
          part(inks[1], at, 0, y, art.width, h, dx + apart * 0.7);
          g.globalAlpha = 1;
        } else part(image, at, 0, y, art.width, h);
        y += h;
      }
    },
    /** The sheet tears along a ragged diagonal and its halves come apart. */
    tear(v, at, seed, image) {
      const next = random(seed);
      const lean = (next() < 0.5 ? -1 : 1) * (180 + next() * 200);
      const middle = art.height * (0.4 + next() * 0.25);
      const line = Array.from({ length: 34 }, (_, index) => {
        const along = index / 33;
        return [lerp(-60, art.width + 60, along), middle + lean * (along - 0.5) + (next() - 0.5) * 46];
      });
      const run = clamp((v - 0.4) / 4.2); // how far across the tear has run
      const gap = envelope(v, faults.tear, 6.5, 4.5);
      const sway = Math.sin(v * 0.55) * 0.5 + 0.5;
      const half = (sign) => {
        g.save();
        // The halves pivot on the end that tears last.
        const px = at.x + art.width * at.s, py = at.y + line[33][1] * at.s;
        g.translate(px, py);
        g.rotate(sign * gap * (0.035 + 0.018 * sway));
        g.translate(-px - sign * gap * (26 + 34 * sway), -py + sign * gap * 20);
        g.translate(at.x, at.y);
        g.scale(at.s, at.s);
        const shape = new Path2D();
        shape.moveTo(-60, sign < 0 ? art.height + 60 : -60);
        for (const [x, y] of line) shape.lineTo(x, y);
        shape.lineTo(art.width + 60, sign < 0 ? art.height + 60 : -60);
        shape.closePath();
        g.save();
        g.clip(shape);
        g.drawImage(image, 0, 0, art.width, art.height);
        g.restore();
        // The torn edge: a pale fibre line with one colour out of register along it, as far as the tear has run.
        const seen = smooth(gap * 3 + run * 0.4) * run;
        if (seen > 0.01) {
          const edge = new Path2D();
          line.forEach(([x, y], index) => { if (index / 33 <= run && x > -20 && x < art.width + 20) edge.lineTo(clamp(x, 0, art.width), y); });
          g.lineJoin = "round";
          g.globalAlpha = 0.55 * smooth(gap * 2.5);
          g.strokeStyle = sign < 0 ? st.c.rose : st.c.teal;
          g.lineWidth = 9;
          g.translate(0, sign * -4);
          g.stroke(edge);
          g.translate(0, sign * 4);
          g.globalAlpha = 0.9 * smooth(v / 1.5) * smooth((faults.tear - v) / 1.5);
          g.strokeStyle = st.c.surface;
          g.lineWidth = 5;
          g.stroke(edge);
        }
        g.restore();
      };
      half(-1);
      half(1);
    },
    /** The seven weekdays roll up and down like reels, a week or two at a time, and lock again one by one. */
    reels(v, at, seed, image) {
      const next = random(seed);
      const head = titleRow + 49;
      part(image, at, 0, 0, art.width, head);
      const body = art.height - head;
      for (let index = 0; index < 7; index++) {
        const way = next() < 0.5 ? -1 : 1;
        const early = 0.5 + index * 0.45 + next() * 0.5;
        const late = 14.2 + index * 0.95;
        const last = art.rows.length - 1;
        const first = 1 + Math.floor(next() * (last - 1));
        const halts = [0, art.rows[first].y - head, art.rows[first + 1 + Math.floor(next() * (last - first))].y - head, body];
        const times = [early, lerp(early, late, 0.36), lerp(early, late, 0.7), late];
        let roll = 0;
        for (let halt = 1; halt < 4; halt++) roll += (halts[halt] - halts[halt - 1]) * smooth((v - times[halt - 1]) / 5.6);
        if (v > late + 5.7) roll = 0;
        roll = (((way * roll) % body) + body) % body;
        const x = index ? 1 + index * art.column : 0;
        const w = index % 6 ? art.column : art.column + 1;
        part(image, at, x, head, w, body - roll, 0, roll * at.s);
        if (roll > 0.01) part(image, at, x, art.height - roll, w, roll, 0, (roll - body) * at.s);
      }
    },
    /** A front crosses the month and draws whatever it touches out into long threads of colour. */
    smear(v, at, seed, image) {
      const next = random(seed);
      const way = next() < 0.5 ? 1 : -1;
      const band = 13;
      const reach = envelope(v, faults.smear, 9.5, 8.5);
      const wobble = [next() * 9, next() * 9, next() * 9];
      for (let y = 0; y < art.height; y += band) {
        const ragged = Math.sin(y * 0.011 + wobble[0] + v * 0.21) * 170 + Math.sin(y * 0.037 + wobble[1] - v * 0.16) * 80 + Math.sin(y * 0.19 + wobble[2]) * 34;
        const from = art.width + 300 - reach * (art.width * 0.8 + 300) + ragged; // left of this the picture is whole
        const h = Math.min(band, art.height - y) + 0.6;
        const keep = clamp(from, 2, art.width);
        const sx = way > 0 ? 0 : art.width - keep;
        part(image, at, sx, y, keep, h);
        if (keep >= art.width) continue;
        // The last column of the whole part, drawn out to the edge of the screen.
        const column = way > 0 ? keep - 2 : art.width - keep;
        const edge = at.x + (way > 0 ? keep : art.width - keep) * at.s;
        const far = way > 0 ? W : 0;
        g.drawImage(soft, clamp(column / softness - 0.5, 0, soft.width - 1), y * r, 1, Math.min(h, art.height - y) * r, Math.min(edge, far), at.y + y * at.s, Math.abs(far - edge), h * at.s);
      }
      // The threads thin out towards the edge of the screen.
      const [x0, x1] = way > 0 ? [at.x + art.width * at.s * 0.55, W] : [at.x + art.width * at.s * 0.45, 0];
      const veil = g.createLinearGradient(x0, 0, x1, 0);
      veil.addColorStop(0, st.ground + "00");
      veil.addColorStop(1, st.ground);
      g.globalAlpha = smooth(reach * 3);
      g.fillStyle = veil;
      g.fillRect(0, at.y - 2, W, art.height * at.s + 4);
      g.globalAlpha = 1;
    },
    /** Pieces of the month wander off and leave a trail of themselves. */
    echo(v, at, seed, image) {
      whole(image, at);
      const next = random(seed);
      const events = art.pieces.filter((piece) => piece.kind === "event");
      for (let index = 0; index < 9; index++) {
        const piece = events[Math.floor(next() * events.length)];
        const late = index * 0.55 + next() * 0.5;
        const out = envelope(v - late, faults.echo - late - 0.4 - next() * 2, 5.5, 4.5);
        const angle = next() * Math.PI * 2;
        const far = 170 + next() * 260;
        const bend = (next() - 0.5) * 2.4;
        if (out < 0.002) continue;
        const copies = 15;
        for (let copy = 0; copy <= copies; copy++) {
          const along = (copy / copies) * out;
          const turn = angle + bend * along;
          const dx = Math.cos(turn) * far * along, dy = Math.sin(turn) * far * 0.7 * along;
          g.globalAlpha = copy === copies ? 1 : 0.22 + 0.5 * (copy / copies);
          g.drawImage(piece.colour, at.x + (piece.x - piece.pad) * at.s + dx, at.y + (piece.y - piece.pad) * at.s + dy,
            (piece.width + piece.pad * 2) * at.s, (piece.height + piece.pad * 2) * at.s);
        }
        g.globalAlpha = 1;
      }
    },
    /** A slack signal: one long wave passes down the picture and drags its lines aside. */
    ripple(v, at, seed, image) {
      const next = random(seed);
      const lines = 5;
      const way = next() < 0.5 ? 1 : -1;
      const front = lerp(-420, art.height + 420, v / faults.ripple);
      const wave = (y) => {
        const near = clamp(1 - Math.abs(y - front) / 420);
        return way * near * near * (3 - 2 * near) * (Math.sin((y - front) * 0.021) * 92 + Math.sin(y * 0.083 + v * 1.1) * 13);
      };
      for (let y = 0; y < art.height; y += lines) part(image, at, 0, y, art.width, lines + 0.7, wave(y));
    },
  };

  return {
    frame(time) {
      const seconds = time / 1000;
      if (st.open(seconds)) return;
      st.clear(seconds);
      const at = st.rest(seconds);
      const image = st.current(seconds);
      const since = seconds - opening - 3;
      const round = Math.max(0, Math.floor(since / cycle));
      let v = since - round * cycle;
      // The same six faults in another order, and with other numbers, every time round.
      const next = random(round + 11);
      const order = round ? names.map((name) => [next(), name]).sort((a, b) => a[0] - b[0]).map(([, name]) => name) : names;
      if (v >= 0) for (const [index, name] of order.entries()) {
        if (v < faults[name]) return show[name](v, at, round * 31 + index + 5, image);
        v -= faults[name] + settle;
        if (v < 0) break;
      }
      whole(image, at);
    },
    update(data) { const before = st.art; st.update(data); if (st.art !== before) prepare(); },
    resize(size) { st.fit(size, st.data); prepare(); },
    stop() { inks = soft = art = null; },
  };
}
