// A lists page that is the server's answer to a form, on a wall display whose lists change elsewhere: only a browser can
// show whether replacing such a page sends the form a second time.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Page, Response } from "playwright-core";
import { updateHoldFile } from "../../src/updates.ts";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall } from "./support.ts";

type Household = Awaited<ReturnType<typeof pairedEditingWall>>;

const listNames = (directory: string) => withDatabase(directory, (database) =>
  database.prepare("SELECT name FROM shared_lists ORDER BY name").all().map((list) => (list as { name: string }).name));
const itemTexts = (directory: string) => withDatabase(directory, (database) =>
  database.prepare("SELECT text FROM shared_list_items").all().map((item) => (item as { text: string }).text));
const changeList = (directory: string, change: string) => withDatabase(directory, (database) => { database.exec("UPDATE shared_lists SET " + change); });

const isListsReply = (response: Response) => response.url().includes("/wall/lists/reply");

/**
 * Presses the button, whose form is answered with the status, and waits for the end of the first check of the page that
 * opens, so that no change made next is found by it and no jump of the clock cuts it off.
 */
async function press(wall: Page, button: string | RegExp, status: number) {
  let answered: number | undefined;
  const checked = wall.waitForResponse((response) => {
    if (response.request().method() === "POST") answered = response.status();
    return answered !== undefined && isListsReply(response);
  });
  await wall.getByRole("button", { name: button }).click();
  await (await checked).finished();
  assert.equal(answered, status);
  await wall.waitForTimeout(300);
}

const cases = {
  "a new list refused because its name was taken, once that name is free": {
    async refuse({ wall, origin }: Household) {
      await wall.goto(origin + "/wall/lists");
      await wall.getByLabel("List name").fill("Packing");
      await press(wall, "Create list", 400);
      await wall.getByText("Another list is already named Packing.").waitFor();
      // Somebody gives up on it and clears the name: with no draft the page follows what the lists are now.
      await wall.getByLabel("List name").fill("");
    },
    change: async ({ dataDirectory }: Household) => changeList(dataDirectory, "name = 'Holiday', revision = 'renamed'"),
    opens: "/wall/lists", shows: "Holiday", lists: ["Holiday"],
  },
  "a removal refused during a write pause, once the pause is over": {
    async refuse({ wall, dataDirectory }: Household) {
      writeFileSync(join(dataDirectory, updateHoldFile), "{}\n");
      await press(wall, /^Remove Milk/, 503);
      rmSync(join(dataDirectory, updateHoldFile));
    },
    // What the page shows changes and the list does not, so that the removal would be accepted now.
    async change({ admin, origin }: Household) {
      await admin.goto(origin + "/admin");
      await admin.getByLabel("Wall PIN", { exact: true }).fill("2468");
      await admin.getByRole("button", { name: "Set wall PIN" }).click();
      await admin.getByRole("status").filter({ hasText: "Wall PIN saved." }).waitFor();
    },
    opens: "/wall/lists/view", shows: "Edit layout", lists: ["Packing"],
  },
  "a removal refused because the list changed, once it changes again": {
    async refuse({ wall, dataDirectory }: Household) {
      changeList(dataDirectory, "revision = 'changed once'");
      await press(wall, /^Remove Milk/, 409);
      await wall.getByText("nothing was moved or removed").waitFor();
    },
    change: async ({ dataDirectory }: Household) => changeList(dataDirectory, "name = 'Holiday', revision = 'changed twice'"),
    opens: "/wall/lists/view", shows: "Holiday", lists: ["Holiday"],
  },
};

for (const [name, { refuse, change, opens, shows, lists }] of Object.entries(cases)) {
  for (const accept of [true, false]) {
    test(`${name}, is not sent again by the page that answered it, whoever would ${accept ? "accept" : "decline"}: the page's own address opens and nothing is asked`, { timeout: 60_000 }, async (t) => {
      const household = await pairedEditingWall(t);
      const { wall, origin, dataDirectory } = household;
      await wall.clock.install();
      const posted: string[] = [];
      const asked: string[] = [];
      wall.on("request", (request) => { if (request.method() === "POST") posted.push(new URL(request.url()).pathname); });
      wall.on("dialog", (dialog) => { asked.push(dialog.type()); void (accept ? dialog.accept() : dialog.dismiss()); });
      await wall.goto(origin + "/wall/lists");
      await wall.evaluate(async () => { await navigator.serviceWorker.ready; });
      await wall.getByLabel("List name").fill("Packing");
      await press(wall, "Create list", 303);
      await wall.getByLabel("Item", { exact: true }).fill("Milk");
      await press(wall, "Add item", 303);

      await refuse(household);
      posted.length = asked.length = 0;
      await change(household);
      const reply = wall.waitForResponse(isListsReply);
      await wall.clock.fastForward(16_000);
      await reply;
      await wall.waitForTimeout(1500);
      assert.deepEqual({
        asked, posted, opens: new URL(wall.url()).pathname, showsPage: await wall.getByRole("main").isVisible(),
        shows: await wall.getByText(shows).first().isVisible(), lists: listNames(dataDirectory), items: itemTexts(dataDirectory),
      }, { asked: [], posted: [], opens, showsPage: true, shows: true, lists, items: ["Milk"] });
    });
  }
}
