// The calendar views in narrow windows and at large text, in Firefox and in the two fonts a wall display is most often
// drawn in (#534): each date of the week tells its weekday and its whole number inside its column, an event's name is
// whole or ends in an ellipsis that is in sight, each of the view selector's links is whole and can be pressed, and no
// page scrolls sideways. So it is on the disconnected calendar. The picture that an idle wall display begins with has
// the dates where the page has them, and its title as large.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { withDatabase } from "../recorded-household.ts";
import { drawnIn, isDrawnIn, settled } from "./all-day-view.ts";
import { differences, holdClock, idleWall, jump, minutes, run, type Box } from "./idle-wall.ts";
import { pairedEditingWall, replaceWithNewPage, setWallAppearance } from "./support.ts";
import { widgetFonts } from "./widget-layout.ts";

const date = "2027-06-10";
const widths = [320, 480, 600, 768, 1024, 1280, 1920];
const weekdays = ["Sunday, June 6", "Monday, June 7", "Tuesday, June 8", "Wednesday, June 9", "Thursday, June 10", "Friday, June 11", "Saturday, June 12"];

/** An event alone at its hour, two and three beside each other, one all day, one over two dates and one that lasts from a day into another. */
function fillWeek(dataDirectory: string) {
  withDatabase(dataDirectory, (database) => {
    const add = database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, ?, ?, ?, ?, '', '', ?)");
    for (const [title, from, to] of [
      ["Dentist", "2027-06-07T15:00", "2027-06-07T16:00"], ["Swimming", "2027-06-08T16:30", "2027-06-08T18:00"], ["Football", "2027-06-08T17:00", "2027-06-08T18:30"],
      ["Tea", "2027-06-09T19:00", "2027-06-09T20:00"], ["Wii", "2027-06-10T15:00", "2027-06-10T18:00"], ["Judo", "2027-06-10T15:00", "2027-06-10T18:00"], ["Film", "2027-06-10T15:00", "2027-06-10T18:00"],
      ["Camp", "2027-06-11T15:00", "2027-06-12T16:00"],
    ]) add.run(title, "timed", `${from}:00.000Z`, `${to}:00.000Z`, title, "America/Chicago");
    for (const [title, from, to] of [["Recycling", "2027-06-09", "2027-06-10"], ["Grandparents", "2027-06-07", "2027-06-09"]]) add.run(title, "all-day", from, to, title, null);
  });
}

/** What is wrong with the calendar view on screen: its dates and its events in a week, and in every view its selector and what scrolls. */
const problemsOn = (page: Page) => page.evaluate(() => {
  const problems: string[] = [];
  const px = (length: number) => Math.round(length * 10) / 10;
  const past = (inner: DOMRect, outer: DOMRect) => Math.max(outer.left - inner.left, inner.right - outer.right, outer.top - inner.top, inner.bottom - outer.bottom);
  const main = document.querySelector("main:not([hidden])")!;
  const wordsIn = (element: Element) => {
    const range = document.createRange();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const words: { text: string; box: DOMRect }[] = [];
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!node.data.trim() || !node.parentElement!.checkVisibility()) continue;
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) if (box.width > 0) words.push({ text: node.data, box });
    }
    return words;
  };

  for (const heading of main.querySelectorAll<HTMLElement>(".week h2")) {
    const time = heading.querySelector("time")!;
    const column = heading.getBoundingClientRect();
    const day = String(Number(time.dateTime.slice(8)));
    const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(new Date(time.dateTime));
    const mark = () => {
      const says = time.innerText.replace(/\s+/g, " ").trim();
      const [name, ...rest] = says.split(/,? /);
      // One letter would not tell Tuesday from Thursday.
      if (name.length < 2 || !weekday.startsWith(name) || rest.at(-1) !== day) problems.push(`${time.dateTime} says "${says}"`);
      for (const { text, box } of wordsIn(time)) if (past(box, column) > 0.1) problems.push(`"${text}" of ${says} runs ${px(past(box, column))} px out of its column of ${px(column.width)}`);
      if (past(time.getBoundingClientRect(), column) > 0.1) problems.push(`${says} reaches out of its column`);
    };
    const today = time.getAttribute("aria-current");
    time.removeAttribute("aria-current");
    mark();
    time.setAttribute("aria-current", "date");
    mark();
    if (today === null) time.removeAttribute("aria-current");
  }

  const brush = document.createElement("canvas").getContext("2d")!;
  for (const title of main.querySelectorAll<HTMLElement>(".week .event-title")) {
    const entry = title.closest("li")!;
    const room = title.getBoundingClientRect();
    const style = getComputedStyle(title);
    const range = document.createRange();
    range.selectNodeContents(title);
    const name = range.getBoundingClientRect();
    if (past(room, entry.getBoundingClientRect()) > 0.1) problems.push(`"${title.textContent}" reaches out of its entry`);
    // Where an entry has no room for a letter, the ellipsis stands alone.
    const alone = getComputedStyle(title, "::after");
    if (alone.content === '"…"') {
      const size = parseFloat(alone.fontSize);
      if (size > room.width + 0.1 || size < 9) problems.push(`the ellipsis for "${title.textContent}" is ${px(size)} px in ${px(room.width)}`);
      continue;
    }
    if (name.width <= room.width + 0.1) continue;
    // Firefox draws the ellipsis only beside the whole of the first letter, and otherwise cuts the name through a letter.
    const measure = (text: string, size: string) => { brush.font = `${style.fontWeight} 100px ${style.fontFamily}`; return brush.measureText(text).width / 100 * parseFloat(size); };
    const ellipsis = measure("…", style.fontSize);
    const least = measure(title.textContent![0], style.fontSize) + ellipsis;
    if (style.textOverflow !== "ellipsis" || style.overflowX !== "hidden" || room.width < least) problems.push(`"${title.textContent}" is cut in ${px(room.width)} px, and its first letter with an ellipsis takes ${px(least)}`);
  }

  for (const selector of main.querySelectorAll(".view-selector")) {
    const nav = selector.closest("nav")!;
    const links = [...selector.querySelectorAll("a")];
    if (links.map((link) => link.textContent).join() !== "Month,Week,Day,Agenda") problems.push(`the selector has ${links.length} links`);
    for (const link of links) {
      const box = link.getBoundingClientRect();
      const says = link.textContent;
      if (box.width < 48 || box.height < 48) problems.push(`${says} is ${px(box.width)} by ${px(box.height)} px`);
      if (past(box, nav.getBoundingClientRect()) > 0.1) problems.push(`${says} runs ${px(past(box, nav.getBoundingClientRect()))} px out of the toolbar's panel`);
      for (const weight of ["600", "700"]) {
        // Whichever view is open, whose link is in bolder type.
        link.style.fontWeight = weight;
        for (const { box: words } of wordsIn(link)) if (past(words, link.getBoundingClientRect()) > 0.1) problems.push(`${says} is wider than its link`);
      }
      link.style.fontWeight = "";
      link.scrollIntoView({ block: "center" });
      const { left, right, top, bottom } = link.getBoundingClientRect();
      if (!link.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))) problems.push(`${says} cannot be pressed`);
    }
  }
  for (const box of [document.documentElement, main, ...main.querySelectorAll(".week-view, .meals-and-hours")]) {
    if (box.scrollWidth > box.clientWidth) problems.push(`${box.localName}${box.className && `.${box.className}`} scrolls sideways by ${box.scrollWidth - box.clientWidth} px`);
  }
  return problems;
});

/** How large the week has its dates, its hours and its events' names. */
const sizesOn = (page: Page) => page.evaluate(() => Object.fromEntries([".week h2", ".week .short-weekday", ".hours > li"].map((selector) =>
  [selector, parseFloat(getComputedStyle(document.querySelector(`main:not([hidden]) ${selector}`)!).fontSize)])));

for (const textSize of [100, 150, 200]) {
  test(`with text at ${textSize}%, in both fonts and windows from 320 to 1920 px wide, each date of the week is whole in its column, each event's name is whole or ends in an ellipsis, and each link of the view selector is whole in the toolbar, also on the disconnected calendar`, { timeout: 180_000 }, async (t) => {
    const household = await pairedEditingWall(t, { viewport: { width: 1920, height: 1000 }, textSize });
    fillWeek(household.dataDirectory);
    let wall = await replaceWithNewPage(household.wall);
    const problems: string[] = [];
    const inEachWindow = async (screen: string) => {
      for (const font of widgetFonts) {
        await wall.evaluate((font) => { document.documentElement.style.fontFamily = `"${font}"`; }, font);
        assert.ok(await isDrawnIn(wall, font), `${font} is not the font drawn`);
        for (const width of widths) {
          await wall.setViewportSize({ width, height: 1000 });
          await settled(wall);
          problems.push(...(await problemsOn(wall)).map((problem) => `${screen}, ${font}, ${width} px: ${problem}`));
        }
      }
    };
    for (const view of ["month", "day", "agenda", "week"]) {
      wall = await replaceWithNewPage(wall, `${household.origin}/wall/calendar?view=${view}&date=${date}`);
      await wall.waitForFunction(() => document.querySelector("main")?.checkVisibility() && document.querySelector(".calendar"));
      await inEachWindow(view);
    }

    // The names a screen reader is told are the whole ones.
    const named = await wall.evaluate(() => [...document.querySelectorAll(".week h2 a")].map((link) => link.getAttribute("aria-label")));
    assert.deepEqual(named, weekdays.map((day) => `${day}, 2027`));
    for (const name of ["Dentist, Monday, June 7, starting 10:00 AM", "Recycling, Wednesday, June 9", "Swimming, Tuesday, June 8, starting 11:30 AM"]) {
      assert.equal(await wall.getByRole("link", { name, exact: true }).count(), 1, name);
    }

    // At each text size the last font is the wider one, and so it stays for the disconnected calendar until it is set again.
    await wall.waitForFunction(() => (localStorage.getItem("openskyframe.disconnectedCalendar") ?? "").includes("Grandparents"));
    await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
    await wall.setViewportSize({ width: 320, height: 1000 });
    await wall.getByRole("link", { name: "Thursday, June 10, 2027", exact: true }).click();
    await wall.waitForURL((url) => url.searchParams.get("view") === "day" && url.searchParams.get("date") === date);
    await wall.goBack();
    await wall.locator(".week h2 a").first().waitFor();
    await wall.waitForFunction(() => (localStorage.getItem("openskyframe.disconnectedCalendar") ?? "").includes("week-view"));
    await household.stopServer();
    await wall.reload();
    await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
    await wall.locator(".week h2").first().waitFor();
    await inEachWindow("the disconnected calendar");
    assert.deepEqual(problems, []);
  });
}

test("text that a person made larger is drawn larger in every one of these windows", { timeout: 120_000 }, async (t) => {
  // Each text size is a browser's own. The three stand open together, and only their sizes are read.
  const drawn = await Promise.all([100, 150, 200].map(async (textSize) => {
    const household = await pairedEditingWall(t, { viewport: { width: 1920, height: 1000 }, textSize });
    const wall = await replaceWithNewPage(household.wall, `${household.origin}/wall/calendar?view=week&date=${date}`);
    await wall.locator(".week h2").first().waitFor();
    const sizes = new Map<string, Record<string, number>>();
    for (const font of widgetFonts) {
      await wall.evaluate((font) => { document.documentElement.style.fontFamily = `"${font}"`; }, font);
      assert.ok(await isDrawnIn(wall, font), `${font} is not the font drawn`);
      for (const width of widths) {
        await wall.setViewportSize({ width, height: 1000 });
        await settled(wall);
        sizes.set(`${font} ${width}`, await sizesOn(wall));
      }
    }
    return sizes;
  }));
  for (const font of widgetFonts) for (const width of widths) {
    const [usual, larger, largest] = drawn.map((sizes) => sizes.get(`${font} ${width}`)!);
    t.diagnostic(`${font}, ${width} px: ${JSON.stringify([usual, larger, largest])}`);
    for (const what of Object.keys(usual)) assert.ok(usual[what] < larger[what] && larger[what] < largest[what], `${font}, ${width} px, ${what}: ${usual[what]}, ${larger[what]}, ${largest[what]} px`);
  }
});

// The wall display's own screen, which is wide enough for all of it: nothing that a narrow window changes is changed there.
test("at 1920 by 1080 and 100% text the week has its full dates, its hours on one line and the usual room beside its events' words, and every view has the view selector in one row, in both fonts", { timeout: 60_000 }, async (t) => {
  const household = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  fillWeek(household.dataDirectory);
  let wall = household.wall;
  for (const view of ["month", "day", "agenda", "week"]) {
    wall = await replaceWithNewPage(wall, `${household.origin}/wall/calendar?view=${view}&date=${date}`);
    await wall.waitForFunction(() => document.querySelector("main")?.checkVisibility() && document.querySelector(".calendar"));
    for (const font of widgetFonts) {
      const at = `${view}, ${font}`;
      await wall.evaluate((font) => { document.documentElement.style.fontFamily = `"${font}"`; }, font);
      await settled(wall);
      assert.ok(await isDrawnIn(wall, font), `${font} is not the font drawn`);
      const { links, corners, title } = await wall.evaluate(() => ({
        links: [...document.querySelectorAll(".view-selector a")].map((link) => {
          const { top, height } = link.getBoundingClientRect();
          return { top, height, padding: getComputedStyle(link).padding };
        }),
        corners: getComputedStyle(document.querySelector(".view-selector")!).borderTopLeftRadius,
        title: getComputedStyle(document.querySelector("h1")!).fontSize,
      }));
      assert.deepEqual(links, links.map(() => ({ top: links[0].top, height: 56, padding: "0px 24px" })), at);
      assert.equal(links.length, 4, at);
      assert.deepEqual([corners, title], ["999px", "49.5px"], at);
      if (view !== "week") continue;
      const week = await wall.evaluate(() => {
        const linesOf = (element: Element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return new Set([...range.getClientRects()].filter(({ width }) => width > 0).map(({ bottom }) => Math.round(bottom))).size;
        };
        const each = <Found>(selector: string, find: (element: Element, style: CSSStyleDeclaration) => Found) =>
          [...new Set([...document.querySelectorAll(selector)].map((element) => JSON.stringify(find(element, getComputedStyle(element)))))].map((found) => JSON.parse(found) as Found);
        return {
          dates: [...document.querySelectorAll<HTMLElement>(".week h2 time")].map((time) => time.innerText),
          headings: each(".week h2", (_, { fontSize, padding }) => [fontSize, padding]),
          hours: each(".week-view > .hours > li", (hour, { fontSize, paddingLeft }) => [fontSize, paddingLeft, linesOf(hour)]),
          sides: each(".week-view", (_, { paddingLeft, paddingRight, gridTemplateColumns }) => [paddingLeft, paddingRight, gridTemplateColumns.split(" ")[0]]),
          entries: each(".week .blocks > li:not(.more), .lanes > li:not(.more)", (_, { paddingLeft, paddingRight }) => [paddingLeft, paddingRight]),
          titles: each(".week .event-title", (title, { fontSize }) => [fontSize, getComputedStyle(title, "::after").content]),
          times: each(".week .blocks .event-timing", (_, { position, paddingLeft }) => [position, paddingLeft]),
        };
      });
      assert.deepEqual(week, {
        dates: weekdays,
        headings: [["27px", "0px 8px"]],
        hours: [["16.875px", "8px", 1]],
        sides: [["24px", "24px", "88px"]],
        entries: [["16px", "8px"]],
        titles: [["19.125px", "none"]],
        times: [["static", "16px"]],
      }, at);
    }
  }
});

/**
 * Where the words in each box stand in each of the two pictures, from its corner: each line of them, by what stands out
 * from the box's most common colour, or for a title, whose glass is shaded, from the middle one. The page of `reader` reads them.
 */
const linesIn = (reader: Page, pictures: Buffer[], boxes: Record<string, Box>) => reader.evaluate(async ([taken, boxes]) => {
  const drawn: OffscreenCanvasRenderingContext2D[] = [];
  for (const base64 of taken) {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))]));
    const context = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    context.drawImage(image, 0, 0);
    drawn.push(context);
  }
  return Object.fromEntries(Object.entries(boxes).map(([name, box]) => [name, drawn.map((context) => {
    const [x, y, width, height] = [box.x, box.y, box.width, box.height].map(Math.round);
    const { data } = context.getImageData(x, y, width, height);
    const lights = Array.from({ length: width * height }, (_, index) => Math.round((data[index * 4] + data[index * 4 + 1] + data[index * 4 + 2]) / 3));
    const counts = new Array<number>(256).fill(0);
    for (const light of lights) counts[light]++;
    const ground = name === "title" ? lights.toSorted((one, other) => one - other)[lights.length >> 1] : counts.indexOf(Math.max(...counts));
    const lines: { top: number; bottom: number; left: number; right: number }[] = [];
    for (let row = 0; row < height; row++) {
      const across = lights.slice(row * width, (row + 1) * width).flatMap((light, at) => Math.abs(light - ground) > (name === "title" ? 110 : 60) ? [at] : []);
      if (across.length === 0) continue;
      const line = lines.at(-1)?.bottom === row ? lines.at(-1)! : (lines.push({ top: row, bottom: row, left: width, right: 0 }), lines.at(-1)!);
      Object.assign(line, { bottom: row + 1, left: Math.min(line.left, across[0]), right: Math.max(line.right, across.at(-1)! + 1) });
    }
    return lines;
  })]));
}, [pictures.map((picture) => picture.toString("base64")), boxes] as const);

for (const theme of ["light", "dark"] as const) {
  test(`before anything moves, the picture of a week at 200% text in a window of 600 by 1000 and of 1024 by 768 has each date on the lines and in the place that the page has it, and the title as large, ${theme}, in both fonts`, { timeout: 180_000 }, async (t) => {
    const started = performance.now();
    const now = () => Math.floor(Date.UTC(2027, 5, 10, 17) + performance.now() - started);
    const household = await idleWall(t, { textSize: 200, now });
    withDatabase(household.dataDirectory, (database) => { database.exec("DELETE FROM native_calendar_events"); });
    fillWeek(household.dataDirectory);
    await setWallAppearance(household.admin, 1, { theme });
    let wall = household.wall;
    // The page has its font from its root element. A canvas is given the stylesheet's list of fonts, and here that one instead.
    await household.display.addInitScript(() => {
      const { prototype } = OffscreenCanvasRenderingContext2D;
      const { get, set } = Object.getOwnPropertyDescriptor(prototype, "font")!;
      Object.defineProperty(prototype, "font", { configurable: true, get, set(value: string) { set!.call(this, value.replace(/px .*/, `px ${document.documentElement.style.fontFamily}`)); } });
    });
    for (const font of widgetFonts) {
      wall = await replaceWithNewPage(wall);
      await drawnIn(wall, font);
      for (const viewport of [{ width: 600, height: 1000 }, { width: 1024, height: 768 }]) {
        wall = await replaceWithNewPage(wall);
        await wall.setViewportSize(viewport);
        await wall.clock.install({ time: now() });
        await wall.goto(`${household.origin}/wall/calendar?view=week&date=${date}`);
        await wall.locator(".week h2").first().waitFor();
        await holdClock(wall);
        await run(wall, 1000);
        assert.ok(await isDrawnIn(wall, font), `${font} is not the font drawn`);
        assert.equal(await wall.evaluate(() => document.documentElement.dataset.theme), theme);
        const { boxes, calendar, today } = await wall.evaluate(() => {
          const boxOf = (element: Element) => { const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height }; };
          const dates = [...document.querySelectorAll(".week h2")].map((heading) => {
            // Without the line over today and the lines between the dates.
            const { x, y, width, height } = boxOf(heading);
            return [heading.querySelector("time")!.dateTime, { x: x + 1, y: y + 5, width: width - 2, height: height - 6 }] as const;
          });
          // Without the edge of the glass about it.
          const title = boxOf([...document.querySelectorAll("h1 > span")].find((form) => form.getBoundingClientRect().width > 0)!);
          return { boxes: { ...Object.fromEntries(dates), title: { ...title, y: title.y + 6, height: title.height - 12 } } as Record<string, { x: number; y: number; width: number; height: number }>,
            calendar: boxOf(document.querySelector(".calendar")!), today: document.querySelector(".week h2 time[aria-current]")!.getAttribute("datetime") };
        });
        assert.equal(today, date);
        const page = await wall.screenshot();
        await jump(wall, 10 * minutes);
        await wall.locator("canvas").waitFor();
        await run(wall, 1000);
        const picture = await wall.screenshot();
        const where = `${font}, ${viewport.width} by ${viewport.height}`;
        const found = await linesIn(household.admin, [page, picture], boxes);
        for (const [name, [onPage, inPicture]] of Object.entries(found)) {
          assert.ok(onPage.length > 0, `${where}: found no words of ${name} on the page`);
          assert.equal(inPicture.length, onPage.length, `${where}: ${name} is on ${JSON.stringify(inPicture)} in the picture, and on ${JSON.stringify(onPage)} on the page`);
          onPage.forEach((line, at) => {
            for (const side of ["top", "bottom", "left", "right"] as const) {
              assert.ok(Math.abs(inPicture[at][side] - line[side]) <= 2, `${where}: line ${at} of ${name} is at ${JSON.stringify(inPicture[at])} in the picture, and at ${JSON.stringify(line)} on the page`);
            }
          });
        }
        // Nothing of a date over the calendar's edge, nor on the events under them.
        const over = await linesIn(household.admin, [picture], { over: { ...calendar, y: calendar.y - 40, height: 39 } });
        assert.deepEqual(over, { over: [[]] }, `${where}: something is drawn over the calendar`);
        const bar = (await wall.locator("nav.navigation-bar").boundingBox())!;
        const { whole } = await differences(household.admin, [page, picture], { whole: { ...calendar, height: bar.y - 2 - calendar.y } });
        t.diagnostic(`${where}: ${JSON.stringify(whole)} of the calendar differs; ${JSON.stringify(found[date])}`);
        assert.ok(whole.differ < 0.06, `${where}: ${whole.differ} of the calendar differs`);
      }
    }
  });
}
