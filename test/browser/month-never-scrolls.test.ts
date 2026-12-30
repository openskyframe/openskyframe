// On a wall display of 1920 x 1080 or larger at normal text size the month never scrolls (#443), in every layout the
// layout editor accepts, with five weeks and six, with the profile filter and with a profile hidden, however many
// events and meals a date has. A date draws what fits, its text smaller where it has meals, and one "+N more" counts
// the events and the meals it hides, meals first. Each case is looked at in both themes and in the two fonts a wall
// display is most often drawn in.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { wallHooks } from "../../src/browser/wall-markup.ts";
import { layoutProblems, defaultRegions, prepareWallLayout, type RegionLayout, type RegionName } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { drawnIn } from "./all-day-view.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";
import { widgetFonts } from "./widget-layout.ts";

type Regions = Readonly<Record<RegionName, RegionLayout>>;
const off: RegionLayout = { on: false, size: "medium", placements: [] };
const on = (size: RegionLayout["size"]): RegionLayout => ({ on: true, size, placements: [] });
const layouts = {
  "the default layout": defaultRegions,
  "one side region": { top: off, right: off, bottom: off, left: on("wide") },
  "both side regions at their widest": { top: off, right: on("wide"), bottom: off, left: on("wide") },
  "the top and bottom regions at their tallest": { top: on("tall"), right: off, bottom: on("tall"), left: off },
  "all four regions at their largest": { top: on("tall"), right: on("wide"), bottom: on("tall"), left: on("wide") },
} satisfies Record<string, Regions>;
const largest = "all four regions at their largest";

const storeRegions = (dataDirectory: string, regions: Regions) =>
  withDatabase(dataDirectory, (database) => { prepareWallLayout(database).storeRegions(regions); });

const slots = ["breakfast", "lunch", "dinner", "snack"];
const entries = ["Pancakes with blueberries and maple syrup", "Soup", "Tacos, rice and salad", "Apples and peanut butter"];

/** What the dates of a month hold: how many events and how many meals. The fifteen events leave "+14 more", or "+15 more", beside the number. */
const held = { both: [6, 4], meals: [0, 4], events: [6, 0], few: [1, 2], single: [0, 1], most: [15, 0] } as const;
const crowded = {
  "2027-05": { both: "2027-05-12", meals: "2027-05-19", events: "2027-05-26", few: "2027-05-31", single: "2027-05-01", most: "2027-05-05" },
  "2027-06": { both: "2027-06-16", meals: "2027-06-23", events: "2027-06-30", few: "2027-06-09", single: "2027-06-01", most: "2027-06-24" },
} as const;

/** Fills the dates of May and June 2027, of six weeks and five, and shows the meal overlay. July and October stay empty. */
function crowd(dataDirectory: string) {
  withDatabase(dataDirectory, (database) => {
    const event = database.prepare(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES (?, ?, ?, ?, ?, '', '', ?)`);
    const meal = database.prepare("INSERT INTO meal_slots (date, slot, entry, revision) VALUES (?, ?, ?, ?)");
    let id = 0;
    const next = () => `7a8b9c0d-${String(id++).padStart(4, "0")}-4f60-8a9b-1c2d3e4f5a6b`;
    for (const dates of Object.values(crowded)) {
      for (const [kind, date] of Object.entries(dates)) {
        const [events, meals] = held[kind as keyof typeof held];
        const following = new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
        for (let index = 0; index < events; index++) {
          if (index === 0 && events > 1) event.run(next(), "all-day", date, following, "Grandparents visit", null);
          else {
            const [startsAt, endsAt] = [20 * index, 20 * index + 15].map((minutes) => new Date(Date.parse(`${date}T14:00:00Z`) + minutes * 60_000).toISOString());
            event.run(next(), "timed", startsAt, endsAt, `Football practice ${index}`, "America/Chicago");
          }
        }
        for (let index = 0; index < meals; index++) meal.run(date, slots[index], entries[index], next());
      }
    }
    database.prepare("INSERT INTO meal_overlay (singleton, shown) VALUES (1, 1)").run();
  });
}

/** The month at `month`, once the script has fitted it. */
async function openMonth(wall: Page, origin: string, month: string) {
  await wall.goto(`${origin}/wall/calendar?month=${month}`);
  await wall.locator("[data-paired-calendar] tbody").waitFor();
}

type Look = { least: number; today?: string; themes: readonly string[]; fonts: readonly string[]; month: string; links?: boolean };

/**
 * Everything that is wrong with the month as Firefox lays it out in each theme and font asked for: that it scrolls, or
 * what a date draws, hides, counts and names. With what each date draws in the last of them. `today` is drawn as today
 * is, whatever the day of the test.
 */
function wrongWithMonth(wall: Page, look: Look) {
  return wall.evaluate(async ({ least, themes, fonts, month, links = true, today, themeHook }) => {
    const root = document.documentElement;
    const centre = document.querySelector("main")!;
    const calendar = document.querySelector<HTMLElement>(".calendar:has(> table)")!;
    const problems: string[] = [];
    const frames = async (count: number) => { for (let frame = 0; frame < count; frame++) await new Promise(requestAnimationFrame); };
    const round = (length: number) => Math.round(length * 100) / 100;
    const drawn = (element: Element) => element.checkVisibility();
    const themeWas = root.getAttribute(themeHook);
    if (today) {
      for (const was of calendar.querySelectorAll("[aria-current]")) was.removeAttribute("aria-current");
      calendar.querySelector(`.day-number[datetime="${today}"]`)!.setAttribute("aria-current", "date");
    }
    let dates: { date: string; events: number; meals: number; hiddenEvents: number; hiddenMeals: number; size: number; more: string | null }[] = [];
    let week = 0;

    for (const font of fonts) for (const theme of themes) {
      root.setAttribute(themeHook, theme);
      root.style.fontFamily = `"${font}"`;
      // The script fits the month as its calendar changes size, which another font alone does not do.
      calendar.style.width = "90%";
      await frames(3);
      calendar.style.width = "";
      await frames(3);
      const wrong = (what: string) => problems.push(`${theme}, ${font}: ${what}`);

      // The theme and the font asked for are the ones drawn: a font is there when a text is as wide whatever stands behind it.
      if (getComputedStyle(root).colorScheme !== theme) wrong("the theme is not the one drawn");
      const context = document.createElement("canvas").getContext("2d")!;
      const width = (behind: string) => { context.font = `600 18px "${font}", ${behind}`; return context.measureText("Wednesday, September 30").width; };
      const probe = document.body.appendChild(document.createElement("span"));
      probe.style.cssText = "position: absolute; white-space: nowrap; font-weight: 600; font-size: 18px";
      probe.textContent = "Wednesday, September 30";
      const probed = probe.getBoundingClientRect().width;
      probe.remove();
      if (width("monospace") !== width("serif") || Math.abs(probed - width("serif")) > 0.5) wrong("the font is not the one drawn");

      for (const [what, box] of [["the centre", centre], ["the window", root]] as const) {
        if (box.scrollHeight > box.clientHeight) wrong(`${what} scrolls down by ${box.scrollHeight - box.clientHeight} px`);
        if (box.scrollWidth > box.clientWidth) wrong(`${what} scrolls sideways by ${box.scrollWidth - box.clientWidth} px`);
      }
      const weeks = [...calendar.querySelectorAll("tbody > tr")].map((row) => row.getBoundingClientRect().height);
      week = Math.min(...weeks);
      if (Math.max(...weeks) - week > 1) wrong(`the weeks are ${weeks.map(round).join(", ")} px tall`);
      const frame = calendar.getBoundingClientRect();
      const numbers: DOMRect[] = [];

      dates = [...calendar.querySelectorAll<HTMLElement>("tbody td:not(.outside)")].map((cell) => {
        const date = cell.querySelector("time")!.getAttribute("datetime")!;
        const cellBox = cell.getBoundingClientRect();
        const off = (what: string) => wrong(`${date}, in a week of ${round(cellBox.height)} px: ${what}`);
        const number = cell.firstElementChild!;
        numbers.push(number.getBoundingClientRect());
        if (!drawn(number) || !number.textContent?.trim()) off("no number");
        const events = [...cell.querySelectorAll<HTMLElement>(".events > li:not([data-more-on-date])")];
        const meals = [...cell.querySelectorAll<HTMLElement>(".meals > li")];
        const mores = [...cell.querySelectorAll<HTMLElement>("[data-more-on-date]")].filter(drawn);
        const [shownEvents, shownMeals] = [events.filter(drawn), meals.filter(drawn)];
        const [hiddenEvents, hiddenMeals] = [events.length - shownEvents.length, meals.length - shownMeals.length];
        const lines = [...shownEvents, ...shownMeals];
        const hidden = hiddenEvents + hiddenMeals;

        // One "+N more" for all that is hidden, and none for nothing.
        if (mores.length !== (hidden ? 1 : 0)) off(`${mores.length} "+N more" for ${hidden} hidden`);
        const [more] = mores;
        if (more) {
          const counted = [[hiddenEvents, "event"], [hiddenMeals, "meal"]].filter(([count]) => count).map(([count, what]) => `${count} ${what}${count === 1 ? "" : "s"}`);
          const [year, monthOf, day] = date.split("-").map(Number);
          const named = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(Date.UTC(year, monthOf - 1, day));
          const [words, name] = [more.textContent?.trim(), more.querySelector("a")?.getAttribute("aria-label")];
          if (words !== `+${hidden} more`) off(`"${words}" for ${hidden} hidden`);
          if (links && name !== `+${hidden} more: ${counted.join(" and ")}, ${named}`) off(`"${words}" is named "${name}"`);
        }
        if (hiddenEvents && shownMeals.length) off("a meal is drawn while an event is hidden");
        const holds = events.length + meals.length;
        // The line between two weeks takes 1 px of a week, and the browser's rounding a little. A number and one line are 48 px each.
        if (holds && cellBox.height - 1 >= 96.1 && !lines.length) off("no line where one fits under the number");
        if (cellBox.height - 1 < 96 - 0.05 && lines.length) off("a line where none fits");
        if (more && !lines.length && Math.abs(more.getBoundingClientRect().top - numbers.at(-1)!.top) > 1) off(`"${more.textContent}" is not on the number's row`);

        // What it draws is whole, in its date, touch sized, and over nothing else.
        const parts = [number, ...mores, ...lines].map((part) => ({ part, box: part.getBoundingClientRect(), says: part.textContent?.replace(/\s+/g, " ").trim() }));
        for (const [at, { part, box, says }] of parts.entries()) {
          if (box.top < cellBox.top - 0.1 || box.bottom > cellBox.bottom + 0.1 || box.left < cellBox.left - 0.1 || box.right > cellBox.right + 0.1) off(`"${says}" is not inside its date`);
          for (const other of parts.slice(at + 1)) {
            if (box.right > other.box.left + 0.1 && other.box.right > box.left + 0.1 && box.bottom > other.box.top + 0.1 && other.box.bottom > box.top + 0.1) off(`"${says}" lies over "${other.says}"`);
          }
          const words = document.createRange();
          words.selectNodeContents(part);
          for (const text of part.querySelectorAll(".event-title, .event-timing, .meal-entry, .meal-slot-name")) {
            if (text.scrollHeight > text.clientHeight + 1) off(`"${says}" is cut off at its foot`);
          }
          if (part !== number && !part.querySelector(".event-title, .meal-entry") && [...words.getClientRects()].some((piece) => piece.left < box.left || piece.right > box.right)) off(`"${says}" runs out of its box`);
          const link = part.matches("a") ? part as HTMLElement : part.querySelector<HTMLElement>("a");
          if (!links) {
            if (part.matches("a") || link) off(`"${says}" is a link`);
            continue;
          }
          if (!link) { off(`"${says}" is no link`); continue; }
          const touch = link.getBoundingClientRect();
          if (touch.height < least - 0.02 || touch.width < 48 - 0.02) off(`the link of "${says}" is ${round(touch.width)} x ${round(touch.height)} px`);
          const top = document.elementFromPoint((touch.left + touch.right) / 2, (touch.top + touch.bottom) / 2);
          if (!top || !link.contains(top) && !top.contains(link) || top === calendar) off(`something lies over "${says}"`);
          // Its focus outline is whole: the calendar cuts off what lies outside it.
          link.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
          const { outlineStyle, outlineWidth, outlineOffset, outlineColor, backgroundColor } = getComputedStyle(link);
          const past = parseFloat(outlineWidth) + parseFloat(outlineOffset);
          // An outline inside its link leaves a number and "+N more" whole. A line has more room round its words, and may cut them short.
          const inner = -parseFloat(outlineOffset);
          if (inner > 0 && !part.querySelector(".event-title, .meal-entry")) {
            const text = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
            while (text.nextNode()) {
              if (!text.currentNode.nodeValue?.trim()) continue;
              words.selectNodeContents(text.currentNode);
              const { left, right } = words.getBoundingClientRect();
              // The first and the last letter have more than half a px of nothing at their sides.
              if (left < touch.left + inner - 0.5 || right > touch.right - inner + 0.5) off(`the focus outline of "${says}" cuts through it: ${round(right - left)} px in ${round(touch.width - 2 * inner)} px`);
            }
          }
          if (outlineStyle === "none" || parseFloat(outlineWidth) < 3 || outlineColor === backgroundColor) off(`"${says}" has no focus outline`);
          if (touch.left - past < frame.left + 1 || touch.right + past > frame.right - 1 || touch.bottom + past > frame.bottom - 1) off(`the focus outline of "${says}" is cut off`);
          link.blur();
        }

        // The size of its text, and that nothing is hidden or smaller than it need be.
        const sizes = [...new Set(lines.flatMap((line) => [...line.querySelectorAll(".event-title, .meal-entry")]).map((text) => round(parseFloat(getComputedStyle(text).fontSize))))];
        if (sizes.length > 1) off(`text of ${sizes.join(" and ")} px`);
        const [size = 0] = sizes;
        if (lines.length && !meals.length && size !== 19.13 && size !== 19.12) off(`an event's text is ${size} px on a date with events alone`);
        if (lines.length && (size < 16.87 || size > 19.13)) off(`text of ${size} px`);
        if (lines.length && meals.length && hidden && size > 16.88) off(`text of ${size} px on a date that hides ${hidden}`);
        const foot = () => Math.max(...[...cell.querySelectorAll("li")].filter(drawn).map((line) => line.getBoundingClientRect().bottom)) + parseFloat(getComputedStyle(cell).paddingBottom);
        if (lines.length && !hidden && size < 19) {
          const smaller = cell.getAttribute("data-month-text")!;
          cell.removeAttribute("data-month-text");
          if (foot() <= cellBox.top + cellBox.height - 0.5) off("smaller text where all of it fits at its usual size");
          cell.setAttribute("data-month-text", smaller);
        }
        if (hidden) {
          const next = [...events, ...meals].find((line) => !drawn(line))!;
          next.hidden = false;
          if (hidden === 1) more.hidden = true;
          if (foot() <= cellBox.top + cellBox.height - 0.5) off("one more line fits");
          next.hidden = true;
          more.hidden = false;
        }
        return { date, events: shownEvents.length, meals: shownMeals.length, hiddenEvents, hiddenMeals, size, more: more?.textContent?.trim() ?? null };
      });
      if (dates.length < 28 || !dates[0].date.startsWith(month)) wrong(`${dates.length} dates of ${dates[0]?.date}`);

      // A month with nothing in it says so inside its grid, over no number.
      const empty = calendar.querySelector(".empty");
      const nothing = dates.every(({ events, hiddenEvents }) => events + hiddenEvents === 0);
      if (nothing !== (empty !== null && drawn(empty))) wrong(`says it is empty: ${empty !== null}`);
      if (empty) {
        const words = document.createRange();
        words.selectNodeContents(empty);
        for (const box of [empty.getBoundingClientRect(), words.getBoundingClientRect()]) {
          if (box.bottom > frame.bottom + 0.1 || box.left < frame.left || box.right > frame.right) wrong("the words of an empty month are outside the grid");
          if (numbers.some((number) => box.right > number.left && number.right > box.left && box.bottom > number.top + 0.1 && number.bottom > box.top + 0.1)) wrong("the words of an empty month cover a number");
        }
      }
    }
    if (themeWas === null) root.removeAttribute(themeHook);
    else root.setAttribute(themeHook, themeWas);
    return { problems, dates, week: round(week) };
  }, { ...look, themeHook: wallHooks.appearanceTheme });
}

async function addProfiles(admin: Page, origin: string) {
  await admin.goto(origin + "/admin/profiles");
  for (const name of ["Parent", "Teen"]) {
    await admin.getByLabel("Name", { exact: true }).fill(name);
    await admin.getByRole("button", { name: "Add profile" }).click();
    await admin.getByRole("link", { name: `Edit ${name}` }).waitFor();
  }
}

const screen = { width: 1920, height: 1080 };
const both = { themes: ["light", "dark"], fonts: widgetFonts };
const newMonth = async (wall: Page, viewport = screen) => {
  const opened = await replaceWithNewPage(wall);
  await opened.setViewportSize(viewport);
  return opened;
};

test("at 1920 by 1080 the month never scrolls, crowded or empty, with five weeks and six, in every layout, with no filter, with the profile filter and with a profile hidden, in both themes and both fonts", { timeout: 400_000 }, async (t) => {
  const { admin, origin, dataDirectory, wall: paired } = await pairedEditingWall(t);
  crowd(dataDirectory);
  let wall = paired;
  const problems: string[] = [];
  const seen: string[] = [];

  const check = async (filter: string) => {
    for (const [layout, regions] of Object.entries(layouts)) {
      assert.deepEqual(layoutProblems({ regions }, []), [], `The layout editor accepts ${layout}`);
      storeRegions(dataDirectory, regions);
      wall = await newMonth(wall);
      for (const [month, weeks] of [["2027-05", 6], ["2027-06", 5], ["2027-10", 6], ["2027-07", 5]] as const) {
        await openMonth(wall, origin, month);
        assert.equal(await wall.locator("tbody > tr").count(), weeks);
        const least = layout === largest && weeks === 6 && filter === "a profile hidden" ? 46 : 48;
        const label = `${layout}, ${weeks} weeks, ${filter}`;
        const look = await wrongWithMonth(wall, { ...both, least, month, ...month === "2027-05" && { today: "2027-05-29" } });
        problems.push(...look.problems.map((problem) => `${label}: ${problem}`));
        if (!(month in crowded)) continue;
        const dates = crowded[month as keyof typeof crowded];
        const drew = Object.entries(dates).map(([kind, on]) => {
          const found = look.dates.find(({ date }) => date === on)!;
          const [events, meals] = held[kind as keyof typeof held];
          assert.deepEqual([found.events + found.hiddenEvents, found.meals + found.hiddenMeals], [events, meals], `${label}: ${kind}`);
          return `${kind} ${found.events}+${found.meals}${found.more ? ` ${found.more}` : ""}`;
        });
        seen.push(`${label}: ${look.week} px; ${drew.join(", ")}`);
      }
    }
  };
  await check("no filter");

  await addProfiles(admin, origin);
  await check("the profile filter");

  storeRegions(dataDirectory, defaultRegions);
  wall = await replaceWithNewPage(wall, `${origin}/wall/calendar?month=2027-06`);
  await wall.getByRole("button", { name: "Hide events for Teen" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor();
  await check("a profile hidden");

  for (const line of seen) t.diagnostic(line);
  assert.deepEqual(problems, [], `${problems.length} problems`);
});

test("\"+N more\" opens a date's day view with every event and meal it counted, the month fits again as meals and a profile are hidden and shown, and a date with room shows its four meals", { timeout: 120_000 }, async (t) => {
  const { admin, origin, dataDirectory, wall: paired } = await pairedEditingWall(t);
  crowd(dataDirectory);
  await addProfiles(admin, origin);
  storeRegions(dataDirectory, layouts["both side regions at their widest"]);
  let wall = await newMonth(paired);

  const june = crowded["2027-06"];
  for (const [date, says, name] of [
    [june.events, /^\+\d more$/, /^\+(\d) more: \1 events, Wednesday, June 30$/],
    [june.meals, /^\+\d more$/, /^\+(\d) more: \1 meals, Wednesday, June 23$/],
    [june.both, /^\+\d more$/, /^\+\d more: \d events? and 4 meals, Wednesday, June 16$/],
    [june.few, /^\+2 more$/, /^\+2 more: 2 meals, Wednesday, June 9$/],
  ] as const) {
    await openMonth(wall, origin, "2027-06");
    const more = wall.locator(`td:has(time[datetime="${date}"]) [data-more-on-date] a`);
    assert.match(await more.innerText(), says);
    assert.match(await more.getAttribute("aria-label") ?? "", name);
    await more.click();
    await wall.waitForURL((url) => url.search === `?view=day&date=${date}`);
    await wall.locator(".day-view").waitFor();
    const kind = Object.entries(june).find(([, on]) => on === date)![0] as keyof typeof held;
    const [events, meals] = held[kind];
    assert.equal(await wall.locator(".day-view .meals > li").count(), meals, kind);
    const titles = await wall.locator(".day-view .event-title").allInnerTexts();
    const more2 = await wall.locator(".day-view li.more").allInnerTexts();
    assert.equal(titles.length + more2.reduce((sum, words) => sum + Number(/\d+/.exec(words)?.[0]), 0), events, `${kind}: ${titles.join()} ${more2.join()}`);
  }

  // The toggles draw the month again, with nothing to scroll.
  await openMonth(wall, origin, "2027-06");
  const fits = async (what: string) => {
    await wall.locator("[data-paired-calendar] tbody").waitFor();
    const { problems, dates } = await wrongWithMonth(wall, { least: 48, themes: ["light"], fonts: ["DejaVu Sans"], month: "2027-06" });
    assert.deepEqual(problems, [], what);
    return dates.find(({ date }) => date === june.few)!;
  };
  const mealsSwitch = (pressed: boolean) => wall.getByRole("button", { name: "Meals on the calendar", exact: true, pressed });
  assert.equal((await fits("meals shown")).more, "+2 more");
  await mealsSwitch(true).click();
  await mealsSwitch(false).waitFor();
  assert.equal((await fits("meals hidden")).more, null);
  await mealsSwitch(false).click();
  await mealsSwitch(true).waitFor();
  assert.equal((await fits("meals shown again")).more, "+2 more");
  await wall.getByRole("button", { name: "Hide events for Teen" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor();
  await fits("a profile hidden");
  await wall.getByRole("button", { name: "Show everyone" }).click();
  await wall.getByText("Hidden: events for Teen.", { exact: true }).waitFor({ state: "detached" });
  await fits("everyone shown");

  // On a taller screen a date has room for every meal, and shows them all.
  storeRegions(dataDirectory, defaultRegions);
  wall = await newMonth(wall, { width: 1920, height: 2400 });
  await openMonth(wall, origin, "2027-06");
  const tall = await wrongWithMonth(wall, { ...both, least: 48, month: "2027-06" });
  assert.deepEqual(tall.problems, []);
  const { events, meals, more, size } = tall.dates.find(({ date }) => date === june.meals)!;
  assert.deepEqual([events, meals, more], [0, 4, null]);
  t.diagnostic(`four meals on a week of ${tall.week} px at ${size} px`);
});

/** How far the wall page can be scrolled, its centre and its window together, in CSS px, once the script has had time to fit the month. */
const scrollsBy = (wall: Page) => wall.evaluate(async () => {
  for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame);
  let by = 0;
  for (const scroller of [document.querySelector("main")!, document.documentElement]) {
    scroller.scrollTop = 9999;
    by += scroller.scrollTop;
    scroller.scrollTop = 0;
  }
  return by;
});

// The weeks hold the calendar as tall as they are, so a window that gets lower changes the centre and not the calendar.
// Without a region it does not even change the centre, which then is as tall as what it holds.
for (const pixels of [1, 1.25, 1.5]) test(`the month still does not scroll as its window gets lower and higher again, at ${pixels} device pixels to one of CSS`, { timeout: 90_000 }, async (t) => {
  const { origin, dataDirectory, wall: paired } = await pairedEditingWall(t, { firefoxSettings: { "layout.css.devPixelsPerPx": String(pixels) } });
  crowd(dataDirectory);
  let wall = paired;
  const problems: string[] = [];
  for (const [layout, regions] of Object.entries({ "the default layout": defaultRegions, "no region": { top: off, right: off, bottom: off, left: off } })) {
    storeRegions(dataDirectory, regions);
    wall = await newMonth(wall, { width: 1920, height: 1099 });
    for (const month of ["2027-05", "2027-06", "2027-07"]) {
      await wall.setViewportSize({ width: 1920, height: 1099 });
      await openMonth(wall, origin, month);
      for (const height of [1099, 1095, 1090, 1087, 1086, 1083, 1080, 1200, 1081]) {
        await wall.setViewportSize({ width: 1920, height });
        const by = await scrollsBy(wall);
        if (by > 0) problems.push(`${layout}, ${month}, ${height} px high: by ${by} px`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

// Neither changes the size of the window, of the centre or of the month: its weeks hold it as tall as they are.
test("the month still does not scroll as the profile filter, or with no region the navigation bar, takes more room while the window stays", { timeout: 90_000 }, async (t) => {
  const { admin, origin, dataDirectory, wall: paired } = await pairedEditingWall(t);
  crowd(dataDirectory);
  await addProfiles(admin, origin);
  let wall = paired;
  const problems: string[] = [];
  for (const [layout, regions, grows] of [
    ["the default layout", defaultRegions, "form.profile-filter"],
    ["no region", { top: off, right: off, bottom: off, left: off }, "form.profile-filter"],
    ["no region", { top: off, right: off, bottom: off, left: off }, ".navigation-bar"],
  ] as const) {
    storeRegions(dataDirectory, regions);
    wall = await newMonth(wall);
    await openMonth(wall, origin, "2027-05");
    const week = () => wall.evaluate(() => document.querySelector("tbody > tr")!.getBoundingClientRect().height);
    const before = await week();
    for (const more of [66, 0]) {
      await wall.locator(grows).evaluate((element, more) => { (element as HTMLElement).style.minHeight = more ? `${element.getBoundingClientRect().height + more}px` : ""; }, more);
      const by = await scrollsBy(wall);
      if (by > 0) problems.push(`${layout}, ${grows} by ${more} px: scrolls by ${by} px`);
      if (more ? await week() > before - 5 : Math.abs(await week() - before) > 0.5) problems.push(`${layout}, ${grows} by ${more} px: weeks of ${await week()} px, before ${before} px`);
    }
  }
  assert.deepEqual(problems, []);
});

// A window that gets another size is told of before the page has noted how tall the navigation bar now is (keepBarClear).
for (const font of widgetFonts) test(`a month whose window gets another size, in which the navigation bar wraps, is fitted as in a page opened in that window, in ${font}`, { timeout: 90_000 }, async (t) => {
  const { origin, dataDirectory, wall: paired } = await pairedEditingWall(t);
  crowd(dataDirectory);
  await drawnIn(paired, font);
  const wall = await newMonth(paired);
  const fitted = async () => {
    const by = await scrollsBy(wall);
    return wall.evaluate((by) => {
      const height = (selector: string) => Math.round(document.querySelector(selector)!.getBoundingClientRect().height * 100) / 100;
      return { week: height("tbody > tr"), bar: height(".navigation-bar"), by };
    }, by);
  };
  await openMonth(wall, origin, "2027-06");
  const bars = new Set([(await fitted()).bar]);
  for (const [width, height] of [[1080, 1920], [800, 1600], [1080, 1920], [1920, 1080]]) {
    await wall.setViewportSize({ width, height });
    const turned = await fitted();
    await openMonth(wall, origin, "2027-06");
    assert.deepEqual(turned, await fitted(), `${width} by ${height}`);
    bars.add(turned.bar);
  }
  assert.ok(bars.size > 1, "the navigation bar never wraps");
});

test("while the centre changes size, the month is fitted once a frame, and not at all once it stays", { timeout: 60_000 }, async (t) => {
  const { origin, dataDirectory, wall: paired } = await pairedEditingWall(t);
  crowd(dataDirectory);
  storeRegions(dataDirectory, layouts["both side regions at their widest"]);
  const wall = await newMonth(paired, { width: 1920, height: 1200 });
  await openMonth(wall, origin, "2027-05");
  const { resized, still, weeks } = await wall.evaluate(async () => {
    const calendar = document.querySelector<HTMLElement>(".calendar:has(> table)")!;
    const centre = document.querySelector("main")!;
    const frame = () => new Promise(requestAnimationFrame);
    const setProperty = calendar.style.setProperty.bind(calendar.style);
    // Each fit begins with weeks of no height.
    let fits = 0;
    calendar.style.setProperty = (name, value) => {
      if (name === "--month-week-height" && value === "0px") fits++;
      setProperty(name, value);
    };
    centre.style.flex = "none";
    for (let count = 0; count < 5; count++) await frame();
    const weeks = new Set<string>();
    const before = fits;
    for (let step = 0; step < 20; step++) {
      centre.style.height = `${1000 - 5 * step}px`;
      await frame();
      weeks.add(calendar.style.getPropertyValue("--month-week-height"));
    }
    const resized = fits - before;
    await frame();
    const settled = fits;
    for (let count = 0; count < 10; count++) await frame();
    return { resized, still: fits - settled, weeks: weeks.size };
  });
  t.diagnostic(`${resized} fits in 20 frames, ${still} after them, ${weeks} heights of a week`);
  assert.ok(resized <= 20 && weeks >= 19, `${resized} fits, ${weeks} heights`);
  assert.equal(still, 0);
});

/** For each date, whether every event and meal it holds is drawn or counted, and whether what it draws can be scrolled to, clear of the bars. */
function outOfReach(wall: Page) {
  return wall.evaluate(async () => {
    const problems: string[] = [];
    for (const cell of document.querySelectorAll("tbody td:not(.outside)")) {
      const date = cell.querySelector("time")!.getAttribute("datetime");
      const shown = (selector: string) => [...cell.querySelectorAll(selector)].filter((line) => line.checkVisibility());
      const lines = shown(".events > li:not([data-more-on-date]), .meals > li");
      const [more] = shown("[data-more-on-date]");
      const holds = cell.querySelectorAll(".events > li:not([data-more-on-date]), .meals > li").length;
      if (lines.length + Number(/\d+/.exec(more?.textContent ?? "")?.[0] ?? 0) !== holds) problems.push(`${date}: ${lines.length} drawn, "${more?.textContent}", of ${holds}`);
      for (const line of [...lines, ...more ? [more] : []]) {
        const link = line.querySelector("a")!;
        link.scrollIntoView({ block: "center" });
        await new Promise(requestAnimationFrame);
        const { left, right, top, bottom } = link.getBoundingClientRect();
        const there = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        if (!there || !link.contains(there) && !(there.contains(link) && cell.contains(there))) problems.push(`${date}: "${line.textContent}" cannot be pressed`);
      }
    }
    return problems;
  });
}

test("in a smaller window, and with text at 200%, every event and meal of the month, or the \"+N more\" that counts it, can be reached", { timeout: 150_000 }, async (t) => {
  for (const [textSize, viewports] of [[100, [{ width: 1280, height: 720 }, { width: 1168, height: 650 }]], [200, [screen]]] as const) {
    const { origin, dataDirectory, wall: paired } = await pairedEditingWall(t, { textSize });
    crowd(dataDirectory);
    let wall = paired;
    for (const viewport of viewports) {
      wall = await newMonth(wall, viewport);
      for (const month of ["2027-05", "2027-06"]) {
        await openMonth(wall, origin, month);
        assert.deepEqual(await outOfReach(wall), [], `${textSize}% text, ${viewport.width} x ${viewport.height}, ${month}`);
      }
    }
  }
});

test("the month in the disconnected calendar follows the same rules at 1920 by 1080, with \"+N more\" as text", { timeout: 90_000 }, async (t) => {
  const { origin, dataDirectory, stopServer, wall: paired } = await pairedEditingWall(t);
  crowd(dataDirectory);
  const wall = await newMonth(paired);
  await openMonth(wall, origin, "2027-05");
  await stopServer();
  await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
  await wall.locator("[data-snapshot-calendar] tbody").waitFor();
  const { problems, dates, week } = await wrongWithMonth(wall, { ...both, least: 48, month: "2027-05", links: false });
  assert.deepEqual(problems, []);
  const date = dates.find(({ date }) => date === crowded["2027-05"].both)!;
  assert.match(date.more ?? "", /^\+\d more$/);
  t.diagnostic(`a week of ${week} px: ${JSON.stringify(date)}`);
});
