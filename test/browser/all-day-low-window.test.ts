// A day view or a week view in a small window (#473): its hours have a least height in every window, about two of them,
// and where the window leaves them less the view scrolls whole, with its toolbar, and they have all of the window but for
// the dates and the navigation bar; and where it is scrolled to there.
import assert from "node:assert/strict";
import { test } from "node:test";
import { withDatabase } from "../recorded-household.ts";
import { addAllDay, date, drawnIn, household, isDrawnIn, measured, opensAtHalf, settled, shown } from "./all-day-view.ts";
import { pairedEditingWall } from "./support.ts";

// Of any size: small, large, wide and low, and narrow and high. None is chosen for where the rule changes.
const windows = [[320, 640], [600, 636], [600, 1000], [768, 1024], [1024, 768], [1119, 600], [1120, 1056], [1920, 1080]];
// Without a profile, each of these has room for the hours at its text size, and keeps a scroller for them alone.
const alone = { 100: ["600 by 1000", "768 by 1024", "1024 by 768"], 150: ["1024 by 768"], 200: ["768 by 1024", "1920 by 1080"] } as const;

function addProfiles(dataDirectory: string, from: number, to: number) {
  withDatabase(dataDirectory, (database) => {
    const add = database.prepare("INSERT INTO household_profiles (id, name, colour, position) VALUES (?, ?, 'teal', ?)");
    for (let index = from; index <= to; index++) add.run(`3b7e2c90-5d14-4f6a-9e21-8c0d4a6f1b0${index}`, `Profile ${index}`, index);
  });
}

for (const textSize of [100, 150, 200] as const) {
  test(`with text at ${textSize}%, the hours of a day and a week scroll alone only with a height of two hours or more, in any window with no profile, two and eight, and else with all of the view, in Liberation Sans and DejaVu Sans`, { timeout: 120_000 }, async (t) => {
    const { wall, origin, dataDirectory } = await pairedEditingWall(t, { viewport: { width: 1024, height: 768 }, textSize });
    const findings: string[] = [];
    let least = { room: Infinity, says: "" };
    for (const profiles of [0, 2, 8]) {
      if (profiles) addProfiles(dataDirectory, profiles === 2 ? 1 : 3, profiles);
      // Until then the view says that it has no events.
      if (profiles === 2) addAllDay(dataDirectory, 1, 1, "2027-09-29");
      if (profiles === 8) {
        // The calendar says over its dates what it hides.
        await wall.getByRole("button", { name: "Hide events for Profile 8" }).click();
        await wall.locator(".profile-filter-status").waitFor();
      }
      // A date whose week has a long name and whose own is the longest there is.
      for (const view of ["week", "day"]) {
        await wall.goto(`${origin}/wall/calendar?view=${view}&date=2027-09-29`);
        await shown(wall);
        assert.equal(await wall.locator("form.profile-filter button").count(), profiles && profiles + (profiles === 8 ? 2 : 1));
        for (const font of ["Liberation Sans", "DejaVu Sans"]) {
          await wall.evaluate((font) => { document.documentElement.style.fontFamily = `"${font}"`; }, font);
          for (const [width, height] of windows) {
            await wall.setViewportSize({ width, height });
            await settled(wall);
            const { scrolls, room, hour, most } = await wall.evaluate(async () => {
              const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
              const hours = document.querySelector(".week-view, .meals-and-hours")!;
              const main = document.querySelector("main")!;
              // What a finger would scroll: the hours alone, all of the centre, or the window.
              const can = (element: Element) => /auto|scroll/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1;
              const scrolls = [...can(hours) ? ["hours"] : [], ...can(main) ? ["centre"] : [], ...document.documentElement.scrollHeight > innerHeight + 1 ? ["window"] : []];
              const scroller = can(hours) ? hours : can(main) ? main : document.documentElement;
              const first = scroller.scrollTop;
              // As far as it goes, but for the first hour to stay behind the dates.
              scroller.scrollTop = scroller.scrollHeight;
              await new Promise(requestAnimationFrame);
              const bar = box("nav.navigation-bar");
              const floats = getComputedStyle(document.querySelector("nav.navigation-bar")!).position !== "static" && !scrolls.includes("window");
              const foot = Math.min(hours.getBoundingClientRect().bottom, floats ? bar.top : Infinity);
              const room = foot - Math.max(box(".calendar h2").bottom, 0);
              scroller.scrollTop = first;
              // All there can be where the centre scrolls the view: the window, but for the dates, the bar and the margins.
              const most = innerHeight - box(".calendar h2").height - bar.height - 48;
              return { scrolls, room, hour: box(".hours > li").height, most };
            });
            const at = `${width} by ${height}`;
            const says = `${view}, ${profiles} profiles, ${font}, ${at}: ${Math.round(room)} px for hours of ${hour}, scrolled by ${scrolls.join(" and ")}`;
            if (scrolls[0] === "hours" && room / hour < least.room) least = { room: room / hour, says };
            const isAlone = !profiles && (alone[textSize] as readonly string[]).includes(at);
            const enough = room >= 2 * hour - 2 || scrolls[0] === "centre" && room >= most - 2;
            if (scrolls.length !== 1 || !enough || isAlone && scrolls[0] !== "hours") findings.push(says);
          }
        }
      }
    }
    t.diagnostic(`the least: ${least.says}`);
    assert.deepEqual(findings, []);
  });
}

test("a day whose date takes three lines keeps what the keyboard brings into sight clear of it, where the view scrolls whole", { timeout: 60_000 }, async (t) => {
  const { wall, origin, dataDirectory } = await pairedEditingWall(t, { viewport: { width: 400, height: 1000 }, textSize: 200 });
  addAllDay(dataDirectory, 1, 10, "2027-09-29");
  await wall.addInitScript(() => { new MutationObserver((_, observer) => {
    if (!document.documentElement) return;
    document.documentElement.style.fontFamily = '"DejaVu Sans"';
    observer.disconnect();
  }).observe(document, { childList: true }); });
  await wall.goto(`${origin}/wall/calendar?view=day&date=2027-09-29`);
  await shown(wall);
  const links = wall.locator(".all-day-region a");
  assert.equal(await links.count(), 10);
  await links.last().focus();
  for (let index = 8; index >= 0; index--) {
    await wall.keyboard.press("Shift+Tab");
    await settled(wall);
    const { focused, top, foot, lines } = await links.nth(index).evaluate((link) => {
      const date = document.querySelector(".day-view h2")!;
      return { focused: link === document.activeElement, top: link.closest("li")!.getBoundingClientRect().top, foot: date.getBoundingClientRect().bottom,
        lines: Math.round((date.getBoundingClientRect().height - 24) / (1.2 * parseFloat(getComputedStyle(date).fontSize))) };
    });
    assert.equal(lines, 3);
    assert.ok(focused && top >= foot - 0.5, `event ${index + 1}: focused ${focused}, from ${top}, under a date that ends at ${foot}`);
  }
});

// The taller window leaves a week's three rows well under half of the height in both fonts. At 600 by 900 they are 168 px of
// 331 in DejaVu Sans, whose toolbar takes a row more there, and scroll away as they should.
for (const font of ["Liberation Sans", "DejaVu Sans"]) {
  test(`in ${font}, in a window that leaves the hours too little height a day and a week are scrolled whole: they open with the toolbar in sight, one scroll brings the hours under the dates, they keep that place when loaded again, and open anew in a window that is tall enough`, { timeout: 120_000 }, async (t) => {
    const { wall, dataDirectory, open } = await household(t, { width: 600, height: 560 });
    addAllDay(dataDirectory, 1, 10);
    await drawnIn(wall, font);
    const now = () => wall.evaluate(() => {
      const [toolbar, dates, hour, bar] = ["main header", ".calendar h2", ".hours > li", "nav.navigation-bar"].map((selector) => document.querySelector(selector)!.getBoundingClientRect());
      return { place: document.querySelector("main")!.scrollTop, toolbar: toolbar.top, dates: dates.top, room: bar.top - dates.bottom, hour: hour.top - dates.bottom, scrolls: document.querySelector("[data-all-day-scrolls]") !== null };
    });
    for (const view of ["day", "week"]) {
      await wall.setViewportSize({ width: 600, height: 560 });
      await open(`/wall/calendar?view=${view}&date=${date}`);
      assert.ok(await isDrawnIn(wall, font), `${font} is not the font drawn`);
      const opened = await now();
      assert.ok(opened.place === 0 && opened.toolbar > 0 && opened.scrolls, `${view}: ${JSON.stringify(opened)}`);
      // Nobody has scrolled it: made tall enough for the hours to scroll alone, it opens as any, and made low again with its toolbar.
      await wall.setViewportSize({ width: 600, height: 1000 });
      await settled(wall);
      const tall = await measured(wall);
      if (view === "day") opensAtHalf(tall, "made taller");
      else assert.equal(tall.scrollTop, 0, "the week's three rows stay in place in the taller window");
      await wall.setViewportSize({ width: 600, height: 560 });
      await settled(wall);
      assert.equal((await now()).place, 0, `${view}, made low again`);

      const to = opened.dates + opened.hour;
      await wall.evaluate((to) => { document.querySelector("main")!.scrollTop = to; }, to);
      await settled(wall);
      const scrolled = await now();
      assert.ok(Math.abs(scrolled.dates) <= 1 && scrolled.toolbar < 0 && Math.abs(scrolled.hour) <= 26 && scrolled.room > 180, `${view}: ${JSON.stringify(scrolled)}`);
      await wall.reload();
      await shown(wall);
      assert.equal((await now()).place, scrolled.place, `${view}, loaded again`);
    }
  });
}
