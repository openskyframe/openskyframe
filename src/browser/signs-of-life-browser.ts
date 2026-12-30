// The signs of life of a page in a browser: the browser adapter of signs-of-life.ts. Browser source (ADR-0013).
import { postToClient } from "./kiosk-link-browser.ts";
import { giveSignsOfLife } from "./signs-of-life.ts";
import { browserClock } from "./wall-connection-browser.ts";
import type { BrowserWindow } from "./wall-connection-browser.ts";

export function giveBrowserSignsOfLife(browser: BrowserWindow) {
  const page = browser as unknown as { addEventListener(type: "pagehide" | "pageshow", listener: () => void): void };
  giveSignsOfLife({
    clock: browserClock(browser),
    post: (message) => postToClient(browser as unknown as Parameters<typeof postToClient>[0], message),
    whenLeaving: (listener) => { page.addEventListener("pagehide", listener); },
    whenShown: (listener) => { page.addEventListener("pageshow", listener); },
    // It has to differ from that of the pages just before it, and is no secret.
    newId: () => `p${Math.random().toString(36).slice(2)}`,
  });
}
