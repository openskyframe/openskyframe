// The walk of every page and state, wall and administration, that touch-targets.test.ts,
// touch-targets-continued.test.ts and touch-targets-last.test.ts run in a light colour scheme and
// touch-targets-dark.test.ts, touch-targets-dark-continued.test.ts and touch-targets-dark-last.test.ts in a dark one, a
// third of the walk each: each part is a group of its own in the Firefox suite (#303, #409).
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TestContext } from "node:test";
import type { Locator, Page } from "playwright-core";
import { calendarDateFormat, dateOf, dayOf } from "../../src/calendar-date.ts";
import { themes, type Theme } from "../../src/design-tokens.ts";
import { listFormFields, mealFormFields, monthRoomAttribute, wallFormFields, wallHooks } from "../../src/browser/wall-markup.ts";
import { listChangedMessage } from "../../src/lists-view.ts";
import { largestEntryLength } from "../../src/meal-plan.ts";
import { itemTextLength, listNameLength } from "../../src/shared-lists.ts";
import { updateHoldFile } from "../../src/updates.ts";
import { withDatabase } from "../recorded-household.ts";
import { assertControlsAreNamed, assertErrorLeadsToItsField, assertKeyboardReachesEveryControl, assertPageStructure } from "./page-semantics.ts";
import { describeShortContrast, measureContrast } from "./rendered-contrast.ts";
import { assertNoWcagViolations } from "./accessibility-audit.ts";
import { explainLoadTimeouts } from "./load-record.ts";
import type { Exception, PageAddress } from "./page-coverage.ts";
import {
  allowWallEditing, holdAttribute, idleControls, pairingCodesLast, pairWall, replaceWithNewPage, setWallAppearance, setWallIdleSettings, signInTestAdministrator, takeEveryWaitingPlace,
  testAdministratorPassword, unclaimedHousehold, type BrowserPreferences,
} from "./support.ts";

// DESIGN.md §6 prefers 48 x 48 CSS px for frequent controls.
const minimumTarget = 48;
// The 1920 x 1080 landscape reference screen of DESIGN.md.
export const referenceScreen = { width: 1920, height: 1080 };

export async function target(control: Locator) {
  const box = await control.boundingBox();
  assert.ok(box, "Expected a rendered control");
  return box;
}

export function assertTouchSized(...boxes: Awaited<ReturnType<typeof target>>[]) {
  for (const box of boxes) {
    assert.ok(box.height >= minimumTarget, `Expected a target at least ${minimumTarget}px high, got ${box.height}px`);
    assert.ok(box.width >= minimumTarget, `Expected a target at least ${minimumTarget}px wide, got ${box.width}px`);
  }
}

// A control smaller than the minimum, with the reason it may be. Each entry must still be needed.
const radioReason = "Each colour's radio button of the add form and the edit form is drawn at 24 px inside its label, which is at least 48 px high and as wide as its column, and pressing anywhere on the label chooses the colour.";
const smallerForAReason: { screen: string; control: string; reason: string }[] = [
  { screen: "profiles page", control: 'input ""', reason: radioReason },
  { screen: "profiles page in reduced-effects mode", control: 'input ""', reason: radioReason },
  { screen: "profile edit form", control: 'input ""', reason: radioReason },
  { screen: "profile edit form in reduced-effects mode", control: 'input ""', reason: radioReason },
];
/**
 * A page the application serves that the walk does not open, with the reason it need not: page-coverage.test.ts
 * fails on any other, and on an exception that names a page the walk opens or one that is not served. Each is an
 * address a form posts to and that answers with a redirect to a page the walk opens. Every such address also has the
 * refusals that every form has: "Request denied" for another origin, "Form unavailable" for another kind of form, and
 * "Administrator access required" or "Display access required" for a browser not signed in or not paired. Each of
 * these is a page in the shell with a heading and at most one link, and "Page unavailable" stands for them
 * (accessibility-audit.test.ts), as the walk opens "display access required". A refusal of its own is named beside it.
 * While an update pauses writes, each refuses with the page it leads to, showing the pause's error.
 */
const administrationRefusal = "refused, it answers with Household administration and its error, as the walk opens it after the pairing code is refused";
export const unwalkedPages: readonly Exception[] = [
  { address: "/admin/calendar", reason: `Answers with a redirect to Household administration with its status message, which the walk opens; ${administrationRefusal}.` },
  { address: "/admin/wall-pin", reason: `Answers with a redirect to Household administration with the wall PIN set, which the walk opens; ${administrationRefusal}.` },
  { address: "/admin/wall-pin/remove", reason: "Answers with a redirect to Household administration, which the walk opens, and has no refusal of its own." },
  { address: "/sign-out", reason: "Always answers with a redirect to the sign-in page, which the walk opens." },
  { address: "/wall/pairing-code", reason: "Answers with a redirect to the pairing page with the new code, which the walk opens; refused, as too many wall displays wait or an update pauses writes, it answers with the page it was sent from, the code's or the expired code's, which the walk opens too, with an error line as the walk opens it on the connect page when too many wait." },
  { address: "/wall/meals/overlay", reason: `Answers with a redirect to the calendar view it was sent from, which the walk opens with meals shown; refused, it answers with "Meals not shown or hidden" in the page shell, as the walk's refusal entries are drawn, with a link back to that calendar view.` },
];
const reasonsUsed = new Set<(typeof smallerForAReason)[number]>();

// Every link, button, summary and form control showing on the page that can be pressed, measured where the layout put it.
export async function assertEveryControlIsTouchSized(page: Page, screen: string) {
  const controls = await page.evaluate(() => {
    const pressable = "a[href], button, summary, select, textarea, input:not([type=hidden]), [role=button], [role=link]";
    return [...document.querySelectorAll<HTMLElement>(pressable)].filter((element) => element.checkVisibility() && !element.closest("[inert]")).map((element) => {
      const label = "labels" in element ? (element as HTMLInputElement).labels?.[0] : undefined;
      const name = element.getAttribute("aria-label") ?? label?.firstChild?.textContent ?? element.textContent ?? "";
      const { width, height } = element.getBoundingClientRect();
      return { control: `${element.localName} "${name.trim()}"`, width: Math.round(width * 100) / 100, height: Math.round(height * 100) / 100 };
    });
  });
  assert.ok(controls.length > 0, `Expected controls on ${screen}`);
  const tooSmall = controls.filter(({ control, width, height }) => {
    if (width >= minimumTarget && height >= minimumTarget) return false;
    const reason = smallerForAReason.find((entry) => entry.screen === screen && entry.control === control);
    if (reason) reasonsUsed.add(reason);
    return !reason;
  }).map(({ control, width, height }) => `${screen}: ${control} is ${width} x ${height}`);
  assert.deepEqual(tooSmall, [], `Expected every control at least ${minimumTarget} x ${minimumTarget} CSS px`);
}

// The least each role may be drawn at, in CSS px, read from what the browser computed: headings 24, body text and what
// a control says 16, and 14, which every other text must reach. These are floors under the sizes DESIGN.md §6 states
// against the 18 px root: headings 27-36, body text 18, a control 20.25 and secondary text 16.875, the smallest.
const smallestTextSizes = { "h1, h2": 24, "p:not(.help), input, select, textarea, button": 16 };
const smallestText = 14;

// What the shared stylesheet gives a page at 1920 x 1080, read from what the browser computed: text at no less than
// those floors, and nothing cut off sideways.
async function assertReadable(page: Page, screen: string, sizes: Record<string, number>) {
  const measured = await page.evaluate(({ roles, smallest }) => {
    const visible = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((element) => element.checkVisibility());
    const holders = new Set<HTMLElement>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.textContent?.trim() && node.parentElement && !node.parentElement.closest("option, noscript")) holders.add(node.parentElement);
    }
    const describe = (element: HTMLElement) => `${element.localName} "${(element.textContent ?? "").trim().slice(0, 40)}"`;
    const size = (element: HTMLElement) => parseFloat(getComputedStyle(element).fontSize);
    return {
      // The first visible element of each role, which must be there.
      first: Object.fromEntries(Object.keys(roles).map((selector) => [selector, visible(selector).length ? size(visible(selector)[0]) : 0])),
      small: [
        ...Object.entries(roles).flatMap(([selector, atLeast]) => visible(selector).filter((element) => size(element) < atLeast)
          .map((element) => `${describe(element)} is ${size(element)}px, needs ${atLeast}px`)),
        ...[...holders].filter((element) => element.checkVisibility() && size(element) < smallest)
          .map((element) => `${describe(element)} is ${size(element)}px, needs ${smallest}px`),
      ],
      // The page, and every box in it that scrolls, such as the wall frame's centre or the week view's dates.
      scrollsSideways: [document.documentElement, ...visible("body *:not(input, select, textarea)")
        .filter((element) => /auto|scroll/.test(getComputedStyle(element).overflowX))]
        .filter((element) => element.scrollWidth > element.clientWidth).map(describe),
    };
  }, { roles: { ...smallestTextSizes, ...sizes }, smallest: smallestText });
  for (const [selector, atLeast] of Object.entries(sizes)) {
    assert.ok(measured.first[selector] >= atLeast, `${screen}: expected ${selector} at least ${atLeast}px, got ${measured.first[selector]}px`);
  }
  assert.deepEqual(measured.small.map((finding) => `${screen}: ${finding}`), [], `${screen}: expected text at the sizes DESIGN.md §6 gives`);
  assert.deepEqual(measured.scrollsSideways, [], `${screen} scrolls sideways`);
}

// WCAG 2.2 1.4.10: content reflows at 320 CSS px wide, as at 400% zoom of a 1280 px window, without scrolling
// sideways, except a data table, which needs its two dimensions. Each finding names what still lies outside the window.
async function reflowFindings(page: Page) {
  const before = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 256 });
  const outside = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("body *")]
    .filter((element) => element.checkVisibility() && !element.closest("table, [inert]") && !element.querySelector("table")
      && element.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)
    .map((element) => `${element.localName}${[...element.classList].map((name) => "." + name).join("")} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 30)}" ends at ${Math.round(element.getBoundingClientRect().right)}px`));
  if (before) await page.setViewportSize(before);
  return outside;
}

// The wall-only screens exempt from reflow at 320 CSS px. The owner decided that 1.4.10 does not apply to a page shown only
// on the wall display, and that administration pages must still reflow (docs/accessibility/wcag-2.2-record.md, 1.4.10 and
// F4). Since the view selector stands on two rows there (#534), most views reflow all the same and are not listed.
// Each entry must still be needed.
const wallOnlyReflowExemptions = new Set([
  // Views (spec #81) whose entries, blocks or columns keep their width.
  "agenda view", "agenda view with an event's details open", "day view of a crowded date",
  "week view with a crowded date", "agenda view with a crowded date", "disconnected agenda view",
  "disconnected agenda view with an event's details open", "disconnected day view of a crowded date",
  "disconnected week view with a crowded date",
  // The other views with meals (#179).
  "week view with meals shown", "agenda view with meals shown",
]);
const reflowExemptionsUsed = new Set<string>();

export async function assertReflows(page: Page, screen: string) {
  const outside = await reflowFindings(page);
  if (wallOnlyReflowExemptions.has(screen) && outside.length) {
    reflowExemptionsUsed.add(screen);
    return;
  }
  assert.deepEqual(outside.map((finding) => `${screen}: ${finding}`), [], `${screen}: expected nothing but a data table to scroll sideways at 320 CSS px`);
}

// Every part of the page that moves (an element, or its ::before or ::after, with a transition or an animation longer
// than zero), whether it belongs to a control, and how long each movement lasts in ms.
export function movingParts(page: Page) {
  return page.evaluate(() => {
    const controls = "a[href], button, summary, input, select, textarea";
    const milliseconds = (list: string) => list.split(",").map((value) => parseFloat(value) * (value.trim().endsWith("ms") ? 1 : 1000));
    return [...document.querySelectorAll("*")].flatMap((element) => [null, "::before", "::after"].flatMap((pseudo) => {
      const style = getComputedStyle(element, pseudo);
      const durations = [
        ...milliseconds(style.transitionDuration),
        ...(style.animationName === "none" ? [] : milliseconds(style.animationDuration).map((duration) => Math.max(duration, 1))),
      ].filter((duration) => duration > 0);
      if (!durations.length) return [];
      const classes = [...element.classList].map((name) => "." + name).join("");
      return [{ part: `${element.localName}${classes}${pseudo ?? ""} "${(element.textContent ?? "").trim().slice(0, 30)}"`,
        control: element.matches(controls), durations }];
    }));
  });
}

// What reduced effects remove: a backdrop filter, a translucent surface, the wash and a lens edge's rim, and motion.
// Each finding names the element.
export function effectsShown(page: Page) {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>("*")].flatMap((element) => {
    const style = getComputedStyle(element);
    const alpha = Number(/rgba\([^)]*,\s*([\d.]+)\)/.exec(style.backgroundColor)?.[1] ?? 1);
    const name = `${element.localName}${[...element.classList].map((name) => "." + name).join("")}`;
    return [
      ...(style.backdropFilter && style.backdropFilter !== "none" ? [`${name} has the backdrop filter ${style.backdropFilter}`] : []),
      ...(alpha > 0 && alpha < 1 ? [`${name} has the translucent surface ${style.backgroundColor}`] : []),
      ...(getComputedStyle(element, "::before").backgroundImage !== "none" ? [`${name} draws ${getComputedStyle(element, "::before").backgroundImage}`] : []),
    ];
  }));
}

/**
 * Motion only answers a press: it is on controls alone and lasts 120-220 ms (DESIGN.md §6). A browser that asks for
 * reduced motion, and a page in reduced-effects mode, get the same opaque, still rendering: nothing moves, nothing is
 * blurred and no surface lets the page show through. In reduced-effects mode controls are still touch sized, text is
 * still at its role's size and at its contrast, and nothing scrolls sideways.
 */
async function assertMotionAndReducedEffects(page: Page, { screen, sizes = {}, reducedEffects }: Entry, preferences: BrowserPreferences) {
  if (preferences.reducedMotion !== "reduce" && !reducedEffects) {
    const moving = await movingParts(page);
    assert.ok(moving.length > 0, `${screen}: expected controls to answer a press with a short transition`);
    assert.deepEqual(moving.filter(({ control }) => !control).map(({ part }) => part), [], `${screen}: expected motion on controls only`);
    assert.deepEqual(moving.filter(({ durations }) => durations.some((duration) => duration < 120 || duration > 220))
      .map(({ part, durations }) => `${part} moves for ${durations.join(", ")} ms`), [], `${screen}: expected motion of 120-220 ms`);
    // Glass is for the wall display's main screens. Every other page is solid on the plain background (DESIGN.md §5).
    const [shown, mainScreen] = [await effectsShown(page), await page.locator(".wall-calendar").count() > 0];
    assert.equal(shown.length > 0, mainScreen, `${screen}: expected ${mainScreen ? "a glass surface" : "solid surfaces alone"} with full effects, got ${JSON.stringify(shown)}`);
  }
  const still = async (how: string) => {
    assert.deepEqual((await movingParts(page)).map(({ part, durations }) => `${part} moves for ${durations.join(", ")} ms`), [],
      `${screen}: expected nothing to move ${how}`);
    assert.deepEqual(await effectsShown(page), [], `${screen}: expected opaque, unblurred surfaces ${how}`);
  };
  if (reducedEffects) await still("as the page was opened, in reduced-effects mode");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await still("with reduced motion");
  await page.emulateMedia({ reducedMotion: preferences.reducedMotion ?? "no-preference" });
  // Reduced-effects mode as a wall display's appearance states it on the root element, on any page.
  const release = await holdAttribute(page.locator(":root"), wallHooks.appearanceEffects, "reduced");
  await still("in reduced-effects mode");
  // Text keeps its role's size, and nothing scrolls sideways, in reduced-effects mode too. Touch size and contrast
  // are measured again there by assertInReducedEffectsMode.
  await assertReadable(page, `${screen} in reduced-effects mode`, sizes);
  await release();
}

// What a browser in forced-colours mode draws without fills or shadows, read with forced colours emulated: every
// control's boundary, and the boundary of each entry, today, error and status message, against the colour behind it,
// or, with `focused`, the focus outline of the control that has focus. Each finding names the element.
// In the month the stylesheet draws the boundary of a date's link round the number in it, and that of an event and of
// "+N more" round its link, or round its words where it has none: there, and nowhere else, it is read at what is inside.
function forcedColoursFindings(page: Page, focused = false) {
  return page.evaluate(({ focused, moreOnDate }) => {
    const parse = (value: string) => {
      const numbers = (value.match(/[\d.]+/g) ?? []).map(Number);
      return [numbers[0], numbers[1], numbers[2], value.startsWith("rgba") ? numbers[3] : 1];
    };
    const luminance = (colour: number[]) => colour.slice(0, 3).map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    const ratio = (one: number[], other: number[]) => {
      const [lighter, darker] = [luminance(one), luminance(other)].sort((a, b) => b - a);
      return (lighter + 0.05) / (darker + 0.05);
    };
    // Forced colours paint every surface in a system colour: the nearest painted one lies behind, or the canvas.
    const probe = document.body.appendChild(document.createElement("div"));
    probe.style.backgroundColor = "Canvas";
    const canvas = parse(getComputedStyle(probe).backgroundColor);
    probe.remove();
    const behind = (element: Element | null) => {
      for (let at = element; at; at = at.parentElement) {
        const background = parse(getComputedStyle(at).backgroundColor);
        if (background[3] > 0) return background;
      }
      return canvas;
    };
    const describe = (element: Element) =>
      `${element.localName}${[...element.classList].map((name) => "." + name).join("")} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 40)}"`;
    if (focused) {
      const control = document.activeElement;
      if (!control || control === document.body) return ["nothing has focus"];
      const style = getComputedStyle(control);
      const width = parseFloat(style.outlineWidth);
      const reached = Math.min(ratio(parse(style.outlineColor), behind(control)), ratio(parse(style.outlineColor), behind(control.parentElement)));
      return control.matches(":focus-visible") && style.outlineStyle !== "none" && width >= 2 && reached >= 3 ? []
        : [`${describe(control)} has the focus outline ${style.outlineStyle} ${width}px at ${reached.toFixed(2)}:1`];
    }
    const controls = "a[href], button, summary, select, textarea, input:not([type=hidden])";
    const marked = ".events > li, .blocks > li, .lanes > li, td:has(.day-number[aria-current]), .agenda > li:has(time[aria-current]), .week h2 time[aria-current], .day-view h2 time[aria-current], [role=alert], [role=status]:not(.help)";
    return [...document.querySelectorAll(`${controls}, ${marked}`)]
      .filter((element) => element.checkVisibility() && !element.closest("[inert]") && (element.matches(controls) || element.textContent?.trim()))
      .flatMap((element) => {
        const inside = element.matches("td > a") ? [".day-number"] : !element.matches("td .events > li") ? []
          : element.matches(moreOnDate) ? ["a", "span"] : ["strong > a", "strong"];
        const drawn = inside.map((each) => element.querySelector(`:scope > ${each}`)).find((each) => each) ?? element;
        const style = getComputedStyle(drawn);
        const sides = ["top", "right", "bottom", "left"].map((side) => ({
          side, style: style.getPropertyValue(`border-${side}-style`), width: parseFloat(style.getPropertyValue(`border-${side}-width`)),
          reached: ratio(parse(style.getPropertyValue(`border-${side}-color`)), behind(drawn.parentElement)),
        }));
        const weak = sides.filter(({ style, width, reached }) => ["none", "hidden"].includes(style) || width < 1 || reached < 3);
        return weak.length ? [`${describe(element)} has no boundary on its ${weak.map(({ side, reached }) => `${side} (${reached.toFixed(2)}:1)`).join(", ")}`] : [];
      });
  }, { focused, moreOnDate: `[${wallHooks.moreOnDate}]` });
}

// Each screen where focus is followed by keyboard through every control with forced colours emulated.
const focusedInForcedColours = new Set(["household administration", "add form", "month view", "day view of a crowded date", "week view with a crowded date", "disconnected calendar page"]);

/**
 * With forced colours, which draw no fills or shadows, every control keeps a visible boundary and an entry, today, an
 * error and a status message keep one too; on the screens in `focusedInForcedColours`, each control reached with Tab
 * shows a visible focus outline.
 */
async function assertForcedColoursKeepBoundaries(page: Page, screen: string, preferences: BrowserPreferences) {
  await page.emulateMedia({ forcedColors: "active" });
  assert.deepEqual(await forcedColoursFindings(page), [], `${screen}: expected boundaries with forced colours`);
  if (focusedInForcedColours.has(screen)) {
    const pressable = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("a[href], button, summary, select, textarea, input:not([type=hidden])")]
      .filter((element) => element.checkVisibility() && !element.closest("[inert]") && !(element as HTMLButtonElement).disabled).length);
    // Tab is pressed from a temporary tab stop at the start of the page, as from the address bar.
    await page.evaluate(() => {
      const start = document.body.insertBefore(document.createElement("span"), document.body.firstChild);
      start.tabIndex = 0;
      start.dataset.tabStart = "";
      start.focus();
    });
    // A date or time field takes a Tab for each of its parts: focus stays on it until the last.
    const reached = new Set<string>();
    const findings: string[] = [];
    for (let press = 0; press < pressable * 8 && reached.size < pressable; press += 1) {
      await page.keyboard.press("Tab");
      // A box that scrolls what it holds, which Firefox gives a stop of its own, is not a control (page-semantics.ts).
      if (await page.evaluate(() => {
        const element = document.activeElement;
        return !!element && !element.matches("a[href], button, summary, select, textarea, input")
          && /auto|scroll/.test(getComputedStyle(element).overflowY);
      })) continue;
      const where = await page.evaluate(() => {
        const element = document.activeElement;
        const at = [...document.querySelectorAll("*")].indexOf(element as Element);
        return element ? `${element.localName} #${at} "${(element.getAttribute("name") ?? element.textContent ?? "").trim().slice(0, 30)}"` : "nothing";
      });
      if (reached.has(where)) continue;
      reached.add(where);
      findings.push(...await forcedColoursFindings(page, true));
    }
    await page.evaluate(() => document.querySelector("[data-tab-start]")?.remove());
    assert.equal(reached.size, pressable, `${screen}: expected Tab to reach each of the ${pressable} controls, reached ${[...reached].join("; ")}`);
    assert.deepEqual(findings, [], `${screen}: expected a visible focus outline on each control with forced colours`);
  }
  await page.emulateMedia({ forcedColors: preferences.forcedColors ?? "none" });
}

// Every visible text against the colour painted behind it, and every field's and outlined control's boundary.
async function assertRenderedContrast(page: Page, screen: string) {
  const { measured, short } = await measureContrast(page);
  assert.ok(measured > 0, `Expected text on ${screen}`);
  assert.deepEqual(describeShortContrast(screen, short), [], `${screen}: expected WCAG 2.2 AA contrast as the browser drew it`);
}

// The theme a page is drawn in: the page's background and text in the theme's roles, and the fields drawn by the
// browser in the theme's colour scheme. A browser that prefers light, or states nothing, is drawn in the light theme.
async function assertTheme(page: Page, screen: string, preferences: BrowserPreferences) {
  const drawn = () => page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const fields = [...document.querySelectorAll("input:not([type=hidden]), select, textarea")].filter((field) => field.checkVisibility());
    return { background: style.backgroundColor, text: style.color, fields: [...new Set(fields.map((field) => getComputedStyle(field).colorScheme))] };
  });
  const rgb = (hex: string) => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;
  const expected = (theme: Theme) => ({ background: rgb(themes[theme]["color.background"]), text: rgb(themes[theme]["color.text.primary"]) });
  const seen = await drawn();
  if (preferences.colorScheme === "dark") {
    assert.deepEqual({ background: seen.background, text: seen.text }, expected("dark"), `${screen}: expected the dark theme`);
    assert.ok(seen.fields.every((scheme) => scheme === "dark"), `${screen}: expected fields drawn dark, got ${seen.fields.join(", ")}`);
    return;
  }
  // A page that states the light theme of a wall display's appearance draws its fields in the light scheme; any
  // other page leaves them to the browser, which draws them light when it prefers light or states nothing.
  const light = seen.fields.length ? [await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme === "light" ? "light" : "normal")] : [];
  assert.deepEqual(seen, { ...expected("light"), fields: light }, `${screen}: expected the light theme`);
  await page.emulateMedia({ colorScheme: "no-preference" });
  assert.deepEqual(await drawn(), seen, `${screen}: expected the light theme when the browser states no colour scheme`);
  await page.emulateMedia({ colorScheme: preferences.colorScheme ?? "light" });
}

/**
 * The browsers of one walk, and where it is: the wall display's page is replaced as the walk goes; the recovery key
 * shown; and what hides a form's revealed status line again.
 */
type Walk = Awaited<ReturnType<typeof unclaimedHousehold>> & { unpaired?: Page; recoveryKey?: string; hideStatus?: () => Promise<void> };

/**
 * One page or state the walk opens, in the order it opens them: `arrive` takes the walk there from the entry before
 * and returns the page that shows it, after asserting what is particular to it. `address` is the path the page is
 * shown at, which the walk asserts as it arrives, and by which page-coverage.test.ts finds the page among those the
 * application serves. `sizes` gives the smallest size of
 * text a role takes on that page beyond what every page gives it. `reducedEffects` marks a page that states
 * reduced-effects mode itself.
 */
type Entry = {
  screen: string; address: PageAddress; arrive: (walk: Walk) => Promise<Page>; sizes?: Record<string, number>; fieldInError?: string; reducedEffects?: true;
};

// May 2027 begins on a Saturday: its 31 days span six weeks of a calendar that starts on Sunday.
const sixWeekMonth = "/wall/calendar?month=2027-05";
const monthSizes = { h1: 36, ".events a": 16, ".event-timing": 14, th: 14, ".day-number": 24, "nav a": 16 };

// A stand-in for a component that refuses to delete Teen, so that a refused deletion confirmation is walked too.
const refusesTeen = ({ name }: { name: string }) => name === "Teen" ? "Teen has a chore that is not archived." : undefined;

// The controls of the forms and pages the walk passes through, found again on whichever wall page is current.
const repeats = (wall: Page) => wall.getByRole("combobox", { name: "Repeats", exact: true });
const ends = (wall: Page) => wall.getByRole("combobox", { name: "Ends", exact: true });
/** The button of the form's own control that shows a field's day and opens its month. */
const dayShown = (wall: Page, field: string) => wall.getByRole("button", { name: new RegExp(`^${field}, \\w{3}, `) });
const firstDay = (wall: Page) => wall.getByLabel("First day", { exact: true });
const lastDay = (wall: Page) => wall.getByLabel("Last day", { exact: true });
const notes = (wall: Page) => wall.getByText("Bring a blanket", { exact: true });
const disclosure = (wall: Page) => wall.locator(".events summary");
// The household profiles' checkboxes on an event form, and the labels of who an event is for in the agenda view.
const profileChoices = (wall: Page) => wall.getByRole("group", { name: "For", exact: true });
const parent = (wall: Page) => profileChoices(wall).getByRole("checkbox", { name: "Parent", exact: true });
const teen = (wall: Page) => profileChoices(wall).getByRole("checkbox", { name: "Teen", exact: true });
const ticked = async (wall: Page) => [await parent(wall).isChecked(), await teen(wall).isChecked()];
const profileLabelsShown = (wall: Page) => wall.getByRole("list", { name: "For", exact: true });
const profileFilter = (wall: Page) => wall.getByRole("form", { name: "Profile filter" });
const occurrenceActions = (wall: Page) => ["Edit this occurrence", "Edit entire series", "Delete this occurrence", "Delete entire series"]
  .map((name) => wall.getByRole("link", { name, exact: true }));
const eventActions = (wall: Page) => [
  wall.getByRole("link", { name: "Edit", exact: true }), wall.getByRole("link", { name: "Delete", exact: true }),
  wall.getByRole("link", { name: "Return to calendar" }),
];
const listItemField = (wall: Page) => wall.getByLabel("Item", { exact: true });
// The months the walk looks at widgets and meals in, and the week it plans its dinner in. They are before the household's
// date, so the event in progress now is not in them: between two regions, beside an event, "+N more" takes a meal's place.
// The first has six weeks, and two events on one date, which the walk stores so that the date has a "+N more". The second
// has five, and one event, which the walk stores on another date of the week of the dinner. The week and agenda views have
// an event on the dinner's date too, stored once the month and day views are measured: in the day view an event's text is
// wider than a window of 320 CSS px leaves it, and a meal's is not.
const lowWeeksMonth = "/wall/calendar?month=2026-08";
const plannedMonth = "/wall/calendar?month=2026-09";
const plannedWeek = "/wall/meals?week=2026-09-06";
const mealSlots = (wall: Page) => wall.locator(".meal-slots a");
// The name aria-labelledby gives a control: the text of each referenced element, in order.
function labelledName(control: Locator) {
  return control.evaluate((element) => (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)
    .map((id) => {
      const referenced = document.querySelectorAll(`[id="${CSS.escape(id)}"]`);
      return referenced.length === 1 ? referenced[0].textContent?.trim() : `<${referenced.length} elements with id ${id}>`;
    }).join(" "));
}
async function cancelTo(wall: Page, heading: string) {
  await wall.getByRole("link", { name: "Cancel" }).click();
  await wall.getByRole("heading", { name: heading }).waitFor();
}
/** Cancels an event panel, which leads to its calendar view with focus on the event's entry, and opens that again. */
async function cancelToEvent(wall: Page, event: string) {
  await wall.getByRole("link", { name: "Cancel" }).click();
  await wall.waitForFunction((title) => document.querySelector("[data-paired-calendar]") && document.activeElement?.textContent?.includes(title), event);
  await wall.locator(":focus").click();
  await wall.getByRole("heading", { name: event }).waitFor();
}
// The wall display's connection lost, until its disconnected calendar page shows the kept snapshot; and found again,
// until it shows the live view of that snapshot, headed `heading`, with its Add event.
async function disconnect(wall: Page, display: Walk["display"]) {
  await display.setOffline(true);
  await wall.getByText("Disconnected · Calendar read-only").waitFor({ timeout: 25_000 });
}
async function reconnect(wall: Page, display: Walk["display"], heading: string) {
  await display.setOffline(false);
  await wall.getByRole("link", { name: "Add event" }).waitFor({ timeout: 25_000 });
  await wall.getByRole("heading", { name: heading }).waitFor();
}
// The wall PIN the walk sets, and one that is not it.
const wallPin = "2468";
const wrongWallPin = "1357";
/** Presses Save on the wall layout editor with a wrong wall PIN, and waits for the editor's answer. */
async function saveWithWrongPin(wall: Page, error: RegExp) {
  await wall.getByLabel("Wall PIN", { exact: true }).fill(wrongWallPin);
  await wall.getByRole("button", { name: "Save wall layout" }).click();
  await wall.getByRole("alert").filter({ hasText: error }).waitFor();
}
/** Posts the form that changes the administrator password, with the new password typed twice unless told otherwise. */
async function changePassword(admin: Page, { current = testAdministratorPassword, next = testAdministratorPassword, again = next }: { current?: string; next?: string; again?: string } = {}) {
  await admin.getByLabel("Current password", { exact: true }).fill(current);
  await admin.getByLabel("New password", { exact: true }).fill(next);
  await admin.getByLabel("New password again", { exact: true }).fill(again);
  await admin.getByRole("button", { name: "Change password" }).click();
}
const editorSizes = { h1: 24, legend: 14, label: 14, select: 16, button: 16, ".schematic-widget": 14 };

/** Reveals the status line a form shows while its change is unconfirmed, to be measured. Returns what hides it again. */
async function revealStatus(wall: Page) {
  const releases: (() => Promise<void>)[] = [];
  for (const element of await wall.locator("[role=status], [role=status] a").all()) releases.push(await holdAttribute(element, "hidden", null));
  return async () => { for (const release of releases) await release(); };
}

/**
 * Asserts that the wall's list-sized chores widgets show all they say of each chore: the line under its title, with its
 * due date and assignee, is not cut off on any side, and no chore reaches under the link to the rest or out of its widget.
 */
async function assertChoresShownWhole(wall: Page, size: string) {
  await wall.locator(".widget-chore-detail").first().waitFor();
  const seen = await wall.locator(".widget:has(.widget-chore-detail)").evaluateAll((widgets) => widgets.map((widget) => {
    const more = widget.querySelector(".entries-more");
    const style = getComputedStyle(widget);
    const end = more ? more.getBoundingClientRect().top : widget.getBoundingClientRect().bottom - parseFloat(style.paddingBottom);
    const hidden = [...widget.querySelectorAll<HTMLElement>(".widget-list-items > li")].flatMap((row) => {
      const detail = row.querySelector<HTMLElement>(".widget-chore-detail")!;
      const words = detail.textContent ?? "";
      const past = Math.round((row.getBoundingClientRect().bottom - end) * 10) / 10;
      return [
        ...(detail.scrollWidth > detail.clientWidth || detail.scrollHeight > detail.clientHeight
          ? [`"${words}" is cut off, ${detail.scrollWidth} px wide in ${detail.clientWidth} px`] : []),
        ...(past > 0.5 ? [`"${words}" runs ${past} px past its room`] : []),
      ];
    });
    return { hidden, more: more !== null };
  }));
  assert.ok(seen.length === 2 && seen[0].more, `Expected two chores widgets, everyone's, ${size}, with more chores than it lists`);
  assert.deepEqual(seen.flatMap(({ hidden }) => hidden), [], `Expected every chore listed to be shown whole, with everyone's ${size}`);
}

/**
 * Presses `button` with the fields of its form, or the button's own value, set to `fields`: as a page drawn before a
 * change sends them, or as no page of the application does, so that the refusal it is answered with is walked.
 */
async function pressWith(button: Locator, fields: Record<string, string>) {
  await button.evaluate((button: HTMLButtonElement, fields) => {
    for (const [name, value] of Object.entries(fields)) {
      const field = button.name === name ? button : button.form?.querySelector<HTMLInputElement>(`input[name="${name}"]`);
      if (!field) throw new Error(`Expected the field ${name} on the form of ${button.textContent}`);
      field.value = value;
    }
  }, fields);
  await button.click();
}
/**
 * Has the browser post the form of `button` itself, as it does where the wall display has no disconnected calendar
 * page, and not the wall display's script, which sends the rename and item forms itself and shows a refusal on the
 * page it is on: so that the page the server answers a refused draft with is walked. Returns once that page has loaded.
 */
async function postedByTheBrowser(button: Locator) {
  const loaded = button.page().waitForEvent("load");
  await button.evaluate((button: HTMLButtonElement) => {
    if (!button.form) throw new Error(`Expected ${button.textContent} to be in a form`);
    // The form's own submit() sends no submit event, which is what the script listens for.
    HTMLFormElement.prototype.submit.call(button.form);
  });
  await loaded;
}

/**
 * Presses the button of the rename form, the item form or a meal slot's form, which the wall display's script then sends
 * itself, asking for JSON, and has its draft refused: the script shows the refusal on the page it is on (#412, #453).
 */
async function refusedAsTheScriptSendsIt(button: Locator) {
  const answered = button.page().waitForResponse((response) => response.request().method() === "POST");
  await button.click();
  const response = await answered;
  assert.deepEqual([response.request().headers().accept, response.status()], ["application/json", 400]);
}
// A list and an item the household does not have, and a profile.
const noSuchList = "00000000-0000-4000-8000-00000000a157";
const noSuchItem = "00000000-0000-4000-8000-0000000017e4";
const noSuchProfile = "00000000-0000-4000-8000-000000000000";

/** Holds every write of the household, as an update does, until the returned function lets them go again. */
function pauseWrites(dataDirectory: string) {
  const hold = join(dataDirectory, updateHoldFile);
  writeFileSync(hold, JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });
  return () => rmSync(hold);
}

/**
 * Another wall display, a page of its own on the walk's, opens Groceries and presses `button` there, which changes the
 * list. The wall page holds a draft in its item field meanwhile, so that it keeps the list as it drew it and does not
 * replace itself with the list as it is now.
 */
async function changedByAnotherWallDisplay({ wall, display, origin }: Walk, button: string) {
  await listItemField(wall).fill("Eggs");
  const other = await display.newPage();
  await other.goto(origin + "/wall/lists");
  await other.getByRole("link", { name: /^Groceries/ }).click();
  await other.getByRole("heading", { name: "Groceries" }).waitFor();
  const before = (await uncheckedShown(other)).join();
  await other.getByRole("button", { name: button, exact: true }).click();
  // The change is sent by the browser, and the list's page is drawn again once the list has changed.
  for (let wait = 0; (await uncheckedShown(other).catch(() => [before])).join() === before; wait += 1) {
    assert.ok(wait < 100, `Expected another wall display's ${button} to change the list`);
    await other.waitForTimeout(100);
  }
  await other.close();
}

/** The unchecked items of the list's page, in their order. */
const uncheckedShown = (wall: Page) => wall.locator("ol.list-items:not(.checked-items) .item-text").allInnerTexts();

/** From a lists refusal, or from Groceries' page itself, back to Groceries' page. */
async function returnToGroceries(wall: Page) {
  const heading = await wall.locator("h1").innerText();
  if (heading === "Item no longer available") await wall.getByRole("link", { name: "Return to the list" }).click();
  if (heading === "List no longer available") {
    await wall.getByRole("link", { name: "Return to Lists" }).click();
    await wall.getByRole("link", { name: /^Groceries/ }).click();
  }
  await wall.getByRole("heading", { name: "Groceries" }).waitFor();
}

/**
 * The refusals of a list's controls, each walked as it answers a control of Groceries' page that names a list, or an
 * item, the household does not have: "List no longer available" from each control and "Item no longer available"
 * from each that names an item. Groceries holds Tea then Milk unchecked and Bread checked.
 */
const listRefusalEntries: Entry[] = ([
  ["an item added", "/wall/lists/items", "Add item"], ["a check", "/wall/lists/items/check", "Check off Tea"],
  ["an uncheck", "/wall/lists/items/uncheck", "Uncheck Bread"], ["a move up", "/wall/lists/items/move-up", "Move up Milk"],
  ["a move down", "/wall/lists/items/move-down", "Move down Tea"], ["a removal", "/wall/lists/items/remove", "Remove Tea"],
] as const).flatMap(([from, address, button]) => ([
  ["List no longer available", { [listFormFields.list]: noSuchList }],
  ...button === "Add item" ? [] : [["Item no longer available", { [listFormFields.item]: noSuchItem }] as const],
] as const).map(([heading, fields]): Entry => ({
  screen: `${heading.toLowerCase()}, from ${from}`, address, async arrive({ wall }) {
    await returnToGroceries(wall);
    if (button === "Add item") await listItemField(wall).fill("Eggs");
    await pressWith(wall.getByRole("button", { name: button, exact: true }), fields);
    await wall.getByRole("heading", { name: heading }).waitFor();
    return wall;
  },
})));

/**
 * Every page and state the walk opens, wall and administration, each checked in the same way. A new page, or a new
 * state of one, joins the walk as one entry here.
 */
const entries: Entry[] = [
  // The administrator's pages, from the claim of a new installation.
  { screen: "claim", address: "/setup", async arrive({ admin, origin }) {
    await admin.goto(origin);
    await admin.getByRole("heading", { name: "Claim this installation" }).waitFor();
    return admin;
  } },
  { screen: "claim with an error", address: "/setup", fieldInError: "setupCode", async arrive({ admin }) {
    await admin.getByLabel("Setup code").fill("incorrect");
    await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
    await admin.getByRole("button", { name: "Create administrator" }).click();
    await admin.getByRole("alert").waitFor();
    return admin;
  } },
  { screen: "sign-in", address: "/sign-in", async arrive({ admin, setupCode }) {
    await admin.getByLabel("Setup code").fill(setupCode);
    await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
    await admin.getByLabel("Household timezone").selectOption("America/Chicago");
    await admin.getByRole("button", { name: "Create administrator" }).click();
    await admin.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
    return admin;
  } },
  { screen: "sign-in with an error", address: "/sign-in", fieldInError: "password", async arrive({ admin }) {
    await admin.getByLabel("Administrator password").fill("not the administrator password");
    await admin.getByRole("button", { name: "Sign in" }).click();
    await admin.getByRole("alert").waitFor();
    return admin;
  } },
  { screen: "sign-in after a change without a session", address: "/admin/password", async arrive({ admin }) {
    // What the late one of a double press on "Change password" ends at. The page posts there as that form would.
    await admin.locator("form").evaluate((form, path) => form.setAttribute("action", path), "/admin/password");
    await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
    await admin.getByRole("button", { name: "Sign in" }).click();
    await admin.getByRole("alert").filter({ hasText: "If you have just changed it, sign in with the new password." }).waitFor();
    return admin;
  } },
  { screen: "household administration", address: "/admin", async arrive({ admin }) {
    await signInTestAdministrator(admin);
    return admin;
  } },
  { screen: "household administration with a status message", address: "/admin", async arrive({ admin, wall, origin }) {
    await pairWall(admin, wall, origin);
    await allowWallEditing(admin);
    return admin;
  } },
  { screen: "household administration with an error", address: "/admin/displays", fieldInError: "code", async arrive({ admin }) {
    await admin.getByLabel("Pairing code").fill("NOT-A-CODE");
    await admin.getByRole("button", { name: "Approve display" }).click();
    await admin.getByRole("alert").waitFor();
    return admin;
  } },
  // A wall display waiting to pair, which asked from a page of the administrator's browser. Its cookie is dropped, so
  // that the entries of an unpaired browser at the end of the walk still open on one.
  { screen: "household administration with a wall display waiting to pair", address: "/admin", async arrive({ admin, origin }) {
    const waiting = await admin.context().newPage();
    await waiting.goto(origin + "/wall");
    await waiting.getByLabel("Server URL").fill(origin);
    await waiting.getByRole("button", { name: "Connect display" }).click();
    await waiting.getByRole("heading", { name: "Pair this wall display" }).waitFor();
    const code = (await waiting.locator("output code").innerText()).trim();
    await waiting.close();
    await admin.context().clearCookies({ name: "__Host-openskyframe-wall" });
    await admin.goto(origin + "/admin");
    await admin.getByRole("listitem").filter({ hasText: code }).waitFor();
    assertTouchSized(await target(admin.getByRole("button", { name: `Approve the wall display showing ${code}`, exact: true })));
    return admin;
  } },
  // The layout editor, as opened, and with a draft whose every region is on and offers a widget to add. Nothing is
  // stored until Save, so the wall pages after it keep the default layout.
  { screen: "layout editor", address: "/admin/layout", sizes: { h1: 24, legend: 14, label: 14, select: 16, button: 16, ".schematic-widget": 14 }, async arrive({ admin, origin }) {
    await admin.goto(origin + "/admin/layout");
    await admin.getByRole("heading", { name: "Wall layout", exact: true, level: 1 }).waitFor();
    return admin;
  } },
  { screen: "layout editor with every region on", address: "/admin/layout", async arrive({ admin }) {
    for (const [button, then] of [
      ["Turn on the top region", "Turn off the top region"], ["Turn on the bottom region", "Turn off the bottom region"],
      ["Turn on the left region", "Turn off the left region"], ["Remove Up next from the right region", "Add widget to the left region"],
    ]) {
      await admin.getByRole("button", { name: button }).click();
      await admin.getByRole("button", { name: then }).waitFor();
    }
    return admin;
  } },
  // A wall PIN set, so that the wall display's navigation bar offers Edit layout from here on, until it is removed.
  { screen: "household administration with a wall PIN set", address: "/admin", async arrive({ admin, origin }) {
    await admin.goto(origin + "/admin");
    await admin.getByLabel("Wall PIN", { exact: true }).fill(wallPin);
    await admin.getByRole("button", { name: "Set wall PIN" }).click();
    await admin.getByRole("status").filter({ hasText: "Wall PIN saved." }).waitFor();
    await admin.getByRole("button", { name: "Remove wall PIN" }).waitFor();
    return admin;
  } },

  // The administrator password: each answer that refuses a change, a change, to the password the walk goes on with, and
  // the refusal period that the fifth wrong one starts, in which nothing of the walk signs in.
  { screen: "household administration with a wrong current password", address: "/admin/password", fieldInError: "currentPassword", async arrive({ admin }) {
    await changePassword(admin, { current: "not the administrator password" });
    await admin.getByRole("alert").filter({ hasText: "The current password is incorrect." }).waitFor();
    return admin;
  } },
  { screen: "household administration with a new password that is too short", address: "/admin/password", fieldInError: "newPassword", async arrive({ admin }) {
    // The browser itself refuses to post one, by the field's shortest length.
    await admin.locator("input[name=newPassword], input[name=repeatedPassword]").evaluateAll((fields) => fields.forEach((field) => field.removeAttribute("minlength")));
    await changePassword(admin, { next: "too short" });
    await admin.getByRole("alert").filter({ hasText: "Use a new password of 15 to 256 characters." }).waitFor();
    return admin;
  } },
  { screen: "household administration with two new passwords that differ", address: "/admin/password", fieldInError: "repeatedPassword", async arrive({ admin }) {
    await changePassword(admin, { again: "another password altogether" });
    await admin.getByRole("alert").filter({ hasText: "The two new passwords are not the same." }).waitFor();
    return admin;
  } },
  { screen: "household administration with a changed administrator password", address: "/admin", async arrive({ admin }) {
    await changePassword(admin);
    await admin.getByRole("status").filter({ hasText: "Administrator password changed." }).waitFor();
    // The page is longer than the screen, and opens where it says so.
    await admin.waitForFunction(() => {
      const said = [...document.querySelectorAll("[role=status]")].find((status) => status.textContent?.startsWith("Administrator password changed."));
      const place = said?.getBoundingClientRect();
      return place !== undefined && place.top >= 0 && place.bottom <= innerHeight;
    });
    return admin;
  } },
  { screen: "household administration in a refusal period", address: "/admin/password", fieldInError: "currentPassword", async arrive({ admin }) {
    for (let failure = 1; failure <= 5; failure++) {
      await changePassword(admin, { current: `not the administrator password ${failure}` });
      await admin.getByRole("alert").filter({ hasText: "The current password is incorrect." }).waitFor();
    }
    await changePassword(admin);
    await admin.getByRole("alert").filter({ hasText: "Too many wrong passwords were entered in this browser." }).waitFor();
    return admin;
  } },

  // The wall display's appearance, saved in the theme the walk's browsers prefer: a wall display is drawn in its
  // appearance, whatever its browser prefers, so the wall pages that follow are drawn in the theme the walk checks.
  { screen: "household administration with a saved appearance", address: "/admin", async arrive({ admin }) {
    const dark = await admin.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
    await setWallAppearance(admin, 1, { theme: dark ? "dark" : "light", effects: "full" });
    const controls = [
      admin.getByRole("combobox", { name: "Theme of wall display 1", exact: true }),
      admin.getByRole("combobox", { name: "Effects of wall display 1", exact: true }),
      admin.getByRole("button", { name: "Save appearance of wall display 1", exact: true }),
      admin.getByRole("button", { name: "Revoke wall display 1", exact: true }),
    ];
    assertTouchSized(...await Promise.all(controls.map(target)));
    return admin;
  } },

  // The wall display's idle settings, refused first, and then saved as they are by default, so that no page of the walk
  // is covered any sooner than it was.
  { screen: "household administration with an error in idle settings", address: "/admin/displays/idle", fieldInError: "darkAfter", async arrive({ admin }) {
    const { screensaverAfter, save } = idleControls(admin, 1);
    await screensaverAfter.fill("360");
    await save.click();
    await admin.getByRole("alert").filter({ hasText: "The display must go dark later than its screensaver starts." }).waitFor();
    return admin;
  } },
  // Night hours are never saved in the walk: a walk that runs in the evening would find its pages dark.
  { screen: "household administration with an error in night hours", address: "/admin/displays/idle", fieldInError: "nightTo", async arrive({ admin }) {
    const { screensaverAfter, nightStarts, save } = idleControls(admin, 1);
    await screensaverAfter.fill("10");
    await nightStarts.fill("22:00");
    await save.click();
    await admin.getByRole("alert").filter({ hasText: "Enter the time the night ends, or leave both empty for no night hours." }).waitFor();
    assertTouchSized(...await Promise.all(Object.values(idleControls(admin, 1)).map(target)));
    return admin;
  } },
  { screen: "household administration with saved idle settings", address: "/admin", async arrive({ admin }) {
    await setWallIdleSettings(admin, 1, { whenIdle: "both", screensaverAfterMinutes: 10, darkAfterMinutes: 360, nightHours: { from: "", to: "" } });
    assertTouchSized(...await Promise.all(Object.values(idleControls(admin, 1)).map(target)));
    return admin;
  } },

  // Backups, set up from Household administration: the recovery key shown once, typed back wrong and then right, and
  // checked against the archives held.
  { screen: "save your recovery key", address: "/admin/backups/recovery-key", async arrive(walk) {
    await walk.admin.getByRole("button", { name: "Set up backups" }).click();
    await walk.admin.getByRole("heading", { name: "Save your recovery key" }).waitFor();
    walk.recoveryKey = (await walk.admin.locator("code.recovery-key").innerText()).trim();
    return walk.admin;
  } },
  { screen: "confirm your recovery key with an error", address: "/admin/backups/recovery-key/confirm", fieldInError: "recoveryKey", async arrive({ admin }) {
    await admin.getByLabel("Type the recovery key").fill("AGE-SECRET-KEY-1NOTTHEKEYTHATWASSHOWN");
    await admin.getByRole("button", { name: "Confirm recovery key" }).click();
    await admin.getByRole("heading", { name: "Confirm your recovery key" }).waitFor();
    return admin;
  } },
  { screen: "household administration with backups set up", address: "/admin", async arrive({ admin, recoveryKey }) {
    assert.ok(recoveryKey);
    await admin.getByLabel("Type the recovery key").fill(recoveryKey);
    await admin.getByRole("button", { name: "Confirm recovery key" }).click();
    await admin.getByRole("status").filter({ hasText: "Backups are set up." }).waitFor();
    return admin;
  } },
  { screen: "check your recovery key with an error", address: "/admin/backups/recovery-key/check", fieldInError: "recoveryKey", async arrive({ admin }) {
    await admin.getByLabel("Check your recovery key").fill("not a recovery key");
    await admin.getByRole("button", { name: "Check recovery key" }).click();
    await admin.getByRole("heading", { name: "Check your recovery key" }).waitFor();
    return admin;
  } },
  { screen: "diagnostics", address: "/admin/diagnostics", async arrive({ admin }) {
    await admin.getByRole("link", { name: "Return to administration" }).click();
    await admin.getByRole("link", { name: "Diagnostics" }).click();
    await admin.getByRole("heading", { name: "Diagnostics" }).waitFor();
    return admin;
  } },
  // The About page, from administration's link to it, which is touch sized (#251).
  { screen: "about page in administration", address: "/about", async arrive({ admin }) {
    await admin.getByRole("link", { name: "Return to administration" }).click();
    const about = admin.getByRole("link", { name: "About OpenSkyframe", exact: true });
    assertTouchSized(await target(about));
    await about.click();
    await admin.getByRole("heading", { name: "About OpenSkyframe" }).waitFor();
    return admin;
  } },
  // The refusals of Household administration's forms in the page shell: an appearance that names no wall display, a
  // calendar-only switch that asks for neither, and a revocation that names no wall display.
  { screen: "invalid wall display, from an appearance", address: "/admin/displays/appearance", async arrive({ admin, origin }) {
    await admin.goto(origin + "/admin");
    await pressWith(admin.getByRole("button", { name: "Save appearance of wall display 1", exact: true }), { displayId: "0" });
    await admin.getByRole("heading", { name: "Invalid wall display" }).waitFor();
    return admin;
  } },
  { screen: "calendar-only mode not changed in administration", address: "/admin/layout/calendar-only", async arrive({ admin }) {
    await admin.getByRole("link", { name: "Return to administration" }).click();
    await pressWith(admin.getByRole("button", { name: "Hide widgets", exact: true }), { [wallFormFields.calendarOnly]: "sideways" });
    await admin.getByRole("heading", { name: "Calendar-only mode not changed" }).waitFor();
    return admin;
  } },
  { screen: "invalid wall display, from a revocation", address: "/admin/displays/revoke", async arrive({ admin }) {
    await admin.getByRole("link", { name: "Return to administration" }).click();
    await pressWith(admin.getByRole("button", { name: "Revoke wall display 1", exact: true }), { displayId: "0" });
    await admin.getByRole("heading", { name: "Invalid wall display" }).waitFor();
    return admin;
  } },

  // Two household profiles, so that the event forms offer them and the month view shows their labels and the
  // profile filter. A profile is moved by keyboard, with no drag: Teen earlier with Enter, and back later with Space.
  { screen: "profiles page", address: "/admin/profiles", async arrive({ admin, origin }) {
    await admin.goto(origin + "/admin/profiles");
    for (const name of ["Parent", "Teen"]) {
      await admin.getByLabel("Name", { exact: true }).fill(name);
      await admin.getByRole("button", { name: "Add profile" }).click();
      await admin.getByRole("link", { name: `Edit ${name}` }).waitFor();
    }
    const profileOrder = () => admin.locator(".profiles .profile-label").allInnerTexts();
    await admin.getByRole("button", { name: "Move earlier: Teen" }).focus();
    await admin.keyboard.press("Enter");
    await admin.getByRole("button", { name: "Move earlier: Parent" }).waitFor();
    assert.deepEqual(await profileOrder(), ["Teen", "Parent"]);
    await admin.getByRole("button", { name: "Move later: Teen" }).focus();
    await admin.keyboard.press("Space");
    await admin.getByRole("button", { name: "Move earlier: Teen" }).waitFor();
    assert.deepEqual(await profileOrder(), ["Parent", "Teen"]);
    return admin;
  } },
  // The form that changes a profile, left by its Cancel.
  { screen: "profile edit form", address: "/admin/profiles/edit", async arrive({ admin }) {
    await admin.getByRole("link", { name: "Edit Parent" }).click();
    await admin.getByRole("heading", { name: "Edit Parent" }).waitFor();
    return admin;
  } },
  // A deletion confirmation, and one a check refuses, each left by its way back.
  { screen: "profile deletion confirmation", address: "/admin/profiles/delete", async arrive({ admin }) {
    await cancelTo(admin, "Household profiles");
    await admin.getByRole("link", { name: "Delete Parent" }).click();
    await admin.getByRole("heading", { name: "Delete Parent" }).waitFor();
    return admin;
  } },
  { screen: "profile deletion confirmation refused by a check", address: "/admin/profiles/delete", async arrive({ admin }) {
    await admin.getByRole("link", { name: "Cancel" }).click();
    await admin.getByRole("link", { name: "Delete Teen" }).click();
    await admin.getByRole("heading", { name: "Delete Teen" }).waitFor();
    await admin.getByText("Teen has a chore that is not archived.").waitFor();
    assert.equal(await admin.getByRole("button", { name: "Delete Teen" }).count(), 0);
    return admin;
  } },
  // The refusals of a move in the page shell: a move that is neither earlier nor later, and one of a profile the
  // household does not have.
  { screen: "invalid move", address: "/admin/profiles/move", async arrive({ admin, origin }) {
    await admin.goto(origin + "/admin/profiles");
    await pressWith(admin.getByRole("button", { name: "Move later: Parent" }), { direction: "sideways" });
    await admin.getByRole("heading", { name: "Invalid move" }).waitFor();
    return admin;
  } },
  { screen: "profile not found", address: "/admin/profiles/move", async arrive({ admin }) {
    await admin.getByRole("link", { name: "Return to household profiles" }).click();
    await pressWith(admin.getByRole("button", { name: "Move later: Parent" }), { profile: noSuchProfile });
    await admin.getByRole("heading", { name: "Profile not found" }).waitFor();
    return admin;
  } },

  // The wall display's pages, from a month that spans six weeks.
  { screen: "six-week month view", address: "/wall/calendar", sizes: { h1: 36, th: 14, ".day-number": 24, "nav a": 16 }, async arrive(walk) {
    // The paired page is a live month view, so the month opens in a new page (see replaceWithNewPage).
    walk.wall = await replaceWithNewPage(walk.wall, walk.origin + sixWeekMonth);
    const { wall } = walk;
    await wall.getByRole("heading", { name: "May 2027" }).waitFor();
    const shown = await wall.evaluate(() => ({
      weeks: document.querySelectorAll("tbody tr").length,
      calendarBottom: document.querySelector("table")!.getBoundingClientRect().bottom,
      viewport: innerHeight,
      scrolls: document.documentElement.scrollHeight > document.documentElement.clientHeight,
    }));
    assert.equal(shown.weeks, 6);
    assert.ok(shown.calendarBottom <= shown.viewport, `Expected six weeks to show whole, the calendar ends at ${shown.calendarBottom}px of ${shown.viewport}px`);
    assert.equal(shown.scrolls, false, "Expected a six-week month without scrolling");
    return wall;
  } },
  // The add form as it is refused over a profile the household does not have: the group of profiles is described by
  // the error line, and the tick of the removed profile is gone.
  { screen: "add form refused over a removed profile", address: "/wall/events", async arrive({ wall }) {
    await wall.getByRole("link", { name: "Next month" }).click();
    await wall.getByRole("heading", { name: "June 2027" }).waitFor();
    await wall.getByRole("link", { name: "Add event" }).click();
    await wall.getByLabel("Title").waitFor();
    assertTouchSized(await target(parent(wall)), await target(teen(wall)));
    await parent(wall).evaluate((checkbox: HTMLInputElement) => { checkbox.value = "00000000-0000-4000-8000-000000000000"; });
    await parent(wall).check();
    await teen(wall).check();
    await wall.getByLabel("Title").fill("Refused");
    await wall.getByRole("button", { name: "Save event" }).click();
    await wall.getByRole("alert").filter({ hasText: "was removed from the household" }).waitFor();
    assert.deepEqual(await ticked(wall), [false, true]);
    const describedBy = await profileChoices(wall).getAttribute("aria-describedby");
    assert.equal(await wall.locator(`[id="${describedBy}"]`).getAttribute("role"), "alert");
    return wall;
  } },
  { screen: "add form", address: "/wall/events/new", sizes: { h1: 24, label: 14 }, async arrive({ wall }) {
    await cancelTo(wall, "June 2027");
    await wall.getByRole("link", { name: "Add event" }).click();
    await wall.getByLabel("Title").waitFor();
    return wall;
  } },
  // The form's own control for a day and a time with everything of it shown: a month, and a day and a time for the end.
  { screen: "add form with a month and another end open", address: "/wall/events/new", async arrive({ wall }) {
    await wall.getByRole("button", { name: "End, Other", exact: true }).click();
    await dayShown(wall, "Start").click();
    return wall;
  } },
  { screen: "add form with its status line", address: "/wall/events/new", async arrive(walk) {
    await dayShown(walk.wall, "Start").click();
    await walk.wall.getByRole("button", { name: "End, Other", exact: true }).click();
    walk.hideStatus = await revealStatus(walk.wall);
    return walk.wall;
  } },
  // The recurrence controls, which the form shows only for the Repeats and Ends that ask for them.
  { screen: "add form for a weekly series", address: "/wall/events/new", async arrive({ wall, hideStatus }) {
    assert.ok(hideStatus);
    await hideStatus();
    await repeats(wall).selectOption({ label: "Weekly" });
    await wall.getByRole("checkbox", { name: "Monday" }).waitFor();
    return wall;
  } },
  { screen: "add form for a series that ends on a date", address: "/wall/events/new", async arrive({ wall }) {
    await ends(wall).selectOption({ label: "On a date" });
    await wall.getByLabel("End date", { exact: true }).waitFor();
    return wall;
  } },
  { screen: "add form for a series that ends after a number of occurrences", address: "/wall/events/new", async arrive({ wall }) {
    await ends(wall).selectOption({ label: "After a number of occurrences" });
    await wall.getByLabel("Number of occurrences", { exact: true }).waitFor();
    return wall;
  } },
  // The all-day fields, which the form shows only for an all-day event: its first day and its last day.
  { screen: "add form for an all-day event", address: "/wall/events/new", async arrive({ wall }) {
    await repeats(wall).selectOption({ label: "Does not repeat" });
    await wall.getByLabel("Title").fill("Picnic");
    await wall.getByLabel("Event type").selectOption("all-day");
    await lastDay(wall).waitFor();
    assertTouchSized(await target(dayShown(wall, "First day")), await target(dayShown(wall, "Last day")));
    return wall;
  } },
  { screen: "month view", address: "/wall/calendar", sizes: monthSizes, async arrive({ wall }) {
    await firstDay(wall).fill("2027-06-19");
    await lastDay(wall).fill("2027-06-19");
    await parent(wall).check();
    await teen(wall).check();
    await wall.getByLabel("Location").fill("Riverside park");
    await wall.getByLabel("Notes").fill("Bring a blanket");
    await wall.getByRole("button", { name: "Save event" }).click();
    await wall.getByText("Event saved.", { exact: true }).waitFor();
    const eventLink = wall.getByRole("link", { name: "Picnic" });
    await eventLink.waitFor();
    // The picnic's entry is one line, its time and its title, whose link lies under the whole line: its location,
    // notes, profiles and Details are left to its details, and the agenda view shows them (#134).
    const entry = wall.locator("main .calendar .events > li").filter({ has: eventLink });
    assert.deepEqual([await eventLink.innerText(), await entry.locator(".event-timing").innerText()], ["Picnic", "All day"]);
    const calendar = wall.locator("main .calendar");
    assert.equal(await calendar.locator("details").count(), 0);
    assert.equal(await calendar.getByRole("list", { name: "For", exact: true }).count(), 0);
    assert.equal(await calendar.getByText(/Riverside park|Bring a blanket/).count(), 0);
    const linkBox = await target(eventLink);
    assertTouchSized(linkBox);
    // The picnic's day number links to its day view above the entry.
    const dayNumberBox = await target(wall.getByRole("link", { name: "Saturday, June 19, 2027", exact: true }));
    assertTouchSized(dayNumberBox);
    assert.ok(linkBox.y >= dayNumberBox.y + dayNumberBox.height, "Expected the day number and the event link not to overlap");
    // The profile filter bar, with nothing hidden: a button for each profile and one for events with no profile.
    assert.deepEqual(await profileFilter(wall).getByRole("button").allInnerTexts(), ["Parent", "Teen", "No profile"]);
    // The navigation bar's controls are among those measured, and each is touch sized where the bar puts it: its
    // links and the calendar-only switch.
    const bar = wall.getByRole("navigation", { name: "Navigation bar" });
    const barControls = [...await bar.getByRole("link").all(), bar.getByRole("button", { name: "Hide widgets" })];
    assert.ok(barControls.length > 1, "Expected the navigation bar's controls on the month view");
    for (const control of barControls) assertTouchSized(await target(control));
    return wall;
  } },
  // With a profile hidden the bar also has Show everyone, and the words that say what is hidden.
  { screen: "month view with a profile hidden", address: "/wall/calendar", sizes: { h1: 36, th: 14, ".day-number": 24, "nav a": 16 }, async arrive({ wall }) {
    await profileFilter(wall).getByRole("button", { name: "Hide events for Teen" }).click();
    await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor();
    assert.equal(await profileFilter(wall).getByRole("button").count(), 4);
    return wall;
  } },
  // Calendar-only mode, switched on from the navigation bar: no region is left, and the switch says what it will do now.
  { screen: "month view in calendar-only mode", address: "/wall/calendar", sizes: monthSizes, async arrive({ wall }) {
    await profileFilter(wall).getByRole("button", { name: "Show everyone" }).click();
    await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor({ state: "detached" });
    await wall.getByRole("button", { name: "Hide widgets" }).click();
    const show = wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("button", { name: "Show widgets" });
    await show.waitFor();
    await wall.getByRole("heading", { name: "June 2027" }).waitFor();
    assert.equal(await wall.getByRole("complementary").count(), 0);
    assertTouchSized(await target(show));
    return wall;
  } },
  // The layout editor at the wall display, from the navigation bar's Edit layout: as opened, after a wrong wall PIN,
  // in the refusal period the fifth wrong PIN starts, and once the administrator has removed the wall PIN.
  { screen: "wall layout editor", address: "/wall/layout", sizes: editorSizes, async arrive({ wall }) {
    const editLayout = wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Edit layout" });
    assertTouchSized(await target(editLayout));
    await editLayout.click();
    await wall.getByRole("heading", { name: "Wall layout", exact: true, level: 1 }).waitFor();
    await wall.getByLabel("Wall PIN", { exact: true }).waitFor();
    return wall;
  } },
  { screen: "wall layout editor after a wrong wall PIN", address: "/wall/layout", fieldInError: "pin", async arrive({ wall }) {
    await wall.getByRole("button", { name: "Remove Up next from the right region" }).click();
    await wall.getByRole("button", { name: "Add widget to the right region" }).waitFor();
    await saveWithWrongPin(wall, /The wall PIN is incorrect/);
    return wall;
  } },
  { screen: "wall layout editor in a refusal period", address: "/wall/layout", fieldInError: "pin", async arrive({ wall }) {
    for (let failure = 2; failure <= 5; failure++) await saveWithWrongPin(wall, /The wall PIN is incorrect/);
    await saveWithWrongPin(wall, /Too many wrong wall PINs/);
    return wall;
  } },
  { screen: "wall layout editor without a wall PIN", address: "/wall/layout", async arrive(walk) {
    await walk.admin.goto(walk.origin + "/admin");
    await walk.admin.getByRole("button", { name: "Remove wall PIN" }).click();
    await walk.admin.getByRole("status").filter({ hasText: "Wall PIN removed." }).waitFor();
    walk.wall = await replaceWithNewPage(walk.wall, walk.origin + "/wall/layout");
    await walk.wall.getByText("The wall layout is changed in household administration.").waitFor();
    return walk.wall;
  } },
  // The refusals of the wall display's calendar-only switch and profile filter in the page shell: a switch that asks
  // for neither, and a filter change while an update pauses writes, which are let go again once it is answered.
  { screen: "calendar-only mode not changed at the wall display", address: "/wall/calendar-only", async arrive(walk) {
    walk.wall = await replaceWithNewPage(walk.wall, walk.origin + "/wall/calendar?month=2027-06");
    const { wall } = walk;
    await pressWith(wall.getByRole("button", { name: "Show widgets", exact: true }), { [wallFormFields.calendarOnly]: "sideways" });
    await wall.getByRole("heading", { name: "Calendar-only mode not changed" }).waitFor();
    return wall;
  } },
  { screen: "profile filter unchanged while an update pauses writes", address: "/wall/profile-filter", async arrive({ wall, dataDirectory }) {
    await wall.getByRole("link", { name: "Return to calendar" }).click();
    await profileFilter(wall).waitFor();
    const resume = pauseWrites(dataDirectory);
    try {
      await profileFilter(wall).getByRole("button", { name: "Hide events for Teen" }).click();
      await wall.getByRole("heading", { name: "Profile filter unchanged" }).waitFor();
      await wall.getByText("The household is being updated.", { exact: false }).waitFor();
    } finally {
      resume();
    }
    return wall;
  } },
  { screen: "month view with the widgets shown again", address: "/wall/calendar", sizes: monthSizes, async arrive(walk) {
    walk.wall = await replaceWithNewPage(walk.wall, walk.origin + "/wall/calendar?month=2027-06");
    const { wall } = walk;
    await wall.getByRole("heading", { name: "June 2027" }).waitFor();
    assert.equal(await wall.getByRole("link", { name: "Edit layout" }).count(), 0);
    await wall.getByRole("button", { name: "Show widgets" }).click();
    await wall.getByRole("button", { name: "Hide widgets" }).waitFor();
    await wall.getByRole("complementary", { name: "Right region" }).waitFor();
    await wall.getByRole("link", { name: "Picnic" }).waitFor();
    return wall;
  } },
  // The other calendar views, opened from the month view's selector: the agenda, with the picnic's link, profile
  // labels and disclosure among its controls, which the month leaves to the event view (#134), and the day view at
  // the agenda's first date.
  { screen: "agenda view", address: "/wall/calendar", sizes: { h1: 36, h2: 24, ".events a": 16, ".event-timing": 14, ".profile-label": 14, "nav a": 16 }, async arrive({ wall }) {
    await wall.getByRole("link", { name: "Agenda", exact: true }).click();
    await wall.getByRole("heading", { name: "June 1 – 28, 2027" }).waitFor();
    const eventLink = wall.getByRole("link", { name: "Picnic" });
    assert.equal(await wall.locator("summary a").count(), 0);
    assert.equal(await disclosure(wall).count(), 1);
    // The visible text stays "Details"; the accessible name says which event it expands, and on which day.
    assert.equal(await disclosure(wall).innerText(), "Details");
    assert.equal(await disclosure(wall).getAttribute("aria-label"), "Picnic, Saturday, June 19 Details");
    const [linkBox, disclosureBox] = [await target(eventLink), await target(disclosure(wall))];
    assertTouchSized(linkBox, disclosureBox);
    assert.ok(disclosureBox.y >= linkBox.y + linkBox.height, "Expected the event link and its disclosure not to overlap");
    assert.equal(await notes(wall).isVisible(), false);
    // The card's profile labels, under its link and over its disclosure, are text and no control.
    assert.deepEqual(await wall.locator("main").getByRole("list", { name: "For", exact: true }).getByRole("listitem").allInnerTexts(), ["Parent", "Teen"]);
    return wall;
  } },
  { screen: "agenda view with an event's details open", address: "/wall/calendar", sizes: { ".events summary": 16 }, async arrive({ wall }) {
    const agendaUrl = wall.url();
    await disclosure(wall).press("Enter");
    await notes(wall).waitFor();
    await wall.getByText("Riverside park", { exact: true }).waitFor();
    assert.equal(wall.url(), agendaUrl);
    return wall;
  } },
  { screen: "day view", address: "/wall/calendar", sizes: { h1: 36, h2: 24, "nav a": 16 }, async arrive({ wall }) {
    await wall.getByRole("link", { name: "Day", exact: true }).click();
    await wall.getByRole("heading", { name: "Tuesday, June 1, 2027" }).waitFor();
    return wall;
  } },
  // The week view, opened from the day view's selector: the week containing that day, which begins in May.
  { screen: "week view", address: "/wall/calendar", sizes: { h1: 36, ".week h2": 24, "nav a": 16 }, async arrive({ wall }) {
    await wall.getByRole("link", { name: "Week", exact: true }).click();
    await wall.getByRole("heading", { name: "May 30 – June 5, 2027" }).waitFor();
    return wall;
  } },
  { screen: "event details", address: "/wall/events/view", async arrive({ wall }) {
    // The week before begins in May, so the month view of June is opened from the week after it.
    await wall.getByRole("link", { name: "Next week", exact: true }).click();
    await wall.getByRole("heading", { name: "June 6 – 12, 2027" }).waitFor();
    await wall.getByRole("link", { name: "Month", exact: true }).click();
    await wall.getByRole("heading", { name: "June 2027" }).waitFor();
    await wall.getByRole("link", { name: "Picnic" }).click();
    await wall.getByRole("heading", { name: "Picnic" }).waitFor();
    const [edit, deletion, back] = eventActions(wall);
    const [editBox, deleteBox, backBox] = [await target(edit), await target(deletion), await target(back)];
    assertTouchSized(editBox, deleteBox, backBox);
    const besideGap = deleteBox.x - (editBox.x + editBox.width);
    const belowGap = deleteBox.y - (editBox.y + editBox.height);
    assert.ok(Math.max(besideGap, belowGap) >= 8, "Expected visible spacing between Edit and Delete");
    assert.ok(backBox.y - (deleteBox.y + deleteBox.height) >= 8, "Expected Return to calendar to sit clear of Delete");
    return wall;
  } },
  { screen: "edit form", address: "/wall/events/edit", async arrive({ wall }) {
    await eventActions(wall)[0].click();
    await wall.getByRole("heading", { name: "Edit event" }).waitFor();
    // The edit form of an all-day event shows its first day and its last day, and the profiles it is for, ticked.
    assertTouchSized(await target(firstDay(wall)), await target(lastDay(wall)), await target(parent(wall)), await target(teen(wall)));
    assert.deepEqual(await ticked(wall), [true, true]);
    return wall;
  } },
  { screen: "delete confirmation", address: "/wall/events/delete", async arrive({ wall }) {
    await cancelToEvent(wall, "Picnic");
    await eventActions(wall)[1].click();
    await wall.getByRole("heading", { name: "Delete event" }).waitFor();
    return wall;
  } },

  // A series that occurs on two days: each entry is named for its own day.
  { screen: "month view with a series", address: "/wall/calendar", sizes: monthSizes, async arrive({ wall }) {
    await cancelToEvent(wall, "Picnic");
    await eventActions(wall)[2].press("Enter");
    await wall.getByRole("heading", { name: "June 2027" }).waitFor();
    await wall.getByRole("link", { name: "Add event" }).click();
    await wall.getByLabel("Title").fill("Chess club");
    await wall.getByLabel("Start", { exact: true }).fill("2027-06-22T16:00");
    await wall.getByLabel("End", { exact: true }).fill("2027-06-22T17:00");
    await repeats(wall).selectOption({ label: "Daily" });
    await ends(wall).selectOption({ label: "After a number of occurrences" });
    await wall.getByLabel("Number of occurrences", { exact: true }).fill("2");
    // The series is for Teen, so that the occurrence form and the series form are opened with a profile ticked.
    await teen(wall).check();
    await wall.getByRole("button", { name: "Save event" }).click();
    await wall.getByText("Event saved.", { exact: true }).waitFor();
    assert.deepEqual(await wall.getByRole("link", { name: "Chess club" }).evaluateAll((links) => links.map((link) => link.getAttribute("aria-label")?.replace(/\s/g, " "))),
      ["Chess club, Tuesday, June 22, starting 4:00 PM", "Chess club, Wednesday, June 23, starting 4:00 PM"]);
    return wall;
  } },

  // An event in progress now for both profiles, stored straight into the household, so that Up next and the agenda
  // each show an entry with its profile labels, each on a surface of its own, and the month opened in a new page. The
  // walk's other events are months from its household's date (household-clock.ts), too far for either widget.
  { screen: "month view with profile labels in its widgets", address: "/wall/calendar", sizes: { ...monthSizes, ".entries .profile-label": 14 }, async arrive(walk) {
    const [startsAt, endsAt] = [-1, 1].map((hours) => new Date(walk.now() + hours * 60 * 60 * 1000).toISOString());
    const database = new DatabaseSync(join(walk.dataDirectory, "household.sqlite3"));
    try {
      const id = "7a8b9c0d-0001-4f60-8a9b-1c2d3e4f5a6b";
      database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES (?, 'timed', ?, ?, 'Family swim', '', '', 'America/Chicago')`)
        .run(id, startsAt, endsAt);
      database.prepare(`INSERT INTO native_calendar_event_profiles (event_id, profile_id) SELECT ?, id FROM household_profiles`).run(id);
    } finally {
      database.close();
    }
    walk.wall = await replaceWithNewPage(walk.wall, walk.origin + "/wall/calendar");
    const { wall } = walk;
    for (const widget of ["upcoming", "agenda"]) {
      const entry = wall.locator(`[data-widget=${widget}] li`).filter({ visible: true, has: wall.getByRole("link", { name: /Family swim/ }) });
      await entry.waitFor();
      assert.deepEqual(await entry.getByRole("list", { name: "For", exact: true }).getByRole("listitem").allInnerTexts(), ["Parent", "Teen"],
        `Expected the ${widget} widget's entry to be labelled for Parent and Teen`);
    }
    return wall;
  } },

  // A crowded date: seven timed events on Wednesday June 30, stored straight into the household, and the month
  // opened again in a new page, so that the live page does not replace itself under the walk. The cell draws as many
  // as its week holds, one at 1920 by 1080 (#134), and "+N more" for the rest, a touch target of its own apart from
  // the date's number and the event links.
  { screen: "month view with a crowded date", address: "/wall/calendar", sizes: monthSizes, async arrive(walk) {
    const database = new DatabaseSync(join(walk.dataDirectory, "household.sqlite3"));
    try {
      const insert = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')`);
      // 1:00 PM to 7:00 PM UTC is 8:00 AM to 2:00 PM in America/Chicago.
      for (let hour = 13; hour <= 19; hour++) {
        insert.run(`4d5e6f7a-00${hour}-4f60-8a9b-1c2d3e4f5a6b`, `2027-06-30T${hour}:00:00.000Z`, `2027-06-30T${hour}:30:00.000Z`, `Errand ${hour - 12}`);
      }
    } finally {
      database.close();
    }
    walk.wall = await replaceWithNewPage(walk.wall, walk.origin + "/wall/calendar?month=2027-06");
    const wall = walk.wall;
    await wall.getByRole("heading", { name: "June 2027" }).waitFor();
    const more = wall.getByRole("link", { name: /^\+\d more: \d events?, Wednesday, June 30$/ });
    const hidden = Number((await more.getAttribute("aria-label"))?.match(/\d/)?.[0]);
    assert.ok(hidden >= 1 && hidden <= 7, `Expected "+N more" to count what June 30 hides, got ${hidden}`);
    assert.equal(await more.innerText(), `+${hidden} more`);
    const moreBox = await target(more);
    assertTouchSized(moreBox);
    const errands = wall.getByRole("link", { name: /^Errand \d,/ });
    assert.equal(await errands.count(), 7 - hidden);
    const others = [wall.getByRole("link", { name: "Wednesday, June 30, 2027", exact: true }), errands];
    for (const other of await Promise.all([others[0], ...await others[1].all()].map(target))) {
      const apart = Math.max(other.x - (moreBox.x + moreBox.width), moreBox.x - (other.x + other.width),
        other.y - (moreBox.y + moreBox.height), moreBox.y - (other.y + other.height));
      assert.ok(apart >= 0, "Expected \"+5 more\" apart from the date's number and its event links");
    }
    return wall;
  } },

  // The other calendar views with much on them: Thursday July 1, 2027 has eight events at once, of which the day view
  // draws five and "3 more" and the week view one and "7 more", and its week has five all-day events, of which the
  // week view draws two and "N more". The month view of June, which the walk goes on from, shows none of July.
  { screen: "day view of a crowded date", address: "/wall/calendar", sizes: { h1: 36, h2: 24, ".blocks strong": 16, ".blocks .event-timing": 14, ".blocks .more": 16, "nav a": 16 }, async arrive(walk) {
    const database = new DatabaseSync(join(walk.dataDirectory, "household.sqlite3"));
    try {
      const insert = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES (?, ?, ?, ?, ?, '', '', ?)`);
      for (let each = 1; each <= 8; each++) {
        insert.run(`5e6f7a8b-000${each}-4f60-8a9b-1c2d3e4f5a6b`, "timed", `2027-07-01T14:0${each}:00.000Z`, "2027-07-01T17:00:00.000Z", `Lesson ${each}`, "America/Chicago");
      }
      // One from 10:00 PM to 1:00 AM, so that each of two dates has a part that says it continues.
      insert.run("5e6f7a8b-0009-4f60-8a9b-1c2d3e4f5a6b", "timed", "2027-07-02T03:00:00.000Z", "2027-07-02T06:00:00.000Z", "Fireworks", "America/Chicago");
      for (let each = 1; each <= 5; each++) {
        insert.run(`6f7a8b9c-000${each}-4f60-8a9b-1c2d3e4f5a6b`, "all-day", "2027-07-01", each === 1 ? "2027-07-03" : "2027-07-02", `Visit ${each}`, null);
      }
    } finally {
      database.close();
    }
    walk.wall = await replaceWithNewPage(walk.wall, walk.origin + "/wall/calendar?view=day&date=2027-07-01");
    const { wall } = walk;
    await wall.getByRole("heading", { name: "Thursday, July 1, 2027" }).waitFor();
    await wall.getByRole("link", { name: "3 more from 9:00 AM, Thursday, July 1", exact: true }).waitFor();
    await wall.getByText("Continues into the next day", { exact: true }).waitFor();
    return wall;
  } },
  { screen: "week view with a crowded date", address: "/wall/calendar", sizes: { h1: 36, ".week h2": 24, ".blocks strong": 16, ".lanes strong": 16, ".blocks .event-timing": 14, ".lanes .event-timing": 14, "nav a": 16 }, async arrive({ wall }) {
    await wall.getByRole("link", { name: "Week", exact: true }).click();
    await wall.getByRole("heading", { name: "June 27 – July 3, 2027" }).waitFor();
    await wall.getByRole("link", { name: "7 more from 9:00 AM, Thursday, July 1", exact: true }).waitFor();
    await wall.getByRole("link", { name: "3 more all-day events, Thursday, July 1", exact: true }).waitFor();
    return wall;
  } },
  { screen: "agenda view with a crowded date", address: "/wall/calendar", sizes: { h1: 36, h2: 24, ".events a": 16, ".event-timing": 14, "nav a": 16 }, async arrive({ wall }) {
    await wall.getByRole("link", { name: "Agenda", exact: true }).click();
    await wall.getByRole("heading", { name: "June 27 – July 24, 2027" }).waitFor();
    assert.equal(await wall.getByRole("link", { name: /^Lesson \d,/ }).count(), 8);
    return wall;
  } },

  // One occurrence of a series: its details with the four actions, its form and its cancellation.
  { screen: "occurrence details", address: "/wall/events/view", async arrive({ wall }) {
    await wall.getByRole("link", { name: "Month", exact: true }).click();
    await wall.getByRole("heading", { name: "June 2027" }).waitFor();
    await wall.getByRole("link", { name: "Chess club" }).first().click();
    await wall.getByRole("heading", { name: "Chess club" }).waitFor();
    const actionBoxes = await Promise.all(occurrenceActions(wall).map(target));
    for (const [index, box] of actionBoxes.entries()) {
      for (const other of actionBoxes.slice(index + 1)) {
        const apart = Math.max(other.x - (box.x + box.width), box.x - (other.x + other.width), other.y - (box.y + box.height), box.y - (other.y + other.height));
        assert.ok(apart >= 8, "Expected visible spacing between the actions of an occurrence");
      }
    }
    return wall;
  } },
  { screen: "occurrence form", address: "/wall/events/edit", async arrive({ wall }) {
    await occurrenceActions(wall)[0].click();
    await wall.getByRole("heading", { name: "Edit this occurrence" }).waitFor();
    // The occurrence form has the profile checkboxes, ticked as its series is.
    assertTouchSized(await target(parent(wall)), await target(teen(wall)));
    assert.deepEqual(await ticked(wall), [false, true]);
    return wall;
  } },
  { screen: "occurrence cancellation", address: "/wall/events/delete", async arrive({ wall }) {
    await cancelToEvent(wall, "Chess club");
    await occurrenceActions(wall)[2].click();
    await wall.getByRole("heading", { name: "Delete this occurrence" }).waitFor();
    return wall;
  } },
  // The entire series: its form, with the recurrence controls and the password field, and its deletion confirmation.
  { screen: "series form", address: "/wall/events/edit", async arrive({ wall }) {
    await cancelToEvent(wall, "Chess club");
    await occurrenceActions(wall)[1].click();
    await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
    // The series form has the profile checkboxes too, ticked as the series is.
    assertTouchSized(await target(parent(wall)), await target(teen(wall)));
    assert.deepEqual(await ticked(wall), [false, true]);
    return wall;
  } },
  // The series form posted with a changed title and a wrong password, which the browser sends itself: the page it is
  // answered with refuses the password, and the password field has focus.
  { screen: "series form with a refused password", address: "/wall/events/edit", fieldInError: "password", async arrive({ wall }) {
    await wall.getByLabel("Title").fill("Chess club night");
    await wall.getByLabel("Administrator password").fill("not the administrator password");
    await wall.getByRole("button", { name: "Save series" }).click();
    await wall.getByText("The administrator password is incorrect. Nothing was changed.").waitFor();
    return wall;
  } },
  { screen: "series form for a weekly series that ends on a date", address: "/wall/events/edit", async arrive({ wall }) {
    await repeats(wall).selectOption({ label: "Weekly" });
    await wall.getByRole("checkbox", { name: "Monday" }).waitFor();
    await ends(wall).selectOption({ label: "On a date" });
    await wall.getByLabel("End date", { exact: true }).waitFor();
    return wall;
  } },
  { screen: "series deletion confirmation", address: "/wall/events/delete", async arrive({ wall }) {
    await cancelToEvent(wall, "Chess club");
    await occurrenceActions(wall)[3].click();
    await wall.getByRole("heading", { name: "Delete entire series" }).waitFor();
    return wall;
  } },
  // The review of the recurrence exceptions a series edit leaves unmatched: this occurrence is cancelled, and the
  // series is then drafted as an event that does not repeat. The review asks for the password, so none is needed here.
  { screen: "series review", address: "/wall/events/edit", async arrive({ wall }) {
    await cancelToEvent(wall, "Chess club");
    await occurrenceActions(wall)[2].click();
    await wall.getByRole("button", { name: "Delete occurrence" }).click();
    await wall.getByText("Occurrence cancelled.", { exact: true }).waitFor();
    await wall.getByRole("link", { name: "Chess club" }).click();
    await occurrenceActions(wall)[1].click();
    await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
    await repeats(wall).selectOption({ label: "Does not repeat" });
    await wall.getByLabel("Administrator password").fill("not checked before the review");
    await wall.getByRole("button", { name: "Save series" }).click();
    await wall.getByRole("heading", { name: "Review occurrences this edit removes" }).waitFor();
    return wall;
  } },
  { screen: "series form after the review's Cancel", address: "/wall/events/edit", async arrive({ wall }) {
    await wall.getByRole("button", { name: "Cancel", exact: true }).click();
    await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
    assert.equal(await repeats(wall).inputValue(), "none");
    return wall;
  } },

  // A page about an event that is not there, as when another wall display deleted it.
  { screen: "event no longer available", address: "/wall/events/view", async arrive(walk) {
    walk.wall = await replaceWithNewPage(walk.wall, walk.origin + "/wall/events/view?event=no-such-event&month=2027-06");
    await walk.wall.getByRole("heading", { name: "Event no longer available" }).waitFor();
    return walk.wall;
  } },
  // Lists, from the navigation bar: the index with no list, the list's page with an item, then with unchecked and
  // checked ones, the confirmation that removes the checked items, the forms that rename the list and edit an item,
  // each as opened, with a draft refused as the script sends it and with one refused as the browser posts it, the
  // confirmation that deletes the list, as opened and with a refused
  // password, and the index with the list.
  { screen: "lists index without lists", address: "/wall/lists", async arrive({ wall }) {
    await wall.getByRole("link", { name: "Return to calendar" }).press("Enter");
    await wall.getByRole("heading", { name: "June 2027" }).waitFor();
    await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Lists" }).click();
    await wall.getByText("The household has no lists yet.").waitFor();
    return wall;
  } },
  { screen: "list page", address: "/wall/lists/view", async arrive({ wall }) {
    await wall.getByLabel("List name").fill("Groceries");
    await wall.getByRole("button", { name: "Create list" }).click();
    await wall.getByRole("heading", { name: "Groceries" }).waitFor();
    await listItemField(wall).fill("Milk");
    await wall.getByRole("button", { name: "Add item" }).click();
    await wall.getByRole("listitem").filter({ hasText: "Milk" }).waitFor();
    assert.equal(await listItemField(wall).inputValue(), "");
    return wall;
  } },
  // A second item checked off, so that the page holds a check-off control and an uncheck control at once, and a third
  // unchecked one, so that it holds move controls too.
  { screen: "list page with a checked item", address: "/wall/lists/view", async arrive({ wall }) {
    for (const text of ["Bread", "Tea"]) {
      await listItemField(wall).fill(text);
      await wall.getByRole("button", { name: "Add item" }).click();
      await wall.getByRole("button", { name: `Check off ${text}` }).waitFor();
    }
    await wall.getByRole("button", { name: "Check off Bread" }).click();
    await wall.getByRole("heading", { name: "Checked items", exact: true }).waitFor();
    await wall.getByRole("button", { name: "Uncheck Bread" }).waitFor();
    await wall.getByRole("button", { name: "Move up Tea" }).waitFor();
    return wall;
  } },
  // An item refused, with the alert above the item field; and a move up, a move down and a removal sent from the page
  // as it was drawn after another wall display changed the list, answered with the list as it is now and an alert
  // that says so. Then the refusals of each of the list's controls in the page shell.
  { screen: "list page with a refused item", address: "/wall/lists/items", fieldInError: listFormFields.text, async arrive({ wall }) {
    await listItemField(wall).fill("x".repeat(itemTextLength.max + 1));
    await wall.getByRole("button", { name: "Add item" }).click();
    await wall.getByRole("alert").filter({ hasText: `Enter an item of ${itemTextLength.min} to ${itemTextLength.max} characters.` }).waitFor();
    return wall;
  } },
  { screen: "list page changed by another wall display, from a move up", address: "/wall/lists/items/move-up", async arrive(walk) {
    const { wall } = walk;
    await changedByAnotherWallDisplay(walk, "Move up Tea");
    await wall.getByRole("button", { name: "Move up Tea", exact: true }).click();
    await wall.getByRole("alert").filter({ hasText: listChangedMessage }).waitFor();
    assert.deepEqual(await uncheckedShown(wall), ["Tea", "Milk"]);
    return wall;
  } },
  { screen: "list page changed by another wall display, from a move down", address: "/wall/lists/items/move-down", async arrive(walk) {
    const { wall } = walk;
    await changedByAnotherWallDisplay(walk, "Move down Tea");
    await wall.getByRole("button", { name: "Move down Tea", exact: true }).click();
    await wall.getByRole("alert").filter({ hasText: listChangedMessage }).waitFor();
    assert.deepEqual(await uncheckedShown(wall), ["Milk", "Tea"]);
    return wall;
  } },
  { screen: "list page changed by another wall display, from a removal", address: "/wall/lists/items/remove", async arrive(walk) {
    const { wall } = walk;
    await changedByAnotherWallDisplay(walk, "Move up Tea");
    await wall.getByRole("button", { name: "Remove Milk", exact: true }).click();
    await wall.getByRole("alert").filter({ hasText: listChangedMessage }).waitFor();
    assert.deepEqual(await uncheckedShown(wall), ["Tea", "Milk"]);
    return wall;
  } },
  ...listRefusalEntries,
  { screen: "remove checked items confirmation", address: "/wall/lists/remove-checked", async arrive({ wall }) {
    await returnToGroceries(wall);
    await wall.getByRole("link", { name: "Remove checked items" }).click();
    await wall.getByRole("heading", { name: "Remove checked items" }).waitFor();
    return wall;
  } },
  { screen: "rename list form", address: "/wall/lists/rename", async arrive({ wall }) {
    await cancelTo(wall, "Groceries");
    await wall.getByRole("link", { name: "Rename list" }).click();
    await wall.getByRole("heading", { name: "Rename list" }).waitFor();
    return wall;
  } },
  { screen: "rename list form with a refused name, sent by the script", address: "/wall/lists/rename", fieldInError: listFormFields.name, async arrive({ wall }) {
    await wall.getByLabel("List name").fill("n".repeat(listNameLength.max + 1));
    await refusedAsTheScriptSendsIt(wall.getByRole("button", { name: "Save name" }));
    await wall.getByRole("alert").filter({ hasText: `Enter a list name of ${listNameLength.min} to ${listNameLength.max} characters.` }).waitFor();
    return wall;
  } },
  { screen: "rename list form with a refused name", address: "/wall/lists/rename", fieldInError: listFormFields.name, async arrive({ wall }) {
    await wall.getByLabel("List name").fill("n".repeat(listNameLength.max + 1));
    await postedByTheBrowser(wall.getByRole("button", { name: "Save name" }));
    await wall.getByRole("alert").filter({ hasText: `Enter a list name of ${listNameLength.min} to ${listNameLength.max} characters.` }).waitFor();
    return wall;
  } },
  { screen: "item form", address: "/wall/lists/items/edit", async arrive({ wall }) {
    await cancelTo(wall, "Groceries");
    await wall.getByRole("link", { name: "Edit Milk" }).click();
    await wall.getByRole("heading", { name: "Edit item" }).waitFor();
    return wall;
  } },
  { screen: "item form with a refused text, sent by the script", address: "/wall/lists/items/edit", fieldInError: listFormFields.text, async arrive({ wall }) {
    await wall.getByLabel("Item").fill("x".repeat(itemTextLength.max + 1));
    await refusedAsTheScriptSendsIt(wall.getByRole("button", { name: "Save item" }));
    await wall.getByRole("alert").filter({ hasText: `Enter an item of ${itemTextLength.min} to ${itemTextLength.max} characters.` }).waitFor();
    return wall;
  } },
  { screen: "item form with a refused text", address: "/wall/lists/items/edit", fieldInError: listFormFields.text, async arrive({ wall }) {
    await wall.getByLabel("Item").fill("x".repeat(itemTextLength.max + 1));
    await postedByTheBrowser(wall.getByRole("button", { name: "Save item" }));
    await wall.getByRole("alert").filter({ hasText: `Enter an item of ${itemTextLength.min} to ${itemTextLength.max} characters.` }).waitFor();
    return wall;
  } },
  { screen: "list deletion confirmation", address: "/wall/lists/delete", async arrive({ wall }) {
    await cancelTo(wall, "Groceries");
    await wall.getByRole("link", { name: "Delete list" }).click();
    await wall.getByRole("heading", { name: "Delete list" }).waitFor();
    return wall;
  } },
  // Posted with a wrong password, which the browser sends itself: the page it is answered with refuses the password,
  // and the password field has focus.
  { screen: "list deletion confirmation with a refused password", address: "/wall/lists/delete", fieldInError: "password", async arrive({ wall }) {
    await wall.getByLabel("Administrator password").fill("not the administrator password");
    await wall.getByRole("button", { name: "Delete list" }).click();
    await wall.getByText("The administrator password is incorrect. Nothing was deleted.").waitFor();
    return wall;
  } },
  { screen: "lists index", address: "/wall/lists", async arrive({ wall }) {
    await cancelTo(wall, "Groceries");
    await wall.getByRole("button", { name: "Uncheck Bread" }).waitFor();
    await wall.getByRole("link", { name: "All lists" }).click();
    await wall.getByRole("link", { name: "Groceries 2 unchecked items" }).waitFor();
    return wall;
  } },
  // The meals widget (#180): the administrator places one in the left region, and the calendar page says that nothing
  // is planned today and leads to the meal plan; its other state is below, once a meal is planned. The month has six
  // weeks, which are so low between two regions that the date with two events has room for one of them at the most: its
  // "+N more" is measured there, with forced colours too (forcedColoursFindings).
  { screen: "month view with a meals widget and nothing planned", address: "/wall/calendar", async arrive({ admin, wall, origin, dataDirectory }) {
    await admin.goto(origin + "/admin/layout");
    await admin.getByRole("button", { name: "Turn on the left region" }).click();
    await admin.getByLabel("Widget to add to the left region").selectOption({ label: "Meals today" });
    await admin.getByRole("button", { name: "Add widget to the left region" }).click();
    await admin.getByRole("button", { name: "Remove Meals today from the left region" }).waitFor();
    await admin.getByRole("button", { name: "Save wall layout" }).click();
    await admin.getByText("Wall layout saved.", { exact: false }).waitFor();
    // The pointer is where it last pressed: moved off, so that no widget of the calendar page fades under it as it is read.
    await wall.mouse.move(0, 0);
    withDatabase(dataDirectory, (database) => database.exec(`
      INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES ('7a8b9c0d-0003-4f60-8a9b-1c2d3e4f5a6b', 'timed', '2026-08-12T15:00:00.000Z', '2026-08-12T16:00:00.000Z', 'Swimming', '', '', 'America/Chicago'),
          ('7a8b9c0d-0004-4f60-8a9b-1c2d3e4f5a6b', 'timed', '2026-08-12T17:00:00.000Z', '2026-08-12T18:00:00.000Z', 'Optician', '', '', 'America/Chicago');
    `));
    await wall.goto(origin + lowWeeksMonth);
    await wall.getByText("Nothing planned today.").waitFor();
    await wall.locator(`.calendar:is([${monthRoomAttribute}="close"], [${monthRoomAttribute}="numbers"])`).waitFor();
    assertTouchSized(await target(wall.getByRole("link", { name: "Meals today, open the meal plan" })), await target(wall.getByRole("link", { name: "Plan a meal" })),
      await target(wall.getByRole("link", { name: /^\+\d more: \d events?, Wednesday, August 12$/ })));
    return wall;
  } },
  // Meals, from the navigation bar: the week's plan, a slot's form, and the plan with the slot's meal entry.
  { screen: "meal plan", address: "/wall/meals", async arrive({ wall }) {
    await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Meals" }).click();
    await wall.getByRole("heading", { name: /^Meals, /, level: 1 }).waitFor();
    const slots = mealSlots(wall);
    assert.equal(await slots.count(), 28);
    // The three controls that move through the weeks are shown, so the walk measures and names them.
    const weekSteps = wall.getByRole("navigation", { name: "Meal plan navigation" }).getByRole("link");
    assert.deepEqual(await weekSteps.allTextContents(), ["Previous week", "This week", "Next week"]);
    for (const weekStep of await weekSteps.all()) assert.ok(await weekStep.isVisible(), await weekStep.textContent() ?? "");
    // Each slot is named by its date and its slot name.
    const firstDate = await wall.locator(".meal-day h2").first().textContent() ?? "";
    assert.match(await labelledName(slots.first()), new RegExp(`^${firstDate.trim()} Breakfast Empty$`));
    return wall;
  } },
  { screen: "meal slot form", address: "/wall/meals/slot", async arrive({ wall, origin, dataDirectory }) {
    withDatabase(dataDirectory, (database) => database.exec(`
      INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
        VALUES ('7a8b9c0d-0002-4f60-8a9b-1c2d3e4f5a6b', 'timed', '2026-09-09T17:00:00.000Z', '2026-09-09T19:00:00.000Z', 'Family walk', '', '', 'America/Chicago');
      INSERT INTO native_calendar_event_profiles (event_id, profile_id) SELECT '7a8b9c0d-0002-4f60-8a9b-1c2d3e4f5a6b', id FROM household_profiles;
    `));
    await wall.goto(origin + plannedWeek);
    await wall.getByRole("heading", { name: /^Meals, September 6/, level: 1 }).waitFor();
    await mealSlots(wall).nth(2).click();
    await wall.getByLabel("Meal entry").fill("Tacos");
    return wall;
  } },
  { screen: "meal slot form with a refused entry, sent by the script", address: "/wall/meals/slot", fieldInError: mealFormFields.entry, async arrive({ wall }) {
    await wall.getByLabel("Meal entry").fill("n".repeat(largestEntryLength + 1));
    await refusedAsTheScriptSendsIt(wall.getByRole("button", { name: "Save meal" }));
    await wall.getByRole("alert").filter({ hasText: `Enter a meal entry of up to ${largestEntryLength} characters.` }).waitFor();
    return wall;
  } },
  { screen: "meal plan with a meal entry", address: "/wall/meals", async arrive({ wall }) {
    await wall.getByLabel("Meal entry").fill("Tacos");
    await wall.getByRole("button", { name: "Save meal" }).click();
    await wall.getByRole("link", { name: /Dinner Tacos$/ }).waitFor();
    return wall;
  } },
  // The meal overlay shown from the month view's toolbar, on the month of the meal entry just saved: the control says
  // what it will do now, and the meal follows its date's events as a link to its slot's form (#177).
  { screen: "month view with meals shown", address: "/wall/calendar", async arrive({ wall, origin }) {
    await wall.goto(origin + plannedMonth);
    const toolbar = wall.getByRole("navigation", { name: "Calendar navigation" });
    const show = toolbar.getByRole("button", { name: "Meals on the calendar", exact: true, pressed: false });
    assertTouchSized(await target(show));
    await show.click();
    const hide = toolbar.getByRole("button", { name: "Meals on the calendar", exact: true, pressed: true });
    await hide.waitFor();
    const meal = wall.getByRole("list", { name: "Meals" }).getByRole("link", { name: /^Dinner, Tacos, / });
    await meal.waitFor();
    assert.equal(await wall.locator(".events").getByText("Tacos").count(), 0);
    assertTouchSized(await target(hide), await target(meal));
    return wall;
  } },
  // The same meal in the day, week and agenda views, with the same control, pressed (#179). The week is opened with the
  // widgets hidden: between the two regions now on, its columns would show the short dates of the record's F12.
  ...(["day", "week", "agenda"] as const).map((view): Entry => ({
    screen: `${view} view with meals shown`, address: "/wall/calendar",
    sizes: { h1: 36, [view === "week" ? ".week h2" : "h2"]: 24, "nav a": 16, ".meals a": 16, ".meal-slot-name": 14 },
    async arrive({ wall, origin, dataDirectory }) {
      const link = wall.getByRole("list", { name: "Meals" }).getByRole("link", { name: /^Dinner, Tacos, / });
      const date = new URL(await link.getAttribute("href") ?? "", origin).searchParams.get("meal-date");
      if (view === "week") withDatabase(dataDirectory, (database) => database.exec(`
        INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
          VALUES ('7a8b9c0d-0005-4f60-8a9b-1c2d3e4f5a6b', 'timed', '2026-09-06T17:00:00.000Z', '2026-09-06T19:00:00.000Z', 'Bike ride', '', '', 'America/Chicago');
        INSERT INTO native_calendar_event_profiles (event_id, profile_id) SELECT '7a8b9c0d-0005-4f60-8a9b-1c2d3e4f5a6b', id FROM household_profiles;
      `));
      await wall.goto(`${origin}/wall/calendar?view=${view}&date=${date}`);
      if (view !== "day") {
        const [press, then] = view === "week" ? ["Hide widgets", "Show widgets"] : ["Show widgets", "Hide widgets"];
        await wall.getByRole("button", { name: press }).click();
        await wall.getByRole("button", { name: then }).waitFor();
      }
      await link.waitFor();
      if (view !== "day") await wall.getByRole("link", { name: /^Bike ride/ }).first().waitFor();
      const hide = wall.getByRole("navigation", { name: "Calendar navigation" }).getByRole("button", { name: "Meals on the calendar", exact: true, pressed: true });
      assertTouchSized(await target(hide), await target(link));
      return wall;
    },
  })),
  // The meals widget once one of today's slots is filled: pressed where its meal entry is, it opens the meal plan.
  { screen: "month view with a meals widget", address: "/wall/calendar", async arrive({ wall, origin }) {
    await wall.goto(origin + "/wall/meals");
    await wall.locator(".meal-day.today .meal-slots a").first().click();
    await wall.getByLabel("Meal entry").fill("Pancakes");
    await wall.getByRole("button", { name: "Save meal" }).click();
    await wall.getByRole("link", { name: /Breakfast Pancakes$/ }).waitFor();
    await wall.goto(origin + plannedMonth);
    const entry = wall.getByRole("region", { name: "Meals today" }).getByText("Pancakes", { exact: true });
    const shown = await entry.boundingBox();
    assert.ok(shown);
    await wall.mouse.click(shown.x + shown.width / 2, shown.y + shown.height / 2);
    await wall.getByRole("heading", { name: /^Meals, /, level: 1 }).waitFor();
    await wall.mouse.move(0, 0);
    await wall.goto(origin + plannedMonth);
    await entry.waitFor();
    assertTouchSized(await target(wall.getByRole("link", { name: "Meals today, open the meal plan" })));
    return wall;
  } },
  // The lists widget (#174): the administrator places one for Groceries and one for a new list, Packing, in the left
  // region after the meals widget, and the calendar page shows Groceries' unchecked items, each with its check-off control, and that Packing
  // has no items; then Packing is deleted, and its widget says so and offers the layout.
  { screen: "month view with lists widgets", address: "/wall/calendar", async arrive(walk) {
    const { admin, origin } = walk;
    await walk.wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Lists" }).click();
    await walk.wall.getByRole("heading", { name: "Lists" }).waitFor();
    await walk.wall.getByLabel("List name").fill("Packing");
    await walk.wall.getByRole("button", { name: "Create list" }).click();
    await walk.wall.getByRole("heading", { name: "Packing" }).waitFor();
    await admin.goto(origin + "/admin/layout");
    // The left region is on already, with the meals widget in it.
    for (const list of ["Groceries", "Packing"]) {
      await admin.getByLabel("Widget to add to the left region").selectOption({ label: `Shared list: ${list}` });
      await admin.getByRole("button", { name: "Add widget to the left region" }).click();
      await admin.getByRole("button", { name: `Remove Shared list: ${list} from the left region` }).waitFor();
    }
    // The left region of the reference frame holds 8 units: the meals widget and Groceries take 3 each, and Packing,
    // which has no items to show, is set small to take the other 2.
    const packing = "Shared list: Packing in the left region";
    await admin.getByLabel(`Size of ${packing}`).selectOption("small");
    await admin.getByRole("button", { name: `Set size and options of ${packing}` }).click();
    await admin.getByText("8 of 8 units used").waitFor();
    await admin.getByRole("button", { name: "Save wall layout" }).click();
    await admin.getByText("Wall layout saved.", { exact: false }).waitFor();
    walk.wall = await replaceWithNewPage(walk.wall, origin + "/wall/calendar?month=2027-06");
    const { wall } = walk;
    await wall.getByRole("button", { name: "Check off Milk in Groceries" }).waitFor();
    await wall.getByRole("button", { name: "Check off Tea in Groceries" }).waitFor();
    await wall.getByText("This list has no items.").waitFor();
    return wall;
  } },
  { screen: "month view with a lists widget whose list was deleted", address: "/wall/calendar", async arrive({ wall }) {
    await wall.getByRole("link", { name: "Shared list: Packing, open the list" }).click();
    await wall.getByRole("heading", { name: "Packing" }).waitFor();
    await wall.getByRole("link", { name: "Delete list" }).click();
    await wall.getByLabel("Administrator password").fill(testAdministratorPassword);
    await wall.getByRole("button", { name: "Delete list" }).click();
    await wall.getByRole("heading", { name: "Lists" }).waitFor();
    await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Calendar" }).click();
    await wall.getByText("The list this widget showed was deleted.").waitFor();
    await wall.getByRole("link", { name: "Choose a list" }).waitFor();
    return wall;
  } },
  // Chores: the wall's page with no chores; administration's chores page, refusing a weekly chore with no weekday,
  // then with a daily chore, its edit form, as opened and refusing the same, and its archive confirmation, left by
  // Cancel; then the wall's page with the chore's occurrence open and completed, and with overdue occurrences.
  { screen: "chores page without chores", address: "/wall/chores", async arrive({ wall }) {
    await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Chores" }).click();
    await wall.getByText("There are no chores today.").waitFor();
    return wall;
  } },
  { screen: "administrator chores page", address: "/admin/chores", async arrive({ admin, origin }) {
    await admin.goto(origin + "/admin/chores");
    await admin.getByRole("heading", { name: "Chores", exact: true, level: 1 }).waitFor();
    return admin;
  } },
  { screen: "administrator chores page with an error", address: "/admin/chores", fieldInError: "weekdays", async arrive({ admin }) {
    await admin.getByLabel("Title").fill("Feed the cat");
    await admin.getByRole("combobox", { name: "Schedule" }).selectOption("weekly");
    await admin.getByRole("button", { name: "Add chore" }).click();
    await admin.getByRole("alert").waitFor();
    return admin;
  } },
  { screen: "administrator chores page with a chore", address: "/admin/chores", async arrive({ admin }) {
    await admin.getByRole("combobox", { name: "Schedule" }).selectOption("daily");
    await admin.getByRole("button", { name: "Add chore" }).click();
    await admin.locator(".chore-schedule").filter({ hasText: /^Every day$/ }).waitFor();
    return admin;
  } },
  { screen: "chore edit form", address: "/admin/chores/edit", async arrive({ admin }) {
    await admin.getByRole("link", { name: "Edit Feed the cat" }).click();
    await admin.getByRole("heading", { name: "Edit Feed the cat" }).waitFor();
    return admin;
  } },
  { screen: "chore edit form with an error", address: "/admin/chores/edit", fieldInError: "weekdays", async arrive({ admin }) {
    await admin.getByRole("combobox", { name: "Schedule" }).selectOption("weekly");
    await admin.getByRole("button", { name: "Save chore" }).click();
    await admin.getByRole("alert").waitFor();
    return admin;
  } },
  { screen: "chore archive confirmation", address: "/admin/chores/archive", async arrive({ admin }) {
    await admin.getByRole("link", { name: "Cancel" }).click();
    await admin.getByRole("heading", { name: "Chores", exact: true, level: 1 }).waitFor();
    await admin.getByRole("link", { name: "Archive Feed the cat" }).click();
    await admin.getByRole("heading", { name: "Archive Feed the cat?" }).waitFor();
    return admin;
  } },
  { screen: "chores page with an open occurrence", address: "/wall/chores", async arrive({ admin, wall }) {
    await admin.getByRole("link", { name: "Cancel" }).click();
    await admin.getByRole("heading", { name: "Chores", exact: true, level: 1 }).waitFor();
    await wall.reload();
    await wall.getByRole("button", { name: "Complete Feed the cat, Household" }).waitFor();
    return wall;
  } },
  { screen: "chores page with a completed occurrence", address: "/wall/chores", async arrive({ wall }) {
    await wall.getByRole("button", { name: "Complete Feed the cat, Household" }).click();
    await wall.getByRole("button", { name: "Undo Feed the cat, Household" }).waitFor();
    await wall.getByText(/^Completed at /).waitFor();
    return wall;
  } },
  // A chore scheduled every day from two household dates ago, which nobody read since, so that its two earlier
  // occurrences are overdue; then one of them completed.
  { screen: "chores page with overdue occurrences", address: "/wall/chores", async arrive({ wall, dataDirectory, now }) {
    const today = calendarDateFormat("America/Chicago").format(now());
    withDatabase(dataDirectory, (database) => database.prepare(`
      INSERT INTO chore_definitions (id, title, notes, schedule, first_date, weekdays, caught_up_to, revision)
      VALUES ('b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e', 'Water the plants', '', 'daily', ?, '', NULL, 'c2d3e4f5-a6b7-4c8d-9e0f-1a2b3c4d5e6f')
    `).run(dateOf(dayOf(today) - 2)));
    await wall.reload();
    await wall.getByRole("heading", { name: "Overdue" }).waitFor();
    assert.equal(await wall.locator("p.chore-state").filter({ hasText: /^Overdue$/ }).count(), 2);
    return wall;
  } },
  { screen: "chores page with a completed overdue occurrence", address: "/wall/chores", async arrive({ wall }) {
    await wall.getByRole("button", { name: "Complete Water the plants, Household, due " }).first().click();
    await wall.getByRole("button", { name: /^Undo Water the plants, Household, due / }).waitFor();
    return wall;
  } },
  // Administration's overdue chores, with the other overdue occurrence, then with it skipped; the wall's page, where
  // it is shown skipped with no control; and chore history, where its skip can be undone.
  { screen: "overdue chores", address: "/admin/chores/overdue", async arrive({ admin, origin }) {
    await admin.goto(origin + "/admin/chores/overdue");
    await admin.getByRole("heading", { name: "Overdue chores", exact: true, level: 1 }).waitFor();
    await admin.getByRole("button", { name: /^Skip Water the plants, Household, due / }).waitFor();
    return admin;
  } },
  { screen: "overdue chores with none", address: "/admin/chores/overdue", async arrive({ admin }) {
    await admin.getByRole("button", { name: /^Skip Water the plants, Household, due / }).click();
    await admin.getByText("No chore occurrence is overdue.").waitFor();
    return admin;
  } },
  { screen: "chores page with a skipped occurrence", address: "/wall/chores", async arrive({ wall }) {
    await wall.reload();
    await wall.locator("p.chore-state").filter({ hasText: /^Skipped$/ }).waitFor();
    // Today's Complete and the completed overdue occurrence's Undo, and none for the skipped one.
    assert.equal(await wall.getByRole("button", { name: /Water the plants/ }).count(), 2);
    return wall;
  } },
  { screen: "chore history", address: "/admin/chores/history", async arrive({ admin, now }) {
    await admin.getByRole("link", { name: "Chore history" }).click();
    await admin.getByRole("heading", { name: "Chore history", exact: true, level: 1 }).waitFor();
    // History opens on today's month. The skipped occurrence was due yesterday.
    const due = dateOf(dayOf(calendarDateFormat("America/Chicago").format(now())) - 1);
    const dueInWords = new Date(due).toLocaleDateString("en-US", { dateStyle: "full", timeZone: "UTC" });
    await admin.getByRole("button", { name: `Undo skip of Water the plants, Household, due ${dueInWords}`, exact: true }).waitFor();
    return admin;
  } },
  // A chore assigned to Teen, so that the wall's page groups its occurrences by assignee, under a heading for Teen
  // before the household's; then the page filtered to Teen by its profile filter, which says so and offers Show
  // everyone.
  { screen: "chores page grouped by assignee", address: "/wall/chores", async arrive({ admin, origin, wall }) {
    await admin.goto(origin + "/admin/chores");
    await admin.getByLabel("Title").fill("Make the bed");
    await admin.getByRole("combobox", { name: "Assigned to" }).selectOption({ label: "Teen" });
    await admin.getByRole("button", { name: "Add chore" }).click();
    await admin.locator(".chore-assignment").filter({ hasText: /^Teen$/ }).waitFor();
    await wall.reload();
    await wall.getByRole("heading", { name: "Teen", exact: true, level: 3 }).waitFor();
    await wall.getByRole("button", { name: "Complete Make the bed, Teen" }).waitFor();
    return wall;
  } },
  { screen: "chores page filtered to a profile", address: "/wall/chores", async arrive({ wall }) {
    await wall.getByRole("link", { name: "Show the chores of Teen" }).click();
    await wall.getByText("Showing the chores of Teen.").waitFor();
    await wall.getByRole("link", { name: "Show everyone" }).waitFor();
    assert.equal(await wall.getByRole("button", { name: /Water the plants/ }).count(), 0);
    return wall;
  } },
  // The chores widget (#165) in each of its sizes: the right region, as narrow as it can be, holds one for everyone,
  // large, and one for Teen, medium, in place of its own widgets, and the left region one for the shared chores, small,
  // in place of the lists widget whose list was deleted. Three overdue occurrences of a profile deleted since, whose name
  // is as long as a name can be, fill every row of everyone's, which is looked at in its medium size first.
  { screen: "month view with chores widgets", address: "/wall/calendar", async arrive(walk) {
    const { admin, origin, dataDirectory } = walk;
    withDatabase(dataDirectory, (database) => {
      const define = database.prepare(`
        INSERT INTO chore_definitions (id, title, notes, schedule, first_date, weekdays, caught_up_to, deleted_profile_name, profile_id, revision)
        VALUES (?, ?, '', 'once', ?, '', ?, ?, (SELECT id FROM household_profiles WHERE name = ?), ?)`);
      const occur = database.prepare(`
        INSERT INTO chore_occurrences (definition_id, due_date, deleted_profile_name, profile_id)
        SELECT id, first_date, deleted_profile_name, profile_id FROM chore_definitions WHERE id = ?`);
      for (const [index, [date, title, deleted, profile]] of [
        ["2026-09-16", "Take the recycling out to the kerb", "Abcdefghi Klmnopqrs Uvwx", null],
        ["2026-09-23", "Sweep the porch", "Abcdefghi Klmnopqrs Uvwx", null],
        ["2026-09-30", "Clean the fridge", "Abcdefghi Klmnopqrs Uvwx", null],
        ["2026-10-28", "Return the library books", null, "Teen"],
      ].entries()) {
        const id = `d1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5${index}`;
        define.run(id, title, date, date, deleted, profile, id);
        occur.run(id);
      }
    });
    await admin.goto(origin + "/admin/layout");
    for (const [widget, region] of [["Clock", "right"], ["Up next", "right"], ["Today", "right"], ["Shared list: Deleted list", "left"]]) {
      await admin.getByRole("button", { name: `Remove ${widget} from the ${region} region` }).click();
      await admin.getByRole("button", { name: `Remove ${widget} from the ${region} region` }).waitFor({ state: "detached" });
    }
    await admin.getByRole("combobox", { name: "Size of the right region", exact: true }).selectOption("narrow");
    const setSize = async (whose: string, region: string, size: string) => {
      const name = `Chores: ${whose} in the ${region} region`;
      await admin.getByLabel(`Size of ${name}`).selectOption(size);
      await admin.getByRole("button", { name: `Set size and options of ${name}` }).click();
      await admin.getByLabel(`Size of ${name}`).and(admin.locator(`select:has(option[value="${size}"][selected])`)).waitFor();
    };
    const save = async () => {
      await admin.getByRole("button", { name: "Save wall layout" }).click();
      await admin.getByText("Wall layout saved.", { exact: false }).waitFor();
      walk.wall = await replaceWithNewPage(walk.wall, origin + plannedMonth);
      return walk.wall;
    };
    // A widget is added at its medium size.
    for (const [whose, region] of [["Everyone", "right"], ["Teen", "right"], ["Shared chores", "left"]]) {
      await admin.getByLabel(`Widget to add to the ${region} region`).selectOption({ label: `Chores: ${whose}` });
      await admin.getByRole("button", { name: `Add widget to the ${region} region` }).click();
      await admin.getByRole("button", { name: `Remove Chores: ${whose} from the ${region} region` }).waitFor();
    }
    await setSize("Shared chores", "left", "small");
    await assertChoresShownWhole(await save(), "medium");
    await admin.goto(origin + "/admin/layout");
    await setSize("Everyone", "right", "large");
    const wall = await save();
    await assertChoresShownWhole(wall, "large");
    const everyone = wall.getByRole("region", { name: "Chores: Everyone" });
    await everyone.getByRole("button", { name: "Complete Clean the fridge, Abcdefghi Klmnopqrs Uvwx, due Wednesday, September 30, 2026" }).waitFor();
    await wall.getByRole("region", { name: "Chores: Teen" }).getByRole("button", { name: /^Complete Return the library books, Teen, due / }).waitFor();
    await wall.getByRole("region", { name: "Chores: Shared chores" }).getByText("Today: 1 of 2 completed", { exact: true }).waitFor();
    return wall;
  } },
  // A list's page when the wall display loses the server with an item typed: the item stays in its field, the list is
  // replaced by the words "Unavailable while disconnected", and Add item is disabled (#173).
  { screen: "list page while disconnected", address: "/wall/lists/view", async arrive({ wall, display }) {
    await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Calendar" }).click();
    await wall.getByRole("link", { name: "Shared list: Groceries, open the list" }).click();
    await wall.getByRole("heading", { name: "Groceries" }).waitFor();
    await listItemField(wall).fill("Oat milk, 2 litres");
    await display.setOffline(true);
    await wall.getByText("Unavailable while disconnected", { exact: true }).first().waitFor({ timeout: 25_000 });
    assert.equal(await listItemField(wall).inputValue(), "Oat milk, 2 litres");
    assert.equal(await wall.getByRole("button", { name: "Add item" }).isDisabled(), true);
    return wall;
  } },
  // A meal slot's form when the wall display loses the server with a changed meal entry typed: the draft stays in its
  // field, Save meal is disabled and the status line says saving is paused (#178).
  { screen: "meal slot form while disconnected", address: "/wall/meals/slot", async arrive({ wall, display, origin }) {
    await display.setOffline(false);
    await wall.goto(origin + plannedWeek);
    await mealSlots(wall).nth(2).click();
    const entry = wall.getByLabel("Meal entry");
    assert.equal(await entry.inputValue(), "Tacos");
    await entry.fill("Tacos and rice");
    await display.setOffline(true);
    await wall.getByRole("status").filter({ hasText: "Server connection lost. Saving is paused." }).waitFor({ timeout: 25_000 });
    assert.equal(await entry.inputValue(), "Tacos and rice");
    assert.equal(await wall.getByRole("button", { name: "Save meal" }).isDisabled(), true);
    return wall;
  } },

  // The About page at the wall display, from the navigation bar of the month view, whose About link is touch sized (#251).
  { screen: "about page at a wall display", address: "/about", async arrive({ wall, display, origin }) {
    await display.setOffline(false);
    await wall.goto(origin + "/wall/calendar?month=2027-06");
    const about = wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "About", exact: true });
    assertTouchSized(await target(about));
    await about.click();
    await wall.getByRole("heading", { name: "About OpenSkyframe" }).waitFor();
    await wall.getByRole("link", { name: "Return to calendar" }).waitFor();
    return wall;
  } },

  // The disconnected calendar page, which carries the stylesheet itself: it is drawn as the live month view is.
  { screen: "disconnected calendar page", address: "/wall/calendar", sizes: { h1: 36, ".event-title": 16, ".event-timing": 14, th: 14, ".day-number": 24, ".retry": 16 },
    async arrive({ wall, display, origin }) {
      await display.setOffline(false);
      await wall.goto(origin + "/wall/calendar?month=2027-06");
      await wall.getByRole("heading", { name: "June 2027" }).waitFor();
      await display.setOffline(true);
      await wall.getByText("Disconnected · Calendar read-only").waitFor({ timeout: 25_000 });
      await wall.getByText("Picnic", { exact: true }).waitFor();
      assert.equal(await wall.getByRole("link", { name: "Picnic" }).count(), 0);
      assert.equal(await notes(wall).isVisible(), false);
      // The meals widget, the lists widget and the chores widget are each their title and "Unavailable while
      // disconnected", and nothing of today's plan, of a list or of a chore is kept (#180, #174, #165).
      const left = wall.getByRole("complementary", { name: "Left region" });
      assert.deepEqual((await left.locator(".widget").allInnerTexts()).map((text) => text.replace(/\s+/g, " ")),
        ["Meals today Unavailable while disconnected", "Shared list Unavailable while disconnected", "Chores Unavailable while disconnected"]);
      const kept = await wall.evaluate(() => Object.values(localStorage).join(" "));
      for (const shown of ["Pancakes", "Groceries", "Milk", "unchecked items", "Check off", "Make the bed", "Clean the fridge", "of 2 completed"]) assert.ok(!kept.includes(shown), `The wall display keeps ${shown}`);
      return wall;
    } },

  // The other calendar views disconnected. Each is the view the wall display last showed live, kept as its snapshot
  // and shown read-only when the connection is lost: the agenda with the picnic's profile labels and its disclosure
  // closed and then open, which the month leaves to the event view (#134), then the crowded day and week of July 1.
  // Each is reached live again once the connection is back.
  { screen: "disconnected agenda view", address: "/wall/calendar", sizes: { h1: 36, h2: 24, ".events summary": 16, ".event-timing": 14, ".retry": 16 },
    async arrive({ wall, display }) {
      await reconnect(wall, display, "June 2027");
      await wall.getByRole("link", { name: "Agenda", exact: true }).click();
      await wall.getByRole("heading", { name: "June 1 – 28, 2027" }).waitFor();
      await disconnect(wall, display);
      await wall.getByText("Picnic", { exact: true }).waitFor();
      assert.equal(await wall.getByRole("link", { name: "Picnic" }).count(), 0);
      assert.equal(await notes(wall).isVisible(), false);
      assert.deepEqual(await profileLabelsShown(wall).first().getByRole("listitem").allInnerTexts(), ["Parent", "Teen"]);
      return wall;
    } },
  { screen: "disconnected agenda view with an event's details open", address: "/wall/calendar", sizes: { ".events summary": 16 }, async arrive({ wall }) {
    await disclosure(wall).press("Enter");
    await notes(wall).waitFor();
    await wall.getByText("Riverside park", { exact: true }).waitFor();
    return wall;
  } },
  { screen: "disconnected day view of a crowded date", address: "/wall/calendar", sizes: { h1: 36, h2: 24, ".blocks strong": 16, ".blocks .event-timing": 14, ".retry": 16 },
    async arrive({ wall, display }) {
      await reconnect(wall, display, "June 1 – 28, 2027");
      await wall.getByRole("link", { name: "Next four weeks", exact: true }).click();
      await wall.getByRole("heading", { name: "June 29 – July 26, 2027" }).waitFor();
      await wall.getByRole("link", { name: "Thursday, July 1, 2027", exact: true }).click();
      await wall.getByRole("heading", { name: "Thursday, July 1, 2027" }).waitFor();
      await disconnect(wall, display);
      await wall.getByText("3 more", { exact: true }).waitFor();
      assert.equal(await wall.getByRole("link", { name: /more/ }).count(), 0);
      return wall;
    } },
  { screen: "disconnected week view with a crowded date", address: "/wall/calendar", sizes: { h1: 36, ".week h2": 24, ".blocks strong": 16, ".lanes strong": 16, ".retry": 16 },
    async arrive({ wall, display }) {
      await reconnect(wall, display, "Thursday, July 1, 2027");
      await wall.getByRole("link", { name: "Week", exact: true }).click();
      await wall.getByRole("heading", { name: "June 27 – July 3, 2027" }).waitFor();
      await disconnect(wall, display);
      await wall.getByText("7 more", { exact: true }).waitFor();
      assert.equal(await wall.getByRole("link", { name: /more/ }).count(), 0);
      return wall;
    } },
  // The disconnected month view for a wall display in reduced-effects mode, which its kept snapshot says: the display
  // has been back with the server since the administrator chose it, and has gone from the week view to June again.
  { screen: "disconnected calendar page in reduced-effects mode", address: "/wall/calendar", reducedEffects: true, async arrive({ admin, wall, display, origin }) {
    await admin.goto(origin + "/admin");
    await setWallAppearance(admin, 1, { effects: "reduced" });
    await reconnect(wall, display, "June 27 – July 3, 2027");
    await wall.goto(origin + "/wall/calendar?month=2027-06");
    await wall.getByRole("link", { name: "Picnic" }).waitFor();
    await display.setOffline(true);
    await wall.getByText("Disconnected · Calendar read-only").waitFor({ timeout: 25_000 });
    await wall.getByText("Picnic", { exact: true }).waitFor();
    return wall;
  } },
  // With its snapshot cleared, as by another of the display's pages: it follows the browser's preference.
  { screen: "disconnected calendar page with its snapshot cleared", address: "/wall/calendar", async arrive({ wall, display }) {
    const other = await display.newPage();
    await other.goto(wall.url());
    await other.getByText("Disconnected · Calendar read-only").waitFor();
    await other.evaluate(() => localStorage.clear());
    await wall.getByRole("heading", { name: "Connection lost" }).waitFor();
    await other.close();
    return wall;
  } },

  // A browser that is not a paired wall display: the administrator's.
  { screen: "display access required", address: "/wall/calendar", async arrive(walk) {
    walk.unpaired = await walk.admin.context().newPage();
    await walk.unpaired.goto(walk.origin + "/wall/calendar");
    await walk.unpaired.getByRole("heading", { name: "Display access required" }).waitFor();
    return walk.unpaired;
  } },
  { screen: "connect", address: "/wall", async arrive({ unpaired, origin }) {
    assert.ok(unpaired);
    await unpaired.goto(origin + "/wall");
    await unpaired.getByLabel("Server URL").fill(origin);
    return unpaired;
  } },
  // An address that is not the server's, refused with the field in error, and then the server's own.
  { screen: "connect with an error", address: "/wall/connect", fieldInError: "serverUrl", async arrive({ unpaired }) {
    assert.ok(unpaired);
    await unpaired.getByLabel("Server URL").fill("https://elsewhere.invalid/");
    await unpaired.getByRole("button", { name: "Connect display" }).click();
    await unpaired.getByRole("alert").waitFor();
    return unpaired;
  } },
  { screen: "pairing code", address: "/wall", async arrive({ unpaired, origin }) {
    assert.ok(unpaired);
    await unpaired.getByLabel("Server URL").fill(origin);
    await unpaired.getByRole("button", { name: "Connect display" }).click();
    await unpaired.getByRole("heading", { name: "Pair this wall display" }).waitFor();
    return unpaired;
  } },
  // The same page in the code's last minute, which the server is told has begun, and the page once the code has expired.
  { screen: "pairing code about to expire", address: "/wall", async arrive({ unpaired, dataDirectory, now }) {
    assert.ok(unpaired);
    pairingCodesLast(dataDirectory, 59_000, now());
    await unpaired.reload();
    await unpaired.getByRole("status").filter({ hasText: /This code expires in less than/ }).waitFor();
    return unpaired;
  } },
  { screen: "pairing code expired", address: "/wall", async arrive({ unpaired, dataDirectory, now }) {
    assert.ok(unpaired);
    pairingCodesLast(dataDirectory, 0, now());
    await unpaired.getByRole("heading", { name: "Pairing code expired" }).waitFor();
    return unpaired;
  } },
  // The connect page again for a wall display that is refused a code, as many as may wait from its address already.
  { screen: "connect refused while too many wall displays wait", address: "/wall/connect", async arrive({ admin, unpaired, origin }) {
    assert.ok(unpaired);
    // Away from the pairing code page first, which would leave by itself once its cookie is gone.
    await unpaired.goto("about:blank");
    await admin.context().clearCookies({ name: "__Host-openskyframe-wall" });
    await unpaired.goto(origin + "/wall");
    await takeEveryWaitingPlace(unpaired, origin);
    await unpaired.getByLabel("Server URL").fill(origin);
    await unpaired.getByRole("button", { name: "Connect display" }).click();
    await unpaired.getByRole("alert").filter({ hasText: "Too many wall displays are waiting to pair." }).waitFor();
    return unpaired;
  } },
];

/**
 * The same page in reduced-effects mode, where every surface is opaque and nothing moves: every control touch sized,
 * text and boundary contrast, a name for every control, Tab reaching every control with its focus outline whole, and
 * the automated audit. The rendering is asked for with the browser's reduced-motion preference, which gives the same
 * declaration as a wall display's stated reduced-effects mode (assertMotionAndReducedEffects shows the two still and
 * opaque on every entry) and which no page can undo, as a live wall page would its stated appearance on its next reply.
 */
async function assertInReducedEffectsMode(page: Page, entry: string, preferences: BrowserPreferences) {
  const screen = `${entry} in reduced-effects mode`;
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await effectsShown(page), [], `${screen}: expected opaque, unblurred surfaces`);
  await assertEveryControlIsTouchSized(page, screen);
  await assertRenderedContrast(page, screen);
  await assertControlsAreNamed(page, screen);
  await assertKeyboardReachesEveryControl(page, screen);
  await assertNoWcagViolations(page, screen);
  await page.emulateMedia({ reducedMotion: preferences.reducedMotion ?? "no-preference" });
}

// The screens of household administration, which the administrator's browser shows. Every other screen is one a wall
// display's browser shows. The walk checks the page of each entry it opens against this as the entry arrives.
const administrationScreens = new Set([
  "claim", "claim with an error", "sign-in", "sign-in with an error", "sign-in after a change without a session",
  "household administration",
  "household administration with a status message", "household administration with an error",
  "household administration with a wall display waiting to pair", "layout editor",
  "layout editor with every region on", "household administration with a wall PIN set",
  "household administration with a wrong current password", "household administration with a new password that is too short",
  "household administration with two new passwords that differ", "household administration with a changed administrator password",
  "household administration in a refusal period",
  "household administration with a saved appearance", "household administration with an error in idle settings",
  "household administration with an error in night hours",
  "household administration with saved idle settings", "save your recovery key", "confirm your recovery key with an error",
  "household administration with backups set up", "check your recovery key with an error", "diagnostics",
  "invalid wall display, from an appearance", "calendar-only mode not changed in administration",
  "invalid wall display, from a revocation",
  "profiles page", "profile edit form", "profile deletion confirmation", "profile deletion confirmation refused by a check",
  "administrator chores page", "administrator chores page with an error", "administrator chores page with a chore",
  "chore edit form", "chore edit form with an error", "chore archive confirmation", "overdue chores",
  "overdue chores with none", "chore history", "invalid move", "profile not found",
  "about page in administration",
]);

/**
 * Waits until the wall script has revealed the form of a wall display's form page. Such a page is served with its form
 * hidden and its heading outside it, so an entry that waits for the heading alone can arrive while every control is
 * still hidden, as on a slow runner: the walk then found no controls on the series deletion confirmation.
 */
async function formRevealed(page: Page) {
  await page.waitForFunction((hidden) => document.querySelector(hidden) === null,
    [wallHooks.eventMutation, wallHooks.storedForm].map((hook) => `form[${hook}][hidden]`).join(", "));
}

/**
 * Opens `entry`, and asserts that it arrived at its address, on the administrator's browser exactly when it is a
 * screen of household administration.
 */
async function arriveOnItsBrowser(entry: Entry, walk: Walk) {
  const page = await entry.arrive(walk);
  await formRevealed(page);
  assert.equal(new URL(page.url()).pathname, entry.address, `Expected ${entry.screen} at its address`);
  const administration = administrationScreens.has(entry.screen);
  assert.equal(page === walk.admin, administration,
    `Expected ${entry.screen} on ${administration ? "the administrator's" : "a wall display's"} browser`);
  return page;
}

/** The address of every page the walk opens, each with the first of its screens, for page-coverage.test.ts. */
export const walkedPages: ReadonlyMap<PageAddress, string> = new Map(entries.toReversed().map(({ address, screen }) => [address, screen]));

/**
 * The walk runs in three parts, each a test file in a Firefox group of its own, as the whole walk in one took over
 * 360 s, past the 330 s at which a group is split, and in two halves the first half took 326 to 359 s in CI (#409).
 * The second part starts at the wall layout editor in a refusal period and the third at the item form, after the
 * refusals of the lists pages (#379) and the rename form, so that the parts take about as long as each other: with the
 * third at the confirmation before the rename form, it took about 40 s more than the second. Every part after the first
 * also opens the earlier parts' entries, which takes about 20 s in the second and 35 s in the third.
 */
const partsStartAt = ["wall layout editor in a refusal period", "item form"];
export const walkParts = ["first", "second", "third"] as const;
export type WalkPart = typeof walkParts[number];

/**
 * Opens every entry of `part` in Firefox at 1920 x 1080, in browsers set up with `preferences`, and checks each as the
 * browser drew it: every control touch sized, text at its role's size and nothing scrolling sideways, nothing moving
 * under reduced motion, text and boundary contrast, and the theme the colour-scheme preference asks for; and as a
 * keyboard and a screen reader meet it: an error leading to its field, the title, heading, landmarks, labels, legends
 * and messages, a name for every control that tells it apart, and Tab reaching every control in reading order with its
 * focus outline whole; by the automated audit of WCAG 2.2 A and AA; and at 320 CSS px wide, where nothing but a data
 * table scrolls sideways. The touch, contrast, name, focus and audit checks run again in reduced-effects mode. The
 * three parts together check every entry once. Another colour-scheme preference is one more call for each part, in
 * test files of their own.
 */
export async function walkEveryEntry(t: TestContext, preferences: BrowserPreferences, part: WalkPart) {
  const walkScreens = new Set(entries.map((entry) => entry.screen));
  assert.deepEqual([...administrationScreens].filter((screen) => !walkScreens.has(screen)), [],
    "Expected every screen of household administration to be a screen of the walk");
  const walk: Walk = await unclaimedHousehold(t, { viewport: referenceScreen, ...preferences, profileDeletionChecks: [refusesTeen] });
  // A page that does not load in time says which requests reached the server.
  for (const browser of [walk.admin.context(), walk.display]) explainLoadTimeouts(browser);
  const starts = [0, ...partsStartAt.map((screen) => entries.findIndex((entry) => entry.screen === screen)), entries.length];
  assert.ok(starts.every((at, index) => index === 0 || at > starts[index - 1]),
    `Expected the walk to hold ${partsStartAt.map((screen) => `"${screen}"`).join(" and ")}, in that order and after its first entry`);
  const index = walkParts.indexOf(part);
  const walked = entries.slice(starts[index], starts[index + 1]);
  // A later part opens the earlier parts' entries, checking only the browser each opens on, so that it meets each of
  // its own in the same state.
  for (const entry of entries.slice(0, starts[index])) await arriveOnItsBrowser(entry, walk);
  for (const entry of walked) {
    const page = await arriveOnItsBrowser(entry, walk);
    // Read first, as the page opened: where focus is when it opens with an error.
    await assertErrorLeadsToItsField(page, entry.screen, entry.fieldInError);
    await assertTheme(page, entry.screen, preferences);
    await assertEveryControlIsTouchSized(page, entry.screen);
    await assertReadable(page, entry.screen, entry.sizes ?? {});
    await assertMotionAndReducedEffects(page, entry, preferences);
    await assertForcedColoursKeepBoundaries(page, entry.screen, preferences);
    await assertRenderedContrast(page, entry.screen);
    await assertPageStructure(page, entry.screen);
    await assertControlsAreNamed(page, entry.screen);
    await assertKeyboardReachesEveryControl(page, entry.screen);
    await assertNoWcagViolations(page, entry.screen);
    await assertReflows(page, entry.screen);
    if (!entry.reducedEffects && preferences.reducedMotion !== "reduce") await assertInReducedEffectsMode(page, entry.screen, preferences);
  }
  // Each part answers for the exemptions and reasons of its own entries.
  const screens = new Set(walked.flatMap((entry) => [entry.screen, `${entry.screen} in reduced-effects mode`]));
  assert.deepEqual([...wallOnlyReflowExemptions].filter((screen) => screens.has(screen) && !reflowExemptionsUsed.has(screen)), [], "Expected every wall-only screen exempt from reflow to still scroll sideways");
  assert.deepEqual(smallerForAReason.filter((entry) => screens.has(entry.screen) && !reasonsUsed.has(entry)), [], "Expected every stated reason to still be needed");
  const everyScreen = new Set(entries.flatMap((entry) => [entry.screen, `${entry.screen} in reduced-effects mode`]));
  assert.deepEqual([...wallOnlyReflowExemptions, ...smallerForAReason.map((entry) => entry.screen)].filter((screen) => !everyScreen.has(screen)), [], "Expected every exemption and reason to name a screen of the walk");
}
