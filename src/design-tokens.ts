// The one declaration of OpenSkyframe's design tokens: every colour, size and duration a page is drawn with.
// The colour roles are the light and dark starting values of docs/product/DESIGN.md §6, unchanged. Every other colour
// is made from one theme's roles here, as a mix, a translucent material or a shadow, so the stylesheet holds no colour
// of its own. A browser that asks for a dark colour scheme is drawn in the dark theme; any other in the light theme;
// a page for a paired wall display in the theme of the display's appearance.

import {
  allDayHeightProperty, dayDateHeightProperty, endRegionProperty, frameLengthProperties, labelPlaceProperties, monthRowProperty, monthSpaceProperty, monthWeekProperty,
  navigationBarHeightProperty, toolbarHeightProperty, wallHooks,
  weekHeadingProperty,
} from "./browser/wall-markup.ts";

type Rgb = [number, number, number];

/** The nine colour roles of DESIGN.md §6 in each theme. */
export const themes = {
  light: {
    "color.background": "#E7EEF5",
    "color.surface.calendar": "#FAFCFF",
    "color.text.primary": "#172337",
    "color.text.secondary": "#46576B",
    "color.border": "#CBD6E2",
    "color.accent": "#285E9F",
    "color.success": "#23664B",
    "color.warning": "#815400",
    "color.error": "#AA303A",
  },
  dark: {
    "color.background": "#111827",
    "color.surface.calendar": "#1C2636",
    "color.text.primary": "#F0F4FA",
    "color.text.secondary": "#B7C4D5",
    "color.border": "#435268",
    "color.accent": "#90BDF4",
    "color.success": "#88D4AA",
    "color.warning": "#F4CB78",
    "color.error": "#FFAAA9",
  },
} as const;
export type Theme = keyof typeof themes;
const themeNames = Object.keys(themes) as Theme[];
export type ColourRole = keyof typeof themes.light;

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

/**
 * An opaque colour as a CSS `saturate()` filter of `amount` (1 changes nothing) draws it: the filter's matrix, each
 * channel held within what a screen shows.
 */
export function saturated(colour: string, amount: number) {
  const [r, g, b] = rgb(colour);
  const grey = 0.213 * r + 0.715 * g + 0.072 * b;
  return hex([r, g, b].map((channel) => Math.min(255, Math.max(0, grey + (channel - grey) * amount))) as Rgb);
}

/** The WCAG 2 relative luminance of an opaque colour: 0 for black, 1 for white. */
export function luminance(colour: string) {
  const [r, g, b] = rgb(colour).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG 2 contrast ratio of two opaque colours. */
export function contrast(one: string, other: string) {
  const [lighter, darker] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Colours made from one theme's roles: a share of one role over another. A fill is a quiet tint of a surface; a
 * pressed or hovered control is its role moved toward the primary text colour, darker in the light theme and lighter
 * in the dark one.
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
  // The outline that a glass or frosted surface has in place of its lens edge with reduced effects.
  "edge.outline": { of: "color.text.secondary", share: 0.7, over: "color.background" },
  // A disabled control's fill: the border role, which in the dark theme lies a little toward the calendar surface so
  // that the secondary text of the control's label reaches 4.5:1 on it.
  "fill.disabled": { of: "color.border", share: { light: 1, dark: 0.9 }, over: "color.surface.calendar" },
} as const satisfies Record<string, { of: ColourRole; share: number | Record<Theme, number>; over: ColourRole }>;
export type Mix = keyof typeof mixes;

/**
 * The palette a household profile's colour is chosen from: eight keys, each with its name in words, which the
 * administrator is shown, and its value in each theme. A profile stores the key, so a key never changes. The values
 * are provisional until the palette is approved (DESIGN.md §6); each dark value is its light value's hue, lightened
 * until it reaches text contrast on the dark surfaces. Each is a text colour on every surface a profile label sits on,
 * in its theme, and none is the success, warning or error colour.
 */
export const profilePalette = {
  sky: { name: "Sky", light: "#1D6290", dark: "#70B5E2" },
  teal: { name: "Teal", light: "#0F6B66", dark: "#1BC2B9" },
  violet: { name: "Violet", light: "#6A3D9E", dark: "#BDA3DB" },
  rose: { name: "Rose", light: "#A12E66", dark: "#E298BC" },
  indigo: { name: "Indigo", light: "#3A47A3", dark: "#A2AADE" },
  moss: { name: "Moss", light: "#4A6620", dark: "#89BD3B" },
  clay: { name: "Clay", light: "#9C4222", dark: "#E49C82" },
  slate: { name: "Slate", light: "#505D6C", dark: "#A4AFBB" },
} as const satisfies Record<string, { name: string } & Record<Theme, string>>;
export type PaletteKey = keyof typeof profilePalette;
/** The token of a palette key's colour. */
export type ProfileColour = `profile.${PaletteKey}`;

/** The palette keys, in the order they are offered. */
export const paletteKeys = Object.keys(profilePalette) as PaletteKey[];

type Opaque = ColourRole | Mix | ProfileColour;

/** The opaque colour of a role, of a mix or of a palette key in a theme. */
export function colour(name: Opaque, theme: Theme) {
  const roles = themes[theme];
  if (name in roles) return roles[name as ColourRole];
  if (name.startsWith("profile.")) return profilePalette[name.slice("profile.".length) as PaletteKey][theme];
  const mix: { of: ColourRole; share: number | Record<Theme, number>; over: ColourRole } = mixes[name as Mix];
  return composite(roles[mix.of], typeof mix.share === "number" ? mix.share : mix.share[theme], roles[mix.over]);
}

/**
 * The wash of DESIGN.md §5, behind the wall display's main screens: a diagonal base from the upper left to the lower
 * right, and a soft field of colour at the lower left, at the right and at the lower right.
 */
export const washes = {
  light: { base: ["#94BBEB", "#DCE8F4", "#BCE2E2"], lowerLeft: "#9FD3C2", right: "#86CDD2", lowerRight: "#98BAD2" },
  dark: { base: ["#1E4682", "#16294C", "#1F4250"], lowerLeft: "#13544D", right: "#1A626B", lowerRight: "#27507A" },
} as const satisfies Record<Theme, { base: readonly [string, string, string]; lowerLeft: string; right: string; lowerRight: string }>;

/** Every colour of a theme's wash. */
export function washColours(theme: Theme): string[] {
  const { base, lowerLeft, right, lowerRight } = washes[theme];
  return [...base, lowerLeft, right, lowerRight];
}

/**
 * The materials of DESIGN.md §5. Solid is opaque. Glass and frosted are a surface colour at an opacity over a
 * blurred and saturated backdrop, and each says what can pass beneath it (passesBeneath). With reduced effects each
 * is drawn as its opaque surface, unblurred (reducedEffectsDeclarations).
 */
export const materials = {
  // The navigation bar and the toolbar's capsules, which float over the calendar and the wash.
  glass: { surface: "color.surface.calendar", opacity: { light: 0.66, dark: 0.68 }, blur: 14, saturation: 180, over: "calendar" },
  // Widgets, which stand on the wash: the calendar never passes beneath them. A frosted surface that opens over the
  // calendar, as a popover would, is to be declared over it, where secondary text does not reach its contrast.
  frosted: { surface: "color.surface.calendar", opacity: { light: 0.66, dark: 0.68 }, blur: 24, saturation: 160, over: "wash" },
  // The event panels, which lie over the calendar once `behindPanel` has blurred and dimmed it. They have no backdrop
  // filter of their own: a browser would work one out again at each letter typed and each blink of the caret.
  panel: { surface: "color.surface.calendar", opacity: { light: 0.68, dark: 0.68 }, blur: 0, saturation: 100, over: "dimmed calendar" },
} as const satisfies Record<string, {
  surface: ColourRole; opacity: Record<Theme, number>; blur: number; saturation: number; over: "calendar" | "wash" | "dimmed calendar";
}>;
export type Material = keyof typeof materials;
/** The materials with a backdrop filter of their own. */
const blurredMaterials = Object.entries(materials).filter(([, { blur }]) => blur > 0);

/** The backdrop of an event panel (DESIGN.md §5): the calendar behind it, blurred, under a colour at an opacity that dims it. */
export const behindPanel = {
  blur: 18, dim: { light: { colour: "#0E2C38", opacity: 0.2 }, dark: { colour: "#060A13", opacity: 0.46 } },
} as const satisfies { blur: number; dim: Record<Theme, { colour: string; opacity: number }> };

/**
 * Every colour that can pass beneath a translucent material in a theme, as it is and as the material's backdrop filter
 * saturates it: the wash and, for one that floats over the calendar, whatever a page draws. A blur mixes these and
 * reaches nothing beyond the lightest and the darkest of them.
 */
function passesBeneath(name: Material, theme: Theme) {
  const drawn = [
    ...washColours(theme),
    ...(materials[name].over === "wash" ? [] : [
      ...Object.values(themes[theme]), ...Object.keys(mixes).map((mix) => colour(mix as Mix, theme)), ...paletteKeys.map((key) => profilePalette[key][theme]),
    ]),
  ];
  const { colour: dims, opacity } = behindPanel.dim[theme];
  const beneath = materials[name].over === "dimmed calendar" ? drawn.map((each) => composite(dims, opacity, each)) : drawn;
  return [...beneath, ...beneath.map((each) => saturated(each, materials[name].saturation / 100))];
}

/** Of what can pass beneath a translucent material in a theme, what leaves it lightest and what leaves it darkest. */
export function materialBackdrops(name: Material, theme: Theme): [string, string] {
  const { surface, opacity } = materials[name];
  const shown = (backdrop: string) => luminance(composite(themes[theme][surface], opacity[theme], backdrop));
  const backdrops = passesBeneath(name, theme).sort((one, other) => shown(other) - shown(one));
  return [backdrops[0], backdrops[backdrops.length - 1]];
}

/** The opaque colours a translucent material shows at its lightest and at its darkest, in a theme. */
export function materialExtremes(name: Material, theme: Theme) {
  const { surface, opacity } = materials[name];
  return materialBackdrops(name, theme).map((backdrop) => composite(themes[theme][surface], opacity[theme], backdrop));
}

/**
 * How a surface stands off the page in each theme: a shadow at two layered opacities for a low, a raised and a
 * floating surface. In the dark theme it is black, which is not a role, and deliberately so: a shadow is darkness, not
 * a colour role, and the primary text colour that shades the light theme is the lightest colour of the dark one
 * (DESIGN.md §6).
 */
export const depth = {
  light: { shadow: "color.text.primary", low: [0.08, 0.08], raised: [0.08, 0.14], floating: [0.12, 0.24] },
  dark: { shadow: "black", low: [0.32, 0.32], raised: [0.32, 0.48], floating: [0.4, 0.55] },
} as const satisfies Record<Theme, Record<"low" | "raised" | "floating", readonly [number, number]> & { shadow: ColourRole | "black" }>;

/** The opaque colour a theme's shadows are made of. */
export function shadowColour(theme: Theme) {
  return edgeColour(depth[theme].shadow, theme);
}

/** What the lens edge is drawn in: a role, white, which is light rather than a colour role, or a dark theme's black. */
type EdgeColour = ColourRole | "white" | "black";
type EdgePart = { of: EdgeColour; share: number };

function edgeColour(name: EdgeColour, theme: Theme) {
  return name === "white" ? "#FFFFFF" : name === "black" ? "#000000" : themes[theme][name];
}

/**
 * The lens edge of DESIGN.md §5, which glass and frosted surfaces share: a gradient rim from the upper left to the lower
 * right, a highlight inside its top and left, shading inside its foot and right, and a hairline around it.
 */
export const lens = {
  light: {
    rim: [{ of: "white", share: 1 }, { of: "white", share: 0.35 }, { of: "color.accent", share: 0.55 }, { of: "white", share: 1 }],
    highlight: { of: "white", share: 0.95 }, shading: { of: "color.accent", share: 0.3 }, hairline: { of: "color.text.primary", share: 0.22 },
  },
  dark: {
    rim: [{ of: "white", share: 0.75 }, { of: "white", share: 0.12 }, { of: "color.accent", share: 0.3 }, { of: "white", share: 0.6 }],
    highlight: { of: "white", share: 0.34 }, shading: { of: "color.accent", share: 0.22 }, hairline: { of: "black", share: 0.55 },
  },
} as const satisfies Record<Theme, { rim: readonly [EdgePart, EdgePart, EdgePart, EdgePart]; highlight: EdgePart; shading: EdgePart; hairline: EdgePart }>;

const text = 4.5;
// Large text, control boundaries, focus indicators and meaningful graphics.
const graphic = 3;

/** What is drawn, on what, and the WCAG contrast it must reach. */
type Pairing = { what: string; colour: Opaque; on: Opaque | Material | "wash"; atLeast: number };

// What a block of the timed region draws, whether or not it gives the event's details.
const block: Pairing[] = [
  { what: "the title of a block", colour: "color.text.primary", on: "fill.accent", atLeast: text },
  { what: "the time and the location of a block", colour: "color.text.secondary", on: "fill.accent", atLeast: text },
  { what: "the bar and the focus outline of a block", colour: "color.accent", on: "fill.accent", atLeast: graphic },
];
// The words on a block or on a bar that its event continues past what the view shows.
const continues: Pairing[] = [
  { what: "a continues mark on a block", colour: "color.text.secondary", on: "fill.accent", atLeast: text },
  { what: "a continues mark on the bar of an all-day event", colour: "color.surface.calendar", on: "color.accent", atLeast: text },
  { what: "a continues mark on the bar of a long timed event", colour: "color.text.primary", on: "fill.accent", atLeast: text },
];

/**
 * The roles the week, day and agenda views and their selector are drawn in: the pairings of each, which are the same
 * roles and mixes in every theme, and what tells it apart besides its colour.
 */
export const viewRoles = {
  "full-detail block": { toldBy: "its event's title", draws: block },
  "busy-only block": { toldBy: "the word Busy in place of a title", draws: block },
  "all-day entry": { toldBy: "its place in the all-day region, and having no clock time", draws: [
    { what: "the title, the dates and the focus outline of an all-day entry", colour: "color.surface.calendar", on: "color.accent", atLeast: text },
    { what: "the title of a long timed entry", colour: "color.text.primary", on: "fill.accent", atLeast: text },
    { what: "the time of a long timed entry", colour: "color.text.secondary", on: "fill.accent", atLeast: text },
  ] },
  "N more entry": { toldBy: "its words and its outline", draws: [
    { what: "the link of an N more entry", colour: "color.accent", on: "color.surface.calendar", atLeast: text },
    { what: "the link of a hovered N more entry", colour: "color.accent", on: "fill.accent", atLeast: text },
    { what: "the words of an N more entry in a snapshot", colour: "color.text.primary", on: "color.surface.calendar", atLeast: text },
    { what: "the outline of an N more entry", colour: "color.text.secondary", on: "color.surface.calendar", atLeast: graphic },
  ] },
  "continues-before mark": { toldBy: "its words", draws: continues },
  "continues-after mark": { toldBy: "its words", draws: continues },
  "current date": { toldBy: "a bar beside its date, and heavier type", draws: [
    { what: "the date of the current date", colour: "color.surface.calendar", on: "color.accent", atLeast: text },
    { what: "the bar of the current date", colour: "color.accent", on: "color.surface.calendar", atLeast: graphic },
    { what: "the bar of the current date at a weekend", colour: "color.accent", on: "fill.weekend", atLeast: graphic },
  ] },
  weekend: { toldBy: "its place in the week, and lighter type", draws: [
    { what: "the heading of a weekend date", colour: "color.text.secondary", on: "fill.weekend", atLeast: text },
  ] },
  "selected view": { toldBy: "an underline, and heavier type", draws: [
    { what: "the selected view", colour: "color.surface.calendar", on: "color.accent", atLeast: text },
    { what: "the selected view, hovered", colour: "color.surface.calendar", on: "accent.hover", atLeast: text },
    { what: "the selected view, pressed", colour: "color.surface.calendar", on: "accent.pressed", atLeast: text },
  ] },
} as const satisfies Record<string, { toldBy: string; draws: readonly Pairing[] }>;

/** Every surface a profile label sits on. */
const profileLabelSurfaces = [
  "color.surface.calendar", "color.background", "fill.accent", "fill.accent.pressed", "fill.weekend", "fill.warning",
] as const;

/**
 * Every pairing the stylesheet uses: what is drawn, on what, and the WCAG contrast it must reach. A fast test
 * computes each one; a translucent material is checked over what leaves it lightest and darkest, and the wash at each
 * of its colours.
 */
export const pairings: Pairing[] = [
  { what: "text on the page", colour: "color.text.primary", on: "color.background", atLeast: text },
  { what: "secondary text on the page", colour: "color.text.secondary", on: "color.background", atLeast: text },
  { what: "a link on the page", colour: "color.accent", on: "color.background", atLeast: text },
  { what: "text on a solid surface", colour: "color.text.primary", on: "color.surface.calendar", atLeast: text },
  { what: "the label Connection lost over a picture", colour: "color.text.primary", on: "color.surface.calendar", atLeast: text },
  { what: "secondary text on a solid surface", colour: "color.text.secondary", on: "color.surface.calendar", atLeast: text },
  { what: "a link or an outlined control's label on a solid surface", colour: "color.accent", on: "color.surface.calendar", atLeast: text },
  { what: "the boundary of a field or an outlined control on a solid surface", colour: "color.text.secondary", on: "color.surface.calendar", atLeast: graphic },
  { what: "the focus outline on a solid surface", colour: "color.accent", on: "color.surface.calendar", atLeast: graphic },
  { what: "the focus outline on the page", colour: "color.accent", on: "color.background", atLeast: graphic },
  { what: "the focus outline in a weekend column", colour: "color.accent", on: "fill.weekend", atLeast: graphic },
  { what: "the focus outline on glass", colour: "color.text.primary", on: "glass", atLeast: graphic },
  { what: "the boundary of an outlined control on glass", colour: "color.text.secondary", on: "glass", atLeast: graphic },
  { what: "the focus outline on frosted, and the box of an unchecked item", colour: "color.accent", on: "frosted", atLeast: graphic },
  { what: "the boundary of an outlined control on frosted", colour: "color.text.secondary", on: "frosted", atLeast: graphic },
  { what: "the focus outline of a filter button on the wash", colour: "color.accent", on: "wash", atLeast: graphic },
  { what: "the boundary of a filter button on the wash", colour: "color.text.secondary", on: "wash", atLeast: graphic },
  { what: "the outline of a glass or frosted surface with reduced effects, on the page", colour: "edge.outline", on: "color.background", atLeast: graphic },
  { what: "a day number in a weekend column", colour: "color.text.secondary", on: "fill.weekend", atLeast: text },
  { what: "the label of a primary control, today's day number or date, the selected view, an all-day event", colour: "color.surface.calendar", on: "color.accent", atLeast: text },
  { what: "the label of a hovered primary control", colour: "color.surface.calendar", on: "accent.hover", atLeast: text },
  { what: "the label of a pressed primary control", colour: "color.surface.calendar", on: "accent.pressed", atLeast: text },
  { what: "the label of a destructive control", colour: "color.surface.calendar", on: "color.error", atLeast: text },
  { what: "the label of a hovered destructive control", colour: "color.surface.calendar", on: "error.hover", atLeast: text },
  { what: "the label of a pressed destructive control", colour: "color.surface.calendar", on: "error.pressed", atLeast: text },
  { what: "the label of a hovered outlined control", colour: "color.accent", on: "fill.accent", atLeast: text },
  { what: "the label of a pressed outlined control", colour: "color.accent", on: "fill.accent.pressed", atLeast: text },
  { what: "the label of a pressed filter button", colour: "color.text.primary", on: "fill.accent.pressed", atLeast: text },
  { what: "the word hidden on a pressed filter button", colour: "color.text.secondary", on: "fill.accent.pressed", atLeast: text },
  { what: "the title of a timed event", colour: "color.text.primary", on: "fill.accent", atLeast: text },
  { what: "the time of a timed event", colour: "color.text.secondary", on: "fill.accent", atLeast: text },
  { what: "the bar that marks a timed event", colour: "color.accent", on: "fill.accent", atLeast: graphic },
  { what: "the label of a disabled control", colour: "color.text.secondary", on: "fill.disabled", atLeast: text },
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
  { what: "a delete link on a solid surface", colour: "color.error", on: "color.surface.calendar", atLeast: text },
  { what: "an error message", colour: "color.error", on: "fill.error", atLeast: text },
  { what: "the bar that marks an error message", colour: "color.error", on: "fill.error", atLeast: graphic },
  { what: "a receipt or a status message", colour: "color.success", on: "fill.success", atLeast: text },
  { what: "a connection message", colour: "color.warning", on: "fill.warning", atLeast: text },
  { what: "the text of an unmatched entry on its warning fill", colour: "color.text.primary", on: "fill.warning", atLeast: text },
  { what: "a heading and any other text straight on glass", colour: "color.text.primary", on: "glass", atLeast: text },
  { what: "a heading, a label and any other text straight on an event panel", colour: "color.text.primary", on: "panel", atLeast: text },
  { what: "the focus outline of a field on an event panel", colour: "color.accent", on: "panel", atLeast: graphic },
  { what: "the boundary of a field and of an outlined control on an event panel", colour: "color.text.secondary", on: "panel", atLeast: graphic },
  { what: "the outline of a focused button on an event panel", colour: "color.text.primary", on: "panel", atLeast: graphic },
  { what: "text on frosted", colour: "color.text.primary", on: "frosted", atLeast: text },
  { what: "secondary text on frosted", colour: "color.text.secondary", on: "frosted", atLeast: text },
  ...new Set<Pairing>(Object.values(viewRoles).flatMap(({ draws }): readonly Pairing[] => draws)),
  // A profile label: the profile's name in its colour, beside a swatch of it, on a sheet, on the page, on a timed event
  // or a hovered filter button, on a pressed filter button, or on a changed occurrence the series review lists.
  ...paletteKeys.flatMap((key) => profileLabelSurfaces.map((on) =>
    ({ what: `a profile label in ${profilePalette[key].name}`, colour: `profile.${key}` as const, on, atLeast: text }))),
];

/** The lowest contrast a pairing produces in a theme: at a translucent material's extremes, on each colour of the wash, or on the one opaque colour. */
export function pairingContrast({ colour: drawn, on }: (typeof pairings)[number], theme: Theme) {
  const surfaces = on === "wash" ? washColours(theme) : on in materials ? materialExtremes(on as Material, theme) : [colour(on as Opaque, theme)];
  return Math.min(...surfaces.map((surface) => contrast(colour(drawn, theme), surface)));
}

/**
 * The root element's font size, in CSS px. The stylesheet sets the root's font to the body token, 1.125 rem of the
 * browser's 16 px default, so the root is 18 px, and on every other element 1 rem is 18 px. A test pins it here.
 */
export const rootFontSize = 18;

/**
 * DESIGN.md §6: spacing, radius, type sizes, touch size, motion and the frame of the 1920 x 1080 reference screen, in
 * CSS px and ms, except type, which is in rem of the 18 px root (drawnTypeSize).
 */
export const sizes = {
  space: [4, 8, 12, 16, 24, 32],
  // A capsule's radius is half the height of the toolbar's one row, which makes it a pill, and it keeps that corner
  // where what it holds takes more rows.
  radius: { compact: 8, date: 12, card: 16, panel: 24, calendar: 28, capsule: 36, pill: 999 },
  // In rem, drawn against the 18 px root: secondary 16.875 px, label 18, event 19.125, body 20.25 (text that sets no
  // size of its own takes the root's 18), headings 27 and 36 with a day's number at 31.5 between them, and the clock
  // size, 49.5 px, which the month's name and the pairing code take: each is what its page is read for from across the room.
  type: { secondary: 0.9375, label: 1, event: 1.0625, body: 1.125, heading: 1.5, numeral: 1.75, title: 2, display: 2.75 },
  // A narrow window, at most this wide in CSS px, as at 400% zoom of a 1280 px window; its media query is in em of the
  // browser's 16 px default, which a media query measures by rather than the root. There the wall pages' display headings
  // step down to this size, in rem of the 18 px root like the type sizes: 2 rem, drawn at 36 px, the title size, at
  // which a whole word of a heading fits the line.
  narrow: { width: 480, display: 2 },
  // The meal plan's week steps are three pills apart in a window at most this wide in CSS px (37.5 em of the browser's
  // 16 px default, by which its media query measures): their joined row is 502 px wide with DejaVu Sans, as on the CI
  // runners, and 446 px with a narrower font, and the glass toolbar's padding and the frame's margins add 96 px, so a
  // narrower window would scroll sideways to show it.
  weekSteps: { width: 600 },
  touch: 48,
  // A form's main actions and fields are a little taller than the minimum: they are pressed with a finger at arm's length.
  control: 56,
  motion: 140,
  // The timed region of the day view: the height of one hour, at least the touch size so that every block, drawn at
  // least one hour tall, can be pressed, and the width of the column that labels the hours. Proposed values.
  timedRegion: { hour: 64, hourAxis: 88 },
  // The week view: the least height of a date's heading, which holds its full date ("Wednesday, / June 23") on two lines at
  // the heading size with its link's focus outline whole (88, raised from 80 for F12 of the accessibility record; the row grows where a font needs a third line), and
  // of a lane of its all-day region, each at least the touch size, and the least width of a date's column,
  // in which two blocks side by side are each wider than the touch size at the calendar's least width (1120 less the
  // hour axis and the padding, over seven dates). Then, in rem of the 18 px root like the toolbar's, the widths of the
  // centre below which it is closer together (#534): `closeBlocks`, where two blocks side by side have less room beside
  // their words, `narrow`, where the dates have the room at the week's sides and most of the hours' column, and `twoLetters`, where a column no longer holds
  // "Wed" in DejaVu Sans. Proposed values.
  weekView: { dateHeading: 88, lane: 56, dateColumn: 136, closeBlocks: 60, narrow: 41, twoLetters: 25 },
  // The reference frame of DESIGN.md §3, which a layout's fit is decided against: its outer margin and gaps, the
  // navigation bar's height, the calendar's least size, a side region's three widths and a top or bottom region's three
  // heights, a side region's unit (a top or bottom region has 12 across its width). All are proposed values, to be
  // checked on the reference hardware. The regions' sizes and the unit are given here at the default text size and
  // declared in rem, so that a widget keeps its proportions when the text is larger: a larger text size fits fewer
  // widgets in a side region of a short screen.
  // A calendar view's toolbar (DESIGN.md §4): two capsules in one row, the view's heading on one line and its controls,
  // one control tall inside the capsules' padding, 72 px. The heading's line is 55 px at the default text size, 10/9 of
  // the display size, a whole number of px. Where the centre is narrower than `oneRow` the heading's capsule lies over
  // the controls', and where it is narrower than `oneLine` the controls take two lines, broken before Previous. Both are
  // in rem of the 18 px root, so that larger text asks for more room, and are what the month view needs, which has as many controls as any and
  // the longest whole heading, "September 2027", measured with DejaVu Sans, the widest of the common fonts. The centre's
  // width and the text size alone decide them, so the toolbar has one height in every view. The view selector, 13.2 rem of
  // words in DejaVu Sans with 24 px at each side of a word, has less room beside them below `closeSelector`, and is two
  // links over two below `foldedSelector` (#534).
  toolbar: { padding: 8, rowGap: 8, headingLine: 55, oneRow: 86, oneLine: 60, closeSelector: 25, foldedSelector: 18 },
  // In rem, the least width of the centre at which a month's "+N more" stands beside its date's number (#134): a
  // seventh of it holds the cell's padding, the number, a gap and "+99 more", about 200 px with DejaVu Sans, the widest
  // of the common fonts. The wall's 1920 x 1080 frame with its default right region is 87.5 rem.
  monthMoreBesideNumber: 80,
  frame: {
    width: 1920, height: 1080, margin: 24, gap: 16, navigationBar: 72,
    // In rem of the browser's text size, as a media query measures it: the least height of a window in which the calendar
    // scrolls between floating bars, 528 px at the default text size and 1056 px at 200%. Below it the bars, the week's
    // dates and its all-day lanes would leave less than an hour of the week view in sight.
    leastHeight: 33,
    calendar: { width: 1120, height: 620 },
    sideRegion: { narrow: 240, medium: 280, wide: 320 },
    endRegion: { short: 100, medium: 120, tall: 144 },
    unit: 96, rowUnits: 12,
  },
} as const;

export type TypeToken = keyof typeof sizes.type;

/** The size a type token is drawn at, in CSS px: its rem value times the 18 px root. */
export function drawnTypeSize(name: TypeToken) {
  return sizes.type[name] * rootFontSize;
}

/**
 * A length given in px at the default text size, as rem of the root element, whose font size is rootFontSize: so it is
 * those px at the default text size and grows with a larger one. (A media query's rem is the browser's default text
 * size instead, 16 px at the default; see regionsHiddenBelow in stylesheet.ts.)
 */
export function rootRem(px: number) {
  return `${Math.round(px / rootFontSize * 10000) / 10000}rem`;
}

/**
 * A calendar view's toolbar's height in CSS px in its one row, with text `textScale` times its default size: its
 * capsules' padding about their controls, or about the heading's line once that is taller.
 */
export function toolbarHeight(textScale = 1) {
  return 2 * sizes.toolbar.padding + Math.max(sizes.control, sizes.toolbar.headingLine * textScale);
}

/** The heading's line height in a calendar view's toolbar, as a multiple of its display size. */
export const toolbarHeadingLineHeight = sizes.toolbar.headingLine / (sizes.type.display * rootFontSize);

function customProperty(name: string) {
  return "--" + name.replaceAll(".", "-");
}

/**
 * The colours that a picture of the calendar on a canvas has the glass look from (browser/glass-painting.ts), which
 * cannot read them out of the gradients that the stylesheet draws with: of the wash, of glass as it looks over the three
 * colours that the wash runs through, and of the lens edge. Firefox draws the page's glass there as if its backdrop were
 * not saturated, so neither is this. Each is "#RRGGBB", or "#RRGGBBAA" where it lets some of what is under it through.
 */
export function pictureColours(theme: Theme): Record<string, string> {
  const { base, lowerLeft, right, lowerRight } = washes[theme];
  const { rim, highlight, shading, hairline } = lens[theme];
  const { surface, opacity } = materials.glass;
  const [glassStart, glassMiddle, glassEnd] = base.map((under) => composite(themes[theme][surface], opacity[theme], under));
  const edge = ({ of, share }: EdgePart) => edgeColour(of, theme) + Math.round(share * 255).toString(16).padStart(2, "0").toUpperCase();
  return {
    "wash-start": base[0], "wash-middle": base[1], "wash-end": base[2], "wash-lower-left": lowerLeft, "wash-right": right, "wash-lower-right": lowerRight,
    "glass-start": glassStart, "glass-middle": glassMiddle, "glass-end": glassEnd,
    "rim-start": edge(rim[0]), "rim-upper": edge(rim[1]), "rim-lower": edge(rim[2]), "rim-end": edge(rim[3]),
    highlight: edge(highlight), shading: edge(shading), hairline: edge(hairline), shadow: edge({ of: depth[theme].shadow, share: depth[theme].floating[1] }),
  };
}

// The colours of one theme, as custom properties.
function themeDeclarations(theme: Theme) {
  const roles = themes[theme];
  const { low, raised, floating } = depth[theme];
  const translucent = (colour: string, opacity: number) => `rgb(${rgb(colour).join(" ")} / ${opacity})`;
  const shadow = (opacity: number) => translucent(shadowColour(theme), opacity);
  const edge = ({ of, share }: EdgePart) => translucent(edgeColour(of, theme), share);
  const { base, lowerLeft, right, lowerRight } = washes[theme];
  const { rim, highlight, shading, hairline } = lens[theme];
  return [
    ...Object.entries(roles).map(([name, value]) => `${customProperty(name)}: ${value};`),
    ...Object.keys(mixes).map((name) => `${customProperty(name)}: ${colour(name as Mix, theme)};`),
    ...Object.entries(profilePalette).map(([key, values]) => `${customProperty(`profile.${key}`)}: ${values[theme]};`),
    ...Object.entries(materials).flatMap(([name, { surface, opacity }]) => [
      `--${name}: ${translucent(roles[surface], opacity[theme])};`,
      `--${name}-opaque: ${roles[surface]};`,
    ]),
    `--wash: radial-gradient(70% 62% at 88% 112%, ${lowerRight} 0 58%, transparent 74%), radial-gradient(58% 60% at 104% 46%, ${right} 0 40%, transparent 78%), `
      + `radial-gradient(64% 58% at -4% 104%, ${lowerLeft} 0 46%, transparent 76%), linear-gradient(115deg, ${base[0]}, ${base[1]} 46%, ${base[2]});`,
    `--rim: linear-gradient(150deg, ${edge(rim[0])} 0%, ${edge(rim[1])} 33%, ${edge(rim[2])} 63%, ${edge(rim[3])} 100%);`,
    `--lens: 0 0 0 1px ${edge(hairline)}, inset 0 3px 4px -1px ${edge(highlight)}, inset 0 -12px 18px -10px ${edge(shading)}, `
      + `inset 10px 0 14px -12px ${edge(highlight)}, inset -10px 0 14px -12px ${edge(shading)}, `
      + `0 2px 4px ${shadow(floating[0])}, 0 12px 24px -6px ${shadow(floating[1])};`,
    ...Object.entries(pictureColours(theme)).map(([name, value]) => `--picture-${name}: ${value};`),
    `--dim: ${translucent(behindPanel.dim[theme].colour, behindPanel.dim[theme].opacity)};`,
    `--shadow-low: 0 1px 2px ${shadow(low[0])}, 0 6px 20px ${shadow(low[1])};`,
    `--shadow-raised: 0 2px 4px ${shadow(raised[0])}, 0 18px 48px ${shadow(raised[1])};`,
  ];
}

/**
 * The CSS declaration of every token, which the stylesheet opens with. Nothing else in the stylesheet names a colour.
 * The light theme is declared for every browser; a browser that asks for a dark colour scheme has the dark theme's
 * colours declared over it, and its own controls, such as a date picker, drawn dark. A page that states a wall
 * display's theme on its root element is drawn in that theme, whatever the browser asks for.
 */
export function tokenDeclarations() {
  const lines = [
    ...themeDeclarations("light"),
    ...blurredMaterials.map(([name, { blur, saturation }]) => `--${name}-backdrop: blur(${blur}px) saturate(${saturation}%);`),
    `--behind: blur(${behindPanel.blur}px);`,
    ...sizes.space.map((value) => `--space-${value}: ${value}px;`),
    ...Object.entries(sizes.radius).map(([name, value]) => `--radius-${name}: ${value}px;`),
    ...Object.entries(sizes.type).map(([name, value]) => `--type-${name}: ${value}rem;`),
    `--type-display-narrow: ${sizes.narrow.display}rem;`,
    `--touch: ${sizes.touch}px;`,
    `--control: ${sizes.control}px;`,
    `--motion: ${sizes.motion}ms;`,
    // A dark wall display gives no light, whatever its theme: DESIGN.md §9.
    "--idle-dark: black;",
    `--hour-height: ${rootRem(sizes.timedRegion.hour)};`,
    `--hour-axis: ${rootRem(sizes.timedRegion.hourAxis)};`,
    `--week-date-heading: ${rootRem(sizes.weekView.dateHeading)};`,
    `--week-lane: ${rootRem(sizes.weekView.lane)};`,
    `--week-date-column: ${rootRem(sizes.weekView.dateColumn)};`,
    // The room beside the words of the week's entries, and the type of its hours, its dates and their weekdays, all of which
    // the stylesheet makes smaller where the week is narrow for its text (sizes.weekView).
    "--entry-start: var(--space-16);", "--entry-end: var(--space-8);",
    "--hours-type: var(--type-secondary);", "--date-type: var(--type-heading);", "--weekday-type: var(--type-heading);",
    `${frameLengthProperties.margin}: ${sizes.frame.margin}px;`,
    `${frameLengthProperties.gap}: ${sizes.frame.gap}px;`,
    `${frameLengthProperties.calendarHeight}: ${sizes.frame.calendar.height}px;`,
    `--navigation-bar: ${sizes.frame.navigationBar}px;`,
    // In rem of the 18 px root (rootFontSize): the same px at the default text size, scaled with it.
    ...Object.entries(sizes.frame.sideRegion).map(([name, value]) => `--side-region-${name}: ${rootRem(value)};`),
    ...Object.entries(sizes.frame.endRegion).map(([name, value]) => `${endRegionProperty(name)}: ${rootRem(value)};`),
    `--region-unit: ${rootRem(sizes.frame.unit)};`,
    // A calendar view's toolbar in its one row (toolbarHeight), and the navigation bar in its one row. What scrolls
    // keeps clear of them by the height the wall page's script measures each at, and by these until it has.
    `--toolbar: ${toolbarHeight()}px;`,
    `${toolbarHeightProperty}: var(--toolbar);`,
    `${navigationBarHeightProperty}: var(--navigation-bar);`,
    // A day view's date, as two lines of it until the script measures it.
    `${dayDateHeightProperty}: calc(2.4 * var(--type-heading) + var(--space-32));`,
    // The height the week view's tallest date heading needs: nothing until the wall page's script measures it, so the
    // row of headings is its least height, --week-date-heading, until then.
    `${weekHeadingProperty}: 0px;`,
    // What a day's or a week's dates take of the height over its hours, and what lies at their foot: the navigation bar, and
    // the line that says the view has no events. The stylesheet sets each where there is one.
    "--over-hours: 0px;", "--bar-under-hours: 0px;", "--line-under-hours: 0px;",
    // The height of a day's all-day events while they stay in place: nothing until the wall page's script measures it.
    `${allDayHeightProperty}: 0px;`,
    `${labelPlaceProperties.across}: 0px;`,
    `${labelPlaceProperties.down}: 0px;`,
    // The height of each week of the month view: a day's least height until the wall page's script shares the room
    // among the weeks (#134), and less under the profile filter bar (stylesheet.ts).
    `${monthWeekProperty}: 132px;`,
    // The room above and under what a date of the month draws, and the height of its number, until the script finds a
    // week too low for them.
    `${monthSpaceProperty}: 8px;`,
    `${monthRowProperty}: ${sizes.touch}px;`,
  ];
  const scheme = (theme: Theme) => [`color-scheme: ${theme};`, ...themeDeclarations(theme)];
  // A page for a paired wall display states its appearance's theme on its root element, which wins over the
  // browser's preference: the selector is as specific as :root and comes after it, and the rules for reduced effects
  // come after both, so that a theme's translucent materials do not win over them.
  const appearance = themeNames.map((theme) =>
    `[${wallHooks.appearanceTheme}="${theme}"] {\n  ${scheme(theme).join("\n  ")}\n}`);
  return [
    `:root {\n  ${lines.join("\n  ")}\n}`,
    `@media (prefers-color-scheme: dark) {\n  :root {\n    ${scheme("dark").join("\n    ")}\n  }\n}`,
    ...appearance,
  ].join("\n");
}

/**
 * The opaque, still rendering, as the tokens it replaces: no wash over the plain page, every material its opaque
 * surface with nothing blurred behind it and a solid outline in place of its lens edge, and no motion. The browser's reduced-motion and reduced-transparency preferences and reduced-effects mode
 * all select these same declarations, so the stylesheet moves and lets the page show through only by these tokens.
 */
export function reducedEffectsDeclarations() {
  const lines = [
    ...Object.keys(materials).map((name) => `--${name}: var(--${name}-opaque);`),
    ...blurredMaterials.map(([name]) => `--${name}-backdrop: none;`),
    "--wash: none;", "--rim: none;", "--lens: 0 0 0 2px var(--edge-outline);",
    // The plain page covers the calendar behind an event panel, which is so not blurred either.
    "--dim: var(--color-background);", "--behind: none;",
    "--motion: 0s;",
  ];
  return lines.join(" ");
}
