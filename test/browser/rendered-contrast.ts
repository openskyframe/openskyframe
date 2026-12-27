// Contrast measured on a page as the browser drew it: the colour each visible text was rendered in against the
// colour painted behind it, and each field's and outlined control's boundary against what surrounds it.
import type { ElementHandle, Locator, Page } from "playwright-core";
import { materialBackdrops, materials, themes, type Material, type Theme } from "../../src/design-tokens.ts";

/** What fell short: the element, written as a selector and its text, and the ratio it reached against the one it needs. */
export type ShortContrast = { element: string; what: "text" | "boundary"; ratio: number; needs: number };

function channels(hex: string) {
  return [0, 2, 4].map((at) => parseInt(hex.slice(1 + at, 3 + at), 16));
}

// Each translucent material in each theme as the browser computes its background and tells it apart by its blur, with the lightest and darkest
// backdrop it declares in that theme.
type Translucent = { surface: number[]; opacity: number; blur: number; backdrops: number[][] }[];
const translucent: Translucent = (Object.keys(themes) as Theme[]).flatMap((theme) => (Object.keys(materials) as Material[]).map((name) => ({
  surface: channels(themes[theme][materials[name].surface]), opacity: materials[name].opacity[theme], blur: materials[name].blur,
  backdrops: materialBackdrops(name, theme).map(channels),
})));

/**
 * Measures every visible text and every field's and outlined control's boundary on the page, once any transition
 * under way has finished, and returns each one below WCAG 2.2 AA: 4.5:1 for text, 3:1 for large text and for a boundary. The colour behind an element is its own
 * background and its ancestors', composited from the page's canvas up as the browser paints them; a background that
 * is one of the translucent materials is composited over the lightest and over the darkest backdrop the material
 * declares, and the weaker result counts, so a measurement does not depend on what happens to lie under it.
 * Over the wash of the wall display's main screens, each of its colours counts. Other background images are not
 * measured: the stylesheet draws only the arrow of a select with one, in the text colour.
 */
export async function measureContrast(page: Page) {
  const { measured, short } = await page.evaluate(contrastInPage, { translucent, only: null });
  return { measured, short };
}

/**
 * The contrast of one control's own text against what is painted behind it, measured as `measureContrast` measures
 * every text: the weaker over a translucent material's backdrops, with any fade applied.
 */
export async function textContrast(control: Locator) {
  const element = await control.elementHandle();
  if (!element) throw new Error("Expected the control on the page");
  const { only } = await control.page().evaluate(contrastInPage, { translucent, only: element });
  await element.dispose();
  if (only === undefined) throw new Error("Expected the contrast of the control's text");
  return only;
}

// Runs in the page, so it holds every helper it uses: Playwright sends it as its source text. Given an element, it
// measures only that element's own text.
function contrastInPage({ translucent, only }: { translucent: Translucent; only: ElementHandle | Element | null }) {
  // A colour on its way to another is measured where it ends.
  for (const animation of document.getAnimations()) animation.finish();
  type Colour = number[];
  const parse = (value: string): Colour => {
    const numbers = (value.match(/[\d.]+/g) ?? []).map(Number);
    if (numbers.length < 3 || !/^rgba?\(/.test(value)) throw new Error(`Cannot measure the colour ${value}`);
    return [numbers[0], numbers[1], numbers[2], numbers[3] ?? 1];
  };
  const over = ([r, g, b, a]: Colour, under: Colour) => [r, g, b].map((channel, index) => channel * a + under[index] * (1 - a));
  const luminance = (colour: Colour) => {
    const [r, g, b] = colour.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (one: Colour, other: Colour) => {
    const [lighter, darker] = [luminance(one), luminance(other)].sort((a, b) => b - a);
    return (lighter + 0.05) / (darker + 0.05);
  };
  // The opaque colours that may lie behind an element's content: one, or two under a translucent material.
  const behind = (element: Element): Colour[] => {
    const chain: Element[] = [];
    for (let at: Element | null = element; at; at = at.parentElement) chain.unshift(at);
    let under: Colour[] = [[255, 255, 255]];
    for (const layer of chain) {
      const background = parse(getComputedStyle(layer).backgroundColor);
      if (background[3] === 0) continue;
      const material = background[3] < 1 && translucent.find(({ surface, opacity, blur }) => getComputedStyle(layer).backdropFilter.includes(`blur(${blur}px)`) &&
        surface.every((channel, index) => Math.abs(channel - background[index]) < 1) && Math.abs(opacity - background[3]) < 0.01);
      under = material ? material.backdrops.map((backdrop) => over(background, backdrop)) : under.map((colour) => over(background, colour));
      // The wash of a main screen, which lies over the page's background: any of its colours may lie behind.
      const wash = getComputedStyle(layer, "::before").backgroundImage;
      if (layer.matches(".wall-calendar") && wash !== "none") under = (wash.match(/rgb\([^)]*\)/g) ?? []).map((colour) => parse(colour).slice(0, 3));
    }
    return under;
  };
  // Opacity on an element or its ancestors fades what it draws into what lies behind.
  const opacity = (element: Element) => {
    let product = 1;
    for (let at: Element | null = element; at; at = at.parentElement) product *= parseFloat(getComputedStyle(at).opacity);
    return product;
  };
  const describe = (element: Element, text: string) => {
    const classes = [...element.classList].map((name) => "." + name).join("");
    const words = text.trim().replace(/\s+/g, " ");
    return `${element.localName}${classes} "${words.length > 48 ? words.slice(0, 47) + "…" : words}"`;
  };
  const weakest = (drawn: Colour, element: Element, on: Colour[]) =>
    Math.min(...on.map((surface) => ratio(over([drawn[0], drawn[1], drawn[2], drawn[3] * opacity(element)], surface), surface)));

  const short: { element: string; what: "text" | "boundary"; ratio: number; needs: number }[] = [];
  if (only) {
    const element = only as Element;
    return { measured: 1, short, only: weakest(parse(getComputedStyle(element).color), element, behind(element)) };
  }
  let measured = 0;
  // Text: every element that holds visible text of its own, and every field, whose text is its value.
  const holders = new Map<Element, string>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const holder = node.parentElement;
    if (!holder || !node.textContent?.trim() || holder.closest("option, noscript, script, style")) continue;
    holders.set(holder, (holders.get(holder) ?? "") + node.textContent);
  }
  for (const field of document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
    "input:not([type=hidden], [type=checkbox], [type=radio]), select, textarea")) {
    holders.set(field, field instanceof HTMLSelectElement ? field.selectedOptions[0]?.text ?? "" : field.value || (field.labels?.[0]?.textContent ?? ""));
  }
  for (const [element, text] of holders) {
    if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const style = getComputedStyle(element);
    const size = parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && parseInt(style.fontWeight) >= 700);
    const needs = large ? 3 : 4.5;
    const reached = weakest(parse(style.color), element, behind(element));
    measured += 1;
    if (reached < needs) short.push({ element: describe(element, text), what: "text", ratio: Math.floor(reached * 100) / 100, needs });
  }
  // Boundaries: every field, and every control outlined on all four sides, against what lies around it.
  const controls = "input:not([type=hidden]), select, textarea, a[href], button, summary, [role=button], [role=link]";
  for (const control of document.querySelectorAll(controls)) {
    if (!control.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || !control.parentElement) continue;
    const style = getComputedStyle(control);
    const outlined = ["top", "right", "bottom", "left"].every((side) => style.getPropertyValue(`border-${side}-style`) !== "none"
      && parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0 && parse(style.getPropertyValue(`border-${side}-color`))[3] > 0);
    if (!outlined) continue;
    const reached = weakest(parse(style.borderTopColor), control, behind(control.parentElement));
    measured += 1;
    const name = control.getAttribute("aria-label") ?? ("labels" in control ? (control as HTMLInputElement).labels?.[0]?.textContent : undefined) ?? control.textContent ?? "";
    if (reached < 3) short.push({ element: describe(control, name), what: "boundary", ratio: Math.floor(reached * 100) / 100, needs: 3 });
  }
  return { measured, short, only: undefined };
}

/** The measurement's findings, each naming the page, the element and the ratio, for an assertion's message. */
export function describeShortContrast(screen: string, short: ShortContrast[]) {
  return short.map(({ element, what, ratio, needs }) => `${screen}: the ${what} of ${element} is ${ratio}:1, needs ${needs}:1`);
}
