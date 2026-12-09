import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { contrast } from "../../src/design-tokens.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

// How a control looks in one state, read from what Firefox computed: its colours, what it looks like apart from its
// colours (border style and width, underline, outline, weight, shadow geometry), its size, and the colour of its text
// with the opaque colour that is painted behind it.
type Look = { colours: string; shape: string; size: string; text: string; behind: string[] };

function look(control: Locator): Promise<Look> {
  return control.evaluate((element) => {
    const style = getComputedStyle(element);
    const tick = getComputedStyle(element, "::before");
    const withoutColours = (value: string) => value.replace(/rgba?\([^)]*\)/g, "");
    const { width, height } = element.getBoundingClientRect();
    const behind: string[] = [];
    for (let at: Element | null = element; at; at = at.parentElement) behind.push(getComputedStyle(at).backgroundColor);
    return {
      colours: [style.color, style.backgroundColor, style.borderTopColor, style.borderLeftColor, style.textDecorationColor,
        style.boxShadow, style.outlineColor, tick.borderBottomColor].join(" | "),
      shape: [style.borderTopStyle, style.borderLeftStyle, style.borderTopWidth, style.textDecorationLine, style.textDecorationStyle,
        style.textDecorationThickness, style.outlineStyle, style.outlineWidth, style.fontWeight, withoutColours(style.boxShadow),
        tick.borderBottomStyle].join(" | "),
      size: `${Math.round(width * 100) / 100} x ${Math.round(height * 100) / 100}`,
      text: style.color,
      behind,
    };
  });
}

function channels(colour: string) {
  const [r, g, b, a = 1] = (colour.match(/[\d.]+/g) ?? []).map(Number);
  return { rgb: [r, g, b], alpha: a };
}

const hex = (rgb: number[]) => "#" + rgb.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("");

// The contrast of a look's text against what is painted behind it: each background from the control outwards, laid
// over the next until one is opaque.
function textContrast({ text, behind }: Look) {
  const layers = behind.map(channels);
  const opaque = layers.findIndex(({ alpha }) => alpha === 1);
  assert.ok(opaque >= 0, "Expected an opaque background behind the control");
  let painted = layers[opaque].rgb;
  for (const { rgb, alpha } of layers.slice(0, opaque).reverse()) painted = rgb.map((channel, index) => channel * alpha + painted[index] * (1 - alpha));
  return contrast(hex(channels(text).rgb), hex(painted));
}

type State = "ready" | "hover" | "pressed" | "focused" | "disabled" | "read-only";

async function rest(page: Page) {
  await page.mouse.move(1, 1);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

// The looks of one control in each state it has. Pressing holds the pointer down over it and lets go after a click
// listener has been told to cancel what the press would do, so that the page stays as it is.
async function looksOf(page: Page, control: Locator, states: State[]) {
  await control.scrollIntoViewIfNeeded();
  const looks: Partial<Record<State, Look>> = {};
  await rest(page);
  looks.ready = await look(control);
  if (states.includes("hover")) {
    await control.hover();
    looks.hover = await look(control);
  }
  if (states.includes("pressed")) {
    await control.hover();
    await page.evaluate(() => addEventListener("click", (event) => { event.preventDefault(); event.stopPropagation(); }, { capture: true, once: true }));
    await page.mouse.down();
    looks.pressed = await look(control);
    await page.mouse.up();
  }
  await rest(page);
  if (states.includes("focused")) {
    // Focused from the keyboard, by Tab from a stop placed just before the control and taken away again: Firefox
    // shows the focus a key moves, and not always the focus a script gives after a pointer has pressed something.
    await control.evaluate((element) => {
      const before = document.createElement("span");
      before.tabIndex = 0;
      before.dataset.tabStop = "";
      // A disclosure's summary leads its details, so the stop goes before the details.
      (element.localName === "summary" ? element.parentElement ?? element : element).before(before);
      before.focus();
    });
    await page.keyboard.press("Tab");
    await page.evaluate(() => document.querySelector("[data-tab-stop]")?.remove());
    assert.equal(await control.evaluate((element) => element.matches(":focus-visible")), true, "Expected the control to be focused from the keyboard");
    looks.focused = await look(control);
    await rest(page);
  }
  for (const [state, attribute] of [["disabled", "disabled"], ["read-only", "readonly"]] as const) {
    if (!states.includes(state)) continue;
    // A select cannot be read-only in HTML; it says so to assistive technology, and the stylesheet draws that too.
    const name = await control.evaluate((element, attribute) => {
      const name = attribute === "readonly" && element.localName === "select" ? "aria-readonly"
        : attribute === "disabled" && element.localName === "a" ? "aria-disabled" : attribute;
      element.setAttribute(name, "true");
      return name;
    }, attribute);
    looks[state] = await look(control);
    await control.evaluate((element, name) => element.removeAttribute(name), name);
  }
  return looks;
}

// Each state looks different from the ready control, pressed differs from hovered, a disabled or read-only control
// differs by more than colour, no state changes the control's size, and its text keeps its contrast in every state.
function assertStates(kind: string, looks: Partial<Record<State, Look>>, { checkText = true } = {}) {
  const { ready } = looks;
  assert.ok(ready);
  for (const [state, seen] of Object.entries(looks) as [State, Look][]) {
    assert.equal(seen.size, ready.size, `${kind}: ${state} changes its size`);
    if (checkText) {
      const ratio = textContrast(seen);
      assert.ok(ratio >= 4.5, `${kind}: ${state} text is ${ratio.toFixed(2)}:1 against what is behind it`);
    }
    if (state === "ready") continue;
    assert.notDeepEqual([seen.colours, seen.shape], [ready.colours, ready.shape], `${kind}: ${state} looks the same as ready`);
    if (state === "disabled" || state === "read-only") assert.notEqual(seen.shape, ready.shape, `${kind}: ${state} differs from ready by colour alone`);
  }
  if (looks.hover && looks.pressed) {
    assert.notDeepEqual([looks.pressed.colours, looks.pressed.shape], [looks.hover.colours, looks.hover.shape], `${kind}: pressed looks the same as hovered`);
  }
  if (looks.disabled && looks["read-only"]) {
    assert.notDeepEqual([looks.disabled.colours, looks.disabled.shape], [looks["read-only"].colours, looks["read-only"].shape], `${kind}: disabled looks the same as read-only`);
  }
}

const pressable: State[] = ["hover", "pressed", "focused"];

for (const colorScheme of ["light", "dark"] as const) {
  test(`every kind of control on the existing pages shows that it is hovered, pressed, focused and, where it can be, disabled or read-only, without changing size, in a browser that prefers a ${colorScheme} colour scheme`, { timeout: 180_000 }, async (t) => {
    const { admin, wall: paired, origin, display } = await pairedEditingWall(t, { colorScheme });
    const wall = await replaceWithNewPage(paired);
    for (const page of [wall, admin]) {
      await page.setViewportSize({ width: 1920, height: 1080 });
      // The looks are read once a state is reached, not part way through the short transition to it.
      await page.emulateMedia({ reducedMotion: "reduce" });
    }
    await wall.goto(origin + "/wall/calendar?month=2027-06");

    // The add form: fields, a select, a text area, the weekday checkboxes, a filled button and an outlined link.
    await wall.getByRole("link", { name: "Add event" }).click();
    const title = wall.getByLabel("Title");
    await title.waitFor();
    assertStates("text field", await looksOf(wall, title, ["hover", "focused", "disabled", "read-only"]));
    const repeats = wall.getByRole("combobox", { name: "Repeats", exact: true });
    assertStates("select", await looksOf(wall, repeats, ["hover", "focused", "disabled", "read-only"]));
    const notes = wall.getByLabel("Notes");
    assertStates("text area", await looksOf(wall, notes, ["hover", "focused", "disabled", "read-only"]));
    assertStates("filled button", await looksOf(wall, wall.getByRole("button", { name: "Save event" }), [...pressable, "disabled"]));
    assertStates("outlined link", await looksOf(wall, wall.getByRole("link", { name: "Cancel" }), pressable));

    // A weekly series starting on Thursday, June 10, 2027: Thursday is ticked and cannot be unticked.
    await wall.getByLabel("Start", { exact: true }).fill("2027-06-10T16:00");
    await wall.getByLabel("End", { exact: true }).fill("2027-06-10T17:00");
    await repeats.selectOption({ label: "Weekly" });
    const monday = wall.getByRole("checkbox", { name: "Monday" });
    const thursday = wall.getByRole("checkbox", { name: "Thursday" });
    await thursday.waitFor();
    assert.equal(await thursday.isDisabled(), true);
    assertStates("checkbox", await looksOf(wall, monday, [...pressable, "disabled"]), { checkText: false });
    await monday.check();
    assertStates("ticked checkbox", await looksOf(wall, monday, pressable), { checkText: false });
    await rest(wall);
    const [ticked, tickedAndFixed] = [await look(monday), await look(thursday)];
    assert.equal(tickedAndFixed.size, ticked.size);
    assert.notEqual(tickedAndFixed.shape, ticked.shape, "Expected the start date's weekday to look fixed by more than its colour");
    assert.notEqual(tickedAndFixed.colours, ticked.colours, "Expected the start date's weekday to look fixed");

    // A timed event with notes, so that its entry has a title link and a disclosure.
    await repeats.selectOption({ label: "Does not repeat" });
    await title.fill("Chess club");
    await notes.fill("Bring the clock");
    await wall.getByRole("button", { name: "Save event" }).click();
    await wall.getByText("Event saved.", { exact: true }).waitFor();

    // The month view: the month steps, the Add event link, an event's title link and its disclosure.
    assertStates("month step", await looksOf(wall, wall.getByRole("link", { name: "Next month" }), pressable));
    assertStates("Add event link", await looksOf(wall, wall.getByRole("link", { name: "Add event" }), pressable));
    const eventLink = wall.getByRole("link", { name: "Chess club" });
    assertStates("event title link", await looksOf(wall, eventLink, pressable));
    assertStates("disclosure", await looksOf(wall, wall.locator("summary", { hasText: "Details" }), pressable));

    // An event's details: an outlined link and the outlined destructive link; then its deletion: a destructive button.
    await eventLink.click();
    await wall.getByRole("heading", { name: "Chess club" }).waitFor();
    assertStates("button-like link", await looksOf(wall, wall.getByRole("link", { name: "Edit", exact: true }), pressable));
    const deletion = wall.getByRole("link", { name: "Delete", exact: true });
    assertStates("outlined destructive link", await looksOf(wall, deletion, pressable));
    await deletion.click();
    assertStates("destructive button", await looksOf(wall, wall.getByRole("button", { name: "Delete event" }), [...pressable, "disabled"]));
    await wall.getByRole("link", { name: "Cancel" }).click();
    await wall.getByRole("heading", { name: "Chess club" }).waitFor();

    // Household administration: a link in a sentence, a checkbox, an outlined button and the outlined button of a list row.
    await admin.goto(origin + "/admin");
    assertStates("link in a sentence", await looksOf(admin, admin.getByRole("link", { name: "the wall display page" }), pressable));
    assertStates("outlined button", await looksOf(admin, admin.getByRole("button", { name: "Sign out" }), [...pressable, "disabled"]));
    assertStates("list row button", await looksOf(admin, admin.getByRole("button", { name: /^Revoke wall display/ }), [...pressable, "disabled"]));

    // The disconnected calendar page: the Retry control, which the page disables while it is already trying.
    await wall.getByRole("link", { name: "Return to calendar" }).click();
    await wall.getByRole("link", { name: "Chess club" }).waitFor();
    await display.setOffline(true);
    const retry = wall.getByRole("link", { name: "Try again" });
    await retry.waitFor({ timeout: 25_000 });
    assertStates("Retry", await looksOf(wall, retry, [...pressable, "disabled"]));
  });
}
