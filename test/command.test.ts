// The command-line entry point, run as a function with its arguments and the settings the server reads, against a
// server on a listener of this machine whose certificate comes from a private authority that nothing here trusts.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { runCommand } from "../src/command.ts";
import { householdMigrations } from "../src/household-migrations.ts";
import { startAdministrationServer } from "../src/server.ts";
import { databaseFile } from "./recorded-household.ts";
import { testCertificates } from "./test-certificates.ts";

const manifest: { version: string } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const host = "127.0.0.1";
const scratch = mkdtempSync(join(tmpdir(), "openskyframe-command-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function certificatesIn(name: string) {
  const directory = join(scratch, name);
  mkdirSync(directory);
  return testCertificates(directory, host);
}
// The certificate the server is configured with, and one from another authority that it is not.
const certificates = certificatesIn("configured");

let dataDirectories = 0;

/** A port of this machine that nothing listens on. */
async function freePort() {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, host, resolve));
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  await new Promise((resolve) => listener.close(resolve));
  return address.port;
}

async function runningServer(t: TestContext, { origin, port = 0 }: { origin?: string; port?: number } = {}) {
  const directory = join(scratch, `data-${++dataDirectories}`);
  const server = await startAdministrationServer({ directory, host, port, origin, ...certificates });
  t.after(() => server.close());
  return { directory, port: Number(new URL(server.origin).port) };
}

/** The settings the server was started with, as the command reads them from its environment. */
function settings(port: number, others: Record<string, string> = {}) {
  return { OPENSKYFRAME_HOST: host, OPENSKYFRAME_PORT: String(port), OPENSKYFRAME_TLS_CERT: certificates.certPath, ...others };
}

function health(port: number, args: string[] = [], others: Record<string, string> = {}) {
  return runCommand(["health", ...args], { environment: settings(port, others) });
}

test("the health command exits zero against a running server whose certificate comes from a private authority, with no trust configuration", async (t) => {
  const { port } = await runningServer(t);

  const result = await health(port);

  assert.deepEqual(result, { status: 0, output: `OpenSkyframe ${manifest.version} is working, at schema version ${householdMigrations.length}.` });
});

test("the health command exits non-zero with a one-line reason when no server answers within its limit", async () => {
  const port = await freePort();
  const began = Date.now();

  const result = await health(port, ["--wait", "0.4"]);

  assert.equal(result.status, 1);
  assert.equal(result.output, "No OpenSkyframe server answered the health request within 0.4 seconds.");
  assert.ok(Date.now() - began >= 400, "Expected the command to wait for its limit");
});

test("the health command waits for a server that starts within its limit", async (t) => {
  const port = await freePort();
  const asked = health(port, ["--wait", "20"]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await runningServer(t, { port });

  assert.equal((await asked).status, 0);
});

test("the health command given an expected version exits zero when the running server reports it and non-zero when it reports another", async (t) => {
  const { port } = await runningServer(t);

  assert.equal((await health(port, ["--expect-version", manifest.version])).status, 0);
  const other = await health(port, ["--expect-version", "9.9.9"]);

  assert.equal(other.status, 1);
  assert.equal(other.output, `The server reports version ${manifest.version}, and version 9.9.9 was expected.`);
});

test("the health command given an expected schema version exits zero when the running server reports it and non-zero when it reports another", async (t) => {
  const { port } = await runningServer(t);
  const current = householdMigrations.length;

  assert.equal((await health(port, ["--expect-schema-version", String(current)])).status, 0);
  const other = await health(port, ["--expect-schema-version", String(current + 1)]);

  assert.equal(other.status, 1);
  assert.equal(other.output, `The server reports schema version ${current}, and schema version ${current + 1} was expected.`);
});

test("the health command sends the configured host name to the listener", async (t) => {
  const port = await freePort();
  const origin = `https://skyframe.home.example:${port}`;
  await runningServer(t, { origin, port });

  assert.equal((await health(port, [], { OPENSKYFRAME_ORIGIN: origin })).status, 0);
  // Without the host name the server refuses the request, as it refuses a browser's.
  assert.equal((await health(port)).status, 1);
});

test("the health command asks a server that listens on every address at this machine's own", async (t) => {
  const { port } = await runningServer(t);
  const origin = `https://${host}:${port}`;

  assert.equal((await health(port, [], { OPENSKYFRAME_HOST: "0.0.0.0", OPENSKYFRAME_ORIGIN: origin })).status, 0);
});

test("the health command accepts no certificate but the configured one", async (t) => {
  const { port } = await runningServer(t);
  const another = certificatesIn("another");

  const result = await health(port, [], { OPENSKYFRAME_TLS_CERT: another.certPath });

  assert.equal(result.status, 1);
  assert.equal(result.output, "The server that answered presents a certificate that is not the configured one.");
});

test("the health command exits non-zero against a server whose health is failing", async (t) => {
  const { port, directory } = await runningServer(t);
  writeFileSync(databaseFile(directory), Buffer.alloc(8192, 7));

  const result = await health(port);

  assert.equal(result.status, 1);
  assert.equal(result.output, `OpenSkyframe ${manifest.version} is failing: it cannot read the household database.`);
});

test("a command that is not known, and a health command with an argument it does not take, exit non-zero and say how the command is used", async () => {
  for (const args of [[], ["restart"], ["health", "--wait"], ["health", "--wait", "soon"], ["health", "--expect-schema-version", "two"], ["health", "--quietly"]]) {
    const result = await runCommand(args, { environment: settings(8443) });

    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.output, /^Usage: /, args.join(" "));
    assert.ok(!result.output.includes("\n"), args.join(" "));
  }
});

test("the health command exits non-zero when no certificate is configured", async () => {
  const result = await runCommand(["health"], { environment: { OPENSKYFRAME_PORT: "8443" } });

  assert.deepEqual(result, { status: 1, output: "Set OPENSKYFRAME_TLS_CERT to the certificate the server is configured with." });
});
