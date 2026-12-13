// The navigation bar where only a browser can show it: laid out at the reference frame's size, beside the calendar.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { toolbarHeight } from "../../src/design-tokens.ts";
import { allowWallEditing, pairedEditingWall, replaceWithNewPage } from "./support.ts";

type Box = { x: number; y: number; width: number; height: number };

function intersect(one: Box, other: Box) {
  return one.x < other.x + other.width && other.x < one.x + one.width && one.y < other.y + other.height && other.y < one.y + one.height;
}

/** The navigation bar's box and the calendar's box, as Firefox laid them out on the month view. */
async function boxes(wall: Page) {
  const bar = await wall.getByRole("navigation", { name: "Navigation bar" }).boundingBox();
  const calendar = await wall.locator("[data-paired-calendar]").boundingBox();
  assert.ok(bar && calendar, "Expected the navigation bar and the calendar on the month view");
  return { bar, calendar };
}

test("at 1920 by 1080 the navigation bar and the calendar do not intersect in either position, and the calendar keeps at least 1,120 by 620", { timeout: 60_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t);
  let wall = await replaceWithNewPage(paired);
  await wall.setViewportSize({ width: 1920, height: 1080 });

  for (const position of ["Bottom", "Top"] as const) {
    await admin.goto(origin + "/admin/layout");
    await admin.getByLabel("Navigation bar position").selectOption({ label: position });
    await admin.getByRole("button", { name: "Save wall layout" }).click();
    await admin.getByRole("status").filter({ hasText: position === "Bottom" ? "Nothing to save" : "Wall layout saved." }).waitFor();
    wall = await replaceWithNewPage(wall);
    await wall.setViewportSize({ width: 1920, height: 1080 });
    await wall.goto(origin + "/wall/calendar?month=2027-06");
    await wall.locator("[data-paired-calendar]").waitFor();

    const { bar, calendar } = await boxes(wall);
    assert.equal(intersect(bar, calendar), false, `${position}: the navigation bar ${JSON.stringify(bar)} meets the calendar ${JSON.stringify(calendar)}`);
    assert.equal(position === "Top" ? bar.y + bar.height <= calendar.y : calendar.y + calendar.height <= bar.y, true, `${position}: the bar is on the wrong side`);
    assert.ok(calendar.width >= 1120 && calendar.height >= 620, `${position}: the calendar is ${calendar.width} by ${calendar.height}`);
  }
});

/** The calendar view of each kind that the toolbar check opens in a month of 2027, by its query. */
function viewsOfMonth(month: number) {
  const yearMonth = `2027-${String(month).padStart(2, "0")}`;
  const lastDay = new Date(Date.UTC(2027, month, 0)).getUTCDate();
  // The last Wednesday of the month: the longest weekday name with a day of two figures, the day view's longest heading.
  const lastWednesday = lastDay - ((new Date(Date.UTC(2027, month - 1, lastDay)).getUTCDay() - 3 + 7) % 7);
  return [
    { kind: "month", query: `month=${yearMonth}` },
    // The week of the first, which most often runs from the month before, and the agenda from the fifteenth, which
    // runs into the next month: the headings that name two months.
    { kind: "week", query: `view=week&date=${yearMonth}-01` },
    { kind: "day", query: `view=day&date=${yearMonth}-${lastWednesday}` },
    { kind: "agenda", query: `view=agenda&date=${yearMonth}-15` },
  ];
}

/**
 * The calendar's toolbar and the navigation bar as Firefox laid them out: their heights, what overlaps or is cut off
 * in the toolbar, how many rows its heading and its controls take, which form of the heading it shows and how the
 * heading is named, and what the navigation bar says. `rows` are what is wrong only when the controls must keep to one
 * row, as at the default text size.
 */
function measureBars() {
  type Box = { left: number; right: number; top: number; bottom: number };
  const meets = (one: Box, other: Box) => one.left < other.right - 0.5 && other.left < one.right - 0.5 && one.top < other.bottom - 0.5 && other.top < one.bottom - 0.5;
  const within = (inner: Box, outer: Box) => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
  const header = document.querySelector("[data-toolbar]")!;
  const heading = header.querySelector("h1")!;
  const nav = header.querySelector("nav")!;
  const bar = document.querySelector("nav.navigation-bar")!;
  const box = header.getBoundingClientRect();
  const headingBox = heading.getBoundingClientRect();
  const controls = Array.from(nav.children, (control) => ({ name: control.className || control.tagName, box: control.getBoundingClientRect() }));
  const problems: string[] = [];
  const rows: string[] = [];
  for (const [index, { name, box: one }] of controls.entries()) {
    if (meets(one, headingBox)) problems.push(`${name} meets the heading`);
    if (!within(one, box)) problems.push(`${name} lies outside the toolbar`);
    for (const { name: otherName, box: other } of controls.slice(index + 1)) if (meets(one, other)) problems.push(`${name} meets ${otherName}`);
  }
  if (!within(headingBox, box)) problems.push("the heading lies outside the toolbar");
  if (headingBox.bottom > Math.min(...controls.map(({ box: control }) => control.top)) + 0.5) problems.push("the heading is not above the controls");
  // The forms of the heading that are drawn: exactly one, whole on the heading's one line.
  const shown = Array.from(heading.children).filter((form) => getComputedStyle(form).display !== "none");
  if (shown.length !== 1) problems.push(`the heading draws ${shown.length} forms`);
  const form = shown[0];
  if (form && form.getBoundingClientRect().width > heading.clientWidth + 0.5) problems.push(`the heading's ${form.className} is cut off at ${heading.clientWidth} of ${form.getBoundingClientRect().width} px`);
  if (heading.scrollWidth > heading.clientWidth + 0.5) problems.push(`the heading is cut off at ${heading.clientWidth} of ${heading.scrollWidth} px`);
  // Its name is its full form, as the page's title is, whichever form it draws.
  const name = heading.getAttribute("aria-label") ?? "";
  if (!document.title.startsWith(name + " · ") || name !== heading.querySelector(".heading-full")?.textContent) {
    problems.push(`the heading is named ${JSON.stringify(name)} and the page ${JSON.stringify(document.title)}`);
  }
  const headingLines = Math.round(headingBox.height / parseFloat(getComputedStyle(heading).lineHeight));
  if (headingLines !== 1) problems.push(`the heading takes ${headingLines} lines`);
  const controlRows = new Set(controls.map(({ box: control }) => Math.round((control.top + control.bottom) / 2))).size;
  if (controlRows !== 1) rows.push(`the controls take ${controlRows} rows`);
  const centre = header.closest("main")!;
  const calendar = document.querySelector("[data-paired-calendar]")!.getBoundingClientRect();
  return {
    toolbar: box.height, bar: bar.getBoundingClientRect().height, barText: (bar as HTMLElement).innerText, problems, rows,
    form: form?.className ?? "", shownText: form?.textContent ?? "",
    clearance: parseFloat(getComputedStyle(centre).getPropertyValue("--toolbar-height")),
    heading: Math.round(form?.getBoundingClientRect().width ?? 0), controls: Math.round(nav.scrollWidth),
    inside: Math.round(header.clientWidth - parseFloat(getComputedStyle(header).paddingLeft) - parseFloat(getComputedStyle(header).paddingRight)),
    calendarShown: Math.round(Math.min(calendar.bottom, centre.getBoundingClientRect().bottom) - calendar.top),
  };
}

// The month view's Meals toggle, after its view selector (spec #87): the room it and the gap before it take, not
// pressed as it is drawn and then pressed. Pressed, it is drawn bolder, so the second is measured with the toolbar as
// it is then; it is set as a press would, as the stylesheet draws it by its aria-pressed alone. spec #81 measured that
// a 122 px placeholder there kept the toolbar 145 px; the real toggle takes 122.3 px with the default fonts and
// 132.5 px with DejaVu Sans, so what is asserted is the toolbar, its height and its one row of controls, with it.
function mealsToggleRoom(pressed: boolean) {
  const toggle = document.querySelector<HTMLButtonElement>(".meal-overlay-switch button")!;
  toggle.setAttribute("aria-pressed", String(pressed));
  const form = toggle.form!;
  if (form.previousElementSibling?.className !== "view-selector") throw new Error("the toggle is not after the view selector");
  return parseFloat(getComputedStyle(form.parentElement!).columnGap) + form.getBoundingClientRect().width;
}

/** Opens every view of every month of 2027, editing permitted and then read-only, and checks each as `check` says. */
async function everyViewOfEveryMonth(
  { admin, wall: paired, origin }: Awaited<ReturnType<typeof pairedEditingWall>>,
  check: (name: string, wall: Page, kind: string) => Promise<string>,
) {
  let wall = paired;
  const rows: string[] = [];
  for (const editing of ["Calendar editing permitted", "Calendar read-only"]) {
    if (editing === "Calendar read-only") {
      await admin.getByRole("checkbox", { name: "Allow wall editing" }).uncheck();
      await Promise.all([
        admin.waitForResponse((response) => response.request().method() === "POST"),
        admin.getByRole("button", { name: "Save calendar settings" }).click(),
      ]);
      await admin.waitForLoadState();
    }
    for (let month = 1; month <= 12; month++) {
      for (const { kind, query } of viewsOfMonth(month)) {
        wall = await replaceWithNewPage(wall, `${origin}/wall/calendar?${query}`);
        await wall.locator("[data-paired-calendar]").waitFor();
        const name = `${editing}, ${kind} ${query}`;
        const barText = await wall.locator("nav.navigation-bar").innerText();
        assert.ok(barText.includes(editing), `${name}: the navigation bar says ${JSON.stringify(barText)}`);
        rows.push(`${name}: ${await check(name, wall, kind)}`);
      }
    }
  }
  return rows;
}

test("at 1920 by 1080 with the default regions, the calendar toolbar is two rows of the one fixed height, the heading's full form whole on one line over the controls on one, nothing overlapping, and the navigation bar one row of at most 74.5 px holding the editing state, in every view of every month of 2027, editing permitted and read-only, and with the month view's Meals toggle after its selector, pressed and not", { timeout: 540_000 }, async (t) => {
  const household = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  const expected = toolbarHeight();
  const failures: string[] = [];
  const measuredRow = (name: string, measured: Awaited<ReturnType<typeof measureBars>>) => {
    if (Math.abs(measured.toolbar - expected) > 0.05) failures.push(`${name}: the toolbar is ${measured.toolbar} px, not ${expected}`);
    if (Math.abs(measured.clearance - measured.toolbar) > 0.05) failures.push(`${name}: the centre keeps ${measured.clearance} px clear of the toolbar`);
    if (measured.bar > 74.5) failures.push(`${name}: the navigation bar is ${measured.bar} px`);
    // At the default text size every heading of 2027 has room for its full form, with either font.
    if (measured.form !== "heading-full") failures.push(`${name}: the heading draws its ${measured.form}, "${measured.shownText}"`);
    failures.push(...[...measured.problems, ...measured.rows].map((problem) => `${name}: ${problem}`));
    return `toolbar ${measured.toolbar} px (heading ${measured.heading}, controls ${measured.controls} of ${measured.inside}), calendar shown ${measured.calendarShown} px, navigation bar ${measured.bar} px`;
  };
  const rows = await everyViewOfEveryMonth(household, async (name, wall, kind) => {
    let row = measuredRow(name, await wall.evaluate(measureBars));
    if (kind === "month") {
      for (const pressed of [false, true]) {
        const room = await wall.evaluate(mealsToggleRoom, pressed);
        const state = pressed ? "pressed" : "not pressed";
        row += `; Meals ${state} ${room} px with its gap, ${measuredRow(`${name}, Meals ${state}`, await wall.evaluate(measureBars))}`;
      }
    }
    return row;
  });
  t.diagnostic(rows.join("\n"));
  assert.deepEqual(failures, [], `Expected the toolbar ${expected} px everywhere, its heading whole over its controls, and the navigation bar one row`);
});

test("at 1920 by 1080 with text at 200%, every calendar view's heading of every month of 2027 draws one form, chosen by the width each form needs, whole on one line over the controls and named by its full form, editing permitted and read-only", { timeout: 540_000 }, async (t) => {
  const household = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 }, textSize: 200 });
  const failures: string[] = [];
  const rows = await everyViewOfEveryMonth(household, async (name, wall) => {
    const measured = await wall.evaluate(measureBars);
    failures.push(...measured.problems.map((problem) => `${name}: ${problem}`));
    return `${measured.form} "${measured.shownText}" ${measured.heading} px of ${measured.inside}, toolbar ${measured.toolbar} px`;
  });
  t.diagnostic(rows.join("\n"));
  assert.deepEqual(failures, [], "Expected every heading whole on one line, in one form, named in full");
});

test("at 1920 by 1080 the lists pages' navigation bar is one row of at most 74.5 px that ends by saying whether the display may edit, editing permitted and read-only", { timeout: 120_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  let wall = await replaceWithNewPage(paired, `${origin}/wall/lists`);
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries", level: 1 }).waitFor();
  const listAddress = wall.url();
  for (const editing of ["Calendar editing permitted", "Calendar read-only"]) {
    if (editing === "Calendar read-only") {
      await admin.getByRole("checkbox", { name: "Allow wall editing" }).uncheck();
      await Promise.all([
        admin.waitForResponse((response) => response.request().method() === "POST"),
        admin.getByRole("button", { name: "Save calendar settings" }).click(),
      ]);
      await admin.waitForLoadState();
    }
    for (const address of [`${origin}/wall/lists`, listAddress]) {
      wall = await replaceWithNewPage(wall, address);
      const bar = wall.getByRole("navigation", { name: "Navigation bar" });
      await bar.waitFor();
      const { height, last } = await bar.evaluate((element) => ({
        height: element.getBoundingClientRect().height, last: (element.lastElementChild as HTMLElement).innerText,
      }));
      assert.equal(last, editing, `${address}: the bar ends with ${JSON.stringify(last)}`);
      assert.ok(height <= 74.5, `${address}, ${editing}: the navigation bar is ${height} px`);
    }
  }
});

test("an open list page, and then an open lists index, say the new editing state once it is changed in Household administration, without being opened again", { timeout: 120_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  let wall = await replaceWithNewPage(paired, `${origin}/wall/lists`);
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries", level: 1 }).waitFor();
  const state = () => wall.getByRole("navigation", { name: "Navigation bar" }).locator("p.access");
  assert.equal(await state().innerText(), "Calendar editing permitted");

  await admin.getByRole("checkbox", { name: "Allow wall editing" }).uncheck();
  await Promise.all([
    admin.waitForResponse((response) => response.request().method() === "POST"),
    admin.getByRole("button", { name: "Save calendar settings" }).click(),
  ]);
  // Within one refresh of the wall, 15 s, and the page the reply says is out of date.
  await state().filter({ hasText: /^Calendar read-only$/ }).waitFor({ timeout: 40_000 });
  assert.equal(await wall.getByRole("heading", { name: "Groceries", level: 1 }).isVisible(), true);

  wall = await replaceWithNewPage(wall, `${origin}/wall/lists`);
  await wall.getByRole("heading", { name: "Lists", level: 1 }).waitFor();
  assert.equal(await state().innerText(), "Calendar read-only");
  await allowWallEditing(admin);
  await state().filter({ hasText: /^Calendar editing permitted$/ }).waitFor({ timeout: 40_000 });
});
