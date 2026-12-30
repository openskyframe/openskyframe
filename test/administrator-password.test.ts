// Storing a new administrator password with no server running (#520), as a command does it: with the household store
// opened on a data directory whose server is stopped. What the next server then takes at its sign-in page is told by
// requests to the app's handler. The password is hashed at a small cost.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { openAdministration } from "../src/administration.ts";
import { newAdministratorPassword } from "../src/administrator-password.ts";
import { openHouseholdStore } from "../src/household-store.ts";
import { privateDataDirectory, withDatabase } from "./recorded-household.ts";
import { origin, password } from "./series-fixture.ts";

const passwordCost = 1024;
const newPassword = "orchard ladder copper rain";

/** Runs one task on the household store of a data directory that no server holds. */
async function withStore<Result>(directory: string, task: (store: ReturnType<typeof openHouseholdStore>) => Result | Promise<Result>) {
  const store = openHouseholdStore(directory);
  try {
    return await task(store);
  } finally {
    store.close();
  }
}

/** Starts a server on a data directory, posts to it, and stops it. Gives the status and the address of each reply. */
async function askServer(directory: string, posts: (setupCode: string) => [path: string, fields: Record<string, string>][]) {
  const app = openAdministration({ directory, origin, passwordCost });
  try {
    const replies = [];
    for (const [path, fields] of posts(app.setupCode ?? "")) {
      const reply = await app.handle(new Request(origin + path, { method: "POST", headers: { Origin: origin }, body: new URLSearchParams(fields) }));
      replies.push([reply.status, reply.headers.get("location")]);
    }
    return replies;
  } finally {
    app.close();
  }
}

/** A data directory with a claimed household, whose server is stopped. */
async function claimedDirectory(t: TestContext) {
  const directory = privateDataDirectory(t);
  assert.deepEqual(await askServer(directory, (setupCode) => [["/setup", { setupCode, password, timezone: "America/Chicago" }]]), [[303, "/sign-in"]]);
  return directory;
}

const householdRow = (directory: string) => {
  let row: Record<string, unknown> | undefined;
  withDatabase(directory, (database) => { row = database.prepare("SELECT * FROM household").get(); });
  return row && { ...row };
};

test("a new administrator password stored with the server stopped is the one the next server signs in with, and the old one is refused as wrong", async (t) => {
  const directory = await claimedDirectory(t);
  const before = householdRow(directory);

  const stored = await withStore(directory, async (store) => store.changeAdministratorPassword(await newAdministratorPassword(newPassword, passwordCost)));

  assert.equal(stored, true);
  assert.deepEqual(await askServer(directory, () => [["/sign-in", { password: newPassword }], ["/sign-in", { password }]]), [[303, "/admin"], [401, null]]);
  const after = householdRow(directory);
  assert.notEqual(after?.administrator_hash, before?.administrator_hash);
  assert.notEqual(after?.administrator_salt, before?.administrator_salt);
  assert.deepEqual({ ...after, administrator_hash: "", administrator_salt: "" }, { ...before, administrator_hash: "", administrator_salt: "" }, "the rest of the record");
});

test("the same password stored twice has a new salt and another hash each time, and neither holds the password", async () => {
  const [first, second] = [await newAdministratorPassword(newPassword, passwordCost), await newAdministratorPassword(newPassword, passwordCost)];

  for (const { passwordHash, salt } of [first, second]) {
    assert.match(passwordHash, /^[0-9a-f]{128}$/);
    assert.match(salt, /^[0-9a-f]{32}$/);
  }
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.passwordHash, second.passwordHash);
});

test("in a data directory whose household is not claimed no password is stored, and it can still be claimed", async (t) => {
  const directory = privateDataDirectory(t);
  assert.deepEqual(await askServer(directory, () => []), []);

  const stored = await withStore(directory, async (store) => store.changeAdministratorPassword(await newAdministratorPassword(newPassword, passwordCost)));

  assert.equal(stored, false);
  assert.equal(householdRow(directory), undefined);
  assert.deepEqual(await askServer(directory, (setupCode) => [
    ["/setup", { setupCode, password, timezone: "America/Chicago" }], ["/sign-in", { password }],
  ]), [[303, "/sign-in"], [303, "/admin"]]);
});

test("without a cost given, a new password is hashed at the cost the server checks passwords at", async (t) => {
  const directory = await claimedDirectory(t);
  await withStore(directory, async (store) => store.changeAdministratorPassword(await newAdministratorPassword(newPassword)));

  const app = openAdministration({ directory, origin });
  try {
    const reply = await app.handle(new Request(origin + "/sign-in", { method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ password: newPassword }) }));
    assert.equal(reply.status, 303);
  } finally {
    app.close();
  }
});
