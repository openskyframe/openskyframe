// A wall display's appearance: its theme, light or dark, and whether it is drawn with full or reduced effects. The
// administrator sets it for each paired wall display in Household administration; a page for a paired wall display
// states it on its root element, and the stylesheet draws the page by it, whatever the browser prefers.

/** The themes a wall display can be drawn in. */
export const appearanceThemes = ["light", "dark"] as const;

/** Full effects, or reduced effects: every surface opaque, nothing blurred and nothing moving. */
export const appearanceEffects = ["full", "reduced"] as const;

export type AppearanceTheme = (typeof appearanceThemes)[number];
export type AppearanceEffects = (typeof appearanceEffects)[number];
export type Appearance = { theme: AppearanceTheme; effects: AppearanceEffects };

/** The appearance of a newly approved wall display, and of one paired before appearances existed. */
export const defaultAppearance: Appearance = { theme: "light", effects: "full" };

export function isAppearanceTheme(value: unknown): value is AppearanceTheme {
  return appearanceThemes.some((theme) => theme === value);
}

export function isAppearanceEffects(value: unknown): value is AppearanceEffects {
  return appearanceEffects.some((effects) => effects === value);
}
