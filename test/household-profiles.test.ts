// Household profiles in administration: the profiles page, adding a profile and changing its name or colour. Requests
// to the application's handler, as the administration tests make them; what an administrator observes is the next page.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { recordedDatabase } from "./database-recording.ts";
import { privateDataDirectory, recordedPasswordCost, writeDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

const profilesPath = "/admin/profiles";
const editPath = "/admin/profiles/edit";
const paletteKeys = ["sky", "teal", "violet", "rose", "indigo", "moss", "clay", "slate"];
const colourNames = ["Sky", "Teal", "Violet", "Rose", "Indigo", "Moss", "Clay", "Slate"];

type Application = ReturnType<typeof openAdministration>;

function requests(application: () => Application) {
  return {
    send: (path: string, cookie = "") => application().handle(new Request(origin + path, { headers: { Cookie: cookie } })),
    post: (path: string, fields: Record<string, string>, cookie = "") => application().handle(new Request(origin + path, {
      method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
    })),
  };
}

/** A data directory with the application open on it, which a test may restart. */
function openedOn(t: TestContext, directory: string) {
  let app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
  t.after(() => app.close());
  const { send, post } = requests(() => app);
  async function signIn() {
    const cookie = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    return cookie;
  }
  return {
    send, post, signIn,
    restart() {
      app.close();
      app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
    },
  };
}

/** A claimed household with no profiles, its administrator signed in. */
async function household(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  let setupCode = "";
  {
    const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost });
    setupCode = app.setupCode ?? "";
    await requests(() => app).post("/setup", { setupCode, password, timezone: "America/Chicago" });
    app.close();
  }
  const opened = openedOn(t, directory);
  const admin = await opened.signIn();
  return {
    ...opened,
    admin,
    async page() {
      const response = await opened.send(profilesPath, admin);
      assert.equal(response.status, 200);
      return response.text();
    },
    add(name: string, colour: string) {
      return opened.post(profilesPath, { name, colour }, admin);
    },
  };
}

type Household = Awaited<ReturnType<typeof household>>;

/** The profiles listed on a profiles page, in order: each one's name, as text, and the name of its colour. */
function listed(page: string) {
  const list = page.match(/<ul class="profiles">([\s\S]*?)<\/ul>/)?.[1] ?? "";
  return Array.from(list.matchAll(/<li>([\s\S]*?)<\/li>/g), ([, item]) => {
    const label = item.match(/<span class="profile-label profile-([a-z]+)">([^<]*)<\/span>/);
    assert.ok(label, `Expected a profile label in ${item}`);
    const colour = item.match(/<span class="profile-colour">([^<]*)<\/span>/)?.[1];
    return { name: label[2], key: label[1], colour };
  });
}

/** The identity the edit control of the profile named carries. */
function identityOf(page: string, name: string) {
  const id = page.match(new RegExp(`href="${editPath}\\?profile=([0-9a-f-]+)" aria-label="Edit ${name}"`))?.[1];
  assert.ok(id, `Expected an Edit control for ${name}`);
  return id;
}

/** The palette key the add form or edit form has checked. */
function checkedColour(page: string) {
  const checked = [...page.matchAll(/<input type="radio" name="colour" value="([a-z]+)"( checked)?>/g)].filter(([, , on]) => on);
  assert.equal(checked.length, 1);
  return checked[0][1];
}

function nameField(page: string) {
  return page.match(/<input name="name" [^>]*value="([^"]*)"/)?.[1];
}

async function added(home: Household, name: string, colour: string) {
  const response = await home.add(name, colour);
  assert.equal(response.status, 303, `Adding ${name}`);
  assert.equal(response.headers.get("location"), profilesPath);
}

test("a request for the profiles page, or its edit form, and a post that adds or changes a profile, without an administrator session, is refused as calendar settings are and stores nothing", async (t) => {
  const home = await household(t);
  await added(home, "Teen", "sky");
  const teen = identityOf(await home.page(), "Teen");
  const refusedSettings = await home.post("/admin/calendar", { visibility: "hidden" });
  assert.equal(refusedSettings.status, 403);
  const refusal = await refusedSettings.text();

  for (const response of [
    await home.send(profilesPath),
    await home.send(`${editPath}?profile=${teen}`),
    await home.post(profilesPath, { name: "Parent", colour: "teal" }),
    await home.post(editPath, { profile: teen, name: "Child", colour: "rose" }),
  ]) {
    assert.equal(response.status, 403);
    assert.equal(await response.text(), refusal);
  }

  assert.deepEqual(listed(await home.page()), [{ name: "Teen", key: "sky", colour: "Sky" }]);
});

test("the household administration page links to the profiles page", async (t) => {
  const home = await household(t);
  const administration = await (await home.send("/admin", home.admin)).text();

  assert.match(administration, new RegExp(`<a href="${profilesPath}">Household profiles</a>`));
});

test("posting the add form with a name and a palette key stores a profile, and the next profiles page lists it last, with its name as text and its colour's name", async (t) => {
  const home = await household(t);
  assert.deepEqual(listed(await home.page()), []);

  await added(home, "Parent", "teal");
  await added(home, "Teen", "violet");

  assert.deepEqual(listed(await home.page()), [
    { name: "Parent", key: "teal", colour: "Teal" },
    { name: "Teen", key: "violet", colour: "Violet" },
  ]);
});

test("a name of only white space, a name of 25 characters and a palette key that is not one of the eight are each refused with what was typed kept and nothing stored", async (t) => {
  const home = await household(t);
  for (const [name, colour, message] of [
    ["   ", "sky", /Enter a name of 1 to 24 characters/],
    ["A".repeat(25), "sky", /Enter a name of 1 to 24 characters/],
    ["Grandparent", "orange", /Choose one of the eight colours/],
    ["Grandparent", "", /Choose one of the eight colours/],
  ] as const) {
    const response = await home.add(name, colour);
    assert.equal(response.status, 400, name);
    const page = await response.text();
    assert.match(page, message);
    assert.equal(nameField(page), name);
  }
  // A colour that is one of the eight is kept as it was chosen.
  const tooLong = await (await home.add("B".repeat(25), "moss")).text();
  assert.equal(checkedColour(tooLong), "moss");

  assert.deepEqual(listed(await home.page()), []);
});

test("a name of 24 characters is accepted, and a name with white space around it and inside it is stored trimmed with each run made one space", async (t) => {
  const home = await household(t);

  await added(home, "C".repeat(24), "sky");
  await added(home, "  Big \t  Sister  ", "teal");

  assert.deepEqual(listed(await home.page()).map(({ name }) => name), ["C".repeat(24), "Big Sister"]);
});

test("a name that differs from an existing profile's only by case is refused with what was typed kept, and nothing is stored", async (t) => {
  const home = await household(t);
  await added(home, "Teen", "sky");

  const response = await home.add("tEEN", "rose");

  assert.equal(response.status, 400);
  const page = await response.text();
  assert.match(page, /Another profile is already named Teen/);
  assert.equal(nameField(page), "tEEN");
  assert.equal(checkedColour(page), "rose");
  assert.deepEqual(listed(await home.page()).map(({ name }) => name), ["Teen"]);
});

test("two profiles can be stored with the same palette key", async (t) => {
  const home = await household(t);

  await added(home, "Parent", "clay");
  await added(home, "Teen", "clay");

  assert.deepEqual(listed(await home.page()).map(({ key }) => key), ["clay", "clay"]);
});

test("the add form preselects the first palette key no profile uses, and the first key when every key is used", async (t) => {
  const home = await household(t);
  assert.equal(checkedColour(await home.page()), "sky");

  await added(home, "One", "sky");
  await added(home, "Two", "violet");
  assert.equal(checkedColour(await home.page()), "teal");

  for (const [index, key] of paletteKeys.entries()) await added(home, `Key ${index}`, key);
  assert.equal(checkedColour(await home.page()), "sky");
});

test("with twelve profiles stored, a post that adds a thirteenth is refused with a message that says the household has the largest number of profiles, and the page offers no add form", async (t) => {
  const home = await household(t);
  for (let index = 1; index <= 12; index += 1) await added(home, `Profile ${index}`, paletteKeys[index % 8]);
  const page = await home.page();
  assert.doesNotMatch(page, new RegExp(`<form method="post" action="${profilesPath}"`));
  assert.match(page, /The household has the largest number of profiles, 12/);

  const response = await home.add("Thirteen", "sky");

  assert.equal(response.status, 400);
  assert.match(await response.text(), /The household has the largest number of profiles, 12/);
  assert.equal(listed(await home.page()).length, 12);
});

test("posting a changed name or colour for a profile changes it and keeps its identity and position, and renaming a profile to its own name in another case is accepted", async (t) => {
  const home = await household(t);
  await added(home, "Parent", "sky");
  await added(home, "Teen", "teal");
  await added(home, "Child", "rose");
  const teen = identityOf(await home.page(), "Teen");

  const form = await home.send(`${editPath}?profile=${teen}`, home.admin);
  assert.equal(form.status, 200);
  const formPage = await form.text();
  assert.equal(nameField(formPage), "Teen");
  assert.equal(checkedColour(formPage), "teal");

  const renamed = await home.post(editPath, { profile: teen, name: "Older teen", colour: "indigo" }, home.admin);
  assert.equal(renamed.status, 303);
  assert.equal(renamed.headers.get("location"), profilesPath);
  let page = await home.page();
  assert.deepEqual(listed(page), [
    { name: "Parent", key: "sky", colour: "Sky" },
    { name: "Older teen", key: "indigo", colour: "Indigo" },
    { name: "Child", key: "rose", colour: "Rose" },
  ]);
  assert.equal(identityOf(page, "Older teen"), teen);

  assert.equal((await home.post(editPath, { profile: teen, name: "OLDER TEEN", colour: "indigo" }, home.admin)).status, 303);
  page = await home.page();
  assert.deepEqual(listed(page).map(({ name }) => name), ["Parent", "OLDER TEEN", "Child"]);
  assert.equal(identityOf(page, "OLDER TEEN"), teen);
});

test("a change that is refused keeps what was typed on the edit form and stores nothing", async (t) => {
  const home = await household(t);
  await added(home, "Parent", "sky");
  await added(home, "Teen", "teal");
  const teen = identityOf(await home.page(), "Teen");

  for (const [fields, message] of [
    [{ name: "parent", colour: "moss" }, /Another profile is already named Parent/],
    [{ name: "", colour: "moss" }, /Enter a name of 1 to 24 characters/],
    [{ name: "Teenager", colour: "gold" }, /Choose one of the eight colours/],
  ] as const) {
    const response = await home.post(editPath, { profile: teen, ...fields }, home.admin);
    assert.equal(response.status, 400);
    const page = await response.text();
    assert.match(page, message);
    assert.equal(nameField(page), fields.name);
    assert.match(page, new RegExp(`name="profile" value="${teen}"`));
  }

  assert.deepEqual(listed(await home.page()).map(({ name, key }) => [name, key]), [["Parent", "sky"], ["Teen", "teal"]]);
});

test("a post that changes a profile whose identity the household does not have is answered as missing and stores nothing, and so is a request for its edit form", async (t) => {
  const home = await household(t);
  await added(home, "Teen", "sky");
  const unknown = "00000000-0000-4000-8000-000000000000";

  for (const response of [
    await home.post(editPath, { profile: unknown, name: "Someone", colour: "teal" }, home.admin),
    await home.post(editPath, { name: "Someone", colour: "teal" }, home.admin),
    await home.send(`${editPath}?profile=${unknown}`, home.admin),
    await home.send(editPath, home.admin),
  ]) {
    assert.equal(response.status, 404);
    assert.match(await response.text(), /That profile is no longer in the household/);
  }

  assert.deepEqual(listed(await home.page()), [{ name: "Teen", key: "sky", colour: "Sky" }]);
});

test("profiles are listed unchanged, in the same order, after the server restarts", async (t) => {
  const home = await household(t);
  await added(home, "Parent", "slate");
  await added(home, "Teen", "moss");
  await added(home, "Child", "slate");
  const before = await home.page();

  home.restart();
  const admin = await home.signIn();

  const after = await (await home.send(profilesPath, admin)).text();
  assert.deepEqual(listed(after), listed(before));
  assert.deepEqual(listed(after).map(({ name }) => name), ["Parent", "Teen", "Child"]);
  for (const name of ["Parent", "Teen", "Child"]) assert.equal(identityOf(after, name), identityOf(before, name));
});

test("each palette option's control and each profile's Edit control has an accessible name that tells it apart from its siblings", async (t) => {
  const home = await household(t);
  await added(home, "Parent", "sky");
  await added(home, "Teen", "sky");
  const page = await home.page();

  const options = [...page.matchAll(/<label class="palette-option"><input type="radio" name="colour" value="([a-z]+)"(?: checked)?><span class="profile-swatch profile-[a-z]+" aria-hidden="true"><\/span>([^<]+)<\/label>/g)]
    .map(([, key, name]) => [key, name]);
  assert.deepEqual(options, paletteKeys.map((key, index) => [key, colourNames[index]]));
  const edits = [...page.matchAll(/<a href="[^"]+" aria-label="([^"]+)">Edit<\/a>/g)].map(([, name]) => name);
  assert.deepEqual(edits, ["Edit Parent", "Edit Teen"]);

  const form = await (await home.send(`${editPath}?profile=${identityOf(page, "Teen")}`, home.admin)).text();
  const editOptions = [...form.matchAll(/<label class="palette-option"><input type="radio" name="colour" value="([a-z]+)"(?: checked)?><span[^>]*><\/span>([^<]+)<\/label>/g)]
    .map(([, , name]) => name);
  assert.deepEqual(editOptions, colourNames);
  assert.match(form, /<button type="submit">Save Teen<\/button>/);
});

test("a name the administrator typed is shown as text and never as markup", async (t) => {
  const home = await household(t);

  await added(home, "<b>Ann & Bo</b>", "sky");

  const page = await home.page();
  assert.match(page, /&lt;b&gt;Ann &amp; Bo&lt;\/b&gt;/);
  assert.doesNotMatch(page, /<b>Ann/);
});

test("a database at the schema version before household profiles is brought forward at start, reads as a household with no profiles, and a profile can be added to it", async (t) => {
  const directory = privateDataDirectory(t);
  writeDatabase(directory, recordedDatabase("schema-version-7"));
  const opened = openedOn(t, directory);
  const admin = await opened.signIn();

  const page = await (await opened.send(profilesPath, admin)).text();
  assert.deepEqual(listed(page), []);
  assert.equal(checkedColour(page), "sky");
  const response = await opened.post(profilesPath, { name: "Teen", colour: "rose" }, admin);
  assert.equal(response.status, 303);
  assert.deepEqual(listed(await (await opened.send(profilesPath, admin)).text()), [{ name: "Teen", key: "rose", colour: "Rose" }]);
});

test("the profiles page and its edit form have no style attribute and no inline style, link the shared stylesheet, and are served under the policy every other administration page has", async (t) => {
  const home = await household(t);
  await added(home, "Teen", "sky");
  const administration = await home.send("/admin", home.admin);
  const policy = administration.headers.get("content-security-policy");
  assert.ok(policy);

  for (const response of [
    await home.send(profilesPath, home.admin),
    await home.send(`${editPath}?profile=${identityOf(await home.page(), "Teen")}`, home.admin),
    await home.add("", "sky"),
  ]) {
    assert.equal(response.headers.get("content-security-policy"), policy);
    const page = await response.text();
    assert.doesNotMatch(page, /\sstyle=/i);
    assert.doesNotMatch(page, /<style/i);
    assert.match(page, /<link rel="stylesheet" href="\/styles\.css">/);
    assert.match(page, /<body class="sheet">/);
  }
});

test("the household administration page with no profiles stored is the page it was, apart from the link to the profiles page, and storing a profile does not change it", async (t) => {
  const home = await household(t);
  const link = `\n    <p><a href="${profilesPath}">Household profiles</a></p>`;
  const before = await (await home.send("/admin", home.admin)).text();
  assert.equal(before.split(link).length, 2);

  await added(home, "Teen", "sky");

  assert.equal(await (await home.send("/admin", home.admin)).text(), before);
});
