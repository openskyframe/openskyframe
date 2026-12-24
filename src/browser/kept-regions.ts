// The regions around the calendar as the disconnected calendar snapshot keeps them: nothing in them can be tapped,
// and a widget whose type does not keep its content shows its title and "Unavailable while disconnected".
// Browser source (ADR-0013). The server renders the snapshot reply's regions with the same text (wall-layout.ts).
import { hookSelector, wallHooks } from "./wall-markup.ts";

/** What a widget whose content is not kept says on the disconnected calendar page. */
export const unavailableWhileDisconnected = "Unavailable while disconnected";

/** The parts of an element of the regions that keeping them uses. */
export type KeptElement = {
  attributes: Iterable<{ name: string; value: string }>;
  childNodes: Iterable<unknown>;
  className: string;
  textContent: string | null;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  querySelector(selector: string): KeptElement | null;
  querySelectorAll(selector: string): Iterable<KeptElement>;
  append(...nodes: unknown[]): void;
  replaceChildren(...nodes: unknown[]): void;
  replaceWith(...nodes: unknown[]): void;
  remove(): void;
};

/**
 * Makes one region, a copy of the page's own, into what the disconnected calendar page shows: a widget whose type
 * keeps no content is its type's title and "Unavailable while disconnected", each form is removed, and each link becomes a
 * span that keeps its class, its hooks and its text, without its address or the accessible name that named it as a
 * link. The server renders the snapshot reply's regions the same way (`disconnectedRegions`, wall-layout.ts).
 */
export function keepRegion(region: KeptElement, create: (tag: "p" | "span") => KeptElement) {
  for (const widget of Array.from(region.querySelectorAll(hookSelector(wallHooks.widget)))) {
    if (widget.hasAttribute(wallHooks.widgetKept)) continue;
    const title = widget.querySelector(".widget-title");
    // Its title on the page may name what it shows: only the type's title is kept.
    const typeTitle = widget.getAttribute(wallHooks.widgetTitle);
    if (title && typeTitle !== null) title.textContent = typeTitle;
    const unavailable = create("p");
    unavailable.className = "widget-unavailable";
    unavailable.textContent = unavailableWhileDisconnected;
    widget.replaceChildren(...(title ? [title] : []), unavailable);
    widget.setAttribute(wallHooks.widgetState, "disconnected");
  }
  for (const form of Array.from(region.querySelectorAll("form"))) form.remove();
  for (const link of Array.from(region.querySelectorAll("a"))) {
    const span = create("span");
    for (const { name, value } of Array.from(link.attributes)) {
      if (name !== "href" && name !== "aria-label") span.setAttribute(name, value);
    }
    span.append(...Array.from(link.childNodes));
    link.replaceWith(span);
  }
}
