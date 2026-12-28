// When the kiosk session powers the screen off or up by itself (#405): one function of times that reads no clock, so that
// each rule is one row of a table (display-backstop.test.ts). The wall page is the only clock while it is alive, and
// tells the session when it goes dark (idle-link.ts). This is what happens when it does not: Firefox hangs, the page
// has no idle module, or it is the disconnected calendar page, which may not reach the client's page server.
import type { IdleSettings } from "../browser/kiosk-link.ts";

const minute = 60_000;
const day = 24 * 60 * minute;

/** How much later than the page the backstop acts, so that a page that is alive always decides first. */
const margin = 2 * minute;
/** How long the page says nothing, a heartbeat being due each minute, before the night hours are the backstop's too. */
const silentAfter = 2 * minute;
/** How long nobody has touched a display before it goes dark in its night hours. */
const nightDarkAfter = 2 * minute;

export interface BackstopMoment {
  /** Since the last input, in milliseconds. A session that starts, a client that starts and a power-up count as one. */
  sinceInput: number;
  /** Since the page was last heard. Undefined when it never was. */
  sinceHeard: number | undefined;
  /** Milliseconds since midnight, by the machine's clock. */
  timeOfDay: number;
  /** What the page sent last. Undefined when nothing is remembered. */
  settings: IdleSettings | undefined;
  /** The idle time saved on the setup screen, which holds while nothing is remembered. 0 is never. */
  savedIdleMinutes: number;
  /** Whether the screen is on, and if the backstop powered it off, for how long it has been off. */
  screen: "on" | "off by the page" | { offFor: number };
}

/** Milliseconds since midnight of a time such as 06:30. */
function timeOf(clockTime: string) {
  const [hours, minutes] = clockTime.split(":").map(Number) as [number, number];
  return (hours * 60 + minutes) * minute;
}

/** Milliseconds from the last time the clock showed `from` until it shows `to`. */
function since(from: number, to: number) {
  return (to - from + day) % day;
}

/** What the backstop does now with the screen, or nothing. */
export function backstopDecides({ sinceInput, sinceHeard, timeOfDay, settings, savedIdleMinutes, screen }: BackstopMoment): "power off" | "power up" | undefined {
  const hours = settings?.nightHours && { from: timeOf(settings.nightHours.from), to: timeOf(settings.nightHours.to) };
  const isNight = hours ? since(hours.from, timeOfDay) < since(hours.from, hours.to) : false;
  if (screen === "off by the page") return undefined;
  // The night hours have ended since the backstop powered the screen off. The page may be heard again by now, but it
  // does not know that the screen is off, and only the backstop powers it up.
  if (screen !== "on") return hours && !isNight && since(hours.to, timeOfDay) < screen.offFor ? "power up" : undefined;

  const limits: number[] = [];
  if (settings?.darkAfterMinutes) limits.push(settings.darkAfterMinutes * minute + margin);
  if (!settings && savedIdleMinutes > 0) limits.push(savedIdleMinutes * minute);
  if (isNight && (sinceHeard === undefined || sinceHeard >= silentAfter)) limits.push(nightDarkAfter + margin);
  return limits.some((limit) => sinceInput >= limit) ? "power off" : undefined;
}
