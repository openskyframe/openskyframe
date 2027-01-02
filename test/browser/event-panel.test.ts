// The panel an event is added, edited or deleted in, over its calendar (#353), in Firefox: what is on screen, where focus
// is and how the panel closes. What it keeps of an unfinished event is in event-panel-drafts.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { addEvent, calendarShown, dialog, june, keepTyped, openAdd, storedDrafts, wallScreen } from "./event-panel-steps.ts";
import { effectsShown, movingParts } from "./touch-target-walk.ts";
import { allowWallEditing, pairedEditingWall, replaceWithNewPage, setWallAppearance, unclaimedHousehold, claimHousehold } from "./support.ts";

const focused = (control: Locator) => control.evaluate((element) => element === document.activeElement);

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

test("with text at twice its size above an on-screen keyboard, the buttons stay at the foot of the panel and cover no field that takes focus", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: { width: 1920, height: 540 }, textSize: 200 });
  const wall = await replaceWithNewPage(paired, origin + june);
  await openAdd(wall);
  await wall.getByLabel("Title").fill(" ");
  await wall.getByRole("button", { name: "Save event" }).click();
  await wall.getByRole("alert").waitFor();
  const foot = await wall.getByRole("link", { name: "Cancel" }).boundingBox();
  assert.ok(foot);
  /** Scrolls the panel until the field begins where the buttons do, or just above. */
  const putUnderButtons = (field: Locator, above = 0) => field.evaluate((element, top) => {
    element.closest("section")!.scrollTop += element.getBoundingClientRect().top - top;
  }, foot.y - above);
  const wrong: string[] = [];
  for (const label of ["Repeats", "Location", "Notes"]) {
    const control = wall.getByLabel(label);
    await wall.getByRole("link", { name: "Cancel" }).focus();
    await putUnderButtons(control);
    await control.focus();
    // Firefox scrolls to what took focus as it draws the next frame.
    await wall.evaluate(() => new Promise((drawn) => { requestAnimationFrame(() => requestAnimationFrame(drawn)); }));
    const [field, save, panel] = await Promise.all([control, wall.getByRole("button", { name: "Save event" }), dialog(wall, "Add event")]
      .map((part) => part.evaluate((element) => { const { top, bottom } = element.getBoundingClientRect(); return { top, bottom }; })));
    if (save.bottom > Math.min(540, panel.bottom) || save.top < panel.top) wrong.push(`${label}: Save is at ${save.top}-${save.bottom}`);
    if (field.bottom > save.top || field.top < panel.top) wrong.push(`${label}: is at ${field.top}-${field.bottom}, Save at ${save.top}`);
  }
  assert.deepEqual(wrong, []);
  // The strip the buttons are on covers what scrolls under it: the notes are there now, and are not seen beside them.
  await putUnderButtons(wall.getByLabel("Notes"), 40);
  const strip = { x: foot.x + foot.width + 20, y: foot.y, width: 100, height: foot.height };
  const covered = await wall.screenshot({ clip: strip });
  await wall.locator(".panel-fields").evaluate((fields) => { fields.style.visibility = "hidden"; });
  assert.ok(covered.equals(await wall.screenshot({ clip: strip })), "The fields show through beside the buttons");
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
  await keepTyped(wall, "Typed before");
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

  assert.match(await storedDrafts(wall) ?? "", /Typed before/);
  // Nor do the drafts wait for the pairing page's own script, which is asked for after the page is shown and can stay away.
  let scriptsRefused = 0;
  await wall.route("**/*", async (route) => {
    if (route.request().resourceType() !== "script") return route.continue();
    scriptsRefused++;
    await route.abort();
  });
  await admin.getByRole("button", { name: /^Revoke/ }).first().click();
  await wall.getByRole("heading", { name: "Display access required" }).or(wall.getByRole("heading", { name: "Connect this wall display" })).waitFor({ timeout: 20_000 });
  assert.equal(await storedDrafts(wall), null);
  assert.ok(scriptsRefused > 0, "the pairing page ran without its script");
});

test("as the calendar behind an open panel is drawn again, only controls have motion, and the panel keeps its title, its focus and what was typed", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin, pairAnotherWall } = await pairedEditingWall(t, { viewport: wallScreen });
  const wall = await replaceWithNewPage(paired, origin + june);
  await openAdd(wall);
  const title = wall.getByLabel("Title");
  await title.fill("Typed");
  const behind = wall.locator("[data-calendar-behind]");
  // What was a link of the calendar is a link without an address once it is drawn again, which is no control.
  const standIns = behind.locator("a:not([href])");
  assert.equal(await standIns.count(), 0);
  const other = await replaceWithNewPage(await pairAnotherWall(), origin + june);
  await addEvent(other, "Dentist", "2027-06-09");
  await behind.getByText("Dentist").waitFor({ timeout: 25_000 });
  assert.ok(await standIns.count() > 0);
  const moving = await movingParts(wall);
  assert.ok(moving.some(({ control }) => control), "controls still answer a press with a transition");
  assert.deepEqual(moving.filter(({ control }) => !control).map(({ part }) => part), []);
  assert.ok(await dialog(wall, "Add event").isVisible());
  assert.ok(await focused(title), "the title field still has focus");
  assert.equal(await title.inputValue(), "Typed");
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

test("a panel of a wall display with reduced effects never states full effects or shows any, as replies land and the calendar behind is drawn again", { timeout: 90_000 }, async (t) => {
  const { admin, wall: paired, origin, pairAnotherWall } = await pairedEditingWall(t, { viewport: wallScreen });
  await setWallAppearance(admin, 1, { effects: "reduced" });
  const wall = await replaceWithNewPage(paired, origin + june);
  await openAdd(wall);
  // Everything the page's script does to the stated effects from here on, and what every frame would show of them.
  await wall.evaluate(() => {
    const root = document.documentElement;
    const seen = Object.assign(window, { stated: new Set([root.dataset.effects]), frames: new Set<string>() });
    new MutationObserver((records) => {
      for (const { oldValue } of records) seen.stated.add(oldValue ?? "none");
      seen.stated.add(root.dataset.effects);
    }).observe(root, { attributeFilter: ["data-effects"], attributeOldValue: true });
    const frame = () => {
      const behind = getComputedStyle(document.querySelector("[data-calendar-behind]")!);
      const control = getComputedStyle(document.querySelector(".panel-fields + button")!);
      seen.frames.add(`${behind.filter}, ${control.transitionDuration}`);
      requestAnimationFrame(frame);
    };
    frame();
  });
  const other = await replaceWithNewPage(await pairAnotherWall(), origin + june);
  await addEvent(other, "Dentist", "2027-06-09");
  await wall.locator("[data-calendar-behind]").getByText("Dentist").waitFor({ timeout: 25_000 });
  const { stated, frames } = await wall.evaluate(() => {
    const seen = window as unknown as { stated: Set<string>; frames: Set<string> };
    return { stated: [...seen.stated], frames: [...seen.frames] };
  });
  assert.deepEqual(stated, ["reduced"]);
  assert.equal(frames.length, 1, frames.join("; "));
  assert.match(frames[0], /^none, 0s(, 0s)*$/);
  assert.deepEqual(await effectsShown(wall), []);
  assert.deepEqual(await movingParts(wall), []);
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
  await admin.getByRole("status").filter({ hasText: /Wall display \d+ approved\./ }).waitFor();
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
