// How a page for a paired wall display states the display's idle settings, on its root element: written by the server and
// by the wall scripts, and read by whatever on the page goes by them. Browser source (ADR-0013).
import { isIdleSettings } from "./idle-settings.ts";
import { hookDataKey, wallHooks } from "./wall-markup.ts";
import type { IdleSettings } from "./idle-settings.ts";

/** The attributes that state these settings, each with its value. */
export function idleSettingsAttributes({ whenIdle, screensaverAfterMinutes, darkAfterMinutes }: IdleSettings) {
  return [[wallHooks.whenIdle, whenIdle], [wallHooks.screensaverAfter, String(screensaverAfterMinutes)], [wallHooks.darkAfter, String(darkAfterMinutes)]] as const;
}

/** The idle settings that a page's root element states. Undefined where it states none that can be followed. */
export function statedIdleSettings({ dataset }: { dataset: Record<string, string | undefined> }): IdleSettings | undefined {
  const stated = {
    whenIdle: dataset[hookDataKey(wallHooks.whenIdle)],
    screensaverAfterMinutes: Number(dataset[hookDataKey(wallHooks.screensaverAfter)]),
    darkAfterMinutes: Number(dataset[hookDataKey(wallHooks.darkAfter)]),
  };
  return isIdleSettings(stated) ? stated : undefined;
}
