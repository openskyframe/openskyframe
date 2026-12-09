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
  "accent.hover": { of: "color.text.primary", share: 0.22, over: "color.accent" },
  "accent.pressed": { of: "color.text.primary", share: 0.42, over: "color.accent" },
  "error.hover": { of: "color.text.primary", share: 0.22, over: "color.error" },
  "error.pressed": { of: "color.text.primary", share: 0.42, over: "color.error" },
} as const satisfies Record<string, { of: ColourRole; share: number; over: ColourRole }>;
export type Mix = keyof typeof mixes;

/**
 * The palette a household profile's colour is chosen from: eight keys, each with its name in words, which the
 * administrator is shown, and its light value. A profile stores the key, so a key never changes. The values are
 * provisional until the palette is approved (DESIGN.md §6). Each is a text colour on every surface a profile label
 * sits on, and none is the success, warning or error colour.
 */
export const profilePalette = {
  sky: { name: "Sky", value: "#1D6290" },
  teal: { name: "Teal", value: "#0F6B66" },
  violet: { name: "Violet", value: "#6A3D9E" },
  rose: { name: "Rose", value: "#A12E66" },
  indigo: { name: "Indigo", value: "#3A47A3" },
  moss: { name: "Moss", value: "#4A6620" },
  clay: { name: "Clay", value: "#9C4222" },
  slate: { name: "Slate", value: "#505D6C" },
} as const satisfies Record<string, { name: string; value: string }>;
export type PaletteKey = keyof typeof profilePalette;
/** The token of a palette key's colour. */
export type ProfileColour = `profile.${PaletteKey}`;

/** The palette keys, in the order they are offered. */
export const paletteKeys = Object.keys(profilePalette) as PaletteKey[];

type Opaque = ColourRole | Mix | ProfileColour;

/** The opaque colour of a role, of a mix or of a palette key. */
export function colour(name: Opaque) {
  if (name in colourRoles) return colourRoles[name as ColourRole];
  if (name.startsWith("profile.")) return profilePalette[name.slice("profile.".length) as PaletteKey].value;
  const mix = mixes[name as Mix];
  return composite(colourRoles[mix.of], mix.share, colourRoles[mix.over]);
}

/**
 * The three materials of DESIGN.md §5. Solid is opaque. Glass and frosted are a surface colour at an opacity, with a
 * blur, and each names the lightest and the darkest backdrop it may lie over: text on it is checked against both.
 * With reduced transparency each is drawn as its opaque surface.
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
  { what: "the label of a primary control, today's day number or date, the selected view, an all-day event", colour: "color.surface.calendar", on: "color.accent", atLeast: text },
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
  { what: "an error message", colour: "color.error", on: "fill.error", atLeast: text },
  { what: "the bar that marks an error message", colour: "color.error", on: "fill.error", atLeast: graphic },
  { what: "a receipt or a status message", colour: "color.success", on: "fill.success", atLeast: text },
  { what: "a connection message", colour: "color.warning", on: "fill.warning", atLeast: text },
  { what: "a heading on glass", colour: "color.text.primary", on: "glass", atLeast: text },
  { what: "secondary text on glass", colour: "color.text.secondary", on: "glass", atLeast: text },
  { what: "text on frosted", colour: "color.text.primary", on: "frosted", atLeast: text },
  { what: "secondary text on frosted", colour: "color.text.secondary", on: "frosted", atLeast: text },
  // A profile label: the profile's name in its colour, beside a swatch of it, on a sheet, on the page or on a timed event.
  ...paletteKeys.flatMap((key) => (["color.surface.calendar", "color.background", "fill.accent", "fill.weekend"] as const).map((on) =>
    ({ what: `a profile label in ${profilePalette[key].name}`, colour: `profile.${key}` as const, on, atLeast: text }))),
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
  // The timed region of the day view: the height of one hour, at least the touch size so that every block, drawn at
  // least one hour tall, can be pressed, and the width of the column that labels the hours. Proposed values.
  timedRegion: { hour: 64, hourAxis: 88 },
  // The week view: the height of a date's heading and of a lane of its all-day region, each at least the touch size,
  // and the least width of a date's column, in which two blocks side by side are each wider than the touch size at the
  // calendar's least width (1120 less the hour axis and the padding, over seven dates). Proposed values.
  weekView: { dateHeading: 56, lane: 56, dateColumn: 136 },
  // The reference frame of DESIGN.md §3, which a layout's fit is decided against: its outer margin and gaps, the
  // navigation bar's height, the calendar's least size, a side region's three widths and a top or bottom region's three
  // heights, a side region's unit (a top or bottom region has 12 across its width). All are proposed values, to be
  // checked on the reference hardware.
  frame: {
    width: 1920, height: 1080, margin: 24, gap: 16, navigationBar: 72,
    calendar: { width: 1120, height: 620 },
    sideRegion: { narrow: 240, medium: 280, wide: 320 },
    endRegion: { short: 100, medium: 120, tall: 144 },
    unit: 96, rowUnits: 12,
  },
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
    ...Object.entries(profilePalette).map(([key, { value }]) => `${customProperty(`profile.${key}`)}: ${value};`),
    ...Object.entries(materials).flatMap(([name, { surface, opacity, blur }]) => [
      `--${name}: rgb(${rgb(colourRoles[surface]).join(" ")} / ${opacity});`,
      `--${name}-opaque: ${colourRoles[surface]};`,
      `--${name}-blur: ${blur}px;`,
    ]),
    `--shadow-low: 0 1px 2px ${shadow(0.08)}, 0 6px 20px ${shadow(0.08)};`,
    `--shadow-raised: 0 2px 4px ${shadow(0.08)}, 0 18px 48px ${shadow(0.14)};`,
    ...sizes.space.map((value) => `--space-${value}: ${value}px;`),
    ...Object.entries(sizes.radius).map(([name, value]) => `--radius-${name}: ${value}px;`),
    ...Object.entries(sizes.type).map(([name, value]) => `--type-${name}: ${value / 16}rem;`),
    `--touch: ${sizes.touch}px;`,
    `--control: ${sizes.control}px;`,
    `--motion: ${sizes.motion}ms;`,
    `--hour-height: ${sizes.timedRegion.hour}px;`,
    `--hour-axis: ${sizes.timedRegion.hourAxis}px;`,
    `--week-date-heading: ${sizes.weekView.dateHeading}px;`,
    `--week-lane: ${sizes.weekView.lane}px;`,
    `--week-date-column: ${sizes.weekView.dateColumn}px;`,
    `--frame-margin: ${sizes.frame.margin}px;`,
    `--frame-gap: ${sizes.frame.gap}px;`,
    `--navigation-bar: ${sizes.frame.navigationBar}px;`,
    ...Object.entries(sizes.frame.sideRegion).map(([name, value]) => `--side-region-${name}: ${value}px;`),
    ...Object.entries(sizes.frame.endRegion).map(([name, value]) => `--end-region-${name}: ${value}px;`),
    `--region-unit: ${sizes.frame.unit}px;`,
  ];
  return `:root {\n  ${lines.join("\n  ")}\n}`;
}
