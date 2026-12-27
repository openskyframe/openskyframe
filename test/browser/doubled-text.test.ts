import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { wallHooks } from "../../src/browser/wall-markup.ts";
import { rootFontSize, sizes } from "../../src/design-tokens.ts";
import { assertKeyboardReachesEveryControl } from "./page-semantics.ts";
import { defaultRegions, prepareWallLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { allowWallEditing, claimAndPairWall, pairedEditingWall, replaceWithNewPage, unclaimedHousehold } from "./support.ts";

/**
 * Finds what doubled text cuts off or draws over something else, as Firefox laid the page out: a line of text that
 * reaches outside a box that clips what overflows it, a field too narrow for what it holds, two lines of text that
 * cross, and a control that crosses another control or a line of text. Text a screen reader alone is given, and text
 * laid over a control on purpose that lets presses through to it, such as an event's time over its link, are not
 * looked at for that. The page is measured scrolled to its top and then scrolled back, as a toolbar that stays in
 * sight lies over what is scrolled under it by design, whatever the text size. What the page scrolls is the window, or,
 * when the wall frame holds regions, the centre (see scrollerOf); what lies beyond a box that scrolls is scrolled to,
 * not cut off, and is out of sight until then, so only the part a box that scrolls shows can cross anything. The
 * navigation bar at the foot floats over the centre by design too, which floating-bars.test.ts holds to letting
 * everything be scrolled clear of it, so what the centre shows is taken to end where the bar begins.
 */
// Text a screen reader alone is given: the stylesheet's visually hidden text, and the date of a clock that shows its
// time alone.
const screenReaderOnly = `.visually-hidden, [${wallHooks.clockShows}="time"] > [${wallHooks.clockDate}]`;

// What scrolls the page: the wall frame's centre when the frame holds regions and so the viewport (wall-frame.ts), and
// the window otherwise. Run in the page.
function scrollerOf() {
  const centre = document.querySelector(".wall-calendar > main");
  return centre && /auto|scroll/.test(getComputedStyle(centre).overflowY) ? centre : document.scrollingElement!;
}

async function assertNothingClippedOrOverlapped(page: Page, screen: string) {
  const findings = await page.evaluate(({ scrollerOf, screenReaderOnly }) => {
    const scroller = (new Function(`return ${scrollerOf}`)() as () => Element)();
    const [restoreLeft, restoreTop] = [scroller.scrollLeft, scroller.scrollTop];
    scroller.scrollTo({ left: 0, top: 0, behavior: "instant" });
    type Box = { left: number; top: number; right: number; bottom: number };
    const describe = (element: Element) => `${element.localName}${element.classList.length ? `.${[...element.classList].join(".")}` : ""} "${
      (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
    const crosses = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
    // The box between an element and the nearest box that scrolls it that cuts off what overflows it, in the direction
    // it cuts: a box that clips sideways alone, as a heading kept to one line does, lets its text rise and fall past its
    // line. What a box that scrolls holds beyond its edges is scrolled to, not cut off, so the search stops there.
    const clippedBy = (element: Element, box: Box) => {
      for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        if (/auto|scroll/.test(style.overflowY) && /auto|scroll/.test(style.overflowX)) return null;
        const outer = ancestor.getBoundingClientRect();
        const left = outer.left + ancestor.clientLeft, top = outer.top + ancestor.clientTop;
        const sideways = style.overflowX !== "visible", upright = style.overflowY !== "visible";
        if (sideways && (box.left < left - 1 || box.right > left + ancestor.clientWidth + 1)) return ancestor;
        if (upright && (box.top < top - 1 || box.bottom > top + ancestor.clientHeight + 1)) return ancestor;
      }
      return null;
    };
    // The part of a box that its scrolling ancestors show: what lies beyond a box that scrolls is out of sight until it
    // is scrolled to, so it draws over nothing there. Null when none of it shows.
    const shownPart = (element: Element, box: Box): Box | null => {
      let shown: Box = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (!(/auto|scroll/.test(style.overflowY) && /auto|scroll/.test(style.overflowX))) continue;
        const outer = ancestor.getBoundingClientRect();
        const left = outer.left + ancestor.clientLeft, top = outer.top + ancestor.clientTop;
        shown = {
          left: Math.max(shown.left, left), top: Math.max(shown.top, top),
          right: Math.min(shown.right, left + ancestor.clientWidth), bottom: Math.min(shown.bottom, top + ancestor.clientHeight),
        };
      }
      if (floating && element.closest("main")) shown = { ...shown, bottom: Math.min(shown.bottom, floating.getBoundingClientRect().top) };
      return shown.right > shown.left && shown.bottom > shown.top ? shown : null;
    };
    // The one exemption: a block of a timed region, a bar of the week's all-day region, or an entry of the month, one
    // line (#134), may cut its text short with a visible ellipsis, as its link's name and its event's details give the
    // text whole. The box that does so, if any.
    const ellipsizedBy = (owner: Element) => {
      const block = owner.closest(".blocks > li, .lanes > li, td .events > li");
      if (!block) return null;
      for (let element: Element | null = owner; element && element !== block; element = element.parentElement) {
        const style = getComputedStyle(element);
        if (style.textOverflow === "ellipsis" && style.overflowX !== "visible" && element.scrollWidth > element.clientWidth) return element;
      }
      return null;
    };
    // The inert calendar behind an event panel is blurred, and meant to be drawn over.
    const floating = document.querySelector("main ~ .navigation-bar:not([inert] *)");
    const found: string[] = [];

    const lines: { node: Text; owner: Element; box: Box }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const owner = node.parentElement;
      if (!node.textContent?.trim() || !owner || !owner.checkVisibility() || owner.closest(`[inert], option, noscript, script, ${screenReaderOnly}`)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const ellipsis = ellipsizedBy(owner)?.getBoundingClientRect();
      for (const drawn of range.getClientRects()) {
        // Text cut short with an ellipsis is drawn as far as the box that cuts it, across it and no further.
        const box = ellipsis ? { left: Math.max(drawn.left, ellipsis.left), top: drawn.top, right: Math.min(drawn.right, ellipsis.right), bottom: drawn.bottom } : drawn;
        if (box.right - box.left <= 0 || box.bottom - box.top <= 0) continue;
        const clip = clippedBy(owner, box);
        if (clip) found.push(`the text ${describe(owner)} is cut off by ${describe(clip)}`);
        const shown = shownPart(owner, box);
        if (shown) lines.push({ node, owner, box: shown });
      }
    }

    const controls = [...document.querySelectorAll<HTMLElement>("a[href], button, summary, input:not([type=hidden]), select, textarea")]
      .filter((control) => control.checkVisibility() && !control.closest("[inert]"));
    const shownControls = controls.flatMap((control) => {
      const shown = shownPart(control, control.getBoundingClientRect());
      return shown ? [{ control, shown }] : [];
    });
    const measure = document.createElement("span");
    measure.style.position = "absolute";
    measure.style.whiteSpace = "pre";
    document.body.append(measure);
    for (const control of controls) {
      const box = control.getBoundingClientRect();
      const clip = clippedBy(control.parentElement ?? control, box);
      if (clip) found.push(`the control ${describe(control)} is cut off by ${describe(clip)}`);
      // What a field shows, against the room it has for it: the value of a text field, the chosen option of a select,
      // and a date or a date and time as Firefox writes them, beside its calendar button.
      const style = getComputedStyle(control);
      const room = control.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      let shown = "";
      let beside = 0;
      if (control instanceof HTMLSelectElement) shown = control.selectedOptions[0]?.textContent ?? "";
      else if (control instanceof HTMLInputElement && control.type === "date") [shown, beside] = ["12/31/2027", 1.5 * parseFloat(style.fontSize)];
      else if (control instanceof HTMLInputElement && control.type === "datetime-local") [shown, beside] = ["12/31/2027, 12:00 PM", 1.5 * parseFloat(style.fontSize)];
      else if (control instanceof HTMLInputElement && control.type !== "checkbox" && control.scrollWidth > control.clientWidth + 1) {
        found.push(`the field ${describe(control)} is too narrow for what it holds`);
      }
      if (shown) {
        measure.style.font = style.font;
        measure.style.letterSpacing = style.letterSpacing;
        measure.textContent = shown;
        // A font size set from a script is enlarged by the text size again, so the width is scaled back to the field's.
        const width = measure.getBoundingClientRect().width * parseFloat(style.fontSize) / parseFloat(getComputedStyle(measure).fontSize);
        if (width + beside > room + 1) found.push(`the field ${control.localName}[name=${control.getAttribute("name")}] is too narrow for "${shown}"`);
      }
    }
    measure.remove();

    for (const [index, line] of lines.entries()) {
      for (const other of lines.slice(index + 1)) {
        if (other.node !== line.node && crosses(line.box, other.box)) found.push(`the text ${describe(line.owner)} crosses the text ${describe(other.owner)}`);
      }
      if (getComputedStyle(line.owner).pointerEvents === "none") continue;
      for (const { control, shown } of shownControls) {
        if (!control.contains(line.node) && crosses(line.box, shown)) found.push(`the text ${describe(line.owner)} crosses the control ${describe(control)}`);
      }
    }
    for (const [index, { control, shown }] of shownControls.entries()) {
      for (const other of shownControls.slice(index + 1)) {
        if (!control.contains(other.control) && !other.control.contains(control) && crosses(shown, other.shown)) {
          found.push(`the control ${describe(control)} crosses the control ${describe(other.control)}`);
        }
      }
    }
    scroller.scrollTo({ left: restoreLeft, top: restoreTop, behavior: "instant" });
    return [...new Set(found)];
  }, { scrollerOf: scrollerOf.toString(), screenReaderOnly });
  assert.deepEqual(findings.map((finding) => `${screen}: ${finding}`), [], `${screen}: expected nothing cut off or drawn over at doubled text size`);
}

test("at doubled text size in Firefox, nothing on the month view or an event form is cut off or drawn over anything else", { timeout: 90_000 }, async (t) => {
  const household = await unclaimedHousehold(t, { viewport: { width: 1920, height: 1080 }, textSize: 200 });
  const { admin, origin, setupCode } = household;
  await claimAndPairWall(admin, household.wall, origin, setupCode);
  await allowWallEditing(admin);
  const month = origin + "/wall/calendar?month=2027-06";
  const wall = await replaceWithNewPage(household.wall, month);
  assert.equal(await wall.evaluate(() => getComputedStyle(document.documentElement).fontSize), `${2 * rootFontSize}px`, "Expected text at twice its size");

  // A day with a long timed event that has details and an all-day event, and a series over the next three days.
  const add = async (fill: () => Promise<void>) => {
    await wall.getByRole("link", { name: "Add event" }).click();
    await fill();
    await wall.getByRole("button", { name: "Save event" }).click();
    await wall.getByRole("status").filter({ hasText: "Event saved." }).waitFor();
  };
  await add(async () => {
    await wall.getByLabel("Title").fill("Parent and teacher conference about the spring term");
    await wall.getByLabel("Start", { exact: true }).fill("2027-06-08T15:30");
    await wall.getByLabel("End", { exact: true }).fill("2027-06-08T16:45");
    await wall.getByLabel("Location").fill("Room 12, north building");
    await wall.getByLabel("Notes").fill("Bring the reading log");
  });
  await add(async () => {
    await wall.getByLabel("Title").fill("Family day");
    await wall.getByLabel("Event type").selectOption("all-day");
    await wall.getByLabel("First day", { exact: true }).fill("2027-06-08");
    await wall.getByLabel("Last day", { exact: true }).fill("2027-06-08");
  });
  await add(async () => {
    await wall.getByLabel("Title").fill("Swimming lessons");
    await wall.getByLabel("Start", { exact: true }).fill("2027-06-09T17:00");
    await wall.getByLabel("End", { exact: true }).fill("2027-06-09T18:00");
    await wall.getByRole("combobox", { name: "Repeats", exact: true }).selectOption({ label: "Daily" });
    await wall.getByRole("combobox", { name: "Ends", exact: true }).selectOption({ label: "After a number of occurrences" });
    await wall.getByLabel("Number of occurrences", { exact: true }).fill("3");
  });
  // The month leaves the event's details to its event view, and each entry is one line, cut short with an ellipsis
  // where its date's cell is too narrow for it (#134).
  assert.equal(await wall.locator(".calendar details").count(), 0);
  // Scrolled down, as pressing an entry near the window's bottom edge scrolls it, the glass toolbar lies over the
  // month by design; that is not doubled text drawing anything over anything else.
  const scrolledTop = (scrollerOf: string) => {
    const scroller = (new Function(`return ${scrollerOf}`)() as () => Element)();
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: "instant" });
    return scroller.scrollTop;
  };
  assert.ok(await wall.evaluate(scrolledTop, scrollerOf.toString()) > 0, "Expected the month scrolled under the glass toolbar");
  await assertNothingClippedOrOverlapped(wall, "month view");
  // The centre keeps what Tab scrolls to clear of the toolbar as tall as it is drawn, not as tall as it is at the
  // default text size.
  const clearance = await wall.evaluate(() => {
    const toolbar = document.querySelector("[data-toolbar]")!;
    const centre = toolbar.closest("main")!;
    return { padding: getComputedStyle(centre).scrollPaddingTop, toolbar: toolbar.getBoundingClientRect().bottom - centre.getBoundingClientRect().top };
  });
  assert.ok(Math.abs(parseFloat(clearance.padding) - (clearance.toolbar + sizes.space[2])) < 0.5, `Expected the toolbar's foot and 12 px: ${JSON.stringify(clearance)}`);
  // The month is taller than the window now, so Tab scrolls it under the glass toolbar, which leaves focus in sight.
  assert.ok(await wall.evaluate((scrollerOf) => {
    const scroller = (new Function(`return ${scrollerOf}`)() as () => Element)();
    return scroller.scrollHeight > scroller.clientHeight;
  }, scrollerOf.toString()), "Expected a month taller than what shows it");
  await assertKeyboardReachesEveryControl(wall, "month view at doubled text size");

  // The week of those events, whose headings and lanes stay in place over its timed regions as they scroll.
  await wall.getByRole("link", { name: "Week", exact: true }).click();
  await wall.getByRole("heading", { name: "May 30 – June 5, 2027" }).waitFor();
  await wall.getByRole("link", { name: "Next week", exact: true }).click();
  await wall.getByRole("heading", { name: "June 6 – 12, 2027" }).waitFor();
  await assertNothingClippedOrOverlapped(wall, "week view");
  await assertKeyboardReachesEveryControl(wall, "week view at doubled text size");
  await wall.getByRole("link", { name: "Month", exact: true }).click();
  await wall.getByRole("heading", { name: "June 2027" }).waitFor();

  // The add form with every control the recurrence controls can show, then with the all-day fields.
  await wall.getByRole("link", { name: "Add event" }).click();
  await wall.getByRole("combobox", { name: "Repeats", exact: true }).selectOption({ label: "Weekly" });
  await wall.getByRole("combobox", { name: "Ends", exact: true }).selectOption({ label: "On a date" });
  await wall.getByLabel("End date", { exact: true }).waitFor();
  await assertNothingClippedOrOverlapped(wall, "add form for a weekly series that ends on a date");
  await wall.getByLabel("Event type").selectOption("all-day");
  await wall.getByLabel("Last day", { exact: true }).waitFor();
  await assertNothingClippedOrOverlapped(wall, "add form for an all-day event");
});

test("at doubled text size in Firefox, a clock of one unit shows its time, with its date when the widget holds both and alone when it does not, keeps its date in its name, and nothing on the month view is cut off or drawn over anything else", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 }, textSize: 200 });
  withDatabase(dataDirectory, (database) => prepareWallLayout(database).storeRegions({
    ...defaultRegions,
    right: { on: true, size: "medium", placements: [{ type: "clock", size: "small", options: {} }] },
  }));
  const wall = await replaceWithNewPage(paired, origin + "/wall/calendar?month=2027-06");
  assert.equal(await wall.locator(`[${wallHooks.widgetUnits}="1"] [${wallHooks.clock}]`).count(), 1, "Expected a clock of one unit");
  await wall.locator(`[${wallHooks.clockTime}]`).waitFor();
  // Which of the two it shows depends on the font: with DejaVu Sans, as on the CI runners, the date takes two lines
  // and the widget holds the time alone; with a narrower font it holds both.
  const shows = await wall.locator(`[${wallHooks.clockShows}]`).getAttribute(wallHooks.clockShows);
  const date = String(await wall.locator(`[${wallHooks.clockDate}]`).textContent());
  assert.match(date, /^[A-Z][a-z]+day, /);
  assert.equal(await wall.getByRole("link", { name: date }).count(), 1, `Expected the clock's name to hold "${date}"`);
  const dateBox = await wall.locator(`[${wallHooks.clockDate}]`).boundingBox();
  if (shows === "time") assert.ok(dateBox && dateBox.width <= 1 && dateBox.height <= 1, `Expected the date out of sight, not ${JSON.stringify(dateBox)}`);
  else assert.ok(shows === "time-and-date" && dateBox && dateBox.height > 20, `Expected the time and the date, not ${shows} with ${JSON.stringify(dateBox)}`);
  await assertNothingClippedOrOverlapped(wall, `month view with a clock of one unit showing ${shows}`);
});
