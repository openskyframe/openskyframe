// The wall pages' headings at 320 CSS px wide, as Firefox lays them out: their display type steps down to a size at
// which a whole word fits the line, so a heading wraps only between words.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { claimAndPairWall, unclaimedHousehold } from "./support.ts";

const narrow = { width: 320, height: 256 };

/**
 * Each word of the page's main heading that Firefox lays out over more than one line, or that reaches past the right
 * edge of the window: a word's range has one box for each line it lies on.
 */
async function wordsNotWhole(page: Page, name: string) {
  const heading = page.getByRole("heading", { level: 1, name, exact: true });
  await heading.waitFor();
  return heading.evaluate((element) => {
    const findings: string[] = [];
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
      for (const word of node.data.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const boxes = [...range.getClientRects()].filter((box) => box.width > 0);
        const lines = new Set(boxes.map((box) => Math.round(box.top)));
        if (lines.size > 1) findings.push(`"${word[0]}" is split over ${lines.size} lines`);
        const right = Math.max(...boxes.map((box) => box.right));
        if (right > document.documentElement.clientWidth + 0.5) findings.push(`"${word[0]}" ends at ${Math.round(right)}px`);
      }
    }
    return findings;
  });
}

test("at 320 CSS px the wall pages' headings, \"Connection lost\", a long month's name and the lists' names, wrap only between words", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin, setupCode, display, stopServer } = await unclaimedHousehold(t);
  await claimAndPairWall(admin, wall, origin, setupCode);
  await wall.setViewportSize(narrow);
  const findings: string[] = [];
  const look = async (screen: string, name: string) => {
    findings.push(...(await wordsNotWhole(wall, name)).map((finding) => `${screen}: ${finding}`));
  };

  await wall.goto(origin + "/wall/calendar?month=2027-09");
  await look("month view", "September 2027");

  await wall.goto(origin + "/wall/lists");
  await look("lists page", "Lists");
  for (const list of ["Groceries", "Christmas"]) {
    await wall.goto(origin + "/wall/lists");
    await wall.getByLabel("List name").fill(list);
    await wall.getByRole("button", { name: "Create list" }).click();
    await look(`list ${list}`, list);
  }

  await wall.goto(origin + "/wall/calendar?month=2027-09");
  await wall.locator("[data-paired-calendar]").waitFor();
  await stopServer();
  await wall.waitForURL((url) => url.pathname === "/wall/calendar" && url.searchParams.has("disconnected"), { timeout: 25_000 });
  await look("disconnected calendar page", "September 2027");
  // With its snapshot cleared, as by another of the display's pages.
  const other = await display.newPage();
  await other.goto(wall.url());
  await other.getByText("Disconnected · Calendar read-only").waitFor();
  await other.evaluate(() => localStorage.clear());
  await look("disconnected calendar page with its snapshot cleared", "Connection lost");
  await other.close();

  assert.deepEqual(findings, []);
});
