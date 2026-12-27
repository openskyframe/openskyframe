// The panel an event is added, edited or deleted in, over its calendar (#353), in Firefox: what is on screen, where focus
// is, how the panel closes and what is there again when it opens.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { allowWallEditing, pairedEditingWall, replaceWithNewPage, setWallAppearance, tabTo, unclaimedHousehold, claimHousehold } from "./support.ts";

const june = "/wall/calendar?month=2027-06";
const wallScreen = { width: 1920, height: 1080 };
const dialog = (wall: Page, name: string) => wall.getByRole("dialog", { name, exact: true });
const calendarShown = (wall: Page) => wall.locator("[data-paired-calendar]").waitFor();
const focused = (control: Locator) => control.evaluate((element) => element === document.activeElement);

async function openAdd(wall: Page) {
  await wall.getByRole("link", { name: "Add event" }).click();
  await dialog(wall, "Add event").waitFor();
  await wall.getByLabel("Title").waitFor();
}

async function addEvent(wall: Page, title: string, day: string) {
  await openAdd(wall);
  await wall.getByLabel("Title").fill(title);
  await wall.getByLabel("Start", { exact: true }).fill(`${day}T10:00`);
  await wall.getByLabel("End", { exact: true }).fill(`${day}T11:00`);
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
}

/** Where the panel, its heading, its fields and its buttons are, and the window. */
function geometry(wall: Page) {
  return wall.evaluate(() => {
    const box = (selector: string) => {
      const { top, bottom, left, right } = document.querySelector(selector)!.getBoundingClientRect();
      return { top, bottom, left, right };
    };
    const [panel, heading, fields, save] = ["main > section", "main h1", ".panel-fields", ".panel-fields + button"].map(box);
    return { panel, heading, fields, save, width: innerWidth, height: innerHeight };
  });
}

function assertInPlace({ panel, heading, fields, save, width, height }: Awaited<ReturnType<typeof geometry>>, what: string) {
  assert.ok(panel.top >= 0 && panel.bottom <= height && panel.left >= 0 && panel.right <= width, `${what}: the panel is on screen: ${JSON.stringify(panel)}`);
  assert.ok(Math.abs(panel.left - (width - panel.right)) <= 1 && Math.abs(panel.top - (height - panel.bottom)) <= 1, `${what}: the panel is centred: ${JSON.stringify(panel)}`);
  assert.ok(heading.top >= panel.top && heading.bottom <= fields.top, `${what}: the heading is above the fields`);
  assert.ok(save.top >= fields.bottom && save.bottom <= panel.bottom, `${what}: the buttons are below the fields`);
  assert.ok(fields.bottom - fields.top >= 120, `${what}: ${fields.bottom - fields.top} px are left for the fields`);
}

test("adding, editing and deleting an event each open as a panel over the blurred calendar they were opened from, whose heading and buttons stay as the fields scroll, on each size of screen and above an on-screen keyboard", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  await calendarShown(wall);
  await addEvent(wall, "Dentist", "2027-06-09");
  const entry = wall.getByRole("link", { name: "Dentist" });
  const opened: [string, () => Promise<unknown>][] = [
    ["Add event", () => openAdd(wall)],
    ["Edit event", async () => { await entry.click(); await wall.getByRole("link", { name: "Edit", exact: true }).click(); }],
    ["Delete event", async () => { await entry.click(); await wall.getByRole("link", { name: "Delete", exact: true }).click(); }],
  ];
  for (const [name, open] of opened) {
    await open();
    await dialog(wall, name).waitFor();
    await wall.locator(".panel-fields").waitFor();
    const behind = await wall.locator("[data-calendar-behind]").evaluate((frame) => ({
      words: frame.textContent, filter: getComputedStyle(frame).filter, inert: frame.matches("[inert]"),
      box: frame.getBoundingClientRect().toJSON() as { width: number; height: number },
    }));
    assert.match(behind.words ?? "", /June 2027[\s\S]*Dentist/, name);
    assert.deepEqual([behind.filter, behind.inert, behind.box.width, behind.box.height], ["blur(18px)", true, 1920, 1080], name);
    if (name === "Delete event") {
      const { panel, height } = await geometry(wall);
      assert.ok(Math.abs(panel.top - (height - panel.bottom)) <= 1);
    } else {
      for (const [width, height] of [[1920, 1080], [1080, 1920], [1280, 720], [1920, 540], [1280, 360]]) {
        await wall.setViewportSize({ width, height });
        const before = await geometry(wall);
        assertInPlace(before, `${name} at ${width} x ${height}`);
        await wall.locator(".panel-fields").evaluate((fields) => { fields.scrollTop = fields.scrollHeight; });
        const after = await geometry(wall);
        assert.deepEqual([after.heading, after.save], [before.heading, before.save], `${name} at ${width} x ${height}`);
        await wall.locator(".panel-fields").evaluate((fields) => { fields.scrollTop = 0; });
      }
      await wall.setViewportSize(wallScreen);
    }
    await wall.keyboard.press("Escape");
    await calendarShown(wall);
    assert.equal(wall.url(), origin + june, name);
  }
});

test("Escape or a press outside the panel closes it and keeps what was typed, a press that began in it does not close it, and Cancel discards it", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  const title = wall.getByLabel("Title");
  await openAdd(wall);
  await title.fill("Swim class");
  await wall.getByLabel("Event type").selectOption("all-day");
  await wall.getByLabel("Repeats").selectOption("weekly");
  await wall.keyboard.press("Escape");
  await calendarShown(wall);
  assert.equal(wall.url(), origin + june);

  await openAdd(wall);
  assert.equal(await title.inputValue(), "Swim class");
  assert.equal(await wall.getByLabel("Event type").inputValue(), "all-day");
  // The fields that belong to what was chosen are there with it.
  await wall.getByLabel("First day", { exact: true }).waitFor();
  await wall.locator('select[name="ends"]').waitFor();
  const box = await title.boundingBox();
  assert.ok(box);
  await wall.mouse.move(box.x + 20, box.y + 20);
  await wall.mouse.down();
  await wall.mouse.move(40, 500);
  await wall.mouse.up();
  await wall.waitForTimeout(300);
  await title.waitFor();
  await title.fill("Swim class at the lake");
  await wall.mouse.click(40, 500);
  await calendarShown(wall);

  await openAdd(wall);
  assert.equal(await title.inputValue(), "Swim class at the lake");
  await wall.getByRole("link", { name: "Cancel" }).click();
  await calendarShown(wall);
  await openAdd(wall);
  assert.equal(await title.inputValue(), "");
  // Nothing was typed, and nothing is kept.
  await wall.keyboard.press("Escape");
  await calendarShown(wall);
  assert.equal(await wall.evaluate(() => sessionStorage.getItem("openskyframe.wall.eventDrafts")), null);
});

test("focus moves into the panel and goes round in it, and returns to the control the panel was opened with", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  await calendarShown(wall);
  await addEvent(wall, "Dentist", "2027-06-09");
  const add = wall.getByRole("link", { name: "Add event" });
  assert.ok(await focused(add), "After a new event is saved, Add event has focus");
  await openAdd(wall);
  // The heading, so that a touch screen shows no keyboard before a field is pressed.
  assert.ok(await focused(wall.getByRole("heading", { name: "Add event" })));
  const seen = new Set<string>();
  for (let step = 0; step < 40; step++) {
    await wall.keyboard.press("Tab");
    seen.add(await wall.evaluate(() => {
      const at = document.activeElement!;
      return at === document.body || at === document.documentElement ? "the window" : at.closest("main[data-event-panel]") ? "the panel" : `outside: ${at.outerHTML}`;
    }));
  }
  assert.deepEqual([...seen].filter((where) => where.startsWith("outside")), []);
  assert.ok(seen.has("the panel"));
  await wall.keyboard.press("Escape");
  await calendarShown(wall);
  await wall.waitForFunction(() => document.activeElement?.matches("a.add-event:focus-visible"));

  const entry = wall.getByRole("link", { name: "Dentist" });
  await entry.click();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await wall.getByLabel("Title").waitFor();
  await wall.mouse.click(40, 500);
  await calendarShown(wall);
  await wall.waitForFunction(() => document.activeElement?.textContent?.includes("Dentist") && !document.activeElement.matches(":focus-visible"));
});

test("closing the panel and saving in it leave the calendar where it was scrolled to, at the view and date it was opened from", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  const week = origin + "/wall/calendar?view=week&date=2027-06-09";
  const wall = await replaceWithNewPage(paired, week);
  await calendarShown(wall);
  const scrolled = () => wall.locator(".week-view").evaluate((view) => view.scrollTop);
  const place = await wall.locator(".week-view").evaluate((view) => {
    view.scrollTop = view.scrollHeight;
    return view.scrollTop;
  });
  assert.ok(place > 100, `the week scrolls ${place} px`);
  await openAdd(wall);
  assert.equal(await scrolled(), place, "behind the panel");
  await wall.keyboard.press("Escape");
  await calendarShown(wall);
  assert.equal(wall.url(), week);
  assert.equal(await scrolled(), place, "once it is closed");
});

test("a calendar that is changed to busy only takes its titles from behind an open panel, and a revoked pairing takes the panel and the calendar away", { timeout: 90_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  await calendarShown(wall);
  await addEvent(wall, "Dentist", "2027-06-09");
  await openAdd(wall);
  await wall.getByLabel("Title").fill("Typed");
  const behind = wall.locator("[data-calendar-behind]");
  assert.match(await behind.textContent() ?? "", /Dentist/);
  await admin.getByLabel("Calendar visibility").selectOption("busy-only");
  await admin.getByRole("button", { name: "Save calendar settings" }).click();
  await admin.getByRole("status").filter({ hasText: "Calendar settings saved." }).waitFor();
  await wall.waitForFunction(() => !document.querySelector("[data-calendar-behind]")?.textContent?.includes("Dentist"), undefined, { timeout: 20_000 });
  assert.match(await behind.textContent() ?? "", /June 2027/);
  assert.equal(await wall.getByLabel("Title").inputValue(), "Typed");

  await admin.getByRole("button", { name: /^Revoke/ }).first().click();
  await wall.getByRole("heading", { name: "Display access required" }).or(wall.getByRole("heading", { name: "Connect this wall display" })).waitFor({ timeout: 20_000 });
  assert.equal(await wall.evaluate(() => sessionStorage.getItem("openskyframe.wall.eventDrafts")), null);
});

test("with reduced effects the panel is opaque and the plain background covers the calendar, whose text does not show through", { timeout: 60_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  await setWallAppearance(admin, 1, { effects: "reduced" });
  const wall = await replaceWithNewPage(paired, origin + june);
  await openAdd(wall);
  const drawn = await wall.evaluate(() => {
    const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
    return { panel: style("main > section").backgroundColor, backdrop: style(".sheet").backgroundColor, filter: style("[data-calendar-behind]").filter };
  });
  assert.deepEqual(drawn, { panel: "rgb(250, 252, 255)", backdrop: "rgb(231, 238, 245)", filter: "none" });
  // The same picture with the calendar and without it: none of it is seen.
  const covered = await wall.screenshot();
  await wall.locator("[data-calendar-behind]").evaluate((frame) => { frame.remove(); });
  assert.ok(covered.equals(await wall.screenshot()));
});

test("without JavaScript an event is added, edited and deleted on pages of their own, with no calendar behind them", { timeout: 90_000 }, async (t) => {
  const household = await unclaimedHousehold(t, { viewport: wallScreen, javaScriptEnabled: false });
  const { admin, wall, origin, setupCode } = household;
  await claimHousehold(admin, origin, setupCode);
  await wall.goto(origin + "/wall");
  await wall.getByLabel("Server URL").fill(origin);
  await wall.getByRole("button", { name: "Connect display" }).click();
  const code = (await wall.locator("code").innerText()).trim();
  await admin.getByLabel("Pairing code").fill(code);
  await admin.getByRole("button", { name: "Approve display" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall display approved" }).waitFor();
  await allowWallEditing(admin);

  const assertOwnPage = async (heading: string) => {
    await wall.getByRole("heading", { name: heading, exact: true }).waitFor();
    assert.equal(await wall.locator("[data-calendar-behind]").isVisible(), false, heading);
    assert.equal(await wall.locator(".brand").isVisible(), true, heading);
    assert.equal(await wall.locator(".sheet").evaluate((sheet) => getComputedStyle(sheet).position), "static", heading);
  };
  await wall.goto(origin + june);
  await wall.getByRole("link", { name: "Add event" }).click();
  await assertOwnPage("Add event");
  await wall.getByLabel("Title").fill("Dentist");
  await wall.getByLabel("Start", { exact: true }).fill("2027-06-09T10:00");
  await wall.getByLabel("End", { exact: true }).fill("2027-06-09T11:00");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("link", { name: "Dentist" }).click();
  await wall.getByRole("link", { name: "Edit", exact: true }).click();
  await assertOwnPage("Edit event");
  await wall.getByLabel("Title").fill("Optician");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("link", { name: "Optician" }).click();
  await wall.getByRole("link", { name: "Delete", exact: true }).click();
  await assertOwnPage("Delete event");
  await wall.getByRole("button", { name: "Delete event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event deleted." }).waitFor();
});

test("a panel that is open as the server is lost keeps its draft and its calendar, and from a week view the draft is there again once the server is", { timeout: 120_000 }, async (t) => {
  const household = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(household.wall, household.origin + june);
  await calendarShown(wall);
  await openAdd(wall);
  await wall.getByLabel("Title").fill("Kept in the month");
  await household.stopServer();
  await wall.getByText("Calendar connection lost. Saving is unavailable.").waitFor({ timeout: 25_000 });
  assert.equal(await wall.getByLabel("Title").inputValue(), "Kept in the month");
  assert.match(await wall.locator("[data-calendar-behind]").textContent() ?? "", /June 2027/);
  assert.equal(await wall.getByRole("button", { name: "Save event" }).isDisabled(), true);
  await household.restartServer();
  await wall.waitForFunction(() => !document.querySelector<HTMLButtonElement>(".panel-fields + button")?.disabled, undefined, { timeout: 25_000 });
  await tabTo(wall, wall.getByRole("button", { name: "Save event" }));
  await wall.keyboard.press("Enter");
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  const week = await replaceWithNewPage(wall, household.origin + "/wall/calendar?view=week&date=2027-06-09");
  await calendarShown(week);
  await openAdd(week);
  await week.getByLabel("Title").fill("Kept from the week");
  await household.stopServer();
  await week.waitForURL(/disconnected=1/, { timeout: 25_000 });
  await household.restartServer();
  await calendarShown(week);
  await openAdd(week);
  assert.equal(await week.getByLabel("Title").inputValue(), "Kept from the week");
});

test("a draft of an event that another wall display changes while the panel is closed is there again, and is not saved over that change before it was reviewed", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin, pairAnotherWall } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  await calendarShown(wall);
  await addEvent(wall, "Dentist", "2027-06-09");
  const openEdit = async (page: Page) => {
    await page.getByRole("link", { name: "Dentist" }).click();
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await page.getByLabel("Title").waitFor();
  };
  await openEdit(wall);
  await wall.getByLabel("Title").fill("Dentist, moved");
  await wall.keyboard.press("Escape");
  await calendarShown(wall);

  const other = await replaceWithNewPage(await pairAnotherWall(), origin + june);
  await openEdit(other);
  await other.getByLabel("Location").fill("Main Street");
  await other.getByRole("button", { name: "Save event" }).click();
  await other.getByRole("status").filter({ hasText: "Event saved." }).waitFor();

  await openEdit(wall);
  assert.equal(await wall.getByLabel("Title").inputValue(), "Dentist, moved");
  await wall.locator(".panel-fields + button").click();
  await wall.getByText(/Another wall display changed this event\. Review the current event/).waitFor();
  await wall.getByText("Location: Main Street", { exact: true }).waitFor();
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  await wall.getByRole("link", { name: "Dentist, moved" }).waitFor();
});

test("the browser's Back button leads from a calendar to no form of a panel that was closed", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  await openAdd(wall);
  await wall.getByLabel("Title").fill("Swim class");
  await wall.mouse.click(40, 500);
  await calendarShown(wall);
  await wall.goBack().catch(() => null);
  // The panel's page was replaced by the calendar, so what is before it is a calendar too, never a form to send twice.
  await calendarShown(wall);
  assert.equal(await wall.locator("form[data-event-mutation]").count(), 0);
});
