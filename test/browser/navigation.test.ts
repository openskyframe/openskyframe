import assert from "node:assert/strict";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

const june = "/wall/calendar?month=2027-06";
const july = "/wall/calendar?month=2027-07";
const isSnapshotRequest = (request: { url(): string }) => new URL(request.url()).pathname === "/wall/snapshot";

/**
 * Opens the June month view on a new page of the wall display whose snapshot replies take a second and a half, and
 * waits until its first snapshot request is in flight. Returns the page and every address it goes on to visit.
 */
async function monthViewWithRequestInFlight(previous: Page, origin: string) {
  const wall = await replaceWithNewPage(previous);
  await wall.route("**/wall/snapshot*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue().catch(() => undefined);
  });
  const asked = wall.waitForRequest(isSnapshotRequest);
  await wall.goto(origin + june);
  await asked;
  const visited: string[] = [];
  wall.on("framenavigated", (frame) => {
    if (frame === wall.mainFrame()) visited.push(frame.url().replace(origin, ""));
  });
  return { wall, visited };
}

// Firefox cancels a page's requests when a navigation starts, and the page hears of it as of an unreachable server (#56).
test("a link pressed on the month view while a snapshot request is in flight is followed, and a navigation that never happens leaves the month view live", { timeout: 90_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);

  let { wall, visited } = await monthViewWithRequestInFlight(paired, origin);
  await wall.getByRole("link", { name: "Next month" }).click();
  await wall.getByRole("heading", { name: "July 2027" }).waitFor({ timeout: 10_000 });
  // Long enough for a page that had counted the connection as lost to have gone to the disconnected calendar.
  await wall.waitForTimeout(500);
  assert.deepEqual(visited, [july]);
  assert.equal(wall.url(), origin + july);

  // A navigation the browser starts and then drops, here because the answer has nothing to show, still cancels the
  // page's request. The month view stays on screen and asks again 3 seconds later. The address is outside the wall
  // display's own, which its service worker would answer with a page.
  ({ wall, visited } = await monthViewWithRequestInFlight(wall, origin));
  await wall.route("**/nothing-to-show", (route) => route.fulfill({ status: 204 }));
  await wall.getByRole("link", { name: "Next month" }).evaluate((link) => link.setAttribute("href", "/nothing-to-show"));
  const cancelled = wall.waitForEvent("requestfailed", isSnapshotRequest);
  const askedAgain = wall.waitForRequest(isSnapshotRequest, { timeout: 10_000 });
  await wall.getByRole("link", { name: "Next month" }).click({ noWaitAfter: true });
  await cancelled;
  const answered = await (await askedAgain).response();
  assert.equal(answered?.status(), 200);
  await wall.waitForTimeout(500);
  assert.deepEqual(visited, []);
  assert.equal(await wall.getByRole("heading", { name: "June 2027" }).isVisible(), true);
  assert.equal(await wall.getByRole("table").isVisible(), true);
});
