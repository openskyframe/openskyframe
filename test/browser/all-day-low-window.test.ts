// A day view or a week view in a narrow window that is low for its text size (#473): which windows scroll it whole, with its
// toolbar, since its hours would have too little height to scroll in alone, and where it is scrolled to there.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addAllDay, date, household, measured, opensAtHalf, settled, shown } from "./all-day-view.ts";
import { pairedEditingWall } from "./support.ts";

// By text size: windows that scroll the view whole, and windows that leave its hours a scroller of their own. The first of each
// are screens there are. The others lie on both sides of a limit, 1 px from it.
const windows = {
  100: { whole: [[600, 635], [560, 815], [383, 899]], alone: [[600, 1000], [600, 636], [560, 816], [383, 900]] },
  125: { whole: [[1024, 699]], alone: [[1024, 768], [1024, 700]] },
  150: { whole: [[1024, 763]], alone: [[1024, 768], [1024, 764]] },
  200: { whole: [[1024, 768], [600, 1000], [1024, 891], [768, 991]], alone: [[768, 1024], [1024, 892], [768, 992], [1120, 1056]] },
} as const;

for (const textSize of [100, 125, 150, 200] as const) {
  test(`with text at ${textSize}%, a day and a week scroll whole in the windows that leave their hours too little height, and nowhere else: an hour or more is in sight at once in each, in Liberation Sans and DejaVu Sans`, { timeout: 90_000 }, async (t) => {
    const { wall, origin } = await pairedEditingWall(t, { viewport: { width: 1024, height: 768 }, textSize });
    const findings: string[] = [];
    // A date whose week has a long name and whose own is the longest there is.
    for (const view of ["week", "day"]) {
      await wall.goto(`${origin}/wall/calendar?view=${view}&date=2027-09-29`);
      await shown(wall);
      for (const font of ["Liberation Sans", "DejaVu Sans"]) {
        await wall.evaluate((font) => { document.documentElement.style.fontFamily = `"${font}"`; }, font);
        for (const [expected, sizes] of Object.entries(windows[textSize])) for (const [width, height] of sizes) {
          await wall.setViewportSize({ width, height });
          await settled(wall);
          const { whole, room, hour } = await wall.evaluate(async () => {
            const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
            const hours = document.querySelector(".week-view, .meals-and-hours")!;
            const whole = getComputedStyle(hours).overflowY === "visible";
            const main = document.querySelector("main")!;
            if (whole) main.scrollTop = main.scrollHeight;
            await new Promise(requestAnimationFrame);
            const foot = Math.min(hours.getBoundingClientRect().bottom, box("nav.navigation-bar").top);
            const measured = { whole, room: foot - box(".calendar h2").bottom, hour: box(".hours > li").height };
            main.scrollTop = 0;
            return measured;
          });
          const says = `${view}, ${font}, ${width} by ${height}: ${Math.round(room)} px for hours of ${hour}, ${whole ? "whole" : "alone"}`;
          t.diagnostic(says);
          if (whole !== (expected === "whole") || room < hour) findings.push(says);
        }
      }
    }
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

test("in a narrow window that is low for its text size a day and a week are scrolled whole: they open with the toolbar in sight, one scroll brings the hours under the dates, they keep that place when loaded again, and open anew in a window that is tall enough", { timeout: 120_000 }, async (t) => {
  const { wall, dataDirectory, open } = await household(t, { width: 600, height: 630 });
  addAllDay(dataDirectory, 1, 10);
  const now = () => wall.evaluate(() => {
    const [toolbar, dates, hour, bar] = ["main header", ".calendar h2", ".hours > li", "nav.navigation-bar"].map((selector) => document.querySelector(selector)!.getBoundingClientRect());
    return { place: document.querySelector("main")!.scrollTop, toolbar: toolbar.top, dates: dates.top, room: bar.top - dates.bottom, hour: hour.top - dates.bottom, scrolls: document.querySelector("[data-all-day-scrolls]") !== null };
  });
  for (const view of ["day", "week"]) {
    await wall.setViewportSize({ width: 600, height: 630 });
    await open(`/wall/calendar?view=${view}&date=${date}`);
    const opened = await now();
    assert.ok(opened.place === 0 && opened.toolbar > 0 && opened.scrolls, `${view}: ${JSON.stringify(opened)}`);
    // Nobody has scrolled it: made tall enough for the hours to scroll alone, it opens as any, and made low again with its toolbar.
    await wall.setViewportSize({ width: 600, height: 900 });
    await settled(wall);
    const tall = await measured(wall);
    if (view === "day") opensAtHalf(tall, "made taller");
    else assert.equal(tall.scrollTop, 0, "the week's three rows stay in place in the taller window");
    await wall.setViewportSize({ width: 600, height: 630 });
    await settled(wall);
    assert.equal((await now()).place, 0, `${view}, made low again`);

    const to = opened.dates + opened.hour;
    await wall.evaluate((to) => { document.querySelector("main")!.scrollTop = to; }, to);
    await settled(wall);
    const scrolled = await now();
    assert.ok(Math.abs(scrolled.dates) <= 1 && scrolled.toolbar < 0 && Math.abs(scrolled.hour) <= 26 && scrolled.room > 200, `${view}: ${JSON.stringify(scrolled)}`);
    await wall.reload();
    await shown(wall);
    assert.equal((await now()).place, scrolled.place, `${view}, loaded again`);
  }
});
