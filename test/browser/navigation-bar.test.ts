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

/** How many headings of 2027 show each form at 1920 x 1080 with the default regions, by the font they are drawn in (DESIGN.md §4). */
const fullHeadings: Record<string, Record<string, Record<string, number>>> = {
  "Liberation Sans": { month: { "heading-full": 12 }, week: { "heading-full": 21, "heading-short": 21, "heading-shortest": 10 }, day: { "heading-full": 3, "heading-short": 362 } },
  "DejaVu Sans": { month: { "heading-full": 12 }, week: { "heading-full": 11, "heading-short": 30, "heading-shortest": 11 }, day: { "heading-short": 330, "heading-shortest": 35 } },
};

/**
 * The calendar's toolbar and the navigation bar as Firefox laid them out: their heights, what overlaps or is cut off
 * in the toolbar, which form of the heading it shows and how the heading is named, and what the navigation bar says.
 * `rows` are what is wrong only where the toolbar must be one row, as at the default text size.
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
  const [headingCapsule, controlsCapsule] = Array.from(header.children, (capsule) => capsule.getBoundingClientRect());
  if (meets(headingCapsule, controlsCapsule)) problems.push("the heading's capsule meets the controls'");
  for (const [capsule, outer] of [[headingCapsule, "heading's"], [controlsCapsule, "controls'"]] as const) {
    if (!within(capsule, box)) problems.push(`the ${outer} capsule lies outside the toolbar`);
  }
  if (Math.abs(headingCapsule.top - controlsCapsule.top) > 0.5 || Math.abs(headingCapsule.bottom - controlsCapsule.bottom) > 0.5) {
    rows.push("the heading's capsule and the controls' do not stand side by side in one row");
  }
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
  // Its text is all of the form it draws. Beside a receipt alone, the figures of a week or an agenda leave out the year.
  const receipt = header.querySelector(".receipt");
  const written = form?.textContent ?? "";
  const expected = receipt && form?.className === "heading-shortest" && written.includes(" – ") ? written.replace(/(\d+\/\d+)\/\d\d/g, "$1") : written;
  const shownText = (form as HTMLElement | undefined)?.innerText ?? "";
  if (shownText !== expected) problems.push(`the heading reads ${JSON.stringify(shownText)}, not ${JSON.stringify(expected)}`);
  const headingLines = Math.round(headingBox.height / parseFloat(getComputedStyle(heading).lineHeight));
  if (headingLines !== 1) problems.push(`the heading takes ${headingLines} lines`);
  const controlRows = new Set(controls.map(({ box: control }) => Math.round((control.top + control.bottom) / 2))).size;
  if (controlRows !== 1) rows.push(`the controls take ${controlRows} rows`);
  const centre = header.closest("main")!;
  const calendar = document.querySelector("[data-paired-calendar]")!.getBoundingClientRect();
  // Previous and Next: their names, how large they are drawn, and whether any of the name is drawn beside the arrow.
  const steps = Array.from(nav.querySelectorAll<HTMLElement>(".step"), (step) => ({ name: step.textContent, width: step.offsetWidth, height: step.offsetHeight }));
  return {
    steps, toolbar: box.height, bar: bar.getBoundingClientRect().height, barText: (bar as HTMLElement).innerText, problems, rows,
    form: form?.className ?? "", shownText,
    clearance: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--toolbar-height")),
    heading: Math.round(form?.getBoundingClientRect().width ?? 0), controls: Math.round(nav.scrollWidth),
    inside: Math.round(headingCapsule.width - parseFloat(getComputedStyle(header.children[0]).paddingLeft) - parseFloat(getComputedStyle(header.children[0]).paddingRight)),
    calendarShown: Math.round(Math.min(calendar.bottom, centre.getBoundingClientRect().bottom) - calendar.top),
  };
}

// A calendar view's Meals toggle, after its view selector (spec #87, #179): the room it and the gap before it take, not
// pressed as it is drawn and then pressed. Pressed, it is drawn bolder, so the second is measured with the toolbar as
// it is then; it is set as a press would, as the stylesheet draws it by its aria-pressed alone.
function mealsToggleRoom(pressed: boolean) {
  const toggle = document.querySelector<HTMLButtonElement>(".meal-overlay-switch button")!;
  toggle.setAttribute("aria-pressed", String(pressed));
  const form = toggle.form!;
  if (form.previousElementSibling?.className !== "view-selector") throw new Error("the toggle is not after the view selector");
  return parseFloat(getComputedStyle(form.parentElement!).columnGap) + form.getBoundingClientRect().width;
}

/**
 * Puts the longest receipt a calendar view shows beside its heading, as the server writes it after a change, and says
 * what then differs from the toolbar's height without it, or is cut off. Drawn in `font`, or in the display's own.
 */
async function wrongWithReceipt(wall: Page, font = "") {
  await wall.evaluate(async (font) => {
    document.documentElement.style.fontFamily = font && `"${font}"`;
    await new Promise(requestAnimationFrame);
  }, font);
  const without = await wall.evaluate(measureBars);
  const cut = await wall.evaluate(() => {
    const capsule = document.querySelector("[data-toolbar] > div")!;
    const receipt = capsule.appendChild(document.createElement("p"));
    receipt.className = "receipt";
    receipt.textContent = "Occurrence cancelled.";
    const [box, outer] = [receipt.getBoundingClientRect(), capsule.getBoundingClientRect()];
    return receipt.scrollWidth > receipt.clientWidth || box.left < outer.left || box.right > outer.right || box.top < outer.top || box.bottom > outer.bottom
      || box.left < capsule.querySelector("h1")!.getBoundingClientRect().right;
  });
  const measured = await wall.evaluate(measureBars);
  await wall.evaluate(() => {
    document.querySelector("[data-toolbar] .receipt")!.remove();
    document.documentElement.style.fontFamily = "";
  });
  return [
    ...(cut ? ["the receipt is cut off or meets the heading"] : []), ...measured.problems,
    ...(Math.abs(measured.toolbar - without.toolbar) > 0.05 ? [`the toolbar grows from ${without.toolbar} to ${measured.toolbar} px`] : []),
  ].map((problem) => `with a receipt${font && ` in ${font}`}, ${problem}`);
}

/** Opens every view of every month of 2027, editing permitted and then read-only, and checks each as `check` says. */
async function everyViewOfEveryMonth(
  { admin, wall: paired, origin }: Awaited<ReturnType<typeof pairedEditingWall>>,
  check: (name: string, wall: Page) => Promise<string>,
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
        rows.push(`${name}: ${await check(name, wall)}`);
      }
    }
  }
  return rows;
}

test("at 1920 by 1080 with the default regions, the calendar toolbar is one row of the one fixed height, the heading's full form whole on one line beside the controls on one, Previous and Next arrows at least 48 px each way that keep their full names, nothing overlapping, with a receipt beside the heading, also in DejaVu Sans, or none, and the navigation bar one row of at most 74.5 px holding the editing state, in every view of every month of 2027, editing permitted and read-only, and with its Meals toggle after the view selector, pressed and not", { timeout: 540_000 }, async (t) => {
  const household = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  const expected = toolbarHeight();
  const failures: string[] = [];
  const measuredRow = (name: string, measured: Awaited<ReturnType<typeof measureBars>>) => {
    if (Math.abs(measured.toolbar - expected) > 0.05) failures.push(`${name}: the toolbar is ${measured.toolbar} px, not ${expected}`);
    if (Math.abs(measured.clearance - measured.toolbar) > 0.05) failures.push(`${name}: the centre keeps ${measured.clearance} px clear of the toolbar`);
    if (measured.bar > 74.5) failures.push(`${name}: the navigation bar is ${measured.bar} px`);
    if (name.includes("month") && measured.form !== "heading-full") failures.push(`${name}: the heading draws its ${measured.form}, "${measured.shownText}"`);
    for (const [index, step] of measured.steps.entries()) {
      if (!step.name?.match(index === 0 ? /^Previous (month|week|day|four weeks)$/ : /^Next (month|week|day|four weeks)$/)) failures.push(`${name}: a step is named ${step.name}`);
      if (step.width < 48 || step.height < 48) failures.push(`${name}: ${step.name} is ${step.width} by ${step.height} px`);
    }
    if (measured.steps.length !== 2) failures.push(`${name}: ${measured.steps.length} steps`);
    failures.push(...[...measured.problems, ...measured.rows].map((problem) => `${name}: ${problem}`));
    return `toolbar ${measured.toolbar} px (heading ${measured.heading} of ${measured.inside}, controls ${measured.controls}, ${measured.form}), calendar shown ${measured.calendarShown} px, navigation bar ${measured.bar} px`;
  };
  const rows = await everyViewOfEveryMonth(household, async (name, wall) => {
    let row = measuredRow(name, await wall.evaluate(measureBars));
    for (const pressed of [false, true]) {
      const room = await wall.evaluate(mealsToggleRoom, pressed);
      const state = pressed ? "pressed" : "not pressed";
      row += `; Meals ${state} ${room} px with its gap, ${measuredRow(`${name}, Meals ${state}`, await wall.evaluate(measureBars))}`;
    }
    // DejaVu Sans is the widest of the common fonts, and the one the CI runners draw in.
    for (const font of ["", "DejaVu Sans"]) failures.push(...(await wrongWithReceipt(wall, font)).map((problem) => `${name}: ${problem}`));
    return row;
  });
  t.diagnostic(rows.join("\n"));
  assert.deepEqual(failures, [], `Expected the toolbar ${expected} px everywhere, its heading whole beside its controls, and the navigation bar one row`);
});

// The headings of a whole year, each as the server writes it, put one after the other into the toolbar of one open page
// of its view: the page's own stylesheet chooses the form by the heading's room and the width its forms need. The room
// is what the controls leave, so the numbers are those of the font the controls are drawn in.
test("at 1920 by 1080 with the default regions and editing permitted, every month's heading of 2027 shows its full form, and of its 52 weeks and 365 days as many as DESIGN.md states, the rest a shorter form, each whole", { timeout: 120_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  const dates = (count: number, first: string, step: number) => Array.from({ length: count }, (_, index) => new Date(Date.parse(first) + index * step * 86_400_000).toISOString().slice(0, 10));
  let wall = paired;
  const counts: Record<string, Record<string, Record<string, number>>> = {};
  for (const [kind, queries] of [
    ["month", dates(12, "2027-01-15", 30.4).map((date) => `month=${date.slice(0, 7)}`)],
    ["week", dates(52, "2027-01-03", 7).map((date) => `view=week&date=${date}`)],
    ["day", dates(365, "2027-01-01", 1).map((date) => `view=day&date=${date}`)],
  ] as const) {
    wall = await replaceWithNewPage(wall, `${origin}/wall/calendar?${queries[0]}`);
    await wall.locator("[data-paired-calendar]").waitFor();
    for (const font of ["", "DejaVu Sans"]) {
      const { forms, cut, drawn } = await wall.evaluate(async ({ queries, font }) => {
        document.documentElement.style.fontFamily = font && `"${font}"`;
        await new Promise(requestAnimationFrame);
        const forms: Record<string, number> = {};
        const cut: string[] = [];
        for (const query of queries) {
          const served = new DOMParser().parseFromString(await (await fetch(`/wall/calendar?${query}`)).text(), "text/html").querySelector("[data-toolbar] h1")!;
          const heading = document.importNode(served, true);
          document.querySelector("[data-toolbar] h1")!.replaceWith(heading);
          const shown = Array.from(heading.children).filter((form) => form.checkVisibility());
          for (const form of shown) forms[form.className] = (forms[form.className] ?? 0) + 1;
          if (shown.length !== 1 || shown[0].getBoundingClientRect().width > heading.clientWidth + 0.5) cut.push(heading.getAttribute("aria-label")!);
        }
        // The font the page is drawn in, told by its width: "Liberation Sans", "DejaVu Sans" or another.
        const context = document.createElement("canvas").getContext("2d")!;
        const width = (family: string) => {
          context.font = `700 40px ${family}`;
          return context.measureText("Wednesday, September 30").width;
        };
        const used = width(getComputedStyle(document.documentElement).fontFamily);
        return { forms, cut, drawn: ["DejaVu Sans", "Liberation Sans"].find((family) => width(`"${family}", monospace`) === used) ?? "another font" };
      }, { queries, font });
      assert.deepEqual(cut, [], `${kind}, ${drawn}: expected each heading whole in one form`);
      (counts[drawn] ??= {})[kind] = forms;
    }
  }
  t.diagnostic(JSON.stringify(counts));
  // A font of neither name draws its controls no wider than DejaVu Sans, the widest of the common ones, so it leaves as much room.
  const { "another font": other, ...known } = counts;
  assert.deepEqual(known, Object.fromEntries(Object.keys(known).map((font) => [font, fullHeadings[font]])));
  for (const [kind, forms] of Object.entries(other ?? {})) assert.ok(forms["heading-full"] >= fullHeadings["DejaVu Sans"][kind]["heading-full"], `${kind}: ${JSON.stringify(forms)}`);
});

test("at 1920 by 1080 with text at 200%, every calendar view's heading of every month of 2027 draws one form, chosen by the width each form needs, whole on one line and named by its full form, and the toolbar has one height in every view, with editing permitted or not and with a receipt or none", { timeout: 540_000 }, async (t) => {
  const household = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 }, textSize: 200 });
  const failures: string[] = [];
  let height: number | undefined;
  const rows = await everyViewOfEveryMonth(household, async (name, wall) => {
    const measured = await wall.evaluate(measureBars);
    height ??= measured.toolbar;
    if (Math.abs(measured.toolbar - height) > 0.05) failures.push(`${name}: the toolbar is ${measured.toolbar} px, not ${height}`);
    failures.push(...[...measured.problems, ...await wrongWithReceipt(wall)].map((problem) => `${name}: ${problem}`));
    return `${measured.form} "${measured.shownText}" ${measured.heading} px of ${measured.inside}, toolbar ${measured.toolbar} px`;
  });
  t.diagnostic(rows.join("\n"));
  assert.deepEqual(failures, [], "Expected every heading whole on one line, in one form, named in full, and the toolbar one height");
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

/**
 * The navigation bar as Firefox laid it out: where it ends against the window, which of its children lie outside it,
 * the editing state and the calendar-only switch included, and how many lines the editing state takes, against whether
 * a row of the bar has room for it whole.
 */
function measureNavigationBar() {
  const bar = document.querySelector("nav.navigation-bar")!;
  const access = bar.querySelector(".access")!;
  const box = bar.getBoundingClientRect();
  const isOutside = (child: Element) => {
    const inner = child.getBoundingClientRect();
    return inner.left < box.left - 0.5 || inner.right > box.right + 0.5 || inner.top < box.top - 0.5 || inner.bottom > box.bottom + 0.5;
  };
  const outside = Array.from(bar.children).filter(isOutside).map((child) => (child as HTMLElement).innerText);
  // The editing state's width on one line, measured on a copy that may not wrap, against the room inside the bar.
  const oneLine = access.cloneNode(true) as HTMLElement;
  oneLine.style.cssText = "position: absolute; visibility: hidden; white-space: nowrap; width: auto";
  bar.append(oneLine);
  const needs = oneLine.getBoundingClientRect().width + parseFloat(getComputedStyle(access).marginLeft);
  oneLine.remove();
  const style = getComputedStyle(bar);
  const room = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  return {
    windowWidth: document.documentElement.clientWidth, barRight: box.right, outside,
    lines: Math.round(access.getBoundingClientRect().height / parseFloat(getComputedStyle(access).lineHeight)),
    fitsOneLine: needs <= room + 0.5,
  };
}

test("with text at 200%, in a window from 320 to 960 px wide, the navigation bar keeps within the window and holds every control and its editing state, which wraps between its words only where a row of the bar cannot hold it", { timeout: 120_000 }, async (t) => {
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
    for (const child of measured.outside) failures.push(`${width} px: ${JSON.stringify(child)} lies outside the bar`);
    if (measured.fitsOneLine && measured.lines !== 1) failures.push(`${width} px: the editing state takes ${measured.lines} lines where a row holds it whole`);
  }
  t.diagnostic(rows.join("\n"));
  assert.deepEqual(failures, [], "Expected the navigation bar within the window, every child of it in it, its editing state wrapped only where it must be");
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
