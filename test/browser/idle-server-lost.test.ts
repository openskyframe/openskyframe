// A wall display that nobody touches while its server is lost, in Firefox (#365): the picture goes on under "Connection
// lost", also on the disconnected calendar page, which has the idle rules of the live pages.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { wallCalendarPath } from "../../src/browser/wall-addresses.ts";
import { withDatabase } from "../recorded-household.ts";
import { answered, dark, idleWall, jump, lit, minutes, readable, run, runningPicture, untilDark } from "./idle-wall.ts";
import { setWallAppearance } from "./support.ts";

const label = ".idle-label";
const disconnected = "Disconnected · Calendar read-only";
const keptCalendar = (wall: Page) => wall.evaluate(() => localStorage.getItem("openskyframe.disconnectedCalendar"));
const canvasOf = (wall: Page) => wall.locator("canvas.idle-layer");

async function tap(wall: Page) {
  await wall.touchscreen.tap(960, 540);
  await wall.clock.runFor(400);
}

/** The place of the label, its colours as drawn, and how far it is from the right and the foot of the window. */
const labelled = (wall: Page) => wall.locator(label).evaluate((element) => {
  const { x, y, right, bottom } = element.getBoundingClientRect();
  const { color, backgroundColor, opacity } = getComputedStyle(element);
  const light = (value: string) => {
    const [red, green, blue] = (value.match(/[\d.]+/g) ?? []).map((part) => Number(part) / 255).map((part) => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [darker, lighter] = [light(color), light(backgroundColor)].sort((a, b) => a - b);
  return {
    x, y, fromRight: innerWidth - right, fromFoot: innerHeight - bottom, contrast: (lighter + 0.05) / (darker + 0.05),
    opaque: opacity === "1" && /^rgb\(/.test(backgroundColor), inFront: element.matches(".idle-layer ~ *"), text: element.textContent,
  };
});

/** A wall display whose picture runs and whose browser can open the disconnected calendar page. */
async function picture(t: Parameters<typeof runningPicture>[0]) {
  const household = await runningPicture(t);
  await household.wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  return household;
}

/** The disconnected calendar page of a display that has lost the server, just touched. */
async function disconnectedWall(t: Parameters<typeof runningPicture>[0], { effects = "full" }: { effects?: "full" | "reduced" } = {}) {
  const household = await picture(t);
  const { wall, admin, nextCheck, stopServer } = household;
  if (effects === "reduced") {
    await setWallAppearance(admin, 1, { effects });
    await nextCheck();
  }
  await answered(wall);
  await stopServer();
  await jump(wall, 16_000);
  await wall.locator(label).waitFor();
  await tap(wall);
  await wall.getByText(disconnected, { exact: true }).waitFor();
  await answered(wall);
  return household;
}

for (const theme of ["light", "dark"] as const) {
  test(`a server that stops while Falling pieces runs in the ${theme} theme does not end it: it goes on past the next two checks under "Connection lost", a touch shows the disconnected calendar, and with the server started again the live calendar returns`, { timeout: 120_000 }, async (t) => {
    const { wall, admin, nextCheck, assertSamePicture, stopServer, restartServer } = await picture(t);
    await setWallAppearance(admin, 1, { theme });
    await nextCheck();
    await wall.waitForFunction((theme) => document.documentElement.dataset.theme === theme, theme);
    assert.equal(await wall.locator(label).count(), 0);
    await answered(wall);
    await stopServer();
    for (let check = 0; check < 3; check++) {
      await jump(wall, 16_000);
      await wall.locator(label).waitFor();
      await assertSamePicture();
    }
    const places: number[][] = [];
    for (let passed = 0; passed < 4; passed++) {
      const { text, contrast, opaque, inFront, fromRight, fromFoot, x, y } = await labelled(wall);
      assert.deepEqual([text, opaque, inFront], ["Connection lost", true, true]);
      assert.ok(contrast >= 4.5, String(contrast));
      assert.ok(fromRight >= 8 && fromRight <= 40 && fromFoot >= 8 && fromFoot <= 40, `${fromRight} ${fromFoot}`);
      places.push([x, y]);
      await jump(wall, minutes);
      await answered(wall);
    }
    for (let index = 1; index < places.length; index++) {
      const moved = places[index].map((at, axis) => Math.abs(at - places[index - 1][axis]));
      assert.ok(moved.every((px) => px > 0 && px <= 6), String(moved));
    }
    await assertSamePicture();
    assert.equal(await wall.evaluate(() => location.search.includes("disconnected")), false);
    if (theme === "light") {
      // Back under the picture, and lost again: the label goes and comes, and the picture does not start anew.
      await restartServer();
      await jump(wall, 16_000);
      await wall.locator(label).waitFor({ state: "detached" });
      await assertSamePicture();
      await answered(wall);
      await stopServer();
      await jump(wall, 16_000);
      await wall.locator(label).waitFor();
      await assertSamePicture();
    }
    await tap(wall);
    await wall.getByText(disconnected, { exact: true }).waitFor();
    assert.match(await readable(wall), /Dentist/);
    assert.deepEqual([await wall.locator(label).count(), await canvasOf(wall).count()], [0, 0]);
    await answered(wall);
    await restartServer();
    await run(wall, 4000);
    await wall.getByRole("link", { name: "Dentist" }).first().waitFor();
    assert.equal(new URL(wall.url()).search.includes("disconnected"), false);
  });
}

test("a touch on \"Connection lost\" itself ends the picture as one beside it does", { timeout: 60_000 }, async (t) => {
  const { wall, stopServer } = await picture(t);
  await stopServer();
  await jump(wall, 16_000);
  const box = await wall.locator(label).boundingBox();
  assert.ok(box);
  await wall.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await wall.clock.runFor(400);
  await wall.getByText(disconnected, { exact: true }).waitFor();
});

test("the disconnected calendar page left idle for 10 minutes starts Falling pieces from the kept snapshot, with the household's time, under \"Connection lost\"; a server that is back changes the picture and not the page, and a touch then opens the live calendar", { timeout: 120_000 }, async (t) => {
  const { wall, dataDirectory, written, told, restartServer } = await disconnectedWall(t);
  await jump(wall, 10 * minutes - 2000);
  assert.equal(await canvasOf(wall).count(), 0);
  await jump(wall, 2000);
  await canvasOf(wall).waitFor();
  assert.equal((await labelled(wall)).text, "Connection lost");
  // It moves: two moments of it are not one picture.
  await run(wall, 4000);
  const before = await wall.screenshot();
  await run(wall, 4000);
  assert.equal(before.equals(await wall.screenshot()), false);
  await run(wall, 6000);
  const words = await written();
  assert.ok(words.includes("Dentist"), words.join(", "));
  // The server's clock, which the display's has left behind, in the household's timezone: this minute or the one before.
  const times = await wall.evaluate(() => {
    const { refreshedAt, requestedAt } = JSON.parse(localStorage.getItem("openskyframe.disconnectedCalendar") ?? "null");
    const now = refreshedAt + Date.now() - requestedAt;
    const inChicago = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
    return [now, now - 60_000].map((time) => inChicago.format(time).replace(/\s/g, " "));
  });
  assert.ok(words.some((word) => times.includes(word.replace(/\s/g, " "))), `${times}: ${words.join(", ")}`);

  withDatabase(dataDirectory, (database) => { database.exec("UPDATE native_calendar_events SET title = 'Orthodontist' WHERE title = 'Dentist'"); });
  const address = wall.url();
  const page = await wall.evaluateHandle(() => document);
  await answered(wall);
  await restartServer();
  await run(wall, 4000);
  await wall.locator(label).waitFor({ state: "detached" });
  await wall.waitForFunction(() => (globalThis as unknown as { written: string[] }).written.includes("Orthodontist"));
  assert.equal(await page.evaluate((shown) => shown === document), true);
  assert.equal(wall.url(), address);
  assert.match(await keptCalendar(wall) ?? "", /Orthodontist/);
  assert.deepEqual((await told()).filter((type) => /click|pointerdown/.test(type)), []);
  await answered(wall);
  await tap(wall);
  await wall.getByRole("link", { name: "Orthodontist" }).first().waitFor();
});

test("the disconnected calendar page of a display with Reduced effects left idle for 10 minutes shows the still calendar from the kept snapshot, the same for a whole minute", { timeout: 90_000 }, async (t) => {
  const { wall, written } = await disconnectedWall(t, { effects: "reduced" });
  assert.equal(await wall.locator("html").getAttribute("data-effects"), "reduced");
  await jump(wall, 10 * minutes - 2000);
  assert.equal(await canvasOf(wall).count(), 0);
  await jump(wall, 2000);
  await canvasOf(wall).waitFor();
  assert.equal((await labelled(wall)).text, "Connection lost");
  assert.ok((await written()).includes("Dentist"));
  // To the beginning of the next minute, by the time the picture shows.
  const drawn = (await written()).length;
  while ((await written()).length === drawn) await run(wall, 1000);
  const [canvas, before] = [await canvasOf(wall).elementHandle(), await wall.screenshot()];
  await run(wall, 20_000);
  assert.equal(before.equals(await wall.screenshot()), true);
  await run(wall, 41_000);
  assert.equal(before.equals(await wall.screenshot()), false);
  assert.equal(await canvas?.evaluate((shown) => shown === document.querySelector("canvas.idle-layer")), true);
});

test("a picture of the disconnected calendar page ends as the kept snapshot's 24 hours do: \"The local server is unreachable.\" shows with nothing of the calendar, and the display is dark six hours after the last touch", { timeout: 120_000 }, async (t) => {
  const { wall, admin } = await disconnectedWall(t);
  const ends = await wall.evaluate(() => JSON.parse(localStorage.getItem("openskyframe.disconnectedCalendar") ?? "null").requestedAt + 24 * 60 * 60_000);
  const left = () => wall.evaluate((ends) => ends - Date.now(), ends);
  await jump(wall, await left() - 20 * minutes);
  await answered(wall);
  assert.equal(await wall.locator(dark).count(), 1);
  await tap(wall);
  await jump(wall, 10 * minutes);
  await canvasOf(wall).waitFor();
  await jump(wall, await left() - 1000);
  assert.equal(await canvasOf(wall).count(), 1);
  await run(wall, 1000);
  await wall.getByText("The local server is unreachable.", { exact: true }).waitFor();
  assert.deepEqual([await canvasOf(wall).count(), await wall.locator(label).count(), await keptCalendar(wall)], [0, 0, null]);
  assert.doesNotMatch(await wall.content(), /Dentist|Choir practice|Bin day/);
  await jump(wall, 30 * minutes);
  assert.equal(await canvasOf(wall).count(), 0);
  await untilDark(wall);
  await wall.locator(dark).waitFor();
  assert.equal((await lit(wall, admin)).pixels, 0);
});

for (const [view, width] of [["month", 600], ["week", 1920]] as const) {
  test(`the ${view} on the disconnected calendar page stays where it was scrolled to as "Try again" has it drawn anew`, { timeout: 60_000 }, async (t) => {
    const { wall, origin, stopServer } = await idleWall(t, { hasTouch: true });
    await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
    await wall.setViewportSize({ width, height: 800 });
    await wall.goto(`${origin}${wallCalendarPath}?view=${view}`);
    await wall.locator("[data-paired-calendar] a").first().waitFor();
    // A month's snapshot names no view.
    await wall.waitForFunction((view) => {
      const kept = JSON.parse(localStorage.getItem("openskyframe.disconnectedCalendar") ?? "null");
      return kept && (kept.view ?? "month") === view;
    }, view);
    await answered(wall);
    await stopServer();
    await jump(wall, 16_000);
    await wall.getByText(disconnected, { exact: true }).waitFor();
    await answered(wall);
    const places = () => wall.evaluate(() => [document.scrollingElement, ...document.querySelectorAll("main, .week-view")].map((each) => each?.scrollTop));
    // In so low a window both scroll further than this at every hour of the day.
    await wall.evaluate(() => { for (const each of document.querySelectorAll("main, .week-view")) each.scrollTop = 60; });
    const left = await places();
    assert.ok(left.includes(60), String(left));
    await wall.evaluate(() => {
      const drawn: (string | null | undefined)[] = [];
      Object.assign(globalThis, { drawn });
      new MutationObserver(() => drawn.push(document.querySelector("[data-connection-message]")?.textContent))
        .observe(document.querySelector("[data-snapshot-calendar]")!, { childList: true });
    });
    await wall.getByRole("link", { name: "Try again" }).click();
    await wall.waitForFunction(() => (globalThis as unknown as { drawn: string[] }).drawn.length >= 2);
    await wall.getByText(disconnected, { exact: true }).waitFor();
    assert.deepEqual(await places(), left);
  });
}
