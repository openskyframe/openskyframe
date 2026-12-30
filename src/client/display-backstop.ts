// When the kiosk session powers the screen off or up by itself (#405): one function of times that reads no clock, so that
// each rule is one row of a table (display-backstop.test.ts). The wall page is the only clock while it is alive, and
// tells the session when it goes dark (idle-link.ts). This is what happens when it does not: Firefox hangs, the page
// has no idle module, or it is the disconnected calendar page, which may not reach the client's page server.
import { isNight } from "../browser/idle-timing.ts";
import type { KioskIdleSettings } from "../browser/kiosk-link.ts";

const minute = 60_000;

/** How much later than the page the backstop acts, so that a page that is alive always decides first. */
const margin = 2 * minute;
/**
 * How long the page says nothing before the night hours are the backstop's too. A heartbeat is due each minute, hidden or
 * not, and came up to 86 seconds after the last from a hidden page that Firefox slowed down: one that is lost is no silence.
 */
const silentAfter = 3 * minute;
/** How long nobody has touched a display before it goes dark in its night hours. */
const nightDarkAfter = 2 * minute;

export interface BackstopMoment {
  /** Since the last input, in milliseconds. A session that starts, a client that starts and a power-up count as one. */
  sinceInput: number;
  /** Since the page was last heard. Undefined when it never was. */
  sinceHeard: number | undefined;
  /** The time, by the machine's clock. */
  now: number;
  /** What the page sent last. Undefined when nothing is remembered. */
  settings: KioskIdleSettings | undefined;
  /** The idle time saved on the setup screen, which holds while nothing is remembered. 0 is never. */
  savedIdleMinutes: number;
  /** Whether the screen is on, or who powered it off: "off" is the backstop. */
  screen: "on" | "off by the page" | "off";
  /** Whether night hours were seen since it was powered off. */
  nightSince: boolean;
}

/** Whether it is within the night hours of the settings, if they have any, in the household's timezone. */
export function isKioskNight(settings: KioskIdleSettings | undefined, now: number) {
  return isNight({ nightHours: settings?.nightHours ?? undefined }, now);
}

/** What the backstop does now with the screen, or nothing. */
export function backstopDecides({ sinceInput, sinceHeard, now, settings, savedIdleMinutes, screen, nightSince }: BackstopMoment): "power off" | "power up" | undefined {
  const night = isKioskNight(settings, now);
  const silent = sinceHeard === undefined || sinceHeard >= silentAfter;
  if (screen !== "on") {
    // Nothing but the end of night hours lights a screen with nobody there: one that has been off on its idle time alone stays off.
    if (!nightSince || !settings?.nightHours || night) return undefined;
    // The page that powered the screen off powers it up, unless it says nothing any more. One that is heard again does not
    // know of a screen that the backstop powered off.
    return screen === "off" || silent ? "power up" : undefined;
  }

  const limits: number[] = [];
  if (settings?.darkAfterMinutes) limits.push(settings.darkAfterMinutes * minute + margin);
  if (!settings && savedIdleMinutes > 0) limits.push(savedIdleMinutes * minute);
  if (night && silent) limits.push(nightDarkAfter + margin);
  return limits.some((limit) => sinceInput >= limit) ? "power off" : undefined;
}
