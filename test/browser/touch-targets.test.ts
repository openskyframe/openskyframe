import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Locator, Page } from "playwright-core";
import { contrast, materialExtremes, themes, type Theme } from "../../src/design-tokens.ts";
import { startAdministrationServer } from "../../src/server.ts";
import { describeShortContrast, measureContrast } from "./rendered-contrast.ts";
import {
  allowWallEditing, launchTrustedFirefox, pairWall, replaceWithNewPage, signInTestAdministrator, testAdministratorPassword, testCertificates,
  unclaimedHousehold, type BrowserPreferences,
} from "./support.ts";

// DESIGN.md §6 prefers 48 x 48 CSS px for frequent controls.
const minimumTarget = 48;
// The 1920 x 1080 landscape reference screen of DESIGN.md.
const referenceScreen = { width: 1920, height: 1080 };

async function target(control: Locator) {
  const box = await control.boundingBox();
  assert.ok(box, "Expected a rendered control");
  return box;
}

// The name aria-labelledby gives a control: the text of each referenced element, in order.
function labelledName(control: Locator) {
  return control.evaluate((element) => (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)
    .map((id) => {
      const referenced = document.querySelectorAll(`[id="${CSS.escape(id)}"]`);
      return referenced.length === 1 ? referenced[0].textContent?.trim() : `<${referenced.length} elements with id ${id}>`;
    }).join(" "));
}

function assertTouchSized(...boxes: Awaited<ReturnType<typeof target>>[]) {
  for (const box of boxes) {
    assert.ok(box.height >= minimumTarget, `Expected a target at least ${minimumTarget}px high, got ${box.height}px`);
    assert.ok(box.width >= minimumTarget, `Expected a target at least ${minimumTarget}px wide, got ${box.width}px`);
  }
}

// A control smaller than the minimum, with the reason it may be. Each entry must still be needed.
const smallerForAReason: { screen: string; control: string; reason: string }[] = [];
const reasonsUsed = new Set<(typeof smallerForAReason)[number]>();

// Every link, button, summary and form control showing on the page, measured where the layout put it.
async function assertEveryControlIsTouchSized(page: Page, screen: string) {
  const controls = await page.evaluate(() => {
    const pressable = "a[href], button, summary, select, textarea, input:not([type=hidden]), [role=button], [role=link]";
    return [...document.querySelectorAll<HTMLElement>(pressable)].filter((element) => element.checkVisibility()).map((element) => {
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

async function assertKeyboardFocusIsVisible(control: Locator) {
  await control.focus();
  const focus = await control.evaluate((element) => {
    const style = getComputedStyle(element);
    return { focused: element.matches(":focus-visible"), outline: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  assert.equal(focus.focused, true);
  assert.notEqual(focus.outline, "none");
  assert.ok(focus.width >= 2, `Expected a visible focus outline, got ${focus.width}px`);
}

// The smallest size DESIGN.md §6 gives each role, in CSS px: headings 24, body text and what a control says 16, and
// 14 for a secondary label, the smallest of all, which every other text must reach.
const smallestTextSizes = { "h1, h2": 24, "p:not(.help), input, select, textarea, button": 16 };
const smallestText = 14;

// What the shared stylesheet gives a page at 1920 x 1080, read from what the browser computed: text at the sizes
// DESIGN.md §6 sets, nothing cut off sideways, and nothing that moves for a browser that asks for reduced motion.
async function assertReadableAndStill(page: Page, screen: string, sizes: Record<string, number>, preferences: BrowserPreferences) {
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
      scrollsSideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  }, { roles: { ...smallestTextSizes, ...sizes }, smallest: smallestText });
  for (const [selector, atLeast] of Object.entries(sizes)) {
    assert.ok(measured.first[selector] >= atLeast, `${screen}: expected ${selector} at least ${atLeast}px, got ${measured.first[selector]}px`);
  }
  assert.deepEqual(measured.small.map((finding) => `${screen}: ${finding}`), [], `${screen}: expected text at the sizes DESIGN.md §6 gives`);
  assert.equal(measured.scrollsSideways, false, `${screen} scrolls sideways`);
  const moving = () => page.evaluate(() => [...document.querySelectorAll("*")].filter((element) => {
    const style = getComputedStyle(element);
    return style.transitionDuration.split(",").some((duration) => parseFloat(duration) > 0) || style.animationName !== "none";
  }).length);
  if (preferences.reducedMotion !== "reduce") assert.ok(await moving() > 0, `${screen}: expected controls to answer a press with a short transition`);
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await moving(), 0, `${screen}: expected nothing to move with reduced motion`);
  await page.emulateMedia({ reducedMotion: preferences.reducedMotion ?? "no-preference" });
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
  assert.deepEqual(seen, { ...expected("light"), fields: seen.fields.length ? ["normal"] : [] }, `${screen}: expected the light theme`);
  await page.emulateMedia({ colorScheme: "no-preference" });
  assert.deepEqual(await drawn(), seen, `${screen}: expected the light theme when the browser states no colour scheme`);
  await page.emulateMedia({ colorScheme: preferences.colorScheme ?? "light" });
}

/** The browsers of one walk, and where it is: the wall display's page is replaced as the walk goes. */
type Walk = Awaited<ReturnType<typeof unclaimedHousehold>> & { unpaired?: Page };

/**
 * One page or state the walk opens, in the order it opens them: `arrive` takes the walk there from the entry before
 * and returns the page that shows it, after asserting what is particular to it. `sizes` gives the smallest size of
 * text a role takes on that page beyond what every page gives it.
 */
type Entry = { screen: string; arrive: (walk: Walk) => Promise<Page>; sizes?: Record<string, number> };

// May 2027 begins on a Saturday: its 31 days span six weeks of a calendar that starts on Sunday.
const sixWeekMonth = "/wall/calendar?month=2027-05";
const monthSizes = { h1: 36, ".events a": 16, ".event-timing": 14, th: 14, ".day-number": 24, "nav a": 16 };

// The controls of the forms and pages the walk passes through, found again on whichever wall page is current.
const repeats = (wall: Page) => wall.getByRole("combobox", { name: "Repeats", exact: true });
const ends = (wall: Page) => wall.getByRole("combobox", { name: "Ends", exact: true });
const firstDay = (wall: Page) => wall.getByLabel("First day", { exact: true });
const lastDay = (wall: Page) => wall.getByLabel("Last day", { exact: true });
const notes = (wall: Page) => wall.getByText("Bring a blanket", { exact: true });
const disclosure = (wall: Page) => wall.locator(".events summary");
const occurrenceActions = (wall: Page) => ["Edit this occurrence", "Edit entire series", "Delete this occurrence", "Delete entire series"]
  .map((name) => wall.getByRole("link", { name, exact: true }));
const eventActions = (wall: Page) => [
  wall.getByRole("link", { name: "Edit", exact: true }), wall.getByRole("link", { name: "Delete", exact: true }),
  wall.getByRole("link", { name: "Return to calendar" }),
];
async function cancelTo(wall: Page, heading: string) {
  await wall.getByRole("link", { name: "Cancel" }).click();
  await wall.getByRole("heading", { name: heading }).waitFor();
}
// The status line a form shows while its change is unconfirmed, revealed to be measured, then hidden again.
const revealStatus = (wall: Page, reveal: boolean) => wall.evaluate((reveal) => {
  for (const element of document.querySelectorAll<HTMLElement>("[role=status], [role=status] a")) element.hidden = !reveal;
}, reveal);

/**
 * Every page and state the walk opens, wall and administration, each checked in the same way. A new page, or a new
 * state of one, joins the walk as one entry here.
 */
const entries: Entry[] = [
  // The administrator's pages, from the claim of a new installation.
  { screen: "claim", async arrive({ admin, origin }) {
    await admin.goto(origin);
    await admin.getByRole("heading", { name: "Claim this installation" }).waitFor();
    return admin;
  } },
  { screen: "claim with an error", async arrive({ admin }) {
    await admin.getByLabel("Setup code").fill("incorrect");
    await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
    await admin.getByRole("button", { name: "Create administrator" }).click();
    await admin.getByRole("alert").waitFor();
    return admin;
  } },
  { screen: "sign-in", async arrive({ admin, setupCode }) {
    await admin.getByLabel("Setup code").fill(setupCode);
    await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
    await admin.getByLabel("Household timezone").selectOption("America/Chicago");
    await admin.getByRole("button", { name: "Create administrator" }).click();
    await admin.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
    return admin;
  } },
  { screen: "sign-in with an error", async arrive({ admin }) {
    await admin.getByLabel("Administrator password").fill("not the administrator password");
    await admin.getByRole("button", { name: "Sign in" }).click();
    await admin.getByRole("alert").waitFor();
    return admin;
  } },
  { screen: "household administration", async arrive({ admin }) {
    await signInTestAdministrator(admin);
    return admin;
  } },
  { screen: "household administration with a status message", async arrive({ admin, wall, origin }) {
    await pairWall(admin, wall, origin);
    await allowWallEditing(admin);
    return admin;
  } },
  { screen: "household administration with an error", async arrive({ admin }) {
    await admin.getByLabel("Pairing code").fill("NOT-A-CODE");
    await admin.getByRole("button", { name: "Approve display" }).click();
    await admin.getByRole("alert").waitFor();
    return admin;
  } },

  // The wall display's pages, from a month that spans six weeks.
  { screen: "six-week month view", sizes: { h1: 36, th: 14, ".day-number": 24, "nav a": 16 }, async arrive(walk) {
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
  { screen: "add form", sizes: { h1: 24, label: 14 }, async arrive({ wall }) {
    await wall.getByRole("link", { name: "Next month" }).click();
    await wall.getByRole("heading", { name: "June 2027" }).waitFor();
    await wall.getByRole("link", { name: "Add event" }).click();
    await wall.getByLabel("Title").waitFor();
    return wall;
  } },
  { screen: "add form with its status line", async arrive({ wall }) {
    await revealStatus(wall, true);
    return wall;
  } },
  // The recurrence controls, which the form shows only for the Repeats and Ends that ask for them.
  { screen: "add form for a weekly series", async arrive({ wall }) {
    await revealStatus(wall, false);
    await repeats(wall).selectOption({ label: "Weekly" });
    await wall.getByRole("checkbox", { name: "Monday" }).waitFor();
    return wall;
  } },
  { screen: "add form for a series that ends on a date", async arrive({ wall }) {
    await ends(wall).selectOption({ label: "On a date" });
    await wall.getByLabel("End date", { exact: true }).waitFor();
    return wall;
  } },
  { screen: "add form for a series that ends after a number of occurrences", async arrive({ wall }) {
    await ends(wall).selectOption({ label: "After a number of occurrences" });
    await wall.getByLabel("Number of occurrences", { exact: true }).waitFor();
    return wall;
  } },
  // The all-day fields, which the form shows only for an all-day event: its first day and its last day.
  { screen: "add form for an all-day event", async arrive({ wall }) {
    await repeats(wall).selectOption({ label: "Does not repeat" });
    await wall.getByLabel("Title").fill("Picnic");
    await wall.getByLabel("Event type").selectOption("all-day");
    await lastDay(wall).waitFor();
    assertTouchSized(await target(firstDay(wall)), await target(lastDay(wall)));
    return wall;
  } },
  { screen: "month view", sizes: monthSizes, async arrive({ wall }) {
    await firstDay(wall).fill("2027-06-19");
    await lastDay(wall).fill("2027-06-19");
    await wall.getByLabel("Location").fill("Riverside park");
    await wall.getByLabel("Notes").fill("Bring a blanket");
    await wall.getByRole("button", { name: "Save event" }).click();
    await wall.getByText("Event saved.", { exact: true }).waitFor();
    const eventLink = wall.getByRole("link", { name: "Picnic" });
    await eventLink.waitFor();
    assert.equal(await wall.locator("summary a").count(), 0);
    assert.equal(await disclosure(wall).count(), 1);
    // The visible text stays "Details"; the accessible name says which event it expands.
    assert.equal(await disclosure(wall).innerText(), "Details");
    assert.equal(await labelledName(disclosure(wall)), "Picnic Details");
    const [linkBox, disclosureBox] = [await target(eventLink), await target(disclosure(wall))];
    assertTouchSized(linkBox, disclosureBox);
    assert.ok(disclosureBox.y >= linkBox.y + linkBox.height, "Expected the event link and its disclosure not to overlap");
    assert.equal(await notes(wall).isVisible(), false);
    await assertKeyboardFocusIsVisible(eventLink);
    await assertKeyboardFocusIsVisible(disclosure(wall));
    return wall;
  } },
  { screen: "month view with an event's details open", sizes: monthSizes, async arrive({ wall }) {
    const monthUrl = wall.url();
    await disclosure(wall).press("Enter");
    await notes(wall).waitFor();
    await wall.getByText("Riverside park", { exact: true }).waitFor();
    assert.equal(wall.url(), monthUrl);
    return wall;
  } },
  { screen: "event details", async arrive({ wall }) {
    const monthUrl = wall.url();
    await disclosure(wall).click();
    await notes(wall).waitFor({ state: "hidden" });
    assert.equal(wall.url(), monthUrl);
    await wall.getByRole("link", { name: "Picnic" }).click();
    await wall.getByRole("heading", { name: "Picnic" }).waitFor();
    const [edit, deletion, back] = eventActions(wall);
    const [editBox, deleteBox, backBox] = [await target(edit), await target(deletion), await target(back)];
    assertTouchSized(editBox, deleteBox, backBox);
    const besideGap = deleteBox.x - (editBox.x + editBox.width);
    const belowGap = deleteBox.y - (editBox.y + editBox.height);
    assert.ok(Math.max(besideGap, belowGap) >= 8, "Expected visible spacing between Edit and Delete");
    assert.ok(backBox.y - (deleteBox.y + deleteBox.height) >= 8, "Expected Return to calendar to sit clear of Delete");
    for (const control of [edit, deletion, back]) await assertKeyboardFocusIsVisible(control);
    return wall;
  } },
  { screen: "edit form", async arrive({ wall }) {
    await eventActions(wall)[0].click();
    await wall.getByRole("heading", { name: "Edit event" }).waitFor();
    // The edit form of an all-day event shows its first day and its last day.
    assertTouchSized(await target(firstDay(wall)), await target(lastDay(wall)));
    return wall;
  } },
  { screen: "delete confirmation", async arrive({ wall }) {
    await cancelTo(wall, "Picnic");
    await eventActions(wall)[1].click();
    await wall.getByRole("heading", { name: "Delete event" }).waitFor();
    return wall;
  } },

  // One occurrence of a series: its details with the four actions, its form and its cancellation.
  { screen: "occurrence details", async arrive({ wall }) {
    await cancelTo(wall, "Picnic");
    await eventActions(wall)[2].press("Enter");
    await wall.getByRole("heading", { name: "June 2027" }).waitFor();
    await wall.getByRole("link", { name: "Add event" }).click();
    await wall.getByLabel("Title").fill("Chess club");
    await wall.getByLabel("Start", { exact: true }).fill("2027-06-22T16:00");
    await wall.getByLabel("End", { exact: true }).fill("2027-06-22T17:00");
    await repeats(wall).selectOption({ label: "Daily" });
    await ends(wall).selectOption({ label: "After a number of occurrences" });
    await wall.getByLabel("Number of occurrences", { exact: true }).fill("2");
    await wall.getByRole("button", { name: "Save event" }).click();
    await wall.getByText("Event saved.", { exact: true }).waitFor();
    await wall.getByRole("link", { name: "Chess club" }).first().click();
    await wall.getByRole("heading", { name: "Chess club" }).waitFor();
    const actionBoxes = await Promise.all(occurrenceActions(wall).map(target));
    for (const [index, box] of actionBoxes.entries()) {
      for (const other of actionBoxes.slice(index + 1)) {
        const apart = Math.max(other.x - (box.x + box.width), box.x - (other.x + other.width), other.y - (box.y + box.height), box.y - (other.y + other.height));
        assert.ok(apart >= 8, "Expected visible spacing between the actions of an occurrence");
      }
    }
    for (const control of occurrenceActions(wall)) await assertKeyboardFocusIsVisible(control);
    return wall;
  } },
  { screen: "occurrence form", async arrive({ wall }) {
    await occurrenceActions(wall)[0].click();
    await wall.getByRole("heading", { name: "Edit this occurrence" }).waitFor();
    return wall;
  } },
  { screen: "occurrence cancellation", async arrive({ wall }) {
    await cancelTo(wall, "Chess club");
    await occurrenceActions(wall)[2].click();
    await wall.getByRole("heading", { name: "Delete this occurrence" }).waitFor();
    return wall;
  } },
  // The entire series: its form, with the recurrence controls and the password field, and its deletion confirmation.
  { screen: "series form", async arrive({ wall }) {
    await cancelTo(wall, "Chess club");
    await occurrenceActions(wall)[1].click();
    await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
    await assertKeyboardFocusIsVisible(wall.getByLabel("Administrator password"));
    return wall;
  } },
  { screen: "series form for a weekly series that ends on a date", async arrive({ wall }) {
    await repeats(wall).selectOption({ label: "Weekly" });
    await wall.getByRole("checkbox", { name: "Monday" }).waitFor();
    await ends(wall).selectOption({ label: "On a date" });
    await wall.getByLabel("End date", { exact: true }).waitFor();
    return wall;
  } },
  { screen: "series deletion confirmation", async arrive({ wall }) {
    await cancelTo(wall, "Chess club");
    await occurrenceActions(wall)[3].click();
    await wall.getByRole("heading", { name: "Delete entire series" }).waitFor();
    return wall;
  } },
  // The review of the recurrence exceptions a series edit leaves unmatched: this occurrence is cancelled, and the
  // series is then drafted as an event that does not repeat. The review asks for the password, so none is needed here.
  { screen: "series review", async arrive({ wall }) {
    await cancelTo(wall, "Chess club");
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
    await assertKeyboardFocusIsVisible(wall.getByLabel("Administrator password"));
    // The review's Cancel is a button, which returns to the series form with the draft: it is seen focused as a link is.
    await assertKeyboardFocusIsVisible(wall.getByRole("button", { name: "Cancel", exact: true }));
    return wall;
  } },
  { screen: "series form after the review's Cancel", async arrive({ wall }) {
    await wall.getByRole("button", { name: "Cancel", exact: true }).click();
    await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
    assert.equal(await repeats(wall).inputValue(), "none");
    return wall;
  } },

  // The disconnected calendar page, which carries the stylesheet itself: it is drawn as the live month view is.
  { screen: "disconnected calendar page", sizes: { h1: 36, ".events summary": 16, ".event-timing": 14, th: 14, ".day-number": 24, ".retry": 16 },
    async arrive({ wall, display }) {
      await cancelTo(wall, "Chess club");
      await eventActions(wall)[2].press("Enter");
      await wall.getByRole("heading", { name: "June 2027" }).waitFor();
      await display.setOffline(true);
      await wall.getByText("Disconnected · Read-only").waitFor({ timeout: 25_000 });
      await wall.getByText("Picnic", { exact: true }).waitFor();
      assert.equal(await wall.getByRole("link", { name: "Picnic" }).count(), 0);
      assert.equal(await notes(wall).isVisible(), false);
      return wall;
    } },
  { screen: "disconnected calendar page with an event's details open", sizes: { ".events summary": 16 }, async arrive({ wall }) {
    await disclosure(wall).press("Enter");
    await notes(wall).waitFor();
    await wall.getByText("Riverside park", { exact: true }).waitFor();
    return wall;
  } },

  // A browser that is not a paired wall display: the administrator's.
  { screen: "display access required", async arrive(walk) {
    walk.unpaired = await walk.admin.context().newPage();
    await walk.unpaired.goto(walk.origin + "/wall/calendar");
    await walk.unpaired.getByRole("heading", { name: "Display access required" }).waitFor();
    return walk.unpaired;
  } },
  { screen: "connect", async arrive({ unpaired, origin }) {
    assert.ok(unpaired);
    await unpaired.goto(origin + "/wall");
    await unpaired.getByLabel("Server URL").fill(origin);
    return unpaired;
  } },
  { screen: "pairing code", async arrive({ unpaired }) {
    assert.ok(unpaired);
    await unpaired.getByRole("button", { name: "Connect display" }).click();
    await unpaired.getByRole("heading", { name: "Pair this wall display" }).waitFor();
    return unpaired;
  } },
];

/**
 * Opens every entry in Firefox at 1920 x 1080, in browsers set up with `preferences`, and checks each as the browser
 * drew it: every control touch sized, text at its role's size and nothing scrolling sideways, nothing moving under
 * reduced motion, text and boundary contrast, and the theme the colour-scheme preference asks for. Another
 * colour-scheme preference is one more call.
 */
async function walkEveryEntry(t: TestContext, preferences: BrowserPreferences) {
  const walk: Walk = await unclaimedHousehold(t, { viewport: referenceScreen, ...preferences });
  for (const entry of entries) {
    const page = await entry.arrive(walk);
    await assertTheme(page, entry.screen, preferences);
    await assertEveryControlIsTouchSized(page, entry.screen);
    await assertReadableAndStill(page, entry.screen, entry.sizes ?? {}, preferences);
    await assertRenderedContrast(page, entry.screen);
  }
  assert.deepEqual(smallerForAReason.filter((entry) => !reasonsUsed.has(entry)), [], "Expected every stated reason to still be needed");
}

test("every page and state the walk opens, wall and administration, has touch-sized controls, text at its role's size, no sideways scrolling, and the contrast WCAG 2.2 AA asks of what the browser drew", { timeout: 180_000 }, async (t) => {
  await walkEveryEntry(t, {});
});

test("in a browser that asks for a dark colour scheme, every page and state the walk opens is drawn in the dark theme, with touch-sized controls, text at its role's size, no sideways scrolling, and the contrast WCAG 2.2 AA asks of what the browser drew", { timeout: 180_000 }, async (t) => {
  await walkEveryEntry(t, { colorScheme: "dark" });
});

test("the measurement of rendered contrast fails a text or a boundary drawn below its ratio, with text on glass measured over the darkest backdrop the material declares", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-contrast-browser-"));
  const certificates = testCertificates(directory);
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let browser: Awaited<ReturnType<typeof launchTrustedFirefox>> | undefined;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  server = await startAdministrationServer({ directory: join(directory, "data"), host: "127.0.0.1", port: 0, ...certificates });
  browser = await launchTrustedFirefox(join(directory, "firefox"), certificates.caPath, { viewport: referenceScreen });
  const page = await browser.newPage();
  await page.goto(server.origin);
  await page.getByRole("heading", { name: "Claim this installation" }).waitFor();
  assert.deepEqual((await measureContrast(page)).short, []);

  // Rules no pairing declares, set through the page's own style object, which its policy allows: help text in the
  // divider colour, a field bounded by the divider colour, and the brand mark on glass in the accent colour, which
  // reaches 4.5:1 over the lightest backdrop glass declares but not over the darkest.
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".help")!.style.color = "var(--color-border)";
    document.querySelector<HTMLElement>("input[name=setupCode]")!.style.borderColor = "var(--color-border)";
    document.querySelector<HTMLElement>(".brand")!.style.color = "var(--color-accent)";
  });
  const { short } = await measureContrast(page);
  assert.deepEqual(short.map(({ element, what, needs }) => ({ element, what, needs })), [
    { element: 'p.brand "OpenSkyframe"', what: "text", needs: 4.5 },
    { element: 'div.help "Use at least 15 characters."', what: "text", needs: 4.5 },
    { element: 'input "Setup code"', what: "boundary", needs: 3 },
  ]);
  // Over the darkest backdrop, as the declaration computes it; over what lies under the mark here it would pass.
  const overDarkest = contrast(themes.light["color.accent"], materialExtremes("glass", "light")[1]);
  assert.ok(Math.abs(short[0].ratio - overDarkest) < 0.05, `Expected ${overDarkest.toFixed(2)}:1, got ${short[0].ratio}:1`);
  assert.ok(short[1].ratio < 1.5, `Expected the divider colour far below 4.5:1, got ${short[1].ratio}`);
  assert.ok(short[2].ratio < 1.5, `Expected the divider colour far below 3:1, got ${short[2].ratio}`);
  assert.deepEqual(describeShortContrast("claim", short.slice(0, 1)), [`claim: the text of p.brand "OpenSkyframe" is ${short[0].ratio}:1, needs 4.5:1`]);
});
