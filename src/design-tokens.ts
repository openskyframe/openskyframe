// The one declaration of OpenSkyframe's design tokens: every colour, size and duration a page is drawn with.
// The colour roles are the light starting values of docs/product/DESIGN.md §6, unchanged. Every other colour is
// made from those roles here, as a mix or as a translucent material, so the stylesheet holds no colour of its own.

type Rgb = [number, number, number];

/** The nine colour roles of DESIGN.md §6, light theme. */
export const colourRoles = {
  "color.background": "#E7EEF5",
  "color.surface.calendar": "#FAFCFF",
  "color.text.primary": "#172337",
  "color.text.secondary": "#46576B",
  "color.border": "#CBD6E2",
  "color.accent": "#285E9F",
  "color.success": "#23664B",
  "color.warning": "#815400",
  "color.error": "#AA303A",
} as const;
export type ColourRole = keyof typeof colourRoles;

function rgb(hex: string): Rgb {
  const value = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!value) throw new Error(`${hex} is not a six-digit hex colour`);
  return [0, 2, 4].map((at) => parseInt(value.slice(at, at + 2), 16)) as Rgb;
}

function hex(colour: Rgb) {
  return "#" + colour.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** The opaque colour seen when `share` of `colour` lies over `backdrop`. */
export function composite(colour: string, share: number, backdrop: string) {
  const [top, under] = [rgb(colour), rgb(backdrop)];
  return hex(top.map((channel, index) => channel * share + under[index] * (1 - share)) as Rgb);
}

/** The WCAG 2 contrast ratio of two opaque colours. */
export function contrast(one: string, other: string) {
  const luminance = (colour: string) => {
    const [r, g, b] = rgb(colour).map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [lighter, darker] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Colours made from the roles: a share of one role over another. A fill is a quiet tint of a surface; a pressed
 * or hovered control is its role darkened with the primary text colour.
 */
export const mixes = {
  // The weekend columns of the month grid: half way between the calendar surface and the page background.
  "fill.weekend": { of: "color.background", share: 0.5, over: "color.surface.calendar" },
  // A timed event's entry, and a hovered outlined control.
  "fill.accent": { of: "color.accent", share: 0.09, over: "color.surface.calendar" },
  "fill.accent.pressed": { of: "color.accent", share: 0.18, over: "color.surface.calendar" },
  "fill.success": { of: "color.success", share: 0.1, over: "color.surface.calendar" },
  "fill.warning": { of: "color.warning", share: 0.1, over: "color.surface.calendar" },
  "fill.error": { of: "color.error", share: 0.08, over: "color.surface.calendar" },
  // A pressed outlined destructive control.
  "fill.error.pressed": { of: "color.error", share: 0.16, over: "color.surface.calendar" },
  "accent.hover": { of: "color.text.primary", share: 0.22, over: "color.accent" },
  "accent.pressed": { of: "color.text.primary", share: 0.42, over: "color.accent" },
  "error.hover": { of: "color.text.primary", share: 0.22, over: "color.error" },
  "error.pressed": { of: "color.text.primary", share: 0.42, over: "color.error" },
} as const satisfies Record<string, { of: ColourRole; share: number; over: ColourRole }>;
export type Mix = keyof typeof mixes;

type Opaque = ColourRole | Mix;

/** The opaque colour of a role or of a mix. */
export function colour(name: Opaque) {
  if (name in colourRoles) return colourRoles[name as ColourRole];
  const mix = mixes[name as Mix];
  return composite(colourRoles[mix.of], mix.share, colourRoles[mix.over]);
}

/**
 * The three materials of DESIGN.md §5. Solid is opaque. Glass and frosted are a surface colour at an opacity, with a
 * blur, and each names the lightest and the darkest backdrop it may lie over: text on it is checked against both.
 * With reduced effects each is drawn as its opaque surface, unblurred (reducedEffectsDeclarations).
 */
export const materials = {
  // Navigation and the brand mark, which float over the page and, on a long month, over the calendar that scrolls under them.
  glass: { surface: "color.surface.calendar", opacity: 0.8, blur: 20, lightest: "color.surface.calendar", darkest: "color.text.primary" },
  // Widget surfaces and popovers. No existing page has one: declared for the components that add them.
  frosted: { surface: "color.surface.calendar", opacity: 0.92, blur: 24, lightest: "color.surface.calendar", darkest: "color.text.primary" },
} as const satisfies Record<string, { surface: ColourRole; opacity: number; blur: number; lightest: ColourRole; darkest: ColourRole }>;
export type Material = keyof typeof materials;

/** The opaque colours a translucent material shows over its lightest and its darkest backdrop. */
export function materialExtremes(name: Material) {
  const { surface, opacity, lightest, darkest } = materials[name];
  return [lightest, darkest].map((backdrop) => composite(colourRoles[surface], opacity, colourRoles[backdrop]));
}

const text = 4.5;
// Large text, control boundaries, focus indicators and meaningful graphics.
const graphic = 3;

/**
 * Every pairing the stylesheet uses: what is drawn, on what, and the WCAG contrast it must reach. A fast test
 * computes each one; a translucent material is checked over its lightest and darkest backdrops.
 */
export const pairings: { what: string; colour: Opaque; on: Opaque | Material; atLeast: number }[] = [
  { what: "text on the page", colour: "color.text.primary", on: "color.background", atLeast: text },
  { what: "secondary text on the page", colour: "color.text.secondary", on: "color.background", atLeast: text },
  { what: "a link on the page", colour: "color.accent", on: "color.background", atLeast: text },
  { what: "text on a solid surface", colour: "color.text.primary", on: "color.surface.calendar", atLeast: text },
  { what: "secondary text on a solid surface", colour: "color.text.secondary", on: "color.surface.calendar", atLeast: text },
  { what: "a link or an outlined control's label on a solid surface", colour: "color.accent", on: "color.surface.calendar", atLeast: text },
  { what: "the boundary of a field or an outlined control on a solid surface", colour: "color.text.secondary", on: "color.surface.calendar", atLeast: graphic },
  { what: "the focus outline on a solid surface", colour: "color.accent", on: "color.surface.calendar", atLeast: graphic },
  { what: "the focus outline on the page", colour: "color.accent", on: "color.background", atLeast: graphic },
  { what: "the focus outline in a weekend column", colour: "color.accent", on: "fill.weekend", atLeast: graphic },
  { what: "a day number in a weekend column", colour: "color.text.secondary", on: "fill.weekend", atLeast: text },
  { what: "the label of a primary control, today's day number, an all-day event", colour: "color.surface.calendar", on: "color.accent", atLeast: text },
  { what: "the label of a hovered primary control", colour: "color.surface.calendar", on: "accent.hover", atLeast: text },
  { what: "the label of a pressed primary control", colour: "color.surface.calendar", on: "accent.pressed", atLeast: text },
  { what: "the label of a destructive control", colour: "color.surface.calendar", on: "color.error", atLeast: text },
  { what: "the label of a hovered destructive control", colour: "color.surface.calendar", on: "error.hover", atLeast: text },
  { what: "the label of a pressed destructive control", colour: "color.surface.calendar", on: "error.pressed", atLeast: text },
  { what: "the label of a hovered outlined control", colour: "color.accent", on: "fill.accent", atLeast: text },
  { what: "the label of a pressed outlined control", colour: "color.accent", on: "fill.accent.pressed", atLeast: text },
  { what: "the title of a timed event", colour: "color.text.primary", on: "fill.accent", atLeast: text },
  { what: "the time of a timed event", colour: "color.text.secondary", on: "fill.accent", atLeast: text },
  { what: "the bar that marks a timed event", colour: "color.accent", on: "fill.accent", atLeast: graphic },
  { what: "the label of a disabled control", colour: "color.text.secondary", on: "color.border", atLeast: text },
  { what: "the dashed boundary of a disabled control on a solid surface", colour: "color.text.secondary", on: "color.surface.calendar", atLeast: graphic },
  { what: "the dashed boundary of the disabled Retry control on glass", colour: "color.text.secondary", on: "glass", atLeast: graphic },
  { what: "the text of a disabled field", colour: "color.text.secondary", on: "color.background", atLeast: text },
  { what: "the tick of a disabled checkbox", colour: "color.text.secondary", on: "color.background", atLeast: graphic },
  { what: "the text of a read-only field", colour: "color.text.primary", on: "fill.weekend", atLeast: text },
  { what: "the boundary of a hovered checkbox or field", colour: "color.accent", on: "color.surface.calendar", atLeast: graphic },
  { what: "the boundary of a pressed checkbox", colour: "color.accent", on: "fill.accent.pressed", atLeast: graphic },
  { what: "the tick of a hovered checkbox", colour: "color.surface.calendar", on: "accent.hover", atLeast: graphic },
  { what: "the tick of a pressed checkbox", colour: "color.surface.calendar", on: "accent.pressed", atLeast: graphic },
  { what: "a hovered link in a sentence", colour: "accent.hover", on: "color.surface.calendar", atLeast: text },
  { what: "a hovered link in a status line", colour: "accent.hover", on: "fill.accent", atLeast: text },
  { what: "a pressed link in a sentence or a status line", colour: "accent.pressed", on: "fill.accent.pressed", atLeast: text },
  { what: "a pressed title or disclosure of a timed event", colour: "color.text.primary", on: "fill.accent.pressed", atLeast: text },
  { what: "a pressed Details disclosure of a timed event", colour: "color.accent", on: "fill.accent.pressed", atLeast: text },
  { what: "the bar of a pressed timed event", colour: "color.accent", on: "fill.accent.pressed", atLeast: graphic },
  { what: "a pressed title or disclosure of an all-day event", colour: "color.surface.calendar", on: "accent.pressed", atLeast: text },
  { what: "the label of a hovered outlined destructive control", colour: "color.error", on: "fill.error", atLeast: text },
  { what: "the label of a pressed outlined destructive control", colour: "color.error", on: "fill.error.pressed", atLeast: text },
  { what: "an error message", colour: "color.error", on: "fill.error", atLeast: text },
  { what: "the bar that marks an error message", colour: "color.error", on: "fill.error", atLeast: graphic },
  { what: "a receipt or a status message", colour: "color.success", on: "fill.success", atLeast: text },
  { what: "a connection message", colour: "color.warning", on: "fill.warning", atLeast: text },
  { what: "a heading on glass", colour: "color.text.primary", on: "glass", atLeast: text },
  { what: "secondary text on glass", colour: "color.text.secondary", on: "glass", atLeast: text },
  { what: "text on frosted", colour: "color.text.primary", on: "frosted", atLeast: text },
  { what: "secondary text on frosted", colour: "color.text.secondary", on: "frosted", atLeast: text },
];

/** The lowest contrast a pairing produces: over each backdrop of a translucent material, or on the one opaque colour. */
export function pairingContrast({ colour: drawn, on }: (typeof pairings)[number]) {
  const surfaces = on in materials ? materialExtremes(on as Material) : [colour(on as Opaque)];
  return Math.min(...surfaces.map((surface) => contrast(colour(drawn), surface)));
}

/** DESIGN.md §6: spacing, radius, type sizes, touch size, motion and the frame of the 1920 x 1080 reference screen, in CSS px and ms. */
export const sizes = {
  space: [4, 8, 12, 16, 24, 32],
  radius: { compact: 8, card: 16, panel: 24, pill: 999 },
  // Body and event text 16-18, secondary labels 14-16, headings 24-32 (a day's number is one), and the 36-48 clock
  // size, which the month's name and the pairing code take: each is what its page is read for from across the room.
  type: { secondary: 15, label: 16, event: 17, body: 18, heading: 24, numeral: 28, title: 32, display: 44 },
  touch: 48,
  // A form's main actions and fields are a little taller than the minimum: they are pressed with a finger at arm's length.
  control: 56,
  motion: 140,
  frame: { margin: 24, gap: 16 },
} as const;

function customProperty(name: string) {
  return "--" + name.replaceAll(".", "-");
}

/** The CSS declaration of every token, which the stylesheet opens with. Nothing else in the stylesheet names a colour. */
export function tokenDeclarations() {
  const shadow = (opacity: number) => `rgb(${rgb(colourRoles["color.text.primary"]).join(" ")} / ${opacity})`;
  const lines = [
    ...Object.entries(colourRoles).map(([name, value]) => `${customProperty(name)}: ${value};`),
    ...Object.keys(mixes).map((name) => `${customProperty(name)}: ${colour(name as Mix)};`),
    ...Object.entries(materials).flatMap(([name, { surface, opacity, blur }]) => [
      `--${name}: rgb(${rgb(colourRoles[surface]).join(" ")} / ${opacity});`,
      `--${name}-opaque: ${colourRoles[surface]};`,
      `--${name}-backdrop: blur(${blur}px) saturate(140%);`,
    ]),
    `--shadow-low: 0 1px 2px ${shadow(0.08)}, 0 6px 20px ${shadow(0.08)};`,
    `--shadow-raised: 0 2px 4px ${shadow(0.08)}, 0 18px 48px ${shadow(0.14)};`,
    ...sizes.space.map((value) => `--space-${value}: ${value}px;`),
    ...Object.entries(sizes.radius).map(([name, value]) => `--radius-${name}: ${value}px;`),
    ...Object.entries(sizes.type).map(([name, value]) => `--type-${name}: ${value / 16}rem;`),
    `--touch: ${sizes.touch}px;`,
    `--control: ${sizes.control}px;`,
    `--motion: ${sizes.motion}ms;`,
    `--frame-margin: ${sizes.frame.margin}px;`,
    `--frame-gap: ${sizes.frame.gap}px;`,
  ];
  return `:root {\n  ${lines.join("\n  ")}\n}`;
}

/**
 * The opaque, still rendering, as the tokens it replaces: every material its opaque surface with nothing blurred
 * behind it, and no motion. The browser's reduced-motion and reduced-transparency preferences and reduced-effects mode
 * all select these same declarations, so the stylesheet moves and lets the page show through only by these tokens.
 */
export function reducedEffectsDeclarations() {
  const lines = [
    ...Object.keys(materials).flatMap((name) => [`--${name}: var(--${name}-opaque);`, `--${name}-backdrop: none;`]),
    "--motion: 0s;",
  ];
  return lines.join(" ");
}
