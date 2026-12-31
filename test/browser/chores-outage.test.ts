import assert from "node:assert/strict";
import { test } from "node:test";
import { pairedEditingWall, replaceWithNewPage, serverSilentAfterPress } from "./support.ts";

// Chores on a wall display that loses the server (#167): nothing of chores stays on screen or in storage, a Complete
// pressed while the server is gone lands on the disconnected calendar, which says that the change may not have been
// saved, and is never sent again; when the server is back the chores page, opened again, shows the chore as the server
// has it.
test("a chore completed and undone by touch, then pressed while the server is stopped, records nothing and is never sent: the disconnected calendar says that the change may not have been saved and shows no chore and no control, and once the server returns the chores page, opened again, shows the chore still open", { timeout: 120_000 }, async (t) => {
  const household = await pairedEditingWall(t);
  const { admin, origin } = household;
  await admin.goto(origin + "/admin/chores");
  await admin.getByLabel("Title").fill("Feed the cat");
  await admin.getByRole("combobox", { name: "Schedule" }).selectOption("daily");
  await admin.getByRole("button", { name: "Add chore" }).click();
  await admin.locator(".chore-schedule").filter({ hasText: /^Every day$/ }).waitFor();

  let wall = await replaceWithNewPage(household.wall, origin + "/wall/chores");
  const complete = () => wall.getByRole("button", { name: "Complete Feed the cat, Household" });
  const undo = () => wall.getByRole("button", { name: "Undo Feed the cat, Household" });
  await complete().click();
  await undo().waitFor();
  await undo().click();
  await complete().waitFor();
  await wall.waitForFunction(() => localStorage.getItem("openskyframe.disconnectedCalendar") !== null);
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });

  // The page asks the server as it opens, and leaves at once if the server stops during that check. Once it is answered,
  // the page has 15 seconds before it asks again: the press comes first.
  wall = await replaceWithNewPage(wall);
  const firstCheck = wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/snapshot");
  await wall.goto(origin + "/wall/chores");
  await complete().waitFor();
  await (await firstCheck).finished();
  const completionsReceived: string[] = [];
  wall.context().on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/wall/chores/completion" && !request.serviceWorker()) {
      completionsReceived.push(request.url());
    }
  });
  await household.stopServer();
  await complete().click();
  await wall.waitForURL((url) => url.pathname === "/wall/chores/completion");
  await wall.getByText("Disconnected \u00b7 Calendar read-only. The change may not have been saved.", { exact: true }).waitFor();
  assert.equal(await wall.getByText("Feed the cat").count(), 0);
  assert.equal(await wall.getByRole("button", { name: /Complete|Undo/ }).count(), 0);
  const kept = await wall.evaluate(() => Object.keys(localStorage).map((key) => key + "=" + localStorage.getItem(key)).join("\n"));
  assert.doesNotMatch(kept, /Feed the cat/);

  // The server returns: the wall display goes to the calendar, not to the chores page, and sends no completion.
  completionsReceived.length = 0;
  await household.restartServer();
  await wall.waitForURL((url) => url.pathname === "/wall/calendar" && !url.searchParams.has("disconnected"), { timeout: 25_000 });
  await wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Chores" }).click();
  await wall.waitForURL((url) => url.pathname === "/wall/chores");
  await complete().waitFor();
  assert.equal(await undo().count(), 0);
  assert.deepEqual(completionsReceived, []);
});

test("a chore's Complete that the server stores and then answers nothing lands on the disconnected calendar, which does not say that nothing was recorded, and when the server answers again the chore is completed and no press was sent a second time (#469)", { timeout: 90_000 }, async (t) => {
  const server = serverSilentAfterPress(t, "/wall/chores/completion");
  const household = await pairedEditingWall(t);
  const { admin, origin } = household;
  await admin.goto(origin + "/admin/chores");
  await admin.getByLabel("Title").fill("Feed the cat");
  await admin.getByRole("combobox", { name: "Schedule" }).selectOption("daily");
  await admin.getByRole("button", { name: "Add chore" }).click();
  await admin.locator(".chore-schedule").filter({ hasText: /^Every day$/ }).waitFor();
  let wall = await replaceWithNewPage(household.wall, origin + "/wall/chores");
  await wall.waitForFunction(() => localStorage.getItem("openskyframe.disconnectedCalendar") !== null);
  await wall.evaluate(async () => { await navigator.serviceWorker.ready; });

  // As above: the page's first question is answered before the press, so that it comes before the next.
  wall = await replaceWithNewPage(wall);
  const firstCheck = wall.waitForResponse((response) => new URL(response.url()).pathname === "/wall/snapshot");
  await wall.goto(origin + "/wall/chores");
  const complete = wall.getByRole("button", { name: "Complete Feed the cat, Household" });
  await complete.waitFor();
  await (await firstCheck).finished();

  const withheld = server.fallSilentAtPress();
  await complete.click();
  assert.equal(await withheld, 303);
  await wall.waitForURL((url) => url.pathname === "/wall/chores/completion");
  const message = wall.getByText("Disconnected \u00b7 Calendar read-only");
  await message.waitFor();
  assert.doesNotMatch(await message.innerText(), /Nothing was recorded/);
  assert.equal(await message.innerText(), "Disconnected \u00b7 Calendar read-only. The change may not have been saved.");

  server.answerAgain();
  await wall.waitForURL((url) => url.pathname === "/wall/calendar" && !url.searchParams.has("disconnected"), { timeout: 25_000 });
  wall = await replaceWithNewPage(wall, origin + "/wall/chores");
  await wall.getByRole("button", { name: "Undo Feed the cat, Household" }).waitFor();
  assert.equal(await wall.getByRole("button", { name: "Complete Feed the cat, Household" }).count(), 0);
  assert.deepEqual(server.posts, ["/wall/chores/completion"]);
});
