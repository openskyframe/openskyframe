// The chores widget (#165): requests to the application's handler. What is observed is the calendar page the widget
// is on, the layout editor that chooses whose chores it shows, the snapshot reply, and the chores page its links lead to.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { pressed } from "./layout-editor-form.ts";
import { withDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

const editor = "/admin/layout";
const june = "/wall/calendar?month=2027-06";
const definitionsPage = "/admin/chores";
// Thursday, June 10, 2027, at noon in America/Chicago.
const thursdayNoon = Date.UTC(2027, 5, 10, 17);
const day = 24 * 60 * 60 * 1000;
const cookieOf = (response: Response) => response.headers.get("set-cookie")?.split(";")[0] ?? "";
const unescaped = (value: string) => value.replaceAll("&quot;", '"').replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&amp;", "&");
const textOf = (markup: string) => unescaped(markup.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());

/**
 * A claimed household in America/Chicago with one paired wall display and the household profiles named, on a clock
 * the test moves, its administrator signed in.
 */
async function choresHousehold(t: TestContext, ...names: string[]) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  const clock = { now: thursdayNoon };
  const app = openAdministration({ directory, origin, passwordCost: 1024, now: () => clock.now });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string> | [string, string][], cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  let admin = cookieOf(await post("/sign-in", { password }));
  const wall = cookieOf(await post("/wall/connect", { serverUrl: origin + "/" }));
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1] ?? "";
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
  for (const [index, name] of names.entries()) {
    assert.equal((await post("/admin/profiles", { name, colour: ["teal", "rose", "moss"][index % 3] }, admin)).status, 303, name);
  }
  const id = (name: string) => {
    const found = withDatabase(directory, (database) => database.prepare("SELECT id FROM household_profiles WHERE name = ?").get(name)?.id);
    assert.ok(found, name);
    return String(found);
  };
  const page = async (address = june, cookie = wall) => {
    const response = await send(address, cookie);
    assert.equal(response.status, 200, address);
    return response.text();
  };
  const step = async (opened: string, button: string, changes: Record<string, string> = {}) => {
    const response = await post(editor, pressed(opened, button, changes), admin);
    assert.equal(response.status, 200, button);
    return response.text();
  };

  const home = {
    send, post, wall, clock, id, page, step,
    get admin() { return admin; },
    /** Moves the clock on by whole days, and signs the administrator in again, as after the session ran out. */
    async nextDays(count = 1) {
      clock.now += count * day;
      admin = cookieOf(await post("/sign-in", { password }));
    },
    /** Adds a daily chore assigned to the profile named, or to the household, and gives its identity. */
    async create(title: string, assignee?: string) {
      const created = await post(definitionsPage, { title, notes: "", schedule: "daily", assignee: assignee === undefined ? "household" : id(assignee) }, admin);
      assert.equal(created.status, 303, title);
      return withDatabase(directory, (database) => String(database.prepare("SELECT id FROM chore_definitions WHERE title = ? ORDER BY rowid DESC").get(title)?.id));
    },
    async archive(chore: string) {
      assert.equal((await post("/admin/chores/archive", { chore }, admin)).status, 303);
    },
    /**
     * Places chores widgets in the left region, turned on, each showing whose chores its value names (the layout
     * editor's choice of what to add) at the size given, and saves the layout.
     */
    async place(...widgets: { shows: string; label: string; size?: string }[]) {
      let opened = await page(editor, admin);
      if (opened.includes('aria-label="Turn on the left region"')) opened = await step(opened, "Turn on the left region");
      for (const [index, { shows, label, size = "medium" }] of widgets.entries()) {
        opened = await step(opened, "Add widget to the left region", { "left.add": `chores:${shows}` });
        if (size !== "medium") opened = await step(opened, `Set size and options of Chores: ${label} in the left region`, { [`left.${index + 1}.size`]: size });
      }
      assert.equal((await post(editor, pressed(opened, "Save wall layout"), admin)).status, 303);
    },
    /** Sets the size of the first widget of the left region, the chores widget labelled as given, and saves the layout. */
    async resize(label: string, size: string) {
      const opened = await step(await page(editor, admin), `Set size and options of Chores: ${label} in the left region`, { "left.1.size": size });
      assert.equal((await post(editor, pressed(opened, "Save wall layout"), admin)).status, 303);
    },
    /** Presses a control of a page with the accessible name given, as the browser sends its form. */
    async press(markup: string, name: string) {
      const form = Array.from(markup.matchAll(/<form method="post" action="([^"]+)">([\s\S]*?)<\/form>/g))
        .find(([, , content]) => content.includes(`aria-label="${name}"`));
      assert.ok(form, `Expected a control named ${name}`);
      const fields = Array.from(form[2].matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g), ([, field, value]) => [field, unescaped(value)] as [string, string]);
      return post(unescaped(form[1]), fields, wall);
    },
    async snapshot(cookie = wall) {
      return (await send("/wall/snapshot?month=2027-06", cookie));
    },
  };
  return home;
}

/** The chores widgets of a calendar page or a snapshot reply's regions, as a person reads each one. */
function choresWidgets(markup: string) {
  return Array.from(markup.matchAll(/<section class="widget" data-widget="chores"([^>]*)>([\s\S]*?)<\/section>/g), ([, attributes, body]) => ({
    state: attributes.match(/data-widget-state="([^"]*)"/)?.[1],
    title: textOf(body.match(/<p class="widget-title"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? ""),
    titleLink: unescaped(body.match(/<p class="widget-title"[^>]*><a href="([^"]*)"/)?.[1] ?? ""),
    counts: Array.from(body.matchAll(/<p class="widget-chores-count">([^<]*)<\/p>/g), ([, text]) => text),
    items: Array.from(body.matchAll(/<li>([\s\S]*?)<\/li>/g), ([, item]) => textOf(item)),
    controls: Array.from(body.matchAll(/<button[^>]*aria-label="([^"]*)"/g), ([, name]) => unescaped(name)),
    words: Array.from(body.matchAll(/<p class="widget-empty">([^<]*)<\/p>/g), ([, text]) => text),
    links: Array.from(body.matchAll(/<a\b([^>]*)>([^<]*)<\/a>/g), ([, attributes, text]) => ({
      href: unescaped(attributes.match(/href="([^"]*)"/)?.[1] ?? ""), name: unescaped(attributes.match(/aria-label="([^"]*)"/)?.[1] ?? text), text,
    })),
    body,
  }));
}

function onlyWidget(markup: string) {
  const widgets = choresWidgets(markup);
  assert.equal(widgets.length, 1, "Expected one chores widget");
  return widgets[0];
}

test("the smallest chores widget shows how many of today's occurrences are completed and how many are overdue, in words, with no completion control, and opens the chores page", async (t) => {
  const home = await choresHousehold(t);
  await home.create("Water the plants");
  await home.nextDays(2);
  const cat = await home.create("Feed the cat");
  await home.create("Take the bins out");
  await home.place({ shows: "everyone", label: "Everyone", size: "small" });
  // The two earlier occurrences of the plants are overdue.
  const before = onlyWidget(await home.page());
  assert.deepEqual({ state: before.state, title: before.title, counts: before.counts, controls: before.controls }, {
    state: "ready", title: "Chores: Everyone", counts: ["Today: 0 of 3 completed", "2 chores overdue"], controls: [],
  });
  assert.equal(before.titleLink, "/wall/chores?month=2027-06");
  assert.equal(before.links[0].name, "Chores: Everyone, open the chores page");
  assert.equal((await home.post("/wall/chores/completion", { chore: cat, date: "2027-06-12", state: "completed" }, home.wall)).status, 303);
  assert.deepEqual(onlyWidget(await home.page()).counts, ["Today: 1 of 3 completed", "2 chores overdue"]);
});

test("the overdue count says one chore, and no chores, in words", async (t) => {
  const home = await choresHousehold(t);
  await home.create("Water the plants");
  await home.place({ shows: "everyone", label: "Everyone", size: "small" });
  assert.deepEqual(onlyWidget(await home.page()).counts, ["Today: 0 of 1 completed", "No chores overdue"]);
  await home.nextDays();
  assert.deepEqual(onlyWidget(await home.page()).counts, ["Today: 0 of 1 completed", "1 chore overdue"]);
});

test("the list sizes list today's open occurrences and the overdue ones, overdue ones marked in words with their due date, each with a completion control named by its chore's title and assignee; what does not fit is a count linked to the chores page", async (t) => {
  const home = await choresHousehold(t, "Teen");
  await home.create("Water the plants");
  await home.nextDays();
  const bed = await home.create("Make the bed", "Teen");
  await home.create("Feed the cat");
  await home.create("Take the bins out");
  await home.create("Sweep the porch");
  await home.place({ shows: "everyone", label: "Everyone", size: "large" });
  // Completed today, so no longer listed.
  assert.equal((await home.post("/wall/chores/completion", { chore: bed, date: "2027-06-11", state: "completed" }, home.wall)).status, 303);
  const large = onlyWidget(await home.page());
  assert.equal(large.state, "ready");
  assert.deepEqual(large.counts, ["Today: 1 of 5 completed", "1 chore overdue"]);
  // The overdue one first, then today's by title.
  assert.deepEqual(large.items, [
    "Water the plants Overdue, due Thu, Jun 10 · Household", "Feed the cat Household", "Sweep the porch Household",
  ]);
  assert.deepEqual(large.controls, [
    "Complete Water the plants, Household, due Thursday, June 10, 2027", "Complete Feed the cat, Household", "Complete Sweep the porch, Household",
  ]);
  assert.deepEqual(large.links.slice(1), [{ href: "/wall/chores?month=2027-06", name: "2 more in Chores: Everyone, open the chores page", text: "2 more" }]);

  // The medium widget shows one.
  await home.resize("Everyone", "medium");
  const medium = onlyWidget(await home.page());
  assert.deepEqual(medium.items, ["Water the plants Overdue, due Thu, Jun 10 · Household"]);
  assert.deepEqual(medium.links.slice(1), [{ href: "/wall/chores?month=2027-06", name: "4 more in Chores: Everyone, open the chores page", text: "4 more" }]);
});

test("completing from the widget stores the completion and returns to the calendar page the widget is on, where the widget shows the new count", async (t) => {
  const home = await choresHousehold(t);
  await home.create("Feed the cat");
  await home.create("Take the bins out");
  await home.place({ shows: "everyone", label: "Everyone" });
  for (const calendar of [june, "/wall/calendar?view=week&date=2027-06-09"]) {
    const done = await home.press(await home.page(calendar), calendar === june ? "Complete Feed the cat, Household" : "Complete Take the bins out, Household");
    assert.equal(done.status, 303, calendar);
    assert.equal(done.headers.get("location"), calendar);
  }
  const widget = onlyWidget(await home.page());
  assert.deepEqual(widget.counts, ["Today: 2 of 2 completed", "No chores overdue"]);
  assert.deepEqual(widget.controls, []);
  assert.deepEqual(widget.words, ["Every chore today is completed."]);
  // The chores page shows both completed.
  const chores = await home.page("/wall/chores");
  assert.equal((chores.match(/Completed at /g) ?? []).length, 2);
});

test("a completion whose return address is not the wall calendar's on this server is stored and leads to the calendar", async (t) => {
  const home = await choresHousehold(t);
  const cat = await home.create("Feed the cat");
  await home.place({ shows: "everyone", label: "Everyone" });
  for (const returnTo of ["//example.invalid/wall/calendar?month=2027-06", "https://example.invalid/wall/calendar", "/admin"]) {
    const done = await home.post("/wall/chores/completion", { chore: cat, date: "2027-06-10", state: "completed", returnTo }, home.wall);
    assert.equal(done.status, 303, returnTo);
    assert.equal(done.headers.get("location"), "/wall/calendar", returnTo);
  }
  assert.deepEqual(onlyWidget(await home.page()).counts, ["Today: 1 of 1 completed", "No chores overdue"]);
});

test("an overdue occurrence that was completed today is no longer overdue and does not count as one of today's completed", async (t) => {
  const home = await choresHousehold(t);
  const plants = await home.create("Water the plants");
  await home.nextDays();
  await home.place({ shows: "everyone", label: "Everyone" });
  assert.equal((await home.press(await home.page(), "Complete Water the plants, Household, due Thursday, June 10, 2027")).status, 303);
  const widget = onlyWidget(await home.page());
  assert.deepEqual({ counts: widget.counts, controls: widget.controls }, {
    counts: ["Today: 0 of 1 completed", "No chores overdue"], controls: ["Complete Water the plants, Household"],
  });
  // Today's own completion counts.
  assert.equal((await home.post("/wall/chores/completion", { chore: plants, date: "2027-06-11", state: "completed" }, home.wall)).status, 303);
  assert.deepEqual(onlyWidget(await home.page()).counts, ["Today: 1 of 1 completed", "No chores overdue"]);
});

test("an overdue occurrence that was skipped today is neither counted nor listed as overdue", async (t) => {
  const home = await choresHousehold(t);
  const plants = await home.create("Water the plants");
  await home.nextDays();
  await home.place({ shows: "everyone", label: "Everyone" });
  assert.equal((await home.post("/admin/chores/skip", { chore: plants, date: "2027-06-10" }, home.admin)).status, 303);
  const widget = onlyWidget(await home.page());
  assert.deepEqual({ counts: widget.counts, items: widget.items }, { counts: ["Today: 0 of 1 completed", "No chores overdue"], items: ["Water the plants Household"] });
});

test("overdue occurrences are listed oldest first, before today's", async (t) => {
  const home = await choresHousehold(t);
  await home.create("Water the plants");
  await home.nextDays(2);
  await home.place({ shows: "everyone", label: "Everyone", size: "large" });
  assert.deepEqual(onlyWidget(await home.page()).items, [
    "Water the plants Overdue, due Thu, Jun 10 · Household", "Water the plants Overdue, due Fri, Jun 11 · Household", "Water the plants Household",
  ]);
});

test("in the evening, when the date in UTC is already the next one, the widget still shows the occurrences of the household's date", async (t) => {
  const home = await choresHousehold(t);
  await home.create("Feed the cat");
  await home.place({ shows: "everyone", label: "Everyone" });
  // 9 PM on June 10 in America/Chicago, 2 AM on June 11 in UTC.
  home.clock.now = Date.UTC(2027, 5, 11, 2);
  const widget = onlyWidget(await home.page());
  assert.deepEqual({ counts: widget.counts, items: widget.items }, { counts: ["Today: 0 of 1 completed", "No chores overdue"], items: ["Feed the cat Household"] });
});

test("a chore's title and its assignee's name are shown as the text they are, never as markup, on an occurrence of today and on an overdue one", async (t) => {
  const home = await choresHousehold(t, "Al <i>Bo</i> & Co");
  await home.create("Wash <b>cups</b> & jugs", "Al <i>Bo</i> & Co");
  await home.nextDays();
  await home.place({ shows: "everyone", label: "Everyone", size: "large" });
  const { body, items } = onlyWidget(await home.page());
  assert.deepEqual(items, [
    "Wash <b>cups</b> & jugs Overdue, due Thu, Jun 10 · Al <i>Bo</i> & Co", "Wash <b>cups</b> & jugs Al <i>Bo</i> & Co",
  ]);
  assert.equal(/<\/?[bi]>/.test(body), false, "The widget holds markup from a title or a name");
});

test("with no occurrence today and some overdue the widget says there are no chores today, above how many are overdue, in every size", async (t) => {
  const home = await choresHousehold(t);
  const plants = await home.create("Water the plants");
  // Archived today, the chore has no occurrence from tomorrow, and today's stays open.
  await home.archive(plants);
  await home.nextDays();
  await home.place({ shows: "everyone", label: "Everyone" });
  for (const size of ["small", "medium", "large"]) {
    await home.resize("Everyone", size);
    const widget = onlyWidget(await home.page());
    assert.deepEqual({ state: widget.state, counts: widget.counts, words: widget.words }, { state: "ready", counts: ["No chores today", "1 chore overdue"], words: [] }, size);
  }
});

test("with no occurrence today and none overdue the widget shows its empty state saying there are no chores today, in every size", async (t) => {
  const home = await choresHousehold(t);
  await home.place({ shows: "everyone", label: "Everyone" });
  for (const size of ["small", "medium", "large"]) {
    await home.resize("Everyone", size);
    const widget = onlyWidget(await home.page());
    assert.deepEqual({ state: widget.state, words: widget.words, controls: widget.controls }, { state: "empty", words: ["There are no chores today."], controls: [] }, size);
  }
});

test("the layout editor offers a chores widget for everyone, for shared chores and for each household profile; one set to a profile shows only its occurrences and counts, one set to shared chores only shared ones", async (t) => {
  const home = await choresHousehold(t, "Teen", "Parent");
  await home.create("Make the bed", "Teen");
  await home.create("Pay the bills", "Parent");
  await home.create("Feed the cat");
  const offered = (await home.page(editor, home.admin)).match(/<select name="left\.add"[^>]*>([\s\S]*?)<\/select>/)?.[1] ?? "";
  assert.deepEqual(Array.from(offered.matchAll(/<option value="chores:[^"]*">([^<]*)<\/option>/g), ([, label]) => label),
    ["Chores: Everyone", "Chores: Shared chores", "Chores: Teen", "Chores: Parent"]);
  await home.place({ shows: "household", label: "Shared chores" }, { shows: home.id("Teen"), label: "Teen" });
  const [shared, teen] = choresWidgets(await home.page());
  assert.deepEqual({ title: shared.title, counts: shared.counts, controls: shared.controls }, {
    title: "Chores: Shared chores", counts: ["Today: 0 of 1 completed", "No chores overdue"], controls: ["Complete Feed the cat, Household"],
  });
  assert.deepEqual({ title: teen.title, counts: teen.counts, controls: teen.controls }, {
    title: "Chores: Teen", counts: ["Today: 0 of 1 completed", "No chores overdue"], controls: ["Complete Make the bed, Teen"],
  });
  // The one set to a profile opens the chores page filtered to it.
  assert.equal(teen.titleLink, `/wall/chores?profile=${home.id("Teen")}&month=2027-06`);
  assert.equal(shared.titleLink, "/wall/chores?month=2027-06");
});

test("two chores widgets that each leave some chores out name their links to the rest apart, by whose chores each shows", async (t) => {
  const home = await choresHousehold(t, "Teen");
  for (const title of ["Make the bed", "Fold laundry", "Walk the dog"]) await home.create(title, "Teen");
  await home.place({ shows: "everyone", label: "Everyone" }, { shows: home.id("Teen"), label: "Teen" });
  assert.deepEqual(choresWidgets(await home.page()).map(({ links }) => links.at(-1)), [
    { href: "/wall/chores?month=2027-06", name: "2 more in Chores: Everyone, open the chores page", text: "2 more" },
    { href: `/wall/chores?profile=${home.id("Teen")}&month=2027-06`, name: "2 more in Chores: Teen, open the chores page", text: "2 more" },
  ]);
});

test("an occurrence of today that was skipped is neither completed nor counted in today's total, and with every one of today's skipped there are no chores today", async (t) => {
  const home = await choresHousehold(t, "Teen");
  const bed = await home.create("Make the bed", "Teen");
  await home.create("Feed the cat");
  await home.place({ shows: home.id("Teen"), label: "Teen" }, { shows: "everyone", label: "Everyone" });
  // Only an overdue occurrence can be skipped, so it is skipped a day later, and is today's again once the clock is set back.
  await home.nextDays();
  assert.equal((await home.post("/admin/chores/skip", { chore: bed, date: "2027-06-10" }, home.admin)).status, 303);
  home.clock.now -= day;
  const [teen, everyone] = choresWidgets(await home.page());
  assert.deepEqual({ state: teen.state, counts: teen.counts, words: teen.words }, { state: "empty", counts: [], words: ["There are no chores today."] });
  assert.deepEqual({ counts: everyone.counts, controls: everyone.controls }, {
    counts: ["Today: 0 of 1 completed", "No chores overdue"], controls: ["Complete Feed the cat, Household"],
  });
});

test("a widget set to a household profile that was deleted since shows its empty state", async (t) => {
  const home = await choresHousehold(t, "Teen");
  const bed = await home.create("Make the bed", "Teen");
  await home.place({ shows: home.id("Teen"), label: "Teen" });
  await home.archive(bed);
  assert.equal((await home.post("/admin/profiles/delete", { profile: home.id("Teen") }, home.admin)).status, 303);
  const widget = onlyWidget(await home.page());
  assert.deepEqual({ state: widget.state, title: widget.title, words: widget.words, controls: widget.controls, counts: widget.counts }, {
    state: "empty", title: "Chores: Deleted profile", words: ["The household profile this widget showed was deleted."], controls: [], counts: [],
  });
});

test("a display that is not paired receives no chore content in the widget", async (t) => {
  const home = await choresHousehold(t);
  await home.create("Feed the cat");
  await home.place({ shows: "everyone", label: "Everyone" });
  const stranger = cookieOf(await home.post("/wall/connect", { serverUrl: origin + "/" }));
  for (const [response, about] of [[await home.send(june, stranger), "calendar page"], [await home.snapshot(stranger), "snapshot reply"]] as const) {
    const body = await response.text();
    assert.notEqual(response.status, 200, about);
    assert.ok(!body.includes("Feed the cat") && !body.includes("data-widget=\"chores\""), `The ${about} holds chore content`);
  }
});

test("on the disconnected calendar the widget is its title and “Unavailable while disconnected”, and the snapshot reply holds no chore title, count, household profile name or control", async (t) => {
  const home = await choresHousehold(t, "Teen");
  await home.create("Make the bed", "Teen");
  await home.create("Feed the cat");
  await home.place({ shows: home.id("Teen"), label: "Teen", size: "small" }, { shows: "everyone", label: "Everyone" });
  const reply = await (await home.snapshot()).json() as { perimeterHtml: string };
  const widgets = choresWidgets(reply.perimeterHtml);
  assert.deepEqual(widgets.map(({ state, body }) => [state, textOf(body)]), [
    ["disconnected", "Chores Unavailable while disconnected"], ["disconnected", "Chores Unavailable while disconnected"],
  ]);
  for (const shown of ["Make the bed", "Feed the cat", "Teen", "Household", "completed", "overdue", "<form", "<button", "<a "]) {
    assert.ok(!reply.perimeterHtml.includes(shown), `The snapshot reply holds ${shown}`);
  }
  // The page's own widget names the type's title, which is what the wall display keeps of its title.
  assert.match(await home.page(), /<section class="widget" data-widget="chores"[^>]* data-widget-title="Chores" /);
});
