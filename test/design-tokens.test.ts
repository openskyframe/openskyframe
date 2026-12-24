import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  colour, composite, contrast, depth, luminance, materialBackdrops, materialExtremes, materials, mixes, pairingContrast, pairings, profilePalette,
  drawnTypeSize, rootFontSize, rootRem, shadowColour, sizes, themes, tokenDeclarations, viewRoles, type Theme, type TypeToken,
} from "../src/design-tokens.ts";
import { wallHooks } from "../src/browser/wall-markup.ts";
import { stylesheet } from "../src/stylesheet.ts";

const everyTheme: Theme[] = ["light", "dark"];

/**
 * The blocks of the token declaration: the light theme for every browser, the dark theme for a browser that asks for
 * a dark colour scheme, and each theme for a page that states it as a wall display's appearance, in that order.
 */
function declarationBlocks() {
  const [light, rest] = tokenDeclarations().split("@media (prefers-color-scheme: dark) {");
  assert.ok(rest, "Expected one block for a dark colour-scheme preference");
  const [dark, ...stated] = rest.split(/\n(?=\[)/);
  const statedTheme = (theme: Theme) => {
    const opening = `[${wallHooks.appearanceTheme}="${theme}"] {`;
    const blocks = stated.filter((block) => block.startsWith(opening));
    assert.equal(blocks.length, 1, `Expected one block for a page that states the ${theme} theme`);
    return blocks[0];
  };
  assert.equal(stated.length, everyTheme.length);
  return { light, dark, stated: { light: statedTheme("light"), dark: statedTheme("dark") } };
}

test("the colour roles of each theme are the light and the dark values of DESIGN.md §6, unchanged", () => {
  const design = readFileSync(new URL("../docs/product/DESIGN.md", import.meta.url), "utf8");
  const rows = [...design.matchAll(/^\| (color\.[a-z.]+) \| (#[0-9A-F]{6}) \| (#[0-9A-F]{6}) \|$/gm)];

  assert.equal(rows.length, 9);
  assert.deepEqual(themes.light, Object.fromEntries(rows.map(([, role, light]) => [role, light])));
  assert.deepEqual(themes.dark, Object.fromEntries(rows.map(([, role, , dark]) => [role, dark])));
  assert.equal(themes.dark["color.background"], "#111827");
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

for (const theme of everyTheme) {
  test(`every declared pairing reaches its contrast in the ${theme} theme: 4.5 for text and 3 for large text, boundaries, focus and graphics, with a translucent material over its lightest and its darkest backdrop`, () => {
    const short = pairings.filter((pairing) => pairingContrast(pairing, theme) < pairing.atLeast)
      .map((pairing) => `${pairing.what}: ${pairing.colour} on ${pairing.on} is ${pairingContrast(pairing, theme).toFixed(2)}, needs ${pairing.atLeast}`);

    assert.deepEqual(short, []);
    assert.ok(pairings.length > 20);
    for (const { atLeast } of pairings) assert.ok(atLeast === 4.5 || atLeast === 3);
    // Every mix, the state colours among them, and every material is in at least one pairing.
    for (const name of [...Object.keys(mixes), ...Object.keys(materials)]) {
      assert.ok(pairings.some(({ colour, on }) => colour === name || on === name), `${name} is in no pairing`);
    }
  });
}

test("each role the calendar views draw is declared with its pairings, which reach their contrast in each theme, and with what tells it apart besides its colour", () => {
  // Spec #81, "What the views need from the design system".
  assert.deepEqual(Object.keys(viewRoles), ["full-detail block", "busy-only block", "all-day entry", "N more entry", "continues-before mark",
    "continues-after mark", "current date", "weekend", "selected view"]);
  for (const [role, { toldBy, draws }] of Object.entries(viewRoles)) {
    assert.ok(toldBy.length > 0, role);
    assert.ok(draws.some(({ atLeast }) => atLeast === 4.5), `${role} has no text pairing`);
    for (const drawn of draws) {
      assert.ok(pairings.includes(drawn), `${role}: ${drawn.what} is not among the pairings`);
      for (const theme of everyTheme) assert.ok(pairingContrast(drawn, theme) >= drawn.atLeast, `${theme}: ${role}: ${drawn.what}`);
    }
  }
});

test("every rule of the stylesheet that lays a text colour on a fill uses a pairing the declaration checks", () => {
  const token = (value: string | undefined) => /^var\(--([a-z-]+)\)$/.exec(value ?? "")?.[1];
  const declared = new Set(pairings.map(({ colour, on }) => `${colour} on ${on}`.replaceAll(".", "-")));
  const used = [...stylesheet.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selector, body]) => {
    const value = (name: string) => token(new RegExp(`(?:^|[;\\s])${name}: ([^;]+)`).exec(body)?.[1]);
    const [text, fill] = [value("color"), value("background")];
    return text && fill ? [{ selector: selector.trim(), pairing: `${text} on ${fill}` }] : [];
  });
  for (const view of [".view-selector", ".week h2 time", ".day-view h2 time", ".agenda h2 time", ".lanes"]) {
    assert.ok(used.some(({ selector }) => selector.includes(view)), `Expected a rule of ${view} among those read`);
  }
  assert.deepEqual(used.filter(({ pairing }) => !declared.has(pairing)), []);
});

test("a material is checked where it is weakest: over the darkest role it may lie over in the light theme, and over the lightest in the dark one", () => {
  const glassText = pairings.find(({ colour, on }) => colour === "color.text.secondary" && on === "glass");
  assert.ok(glassText);
  assert.deepEqual(materialBackdrops("glass", "light"), ["#FAFCFF", "#172337"]);
  assert.deepEqual(materialBackdrops("glass", "dark"), ["#F0F4FA", "#111827"]);
  assert.equal(pairingContrast(glassText, "light"), contrast(themes.light["color.text.secondary"], materialExtremes("glass", "light")[1]));
  assert.ok(pairingContrast(glassText, "light") < contrast(themes.light["color.text.secondary"], themes.light["color.surface.calendar"]));
  assert.equal(pairingContrast(glassText, "dark"), contrast(themes.dark["color.text.secondary"], materialExtremes("glass", "dark")[0]));
  assert.ok(pairingContrast(glassText, "dark") < contrast(themes.dark["color.text.secondary"], themes.dark["color.surface.calendar"]));
});

test("the state colours are computed again from the dark roles: a hovered or pressed control moves toward the primary text colour, lighter in the dark theme", () => {
  // Worked by hand from DESIGN.md's dark column: 22% of #F0F4FA over #90BDF4, and 16% of #FFAAA9 over #1C2636.
  assert.equal(colour("accent.hover", "dark"), "#A5C9F5");
  assert.equal(colour("fill.error.pressed", "dark"), "#403B48");
  for (const name of ["accent.hover", "accent.pressed", "error.hover", "error.pressed"] as const) {
    assert.ok(luminance(colour(name, "dark")) > luminance(colour(mixes[name].over, "dark")), `${name} is not lighter than its role in the dark theme`);
    assert.ok(luminance(colour(name, "light")) < luminance(colour(mixes[name].over, "light")), `${name} is not darker than its role in the light theme`);
  }
  assert.ok(luminance(colour("accent.pressed", "dark")) > luminance(colour("accent.hover", "dark")));
});

test("in the dark theme no shadow is lighter than the surface it falls on, and the edge of a glass surface stands out from the page at least as much as in the light theme", () => {
  for (const theme of everyTheme) {
    const { low, raised } = depth[theme];
    for (const surface of ["color.background", "color.surface.calendar"] as const) {
      for (const opacity of [...low, ...raised]) {
        const shaded = composite(shadowColour(theme), opacity, themes[theme][surface]);
        assert.ok(luminance(shaded) <= luminance(themes[theme][surface]), `${theme}: a shadow on ${surface} is ${shaded}, lighter than the surface`);
      }
    }
  }
  assert.equal(shadowColour("dark"), "#000000");
  const edgeAgainstPage = (theme: Theme) => contrast(themes[theme][depth[theme].glassEdge], themes[theme]["color.background"]);
  assert.ok(edgeAgainstPage("dark") >= 2, `the dark glass edge is ${edgeAgainstPage("dark").toFixed(2)}:1 against the page`);
  assert.ok(edgeAgainstPage("dark") >= edgeAgainstPage("light"));
  // The frosted surface is edged by the same token (test/stylesheet.test.ts), so its edge must stand out from it too.
  for (const material of ["glass", "frosted"] as const) {
    const edgeAgainstMaterial = (theme: Theme) => contrast(themes[theme][depth[theme].glassEdge], composite(themes[theme][materials[material].surface], materials[material].opacity, themes[theme]["color.background"]));
    assert.ok(edgeAgainstMaterial("dark") >= edgeAgainstMaterial("light"), `the dark edge of ${material} stands out less than the light one`);
  }
});

test("in each theme, every pairing drawn on a translucent material reaches its contrast on the material's opaque fallback, which reduced effects draw it as", () => {
  // The light theme is declared first; the dark theme is declared again under the dark colour-scheme preference,
  // and each theme once more for a page that states it.
  const { light, dark, stated } = declarationBlocks();
  for (const [theme, declaration] of [["light", light], ["dark", dark], ["light", stated.light], ["dark", stated.dark]] as [Theme, string][]) {
    for (const name of Object.keys(materials)) {
      const opaque = new RegExp(`--${name}-opaque: (#[0-9A-F]{6});`).exec(declaration)?.[1];
      assert.ok(opaque, `${theme}: ${name} declares an opaque fallback`);
      assert.equal(opaque, themes[theme][materials[name as keyof typeof materials].surface], `${theme}: ${name}`);
      const on = pairings.filter((pairing) => pairing.on === name);
      assert.ok(on.length >= 2, `${name} has text pairings`);
      const short = on.filter((pairing) => contrast(colour(pairing.colour, theme), opaque) < pairing.atLeast)
        .map((pairing) => `${theme}: ${pairing.what}: ${pairing.colour} on ${name}'s fallback ${opaque} is ${contrast(colour(pairing.colour, theme), opaque).toFixed(2)}`);
      assert.deepEqual(short, []);
    }
  }
});

test("the profile palette has the eight stable keys, each with its name in words and a value in each theme, declared with a text pairing on every surface a profile label sits on, and none is the success, warning or error colour of its theme", () => {
  assert.deepEqual(Object.keys(profilePalette), ["sky", "teal", "violet", "rose", "indigo", "moss", "clay", "slate"]);
  assert.deepEqual(Object.values(profilePalette).map(({ name }) => name), ["Sky", "Teal", "Violet", "Rose", "Indigo", "Moss", "Clay", "Slate"]);
  for (const key of Object.keys(profilePalette)) {
    const surfaces = pairings.filter((pairing) => pairing.colour === `profile.${key}`).map(({ on, atLeast }) => [on, atLeast]);
    assert.deepEqual(surfaces, [
      ["color.surface.calendar", 4.5], ["color.background", 4.5], ["fill.accent", 4.5], ["fill.accent.pressed", 4.5], ["fill.weekend", 4.5], ["fill.warning", 4.5],
    ], key);
  }
  for (const theme of everyTheme) {
    const signals: string[] = [themes[theme]["color.success"], themes[theme]["color.warning"], themes[theme]["color.error"]];
    for (const values of Object.values(profilePalette)) assert.ok(!signals.includes(values[theme]), `${theme}: ${values[theme]}`);
  }
});

test("a pressed filter button's text, its word hidden, and a delete link on a solid surface each have a declared text pairing", () => {
  const declared = (colour: string, on: string) => pairings.some((pairing) => pairing.colour === colour && pairing.on === on && pairing.atLeast === 4.5);
  assert.ok(declared("color.text.primary", "fill.accent.pressed"));
  assert.ok(declared("color.text.secondary", "fill.accent.pressed"));
  assert.ok(declared("color.error", "color.surface.calendar"));
});

test("the border role is used for dividers only: it cannot bound a control on any surface", () => {
  for (const theme of everyTheme) {
    for (const surface of ["color.background", "color.surface.calendar"] as const) {
      assert.ok(contrast(themes[theme]["color.border"], themes[theme][surface]) < 3);
    }
  }
  assert.deepEqual(pairings.filter((pairing) => pairing.colour === "color.border"), []);
});

test("sizes are within what DESIGN.md §6 gives", () => {
  assert.deepEqual(sizes.space, [4, 8, 12, 16, 24, 32]);
  assert.deepEqual(sizes.radius, { compact: 8, card: 16, panel: 24, pill: 999 });
  // Type as drawn against the 18 px root, in CSS px.
  const drawn = (name: TypeToken) => drawnTypeSize(name);
  assert.ok(rootFontSize === 18);
  assert.ok(drawn("event") >= 18 && drawn("event") <= 20.25 && drawn("body") >= 18 && drawn("body") <= 20.25);
  assert.ok(drawn("secondary") >= 16.875 && drawn("label") <= 18);
  assert.ok(drawn("heading") >= 27 && drawn("title") <= 36 && drawn("numeral") >= 27 && drawn("numeral") <= 36);
  assert.equal(drawn("display"), 49.5);
  // The display type's step in a narrow window is drawn no smaller than a heading and leaves a window 600 px wide as it is.
  const narrowDisplay = sizes.narrow.display * rootFontSize;
  assert.equal(narrowDisplay, 36);
  assert.ok(narrowDisplay >= drawn("heading") && narrowDisplay < drawn("display") && sizes.narrow.width < 600);
  assert.ok(sizes.touch >= 48 && sizes.control >= sizes.touch);
  assert.ok(sizes.motion >= 120 && sizes.motion <= 220);
  assert.deepEqual(sizes.frame, {
    width: 1920, height: 1080, margin: 24, gap: 16, navigationBar: 72,
    calendar: { width: 1120, height: 620 },
    sideRegion: { narrow: 240, medium: 280, wide: 320 },
    endRegion: { short: 100, medium: 120, tall: 144 },
    unit: 96, rowUnits: 12,
  });
  // The calendar views' layout, as it was proposed for the owner's review: an hour and a lane are each touch sized.
  assert.deepEqual(sizes.timedRegion, { hour: 64, hourAxis: 88 });
  assert.deepEqual(sizes.weekView, { dateHeading: 88, lane: 56, dateColumn: 136 });
  const declared = properties(tokenDeclarations());
  for (const [name, px] of Object.entries({ "--hour-height": 64, "--hour-axis": 88, "--week-lane": 56, "--week-date-column": 136 })) {
    // In rem of the root's text, 18 px at the default text size.
    assert.equal(Math.round(parseFloat(declared[name]) * 18), px, name);
    assert.ok(stylesheet.includes(`var(${name})`), `${name} is not used`);
  }
  for (const { blur } of Object.values(materials)) assert.ok(blur >= 12 && blur <= 24);
});

test("the root element is drawn at 18 px: the stylesheet sets its font to the body token, 1.125 rem of the browser's 16 px default", () => {
  const rootRule = /^html \{([^}]*)\}/m.exec(stylesheet)?.[1] ?? "";
  assert.match(rootRule, /\bfont: 400 var\(--type-body\)\//);
  // No other rule sizes the root element's text.
  assert.equal([...stylesheet.matchAll(/^(?:html|:root)\b[^{]*\{[^}]*font(?:-size)?:/gm)].length, 1);
  const body = /--type-body: ([0-9.]+)rem;/.exec(tokenDeclarations())?.[1];
  assert.equal(Number(body) * 16, 18);
  assert.equal(rootFontSize, 18);
});

test("every type token is declared in rem and drawn at its rem value times the 18 px root", () => {
  const declared = Object.fromEntries([...tokenDeclarations().matchAll(/--type-([a-z]+): ([0-9.]+)rem;/g)].map(([, name, rem]) => [name, Number(rem)]));
  assert.deepEqual(declared, sizes.type);
  assert.deepEqual(Object.fromEntries(Object.keys(sizes.type).map((name) => [name, drawnTypeSize(name as TypeToken)])), {
    secondary: 16.875, label: 18, event: 19.125, body: 20.25, heading: 27, numeral: 31.5, title: 36, display: 49.5,
  });
});

test("a length given in px at the default text size is declared in rem of the 18 px root, not of a type token's rem value", () => {
  // These are the declarations as they were before the type tokens moved to rem: the day and week views' sizes, a
  // region, the region unit and the toolbar's heading line are each their px over 18.
  const declarations = tokenDeclarations();
  for (const line of [
    "--hour-height: 3.5556rem;", "--hour-axis: 4.8889rem;",
    "--week-date-heading: 4.8889rem;", "--week-lane: 3.1111rem;", "--week-date-column: 7.5556rem;",
    "--side-region-narrow: 13.3333rem;", "--side-region-medium: 15.5556rem;", "--side-region-wide: 17.7778rem;",
    "--end-region-short: 5.5556rem;", "--end-region-medium: 6.6667rem;", "--end-region-tall: 8rem;",
    "--region-unit: 5.3333rem;", "--toolbar: calc(3.0556rem + 90px);", "--toolbar-height: var(--toolbar);",
    // The display step in a narrow window, 2 rem of the 18 px root, drawn at 36 px.
    "--type-display-narrow: 2rem;",
  ]) assert.ok(declarations.includes(`\n  ${line}\n`), `Expected ${line}`);
  assert.equal(rootRem(rootFontSize), "1rem");
});

test("DESIGN.md §6 states each type token's rem value and the size it is drawn at against the 18 px root", () => {
  const design = readFileSync(new URL("../docs/product/DESIGN.md", import.meta.url), "utf8");
  assert.match(design, /root is 18 px/);
  for (const [name, rem] of Object.entries(sizes.type)) {
    const row = new RegExp(`^\\| type\\.${name} \\| ${rem} rem \\| ${drawnTypeSize(name as TypeToken)} px\\b`, "m");
    assert.match(design, row, `DESIGN.md states type.${name} as ${rem} rem, drawn at ${drawnTypeSize(name as TypeToken)} px`);
  }
});

// The custom properties a block of the declaration sets, by name.
function properties(block: string) {
  return Object.fromEntries([...block.matchAll(/^\s*(--[a-z0-9-]+|color-scheme): (.+);$/gm)].map(([, name, value]) => [name, value]));
}

test("the declaration gives every browser the light theme, and a browser that asks for a dark colour scheme the dark theme's colours over it, with its own controls drawn dark", () => {
  const declaration = tokenDeclarations();
  const { light, dark } = declarationBlocks();
  assert.equal(declaration.split("@media").length, 2);
  for (const [theme, block] of [["light", properties(light)], ["dark", properties(dark)]] as const) {
    for (const [role, value] of Object.entries(themes[theme])) assert.equal(block[`--${role.replaceAll(".", "-")}`], value, `${theme} ${role}`);
    for (const name of Object.keys(mixes)) assert.equal(block[`--${name.replaceAll(".", "-")}`], colour(name as keyof typeof mixes, theme), `${theme} ${name}`);
  }
  assert.equal(properties(dark)["color-scheme"], "dark");
  // Every colour the light theme declares is declared again for the dark theme; nothing else is.
  const colours = Object.entries(properties(light)).filter(([, value]) => /#|rgb\(/.test(value)).map(([name]) => name);
  assert.deepEqual(Object.keys(properties(dark)).filter((name) => name !== "color-scheme").sort(), colours.sort());
});

test("a page that states a wall display's theme is given that theme's colours, and its own controls drawn in it, whatever the browser asks for", () => {
  const { light, dark, stated } = declarationBlocks();
  // The light theme of a page that states it holds against a browser's dark preference: every colour, and the scheme.
  assert.deepEqual(properties(stated.light), { "color-scheme": "light", ...Object.fromEntries(Object.entries(properties(light)).filter(([, value]) => /#|rgb\(/.test(value))) });
  assert.deepEqual(properties(stated.dark), properties(dark));
  // As specific as the root's own declarations and after them, so that the stated theme wins over the preference.
  const blocks = tokenDeclarations();
  assert.ok(blocks.indexOf(stated.light) > blocks.indexOf("@media (prefers-color-scheme: dark)"));
});

test("with a light preference, or none, every colour is declared as it was before the dark theme", () => {
  const light = properties(tokenDeclarations().split("@media")[0]);
  // The colours the declaration gave before this theme, and the two it adds in the colours the stylesheet drew with
  // before: a glass surface's edge in the calendar surface's colour and a disabled control's fill in the border's.
  const before = {
    "--color-background": "#E7EEF5", "--color-surface-calendar": "#FAFCFF", "--color-text-primary": "#172337",
    "--color-text-secondary": "#46576B", "--color-border": "#CBD6E2", "--color-accent": "#285E9F", "--color-success": "#23664B",
    "--color-warning": "#815400", "--color-error": "#AA303A", "--fill-weekend": "#F1F5FA", "--fill-accent": "#E7EEF6",
    "--fill-accent-pressed": "#D4E0EE", "--fill-success": "#E5EDED", "--fill-warning": "#EEEBE6", "--fill-error": "#F4ECEF",
    "--fill-error-pressed": "#EDDBDF", "--accent-hover": "#245188", "--accent-pressed": "#214573", "--error-hover": "#8A2D39",
    "--error-pressed": "#6C2B39", "--glass": "rgb(250 252 255 / 0.8)", "--glass-opaque": "#FAFCFF",
    "--frosted": "rgb(250 252 255 / 0.92)", "--frosted-opaque": "#FAFCFF",
    "--shadow-low": "0 1px 2px rgb(23 35 55 / 0.08), 0 6px 20px rgb(23 35 55 / 0.08)",
    "--shadow-raised": "0 2px 4px rgb(23 35 55 / 0.08), 0 18px 48px rgb(23 35 55 / 0.14)",
    "--glass-edge": "#FAFCFF", "--fill-disabled": "#CBD6E2",
    // The profile palette's light values, as main declared them before the dark theme.
    "--profile-sky": "#1D6290", "--profile-teal": "#0F6B66", "--profile-violet": "#6A3D9E", "--profile-rose": "#A12E66",
    "--profile-indigo": "#3A47A3", "--profile-moss": "#4A6620", "--profile-clay": "#9C4222", "--profile-slate": "#505D6C",
  };
  assert.deepEqual(Object.fromEntries(Object.entries(light).filter(([, value]) => /#|rgb\(/.test(value))), before);
  assert.equal(light["color-scheme"], undefined);
});

test("the stylesheet as served opens with the token declaration and names no colour outside it", () => {
  const declaration = tokenDeclarations();
  assert.ok(stylesheet.startsWith(declaration));
  for (const theme of everyTheme) {
    for (const [key, values] of Object.entries(profilePalette)) assert.ok(declaration.includes(`--profile-${key}: ${values[theme]};`), `${theme}: ${key}`);
  }

  const rest = stylesheet.slice(declaration.length);
  assert.deepEqual(rest.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color-mix|color)\(/gi) ?? [], []);
  const named = /:\s*(?:white|black|red|blue|green|gr[ae]y|silver|navy|orange|yellow)\b/gi;
  assert.deepEqual(rest.match(named) ?? [], []);
  // Every custom property the stylesheet reads is one the declaration makes.
  const read = new Set([...rest.matchAll(/var\((--[a-z0-9-]+)/g)].map(([, name]) => name));
  const declared = new Set([...declaration.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map(([, name]) => name));
  assert.deepEqual([...read].filter((name) => !declared.has(name)), []);
});
