// The glass look on a canvas (browser/glass-painting.ts), on a stand-in canvas: the colours are those of the design tokens.
// How it compares with what Firefox draws of the stylesheet is for test/browser/idle-picture-look.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { paintGlass, paintWash } from "../src/browser/glass-painting.ts";
import type { ScreensaverTheme } from "../src/browser/screensaver.ts";
import { colour, contrast, pictureColours, themes, washes, type Theme } from "../src/design-tokens.ts";
import { themeOf } from "./june-calendar.ts";
import { StandInCanvas, withEveryPixel } from "./stand-in-canvas.ts";

const [width, height] = [192, 108];
const everyTheme = Object.keys(themes) as Theme[];
/** What a painter leaves on a canvas of its own: the colour at a place, as "#RRGGBB". */
function painted(paint: (brush: ReturnType<StandInCanvas["getContext"]>) => void) {
  const canvas = withEveryPixel(() => new StandInCanvas(width, height));
  paint(canvas.getContext());
  return (x: number, y: number) => {
    const at = (y * width + x) * 4;
    return "#" + [...canvas.pixels.subarray(at, at + 3)].map((channel) => channel.toString(16).padStart(2, "0")).join("").toUpperCase();
  };
}
/** Whether two colours are the same but for how a canvas rounds. */
function assertNear(one: string, other: string, what: string) {
  const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  const [first, second] = [channels(one), channels(other)];
  assert.ok(first.every((channel, index) => Math.abs(channel - second[index]) <= 6), `${what}: ${one} and ${other}`);
}

test("the ground has each theme's wash, its fields of colour where the page has them, and a plain page's is its background", () => {
  for (const theme of everyTheme) {
    const at = painted((brush) => paintWash(brush, { width, height }, themeOf(theme)));
    assertNear(at(0, 0), washes[theme].base[0], `${theme}, upper left`);
    assertNear(at(2, 105), washes[theme].lowerLeft, `${theme}, lower left`);
    assertNear(at(190, 50), washes[theme].right, `${theme}, right`);
    assertNear(at(170, 106), washes[theme].lowerRight, `${theme}, lower right`);
    const plain = painted((brush) => paintWash(brush, { width, height }, { ...themeOf(theme), plain: true }));
    for (const [x, y] of [[0, 0], [2, 105], [190, 50], [170, 106]]) assert.equal(plain(x, y), colour("color.background", theme));
  }
});

test("words of both text colours can be read on every colour of the glass, in both themes", () => {
  for (const theme of everyTheme) {
    const glass = pictureColours(theme);
    for (const surface of [glass["glass-start"], glass["glass-middle"], glass["glass-end"]]) {
      for (const text of ["color.text.primary", "color.text.secondary"] as const) assert.ok(contrast(colour(text, theme), surface) >= 4.5, `${theme}: ${text} on ${surface}`);
    }
  }
});

test("the time and the date can be read on every part of the ground, in both themes", () => {
  for (const theme of everyTheme) {
    const { base, lowerLeft, right, lowerRight } = washes[theme];
    for (const ground of [...base, lowerLeft, right, lowerRight]) assert.ok(contrast(colour("color.text.primary", theme), ground) >= 4.5, `${theme}: ${ground}`);
  }
});

test("a capsule is opaque glass with a lens edge, keeps the fill it is given, and on a plain page is the plain surface with an outline", () => {
  const box = { x: 20, y: 20, width: 150, height: 60 };
  const capsule = (theme: ScreensaverTheme, options = {}) => painted((brush) => {
    paintWash(brush, { width, height }, theme);
    paintGlass(brush, box, 30, theme, options);
  });
  for (const name of everyTheme) {
    const theme = themeOf(name);
    const at = capsule(theme);
    assertNear(at(95, 50), theme.colours.glassMiddle, `${name}, the middle`);
    assert.notEqual(at(95, 21), at(95, 50), `${name}, the edge`);
    assertNear(capsule(theme, { fill: theme.colours.accent, moves: true })(95, 50), theme.colours.accent, `${name}, filled`);
    const plain = capsule({ ...theme, plain: true });
    assert.equal(plain(95, 50), theme.colours.surface);
    assertNear(plain(95, 21), theme.colours.secondary, `${name}, the outline`);
  }
});
