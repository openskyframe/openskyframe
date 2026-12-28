import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { applicationVersion } from "../../src/application-version.ts";
import { startAdministrationServer } from "../../src/server.ts";
import {
  certificateVerificationInForce, InstallCheckFailure, installationAnswersHealthCheck, installCheckFlows, runInstallCheck,
  wallPageDescribed,
  type InstallationAdapter,
} from "../install-check.ts";
import { launchTrustedFirefox, testCertificates } from "./support.ts";

/**
 * An installation the check did not start: a server in this process, which the check reaches only by its address,
 * its certificate authority file and the process adapter, which restarts, stops and starts it.
 */
async function processInstallation(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-install-check-browser-"));
  const host = process.env.OPENSKYFRAME_TEST_LAN_HOST ?? "127.0.0.1";
  const certificates = testCertificates(directory, host);
  const configuration = { directory: join(directory, "data"), host, port: 0, ...certificates };
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined = await startAdministrationServer(configuration);
  const { origin } = server;
  const port = Number(new URL(origin).port);
  const setupCode = server.setupCode;
  assert.ok(setupCode);
  t.after(async () => {
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const adapter: InstallationAdapter = {
    setupCode: async () => setupCode,
    async restart() {
      await adapter.stop();
      await adapter.start();
    },
    async stop() {
      await server?.close();
      server = undefined;
    },
    async start() {
      server = await startAdministrationServer({ ...configuration, port });
    },
  };
  return { origin, caPath: certificates.caPath, adapter };
}

test("the install check passes against a running installation, reporting its health and version before the flows and each flow as it passes", { timeout: 300_000 }, async (t) => {
  const { origin, caPath, adapter } = await processInstallation(t);
  const reported: string[] = [];
  const health = await runInstallCheck({ address: origin, certificateAuthority: caPath, adapter, report: (line) => reported.push(line) });
  assert.equal(health.version, applicationVersion);
  assert.deepEqual(reported, [
    `The installation answers its health check: version ${applicationVersion}, build not reported.`,
    `Passed: ${certificateVerificationInForce}.`,
    ...installCheckFlows.map((flow) => `Passed: ${flow}.`),
  ]);
});

test("the install check fails naming the flow that failed: claiming the first administrator with a wrong setup code", { timeout: 120_000 }, async (t) => {
  const { origin, caPath, adapter } = await processInstallation(t);
  const reported: string[] = [];
  await assert.rejects(
    runInstallCheck({
      address: origin, certificateAuthority: caPath, adapter: { ...adapter, setupCode: async () => "not-the-setup-code" },
      report: (line) => reported.push(line),
    }),
    (error) => error instanceof InstallCheckFailure && error.step === installCheckFlows[0]
      && error.message.startsWith(`The install check failed at "${installCheckFlows[0]}": `),
  );
  assert.equal(reported.length, 2);
  assert.match(reported[0], new RegExp(`^${installationAnswersHealthCheck.replace(/^t/, "T")}`));
});

test("a flow that fails on the wall display says what its page shows, without repeating the page's words", { timeout: 120_000 }, async (t) => {
  const { origin, caPath, adapter } = await processInstallation(t);
  const restart = installCheckFlows[4];
  await assert.rejects(
    runInstallCheck({
      address: origin, certificateAuthority: caPath, report: () => undefined,
      adapter: { ...adapter, async restart() { throw new Error("it does not restart"); } },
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
  const { origin, caPath } = await processInstallation(t);
  const profile = mkdtempSync(join(tmpdir(), "openskyframe-described-"));
  const display = await launchTrustedFirefox(profile, caPath);
  t.after(async () => {
    await display.close();
    rmSync(profile, { recursive: true, force: true });
  });
  const [holder, waiting] = [await display.newPage(), await display.newPage()];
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
