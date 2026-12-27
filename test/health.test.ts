import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { applicationVersion } from "../src/application-version.ts";
import { householdMigrations } from "../src/household-migrations.ts";
import { databaseFile, privateDataDirectory, recordedPasswordCost } from "./recorded-household.ts";
import { origin } from "./series-fixture.ts";

const manifest: { version: string } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

function open(t: TestContext, options: Partial<Parameters<typeof openAdministration>[0]> = {}) {
  const directory = options.directory ?? privateDataDirectory(t);
  const app = openAdministration({ directory, origin, passwordCost: recordedPasswordCost, ...options });
  t.after(() => app.close());
  const send = (path: string, cookie = "") => app.handle(new Request(origin + path, { headers: { Cookie: cookie } }));
  const post = (path: string, fields: Record<string, string>, cookie = "") => app.handle(new Request(origin + path, {
    method: "POST", headers: { Origin: origin, Cookie: cookie }, body: new URLSearchParams(fields),
  }));
  return { app, directory, send, post };
}

test("the source directory is a development build: its health reply reports the package manifest's version with -dev appended", async (t) => {
  const { send } = open(t);

  assert.equal(manifest.version, "0.1.0");
  assert.equal(applicationVersion, "0.1.0-dev");
  assert.equal((await (await send("/health")).json()).version, "0.1.0-dev");
});

test("a health request without a session, before the household is claimed, is answered working with the application version, the schema version, writes accepted and backups not set up, never to be cached", async (t) => {
  const { app, send } = open(t);
  assert.ok(app.setupCode, "Expected a household that is not claimed yet");

  const response = await send("/health");

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
  assert.deepEqual(await response.json(), {
    status: "working", version: applicationVersion, schemaVersion: householdMigrations.length, writes: "accepted", backups: "not-set-up",
  });
});

test("the health reply carries the build identity when the deployment supplied one", async (t) => {
  const { send } = open(t, { buildIdentity: "4e10589c0ffee" });

  assert.equal((await (await send("/health")).json()).buildIdentity, "4e10589c0ffee");
});

test("the health reply of a household with marker strings in its event titles, notes, locations and password contains none of them, and no path", async (t) => {
  const markers = { title: "MARKER-TITLE-7f3a", notes: "MARKER-NOTES-91bc", location: "MARKER-LOCATION-5d2e", password: "MARKER-PASSWORD-c44d-long-enough" };
  const { app, directory, send, post } = open(t);
  await post("/setup", { setupCode: app.setupCode ?? "", password: markers.password, timezone: "America/Chicago" });
  const admin = (await post("/sign-in", { password: markers.password })).headers.get("set-cookie")?.split(";")[0];
  const wall = (await post("/wall/connect", { serverUrl: origin })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);
  assert.ok(wall);
  const code = (await (await send("/wall", wall)).text()).match(/<code>([A-F0-9-]+)<\/code>/)?.[1];
  assert.ok(code);
  assert.equal((await post("/admin/displays", { code }, admin)).status, 303);
  assert.equal((await post("/admin/calendar", { visibility: "public", wallEditing: "on" }, admin)).status, 303);
  assert.equal((await post("/wall/events", {
    requestId: "0ab4a840-193a-4a96-b24a-6b861207cd20", kind: "all-day", date: "2027-05-14", month: "2027-05",
    title: markers.title, notes: markers.notes, location: markers.location,
  }, wall)).status, 303);
  // The household holds the markers: the month view shows the title.
  assert.match(await (await send("/wall/calendar?month=2027-05", wall)).text(), new RegExp(markers.title));

  const response = await send("/health");
  const reply = await response.text();

  assert.equal(response.status, 200);
  for (const marker of Object.values(markers)) assert.ok(!reply.includes(marker), marker);
  assert.ok(!reply.includes(directory));
  assert.doesNotMatch(reply, /[/\\]/);
  assert.deepEqual(Object.keys(JSON.parse(reply)).sort(), ["backups", "schemaVersion", "status", "version", "writes"]);
});

test("when the household database cannot be read, the health request is answered failing with a failing response status", async (t) => {
  const { directory, send } = open(t);
  writeFileSync(databaseFile(directory), Buffer.alloc(8192, 7));

  const response = await send("/health");

  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const reply = await response.json();
  assert.equal(reply.status, "failing");
  assert.equal(reply.version, applicationVersion);
  assert.ok(!JSON.stringify(reply).includes(directory));
});

test("the administration page shows the running version to a signed-in administrator, and to nobody else", async (t) => {
  const { app, send, post } = open(t);
  const password = "window garden night lamp";
  await post("/setup", { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" });
  const shown = `OpenSkyframe version: <strong>${applicationVersion}</strong>`;
  assert.ok(!(await (await send("/sign-in")).text()).includes(applicationVersion));
  const admin = (await post("/sign-in", { password })).headers.get("set-cookie")?.split(";")[0];
  assert.ok(admin);

  const page = await (await send("/admin", admin)).text();

  assert.ok(page.includes(shown), page);
});

test("a second application opened on a data directory that a running one holds is refused, and may open it once the first has stopped", (t) => {
  const directory = privateDataDirectory(t);
  const app = openAdministration({ directory, origin });

  assert.throws(() => openAdministration({ directory, origin }), { message: "A server is already using this data directory." });

  app.close();
  openAdministration({ directory, origin }).close();
});

test("the README's tunnel for a hosted preview refuses /health, however the address is written, before it passes the hostname to the server, and lets the pages through", async (t) => {
  const { send } = open(t);
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const preview = /^## Deploy a hosted preview with Coolify\n([\s\S]*?)^## /m.exec(readme)?.[1] ?? "";
  // The setup's numbered routes, in the order they are added: the tunnel uses the first one that matches a request.
  const routes = [...preview.matchAll(/^\d+\. \*\*(.*)$/gm)].map(([route]) => route);

  assert.equal(routes.length, 2, "Expected the route that refuses /health and the route to the server");
  const [refusing, toServer] = routes;
  const path = /\*\*Path\*\* `([^`]+)`/.exec(refusing!)?.[1];
  assert.ok(path, "Expected the first route to give its path");
  assert.match(refusing!, /\*\*Service Type\*\* `HTTP_STATUS`.*`404`/);
  assert.match(toServer!, /`https:\/\/openskyframe:8443`/);
  assert.doesNotMatch(toServer!, /\*\*Path\*\*/);
  // cloudflared looks for the path's regular expression in the request's decoded path, which it does not normalize.
  const refused = (address: string) => new RegExp(path).test(decodeURIComponent(address.replace(/\?.*$/, "")));
  for (const address of ["/health", "/health?x", "/./health", "/wall/../health", "/wall/%2e%2e/health", "/wall/..\\health"]) {
    assert.equal(typeof (await (await send(address)).json()).version, "string", `Expected the server to answer ${address} with its health reply`);
    assert.ok(refused(address), `Expected the tunnel to refuse ${address}`);
  }
  for (const address of ["/", "/wall", "/wall/calendar", "/styles.css", "/setup", "/sign-in"]) {
    assert.ok(!refused(address), `Expected the tunnel to pass ${address} to the server`);
  }
});
