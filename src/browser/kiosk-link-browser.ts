// How the wall page's words reach the packaged client's page server in a browser: the browser adapter of kiosk-link.ts.
// Browser source (ADR-0013).
import { kioskLinkOrigin, kioskLinkPath } from "./kiosk-link.ts";
import type { KioskMessage } from "./kiosk-link.ts";

/** How long an answer is waited for. Nothing depends on it. */
const longestPost = 10_000;

type PostingBrowser = {
  fetch(address: string, options: { method: string; body: string; keepalive: boolean; credentials: "omit"; signal: unknown }): Promise<{ ok: boolean }>;
  AbortSignal: { timeout(milliseconds: number): unknown };
};

/**
 * Posts to the client's page server. The body goes as plain text, which a browser sends with no preflight before it, and
 * the request outlives the page, as the last word of one that leaves for pairing has to.
 */
export async function postToClient(browser: PostingBrowser, message: KioskMessage) {
  const { ok } = await browser.fetch(kioskLinkOrigin + kioskLinkPath, {
    method: "POST", body: JSON.stringify(message), keepalive: true, credentials: "omit", signal: browser.AbortSignal.timeout(longestPost),
  });
  return ok;
}
