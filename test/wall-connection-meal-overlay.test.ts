// The meal overlay in the disconnected calendar: the wall display's connection module, with the in-memory adapters,
// keeps the calendar content of a snapshot reply the server gave with the overlay shown, and shows it read-only when
// the server is lost.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as settled } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { snapshotStore } from "../src/browser/calendar-snapshot.ts";
import { connectWallDisplay } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";
import { origin, password } from "./series-fixture.ts";

// Thursday, June 10, 2027, at noon in America/Chicago.
const thursdayNoon = Date.UTC(2027, 5, 10, 17);

/** The snapshot reply the server gives a paired wall display for a calendar view, which `query` names, with the meal overlay shown and two meals planned. */
async function snapshotReplyWithMeals(t: TestContext, query: string) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const app = openAdministration({ directory, origin, passwordCost: 1024, now: () => thursdayNoon });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin && wall);
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.equal((await post("/admin/displays", { code: code ?? "" }, admin)).status, 303);
  for (const [slot, entry] of [["dinner", "Tacos"], ["breakfast", "Pancakes"]]) {
    assert.equal((await post(`/wall/meals/slot?meal-date=2027-06-10&slot=${slot}`, { revision: "initial", entry }, wall)).status, 303);
  }
  assert.equal((await post("/wall/meals/overlay", { overlay: "shown", returnTo: `/wall/calendar?${query}` }, wall)).status, 303);
  const page = await (await send(`/wall/calendar?${query}`, wall)).text();
  assert.match(page, /<button type="submit" aria-pressed="true" aria-label="Meals on the calendar">Meals<\/button>/);
  return await (await send(`/wall/snapshot?${query}`, wall)).json() as { title: string; calendarHtml: string; revision: string; refreshedAt: number };
}

for (const shows of [
  { kind: "month", date: "2027-06-01" }, { kind: "week", date: "2027-06-10" }, { kind: "day", date: "2027-06-10" }, { kind: "agenda", date: "2027-06-10" },
] as const) test(`a wall display that loses the server after a refresh of its ${shows.kind} view with the meal overlay shown reads the meals in the disconnected calendar, without links and with no control to show or hide them`, async (t) => {
  const query = shows.kind === "month" ? "month=2027-06" : `view=${shows.kind}&date=${shows.date}`;
  const reply = await snapshotReplyWithMeals(t, query);
  const storage = inMemoryStorage();
  const clock = inMemoryClock(thursdayNoon);
  const snapshots = snapshotStore({ storage, lock: storage.lock, now: clock.now });
  // The view as it was opened before the overlay was shown, so that the meals arrive with the refresh.
  const network = inMemoryNetwork(clock);
  const told: string[] = [];
  const page = inMemoryPage({
    kind: "calendar", shows, title: reply.title, calendarHtml: "<p>The calendar</p>",
    refreshedAt: clock.now() - 20, revision: reply.revision, requestedAt: clock.now() - 30, perimeterHtml: "",
  }, (message) => told.push(message));
  connectWallDisplay({ storage, clock, network, page });
  await settled();
  network.requests[0].reply(200, { ...reply, refreshedAt: clock.now(), expiresAt: clock.now() + 24 * 60 * 60 * 1000 });
  await settled();
  assert.equal(snapshots.lastKept()?.calendarHtml, reply.calendarHtml);

  clock.advance(15_000);
  await settled();
  network.requests[1].fail();
  await settled();
  assert.deepEqual(told.slice(-1), [`go to /wall/calendar?disconnected=1&${query}`]);
  const disconnectedNetwork = inMemoryNetwork(clock);
  const disconnected = inMemoryPage({ kind: "disconnected", shows });
  connectWallDisplay({ storage, clock, network: disconnectedNetwork, page: disconnected });
  await settled();

  const shown = disconnected.screen()?.calendar?.html ?? "";
  assert.match(shown, /<ul class="meals" aria-label="Meals"><li><span class="meal-slot-name">Breakfast<\/span> <span class="meal-entry">Pancakes<\/span><\/li><li><span class="meal-slot-name">Dinner<\/span> <span class="meal-entry">Tacos<\/span><\/li><\/ul>/);
  assert.doesNotMatch(shown, /<a\b|<form|<button|aria-pressed|Show meals|Hide meals|\/wall\/meals/);
  assert.equal(disconnected.screen()?.title, reply.title);
});
