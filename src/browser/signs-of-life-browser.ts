// The signs of life of a page in a browser: the browser adapter of signs-of-life.ts. Browser source (ADR-0013).
import { postToClient } from "./kiosk-link-browser.ts";
import { giveSignsOfLife } from "./signs-of-life.ts";
import { browserClock } from "./wall-connection-browser.ts";
import type { BrowserWindow } from "./wall-connection-browser.ts";

export function giveBrowserSignsOfLife(browser: BrowserWindow) {
  giveSignsOfLife({
    clock: browserClock(browser),
    post: (message) => postToClient(browser as unknown as Parameters<typeof postToClient>[0], message),
    whenLeaving: (listener) => { (browser as unknown as { addEventListener(type: "pagehide", listener: () => void): void }).addEventListener("pagehide", listener); },
  });
}
