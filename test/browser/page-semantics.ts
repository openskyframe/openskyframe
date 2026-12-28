// What a person with a keyboard and no pointer, or with a screen reader, meets on a page, as Firefox exposes it: where
// Tab takes focus and what focus looks like there, the name of each control, and the page's title, headings,
// landmarks, labels, legends and messages. The touch-target walk runs each check on every entry of its list.
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { hookSelector, wallHooks } from "../../src/browser/wall-markup.ts";

// DESIGN.md §6 and the spec: one focus outline of at least 3 px everywhere.
const smallestFocusOutline = 3;

/** Every control a person can press, type into or toggle, as a selector. */
const controlSelector = "a[href], button, summary, select, textarea, input:not([type=hidden]), [tabindex]:not([tabindex='-1'])";

/**
 * Marks every control that is shown and can take focus with its place in the page's order, and describes each: a
 * field by its name, any other control by what it says. Controls inside a closed disclosure, behind `hidden`, or
 * disabled, or on the inert calendar behind an event panel, are not shown or cannot be focused.
 */
function markControls(page: Page, attribute: string) {
  return page.evaluate(({ selector, attribute }) => {
    for (const marked of document.querySelectorAll(`[${attribute}]`)) marked.removeAttribute(attribute);
    const focusable = [...document.querySelectorAll<HTMLElement>(selector)].filter((element) => element.checkVisibility({ visibilityProperty: true })
      && !(element as HTMLButtonElement).disabled && !element.closest("[inert]")
      // A summary takes focus only as its details' first summary.
      && (element.localName !== "summary" || element.parentElement?.querySelector(":scope > summary") === element));
    return focusable.map((element, index) => {
      element.setAttribute(attribute, String(index));
      const field = ["input", "select", "textarea"].includes(element.localName);
      const text = (element.getAttribute("aria-label") ?? element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 50);
      // A radio group is one stop for Tab, which arrow keys move within: its checked radio, or its first when none is.
      const radio = element instanceof HTMLInputElement && element.type === "radio" && element.name ? element : undefined;
      const group = radio ? focusable.filter((other) => other instanceof HTMLInputElement && other.type === "radio"
        && other.name === radio.name && other.form === radio.form) as HTMLInputElement[] : [];
      const tabStop = !radio || radio === (group.find((other) => other.checked) ?? group[0]);
      return {
        index, control: field ? `${element.localName}[name=${element.getAttribute("name")}]` : `${element.localName} "${text}"`,
        tabIndex: element.tabIndex, tabStop,
      };
    });
  }, { selector: controlSelector, attribute });
}

/** What the browser draws where focus is, read when Tab has put it there. */
type FocusStop = {
  index: number | null; control: string; focusVisible: boolean; outlineStyle: string; outlineWidth: number; outlineAlpha: number;
  rect: { left: number; top: number; right: number; bottom: number }; covered: string[];
  // On an event panel, whether the control is among the fields that scroll above its buttons, and where in the window it is.
  onPanel: { scrolls: boolean; rect: { left: number; top: number; right: number; bottom: number } } | null;
  // A box that scrolls what it holds, which Firefox gives a stop of its own so that its content can be scrolled from
  // the keyboard: the day view's timed region. It is not a control. The wall frame's centre is not one: it takes focus
  // from the skip link alone (wall-frame.ts).
  scrolls: boolean;
  // For a control of the page's centre taller, with its outline, than the room between the header and the navigation
  // bar that float over the page, so that no scrolling shows it whole: whether its start is in sight under the header.
  tallerThanRoom: { startShows: boolean } | null;
};

/**
 * Reads the focused element: whether it shows focus as the keyboard put it there, its outline, whether it is in the
 * window at all, and whether any part of its outline is cut off by an ancestor that clips what overflows it or lies
 * under an element painted above it, such as the glass toolbar, which sticks to the top of the month view. What scrolls
 * is measured against as the window is: the nearest scrolling ancestor, such as the wall frame's centre when the frame
 * holds regions, scrolls to what lies beyond its edge rather than cutting it off, and a place on the page counts what
 * every scrolling ancestor has scrolled.
 */
function readFocus(page: Page, attribute: string) {
  return page.evaluate((attribute): FocusStop | null => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body || element.dataset.keyboardStart !== undefined) return null;
    const style = getComputedStyle(element);
    const width = parseFloat(style.outlineWidth) || 0;
    const offset = parseFloat(style.outlineOffset) || 0;
    const box = element.getBoundingClientRect();
    const describe = (node: Element) => `${node.localName}${node.id ? `#${node.id}` : ""}${node.classList.length ? `.${[...node.classList].join(".")}` : ""}`;
    // The middle of each side of the outline's ring.
    const ring = offset + width / 2;
    const middle = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
    const points = [
      { side: "top", x: middle.x, y: box.top - ring }, { side: "bottom", x: middle.x, y: box.bottom + ring },
      { side: "left", x: box.left - ring, y: middle.y }, { side: "right", x: box.right + ring, y: middle.y },
    ];
    // An element painted above others: fixed, sticky, or positioned with a stacking order of its own.
    const paintedAbove = (node: Element | null) => {
      for (let at = node; at; at = at.parentElement) {
        const { position, zIndex } = getComputedStyle(at);
        if (position === "fixed" || position === "sticky" || (position !== "static" && zIndex !== "auto")) return at;
      }
      return null;
    };
    const scrolls = (node: Element) => /auto|scroll/.test(getComputedStyle(node).overflowY);
    const scrollers: Element[] = [];
    for (let ancestor = element.parentElement; ancestor && ancestor !== document.documentElement; ancestor = ancestor.parentElement) {
      if (ancestor !== document.body && scrolls(ancestor)) scrollers.push(ancestor);
    }
    const beyond = (node: Element, x: number, y: number) => {
      const clip = node.getBoundingClientRect();
      const left = clip.left + node.clientLeft, top = clip.top + node.clientTop;
      return x < left || y < top || x > left + node.clientWidth || y > top + node.clientHeight;
    };
    const covered: string[] = [];
    for (const { side, x, y } of points) {
      // A part of the outline beyond the window's edge, or beyond the edge of a scrolling ancestor, is scrolled to, not covered.
      if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
      if (scrollers.some((scroller) => beyond(scroller, x, y))) continue;
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const clips = getComputedStyle(ancestor);
        if (clips.overflowX === "visible" && clips.overflowY === "visible") continue;
        if (scrollers.includes(ancestor)) continue;
        const clip = ancestor.getBoundingClientRect();
        const left = clip.left + ancestor.clientLeft, top = clip.top + ancestor.clientTop;
        if (x < left || y < top || x > left + ancestor.clientWidth || y > top + ancestor.clientHeight) {
          covered.push(`its ${side} side is cut off by ${describe(ancestor)}`);
        }
      }
      const hit = document.elementFromPoint(x, y);
      if (!hit || element.contains(hit) || hit.contains(element)) continue;
      const above = paintedAbove(hit);
      if (above && !above.contains(element)) covered.push(`its ${side} side is under ${describe(above)}`);
    }
    if (box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth) covered.push("it is outside the window");
    const alpha = style.outlineColor.match(/rgba\([^)]*,\s*([\d.]+)\)/);
    return {
      index: element.hasAttribute(attribute) ? Number(element.getAttribute(attribute)) : null,
      control: `${element.localName} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 50)}"`,
      focusVisible: element.matches(":focus-visible"),
      outlineStyle: style.outlineStyle, outlineWidth: width, outlineAlpha: alpha ? Number(alpha[1]) : 1,
      // Where it is on the page, which Tab scrolls: the window and each scrolling ancestor. What sticks in place in
      // a scrolling ancestor, as a date's heading does in the week view, does not move with what is scrolled there.
      rect: (() => {
        const sticks = (scroller: Element) => {
          for (let at: Element | null = element; at && at !== scroller; at = at.parentElement) {
            if (getComputedStyle(at).position === "sticky") return true;
          }
          return false;
        };
        const [dx, dy] = scrollers.filter((scroller, at) => at > 0 || !sticks(scroller))
          .reduce(([x, y], scroller) => [x + scroller.scrollLeft, y + scroller.scrollTop], [scrollX, scrollY]);
        return { left: box.left + dx, top: box.top + dy, right: box.right + dx, bottom: box.bottom + dy };
      })(),
      covered,
      onPanel: element.closest("[data-event-panel]") && { scrolls: element.closest(".panel-fields") !== null, rect: box.toJSON() as DOMRect },
      scrolls: !element.matches("a[href], button, summary, input, select, textarea")
        && /auto|scroll/.test(style.overflowY),
      tallerThanRoom: (() => {
        const header = document.querySelector(".wall-calendar:not([inert]) > main > header")?.getBoundingClientRect();
        const bar = document.querySelector("main ~ .navigation-bar:not([inert] *)")?.getBoundingClientRect();
        if (!header || !bar || !element.closest("main") || element.closest("main > header")) return null;
        const room = bar.top - header.bottom;
        return room > 0 && box.height + 2 * (offset + width) > room ? { startShows: box.top - offset - width >= header.bottom - 0.5 } : null;
      })(),
    };
  }, attribute);
}

/**
 * Scrolls the page and every box in it that scrolls to its start, as a page opened from the address bar is. A scroll
 * the check before asked for comes first: Firefox scrolls to what was typed or pasted into a field with its next
 * frame, which would otherwise take the page back down to that field from its start.
 */
export async function scrollToStart(page: Page) {
  await scrollingAtRest(page);
  await page.evaluate(() => {
    scrollTo({ left: 0, top: 0, behavior: "instant" });
    for (const element of document.querySelectorAll("*")) {
      if (/auto|scroll/.test(getComputedStyle(element).overflowY)) element.scrollTo({ left: 0, top: 0, behavior: "instant" });
    }
  });
}

/**
 * Resolves once what a move of focus scrolled has come to rest: the window and every box in the page that scrolls are
 * where they were a frame before. Firefox can carry out a scroll that a move of focus asked for a frame after the
 * move, after a key pressed meanwhile has moved focus on, which leaves the page scrolled for the control before
 * (#306). A person sees each stop once it has come to rest, and the next Tab is pressed only then.
 */
function scrollingAtRest(page: Page) {
  return page.evaluate(() => new Promise<void>((resolve) => {
    const scrollers = [document.scrollingElement ?? document.documentElement,
      ...[...document.querySelectorAll("*")].filter((element) => /auto|scroll/.test(getComputedStyle(element).overflowY))];
    const where = () => scrollers.map((element) => `${element.scrollLeft},${element.scrollTop}`).join(" ");
    let before = where();
    // A scroll that never comes to rest is read where it is after a second, and the checks judge it there.
    let frames = 60;
    const compare = () => {
      const now = where();
      if (now === before || --frames === 0) resolve();
      else {
        before = now;
        requestAnimationFrame(compare);
      }
    };
    requestAnimationFrame(compare);
  }));
}

/**
 * Tabs through the page from its start, as a person with a keyboard does, and checks that Tab reaches every control
 * once, a radio group once, in the order the page has them, which is the order it reads; that no step goes back up the page against the
 * reading order; and that every control shows an outline of at least 3 px, whole, when it has focus. Focus starts
 * from a stop put before the page's first element: Firefox shows keyboard focus for Tab, not for a script's focus
 * on a button after a pointer press.
 */
export async function assertKeyboardReachesEveryControl(page: Page, screen: string) {
  const attribute = "data-keyboard-order";
  const controls = await markControls(page, attribute);
  assert.deepEqual(controls.filter(({ tabIndex }) => tabIndex > 0).map(({ control }) => control), [],
    `${screen}: expected no control to take focus out of the page's order`);
  // So that a place on the page is read the same way at each stop (a toolbar that sticks moves with what scrolls under it).
  await scrollToStart(page);
  await page.evaluate(() => {
    const start = document.createElement("span");
    start.tabIndex = 0;
    start.dataset.keyboardStart = "";
    document.body.prepend(start);
    start.focus();
  });
  const stops: FocusStop[] = [];
  try {
    // A date and time field is several stops, one for each of its parts, on the one element.
    for (let step = 0; step < controls.length * 8 + 2; step++) {
      await page.keyboard.press("Tab");
      await scrollingAtRest(page);
      const stop = await readFocus(page, attribute);
      if (!stop) break;
      if (stop.index === null && stop.scrolls) continue;
      const last = stops.at(-1);
      if (last && last.index === stop.index && stop.index !== null) continue;
      if (stops.some(({ index }) => index === stop.index && index !== null)) break;
      stops.push(stop);
    }
  } finally {
    await page.evaluate(() => document.querySelector("[data-keyboard-start]")?.remove());
  }
  // A control a page takes out of the order on purpose (tabindex -1), such as the layout editor's drag handle, whose
  // move buttons are the keyboard's way to do the same, is not a stop, and a radio group is one stop, as Firefox has it.
  const inOrder = controls.filter(({ tabIndex, tabStop }) => tabIndex !== -1 && tabStop);
  assert.deepEqual(stops.map(({ index, control }) => index === null ? `unlisted ${control}` : controls[index].control),
    inOrder.map(({ control }) => control), `${screen}: expected Tab to reach every control once, in the order the page has them`);

  const findings: string[] = [];
  for (const stop of stops) if (stop.index !== null) stop.control = controls[stop.index].control;
  for (const [step, stop] of stops.entries()) {
    if (!stop.focusVisible) findings.push(`${stop.control} does not show keyboard focus`);
    if (stop.outlineStyle === "none" || stop.outlineWidth < smallestFocusOutline || stop.outlineAlpha === 0) {
      findings.push(`${stop.control} has a ${stop.outlineWidth}px ${stop.outlineStyle} outline, needs ${smallestFocusOutline}px`);
    }
    // A box that scrolls its hours to the foot of the frame, the day view's timed region, passes beneath the
    // navigation bar that floats there: the rest of its outline shows, and all it holds is scrolled clear of the bar
    // (floating-bars.test.ts). So does the foot of a control too tall for the room between the bars, as an event with a
    // long title is at doubled text size in a wide font; its start must be in sight.
    const beneathTheBar = (covered: string) => (stop.scrolls || stop.tallerThanRoom !== null) && covered === "its bottom side is under nav.navigation-bar";
    for (const covered of stop.covered) if (!beneathTheBar(covered)) findings.push(`${stop.control}: ${covered}`);
    if (stop.tallerThanRoom?.startShows === false) findings.push(`${stop.control}: its start is not in sight under the header`);
    // Reading order: down the page, and along a line from left to right. A step wholly above and not wholly to
    // the right, or wholly to the left on the same line, goes back.
    const before = stops[step - 1];
    if (before) {
      // The fields of an event panel scroll and its buttons stay below them: between the two, what counts is where each is seen.
      const seen = before.onPanel && stop.onPanel && before.onPanel.scrolls !== stop.onPanel.scrolls;
      const [a, b] = seen ? [before.onPanel!.rect, stop.onPanel!.rect] : [before.rect, stop.rect];
      const above = b.bottom <= a.top + 1 && b.left < a.right - 1;
      const sameLine = b.top < a.bottom - 1 && b.bottom > a.top + 1;
      if (above || (sameLine && b.right <= a.left + 1)) findings.push(`${stop.control} comes after ${before.control} but reads before it`);
    }
  }
  assert.deepEqual(findings.map((finding) => `${screen}: ${finding}`), [], `${screen}: expected focus to show whole, in reading order`);
}

/**
 * Checks that every control has a name and that no two controls share one unless they do the same thing to the same
 * target: links that lead to the same address, or buttons that send the same form the same way. A field is its own
 * target, and so is a disclosure, which opens its own details. Names are the ones Firefox's accessibility tree is
 * given, as Playwright computes them; a summary, which Playwright gives no role, is named as its labels say.
 */
export async function assertControlsAreNamed(page: Page, screen: string) {
  const attribute = "data-name-probe";
  const controls = await markControls(page, attribute);
  const targets = await page.evaluate((attribute) => [...document.querySelectorAll<HTMLElement>(`[${attribute}]`)].map((element) => {
    const index = Number(element.getAttribute(attribute));
    if (element instanceof HTMLAnchorElement) return { index, target: `link to ${element.href}${element.target ? ` in ${element.target}` : ""}`, summary: "" };
    if (element instanceof HTMLButtonElement && element.form) {
      return { index, target: `${element.form.method} ${element.formAction} ${element.name}=${element.value} with ${element.form.id || element.form.action}`, summary: "" };
    }
    // A summary's name: what aria-labelledby references, or its own text.
    const labelledBy = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent?.trim().replace(/\s+/g, " ") ?? "").join(" ");
    const summary = element.localName === "summary" ? (labelledBy || element.getAttribute("aria-label") || element.textContent || "").trim().replace(/\s+/g, " ") : "";
    return { index, target: `its own ${element.localName} ${index}`, summary };
  }), attribute);
  const named = await Promise.all(targets.map(async ({ index, target, summary }) => {
    if (summary || controls[index].control.startsWith("summary")) return { index, target, role: "disclosure", name: summary };
    const snapshot = await page.locator(`[${attribute}="${index}"]`).ariaSnapshot();
    // A line whose name holds ": " is quoted whole as YAML, as in - 'button "Move later: Teen"': Move later, and is unwrapped first.
    const first = snapshot.split("\n")[0].replace(/^- '((?:[^']|'')*)'(:.*)?$/, (_, quoted: string, rest = "") => `- ${quoted.replaceAll("''", "'")}${rest}`);
    const line = first.match(/^- ([\w-]+)(?: "((?:[^"\\]|\\.)*)")?/);
    return { index, target, role: line?.[1] ?? "none", name: line?.[2] ? JSON.parse(`"${line[2]}"`) as string : "" };
  }));
  const findings: string[] = named.filter(({ name }) => !name.trim()).map(({ index, role }) => `${controls[index].control} (${role}) has no name`);
  const byName = new Map<string, typeof named>();
  for (const control of named.filter(({ name }) => name.trim())) {
    const name = control.name.trim().toLowerCase();
    byName.set(name, [...byName.get(name) ?? [], control]);
  }
  for (const [name, sharing] of byName) {
    if (new Set(sharing.map(({ target }) => target)).size > 1) {
      findings.push(`${sharing.length} controls are named "${name}": ${sharing.map(({ index }) => controls[index].control).join(", ")}`);
    }
  }
  assert.deepEqual(findings.map((finding) => `${screen}: ${finding}`), [], `${screen}: expected every control named apart from the others`);
}

/** The roles that say a message to assistive technology as it appears: an error is an alert, any other a status. */
const messages = {
  ".error": "alert",
  [[".receipt", ...[wallHooks.connectionMessage, wallHooks.mutationStatus, wallHooks.monthsWithoutOccurrence].map(hookSelector)].join(", ")]: "status",
};
// The forms of a wall display's changes to events, among them the series form, whose password is not to be kept, and
// the wall layout editor, whose wall PIN is not to be kept either.
const wallChangeForm = [wallHooks.eventMutation, wallHooks.wallLayoutEditor].map(hookSelector).join(", ");

/**
 * Checks what a screen reader finds its way by: a title that names the page, one main heading, one main landmark,
 * each navigation landmark named, a label for every field and a legend for every group of fields, every message
 * exposed with its role, and every password field open to a password manager and to pasted text.
 */
export async function assertPageStructure(page: Page, screen: string) {
  const found = await page.evaluate(({ messages, wallChangeForm }) => {
    // Nothing inert is exposed, such as the calendar behind an event panel.
    const exposed = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((element) => !element.closest("[inert]"));
    const shown = (selector: string) => exposed(selector).filter((element) => element.checkVisibility());
    const text = (element: Element | null | undefined) => (element?.textContent ?? "").trim().replace(/\s+/g, " ");
    const describe = (element: Element) => `${element.localName}${element.getAttribute("name") ? `[name=${element.getAttribute("name")}]` : ""} "${text(element).slice(0, 40)}"`;
    const findings: string[] = [];
    const headings = shown("h1");
    if (headings.length !== 1) findings.push(`expected one main heading, found ${headings.length}`);
    // A calendar view's heading holds each of its forms and is named by its full one (toolbar-heading.ts).
    const headingName = headings[0]?.getAttribute("aria-label") ?? text(headings[0]);
    if (document.title !== `${headingName} · OpenSkyframe`) findings.push(`the title "${document.title}" does not name the page "${headingName}"`);
    if (exposed("main").length !== 1) findings.push(`expected one main landmark, found ${exposed("main").length}`);
    for (const nav of shown("nav")) {
      const name = nav.getAttribute("aria-label") ?? text(document.getElementById(nav.getAttribute("aria-labelledby") ?? ""));
      if (!name.trim()) findings.push("a navigation landmark has no name");
    }
    for (const field of shown("input:not([type=hidden]), select, textarea") as (HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)[]) {
      if (![...(field.labels ?? [])].some((label) => text(label))) findings.push(`${describe(field)} has no label`);
    }
    for (const fieldset of shown("fieldset")) {
      const legend = fieldset.querySelector(":scope > legend");
      if (!legend || fieldset.firstElementChild !== legend || !text(legend)) findings.push(`a group of fields has no legend: ${describe(fieldset)}`);
    }
    const choices = new Map<string, HTMLInputElement[]>();
    for (const choice of shown("input[type=checkbox], input[type=radio]") as HTMLInputElement[]) {
      choices.set(choice.name, [...choices.get(choice.name) ?? [], choice]);
    }
    for (const [name, group] of choices) {
      if (group.length > 1 && group.some((choice) => !choice.closest("fieldset"))) findings.push(`the choices named ${name} are not a group with a legend`);
    }
    for (const [selector, role] of Object.entries(messages)) {
      for (const message of shown(selector)) {
        if (message.getAttribute("role") !== role) findings.push(`the message ${describe(message)} is not exposed with the ${role} role`);
      }
    }
    for (const password of shown("input[type=password]") as HTMLInputElement[]) {
      if (!["current-password", "new-password"].includes(password.getAttribute("autocomplete") ?? "")) {
        findings.push(`${describe(password)} does not tell a password manager whether it holds the current password or a new one`);
      }
      // The administrator's sign-in and claim, and the wall PIN set in administration, are kept by a password manager
      // under an account name. The password a wall display's series form or list deletion confirmation asks for, and
      // the wall PIN its layout editor asks for, each authorize one change, and are not to be kept on a shared display.
      const atWallDisplay = password.form?.matches(wallChangeForm) || new URL(password.form?.action ?? location.href).pathname.startsWith("/wall/");
      if (!atWallDisplay && !password.form?.querySelector("input[autocomplete=username]")) {
        findings.push(`${describe(password)} has no account name for a password manager to keep it under`);
      }
      if (password.hasAttribute("onpaste") || password.hasAttribute("oncopy")) findings.push(`${describe(password)} handles pasting itself`);
    }
    return findings;
  }, { messages, wallChangeForm });
  assert.deepEqual(found.map((finding) => `${screen}: ${finding}`), [], `${screen}: expected a page a screen reader can find its way around`);

  // Text pasted into a password field is kept, as Firefox pastes it from the keyboard: a password, or digits that
  // fill a field as long as a wall PIN.
  const passwords = page.locator("input[type=password]:visible");
  for (const password of await passwords.all()) {
    const typed = await password.inputValue();
    const longest = await password.evaluate((field) => (field as HTMLInputElement).maxLength);
    const pasted = longest >= 0 && longest < 30 ? "2468024680".slice(0, longest) : "pasted from a password manager";
    await page.evaluate((pasted) => {
      const source = document.createElement("input");
      source.value = pasted;
      source.dataset.pasteSource = "";
      document.body.append(source);
      source.focus();
      source.select();
    }, pasted);
    await page.keyboard.press("Control+c");
    await page.evaluate(() => document.querySelector("[data-paste-source]")?.remove());
    await password.focus();
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+v");
    assert.equal(await password.inputValue(), pasted, `${screen}: expected a password field to keep pasted text`);
    await password.fill(typed);
  }
}

/**
 * On a page answered with an error: the error is an alert, and the field it is about, named by `field`, is marked
 * invalid, is described by the error, so that the error is announced with it, and has focus when the page opens, so
 * that it is where typing goes next. An error about no field comes before every control, so that it is met first.
 * Read as the page opened.
 */
export async function assertErrorLeadsToItsField(page: Page, screen: string, field?: string) {
  // A field that the page focuses as it opens has focus at the page's first rendering, which a test can ask before.
  if (field) {
    await page.waitForFunction((field) => document.activeElement?.getAttribute("name") === field, field, { timeout: 2_000 }).catch(() => undefined);
  }
  const found = await page.evaluate((field) => {
    const alerts = [...document.querySelectorAll<HTMLElement>("[role=alert]")].filter((alert) => alert.checkVisibility() && alert.textContent?.trim());
    if (alerts.length === 0) return { errors: 0, findings: field ? [`expected an error about the field ${field}`] : [] };
    const findings: string[] = [];
    if (alerts.length > 1) findings.push(`expected one error, found ${alerts.length}`);
    const [alert] = alerts;
    const invalid = [...document.querySelectorAll<HTMLElement>("[aria-invalid=true]")].filter((field) => field.checkVisibility());
    const [first] = invalid;
    if (field && first?.getAttribute("name") !== field) findings.push(`expected the field ${field} to be the first in error, found ${first?.getAttribute("name")}`);
    if (first) {
      const name = first.getAttribute("name");
      if (!(first.getAttribute("aria-describedby") ?? "").split(/\s+/).includes(alert.id) || !alert.id) {
        findings.push(`the field ${name} in error is not described by the error`);
      }
      // Only a page that has just opened with its error still has focus where it put it.
      if (field && document.activeElement !== first) findings.push(`the field ${name} in error does not have focus, ${document.activeElement?.localName} does`);
    } else {
      const controls = [...document.querySelectorAll<HTMLElement>("main a[href], main button, main input:not([type=hidden]), main select, main textarea, main summary")]
        .filter((control) => control.checkVisibility());
      const before = controls.filter((control) => control.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (before.length) findings.push(`the error comes after ${before.length} control(s) and is about no field`);
    }
    return { errors: alerts.length, findings };
  }, field);
  assert.deepEqual(found.findings.map((finding) => `${screen}: ${finding}`), [], `${screen}: expected the error where it is announced, with its field next`);
  return found.errors;
}
