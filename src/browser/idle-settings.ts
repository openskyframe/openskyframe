// A wall display's idle settings (#366): what it does when nobody touches it, a screensaver, dark or both, and after how
// long, and its night hours (#367). The administrator sets them for each paired wall display in Household administration, and they reach it as its
// appearance does (ADR-0021): a page for a paired wall display states them on its root element, the snapshot reply
// carries them to a page that is already open, and the kept snapshot to the disconnected calendar page.
// Browser source (ADR-0013); the server reads and writes them by these names and limits too.

/** What an idle wall display does: a screensaver and then dark, or one of the two alone. */
export const idleChoices = ["both", "screensaver", "dark"] as const;

export type IdleChoice = (typeof idleChoices)[number];

/** The daily hours in which the display skips its screensaver and soon goes dark: clock times such as 22:00 in the household's timezone, which differ. */
export type NightHours = { from: string; to: string; timezone: string };

export type IdleSettings = {
  whenIdle: IdleChoice;
  /** Both counted from the last touch. The one that the choice leaves out is kept, and does nothing. */
  screensaverAfterMinutes: number;
  darkAfterMinutes: number;
  /** Left out while the display has none. */
  nightHours?: NightHours;
};

/** The shortest and the longest time that can be set, in minutes. */
export const idleMinutes = { min: 1, max: 1440 } as const;

/** The idle settings of a newly approved wall display, and of a page or a snapshot that says nothing of them. */
export const defaultIdleSettings: IdleSettings = { whenIdle: "both", screensaverAfterMinutes: 10, darkAfterMinutes: 360 };

export function isIdleChoice(value: unknown): value is IdleChoice {
  return idleChoices.some((choice) => choice === value);
}

export function isIdleTime(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= idleMinutes.min && (value as number) <= idleMinutes.max;
}

/** Whether this is a clock time as the night hours have it: hours from 00 to 23 and minutes. */
export function isNightTime(value: unknown): value is string {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function isNightHours(value: unknown): value is NightHours {
  const hours = value as Partial<Record<keyof NightHours, unknown>> | null;
  return isNightTime(hours?.from) && isNightTime(hours.to) && hours.from !== hours.to && typeof hours.timezone === "string" && hours.timezone !== "";
}

/** Whether these are in an order that can be kept: with both, dark comes later than the screensaver. */
export function goesDarkInOrder({ whenIdle, screensaverAfterMinutes, darkAfterMinutes }: IdleSettings) {
  return whenIdle !== "both" || darkAfterMinutes > screensaverAfterMinutes;
}

/** Whether a value read from a snapshot reply, a kept snapshot or a page's root element is a display's idle settings. */
export function isIdleSettings(value: unknown): value is IdleSettings {
  const settings = value as Partial<Record<keyof IdleSettings, unknown>> | null | undefined;
  return isIdleChoice(settings?.whenIdle) && isIdleTime(settings.screensaverAfterMinutes) && isIdleTime(settings.darkAfterMinutes)
    && goesDarkInOrder(settings as IdleSettings) && (settings.nightHours === undefined || isNightHours(settings.nightHours));
}
