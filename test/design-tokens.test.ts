import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  colour, colourRoles, composite, contrast, materialExtremes, materials, mixes, pairingContrast, pairings, profilePalette, sizes, tokenDeclarations,
} from "../src/design-tokens.ts";
import { stylesheet } from "../src/stylesheet.ts";

test("the colour roles are the light values of DESIGN.md §6, unchanged", () => {
  const design = readFileSync(new URL("../docs/product/DESIGN.md", import.meta.url), "utf8");
  const rows = [...design.matchAll(/^\| (color\.[a-z.]+) \| (#[0-9A-F]{6}) \| #[0-9A-F]{6} \|$/gm)].map(([, role, light]) => [role, light]);

  assert.equal(rows.length, 9);
  assert.deepEqual(colourRoles, Object.fromEntries(rows));
});

test("contrast is the WCAG ratio, and a colour over a backdrop is their weighted mean", () => {
  assert.equal(contrast("#000000", "#FFFFFF"), 21);
  assert.equal(contrast("#FFFFFF", "#000000"), 21);
  assert.equal(contrast("#285E9F", "#285E9F"), 1);
  assert.equal(Math.round(contrast("#767676", "#FFFFFF") * 100) / 100, 4.54);
  assert.equal(composite("#000000", 0.5, "#FFFFFF"), "#808080");
  assert.equal(composite("#285E9F", 1, "#FFFFFF"), "#285E9F");
  assert.equal(composite("#285E9F", 0, "#FAFCFF"), "#FAFCFF");
});

test("every declared pairing reaches its contrast: 4.5 for text and 3 for large text, boundaries, focus and graphics, with a translucent material over its lightest and its darkest backdrop", () => {
  const short = pairings.filter((pairing) => pairingContrast(pairing) < pairing.atLeast)
    .map((pairing) => `${pairing.what}: ${pairing.colour} on ${pairing.on} is ${pairingContrast(pairing).toFixed(2)}, needs ${pairing.atLeast}`);

  assert.deepEqual(short, []);
  assert.ok(pairings.length > 20);
  for (const { atLeast } of pairings) assert.ok(atLeast === 4.5 || atLeast === 3);
  // A material is checked where it is weakest: the darkest thing that may lie under it.
  const glassText = pairings.find(({ colour, on }) => colour === "color.text.secondary" && on === "glass");
  assert.ok(glassText);
  assert.equal(pairingContrast(glassText), contrast(colourRoles["color.text.secondary"], materialExtremes("glass")[1]));
  assert.ok(pairingContrast(glassText) < contrast(colourRoles["color.text.secondary"], colourRoles["color.surface.calendar"]));
});

test("the profile palette has the eight stable keys, each with its name in words, declared with a text pairing on every surface a profile label sits on, and none is the success, warning or error colour", () => {
  assert.deepEqual(Object.keys(profilePalette), ["sky", "teal", "violet", "rose", "indigo", "moss", "clay", "slate"]);
  assert.deepEqual(Object.values(profilePalette).map(({ name }) => name), ["Sky", "Teal", "Violet", "Rose", "Indigo", "Moss", "Clay", "Slate"]);
  for (const key of Object.keys(profilePalette)) {
    const surfaces = pairings.filter((pairing) => pairing.colour === `profile.${key}`).map(({ on, atLeast }) => [on, atLeast]);
    assert.deepEqual(surfaces, [
      ["color.surface.calendar", 4.5], ["color.background", 4.5], ["fill.accent", 4.5], ["fill.accent.pressed", 4.5], ["fill.weekend", 4.5], ["fill.warning", 4.5],
    ], key);
  }
  const signals = [colourRoles["color.success"], colourRoles["color.warning"], colourRoles["color.error"]];
  for (const { value } of Object.values(profilePalette)) assert.ok(!signals.includes(value as never), value);
});

test("a pressed filter button's text, its word hidden, and a delete link on a solid surface each have a declared text pairing", () => {
  const declared = (colour: string, on: string) => pairings.some((pairing) => pairing.colour === colour && pairing.on === on && pairing.atLeast === 4.5);
  assert.ok(declared("color.text.primary", "fill.accent.pressed"));
  assert.ok(declared("color.text.secondary", "fill.accent.pressed"));
  assert.ok(declared("color.error", "color.surface.calendar"));
});

test("the border role is used for dividers only: it cannot bound a control on any surface", () => {
  for (const surface of ["color.background", "color.surface.calendar"] as const) {
    assert.ok(contrast(colourRoles["color.border"], colourRoles[surface]) < 3);
  }
  assert.deepEqual(pairings.filter((pairing) => pairing.colour === "color.border"), []);
});

test("sizes are within what DESIGN.md §6 gives", () => {
  assert.deepEqual(sizes.space, [4, 8, 12, 16, 24, 32]);
  assert.deepEqual(sizes.radius, { compact: 8, card: 16, panel: 24, pill: 999 });
  assert.ok(sizes.type.event >= 16 && sizes.type.event <= 18 && sizes.type.body >= 16 && sizes.type.body <= 18);
  assert.ok(sizes.type.secondary >= 14 && sizes.type.label <= 16);
  assert.ok(sizes.type.heading >= 24 && sizes.type.title <= 32 && sizes.type.numeral >= 24 && sizes.type.numeral <= 32);
  assert.ok(sizes.type.display >= 36 && sizes.type.display <= 48);
  assert.ok(sizes.touch >= 48 && sizes.control >= sizes.touch);
  assert.ok(sizes.motion >= 120 && sizes.motion <= 220);
  assert.deepEqual(sizes.frame, { margin: 24, gap: 16 });
  for (const { blur } of Object.values(materials)) assert.ok(blur >= 12 && blur <= 24);
});

test("the stylesheet as served opens with the token declaration and names no colour outside it", () => {
  const declaration = tokenDeclarations();
  assert.ok(stylesheet.startsWith(declaration));
  for (const [role, value] of Object.entries(colourRoles)) {
    assert.ok(declaration.includes(`--${role.replaceAll(".", "-")}: ${value};`), role);
  }
  for (const name of Object.keys(mixes)) {
    assert.ok(declaration.includes(`--${name.replaceAll(".", "-")}: ${colour(name as keyof typeof mixes)};`), name);
  }
  for (const [key, { value }] of Object.entries(profilePalette)) assert.ok(declaration.includes(`--profile-${key}: ${value};`), key);

  const rest = stylesheet.slice(declaration.length);
  assert.deepEqual(rest.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color-mix|color)\(/gi) ?? [], []);
  const named = /:\s*(?:white|black|red|blue|green|gr[ae]y|silver|navy|orange|yellow)\b/gi;
  assert.deepEqual(rest.match(named) ?? [], []);
  // Every custom property the stylesheet reads is one the declaration makes.
  const read = new Set([...rest.matchAll(/var\((--[a-z0-9-]+)/g)].map(([, name]) => name));
  const declared = new Set([...declaration.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map(([, name]) => name));
  assert.deepEqual([...read].filter((name) => !declared.has(name)), []);
});
