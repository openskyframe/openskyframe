// Today's number in the month view, in Firefox at 1920 by 1080 (#515): its digits lie wholly inside its filled shape at
// each text size up to 200%, for a date of one digit and of two, on the page, on the disconnected calendar and in the
// picture that an idle wall display begins with, and the shape grows over nothing else that its date draws. So it does on
// larger screens with regions so large that the month is short of room, where "+N more" stands beside the number.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { sizes } from "../../src/design-tokens.ts";
import { prepareWallLayout, type RegionLayout } from "../../src/wall-layout.ts";
import { withDatabase } from "../recorded-household.ts";
import { drawnIn, isDrawnIn } from "./all-day-view.ts";
import { differences, idleWall, jump, minutes, run } from "./idle-wall.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";
import { widgetFonts } from "./widget-layout.ts";

const month = "/wall/calendar?month=2027-06";

/** Up to six events, all day, on each date of June 2027. */
const fillMonth = (dataDirectory: string) => withDatabase(dataDirectory, (database) => {
  for (let day = 1; day <= 29; day++) {
    for (let which = 0; which < [6, 1, 2, 4][day % 4]; which++) {
      database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'all-day', ?, ?, ?, '', '', NULL)")
        .run(`${day} ${which}`, `2027-06-${String(day).padStart(2, "0")}`, `2027-06-${String(day + 1).padStart(2, "0")}`, `Visit ${which}`);
    }
  }
});

/**
 * Each date of the month on screen, every one marked as today as the server marks it: by how much its digits' ink
 * reaches out of the filled shape, whose ends are round, and where the shape stands among what else the date draws. All
 * in px.
 */
async function todaysNumbers(wall: Page) {
  const calendar = wall.locator(".calendar:visible");
  await calendar.locator("td .events li:not([hidden])").first().waitFor();
  return await calendar.evaluate(async (calendar) => {
    await document.fonts.ready;
    const numbers = [...calendar.querySelectorAll<HTMLElement>("td:not(.outside) .day-number")];
    for (const number of numbers) number.setAttribute("aria-current", "date");
    for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
    const brush = document.createElement("canvas").getContext("2d")!;
    return numbers.map((number) => {
      const shape = number.getBoundingClientRect();
      const style = getComputedStyle(number);
      const range = document.createRange();
      range.selectNodeContents(number);
      const text = range.getBoundingClientRect();
      brush.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const says = number.textContent!.trim();
      const measured = brush.measureText(says);
      // A canvas is not told of the text size that is set in Firefox.
      const scale = text.height / (measured.fontBoundingBoxAscent + measured.fontBoundingBoxDescent);
      const baseline = text.top + measured.fontBoundingBoxAscent * scale;
      const middle = (text.left + text.right) / 2;
      const inkWidth = (measured.actualBoundingBoxLeft + measured.actualBoundingBoxRight) * scale;
      const ink = {
        left: middle - inkWidth / 2, right: middle + inkWidth / 2,
        top: baseline - measured.actualBoundingBoxAscent * scale, bottom: baseline + measured.actualBoundingBoxDescent * scale,
      };
      const radius = Math.min(parseFloat(style.borderTopLeftRadius), shape.width / 2, shape.height / 2);
      const outside = Math.max(...[ink.left, ink.right].flatMap((x) => [ink.top, ink.bottom].map((y) => {
        const across = Math.max(shape.left + radius - x, x - (shape.right - radius), 0);
        const down = Math.max(shape.top + radius - y, y - (shape.bottom - radius), 0);
        return across && down ? Math.hypot(across, down) - radius : Math.max(across, down) - radius;
      })));
      const cell = number.closest("td")!;
      const within = cell.getBoundingClientRect();
      const { width, height } = (number.closest("a") ?? number).getBoundingClientRect();
      const drawn = [...cell.querySelectorAll<HTMLElement>(".events > li")].filter((entry) => entry.checkVisibility());
      const covered = drawn.filter((entry) => {
        const { left, right, top, bottom } = entry.getBoundingClientRect();
        return Math.min(right, shape.right) - Math.max(left, shape.left) > 0.1 && Math.min(bottom, shape.bottom) - Math.max(top, shape.top) > 0.1;
      }).map((entry) => entry.textContent!.trim());
      const more = drawn.find((entry) => /^\+\d/.test(entry.textContent!.trim()));
      const moreBox = more?.getBoundingClientRect();
      if (more) range.selectNodeContents(more.querySelector("a, span")!);
      const words = range.getBoundingClientRect();
      const list = cell.querySelector(".events")?.getBoundingClientRect().top;
      return {
        says, outside, covered, touch: { width, height }, inkHeight: ink.bottom - ink.top, fontSize: parseFloat(style.fontSize), filled: style.backgroundColor,
        week: within.height, entries: drawn.length, more: more !== undefined,
        // How far "+N more" beside the number is from the shape, and the least room beside its words.
        beside: moreBox && moreBox.top < shape.bottom ? { gap: moreBox.left - shape.right, room: Math.min(words.left - moreBox.left, moreBox.right - words.right) } : undefined,
        inside: shape.left >= within.left && shape.right <= within.right && shape.top >= within.top && shape.bottom <= within.bottom,
        place: { top: shape.top - within.top, height: shape.height, listBelow: list === undefined ? undefined : list - shape.bottom },
      };
    });
  });
}

for (const theme of ["light", "dark"] as const) {
  for (const textSize of [100, 150, 200]) {
    test(`with text at ${textSize}%, ${theme}, today's digits lie inside their filled shape whatever the date, on the month view and on the disconnected calendar, and the shape stays in its date and off its entries`, { timeout: 90_000 }, async (t) => {
      const household = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 }, textSize, colorScheme: theme });
      fillMonth(household.dataDirectory);
      const wall = await replaceWithNewPage(household.wall, household.origin + month);

      const check = async (screen: string) => {
        const dates = await todaysNumbers(wall);
        assert.equal(dates.length, 30, screen);
        assert.ok(dates.some(({ entries, more }) => entries > Number(more)) && dates.some(({ more }) => more), `${screen}: expected dates with an entry and with "+N more"`);
        // The text is as large as it is said to be, and its ink was found: a digit is some seven tenths of its size tall.
        for (const { says, fontSize, inkHeight } of dates) {
          assert.ok(Math.abs(fontSize - 31.5 * textSize / 100) < 0.1, `${screen}: ${says} is ${fontSize} px`);
          assert.ok(inkHeight > 0.6 * fontSize && inkHeight < 0.85 * fontSize, `${screen}: ${says}'s ink is ${inkHeight} px of ${fontSize}`);
        }
        t.diagnostic(`${screen}: ${dates.map(({ says, outside, place }) => `${says} ${outside.toFixed(1)} in ${place.height.toFixed(1)}`).join(", ")}; weeks of ${[...new Set(dates.map(({ week }) => week.toFixed(1)))].join(", ")} px`);
        assert.deepEqual(dates.filter(({ outside }) => outside > 0).map(({ says, outside }) => `${says} by ${outside.toFixed(1)} px`), [], `${screen}: digits reach out of the filled shape`);
        assert.deepEqual(dates.filter(({ covered }) => covered.length).map(({ says, covered }) => `${says} over ${covered.join(", ")}`), [], `${screen}: the shape lies over an entry`);
        assert.deepEqual(dates.filter(({ inside }) => !inside).map(({ says }) => says), [], `${screen}: the shape reaches out of its date`);
        assert.deepEqual(dates.filter(({ touch }) => touch.width < sizes.touch || touch.height < sizes.touch).map(({ says }) => says), [], `${screen}: too small to touch`);
        // At the usual text size the number stands as it did: 48 px tall, 8 px down its date and 4 px over its entries.
        if (textSize === 100) for (const { says, place } of dates) {
          assert.equal(place.height, 48, `${screen}: ${says}`);
          // The line over a week takes up to a px more.
          assert.ok(place.top >= 8 && place.top <= 9 && Math.abs((place.listBelow ?? 4) - 4) < 0.1, `${screen}: ${says} ${JSON.stringify(place)}`);
        }
      };
      await check("the month view");

      await wall.waitForFunction(() => (localStorage.getItem("openskyframe.disconnectedCalendar") ?? "").includes("Visit"));
      await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
      await household.stopServer();
      // Opened again without the server, which takes no wait for the next check.
      await wall.reload();
      await wall.getByText("Disconnected · Calendar read-only", { exact: true }).waitFor({ timeout: 25_000 });
      assert.equal(await wall.evaluate(() => document.documentElement.dataset.theme), theme);
      await check("the disconnected calendar");
    });
  }
}

const largest: RegionLayout[] = [{ on: true, size: "tall", placements: [] }, { on: true, size: "wide", placements: [] }];
const storeLargestRegions = (dataDirectory: string) => withDatabase(dataDirectory, (database) => {
  const [end, side] = largest;
  prepareWallLayout(database).storeRegions({ top: end, right: side, bottom: end, left: side });
});

// The widths in between are those of a text size at which a screen just never scrolls, and one with a little to spare.
for (const [textSize, width, height] of [[110, 2112, 1188], [125, 2400, 1350], [133, 2560, 1440], [150, 2880, 1620], [175, 3360, 1891]] as const) {
  test(`with text at ${textSize}% on a screen of ${width} by ${height} whose regions leave the month short of room, today's digits lie inside their filled shape whatever the date, beside "+14 more", in both fonts`, { timeout: 90_000 }, async (t) => {
    const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { viewport: { width, height }, textSize });
    storeLargestRegions(dataDirectory);
    withDatabase(dataDirectory, (database) => {
      for (let day = 1; day <= 30; day++) for (let which = 0; which < 15; which++) {
        database.prepare("INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone) VALUES (?, 'timed', ?, ?, ?, '', '', 'America/Chicago')")
          .run(`${day} ${which}`, `2027-05-${String(day).padStart(2, "0")}T14:00:00.000Z`, `2027-05-${String(day).padStart(2, "0")}T15:00:00.000Z`, `Visit ${which}`);
      }
    });
    let wall = paired;
    for (const font of widgetFonts) {
      wall = await replaceWithNewPage(wall);
      await drawnIn(wall, font);
      await wall.goto(`${origin}/wall/calendar?month=2027-05`);
      const dates = (await todaysNumbers(wall)).filter(({ more }) => more);
      assert.ok(await isDrawnIn(wall, font), `${font} is not the font drawn`);
      assert.equal(dates.length, 30, font);
      assert.ok(["close", "beside", "numbers"].includes(await wall.locator(".calendar").getAttribute("data-month-room") ?? ""), `${font}: expected a month short of room`);
      const worst = (of: (date: typeof dates[number]) => number) => Math.max(...dates.map(of)).toFixed(1);
      t.diagnostic(`${font}: digits ${worst(({ outside }) => outside)} px outside; "+N more" at least ${-Number(worst(({ beside }) => -beside!.gap))} px from the shape, with ${-Number(worst(({ beside }) => -beside!.room))} px beside its words`);
      assert.deepEqual(dates.filter(({ outside }) => outside > 0).map(({ says, outside }) => `${says} by ${outside.toFixed(1)} px`), [], `${font}: digits reach out of the filled shape`);
      assert.deepEqual(dates.filter(({ beside }) => !beside || beside.gap < 3.5).map(({ says, beside }) => `${says} ${beside?.gap}`), [], `${font}: "+N more" is not beside the shape`);
      // The focus outline inside "+N more" takes 3 px, and its first and last letter have half a px of nothing at their sides.
      assert.deepEqual(dates.filter(({ beside }) => beside!.room < 2.5).map(({ says, beside }) => `${says} ${beside!.room}`), [], `${font}: "+N more" is too narrow for its words`);
      assert.deepEqual(dates.filter(({ covered, inside }) => covered.length || !inside).map(({ says }) => says), [], `${font}: the shape lies over an entry, or out of its date`);
      assert.deepEqual(dates.filter(({ touch }) => touch.width < sizes.touch || touch.height < sizes.touch).map(({ says }) => says), [], `${font}: too small to touch`);
    }
  });
}

for (const day of [9, 10]) {
  test(`with text at 200%, the picture of an idle wall display begins with today's number as the page has it, on the ${day}th`, { timeout: 90_000 }, async (t) => {
    const started = performance.now();
    const now = () => Math.floor(Date.UTC(2027, 5, day, 17) + performance.now() - started);
    const { wall, admin, canvas } = await idleWall(t, { textSize: 200, now });
    const today = wall.locator('td .day-number[aria-current="date"]');
    assert.equal(await today.textContent(), String(day));
    const { x, y, width, height } = (await today.boundingBox())!;
    assert.ok(y + height < 900, "Expected today in sight");
    const page = await wall.screenshot();
    await jump(wall, 10 * minutes);
    await canvas.waitFor();
    // The picture has covered the page in less than a second, and holds still for another.
    await run(wall, 1000);
    const picture = await wall.screenshot();
    const found = await differences(admin, [page, picture], { number: { x, y, width, height } });
    t.diagnostic(JSON.stringify(found));
    // The edges of its digits, which a canvas sets up to a px higher, and of its shape. A picture whose shape has the
    // height of a touch area alone, as at the usual text size, differs by half.
    assert.ok(found.number.differ < 0.15, `today's number differs: ${found.number.differ}`);
  });
}
