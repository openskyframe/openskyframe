// The lists widget: requests to the application's handler. What is observed is the calendar page the widget is on,
// the layout editor that chooses its list, the snapshot reply, and the list's own page.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { updateHoldFile } from "../src/updates.ts";
import { pressed } from "./layout-editor-form.ts";
import { recordedPasswordCost } from "./recorded-household.ts";
import { origin, password, postedBy, withFields, type Fields } from "./series-fixture.ts";

const editor = "/admin/layout";
const june = "/wall/calendar?month=2027-06";
const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";
const unescaped = (value: string) => value.replaceAll("&quot;", '"').replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&amp;", "&");
const textOf = (markup: string) => unescaped(markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());

const groceries = "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d";
const packing = "1f2e3d4c-5b6a-4978-8a6b-5c4d3e2f1a0b";

/** A claimed household with one paired wall display, its administrator signed in, and the lists given, each with its items in the order given. */
async function listsHousehold(t: TestContext, lists: Record<string, { name: string; items: string[] }> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const open = () => openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  let app = open();
  t.after(() => app.close());
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | Fields, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  let admin = cookieOf(await post("/sign-in", { password }));
  const wall = cookieOf(await post("/wall/connect", { serverUrl: origin + "/" }));
  const waiting = await (await send("/wall", wall)).text();
  await post("/admin/displays", { code: waiting.match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "" }, admin);
  let items = 0;
  for (const [id, { name, items: texts }] of Object.entries(lists)) {
    assert.equal((await post("/wall/lists", { requestId: id, name }, wall)).status, 303, name);
    for (const text of texts) {
      items += 1;
      const requestId = `00000000-0000-4000-8000-${String(items).padStart(12, "0")}`;
      assert.equal((await post("/wall/lists/items", { list: id, requestId, text }, wall)).status, 303, text);
    }
  }

  const home = {
    send, post, wall, directory,
    get admin() { return admin; },
    async page(address: string, cookie = wall) {
      const response = await send(address, cookie);
      assert.equal(response.status, 200, address);
      return response.text();
    },
    /** Presses a button of the layout editor's page as the administrator, with the changes given made first, and expects the editor again. */
    async step(page: string, button: string, changes: Record<string, string> = {}, status = 200) {
      const response = await post(editor, pressed(page, button, changes), admin);
      assert.equal(response.status, status, button);
      return response.text();
    },
    /** Places a lists widget for the list given in the left region, turned on, and saves the layout. */
    async place(list: string, size = "medium") {
      let page = await home.page(editor, admin);
      if (page.includes('aria-label="Turn on the left region"')) page = await home.step(page, "Turn on the left region");
      page = await home.step(page, "Add widget to the left region", { "left.add": `lists:${list}` });
      if (size !== "medium") page = await home.step(page, `Set size and options of ${widgetNameIn(page)} in the left region`, { "left.1.size": size });
      const saved = await post(editor, pressed(page, "Save wall layout"), admin);
      assert.equal(saved.status, 303);
    },
    /** Presses a check-off control of a page with the accessible name given, as the browser sends it. */
    async press(page: string, name: string) {
      const form = Array.from(page.matchAll(/<form method="post" action="([^"]+)">([\s\S]*?)<\/form>/g))
        .find(([, , content]) => content.includes(`aria-label="${name}"`));
      assert.ok(form, `Expected a control named ${name}`);
      const fields: Fields = Array.from(form[2].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g),
        ([, field, value]) => [field, unescaped(value)]);
      return post(unescaped(form[1]), fields, wall);
    },
    /** Deletes a list at the wall display with the administrator password. */
    async deleteList(list: string) {
      const { path, fields } = postedBy(await home.page(`/wall/lists/delete?list=${list}`));
      assert.equal((await post(path, withFields(fields, { password }), wall)).status, 303);
    },
    async restart() {
      app.close();
      app = open();
      admin = cookieOf(await post("/sign-in", { password }));
    },
  };
  return home;
}

/** The name the layout editor gives the lists widget of the left region. */
function widgetNameIn(editorPage: string) {
  const name = editorPage.match(/<fieldset class="layout-region" data-layout-region="left">[\s\S]*?<li data-layout-widget="([^"]*)"/)?.[1];
  assert.ok(name, "Expected a widget in the left region");
  return unescaped(name);
}

/** The lists widgets of a calendar page, as a person reads each one. */
function listsWidgets(page: string) {
  return Array.from(page.matchAll(/<section class="widget" data-widget="lists"([^>]*)>([\s\S]*?)<\/section>/g), ([, attributes, body]) => ({
    state: attributes.match(/data-widget-state="([^"]*)"/)?.[1],
    title: textOf(body.match(/<p class="widget-title"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? ""),
    titleLink: body.match(/<p class="widget-title"[^>]*><a href="([^"]*)"/)?.[1],
    count: body.match(/<p class="widget-list-count">([^<]*)<\/p>/)?.[1],
    items: Array.from(body.matchAll(/<span class="widget-item-text">([^<]*)<\/span>/g), ([, text]) => unescaped(text)),
    controls: Array.from(body.matchAll(/<button[^>]*aria-label="([^"]*)"/g), ([, name]) => unescaped(name)),
    more: body.match(/<p class="widget-list-more">([^<]*)<\/p>/)?.[1],
    words: Array.from(body.matchAll(/<p class="widget-empty">([^<]*)<\/p>/g), ([, text]) => text),
    links: Array.from(body.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g), ([, href, text]) => ({ href: unescaped(href), text })),
    body,
  }));
}

/** The options of the layout editor's select with the label given. */
function choicesOf(editorPage: string, label: string) {
  const select = Array.from(editorPage.matchAll(/<label>([^<]*)<select name="[^"]*">([\s\S]*?)<\/select><\/label>/g))
    .find(([, text]) => unescaped(text) === label);
  assert.ok(select, `Expected a select labelled ${label}`);
  return Array.from(select[2].matchAll(/<option value="[^"]*"( selected)?>([^<]*)<\/option>/g), ([, selected, text]) => `${unescaped(text)}${selected ? " (chosen)" : ""}`);
}

test("the lists widget shows its list's name, its count of unchecked items, its unchecked items in manual order up to what its size allows, and how many more there are", async (t) => {
  const home = await listsHousehold(t, {
    [groceries]: { name: "Groceries", items: ["Milk", "Bread <wholemeal>", "Eggs", "Apples", "Rice", "Tea"] },
    [packing]: { name: "Packing", items: ["Passports"] },
  });
  // Tea moved up past Rice, so that the manual order is not the order the items were added; Apples checked, so it is not counted.
  await home.press(await home.page(`/wall/lists/view?list=${groceries}`), "Move up Tea");
  await home.press(await home.page(`/wall/lists/view?list=${groceries}`), "Check off Apples");
  await home.place(groceries);

  const [widget] = listsWidgets(await home.page(june));

  assert.equal(widget.state, "ready");
  assert.equal(widget.title, "Shared list: Groceries");
  // It carries the month the calendar shows, as the navigation bar's link to Lists does.
  assert.equal(widget.titleLink, `/wall/lists/view?list=${groceries}&amp;month=2027-06`);
  assert.equal(widget.count, "5 unchecked items");
  assert.deepEqual(widget.items, ["Milk", "Bread <wholemeal>", "Eggs"]);
  assert.equal(widget.more, "2 more");

  // The other sizes show as many as they allow: the last line is left out when every unchecked item is shown.
  for (const [size, items, more] of [["small", ["Milk"], "4 more"], ["large", ["Milk", "Bread <wholemeal>", "Eggs", "Tea", "Rice"], undefined]] as const) {
    let page = await home.page(editor, home.admin);
    page = await home.step(page, "Set size and options of Shared list: Groceries in the left region", { "left.1.size": size });
    assert.equal((await home.post(editor, pressed(page, "Save wall layout"), home.admin)).status, 303);
    const [shown] = listsWidgets(await home.page(june));
    assert.deepEqual(shown.items, items, size);
    assert.equal(shown.more, more, size);
    assert.equal(shown.count, "5 unchecked items", size);
  }
});

test("checking an item from the widget stores the check and returns to the calendar page the widget is on, where the item is no longer in the widget", async (t) => {
  const home = await listsHousehold(t, { [groceries]: { name: "Groceries", items: ["Milk", "Bread", "Eggs", "Apples"] } });
  await home.place(groceries);
  const july = "/wall/calendar?month=2027-07";

  const checked = await home.press(await home.page(july), "Check off Bread in Groceries");

  assert.equal(checked.status, 303);
  assert.equal(checked.headers.get("location"), july);
  const [widget] = listsWidgets(await home.page(july));
  assert.deepEqual(widget.items, ["Milk", "Eggs", "Apples"]);
  assert.equal(widget.count, "3 unchecked items");
  // The check is stored: the list's page shows Bread among the checked items.
  assert.match(await home.page(`/wall/lists/view?list=${groceries}`), /<ol class="list-items checked-items">\s*<li><span class="item-text"><s>Bread<\/s>/);
  // The same post from the list's page returns to the list's page, as before.
  const fromList = await home.press(await home.page(`/wall/lists/view?list=${groceries}`), "Check off Milk");
  assert.equal(fromList.headers.get("location"), `/wall/lists/view?list=${groceries}`);
  // A return address that is not the calendar's goes to the calendar.
  const elsewhere = await home.post("/wall/lists/items/check", { list: groceries, item: "00000000-0000-4000-8000-000000000003", returnTo: "https://example.invalid/" }, home.wall);
  assert.equal(elsewhere.status, 303);
  assert.equal(elsewhere.headers.get("location"), "/wall/calendar");
});

test("the widget's setting lists every list by name, and the chosen list is kept with the layout across a restart", async (t) => {
  const home = await listsHousehold(t, {
    [groceries]: { name: "Groceries", items: ["Milk"] },
    [packing]: { name: "Packing & \"spares\"", items: ["Passports"] },
    "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e": { name: "Garden", items: [] },
  });
  let page = await home.page(editor, home.admin);
  page = await home.step(page, "Turn on the left region");
  assert.deepEqual(choicesOf(page, "Widget to add to the left region").filter((choice) => choice.startsWith("Shared list")),
    ["Shared list: Garden", "Shared list: Groceries", "Shared list: Packing & \"spares\""]);
  page = await home.step(page, "Add widget to the left region", { "left.add": `lists:${groceries}` });

  assert.deepEqual(choicesOf(page, "List for Shared list: Groceries in the left region"), ["Garden", "Groceries (chosen)", "Packing & \"spares\""]);

  // Another list is chosen in the setting, and saved.
  page = await home.step(page, "Set size and options of Shared list: Groceries in the left region", { "left.1.option.list": packing });
  assert.deepEqual(choicesOf(page, "List for Shared list: Packing & \"spares\" in the left region"), ["Garden", "Groceries", "Packing & \"spares\" (chosen)"]);
  assert.equal((await home.post(editor, pressed(page, "Save wall layout"), home.admin)).status, 303);

  await home.restart();

  assert.deepEqual(listsWidgets(await home.page(june)).map(({ title, items }) => ({ title, items })), [{ title: "Shared list: Packing & \"spares\"", items: ["Passports"] }]);
  assert.deepEqual(choicesOf(await home.page(editor, home.admin), "List for Shared list: Packing & \"spares\" in the left region"),
    ["Garden", "Groceries", "Packing & \"spares\" (chosen)"]);
});

test("the widget says in separate words that the household has no lists, that the list has no items, and that every item is checked", async (t) => {
  const done = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
  const home = await listsHousehold(t, {
    [groceries]: { name: "Groceries", items: [] },
    [done]: { name: "Done", items: ["Milk"] },
  });
  await home.press(await home.page(`/wall/lists/view?list=${done}`), "Check off Milk");

  await home.place(groceries);
  const [noItems] = listsWidgets(await home.page(june));
  await home.place(done);
  const everyItemChecked = listsWidgets(await home.page(june)).find(({ title }) => title === "Shared list: Done");
  assert.ok(everyItemChecked);
  await home.deleteList(groceries);
  await home.deleteList(done);
  const noLists = listsWidgets(await home.page(june));

  assert.deepEqual([noItems.state, noItems.count, noItems.words, noItems.items], ["empty", "0 unchecked items", ["This list has no items."], []]);
  assert.deepEqual([everyItemChecked.state, everyItemChecked.count, everyItemChecked.words, everyItemChecked.items],
    ["empty", "0 unchecked items", ["Every item of this list is checked."], []]);
  assert.equal(noLists.length, 2);
  for (const widget of noLists) {
    assert.deepEqual(widget.words, ["The list this widget showed was deleted.", "The household has no lists."]);
  }
});

test("when the chosen list was deleted the widget says so and offers the layout where its list is chosen, and the layout editor keeps it until another list is chosen", async (t) => {
  const home = await listsHousehold(t, {
    [groceries]: { name: "Groceries", items: ["Milk"] },
    [packing]: { name: "Packing", items: ["Passports"] },
  });
  await home.place(groceries);
  await home.deleteList(groceries);

  const calendar = await home.send(june, home.wall);
  assert.equal(calendar.status, 200);
  const [widget] = listsWidgets(await calendar.text());
  assert.equal(widget.state, "empty");
  assert.equal(widget.title, "Shared list: Deleted list");
  assert.deepEqual(widget.words, ["The list this widget showed was deleted."]);
  assert.deepEqual(widget.links, [{ href: "/wall/layout", text: "Choose a list" }]);
  assert.doesNotMatch(widget.body, /could not be shown/);

  // The editor opens with the widget, says what is wrong with it, and every step is still taken.
  let page = await home.page(editor, home.admin);
  assert.deepEqual(choicesOf(page, "List for Shared list: Deleted list in the left region"), ["Deleted list (chosen)", "Packing"]);
  assert.match(page, /The Shared list widget in the left region shows a list that no longer exists: choose another list for it, or remove it\./);
  page = await home.step(page, "Turn on the top region");
  page = await home.step(page, "Turn off the top region");
  // Save is refused while it shows the deleted list, and stores nothing.
  page = await home.step(page, "Save wall layout", { navigation: "top" }, 400);
  assert.equal(listsWidgets(await home.page(june))[0].title, "Shared list: Deleted list");
  // Another list chosen, Save stores it.
  page = await home.step(page, "Set size and options of Shared list: Deleted list in the left region", { "left.1.option.list": packing });
  assert.equal((await home.post(editor, pressed(page, "Save wall layout"), home.admin)).status, 303);
  assert.deepEqual(listsWidgets(await home.page(june)).map(({ title, items }) => ({ title, items })), [{ title: "Shared list: Packing", items: ["Passports"] }]);
});

test("a widget whose deleted list the stored layout holds can be removed at the wall display's layout editor too", async (t) => {
  const home = await listsHousehold(t, { [groceries]: { name: "Groceries", items: ["Milk"] }, [packing]: { name: "Packing", items: [] } });
  await home.place(groceries);
  await home.deleteList(groceries);
  assert.equal((await home.post("/admin/wall-pin", { pin: "2468" }, home.admin)).status, 303);

  const opened = await home.page("/wall/layout");
  const removed = await home.post("/wall/layout", pressed(opened, "Remove Shared list: Deleted list from the left region"), home.wall);
  assert.equal(removed.status, 200);
  const saved = await home.post("/wall/layout", pressed(await removed.text(), "Save wall layout", { pin: "2468" }), home.wall);
  assert.equal(saved.status, 303);
  assert.deepEqual(listsWidgets(await home.page(june)), []);
});

test("on the disconnected calendar the widget is its title and “Unavailable while disconnected”, and the snapshot reply holds no list name, item text, count or control", async (t) => {
  const home = await listsHousehold(t, { [groceries]: { name: "Groceries", items: ["Milk", "Bread"] } });
  await home.place(groceries);

  const reply = await (await home.send("/wall/snapshot?month=2027-06", home.wall)).json() as { perimeterHtml: string };
  const page = await home.page(june);

  const widget = reply.perimeterHtml.match(/<section class="widget" data-widget="lists"[^>]*>([\s\S]*?)<\/section>/);
  assert.ok(widget);
  assert.equal(textOf(widget[1]), "Shared list Unavailable while disconnected");
  assert.match(widget[0], /data-widget-state="disconnected"/);
  for (const shown of ["Groceries", "Milk", "Bread", "unchecked", "<form", "<button", "<a "]) {
    assert.ok(!reply.perimeterHtml.includes(shown), `The snapshot reply holds ${shown}`);
  }
  // The page's own widget names the type's title, which is what the wall display keeps of its title.
  assert.match(page, /<section class="widget" data-widget="lists"[^>]* data-widget-title="Shared list" /);
});

test("each check-off control of the widget is named by its item's text and its list's name", async (t) => {
  const home = await listsHousehold(t, {
    [groceries]: { name: "Groceries", items: ["Milk", "Bread & \"butter\""] },
    [packing]: { name: "Packing", items: ["Milk"] },
  });
  await home.place(groceries);
  await home.place(packing);

  const widgets = listsWidgets(await home.page(june));

  assert.deepEqual(widgets.map(({ controls }) => controls),
    [["Check off Milk in Groceries", "Check off Bread & \"butter\" in Groceries"], ["Check off Milk in Packing"]]);
});

test("the widget's check-off controls each have a name of their own when items share a text, naming the item by its place among them as the list's page does", async (t) => {
  const home = await listsHousehold(t, { [groceries]: { name: "Groceries", items: ["Milk", "Bread", "Milk"] } });
  await home.place(groceries);

  const [widget] = listsWidgets(await home.page(june));

  assert.deepEqual(widget.controls, ["Check off Milk, 1st in Groceries", "Check off Bread in Groceries", "Check off Milk, 2nd in Groceries"]);
  assert.equal(new Set(widget.controls).size, widget.controls.length);
  const listPage = await home.page(`/wall/lists/view?list=${groceries}`);
  for (const name of ["Check off Milk, 1st", "Check off Bread", "Check off Milk, 2nd"]) assert.match(listPage, new RegExp(`aria-label="${name}"`));

  // The 2nd Milk is the one checked off from the widget, and the other is named alone again.
  assert.equal((await home.press(await home.page(june), "Check off Milk, 2nd in Groceries")).status, 303);
  assert.deepEqual(listsWidgets(await home.page(june))[0].controls, ["Check off Milk in Groceries", "Check off Bread in Groceries"]);
  assert.match(await home.page(`/wall/lists/view?list=${groceries}`), /aria-label="Remove Milk, checked"/);
});

test("on a week view the widget's link to its list carries the week, and checking an item from the widget returns to that week (owner's ruling on the spec #81 flow-down)", async (t) => {
  const home = await listsHousehold(t, { [groceries]: { name: "Groceries", items: ["Milk", "Bread"] } });
  await home.place(groceries);
  const week = "/wall/calendar?view=week&date=2027-06-10";

  const [widget] = listsWidgets(await home.page(week));
  assert.equal(unescaped(widget.titleLink ?? ""), `/wall/lists/view?list=${groceries}&view=week&date=2027-06-10`);
  const listPage = await home.page(unescaped(widget.titleLink ?? ""));
  assert.match(listPage, /<a href="\/wall\/calendar\?view=week&amp;date=2027-06-10">Calendar<\/a>/);

  const checked = await home.press(await home.page(week), "Check off Bread in Groceries");
  assert.equal(checked.status, 303);
  assert.equal(checked.headers.get("location"), week);
  // A return address with a view the calendar cannot show stays on the calendar, on this server.
  const elsewhere = await home.post("/wall/lists/items/check", {
    list: groceries, item: "00000000-0000-4000-8000-000000000001", returnTo: "//example.invalid/wall/calendar?view=week&date=2027-06-10",
  }, home.wall);
  assert.equal(elsewhere.headers.get("location"), "/wall/calendar");
});

// --- A check-off from the widget answered with an error page carries the view the widget is on (spec #86 review) ---

const weekQuery = "view=week&date=2027-06-10";
const week = "/wall/calendar?" + weekQuery;

/** The navigation bar's links of a page, by what each says. */
function navigationLinks(page: string) {
  return Object.fromEntries(Array.from((page.match(/<nav class="navigation-bar"[\s\S]*?<\/nav>/)?.[0] ?? "").matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g),
    ([, href, text]) => [text, unescaped(href)]));
}

/** The address of the link on a page that says the words given. */
function linkSaying(page: string, words: string) {
  const href = page.match(new RegExp(`<a href="([^"]*)">${words}</a>`))?.[1];
  assert.ok(href, `Expected a link saying ${words}`);
  return unescaped(href);
}

/** A household whose wall display shows a lists widget of Groceries on a week view, and that week's page. */
async function widgetOnAWeek(t: TestContext) {
  const home = await listsHousehold(t, { [groceries]: { name: "Groceries", items: ["Milk", "Bread"] } });
  await home.place(groceries);
  return { home, shown: await home.page(week) };
}

test("a check-off from the widget on a week view refused while writes are paused answers with the list's page leading back to that week", async (t) => {
  const { home, shown } = await widgetOnAWeek(t);
  writeFileSync(join(home.directory, updateHoldFile), JSON.stringify({ version: "0.1.0-dev", schemaVersion: 1, heldAt: Date.now() }), { mode: 0o600 });
  const paused = await home.press(shown, "Check off Milk in Groceries");
  assert.equal(paused.status, 503);
  const page = await paused.text();
  assert.equal(navigationLinks(page).Calendar, week);
  assert.equal(navigationLinks(page).Lists, "/wall/lists?" + weekQuery);
  assert.equal(linkSaying(page, "All lists"), "/wall/lists?" + weekQuery);
});

test("a check-off from the widget on a week view of an item another display removed answers \"Item no longer available\", leading back to the list with that week", async (t) => {
  const { home, shown } = await widgetOnAWeek(t);
  assert.equal((await home.press(await home.page(`/wall/lists/view?list=${groceries}`), "Remove Bread")).status, 303);
  const answer = await home.press(shown, "Check off Bread in Groceries");
  assert.equal(answer.status, 404);
  const page = await answer.text();
  assert.match(page, /Item no longer available/);
  assert.equal(linkSaying(page, "Return to the list"), `/wall/lists/view?list=${groceries}&${weekQuery}`);
});

test("a check-off from the widget on a week view of a list another display deleted answers \"List no longer available\", leading back to Lists with that week", async (t) => {
  const { home, shown } = await widgetOnAWeek(t);
  await home.deleteList(groceries);
  const answer = await home.press(shown, "Check off Milk in Groceries");
  assert.equal(answer.status, 404);
  const page = await answer.text();
  assert.match(page, /List no longer available/);
  assert.equal(linkSaying(page, "Return to Lists"), "/wall/lists?" + weekQuery);
});

test("on the calendar's default view of today the widget carries only the kind of view, with no date: its link to its list, its check-off's address, and the calendar address a check-off returns to (owner's ruling: follow today)", async (t) => {
  const home = await listsHousehold(t, { [groceries]: { name: "Groceries", items: ["Milk", "Bread"] } });
  await home.place(groceries);
  for (const [calendar, query] of [["/wall/calendar?view=week", "view=week"], ["/wall/calendar?view=agenda", "view=agenda"], ["/wall/calendar", ""]]) {
    const page = await home.page(calendar);
    const [widget] = listsWidgets(page);
    const carried = query === "" ? "" : "&" + query;
    assert.equal(unescaped(widget.titleLink ?? ""), `/wall/lists/view?list=${groceries}${carried}`, calendar);
    const form = widget.body.match(/<form method="post" action="([^"]*)">([\s\S]*?)<\/form>/);
    assert.equal(unescaped(form?.[1] ?? ""), "/wall/lists/items/check" + (query === "" ? "" : "?" + query), calendar);
    assert.equal(unescaped(form?.[2].match(/name="returnTo" value="([^"]*)"/)?.[1] ?? ""), calendar, calendar);
  }
  const checked = await home.press(await home.page("/wall/calendar?view=week"), "Check off Bread in Groceries");
  assert.equal(checked.status, 303);
  assert.equal(checked.headers.get("location"), "/wall/calendar?view=week");
});
