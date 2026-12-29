// What the install check says when a flow fails on the wall display (test/install-check.ts). It is in the packaged
// client's group, which has the time for it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { startAdministrationServer } from "../../../src/server.ts";
import { failureReason, InstallCheckFailure, installCheckFlows, runInstallCheck, wallPageDescribed } from "../../install-check.ts";
import { launchTrustedFirefox, testCertificates } from "../support.ts";

/** A running installation that is not claimed yet. */
async function installation(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-install-check-failure-"));
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  const server = await startAdministrationServer({ directory: join(directory, "data"), host, port: 0, ...certificates });
  t.after(async () => {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { origin: server.origin, caPath: certificates.caPath, setupCode: server.setupCode ?? assert.fail("no setup code") };
}

/** A page in a Firefox of its own that trusts the installation. */
async function displayPage(t: TestContext, caPath: string) {
  const profile = mkdtempSync(join(tmpdir(), "openskyframe-described-"));
  const display = await launchTrustedFirefox(profile, caPath);
  t.after(async () => {
    await display.close();
    rmSync(profile, { recursive: true, force: true });
  });
  return display.newPage();
}

test("a flow that fails on the wall display says what its page shows, without repeating the page's words", { timeout: 120_000 }, async (t) => {
  const { origin, caPath, setupCode } = await installation(t);
  const restart = installCheckFlows[4];
  await assert.rejects(
    runInstallCheck({
      address: origin, certificateAuthority: caPath, report: () => undefined,
      adapter: {
        setupCode: async () => setupCode,
        async restart() { throw new Error("it does not restart"); },
        stop: async () => assert.fail("the check goes no further"),
        start: async () => assert.fail("the check goes no further"),
      },
    }),
    (error) => {
      assert.ok(error instanceof InstallCheckFailure);
      assert.equal(error.step, restart);
      assert.match(error.message, /: it does not restart The wall display's page is \/wall\/calendar\?month\S*: a live calendar view, its content shown \(complete, visible\)\. Locks taken: none\. Locks waited for: none\.$/);
      assert.doesNotMatch(error.message, /Install check appointment/);
      return true;
    },
  );
});

test("a wall page's description names the lock it waits for and says that another page has it, and a page that does not answer is given up", { timeout: 60_000 }, async (t) => {
  const { origin, caPath } = await installation(t);
  const holder = await displayPage(t, caPath);
  const waiting = await holder.context().newPage();
  await holder.goto(origin + "/wall");
  await waiting.goto(origin + "/wall");
  await holder.evaluate(() => new Promise<void>((taken) => {
    void navigator.locks.request("a test's lock", () => { taken(); return new Promise(() => {}); });
  }));
  await waiting.evaluate(() => { void navigator.locks.request("a test's lock", () => {}); });

  assert.match(await wallPageDescribed(waiting),
    /^The wall display's page is \/wall: a page without a calendar, its content shown \(complete, visible\)\. Locks taken: a test's lock by another page \(\w{8}\)\. Locks waited for: a test's lock by this page\.$/);
  assert.match(await wallPageDescribed(holder), /Locks taken: a test's lock by this page\. Locks waited for: a test's lock by another page \(\w{8}\)\.$/);

  await waiting.evaluate(() => { setTimeout(() => { const until = Date.now() + 8_000; while (Date.now() < until); }, 0); });
  assert.equal(await wallPageDescribed(waiting), "What the wall display's page shows could not be read: it did not answer within 5 seconds.");
});

test("the reason of a wait that ran out names what it waited for, without the colours Playwright writes it in", { timeout: 60_000 }, async (t) => {
  const { origin, caPath } = await installation(t);
  const page = await displayPage(t, caPath);
  await page.goto(origin + "/wall");
  const failed = await page.getByText("Nothing says this").waitFor({ timeout: 100 }).then(() => assert.fail("it is not there"), (error: unknown) => error);
  assert.ok(failed instanceof Error);
  const reason = "locator.waitFor: Timeout 100ms exceeded. (waiting for getByText('Nothing says this') to be visible)";
  assert.equal(failureReason(failed), reason);

  // Playwright leaves the colours out in some environments, CI among them, so they are put in here as it writes them.
  const [first, title, ...log] = stripVTControlCharacters(failed.message).trimEnd().split("\n");
  assert.equal(title, "Call log:");
  assert.equal(failureReason(new Error(`${first}\n${title}\n\u001b[2m${log.join("\n")}\u001b[22m\n`)), reason);
});
