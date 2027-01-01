// The disconnected calendar that answers a one-press post which got no answer from the server (#413), told through the
// in-memory adapters: it says that the change may not have been saved (#469), and never loads the post's address again.
// What the page is, is read from its address, as the browser adapter reads it. A chore's Complete and Undo have more
// in wall-connection-chores.test.ts.
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { test } from "node:test";
import { snapshotKey, snapshotStore } from "../src/browser/calendar-snapshot.ts";
import { disconnectedPageReturnView, onePressPosts, unansweredPressWords } from "../src/browser/wall-addresses.ts";
import { connectWallDisplay } from "../src/browser/wall-connection.ts";
import { inMemoryClock, inMemoryNetwork, inMemoryPage, inMemoryStorage } from "../src/browser/wall-connection-memory.ts";

const day = 24 * 60 * 60 * 1000;
const noon = Date.UTC(2027, 5, 1, 12);

/**
 * Each control pressed, with the path its post goes to. The view a control's address names
 * beside the path, and where it leads, are in wall-connection-pressed-view.test.ts.
 */
const presses = [
  { control: "a list's check-off", address: "/wall/lists/items/check" },
  { control: "a list's uncheck", address: "/wall/lists/items/uncheck" },
  { control: "a list item's move up", address: "/wall/lists/items/move-up" },
  { control: "a list item's move down", address: "/wall/lists/items/move-down" },
  { control: "a list item's removal", address: "/wall/lists/items/remove" },
  { control: "the confirmed removal of a list's checked items", address: "/wall/lists/remove-checked" },
  { control: "the confirmed deletion of a list", address: "/wall/lists/delete" },
  { control: "the meal overlay switch", address: "/wall/meals/overlay" },
  { control: "the calendar-only switch", address: "/wall/calendar-only" },
  { control: "the profile filter", address: "/wall/profile-filter" },
  { control: "a chore's Complete or Undo", address: "/wall/chores/completion" },
];

/** Addresses the disconnected calendar is at without answering a one-press post. */
const opened = [
  "/wall/calendar?disconnected=1", "/wall/calendar", "/wall/lists", "/wall/lists/view?list=groceries", "/wall/meals", "/wall/chores",
  // A confirmation's page and its post share a path: only the page's address names the list.
  "/wall/lists/remove-checked?list=groceries", "/wall/lists/remove-checked?list=groceries&view=week",
  "/wall/lists/delete?list=groceries", "/wall/lists/delete?list=groceries&view=week",
];

async function displayWithKeptCalendar() {
  const storage = inMemoryStorage();
  const clock = inMemoryClock(noon);
  await snapshotStore({ storage, lock: storage.lock, now: clock.now }).keep({
    version: 1, title: "June 2027", month: "2027-06", calendarHtml: "<table><tr><td>Dentist</td></tr></table>",
    refreshedAt: noon, expiresAt: noon + day, revision: "calendar-1", canEdit: true,
  }, noon);
  assert.ok(storage.entries.has(snapshotKey));
  return { storage, clock };
}

/** Opens the disconnected calendar page at an address of the wall display. */
async function openDisconnectedAt(address: string, { storage, clock } = { storage: inMemoryStorage(), clock: inMemoryClock(noon) }) {
  const { pathname, search } = new URL(address, "https://wall.invalid");
  const network = inMemoryNetwork(clock);
  const page = inMemoryPage({
    kind: "disconnected", shows: disconnectedPageReturnView(pathname, search), unansweredPress: unansweredPressWords(pathname, search),
  });
  connectWallDisplay({ storage, clock, network, page });
  await settled();
  return { network, page };
}

test("every address a one-press control posts to is among the presses told here (#469)", () => {
  assert.deepEqual(presses.map(({ address }) => address).sort(), Object.keys(onePressPosts).sort());
});

for (const { control, address } of presses) {
  test(`the disconnected calendar that answers ${control} says as it opens that the change may not have been saved, beside the kept calendar and with none kept (#469)`, async () => {
    const kept = await openDisconnectedAt(address, await displayWithKeptCalendar());
    assert.equal(kept.page.screen()?.message, "Disconnected \u00b7 Calendar read-only. The change may not have been saved.");
    assert.match(kept.page.screen()?.calendar?.html ?? "", /Dentist/);

    const none = await openDisconnectedAt(address);
    assert.equal(none.page.screen()?.message, "The local server is unreachable. The change may not have been saved.");
    assert.equal(none.page.screen()?.calendar, undefined);
  });

  test(`the disconnected calendar that answers ${control}, brought back from the back-forward cache, opens the disconnected page's own address and does not reload`, async () => {
    for (const carried of ["", "?view=day&date=2027-06-10"]) {
      const { page } = await openDisconnectedAt(address + carried);
      page.putAway();
      page.restore();
      await settled();
      assert.equal(page.instructions.includes("reload"), false);
      assert.equal(page.instructions.at(-1), "go to /wall/calendar?disconnected=1" + carried.replace("?", "&"));
    }
  });

  test(`when the server answers again, the disconnected calendar that answered ${control} goes to the calendar view its address names and never sends the press`, async () => {
    const { network, page } = await openDisconnectedAt(address + "?month=2027-06", await displayWithKeptCalendar());
    network.requests[0].reply(200);
    await settled();
    assert.equal(page.instructions.at(-1), "go to /wall/calendar?month=2027-06");
    assert.deepEqual(network.requests.map(({ method, url }) => method + " " + url), ["GET /wall/pairing-status"]);
  });
}

test("when the server answers again, the disconnected calendar that answered a profile filter whose address names no view, as a page from before #470 posts it, goes to the view of the calendar it kept", async () => {
  const { network, page } = await openDisconnectedAt("/wall/profile-filter", await displayWithKeptCalendar());
  network.requests[0].reply(200);
  await settled();
  assert.equal(page.instructions.at(-1), "go to /wall/calendar?month=2027-06");
});

test("the disconnected calendar at its own address, or in place of a page that was opened, says nothing about a change and reloads when it is brought back from the back-forward cache", async () => {
  for (const address of opened) {
    const kept = await openDisconnectedAt(address, await displayWithKeptCalendar());
    assert.equal(kept.page.screen()?.message, "Disconnected \u00b7 Calendar read-only", address);
    const { page } = await openDisconnectedAt(address);
    assert.equal(page.screen()?.message, "The local server is unreachable.", address);
    page.putAway();
    page.restore();
    await settled();
    assert.equal(page.instructions.at(-1), "reload", address);
  }
});
