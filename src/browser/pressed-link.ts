// A link to another wall page as the browser has it: which press is one, and how the link shows that it is being tried,
// which is when the server is asked for its page before this one is left (wall-connection-live-page.ts, #568).
// Browser source (ADR-0013). The Firefox suite is what proves it.
import { wallRootPath } from "./wall-addresses.ts";

type LinkElement = { target: string; getAttribute(name: string): string | null; setAttribute(name: string, value: string): void; removeAttribute(name: string): void };
type PressEvent = {
  target: unknown; defaultPrevented: boolean; button: number; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean;
  preventDefault(): void;
};

/** Whether a link leaves the page it is on where it is: it opens in another window or tab, or is downloaded. */
const leavesPageOpen = (link: LinkElement) => !["", "_self"].includes(link.target) || link.getAttribute("download") !== null;

/**
 * The link to a wall page that a click has the browser follow in this window, and its address, which the server writes from
 * the root. One that opens elsewhere is left to the browser, which would open no other tab after the wait for an answer.
 */
export function linkFollowed(event: PressEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return undefined;
  const link = (event.target as { closest?(selector: string): LinkElement | null } | null)?.closest?.(`a[href^="${wallRootPath}"]`);
  const url = link?.getAttribute("href");
  return link && url && !leavesPageOpen(link) ? { link, url } : undefined;
}

export function showLinkTrying(link: Pick<LinkElement, "setAttribute" | "removeAttribute">, trying: boolean) {
  if (trying) link.setAttribute("aria-busy", "true");
  else link.removeAttribute("aria-busy");
}
