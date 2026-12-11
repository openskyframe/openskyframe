// The Compose path's certificate renewal script (packaging/compose/renew-certificate.sh), run as the administrator
// runs it, with a stand-in for Docker first on its PATH. The stand-in records every command the script gives Docker
// and answers each with the status it was told to: so a test asserts on what Compose was asked to do, in which order,
// and that the script stops at the first step that fails, saying which.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

/** The steps the stand-in can fail. */
type Step = "diagnostics" | "renew" | "restart" | "health";

const report = [
  "OpenSkyframe diagnostics report",
  "",
  "== Installation ==",
  "  Application version: 0.2.0",
  "  Build identity: 0123456789abcdef",
  "  Schema version: 9",
  "  Schema version supported: 9",
  "",
].join("\n");

// The stand-in for Docker.
const standInDocker = `
import { appendFileSync, readFileSync } from "node:fs";
const state = JSON.parse(readFileSync(process.env.STAND_IN_DOCKER_STATE, "utf8"));
const args = process.argv.slice(2);
appendFileSync(state.log, JSON.stringify(args) + "\\n");
const command = args.join(" ");
const step = command.startsWith("compose run --rm --no-deps -T openskyframe node src/command.ts diagnostics") ? "diagnostics"
  : command.startsWith("compose run --rm certificate-setup renew-certificate") ? "renew"
  : command === "compose restart openskyframe" ? "restart"
  : command.startsWith("compose exec -T openskyframe node src/command.ts health ") ? "health"
  : undefined;
if (!step) { process.stderr.write("The stand-in for Docker was given a command it does not know\\n"); process.exit(98); }
if (step === "diagnostics") process.stdout.write(state.report);
process.exit(state.failing.includes(step) ? 1 : 0);
`;

/** An installation directory with the renewal script and a .env, and a stand-in Docker. */
function installation(t: TestContext, { failing = [] as Step[], diagnostics = report, environmentFile = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-compose-renew-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const install = join(directory, "install");
  const bin = join(directory, "bin");
  mkdirSync(install);
  mkdirSync(bin);
  copyFileSync("packaging/compose/renew-certificate.sh", join(install, "renew-certificate.sh"));
  if (environmentFile) writeFileSync(join(install, ".env"), "OPENSKYFRAME_VERSION=0.2.0\nOPENSKYFRAME_ORIGIN=https://192.168.50.20:8443\n");
  writeFileSync(join(directory, "docker.mjs"), standInDocker);
  writeFileSync(join(bin, "docker"), `#!/bin/sh\nexec '${process.execPath}' '${join(directory, "docker.mjs")}' "$@"\n`);
  chmodSync(join(bin, "docker"), 0o755);
  const log = join(directory, "given.jsonl");
  writeFileSync(log, "");
  const state = join(directory, "state.json");
  writeFileSync(state, JSON.stringify({ failing, report: diagnostics, log }));
  return {
    /** Runs the renewal script, as the administrator runs it, from another directory. */
    async renew(...args: string[]) {
      return new Promise<{ status: number; stdout: string; stderr: string }>((resolve) => {
        execFile("sh", [join(install, "renew-certificate.sh"), ...args], {
          cwd: directory, timeout: 30_000,
          env: { PATH: `${bin}:${process.env.PATH}`, STAND_IN_DOCKER_STATE: state },
        }, (error, stdout, stderr) => resolve({ status: error ? (typeof error.code === "number" ? error.code : -1) : 0, stdout, stderr }));
      });
    },
    given(): string[] {
      return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => (JSON.parse(line) as string[]).join(" "));
    },
  };
}

const diagnostics = "compose run --rm --no-deps -T openskyframe node src/command.ts diagnostics";
const renew = "compose run --rm certificate-setup renew-certificate";
const restart = "compose restart openskyframe";
const health = "compose exec -T openskyframe node src/command.ts health --expect-version 0.2.0 --expect-schema-version 9 --wait 120";

test("the script renews the certificate in the setup container, restarts the server, and waits for its health at the installed version and schema version, in that order", async (t) => {
  const host = installation(t);

  const result = await host.renew();

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(host.given(), [diagnostics, renew, restart, health]);
  assert.match(result.stdout, /^The server certificate was renewed, and the server was restarted and is working\.$/m);
});

test("the script passes the address on to the renewal, for a server whose address changed", async (t) => {
  for (const address of ["192.168.50.30", "fd00::30", "wall-server.lan"]) {
    const host = installation(t);

    const result = await host.renew("--address", address);

    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(host.given(), [diagnostics, `${renew} --address ${address}`, restart, health]);
  }
});

for (const { step, before, said } of [
  { step: "diagnostics", before: [], said: /^The installed version and its schema version could not be read from the diagnostics report \(exit status 1\)\.\nNothing was changed\./m },
  { step: "renew", before: [diagnostics], said: /^The server certificate was not renewed, and the server was not restarted\.$/m },
  { step: "restart", before: [diagnostics, renew], said: /^A new server certificate was issued, and the server could not be restarted: .*\nRestart it with: docker compose restart openskyframe$/m },
  { step: "health", before: [diagnostics, renew, restart], said: /^A new server certificate was issued and the server was restarted, and its health check failed\.\nCheck it with: docker compose exec -T openskyframe node src\/command\.ts health --expect-version 0\.2\.0 --expect-schema-version 9$/m },
] as const) {
  test(`when the ${step} step fails, the script stops there, exits non-zero and says which step failed`, async (t) => {
    const host = installation(t, { failing: [step] });

    const result = await host.renew();

    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(host.given().slice(0, -1), before);
    assert.match(result.stderr, said);
    assert.doesNotMatch(result.stdout, /was renewed/);
  });
}

test("the script changes nothing when the diagnostics report names no version or schema version it can use", async (t) => {
  for (const unusable of ["", report.replace("  Schema version supported: 9\n", ""), report.replace("Schema version supported: 9", "Schema version supported: nine")]) {
    const host = installation(t, { diagnostics: unusable });

    const result = await host.renew();

    assert.equal(result.status, 1);
    assert.deepEqual(host.given(), [diagnostics]);
    assert.match(result.stderr, /could not be read from the diagnostics report \(exit status 0\)\.\nNothing was changed\./);
  }
});

test("the script refuses arguments other than --address with one address, and asks Docker for nothing", async (t) => {
  for (const args of [["--address"], ["192.168.50.30"], ["--adress", "192.168.50.30"], ["--address", "--restart"], ["--address", "1.2.3.4; reboot"], ["--address", "a", "b"]]) {
    const host = installation(t);
    const result = await host.renew(...args);
    assert.equal(result.status, 2, args.join(" "));
    assert.match(result.stderr, /^Usage: sh renew-certificate\.sh \[--address <address>\]/m, args.join(" "));
    assert.deepEqual(host.given(), [], args.join(" "));
  }
});

test("the script refuses to run outside an installation directory, and asks Docker for nothing", async (t) => {
  const host = installation(t, { environmentFile: false });

  const result = await host.renew();

  assert.equal(result.status, 1);
  assert.match(result.stderr, /^There is no \.env file in .*\. Run the renewal script from the installation directory\.$/m);
  assert.deepEqual(host.given(), []);
});

test("the Compose file documents the renewal script, and its certificate setup names the script as the command that renews the certificate", () => {
  const compose = readFileSync(new URL("../packaging/compose/compose.yaml", import.meta.url), "utf8");
  assert.match(compose, /^# directory: sh renew-certificate\.sh \[--address <the server's new LAN address>\]\./m);
  assert.match(compose, /^      OPENSKYFRAME_RENEW_COMMAND: sh renew-certificate\.sh$/m);
  assert.match(readFileSync("test/compose-path.sh", "utf8"), /packaging\/compose\/\{[^}]*\brenew-certificate\.sh\}/);
});
