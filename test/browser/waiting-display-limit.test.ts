// A wall display that asks for a pairing code while as many as may already wait from its address, in Firefox: it stays on
// the refusal, sends nothing by itself, and gets a code by a press of the same button once a place is free.
import assert from "node:assert/strict";
import { test } from "node:test";
import { approveShownPairingCode, claimHousehold, takeEveryWaitingPlace, unclaimedHousehold } from "./support.ts";

test("a wall display refused a pairing code while too many wait sends no request by itself, and pressing Connect display once one of them is approved gives it a code", { timeout: 90_000 }, async (t) => {
  const { admin, wall, origin, setupCode, display } = await unclaimedHousehold(t);
  await claimHousehold(admin, origin, setupCode);
  await wall.goto(origin + "/wall");
  await takeEveryWaitingPlace(wall, origin);
  await wall.getByLabel("Server URL").fill(origin);
  await wall.getByRole("button", { name: "Connect display" }).click();

  const refusal = wall.getByRole("alert").filter({ hasText: "Too many wall displays are waiting to pair. Try again in a few minutes." });
  await refusal.waitFor();
  await wall.waitForLoadState("load");
  await wall.getByRole("heading", { name: "Connect this wall display" }).waitFor();
  assert.equal(await wall.locator("output").count(), 0);
  assert.deepEqual(await display.cookies(), []);

  // A page that waits for approval asks every 3 seconds: this one is watched for more than two of those.
  const requests: string[] = [];
  display.on("request", (request) => requests.push(`${request.method()} ${request.url()}`));
  await wall.waitForTimeout(7_000);
  assert.deepEqual(requests, []);
  assert.ok(await refusal.isVisible());

  await admin.goto(origin + "/admin");
  await admin.getByRole("button", { name: /^Approve the wall display showing / }).first().click();
  await admin.getByRole("status").filter({ hasText: "Wall display 1 approved." }).waitFor();
  // The button alone: the address the person entered is still there.
  await wall.getByRole("button", { name: "Connect display" }).click();
  await approveShownPairingCode(admin, wall);
});
