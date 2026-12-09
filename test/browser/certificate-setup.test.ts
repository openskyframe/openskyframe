import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { BrowserContext } from "playwright-core";
import { runCommand } from "../../src/command.ts";
import { startAdministrationServer } from "../../src/server.ts";
import { launchTrustedFirefox } from "./support.ts";

test("a browser that trusts the certificate authority the setup command issued opens the setup page of a server started with its server certificate, without a certificate error", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-browser-"));
  const environment = {
    PATH: process.env.PATH,
    OPENSKYFRAME_DATA_DIR: join(directory, "data"),
    OPENSKYFRAME_TLS_CERT: join(directory, "tls", "server.pem"),
    OPENSKYFRAME_TLS_KEY: join(directory, "tls", "server.key"),
    OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR: join(directory, "certificate-authority"),
  };
  let server: Awaited<ReturnType<typeof startAdministrationServer>> | undefined;
  let browser: BrowserContext | undefined;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const setUp = await runCommand(["set-up-certificates", "127.0.0.1"], { environment });
  assert.equal(setUp.status, 0, setUp.output);

  server = await startAdministrationServer({
    directory: environment.OPENSKYFRAME_DATA_DIR, host: "127.0.0.1", port: 0,
    certPath: environment.OPENSKYFRAME_TLS_CERT, keyPath: environment.OPENSKYFRAME_TLS_KEY,
  });
  // The certificate authority file the setup command named, as an installer copies it to the device.
  browser = await launchTrustedFirefox(join(directory, "firefox"), join(dirname(environment.OPENSKYFRAME_TLS_CERT), "ca.pem"));
  const page = await browser.newPage();
  const response = await page.goto(server.origin);

  assert.equal(response?.status(), 200);
  assert.equal(new URL(page.url()).pathname, "/setup");
  const security = await response?.securityDetails();
  assert.equal(security?.subjectName, "OpenSkyframe LAN server");
  await page.getByRole("heading", { name: "Claim this installation" }).waitFor();
});
