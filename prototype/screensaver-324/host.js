// PROTOTYPE, throwaway. The wall page's trusted side of the screensaver, and the switcher.
//
// The host decides everything a screensaver may not: when it runs, what data it gets, that reduced effects means a
// still calendar, and what a touch does. A screensaver module only ever gets a canvas, a size, data and a theme.
import { paint } from "./calendar.js";
import * as falling from "./falling.js";
import * as glitch from "./glitch.js";
import * as mirror from "./mirror.js";

const variants = { A: ["Glitch", glitch], B: ["Mirror", mirror], C: ["Falling pieces", falling] };
const keys = Object.keys(variants);
const root = document.documentElement;
const query = new URLSearchParams(location.search);
const state = {
  variant: keys.includes(query.get("variant")) ? query.get("variant") : "A",
  theme: query.get("theme") === "dark" ? "dark" : "light",
  effects: query.get("effects") === "reduced" ? "reduced" : "full",
  speed: query.get("speed") === "4" ? 4 : 1,
  bar: query.get("bar") === "hidden" ? "hidden" : "shown",
};
const received = JSON.parse(document.querySelector("#proto-data").textContent);
const lessMotion = matchMedia("(prefers-reduced-motion: reduce)");

// ---- What the page tells a screensaver ----
/** Where the calendar stands on the page: without it no screensaver could begin where the page left off. */
function place() {
  const calendar = document.querySelector(".calendar").getBoundingClientRect();
  const title = document.querySelector("h1").getBoundingClientRect();
  return {
    rem: parseFloat(getComputedStyle(root).fontSize),
    calendar: { x: calendar.x, y: calendar.y, width: calendar.width, bottom: document.querySelector("main").getBoundingClientRect().bottom },
    title: { x: title.x, y: title.y },
  };
}
function theme() {
  const style = getComputedStyle(root);
  const of = (name) => style.getPropertyValue(name).trim();
  const colours = { background: "color-background", surface: "color-surface-calendar", text: "color-text-primary", secondary: "color-text-secondary",
    border: "color-border", accent: "color-accent", weekend: "fill-weekend", fill: "fill-accent" };
  for (const name in colours) colours[name] = of("--" + colours[name]);
  for (const { colour } of received.profiles) colours[colour] = of("--profile-" + colour);
  return { name: state.theme, colours };
}
const size = () => ({ width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio || 1 });
const began = performance.now();
/** The household's clock stands at 12:20 PM when the page loads and runs from there. */
function data() {
  const instant = received.now.instant + (performance.now() - began);
  const say = (options) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", ...options }).format(instant);
  return { ...received, place: place(),
    now: { instant, time: say({ hour: "numeric", minute: "2-digit" }), date: say({ weekday: "long", month: "long", day: "numeric" }) } };
}

// ---- Running it ----
let canvas = null, saver = null, frameRequest = 0, clockTimer = 0, elapsed = 0, last = 0, held = false;
const reduced = () => state.effects === "reduced" || lessMotion.matches;

/** Reduced effects, for every screensaver: the host itself draws the whole month once, and nothing moves. */
function still(stamp = 0) {
  const [{ width, height, pixelRatio }, look, now] = [size(), theme(), data()];
  canvas.width = width * pixelRatio;
  canvas.height = height * pixelRatio;
  const art = paint(now, look, pixelRatio);
  const g = canvas.getContext("2d", { alpha: false });
  g.scale(pixelRatio, pixelRatio);
  g.fillStyle = look.colours.background;
  g.fillRect(0, 0, width, height);
  const scale = Math.min((height * 0.915) / art.height, (width * 0.86) / art.width);
  // Each minute's new time comes with a new place a few pixels away, so that no line burns in.
  const [dx, dy] = [Math.sin(stamp * 0.9) * 60, Math.cos(stamp * 1.3) * 14];
  g.drawImage(art.plain, (width - art.width * scale) / 2 + dx, (height - art.height * scale) / 2 - 6 + dy, art.width * scale, art.height * scale);
}
function begin(from = 0) {
  end();
  canvas = document.createElement("canvas");
  canvas.id = "proto-saver";
  canvas.setAttribute("aria-hidden", "true");
  document.body.append(canvas);
  elapsed = from;
  let minutes = 0;
  if (reduced()) {
    still();
    clockTimer = setInterval(() => still(++minutes), 60_000);
  } else {
    if (!from) canvas.classList.add("arriving");
    saver = variants[state.variant][1].start({ canvas, size: size(), data: data(), theme: theme() });
    saver.frame(elapsed);
    last = performance.now();
    const step = (now) => {
      frameRequest = requestAnimationFrame(step);
      if (held) { last = now; return; }
      elapsed += Math.max(0, Math.min(100, now - last)) * state.speed;
      last = now;
      saver.frame(elapsed);
    };
    frameRequest = requestAnimationFrame(step);
    clockTimer = setInterval(() => saver.update(data()), 5_000);
  }
  root.dataset.saver = "running";
}
/** Ends it at once. With `shield` the clear canvas stays to swallow the rest of the gesture. */
function end(shield = false) {
  cancelAnimationFrame(frameRequest);
  clearInterval(clockTimer);
  saver?.stop();
  saver = null;
  root.dataset.saver = "awake";
  if (shield && canvas) canvas.className = "shield";
  else { canvas?.remove(); canvas = null; }
}

// ---- Waking ----
const running = () => root.dataset.saver === "running";
const swallow = (event) => { if (event.cancelable) event.preventDefault(); event.stopImmediatePropagation(); };
const onBar = (event) => bar.contains(event.target);
const barKeys = ["ArrowLeft", "ArrowRight", "h", "H"];
let lift = 0;
const wakingKeys = new Set();
const lower = () => { clearTimeout(lift); lift = 0; if (canvas?.className === "shield") { canvas.remove(); canvas = null; } };
for (const kind of ["pointerdown", "mousedown", "touchstart", "pointerup", "mouseup", "touchend", "pointercancel", "click", "auxclick", "dblclick", "contextmenu", "wheel"]) {
  addEventListener(kind, (event) => {
    if (onBar(event)) return;
    if (running()) {
      if (!["pointerdown", "mousedown", "touchstart", "click", "wheel"].includes(kind)) return swallow(event);
      swallow(event);
      end(true);
      if (kind === "click" || kind === "wheel") lower();
      return;
    }
    if (canvas?.className !== "shield") return;
    swallow(event);
    clearTimeout(lift);
    // The click comes after the finger lifts, and may not come at all, after a long press or a drag.
    if (kind === "click" || kind === "contextmenu") lower();
    else if (kind === "pointerup" || kind === "touchend" || kind === "pointercancel") lift = setTimeout(lower, 400);
  }, { capture: true, passive: false });
}
for (const kind of ["keydown", "keypress", "keyup"]) {
  addEventListener(kind, (event) => {
    if (onBar(event) || barKeys.includes(event.key)) return;
    if (kind === "keydown" && running()) { wakingKeys.add(event.code); end(); return swallow(event); }
    if (wakingKeys.has(event.code)) { swallow(event); if (kind === "keyup") wakingKeys.delete(event.code); }
  }, { capture: true });
}
addEventListener("resize", () => { if (!running()) return; if (saver) { saver.resize(size()); saver.update(data()); saver.frame(elapsed); } else still(); });
lessMotion.addEventListener("change", () => { if (running()) begin(); });

// ---- The switcher ----
const bar = document.createElement("div");
bar.id = "proto-switcher";
bar.setAttribute("role", "toolbar");
bar.setAttribute("aria-label", "Prototype switcher");
bar.innerHTML = '<button data-do="previous" aria-label="Previous variant">←</button><output></output><button data-do="next" aria-label="Next variant">→</button>'
  + '<button data-do="theme"></button><button data-do="effects"></button><button data-do="speed"></button><button data-do="restart">Start now</button><button data-do="hide">Hide (H)</button>';
function show() {
  root.dataset.theme = state.theme;
  root.dataset.effects = state.effects;
  const now = new URLSearchParams(location.search);
  for (const name in state) now.set(name, state[name]);
  now.delete("at");
  history.replaceState(history.state, "", "?" + now + location.hash);
  bar.hidden = state.bar === "hidden";
  const say = (name, text) => { bar.querySelector(`[data-do="${name}"]`).textContent = text; };
  bar.querySelector("output").textContent = `${state.variant} (${variants[state.variant][0]})`;
  say("theme", "Theme: " + state.theme);
  say("effects", "Effects: " + state.effects);
  say("speed", `Speed: ${state.speed}x`);
}
const step = (by) => { state.variant = keys[(keys.indexOf(state.variant) + by + keys.length) % keys.length]; show(); begin(); };
const actions = {
  previous: () => step(-1), next: () => step(1),
  theme() { state.theme = state.theme === "light" ? "dark" : "light"; show(); if (running()) begin(elapsed); },
  effects() { state.effects = state.effects === "full" ? "reduced" : "full"; show(); if (running()) begin(); },
  speed() { state.speed = state.speed === 1 ? 4 : 1; show(); },
  restart: () => begin(),
  hide() { state.bar = state.bar === "hidden" ? "shown" : "hidden"; show(); },
};
bar.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  actions[button.dataset.do]();
  button.blur(); // so that the next key wakes the calendar and does not press the bar
});
addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.("input, textarea, select, [contenteditable]")) return;
  const action = { ArrowLeft: "previous", ArrowRight: "next", h: "hide", H: "hide" }[event.key];
  if (action) { event.preventDefault(); actions[action](); }
});

document.body.append(bar);
show();
// The page shows its calendar once its own scripts have run.
const ready = () => document.querySelector("main")?.hidden ? requestAnimationFrame(ready) : begin(Number(query.get("at") ?? 0) * 1000);
document.fonts.ready.then(ready);

// For the checks alone: hold the show and draw any moment of it.
globalThis.prototypeSaver = {
  get elapsed() { return elapsed; },
  cycle: () => variants[state.variant][1].cycle,
  draw(seconds) { held = true; canvas.classList.remove("arriving"); elapsed = seconds * 1000; saver.frame(elapsed); },
  go() { held = false; },
  canvas: () => canvas,
};
