import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

// DESIGN.md §6 prefers 48 x 48 CSS px for frequent controls.
const minimumTarget = 48;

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
const smallerForAReason: { screen: string; control: string; reason: string }[] = [
  {
    screen: "profiles page", control: 'input ""',
    reason: "Each colour's radio button of the add form is drawn at 24 px inside its label, which is at least 48 px high and as wide as its column, and pressing anywhere on the label chooses the colour.",
  },
];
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

// What the shared stylesheet gives a page at 1920 x 1080, read from what the browser computed: text at the sizes
// DESIGN.md §6 sets, nothing cut off sideways, and nothing that moves for a browser that asks for reduced motion.
async function assertReadableAndStill(page: Page, screen: string, sizes: Record<string, number>) {
  const measured = await page.evaluate((selectors) => ({
    sizes: Object.fromEntries(selectors.map((selector) => {
      const element = [...document.querySelectorAll<HTMLElement>(selector)].find((candidate) => candidate.checkVisibility());
      return [selector, element ? parseFloat(getComputedStyle(element).fontSize) : 0];
    })),
    scrollsSideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }), Object.keys(sizes));
  for (const [selector, atLeast] of Object.entries(sizes)) {
    assert.ok(measured.sizes[selector] >= atLeast, `${screen}: expected ${selector} at least ${atLeast}px, got ${measured.sizes[selector]}px`);
  }
  assert.equal(measured.scrollsSideways, false, `${screen} scrolls sideways`);
  const moving = () => page.evaluate(() => [...document.querySelectorAll("*")].filter((element) => {
    const style = getComputedStyle(element);
    return style.transitionDuration.split(",").some((duration) => parseFloat(duration) > 0) || style.animationName !== "none";
  }).length);
  assert.ok(await moving() > 0, `${screen}: expected controls to answer a press with a short transition`);
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await moving(), 0, `${screen}: expected nothing to move with reduced motion`);
  await page.emulateMedia({ reducedMotion: null });
}

test("opening, expanding, editing and deleting an event are separate touch targets, and every control on each kind of wall page is touch sized", { timeout: 120_000 }, async (t) => {
  // A stand-in for a component that refuses to delete Teen, so that a refused deletion confirmation is measured too.
  const refusesTeen = ({ name }: { name: string }) => name === "Teen" ? "Teen has a chore that is not archived." : undefined;
  const { admin, wall: paired, origin, display } = await pairedEditingWall(t, { profileDeletionChecks: [refusesTeen] });
  // Two household profiles, so that the add form and the edit form offer them and the month view shows their labels.
  await admin.goto(origin + "/admin/profiles");
  for (const name of ["Parent", "Teen"]) {
    await admin.getByLabel("Name", { exact: true }).fill(name);
    await admin.getByRole("button", { name: "Add profile" }).click();
    await admin.getByRole("link", { name: `Edit ${name}` }).waitFor();
  }
  // The profiles page with each profile's Edit, Move and Delete controls. A profile is moved by keyboard, with no
  // drag: Teen earlier with Enter, and back later with Space.
  await admin.setViewportSize({ width: 1920, height: 1080 });
  const profileOrder = () => admin.locator(".profiles .profile-label").allInnerTexts();
  await assertEveryControlIsTouchSized(admin, "profiles page");
  await assertKeyboardFocusIsVisible(admin.getByRole("button", { name: "Move earlier: Teen" }));
  await admin.keyboard.press("Enter");
  await admin.getByRole("button", { name: "Move earlier: Parent" }).waitFor();
  assert.deepEqual(await profileOrder(), ["Teen", "Parent"]);
  await assertEveryControlIsTouchSized(admin, "profiles page");
  await admin.getByRole("button", { name: "Move later: Teen" }).focus();
  await admin.keyboard.press("Space");
  await admin.getByRole("button", { name: "Move earlier: Teen" }).waitFor();
  assert.deepEqual(await profileOrder(), ["Parent", "Teen"]);
  // A deletion confirmation, and one a check refuses, each left by its way back.
  await admin.getByRole("link", { name: "Delete Parent" }).click();
  await admin.getByRole("heading", { name: "Delete Parent" }).waitFor();
  await assertEveryControlIsTouchSized(admin, "profile deletion confirmation");
  await assertKeyboardFocusIsVisible(admin.getByRole("button", { name: "Delete Parent" }));
  await admin.getByRole("link", { name: "Cancel" }).click();
  await admin.getByRole("link", { name: "Delete Teen" }).click();
  await admin.getByRole("heading", { name: "Delete Teen" }).waitFor();
  await admin.getByText("Teen has a chore that is not archived.").waitFor();
  assert.equal(await admin.getByRole("button", { name: "Delete Teen" }).count(), 0);
  await assertEveryControlIsTouchSized(admin, "profile deletion confirmation refused by a check");
  await admin.getByRole("link", { name: "Return to household profiles" }).click();
  await admin.getByRole("link", { name: "Edit Teen" }).waitFor();
  const june = origin + "/wall/calendar?month=2027-06";
  // The paired page is a live month view, so June opens in a new page (see replaceWithNewPage).
  const wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(june);
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").waitFor();
  const profiles = wall.getByRole("group", { name: "For", exact: true });
  const parent = profiles.getByRole("checkbox", { name: "Parent", exact: true });
  const teen = profiles.getByRole("checkbox", { name: "Teen", exact: true });
  assertTouchSized(await target(parent), await target(teen));
  await assertKeyboardFocusIsVisible(parent);
  await assertEveryControlIsTouchSized(wall, "add form");
  // The form as it is refused over a profile the household does not have: the group is described by the error line.
  await parent.evaluate((checkbox: HTMLInputElement) => { checkbox.value = "00000000-0000-4000-8000-000000000000"; });
  await parent.check();
  await teen.check();
  await wall.getByLabel("Title").fill("Refused");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("alert").filter({ hasText: "was removed from the household" }).waitFor();
  assert.deepEqual([await parent.isChecked(), await teen.isChecked()], [false, true]);
  const describedBy = await profiles.getAttribute("aria-describedby");
  assert.equal(await wall.locator(`[id="${describedBy}"]`).getAttribute("role"), "alert");
  await assertEveryControlIsTouchSized(wall, "add form refused over a removed profile");
  await wall.getByRole("link", { name: "Cancel" }).click();
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").waitFor();
  await assertReadableAndStill(wall, "add form", { h1: 24, label: 14, input: 16, button: 16 });
  // The status line a form shows while its change is unconfirmed, revealed here to be measured, then hidden again.
  const revealStatus = (reveal: boolean) => wall.evaluate((reveal) => {
    for (const element of document.querySelectorAll<HTMLElement>("[role=status], [role=status] a")) element.hidden = !reveal;
  }, reveal);
  await revealStatus(true);
  await assertEveryControlIsTouchSized(wall, "add form with its status line");
  await revealStatus(false);
  // The recurrence controls, which the form shows only for the Repeats and Ends that ask for them.
  const repeats = wall.getByRole("combobox", { name: "Repeats", exact: true });
  const ends = wall.getByRole("combobox", { name: "Ends", exact: true });
  await repeats.selectOption({ label: "Weekly" });
  await wall.getByRole("checkbox", { name: "Monday" }).waitFor();
  await assertEveryControlIsTouchSized(wall, "add form for a weekly series");
  await ends.selectOption({ label: "On a date" });
  await wall.getByLabel("End date", { exact: true }).waitFor();
  await assertEveryControlIsTouchSized(wall, "add form for a series that ends on a date");
  await ends.selectOption({ label: "After a number of occurrences" });
  await wall.getByLabel("Number of occurrences", { exact: true }).waitFor();
  await assertEveryControlIsTouchSized(wall, "add form for a series that ends after a number of occurrences");
  await repeats.selectOption({ label: "Does not repeat" });
  await wall.getByLabel("Title").fill("Picnic");
  await wall.getByLabel("Event type").selectOption("all-day");
  // The all-day fields, which the form shows only for an all-day event: its first day and its last day.
  const firstDay = wall.getByLabel("First day", { exact: true });
  const lastDay = wall.getByLabel("Last day", { exact: true });
  await lastDay.waitFor();
  assertTouchSized(await target(firstDay), await target(lastDay));
  await assertEveryControlIsTouchSized(wall, "add form for an all-day event");
  await firstDay.fill("2027-06-19");
  await lastDay.fill("2027-06-19");
  await parent.check();
  await teen.check();
  await wall.getByLabel("Location").fill("Riverside park");
  await wall.getByLabel("Notes").fill("Bring a blanket");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByText("Event saved.", { exact: true }).waitFor();

  const eventLink = wall.getByRole("link", { name: "Picnic" });
  const disclosure = wall.locator(".events summary");
  const notes = wall.getByText("Bring a blanket", { exact: true });
  await eventLink.waitFor();
  // The card's profile labels, under its link and over its disclosure, are text and no control.
  const labels = wall.getByRole("list", { name: "For", exact: true });
  assert.deepEqual(await labels.getByRole("listitem").allInnerTexts(), ["Parent", "Teen"]);
  const monthUrl = wall.url();
  assert.equal(await wall.locator("summary a").count(), 0);
  assert.equal(await disclosure.count(), 1);
  // The visible text stays "Details"; the accessible name says which event it expands.
  assert.equal(await disclosure.innerText(), "Details");
  assert.equal(await labelledName(disclosure), "Picnic Details");
  const [linkBox, disclosureBox] = [await target(eventLink), await target(disclosure)];
  assertTouchSized(linkBox, disclosureBox);
  assert.ok(disclosureBox.y >= linkBox.y + linkBox.height, "Expected the event link and its disclosure not to overlap");
  assert.equal(await notes.isVisible(), false);
  await assertEveryControlIsTouchSized(wall, "month view");
  // The month's name takes the 36-48 px size; event text is at least 16 px and weekday headings at least 14 px.
  await assertReadableAndStill(wall, "month view", { h1: 36, ".events a": 16, ".event-timing": 14, ".profile-label": 14, th: 14, ".day-number": 24, "nav a": 16 });
  await assertKeyboardFocusIsVisible(eventLink);
  await assertKeyboardFocusIsVisible(disclosure);
  await disclosure.press("Enter");
  await notes.waitFor();
  await wall.getByText("Riverside park", { exact: true }).waitFor();
  assert.equal(wall.url(), monthUrl);
  await assertEveryControlIsTouchSized(wall, "month view");
  await disclosure.click();
  await notes.waitFor({ state: "hidden" });
  assert.equal(wall.url(), monthUrl);
  // The month view has the profile filter bar, measured above with nothing hidden: a button for each profile and one
  // for events with no profile. With a profile hidden it also has Show everyone, and the words that say what is hidden.
  const filter = wall.getByRole("form", { name: "Profile filter" });
  assert.deepEqual(await filter.getByRole("button").allInnerTexts(), ["Parent", "Teen", "No profile"]);
  await filter.getByRole("button", { name: "Hide events for Teen" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor();
  assert.deepEqual(await filter.getByRole("button").count(), 4);
  await assertEveryControlIsTouchSized(wall, "month view with a profile hidden");
  await filter.getByRole("button", { name: "Show everyone" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor({ state: "detached" });
  await eventLink.waitFor();

  await eventLink.click();
  await wall.getByRole("heading", { name: "Picnic" }).waitFor();
  const edit = wall.getByRole("link", { name: "Edit", exact: true });
  const deletion = wall.getByRole("link", { name: "Delete", exact: true });
  const back = wall.getByRole("link", { name: "Return to calendar" });
  const [editBox, deleteBox, backBox] = [await target(edit), await target(deletion), await target(back)];
  assertTouchSized(editBox, deleteBox, backBox);
  const besideGap = deleteBox.x - (editBox.x + editBox.width);
  const belowGap = deleteBox.y - (editBox.y + editBox.height);
  assert.ok(Math.max(besideGap, belowGap) >= 8, "Expected visible spacing between Edit and Delete");
  assert.ok(backBox.y - (deleteBox.y + deleteBox.height) >= 8, "Expected Return to calendar to sit clear of Delete");
  await assertEveryControlIsTouchSized(wall, "event details");
  for (const control of [edit, deletion, back]) await assertKeyboardFocusIsVisible(control);
  for (const [link, heading, screen] of [[edit, "Edit event", "edit form"], [deletion, "Delete event", "delete confirmation"]] as const) {
    await link.click();
    await wall.getByRole("heading", { name: heading }).waitFor();
    // The edit form of an all-day event shows its first day and its last day.
    if (screen === "edit form") {
      assertTouchSized(await target(firstDay), await target(lastDay), await target(parent), await target(teen));
      assert.deepEqual([await parent.isChecked(), await teen.isChecked()], [true, true]);
    }
    await assertEveryControlIsTouchSized(wall, screen);
    await wall.getByRole("link", { name: "Cancel" }).click();
    await wall.getByRole("heading", { name: "Picnic" }).waitFor();
  }
  await back.press("Enter");
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();

  // One occurrence of a series: its details with the four actions, its form and its cancellation.
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByLabel("Title").fill("Chess club");
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-22T16:00");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-22T17:00");
  await repeats.selectOption({ label: "Daily" });
  await ends.selectOption({ label: "After a number of occurrences" });
  await wall.getByLabel("Number of occurrences", { exact: true }).fill("2");
  // The series is for Teen, so that the occurrence form and the series form are opened with a profile ticked.
  await teen.check();
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByText("Event saved.", { exact: true }).waitFor();
  await wall.getByRole("link", { name: "Chess club" }).first().click();
  await wall.getByRole("heading", { name: "Chess club" }).waitFor();
  await assertEveryControlIsTouchSized(wall, "occurrence details");
  const occurrenceActions = ["Edit this occurrence", "Edit entire series", "Delete this occurrence", "Delete entire series"]
    .map((name) => wall.getByRole("link", { name, exact: true }));
  const actionBoxes = await Promise.all(occurrenceActions.map(target));
  for (const [index, box] of actionBoxes.entries()) {
    for (const other of actionBoxes.slice(index + 1)) {
      const apart = Math.max(other.x - (box.x + box.width), box.x - (other.x + other.width), other.y - (box.y + box.height), box.y - (other.y + other.height));
      assert.ok(apart >= 8, "Expected visible spacing between the actions of an occurrence");
    }
  }
  for (const control of occurrenceActions) await assertKeyboardFocusIsVisible(control);
  for (const [link, heading, screen] of [
    [occurrenceActions[0], "Edit this occurrence", "occurrence form"], [occurrenceActions[2], "Delete this occurrence", "occurrence cancellation"],
  ] as const) {
    await link.click();
    await wall.getByRole("heading", { name: heading }).waitFor();
    // The occurrence form has the profile checkboxes, ticked as its series is.
    if (screen === "occurrence form") {
      assertTouchSized(await target(parent), await target(teen));
      assert.deepEqual([await parent.isChecked(), await teen.isChecked()], [false, true]);
      await assertKeyboardFocusIsVisible(parent);
    }
    await assertEveryControlIsTouchSized(wall, screen);
    await wall.getByRole("link", { name: "Cancel" }).click();
    await wall.getByRole("heading", { name: "Chess club" }).waitFor();
  }
  // The entire series: its form, with the recurrence controls and the password field, and its deletion confirmation.
  await occurrenceActions[1].click();
  await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
  // The series form has the profile checkboxes too, ticked as the series is.
  assertTouchSized(await target(parent), await target(teen));
  assert.deepEqual([await parent.isChecked(), await teen.isChecked()], [false, true]);
  await assertEveryControlIsTouchSized(wall, "series form");
  await assertKeyboardFocusIsVisible(wall.getByLabel("Administrator password"));
  await repeats.selectOption({ label: "Weekly" });
  await wall.getByRole("checkbox", { name: "Monday" }).waitFor();
  await ends.selectOption({ label: "On a date" });
  await wall.getByLabel("End date", { exact: true }).waitFor();
  await assertEveryControlIsTouchSized(wall, "series form for a weekly series that ends on a date");
  await wall.getByRole("link", { name: "Cancel" }).click();
  await wall.getByRole("heading", { name: "Chess club" }).waitFor();
  await occurrenceActions[3].click();
  await wall.getByRole("heading", { name: "Delete entire series" }).waitFor();
  await assertEveryControlIsTouchSized(wall, "series deletion confirmation");
  await wall.getByRole("link", { name: "Cancel" }).click();
  await wall.getByRole("heading", { name: "Chess club" }).waitFor();
  // The review of the recurrence exceptions a series edit leaves unmatched: this occurrence is cancelled, and the
  // series is then drafted as an event that does not repeat. The review asks for the password, so none is needed here.
  await occurrenceActions[2].click();
  await wall.getByRole("button", { name: "Delete occurrence" }).click();
  await wall.getByText("Occurrence cancelled.", { exact: true }).waitFor();
  await wall.getByRole("link", { name: "Chess club" }).click();
  await occurrenceActions[1].click();
  await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
  await repeats.selectOption({ label: "Does not repeat" });
  await wall.getByLabel("Administrator password").fill("not checked before the review");
  await wall.getByRole("button", { name: "Save series" }).click();
  await wall.getByRole("heading", { name: "Review occurrences this edit removes" }).waitFor();
  await assertEveryControlIsTouchSized(wall, "series review");
  await assertKeyboardFocusIsVisible(wall.getByLabel("Administrator password"));
  // The review's Cancel is a button, which returns to the series form with the draft: it is seen focused as a link is.
  await assertKeyboardFocusIsVisible(wall.getByRole("button", { name: "Cancel", exact: true }));
  await wall.getByRole("button", { name: "Cancel", exact: true }).click();
  await wall.getByRole("heading", { name: "Edit entire series" }).waitFor();
  assert.equal(await repeats.inputValue(), "none");
  await assertEveryControlIsTouchSized(wall, "series form after the review's Cancel");
  await wall.getByRole("link", { name: "Cancel" }).click();
  await wall.getByRole("heading", { name: "Chess club" }).waitFor();
  await back.press("Enter");
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();

  await display.setOffline(true);
  await wall.getByText("Disconnected · Read-only").waitFor({ timeout: 25_000 });
  await wall.getByText("Picnic", { exact: true }).waitFor();
  assert.equal(await wall.getByRole("link", { name: "Picnic" }).count(), 0);
  assert.deepEqual(await labels.first().getByRole("listitem").allInnerTexts(), ["Parent", "Teen"]);
  await assertEveryControlIsTouchSized(wall, "disconnected calendar page");
  // The disconnected calendar page carries the stylesheet itself, and its policy lets the browser apply it: it is drawn as the live month view is.
  await assertReadableAndStill(wall, "disconnected calendar page", { h1: 36, ".events summary": 16, ".event-timing": 14, th: 14, ".day-number": 24, ".retry": 16 });
  assert.equal(await notes.isVisible(), false);
  await disclosure.press("Enter");
  await notes.waitFor();
  await wall.getByText("Riverside park", { exact: true }).waitFor();
  await assertEveryControlIsTouchSized(wall, "disconnected calendar page");

  // A browser that is not a paired wall display: the administrator's.
  const unpaired = await admin.context().newPage();
  await unpaired.setViewportSize({ width: 1920, height: 1080 });
  await unpaired.goto(origin + "/wall/calendar");
  await unpaired.getByRole("heading", { name: "Display access required" }).waitFor();
  await assertEveryControlIsTouchSized(unpaired, "display access required");
  await unpaired.goto(origin + "/wall");
  await unpaired.getByLabel("Server URL").fill(origin);
  await assertEveryControlIsTouchSized(unpaired, "connect");
  await unpaired.getByRole("button", { name: "Connect display" }).click();
  await unpaired.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  await assertEveryControlIsTouchSized(unpaired, "pairing code");

  assert.deepEqual(smallerForAReason.filter((entry) => !reasonsUsed.has(entry)), [], "Expected every stated reason to still be needed");
});
