// PROTOTYPE, throwaway. B, Mirror: the month between mirrors. A mirror line crosses it, water rises under it, its days
// turn over like panels, and in the middle of each round it becomes a slow kaleidoscope.
import { clamp, envelope, lerp, opening, random, smooth, stage, titleRow } from "./calendar.js";

const settle = 5;
const scenes = { mirrors: 54, water: 28, kaleidoscope: 52, panels: 24 };
const names = Object.keys(scenes);
export const cycle = names.reduce((sum, name) => sum + scenes[name] + settle, 0);

export function start(options) {
  const st = stage(options);
  const { g } = st;
  let W, H, r, art, glass;
  const prepare = () => {
    ({ width: W, height: H, pixelRatio: r } = st.size);
    art = st.art;
    // What the kaleidoscope looks at: the month's events and dates laid close as a quilt, since the grid is mostly
    // empty days. It is mirrored each way so that it repeats without a seam.
    const lanes = Array(5).fill(10);
    const cards = art.pieces.filter((piece) => piece.kind === "event" && piece.colours.length);
    const wide = cards[0].width + 10;
    const laid = [];
    for (const card of [...cards, ...cards.slice(0, 11)]) {
      const lane = lanes.indexOf(Math.min(...lanes));
      laid.push([card, 10 + lane * wide, lanes[lane]]);
      lanes[lane] += card.height + 10;
    }
    const [w, h] = [lanes.length * wide + 10, Math.min(...lanes)];
    const { canvas, g: p } = art.layer(w * 2, h * 2);
    for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      p.save();
      p.translate(w, h);
      p.scale(sx, sy);
      p.beginPath();
      p.rect(0, 0, w, h);
      p.clip();
      p.fillStyle = st.c.weekend;
      p.fillRect(0, 0, w, h);
      for (const [card, x, y] of laid) p.drawImage(card.colour, x - card.pad, y - card.pad, card.width + card.pad * 2, card.height + card.pad * 2);
      p.restore();
    }
    glass = g.createPattern(canvas, "repeat");
  };
  prepare();
  const picture = (image, at) => g.drawImage(image, at.x, at.y, art.width * at.s, art.height * at.s);
  const within = (x, y, w, h, draw) => { g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip(); draw(); g.restore(); };
  /** The bevel of a mirror: a thin line of light with a soft shade beside it. */
  const bevel = (x0, y0, x1, y1, alpha) => {
    const upright = x0 === x1;
    const shade = upright ? g.createLinearGradient(x0 - 26, 0, x0 + 26, 0) : g.createLinearGradient(0, y0 - 26, 0, y0 + 26);
    const dark = st.theme.name === "dark" ? "0 0 0" : "23 35 55";
    shade.addColorStop(0, `rgb(${dark} / 0)`);
    shade.addColorStop(0.5, `rgb(${dark} / 0.16)`);
    shade.addColorStop(1, `rgb(${dark} / 0)`);
    g.globalAlpha = alpha;
    g.fillStyle = shade;
    if (upright) g.fillRect(x0 - 26, y0, 52, y1 - y0); else g.fillRect(x0, y0 - 26, x1 - x0, 52);
    g.fillStyle = st.c.surface;
    g.globalAlpha = alpha * 0.7;
    if (upright) g.fillRect(x0 - 0.75, y0, 1.5, y1 - y0); else g.fillRect(x0, y0 - 0.75, x1 - x0, 1.5);
    g.globalAlpha = 1;
  };

  const show = {
    /** One mirror comes in from the side, then a second from below. The month slides behind them and the halves meet and part. */
    mirrors(v, at, seed, image) {
      const next = random(seed);
      const way = next() < 0.5 ? 1 : -1;
      const inwards = envelope(v, scenes.mirrors, 16, 15);
      const upwards = envelope(v - 10, scenes.mirrors - 18, 18, 17);
      const mx = W / 2 + way * (1 - inwards) * (W / 2 + 30);
      const my = lerp(H + 30, H / 2, upwards);
      // The month moves on behind the glass, so that the mirrored picture keeps changing.
      // It fills the glass: the half on show is always covered by the month from edge to edge.
      const [wide, tall] = [art.width * at.s, art.height * at.s];
      const over = Math.max(0, wide - W / 2), below = Math.max(0, tall - H / 2);
      const moved = { ...at, x: lerp(at.x, (way > 0 ? 0 : W / 2) - over * (0.5 + Math.sin(v * 0.14) * 0.46), inwards),
        y: lerp(at.y, -below * (0.52 + Math.sin(v * 0.12 + 1) * 0.4), upwards) };
      const quarter = () => {
        const [x, w] = way > 0 ? [0, mx] : [mx, W - mx];
        within(x, 0, w, H, () => picture(image, moved));
        if (inwards > 0) within(way > 0 ? mx : 0, 0, way > 0 ? W - mx : mx, H, () => {
          g.translate(mx * 2, 0);
          g.scale(-1, 1);
          picture(image, moved);
        });
      };
      within(0, 0, W, my, quarter);
      if (upwards > 0) {
        within(0, my, W, H - my, () => { g.translate(0, my * 2); g.scale(1, -1); quarter(); });
        bevel(0, my, W, my, smooth(upwards * 4));
      }
      if (inwards > 0) bevel(mx, 0, mx, H, smooth(inwards * 4));
    },
    /** Still water rises to the middle of the screen, and the month stands in it. */
    water(v, at, seed, image) {
      const tide = envelope(v, scenes.water, 8.5, 8);
      const level = lerp(H + 60, H * 0.56, tide);
      const moved = { ...at, y: at.y - tide * (at.y + art.height * at.s - level - Math.sin(v * 0.3) * 34 - 150) * 0.9 };
      within(0, 0, W, level, () => picture(image, moved));
      if (level < H) {
        const line = 3;
        const phase = random(seed)() * 9;
        for (let y = level; y < H; y += line) {
          const deep = (y - level) / (H * 0.44);
          const sway = (Math.sin(y * 0.052 - v * 1.15 + phase) + 0.6 * Math.sin(y * 0.021 + v * 0.7)) * (1.5 + deep * 17) * smooth(tide * 2);
          const above = level - (y - level) * (1 + 0.1 * deep) + Math.sin(y * 0.09 - v * 1.4) * deep * 5; // the line it reflects
          const sy = (above - moved.y) / moved.s;
          if (sy < 1 || sy > art.height - 6) continue;
          g.drawImage(image, 0, sy * r, art.width * r, (line / at.s) * r, moved.x + sway, y, art.width * at.s, line + 0.6);
        }
        const depth = g.createLinearGradient(0, level, 0, H);
        depth.addColorStop(0, st.ground + "38");
        depth.addColorStop(1, st.ground + "E6");
        g.fillStyle = depth;
        g.fillRect(0, level, W, H - level);
        bevel(0, level, W, level, 0.9 * smooth(tide * 5));
      }
    },
    /** The month falls into a ring of mirrors. The view through it drifts over the days and turns. */
    kaleidoscope(v, at, seed, image) {
      const next = random(seed);
      const folds = [6, 8, 5, 7][seed % 4]; // pairs of wedges
      const phase = next() * 100;
      const open = envelope(v, scenes.kaleidoscope, 11, 9);
      const reach = Math.hypot(W, H) / 2 + 24;
      const radius = open * reach;
      if (radius < reach) picture(image, at);
      if (radius <= 1) return;
      const t = v + phase;
      const zoom = 1.12 + Math.sin(t * 0.083) * 0.3;
      const view = new DOMMatrix()
        .rotate(t * 1.7)
        .scale(zoom / r)
        .translate(-(t * 9.5) - Math.sin(t * 0.071) * 260, -(t * 5.5) - Math.cos(t * 0.057) * 210);
      glass.setTransform(view);
      const wedge = Math.PI / folds;
      g.save();
      g.beginPath();
      g.arc(W / 2, H / 2, radius, 0, Math.PI * 2);
      g.clip();
      g.fillStyle = st.ground;
      g.fillRect(0, 0, W, H);
      g.translate(W / 2, H / 2);
      g.rotate(t * 0.021);
      g.fillStyle = glass;
      const long = reach / Math.cos(wedge / 2) + 4;
      for (let index = 0; index < folds * 2; index++) {
        g.save();
        g.rotate(Math.floor((index + 1) / 2) * 2 * wedge);
        if (index % 2) g.scale(1, -1);
        g.beginPath(); // a hair wider than its share, so that no gap shows between two wedges
        g.moveTo(-1, -0.6);
        g.lineTo(long, -0.6);
        g.lineTo(Math.cos(wedge) * long - 0.6 * Math.sin(wedge), Math.sin(wedge) * long + 0.6 * Math.cos(wedge));
        g.closePath();
        g.fill();
        g.restore();
      }
      g.restore();
      // Darker towards the corners, as down a tube, and a bright rim while the ring opens.
      const dim = g.createRadialGradient(W / 2, H / 2, H * 0.28, W / 2, H / 2, reach);
      dim.addColorStop(0, st.ground + "00");
      dim.addColorStop(1, st.ground + "B0");
      g.save();
      g.beginPath();
      g.arc(W / 2, H / 2, radius, 0, Math.PI * 2);
      g.fillStyle = dim;
      g.fill();
      if (radius < reach) {
        g.strokeStyle = st.c.accent;
        g.globalAlpha = 0.5;
        g.lineWidth = 3;
        g.stroke();
      }
      g.restore();
    },
    /** The days are panels on seven rods. They turn over in a wave, show the month back to front, and turn back. */
    panels(v, at, seed, image) {
      const next = random(seed);
      const way = next() < 0.5 ? 1 : -1;
      const top = titleRow;
      const w = art.width / 7;
      g.drawImage(image, 0, 0, art.width * r, top * r, at.x, at.y, art.width * at.s, top * at.s);
      const bands = [{ y: top, height: 49 + art.rows[0].height }, ...art.rows.slice(1)];
      bands.forEach((row, line) => {
        for (let index = 0; index < 7; index++) {
          const order = (way > 0 ? index : 6 - index) * 0.55 + line * 0.75;
          const turn = Math.PI * (smooth((v - order) / 4.6) + smooth((v - 11.5 - order) / 4.6));
          const narrow = Math.cos(turn);
          const middle = at.x + (index + 0.5) * w * at.s;
          const lift = 1 + Math.sin(turn) ** 2 * 0.05;
          const pw = w * at.s * Math.abs(narrow) * lift, ph = row.height * at.s * lift;
          const y = at.y + (row.y + row.height / 2) * at.s - ph / 2;
          if (pw < 0.4) continue;
          g.save();
          g.translate(middle, y);
          if (narrow < 0) g.scale(-1, 1);
          g.drawImage(image, index * w * r, row.y * r, w * r, row.height * r, -pw / 2, 0, pw + (narrow > 0.999 || narrow < -0.999 ? 0.5 : 0), ph + (Math.abs(narrow) > 0.999 ? 0.5 : 0));
          const shade = 1 - Math.abs(narrow);
          if (shade > 0.002) {
            g.fillStyle = st.ground;
            g.globalAlpha = shade * 0.6;
            g.fillRect(-pw / 2, 0, pw, ph);
          }
          g.restore();
        }
      });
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
      if (v >= 0) for (const [index, name] of names.entries()) {
        if (v < scenes[name]) return show[name](v, at, round * 5 + index + (name === "kaleidoscope" ? 2 : 0), image);
        v -= scenes[name] + settle;
        if (v < 0) break;
      }
      picture(image, at);
    },
    update(data) { const before = st.art; st.update(data); if (st.art !== before) prepare(); },
    resize(size) { st.fit(size, st.data); prepare(); },
    stop() { glass = art = null; },
  };
}
