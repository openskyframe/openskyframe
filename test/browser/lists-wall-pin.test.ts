// The lists pages' Edit layout link where only a browser can show it: offered and withdrawn as a wall PIN is set and removed, without the page being opened again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

test("an open list page with no draft offers Edit layout within one check after a wall PIN is set, and an open lists index with a draft keeps it, and Edit layout, when the PIN is removed, until its draft is cleared (#315)", { timeout: 180_000 }, async (t) => {
  const { admin, wall: paired, origin } = await pairedEditingWall(t, { viewport: { width: 1920, height: 1080 } });
  let wall = await replaceWithNewPage(paired, `${origin}/wall/lists`);
  await wall.getByLabel("List name").fill("Groceries");
  await wall.getByRole("button", { name: "Create list" }).click();
  await wall.getByRole("heading", { name: "Groceries", level: 1 }).waitFor();
  const editLayout = () => wall.getByRole("navigation", { name: "Navigation bar" }).getByRole("link", { name: "Edit layout" });
  assert.equal(await editLayout().count(), 0);

  await admin.goto(origin + "/admin");
  await admin.getByLabel("Wall PIN", { exact: true }).fill("2468");
  await admin.getByRole("button", { name: "Set wall PIN" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall PIN saved." }).waitFor();
  // Within one refresh of the wall, 15 s, and the lists reply that says the page is out of date.
  await editLayout().waitFor({ timeout: 40_000 });
  assert.equal(await wall.getByRole("heading", { name: "Groceries", level: 1 }).isVisible(), true);

  wall = await replaceWithNewPage(wall, `${origin}/wall/lists`);
  await editLayout().waitFor();
  await wall.getByLabel("List name").fill("Packing");
  await admin.getByRole("button", { name: "Remove wall PIN" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall PIN removed." }).waitFor();
  // The next lists reply, and the one after it, find the index out of date, and leave it for its draft.
  for (let check = 0; check < 2; check += 1) {
    await wall.waitForResponse((response) => response.url().includes("/wall/lists/reply"), { timeout: 40_000 });
  }
  assert.equal(await wall.getByLabel("List name").inputValue(), "Packing");
  assert.equal(await editLayout().count(), 1);

  // The page that replaces the index is read once it is there whole: while it still arrives it has no Edit layout yet, whether it offers one or not.
  const replaced = wall.waitForEvent("load", { timeout: 40_000 });
  await wall.getByLabel("List name").fill("");
  await replaced;
  assert.equal(await wall.getByRole("heading", { name: "Lists", level: 1 }).isVisible(), true);
  assert.equal(await editLayout().count(), 0);
});
