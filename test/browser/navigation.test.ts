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
test("a link pressed on the month view while a snapshot request is in flight is followed", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin } = await pairedEditingWall(t);

  const { wall, visited } = await monthViewWithRequestInFlight(paired, origin);
  await wall.getByRole("link", { name: "Next month" }).click();
  await wall.getByRole("heading", { name: "July 2027" }).waitFor({ timeout: 10_000 });
  // Long enough for a page that had counted the connection as lost to have gone to the disconnected calendar.
  await wall.waitForTimeout(500);
  assert.deepEqual(visited, [july]);
  assert.equal(wall.url(), origin + july);
});
