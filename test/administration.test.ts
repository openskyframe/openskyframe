import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";

const origin = "https://192.168.50.20:8443";
const password = "window garden night lamp";

function form(path: string, fields: Record<string, string>, formOrigin = origin) {
  return new Request(origin + path, {
    method: "POST",
    headers: { Origin: formOrigin },
    body: new URLSearchParams(fields),
  });
}

function householdFixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-"));
  let app = openAdministration({ directory, origin });
  t.after(() => {
    app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    get app() { return app; },
    restart() {
      app.close();
      app = openAdministration({ directory, origin });
      return app;
    },
  };
}

test("the first-run form asks for the installer code without revealing it", async (t) => {
  const { app } = householdFixture(t);
  const response = await app.handle(new Request(origin + "/setup"));
  const page = await response.text();

  assert.equal(response.status, 200);
  assert.match(page, /Claim this installation/);
  assert.match(page, /name="setupCode"/);
  assert.ok(app.setupCode);
  assert.ok(!page.includes(app.setupCode));
});

test("only the installer code can claim the installation once", async (t) => {
  const { app } = householdFixture(t);
  const fields = { password, timezone: "America/Chicago" };
  assert.equal((await app.handle(form("/setup", fields))).status, 400);
  assert.equal((await app.handle(form("/setup", { ...fields, setupCode: "wrong" }))).status, 400);

  const claim = form("/setup", { ...fields, setupCode: app.setupCode ?? "" });
  assert.equal((await app.handle(claim.clone())).headers.get("location"), "/sign-in");
  assert.equal((await app.handle(claim)).status, 409);
  assert.equal((await app.handle(new Request(origin + "/setup"))).headers.get("location"), "/sign-in");
});

test("the installer claim accepts same-origin browser forms only", async (t) => {
  const { app } = householdFixture(t);
  const fields = { setupCode: app.setupCode ?? "", password, timezone: "America/Chicago" };
  assert.equal((await app.handle(form("/setup", fields, "https://different.example"))).status, 403);
  const plain = new Request(origin + "/setup", {
    method: "POST", headers: { Origin: origin }, body: new URLSearchParams(fields).toString(),
  });
  assert.equal((await app.handle(plain)).status, 415);
  assert.equal((await app.handle(new Request(origin + "/setup"))).status, 200);
});

test("the administrator signs in with the saved password after the server restarts", async (t) => {
  const fixture = householdFixture(t);
  let { app } = fixture;
  const setupCode = app.setupCode ?? "";
  const claim = await app.handle(form("/setup", { setupCode, password, timezone: "America/Chicago" }));
  assert.equal(claim.status, 303);

  app = fixture.restart();
  assert.equal(app.setupCode, undefined);
  assert.equal((await app.handle(new Request(origin + "/admin"))).headers.get("location"), "/sign-in");
  assert.equal((await app.handle(form("/sign-in", { password: "a different long password" }))).status, 401);

  const signIn = await app.handle(form("/sign-in", { password }));
  assert.equal(signIn.headers.get("location"), "/admin");
  const sessionCookie = signIn.headers.get("set-cookie") ?? "";
  assert.match(sessionCookie, /\bSecure\b/);
  assert.match(sessionCookie, /\bHttpOnly\b/);
  const cookie = sessionCookie.split(";")[0];
  const workspace = () => app.handle(new Request(origin + "/admin", { headers: { cookie } }));
  assert.match(await (await workspace()).text(), /America\/Chicago/);

  const signOut = await app.handle(new Request(origin + "/sign-out", {
    method: "POST", headers: { Origin: origin, cookie },
  }));
  assert.equal(signOut.headers.get("location"), "/sign-in");
  assert.equal((await workspace()).headers.get("location"), "/sign-in");
});
