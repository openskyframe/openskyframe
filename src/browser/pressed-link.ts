// A link to another wall page as the browser has it: which press is one, and how the link shows that it is being tried,
// which is when the server is asked for its page before this one is left (wall-connection-live-page.ts, #568).
// Browser source (ADR-0013). The Firefox suite is what proves it.
import { wallRootPath } from "./wall-addresses.ts";

type LinkElement = { getAttribute(name: string): string | null; setAttribute(name: string, value: string): void; removeAttribute(name: string): void };
type PressEvent = {
  target: unknown; defaultPrevented: boolean; button: number; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean;
  preventDefault(): void;
};

/** The link to a wall page that a click has the browser follow in this window, and its address, which the server writes from the root. */
export function linkFollowed(event: PressEvent) {
  if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return undefined;
  const link = (event.target as { closest?(selector: string): LinkElement | null } | null)?.closest?.(`a[href^="${wallRootPath}"]`);
  const url = link?.getAttribute("href");
  return link && url ? { link, url } : undefined;
}

export function showLinkTrying(link: Pick<LinkElement, "setAttribute" | "removeAttribute">, trying: boolean) {
  if (trying) link.setAttribute("aria-busy", "true");
  else link.removeAttribute("aria-busy");
}
