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

// The Meals toggle that spec #87 adds after the view selector on the month view is 106 px wide, and the toolbar's
// navigation puts 16 px between its controls: a placeholder of that width proves the room for it now.
function addPlaceholderControl() {
  const placeholder = document.createElement("span");
  placeholder.className = "placeholder-meals";
  placeholder.style.cssText = "display: block; flex: none; width: 106px; height: 48px";
  document.querySelector(".view-selector")!.after(placeholder);
  return parseFloat(getComputedStyle(placeholder.parentElement!).columnGap) + placeholder.getBoundingClientRect().width;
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

test("at 1920 by 1080 with the default regions, the calendar toolbar is two rows of the one fixed height, the heading's full form whole on one line over the controls on one, nothing overlapping, and the navigation bar one row of at most 74.5 px holding the editing state, in every view of every month of 2027, editing permitted and read-only, and with a 122 px control after the month view's selector", { timeout: 540_000 }, async (t) => {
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
      const added = await wall.evaluate(addPlaceholderControl);
      assert.equal(added, 122, `${name}: the placeholder and its gap take ${added} px`);
      row += `; with 122 px added ${measuredRow(`${name} with 122 px added`, await wall.evaluate(measureBars))}`;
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

test("an open list page with no draft offers Edit layout within one check after a wall PIN is set, and an open lists index with a draft keeps it, and Edit layout, when the PIN is removed, until its draft is cleared (#315)", { timeout: 180_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  let wall = await replaceWithNewPage(paired, `${origin}/wall/lists`);
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries", level: 1 }).waitFor();
  const editLayout = () => wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Edit layout" });
  assert.equal(await editLayout().count(), 0);

  await admin.goto(origin + "/admin");
  await admin.getByLabel("Wall PIN", { exact: true }).fill("2468");
  await admin.getByRole("button", { name: "Set wall PIN" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall PIN saved." }).waitFor();
  // Within one refresh of the wall, 15 s, and the lists reply that says the page is out of date.
  await editLayout().waitFor({ timeout: 40_000 });
  assert.equal(await wall.getByRole("heading", { name: "Groceries", level: 1 }).isVisible(), true);

  wall = await replaceWithNewPage(wall, `${origin}/wall/lists`);
  await editLayout().waitFor();
  await wall.getByLabel("List name").fill("Packing");
  await admin.getByRole("button", { name: "Remove wall PIN" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall PIN removed." }).waitFor();
  // The next lists reply, and the one after it, find the index out of date, and leave it for its draft.
  for (let check = 0; check < 2; check += 1) {
    await wall.waitForResponse((response) => response.url().includes("/wall/lists/reply"), { timeout: 40_000 });
  }
  assert.equal(await wall.getByLabel("List name").inputValue(), "Packing");
  assert.equal(await editLayout().count(), 1);

  await wall.getByLabel("List name").fill("");
  await editLayout().waitFor({ state: "detached", timeout: 40_000 });
  assert.equal(await wall.getByRole("heading", { name: "Lists", level: 1 }).isVisible(), true);
});

/**
 * The navigation bar as Firefox laid it out: where it ends against the window, whether the editing state lies within
 * it, what else of it lies outside it, and how many lines the editing state takes, against whether a row of the bar
 * has room for it whole.
 */
function measureNavigationBar() {
  const bar = document.querySelector("nav.navigation-bar")!;
  const access = bar.querySelector(".access")!;
  const box = bar.getBoundingClientRect();
  const isOutside = (child: Element) => {
    const inner = child.getBoundingClientRect();
    return inner.left < box.left - 0.5 || inner.right > box.right + 0.5;
  };
  const outside = Array.from(bar.children).filter((child) => child !== access && isOutside(child)).map((child) => (child as HTMLElement).innerText);
  // The editing state's width on one line, measured on a copy that may not wrap, against the room inside the bar.
  const oneLine = access.cloneNode(true) as HTMLElement;
  oneLine.style.cssText = "position: absolute; visibility: hidden; white-space: nowrap; width: auto";
  bar.append(oneLine);
  const needs = oneLine.getBoundingClientRect().width + parseFloat(getComputedStyle(access).marginLeft);
  oneLine.remove();
  const style = getComputedStyle(bar);
  const room = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  return {
    windowWidth: document.documentElement.clientWidth, barRight: box.right, accessOutside: isOutside(access), outside,
    lines: Math.round(access.getBoundingClientRect().height / parseFloat(getComputedStyle(access).lineHeight)),
    fitsOneLine: needs <= room + 0.5,
  };
}

test("with text at 200%, in a window from 320 to 960 px wide, the navigation bar keeps within the window and holds its editing state, which wraps between its words only where a row of the bar cannot hold it", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: { width: 960, height: 1080 }, textSize: 200 });
  const wall = await replaceWithNewPage(paired, `${origin}/wall/calendar?month=2027-06`);
  await wall.locator("[data-paired-calendar]").waitFor();
  assert.ok((await wall.locator("nav.navigation-bar").innerText()).includes("Calendar editing permitted"));
  const failures: string[] = [];
  const rows: string[] = [];
  for (let width = 320; width <= 960; width += 32) {
    await wall.setViewportSize({ width, height: 1080 });
    const measured = await wall.evaluate(measureNavigationBar);
    rows.push(`${width} px: bar to ${measured.barRight.toFixed(1)} of ${measured.windowWidth}, editing state ${measured.lines} line(s)${
      measured.outside.length ? `, ${JSON.stringify(measured.outside)} outside the bar` : ""}`);
    if (measured.barRight > measured.windowWidth + 0.5) failures.push(`${width} px: the bar reaches ${measured.barRight} px, past the window's ${measured.windowWidth}`);
    if (measured.accessOutside) failures.push(`${width} px: the editing state lies outside the bar`);
    if (measured.fitsOneLine && measured.lines !== 1) failures.push(`${width} px: the editing state takes ${measured.lines} lines where a row holds it whole`);
  }
  t.diagnostic(rows.join("\n"));
  assert.deepEqual(failures, [], "Expected the navigation bar within the window, its editing state in it, wrapped only where it must be");
});

/**
 * The toolbar, the profile filter bar and the calendar as Firefox laid them out: the toolbar's height, the filter
 * bar's height if there is one, the calendar's height and how much of it the centre shows, how far a month's table
 * runs past the centre, and whether the filter bar lies between the toolbar and the calendar without meeting either.
 */
function measureFilterBar() {
  const toolbar = document.querySelector("[data-toolbar]")!.getBoundingClientRect();
  const filter = document.querySelector("form.profile-filter")?.getBoundingClientRect();
  const calendar = document.querySelector("[data-paired-calendar]")!.getBoundingClientRect();
  const centre = document.querySelector("main")!.getBoundingClientRect();
  const table = document.querySelector("[data-paired-calendar] table")?.getBoundingClientRect();
  const problems: string[] = [];
  if (filter) {
    if (filter.top < toolbar.bottom - 0.5) problems.push(`the filter bar's top ${filter.top} is above the toolbar's bottom ${toolbar.bottom}`);
    if (filter.bottom > calendar.top + 0.5) problems.push(`the filter bar's bottom ${filter.bottom} is below the calendar's top ${calendar.top}`);
  }
  return {
    toolbar: toolbar.height, filterBar: filter?.height, calendar: calendar.height, tablePast: table ? table.bottom - centre.bottom : undefined,
    calendarShown: Math.min(calendar.bottom, centre.bottom) - calendar.top, problems,
  };
}

test("at 1920 by 1080 with the default regions, the calendar toolbar is its one fixed height in every view with no profiles, with the profile filter bar hiding nothing and with it hiding a profile, the filter bar between the toolbar and the calendar", { timeout: 180_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  const expected = toolbarHeight();
  // May 2027 spans six weeks; June 2027 five.
  const views = ["month=2027-05", "month=2027-06", "view=week&date=2027-06-01", "view=day&date=2027-06-30", "view=agenda&date=2027-06-15"];
  let wall = paired;
  const failures: string[] = [];
  const rows: string[] = [];
  const measureEvery = async (state: string, expectFilterBar: boolean) => {
    for (const query of views) {
      wall = await replaceWithNewPage(wall, `${origin}/wall/calendar?${query}`);
      await wall.locator("[data-paired-calendar]").waitFor();
      const measured = await wall.evaluate(measureFilterBar);
      const name = `${state}, ${query}`;
      rows.push(`${name}: toolbar ${measured.toolbar} px, filter bar ${measured.filterBar ?? "none"}, calendar ${measured.calendar.toFixed(2)} px, shown ${
        measured.calendarShown.toFixed(2)} px${measured.tablePast === undefined ? "" : `, table ${measured.tablePast.toFixed(2)} px past the centre`}`);
      if (Math.abs(measured.toolbar - expected) > 0.05) failures.push(`${name}: the toolbar is ${measured.toolbar} px, not ${expected}`);
      if ((measured.filterBar !== undefined) !== expectFilterBar) failures.push(`${name}: the filter bar is ${measured.filterBar === undefined ? "missing" : "there"}`);
      failures.push(...measured.problems.map((problem) => `${name}: ${problem}`));
    }
  };

  await measureEvery("no profiles", false);
  await admin.goto(origin + "/admin/profiles");
  for (const name of ["Parent", "Teen"]) {
    await admin.getByLabel("Name", { exact: true }).fill(name);
    await admin.getByRole("button", { name: "Add profile" }).click();
    await admin.getByRole("link", { name: `Edit ${name}` }).waitFor();
  }
  await measureEvery("filter bar, nothing hidden", true);
  await wall.getByRole("form", { name: "Profile filter" }).getByRole("button", { name: "Hide events for Teen" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor();
  await measureEvery("filter bar, Teen hidden", true);

  t.diagnostic(rows.join("\n"));
  assert.deepEqual(failures, [], `Expected the toolbar ${expected} px in every state and the filter bar between it and the calendar`);
});
