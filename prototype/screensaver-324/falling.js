// PROTOTYPE, throwaway. C, Falling pieces: the month comes loose. Events and dates hang by a corner, let go, and heap up
// along the bottom of the screen while the time stands large above them. Then the month is dealt again, in date order.
import { clamp, family, lerp, opening, random, smooth, stage } from "./calendar.js";

const times = { whole: 4, loosen: 34, heap: 16, deal: 34 };
export const cycle = times.whole + times.loosen + times.heap + times.deal;
const gravity = 620; // px/s²: paper, not lead
const styles = ["tumble", "leaves", "tumble", "people"];

export function start(options) {
  const st = stage(options);
  const { g } = st;
  let W, H, art, plans = new Map();
  const prepare = () => { ({ width: W, height: H } = st.size); art = st.art; plans = new Map(); };
  prepare();

  /** Where the month stands in a round. It is dealt back in another place than it fell from. */
  const place = (round) => {
    if (round === 0) return { ...st.home, s: st.scale };
    const next = random(round * 7 + 3);
    const room = Math.max(0, st.home.x - 40);
    return { x: st.home.x + (next() * 2 - 1) * room, y: st.home.y + (next() * 2 - 1) * Math.max(0, st.home.y - 12), s: st.scale };
  };

  /** Works out one round before it starts: when each piece lets go, and where in the heap it comes to lie. */
  function plan(round) {
    if (plans.has(round)) return plans.get(round);
    const next = random(round * 101 + 17);
    const style = styles[round % styles.length];
    const [from, to] = [place(round), place(round + 1)];
    const s = st.scale;
    const floor = H - 10;
    const heap = new Float64Array(Math.ceil(W / 8) + 2).fill(floor); // the top of the heap, every 8 px
    // The last weeks let go first, as they have the least below them; each week in no particular order.
    const order = art.pieces.map((piece, index) => ({ piece, index, key: -piece.y / art.height * 2.1 + next() * 0.95 }));
    order.sort((a, b) => a.key - b.key);
    const moves = order.map(({ piece, index }, turn) => {
      const w = piece.width * s, h = piece.height * s;
      const x0 = from.x + (piece.x + piece.width / 2) * s, y0 = from.y + (piece.y + piece.height / 2) * s;
      const side = next() < 0.5 ? -1 : 1; // the top corner it hangs by
      const spread = (next() + next() + next() - 1.5) * 420;
      let xf = clamp(lerp(x0, W / 2, 0.12) + spread, w / 2 + 14, W - w / 2 - 14);
      if (style === "people" && piece.kind === "event") {
        // Each person's events fall together, in a heap of their own.
        const who = Math.max(-1, st.data.profiles.findIndex(({ colour }) => piece.colours[0] === colour));
        const lanes = st.data.profiles.length + 1;
        xf = clamp(((who < 0 ? lanes - 1 : who) + 0.5) / lanes * W + (next() - 0.5) * 210, w / 2 + 14, W - w / 2 - 14);
      }
      // Lie along the slope of the heap under it, then drop until the lower edge meets the heap.
      // It finds the lowest place nearby, as a sliding card does.
      const top = (x) => heap[clamp(Math.round(x / 8), 0, heap.length - 1)];
      const reach = w * 0.36;
      const mean = (centre) => { let sum = 0; for (let k = -3; k <= 3; k++) sum += top(centre + k * 9); return sum / 7; };
      const wanted = xf;
      let best = Infinity;
      for (let k = -9; k <= 9; k++) {
        const x = clamp(wanted + k * 38 + (next() - 0.5) * 20, w / 2 + 14, W - w / 2 - 14);
        let peak = Infinity;
        for (let q = -4; q <= 4; q++) peak = Math.min(peak, top(x + (q / 4) * (w / 2)));
        const cost = -peak + Math.abs(x - wanted) * 0.12;
        if (cost < best) { best = cost; xf = x; }
      }
      const slope = Math.atan2(mean(xf + reach) - mean(xf - reach), reach * 2);
      const af = clamp(slope * 0.85 + (next() - 0.5) * 0.3, -0.5, 0.5);
      let rest = Infinity;
      for (let k = -5; k <= 5; k++) {
        const along = (k / 5) * (w / 2 - 4);
        rest = Math.min(rest, top(xf + along * Math.cos(af)) - along * Math.sin(af) - (h / 2) / Math.cos(af));
      }
      const yf = Math.min(rest + 7, floor - h / 2 * Math.cos(af) - Math.abs(Math.sin(af)) * w / 2 + 5); // paper gives a little
      for (let x = xf - (w / 2) * Math.cos(af); x <= xf + (w / 2) * Math.cos(af); x += 4) {
        const cell = clamp(Math.round(x / 8), 0, heap.length - 1);
        heap[cell] = Math.min(heap[cell], yf + (x - xf) * Math.tan(af) - (h / 2) / Math.cos(af) + 3);
      }
      const release = times.whole + (turn / order.length) ** 0.86 * (times.loosen - 9) + next() * 0.7;
      const leaf = style === "leaves";
      const hang = 1.5 + next() * 0.9;
      const swing = side * (piece.kind === "date" ? 0.75 : 0.34) * (0.8 + next() * 0.5);
      return { piece, index, w, h, x0, y0, xf, yf, af, side, release, hang, swing, leaf, spin: next() < 0.16 && !leaf ? side * Math.PI * 2 : 0,
        sway: next() * 6.3, late: next(), bow: (next() - 0.5) * 2,
        x1: to.x + (piece.x + piece.width / 2) * s, y1: to.y + (piece.y + piece.height / 2) * s };
    });
    // Dealt in date order: each date, then what is on it.
    const back = times.whole + times.loosen + times.heap;
    [...moves].sort((a, b) => a.piece.day - b.piece.day || a.piece.y - b.piece.y).forEach((move, turn, all) => {
      move.back = back + (turn / all.length) * (times.deal - 7.5) + move.late * 0.3;
      move.flight = 4.4 + move.late * 1.6;
    });
    const planned = { from, to, moves, style };
    plans = new Map([...plans].slice(-1)).set(round, planned);
    return planned;
  }

  /** Where a piece is hung from its corner, `v` seconds after it came loose. */
  const hung = (move, v) => {
    const eased = smooth(v / 0.5);
    const angle = move.swing * (1 - Math.exp(-v * 1.5) * Math.cos(v * 5.2)) * eased;
    const [px, py] = [move.side * (move.w / 2 - 8), -move.h / 2 + 8]; // the pin, from the middle
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    return { x: move.x0 + px - (px * cos - py * sin), y: move.y0 + py - (px * sin + py * cos), angle };
  };
  function pose(move, v) {
    if (v < move.release) return null;
    let at = v - move.release;
    if (at < move.hang) return { ...hung(move, at), loose: smooth(at / 0.8) };
    const let_go = hung(move, move.hang);
    at -= move.hang;
    const drop = Math.max(1, move.yf - let_go.y);
    const lasts = move.leaf ? 2.6 + drop / 190 : Math.sqrt((2 * drop) / gravity);
    if (at < lasts) {
      const along = at / lasts;
      if (move.leaf) {
        const loose = Math.sin(along * Math.PI) ** 0.8;
        const rock = at * 1.9 + move.sway;
        return { x: lerp(let_go.x, move.xf, smooth(along)) + Math.sin(rock) * 74 * loose, y: lerp(let_go.y, move.yf, lerp(along * along, along, 0.65)) - Math.cos(rock * 2) * 9 * loose,
          angle: lerp(let_go.angle, move.af, smooth(along)) + Math.cos(rock) * 0.42 * loose, loose: 1 };
      }
      return { x: lerp(let_go.x, move.xf, along), y: let_go.y + drop * along * along, angle: lerp(let_go.angle, move.af + move.spin, along ** 1.2), loose: 1 };
    }
    at -= lasts;
    if (v < move.back) {
      // It lands, gives a small hop and rocks to rest.
      const settle = Math.exp(-at * 4.2);
      const hop = move.leaf ? 0 : Math.abs(Math.sin(at * 7.5)) * settle * 15;
      return { x: move.xf, y: move.yf - hop, angle: move.af + Math.sin(at * 11) * settle * (move.leaf ? 0.03 : 0.075), loose: 1 };
    }
    const along = clamp((v - move.back) / move.flight);
    if (along >= 1) return { x: move.x1, y: move.y1, angle: 0, loose: 0, home: true };
    const e = smooth(along);
    const arc = Math.sin(e * Math.PI);
    return { x: lerp(move.xf, move.x1, e) + move.bow * 230 * arc, y: lerp(move.yf, move.y1, e) - arc * (60 + move.late * 90),
      angle: move.af * (1 - e) + Math.sin(e * Math.PI * 2) * 0.3 * move.bow, loose: 1 - smooth((along - 0.8) / 0.2), flying: true };
  }

  const draw = (piece, sprite, at) => {
    const s = st.scale;
    g.drawImage(sprite, at.x - (piece.width / 2 + piece.pad) * s, at.y - (piece.height / 2 + piece.pad) * s, (piece.width + piece.pad * 2) * s, (piece.height + piece.pad * 2) * s);
  };
  const turned = (piece, sprite, { x, y, angle }) => {
    const s = st.scale;
    g.save();
    g.translate(x, y);
    g.rotate(angle);
    g.drawImage(sprite, -(piece.width / 2 + piece.pad) * s, -(piece.height / 2 + piece.pad) * s, (piece.width + piece.pad * 2) * s, (piece.height + piece.pad * 2) * s);
    g.restore();
  };

  return {
    frame(time) {
      const seconds = time / 1000;
      if (st.open(seconds)) return;
      st.clear(seconds);
      const since = Math.max(0, seconds - opening);
      const round = Math.floor(since / cycle);
      const v = since - round * cycle;
      const { from, to, moves } = plan(round);
      const s = st.scale;
      if (v < times.whole) {
        g.drawImage(st.current(seconds), from.x, from.y, art.width * s, art.height * s);
        return;
      }
      const heapAt = times.whole + times.loosen, dealAt = heapAt + times.heap;
      // The empty month fades as it empties, and is there again, in its next place, before the first date returns.
      const [spot, board] = v < heapAt + times.heap / 2
        ? [from, 1 - smooth((v - times.whole - 12) / 17)] : [to, smooth((v - dealAt + 5) / 9)];
      if (board > 0) {
        g.globalAlpha = board;
        g.drawImage(art.board, spot.x, spot.y, art.width * s, art.height * s);
        g.save();
        g.translate(spot.x, spot.y);
        g.scale(s, s);
        g.globalAlpha = board;
        art.drawTitle(g, board);
        g.restore();
        g.globalAlpha = 1;
      }
      // With the month out of the way, the time has the room.
      const clock = smooth((v - heapAt + 7) / 6) * smooth((dealAt - 0.5 - v) / 5);
      if (clock > 0) {
        const side = lerp(W * 0.5, W * (0.36 + 0.28 * random(round + 90)()), 0.8);
        g.textAlign = "center";
        g.textBaseline = "alphabetic";
        g.globalAlpha = clock * 0.92;
        g.fillStyle = st.c.text;
        g.font = `700 ${Math.round(H * 0.17)}px ${family}`;
        g.letterSpacing = `${-H * 0.004}px`;
        g.fillText(st.data.now.time, side, H * 0.36 - (v - heapAt) * 0.8);
        g.letterSpacing = "0px";
        g.fillStyle = st.c.secondary;
        g.font = `600 ${Math.round(H * 0.036)}px ${family}`;
        g.fillText(st.data.now.date, side, H * 0.43 - (v - heapAt) * 0.8);
        g.globalAlpha = 1;
      }
      const flying = [];
      const lying = [];
      for (const move of moves) {
        const at = pose(move, v);
        if (!at) draw(move.piece, move.piece.colour, { x: move.x0, y: move.y0 });
        else if (at.home) draw(move.piece, move.piece.colour, at);
        else (at.flying ? flying : lying).push([move, at]);
      }
      for (const [{ piece }, at] of [...lying, ...flying]) {
        if (at.loose < 1) turned(piece, piece.colour, at);
        g.globalAlpha = at.loose;
        turned(piece, piece.loose, at);
        g.globalAlpha = 1;
      }
    },
    update(data) { const before = st.art; st.update(data); if (st.art !== before) { art = st.art; plans = new Map(); } },
    resize(size) { st.fit(size, st.data); prepare(); },
    stop() { plans.clear(); art = null; },
  };
}
