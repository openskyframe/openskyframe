import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  behindPanel, colour, composite, contrast, depth, luminance, materialBackdrops, materialExtremes, materials, mixes, pairingContrast, pairings, profilePalette,
  drawnTypeSize, lens, pictureColours, reducedEffectsDeclarations, rootFontSize, rootRem, saturated, shadowColour, sizes, themes, tokenDeclarations, viewRoles, washColours, washes,
  type Material, type Theme, type TypeToken,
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

/** The rows of the table in DESIGN.md §5 whose header row is given, each as its cells. */
function designTable(header: string) {
  const design = readFileSync(new URL("../docs/product/DESIGN.md", import.meta.url), "utf8");
  const [, rest] = design.split(`${header}\n`);
  assert.ok(rest, `DESIGN.md has a table headed ${header}`);
  return Object.fromEntries(rest.split("\n\n")[0].split("\n").slice(1).map((row) => {
    const [name, ...cells] = row.slice(1, -1).split("|").map((cell) => cell.trim());
    return [name, cells];
  }));
}

test("the wash, the glass and frosted materials and the lens edge have the values DESIGN.md §5 gives them", () => {
  const colours = (cell: string) => cell.split(", ");
  const wash = designTable("| Wash | Light | Dark |");
  const surfaces = designTable("| Surface | Light | Dark | Behind it |");
  const edge = designTable("| Part | Light | Dark |");
  for (const [column, theme] of everyTheme.entries()) {
    assert.deepEqual([...washes[theme].base], colours(wash["Base, upper left to lower right"][column]), theme);
    assert.equal(washes[theme].lowerLeft, wash["Lower left"][column], theme);
    assert.equal(washes[theme].right, wash.Right[column], theme);
    assert.equal(washes[theme].lowerRight, wash["Lower right"][column], theme);

    for (const [name, row] of [["glass", "Glass"], ["frosted", "Frosted"]] as const) {
      const { opacity, blur, saturation, surface } = materials[name];
      assert.equal(surface, "color.surface.calendar");
      assert.equal(`${Math.round(opacity[theme] * 100)}%`, surfaces[row][column], `${theme} ${name}`);
      assert.equal(`${blur} px blur, ${saturation}% saturation`, surfaces[row][2], name);
    }

    const { surface, opacity } = materials.panel;
    assert.equal(surface, "color.surface.calendar");
    assert.equal(`${Math.round(opacity[theme] * 100)}%`, surfaces["Event panel"][column], theme);
    const dim = behindPanel.dim[theme];
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(dim.colour.slice(at, at + 2), 16));
    const backdrop = surfaces["Event panel's backdrop, over the whole screen"];
    assert.equal(`rgb(${r} ${g} ${b}) at ${Math.round(dim.opacity * 100)}%`, backdrop[column], theme);
    assert.equal(`${behindPanel.blur} px blur`, backdrop[2]);

    // A part of the edge in DESIGN.md's words: "White; white at 35%; color.accent at 55%; white".
    const said = ({ of, share }: { of: string; share: number }) => share === 1 ? of : `${of} at ${Math.round(share * 100)}%`;
    const { rim, highlight, shading, hairline } = lens[theme];
    assert.equal(rim.map(said).join("; "), edge["Rim, upper left to lower right"][column].replace("White", "white"), theme);
    assert.equal(said(highlight), edge["Inner highlight"][column].replace("White", "white"), theme);
    assert.equal(said(shading), edge["Inner shading"][column], theme);
    assert.equal(said(hairline), edge.Hairline[column].replace("Black", "black"), theme);
  }
});

test("the declaration draws each theme's wash, lens edge and materials with those values, and no lavender or orange", () => {
  const { stated } = declarationBlocks();
  for (const theme of everyTheme) {
    const declared = properties(stated[theme]);
    const drawn = declared["--wash"].match(/#[0-9A-F]{6}/g) ?? [];
    assert.deepEqual([...new Set(drawn)].sort(), [...washColours(theme)].sort(), theme);
    assert.match(declared["--wash"], /^radial-gradient\(.*\blinear-gradient\(115deg, /, theme);
    assert.match(declared["--rim"], /^linear-gradient\(150deg, /, theme);
    assert.match(declared["--lens"], /^0 0 0 1px .*inset /, theme);
    // Every colour of the wash is a cool one: green or blue is its strongest channel and red its weakest.
    for (const drawnColour of washColours(theme)) {
      const [r, g, b] = [1, 3, 5].map((at) => parseInt(drawnColour.slice(at, at + 2), 16));
      assert.ok(r < g && r < b, `${theme}: ${drawnColour}`);
    }
  }
  const declaration = tokenDeclarations();
  assert.ok(declaration.includes("--glass-backdrop: blur(14px) saturate(180%);"));
  assert.ok(declaration.includes("--frosted-backdrop: blur(24px) saturate(160%);"));
});

test("with reduced effects the wash is gone, and the rim and the lens give way to a solid outline that stands out from the plain page and from the surface", () => {
  const reduced = reducedEffectsDeclarations();
  assert.match(reduced, /--wash: none;/);
  assert.match(reduced, /--rim: none;/);
  assert.match(reduced, /--lens: 0 0 0 2px var\(--edge-outline\);/);
  for (const theme of everyTheme) {
    for (const surface of ["color.background", "color.surface.calendar"] as const) {
      const reached = contrast(colour("edge.outline", theme), themes[theme][surface]);
      assert.ok(reached >= 3, `${theme}: the outline is ${reached.toFixed(2)}:1 against ${surface}`);
    }
  }
});

test("text on glass, on frosted and on an event panel reaches 4.5:1 over the lightest and the darkest thing that can pass beneath it, with the blur and its saturation and without, in both themes", () => {
  // Worked by hand from the matrix of the CSS saturate() filter: 180% of #285E9F, and 160% of #1A626B, whose red falls below none.
  assert.equal(saturated("#285E9F", 1.8), "#0263D8");
  assert.equal(saturated("#1A626B", 1.6), "#006B79");
  const texts = { glass: ["color.text.primary"], frosted: ["color.text.primary", "color.text.secondary"], panel: ["color.text.primary"] } as const;
  for (const theme of everyTheme) {
    // Glass floats over the calendar, whatever it draws, and over the wash. Frosted widgets stand on the wash alone,
    // whose fields blend into each other.
    const wash = washColours(theme).flatMap((one) => washColours(theme).flatMap((other) =>
      [0, 0.25, 0.5, 0.75].map((share) => composite(one, share, other))));
    const calendar = [...Object.values(themes[theme]), ...Object.keys(mixes).map((name) => colour(name as keyof typeof mixes, theme)),
      ...Object.values(profilePalette).map((values) => values[theme])];
    const { colour: dims, opacity: dimmed } = behindPanel.dim[theme];
    const behind = [...wash, ...calendar].map((each) => composite(dims, dimmed, each));
    for (const [name, beneath] of [["glass", [...wash, ...calendar]], ["frosted", wash], ["panel", behind]] as const) {
      const { surface, opacity, saturation } = materials[name];
      for (const text of texts[name]) {
        for (const under of beneath) {
          for (const drawn of [under, saturated(under, saturation / 100)]) {
            const reached = contrast(themes[theme][text], composite(themes[theme][surface], opacity[theme], drawn));
            assert.ok(reached >= 4.5, `${theme}: ${text} on ${name} over ${drawn} is ${reached.toFixed(2)}:1`);
          }
        }
        assert.ok(pairings.some((pairing) => pairing.colour === text && pairing.on === name && pairing.atLeast === 4.5), `${text} on ${name} is declared`);
      }
      // Nothing declares a text on a material that DESIGN.md §5 does not allow there.
      assert.deepEqual(pairings.filter(({ on, atLeast }) => on === name && atLeast === 4.5).map(({ colour: drawn }) => drawn).filter((drawn) => !(texts[name] as readonly string[]).includes(drawn)), []);
    }
  }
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

test("a material is checked where it is weakest: over the darkest thing that can pass beneath it in the light theme, and over the lightest in the dark one", () => {
  const glassText = pairings.find(({ colour, on }) => colour === "color.text.primary" && on === "glass");
  assert.ok(glassText);
  assert.deepEqual(materialBackdrops("glass", "light").map((under) => luminance(under) > 0.5), [true, false]);
  assert.equal(materialBackdrops("glass", "dark")[0], themes.dark["color.text.primary"]);
  assert.equal(pairingContrast(glassText, "light"), contrast(themes.light["color.text.primary"], materialExtremes("glass", "light")[1]));
  assert.ok(pairingContrast(glassText, "light") < contrast(themes.light["color.text.primary"], themes.light["color.surface.calendar"]));
  assert.equal(pairingContrast(glassText, "dark"), contrast(themes.dark["color.text.primary"], materialExtremes("glass", "dark")[0]));
  assert.ok(pairingContrast(glassText, "dark") < contrast(themes.dark["color.text.primary"], themes.dark["color.surface.calendar"]));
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

test("in the dark theme no shadow is lighter than the surface it falls on", () => {
  for (const theme of everyTheme) {
    const { low, raised, floating } = depth[theme];
    for (const surface of ["color.background", "color.surface.calendar"] as const) {
      for (const opacity of [...low, ...raised, ...floating]) {
        const shaded = composite(shadowColour(theme), opacity, themes[theme][surface]);
        assert.ok(luminance(shaded) <= luminance(themes[theme][surface]), `${theme}: a shadow on ${surface} is ${shaded}, lighter than the surface`);
      }
    }
  }
  assert.equal(shadowColour("dark"), "#000000");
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
  assert.deepEqual(sizes.radius, { compact: 8, date: 12, card: 16, panel: 24, calendar: 28, capsule: 36, pill: 999 });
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
    leastHeight: 33,
    scrollsWhole: [
      { narrowerThan: { px: 160, rem: 14 }, lowerThan: { px: 340, rem: 35 } },
      { narrowerThan: { px: 160, rem: 26 }, lowerThan: { px: 640, rem: 11 } },
      { narrowerThan: { px: 1120, rem: 0 }, lowerThan: { px: 380, rem: 16 } },
    ],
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
  // The event panel has no backdrop filter of its own (ADR-0028).
  for (const { blur } of [materials.glass, materials.frosted, behindPanel]) assert.ok(blur >= 12 && blur <= 24);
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
    "--region-unit: 5.3333rem;", "--toolbar: 72px;", "--toolbar-height: var(--toolbar);",
    "--navigation-bar: 72px;", "--navigation-bar-height: var(--navigation-bar);",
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
  // The colours the declaration gave before this theme, a disabled control's fill in the border's colour, and what
  // the liquid glass look (DESIGN.md §5) draws its materials and their outline with. Its gradients and shadows of
  // many parts are held to DESIGN.md's tables above.
  const before = {
    "--color-background": "#E7EEF5", "--color-surface-calendar": "#FAFCFF", "--color-text-primary": "#172337",
    "--color-text-secondary": "#46576B", "--color-border": "#CBD6E2", "--color-accent": "#285E9F", "--color-success": "#23664B",
    "--color-warning": "#815400", "--color-error": "#AA303A", "--fill-weekend": "#F1F5FA", "--fill-accent": "#E7EEF6",
    "--fill-accent-pressed": "#D4E0EE", "--fill-success": "#E5EDED", "--fill-warning": "#EEEBE6", "--fill-error": "#F4ECEF",
    "--fill-error-pressed": "#EDDBDF", "--accent-hover": "#245188", "--accent-pressed": "#214573", "--error-hover": "#8A2D39",
    "--error-pressed": "#6C2B39", "--glass": "rgb(250 252 255 / 0.66)", "--glass-opaque": "#FAFCFF",
    "--frosted": "rgb(250 252 255 / 0.66)", "--frosted-opaque": "#FAFCFF",
    "--panel": "rgb(250 252 255 / 0.68)", "--panel-opaque": "#FAFCFF", "--dim": "rgb(14 44 56 / 0.2)",
    "--shadow-low": "0 1px 2px rgb(23 35 55 / 0.08), 0 6px 20px rgb(23 35 55 / 0.08)",
    "--shadow-raised": "0 2px 4px rgb(23 35 55 / 0.08), 0 18px 48px rgb(23 35 55 / 0.14)",
    "--fill-disabled": "#CBD6E2", "--edge-outline": "#768494",
    // The profile palette's light values, as main declared them before the dark theme.
    "--profile-sky": "#1D6290", "--profile-teal": "#0F6B66", "--profile-violet": "#6A3D9E", "--profile-rose": "#A12E66",
    "--profile-indigo": "#3A47A3", "--profile-moss": "#4A6620", "--profile-clay": "#9C4222", "--profile-slate": "#505D6C",
  };
  assert.deepEqual(Object.fromEntries(Object.entries(light).filter(([name, value]) => /#|rgb\(/.test(value) && !["--wash", "--rim", "--lens"].includes(name) && !name.startsWith("--picture-"))), before);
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

test("a picture's glass has the colours of the page's rim, from its first corner to its last", () => {
  const declared = tokenDeclarations();
  const rims = [...declared.matchAll(/--rim: linear-gradient\(150deg, (.*?)\);/g)].map(([, stops]) => [...stops.matchAll(/rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/g)].map(([, ...parts]) => parts.map(Number)));
  for (const [index, theme] of (["light", "dark"] as const).entries()) {
    const colours = pictureColours(theme);
    const ofPicture = ["rim-start", "rim-upper", "rim-lower", "rim-end"].map((name) => [1, 3, 5, 7].map((at) => parseInt(colours[name].slice(at, at + 2), 16)));
    assert.deepEqual(ofPicture, rims[index].map(([red, green, blue, share]) => [red, green, blue, Math.round(share * 255)]), theme);
  }
});
