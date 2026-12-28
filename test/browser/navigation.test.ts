import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Server } from "node:https";
import { test } from "node:test";
import type { Page } from "playwright-core";
import { withDatabase } from "../recorded-household.ts";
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

test("a title that may no longer be shown leaves the screen with the next check while the page of a pressed link is arriving, and that page still opens", { timeout: 60_000 }, async (t) => {
  const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t);
  withDatabase(dataDirectory, (database) => {
    database.exec(`INSERT INTO native_calendar_events (id, kind, starts_at, ends_at, title, notes, location, timezone)
      VALUES ('surprise', 'all-day', '2027-06-10', '2027-06-11', 'Surprise party', '', '', 'America/Chicago')`);
  });
  const wall = await replaceWithNewPage(paired);
  // In a lower window a date may have no room for an entry, by the display's fonts, and says "+1 more".
  await wall.setViewportSize({ width: 1920, height: 1080 });
  await wall.goto(origin + june);
  const title = wall.getByText("Surprise party");
  await title.waitFor();
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
  // The page goes through the service worker, which a route of the browser's would turn off. It sends a part of itself
  // each second, and the rest once the test says so.
  let sendRest = false;
  const { emit } = Server.prototype;
  t.mock.method(Server.prototype, "emit", function (this: Server, event: string, ...given: unknown[]) {
    if (event === "request" && (given[0] as IncomingMessage).url === july) {
      const response = given[1] as ServerResponse;
      const { write } = response;
      response.write = function (body: Uint8Array, ...rest: unknown[]) {
        let sent = 0;
        const timer = setInterval(() => {
          if (!sendRest && !response.destroyed) Reflect.apply(write, response, [body.subarray(sent, ++sent)]);
          else {
            clearInterval(timer);
            if (!response.destroyed) Reflect.apply(write, response, [body.subarray(sent), ...rest]);
          }
        }, 1000);
        return false;
      } as typeof write;
    }
    return Reflect.apply(emit, this, [event, ...given]);
  });

  await wall.getByRole("link", { name: "Next month" }).click({ noWaitAfter: true });
  withDatabase(dataDirectory, (database) => { database.exec("UPDATE native_calendar SET visibility = 'busy-only'"); });
  // A locator would wait for the page that is arriving first.
  const shown = () => wall.evaluate(() => {
    const text = document.body.innerText;
    return { month: location.search, title: text.includes("Surprise party"), busy: text.includes("Busy") };
  });
  const pressed = Date.now();
  while ((await shown()).title && Date.now() - pressed < 20_000) await wall.waitForTimeout(100);
  assert.deepEqual(await shown(), { month: "?month=2027-06", title: false, busy: true });

  sendRest = true;
  await wall.waitForURL(origin + july, { timeout: 15_000 });
  await wall.getByRole("heading", { name: "July 2027" }).waitFor();
});
