// The certificate setup, renewal and setup-code commands, run through the command-line entry point with the settings
// a server reads, as an installer runs them on the server. The certificates are issued with the machine's OpenSSL.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, isIP } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { connect } from "node:tls";
import { fileURLToPath } from "node:url";
import { openAdministration } from "../src/administration.ts";
import { restartProgramLimit, runCommand } from "../src/command.ts";
import { nodeVersionRefusal } from "../src/node-runtime.ts";
import { setupCodeFile } from "../src/setup-code.ts";

const scratch = mkdtempSync(join(tmpdir(), "openskyframe-certificates-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let installations = 0;

/** A new installation's directories, as the settings a server and its commands read name them. */
function installation(t: TestContext) {
  const root = mkdtempSync(join(scratch, `installation-${++installations}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const environment = {
    PATH: process.env.PATH,
    OPENSKYFRAME_DATA_DIR: join(root, "data"),
    OPENSKYFRAME_TLS_CERT: join(root, "tls", "server.pem"),
    OPENSKYFRAME_TLS_KEY: join(root, "tls", "server.key"),
    OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR: join(root, "certificate-authority"),
  };
  return { root, environment };
}

const mode = (path: string) => statSync(path).mode & 0o777;

test("on an installation whose settings name how its administrator runs the command-line entry point, the certificate setup command names that command for showing the setup code", async (t) => {
  const { environment } = installation(t);

  const setUp = await runCommand(["set-up-certificates", "192.168.50.20"], { environment: { ...environment, OPENSKYFRAME_COMMAND: "openskyframe" } });

  assert.equal(setUp.status, 0, setUp.output);
  assert.match(setUp.output, /^Once the server has started, show the one-time setup code with: openskyframe setup-code$/m);
  assert.doesNotMatch(setUp.output, /node src\/command\.ts/);
});

test("the setup code is in an owner-only file in the data directory while the server runs, shown by the setup-code command and by no other output, and the file is deleted once the first administrator is claimed with it", async (t) => {
  const { environment } = installation(t);
  const directory = environment.OPENSKYFRAME_DATA_DIR;
  const setUp = await runCommand(["set-up-certificates", "192.168.50.20"], { environment });
  assert.equal(setUp.status, 0, setUp.output);
  const origin = "https://192.168.50.20:8443";
  const app = openAdministration({ directory, origin });
  t.after(() => app.close());
  const setupCode = app.setupCode;
  assert.ok(setupCode);

  const file = join(directory, setupCodeFile);
  assert.equal(readFileSync(file, "utf8").trim(), setupCode);
  assert.equal(mode(file), 0o600);
  assert.ok(!setUp.output.includes(setupCode));
  assert.match(setUp.output, /node src\/command\.ts setup-code/);
  assert.deepEqual(await runCommand(["setup-code"], { environment }), { status: 0, output: setupCode });

  const claim = await app.handle(new Request(`${origin}/setup`, {
    method: "POST",
    headers: { Origin: origin },
    body: new URLSearchParams({ setupCode, password: "window garden night lamp", timezone: "America/Chicago" }),
  }));
  assert.equal(claim.headers.get("location"), "/sign-in");
  assert.equal(existsSync(file), false);
  const shown = await runCommand(["setup-code"], { environment });
  assert.equal(shown.status, 1);
  assert.match(shown.output, /no setup code/i);
});

/** What `openssl verify` says of the server certificate against a certificate authority file, for an address. */
function verify(authorityFile: string, certificate: string, address: string) {
  const asked = spawnSync("openssl", ["verify", "-CAfile", authorityFile, isIP(address) ? "-verify_ip" : "-verify_hostname", address, certificate],
    { encoding: "utf8" });
  return { status: asked.status, said: `${asked.stdout}${asked.stderr}`.trim() };
}

/** The bytes and the modification time of each file under a directory, by path. */
function filesUnder(...directories: string[]) {
  const files: Record<string, string> = {};
  for (const directory of directories) {
    for (const name of readdirSync(directory, { recursive: true, encoding: "utf8" })) {
      const path = join(directory, name);
      const status = statSync(path);
      if (status.isFile()) files[path] = `${status.mtimeMs} ${readFileSync(path, "hex")}`;
    }
  }
  return files;
}

for (const address of ["192.168.50.20", "calendar.home.arpa"]) {
  test(`the server certificate the setup command issues for ${address} verifies against the certificate authority it issued, for that address and no other`, async (t) => {
    const { environment } = installation(t);
    const setUp = await runCommand(["set-up-certificates", address], { environment });
    assert.equal(setUp.status, 0, setUp.output);
    const authorityFile = join(dirname(environment.OPENSKYFRAME_TLS_CERT), "ca.pem");

    assert.deepEqual(verify(authorityFile, environment.OPENSKYFRAME_TLS_CERT, address), { status: 0, said: `${environment.OPENSKYFRAME_TLS_CERT}: OK` });
    assert.notEqual(verify(authorityFile, environment.OPENSKYFRAME_TLS_CERT, isIP(address) ? "192.168.50.21" : "other.home.arpa").status, 0);
    const certificate = new X509Certificate(readFileSync(environment.OPENSKYFRAME_TLS_CERT));
    assert.ok(certificate.checkPrivateKey(createPrivateKey(readFileSync(environment.OPENSKYFRAME_TLS_KEY))));
  });
}

test("the setup command's output names the certificate authority file and says to copy it over a trusted channel", async (t) => {
  const { environment } = installation(t);
  const { output } = await runCommand(["set-up-certificates", "192.168.50.20"], { environment });
  const authorityFile = join(dirname(environment.OPENSKYFRAME_TLS_CERT), "ca.pem");

  assert.ok(output.includes(`The certificate authority file is ${authorityFile}. Copy it over a trusted channel`), output);
  assert.ok(existsSync(authorityFile));
});

test("the setup command run a second time changes no key or certificate and says so", async (t) => {
  const { root, environment } = installation(t);
  assert.equal((await runCommand(["set-up-certificates", "192.168.50.20"], { environment })).status, 0);
  const before = filesUnder(root);
  assert.equal(Object.keys(before).length, 6, Object.keys(before).join(", "));

  const again = await runCommand(["set-up-certificates", "192.168.50.20"], { environment });

  assert.equal(again.status, 0, again.output);
  assert.match(again.output, /^The certificate authority and the server certificate for 192\.168\.50\.20 exist already\. Nothing was changed\./);
  assert.deepEqual(filesUnder(root), before);

  const elsewhere = await runCommand(["set-up-certificates", "192.168.50.21"], { environment });
  assert.equal(elsewhere.status, 1);
  assert.match(elsewhere.output, /is for 192\.168\.50\.20, not 192\.168\.50\.21\. Nothing was changed\. To change the address, run node src\/command\.ts renew-certificate --address 192\.168\.50\.21\.$/);
  assert.deepEqual(filesUnder(root), before);
});

test("the setup command names the whole command that renews the certificate, as the installation's settings say the administrator runs it", async (t) => {
  const { environment: installed } = installation(t);
  const native = { ...installed, OPENSKYFRAME_COMMAND: "openskyframe" };
  assert.equal((await runCommand(["set-up-certificates", "192.168.50.20"], { environment: native })).status, 0);

  const again = await runCommand(["set-up-certificates", "192.168.50.20"], { environment: native });
  assert.match(again.output, /Nothing was changed\. To issue a new server certificate, run openskyframe renew-certificate\.$/m);
  const elsewhere = await runCommand(["set-up-certificates", "192.168.50.21"], { environment: native });
  assert.match(elsewhere.output, /To change the address, run openskyframe renew-certificate --address 192\.168\.50\.21\.$/);

  // An installation path that renews with a script of its own, which also restarts the server, as the Compose path does.
  const scripted = { ...native, OPENSKYFRAME_RENEW_COMMAND: "sh renew-certificate.sh" };
  const scriptedAgain = await runCommand(["set-up-certificates", "192.168.50.20"], { environment: scripted });
  assert.match(scriptedAgain.output, /Nothing was changed\. To issue a new server certificate, run sh renew-certificate\.sh\.$/m);
  const scriptedElsewhere = await runCommand(["set-up-certificates", "192.168.50.21"], { environment: scripted });
  assert.match(scriptedElsewhere.output, /To change the address, run sh renew-certificate\.sh --address 192\.168\.50\.21\.$/);
});

// Run as root, a directory's mode does not keep the command from writing in it.
const skippedAsRoot = { skip: process.getuid?.() === 0 ? "run as root" : false };

test("a setup that stops after issuing the certificate authority says why in one line, and that the authority was written, and run again issues the server certificate from it", skippedAsRoot, async (t) => {
  const { environment } = installation(t);
  const certificateDirectory = dirname(environment.OPENSKYFRAME_TLS_CERT);
  mkdirSync(certificateDirectory, { mode: 0o555 });

  const stopped = await runCommand(["set-up-certificates", "192.168.50.20"], { environment });
  chmodSync(certificateDirectory, 0o755);

  assert.equal(stopped.status, 1);
  const authority = environment.OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR;
  assert.ok(stopped.output.startsWith(`EACCES: permission denied, open '${environment.OPENSKYFRAME_TLS_KEY}.`), stopped.output);
  assert.ok(stopped.output.includes(`. ${join(authority, "ca.key")} and ${join(authority, "ca.pem")} were written before it stopped, and nothing else was changed.`),
    stopped.output);
  assert.doesNotMatch(stopped.output, /Nothing was changed/);
  assert.doesNotMatch(stopped.output, /\n/);

  const again = await runCommand(["set-up-certificates", "192.168.50.20"], { environment });
  assert.equal(again.status, 0, again.output);
  assert.match(again.output, /^A server certificate for 192\.168\.50\.20 was issued from the certificate authority already there\./);
});

test("a renewal that cannot write the server certificate says why in one line", skippedAsRoot, async (t) => {
  const { environment } = installation(t);
  assert.equal((await runCommand(["set-up-certificates", "192.168.50.20"], { environment })).status, 0);
  const certificateDirectory = dirname(environment.OPENSKYFRAME_TLS_CERT);
  chmodSync(certificateDirectory, 0o555);

  const renewed = await runCommand(["renew-certificate"], { environment });
  chmodSync(certificateDirectory, 0o755);

  assert.equal(renewed.status, 1);
  assert.match(renewed.output, /^EACCES: permission denied, open '[^\n]*\. Nothing was changed\.$/);
});

test("renewal issues a new server certificate and key from the same certificate authority, which a device that trusts the authority accepts with no change", async (t) => {
  const { root, environment } = installation(t);
  assert.equal((await runCommand(["set-up-certificates", "192.168.50.20"], { environment })).status, 0);
  // What a device was given at setup.
  const trusted = join(root, "trusted-on-a-device.pem");
  copyFileSync(join(dirname(environment.OPENSKYFRAME_TLS_CERT), "ca.pem"), trusted);
  const authority = filesUnder(environment.OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR);
  const before = new X509Certificate(readFileSync(environment.OPENSKYFRAME_TLS_CERT));
  const keyBefore = readFileSync(environment.OPENSKYFRAME_TLS_KEY, "utf8");

  const renewed = await runCommand(["renew-certificate"], { environment });

  assert.equal(renewed.status, 0, renewed.output);
  assert.match(renewed.output, /^A new server certificate for 192\.168\.50\.20 was issued from the same certificate authority/);
  const after = new X509Certificate(readFileSync(environment.OPENSKYFRAME_TLS_CERT));
  assert.notEqual(after.fingerprint256, before.fingerprint256);
  assert.notEqual(after.serialNumber, before.serialNumber);
  assert.notEqual(readFileSync(environment.OPENSKYFRAME_TLS_KEY, "utf8"), keyBefore);
  assert.equal(after.issuer, before.issuer);
  assert.deepEqual(verify(trusted, environment.OPENSKYFRAME_TLS_CERT, "192.168.50.20"), { status: 0, said: `${environment.OPENSKYFRAME_TLS_CERT}: OK` });
  // The authority's key and certificate are the ones issued at setup; only its serial record moved on.
  const { [join(environment.OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR, "ca.srl")]: _, ...kept } = filesUnder(environment.OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR);
  const { [join(environment.OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR, "ca.srl")]: __, ...issued } = authority;
  assert.deepEqual(kept, issued);
  assert.ok(readFileSync(join(dirname(environment.OPENSKYFRAME_TLS_CERT), "ca.pem")).equals(readFileSync(trusted)));

  const moved = await runCommand(["renew-certificate", "--address", "192.168.50.30"], { environment });
  assert.equal(moved.status, 0, moved.output);
  assert.equal(verify(trusted, environment.OPENSKYFRAME_TLS_CERT, "192.168.50.30").status, 0);
});

test("the private keys are readable only by their owner, and the certificate authority's key is in a directory only the account running the command can enter, apart from every directory the server reads", async (t) => {
  const { environment } = installation(t);
  assert.equal((await runCommand(["set-up-certificates", "192.168.50.20"], { environment })).status, 0);
  const authorityDirectory = environment.OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR;
  const authorityKey = join(authorityDirectory, "ca.key");

  assert.equal(mode(environment.OPENSKYFRAME_TLS_KEY), 0o600);
  assert.equal(mode(authorityKey), 0o600);
  assert.equal(mode(authorityDirectory), 0o700);
  assert.equal(statSync(authorityKey).uid, process.getuid?.());
  // Nothing of the certificate authority's key is where the server reads.
  for (const name of readdirSync(dirname(environment.OPENSKYFRAME_TLS_CERT))) {
    assert.ok(!readFileSync(join(dirname(environment.OPENSKYFRAME_TLS_CERT), name), "utf8").includes("PRIVATE KEY")
      || join(dirname(environment.OPENSKYFRAME_TLS_CERT), name) === environment.OPENSKYFRAME_TLS_KEY, name);
  }

  // A certificate authority directory inside one the server reads is refused, and nothing is written.
  for (const inside of ["certificate directory", "data directory"]) {
    const { root: otherRoot, environment: other } = installation(t);
    const directory = inside === "data directory" ? other.OPENSKYFRAME_DATA_DIR : dirname(other.OPENSKYFRAME_TLS_CERT);
    const refused = await runCommand(["set-up-certificates", "192.168.50.20"], {
      environment: { ...other, OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR: join(directory, "certificate-authority") },
    });
    assert.equal(refused.status, 1, inside);
    assert.match(refused.output, /^Set OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR to a directory apart from the certificate directory and the data directory/);
    assert.deepEqual(readdirSync(otherRoot), [], inside);
  }
});

test("the certificates are issued with the openssl program on the PATH, and without one nothing is issued", async (t) => {
  const { root, environment } = installation(t);
  const real = spawnSync("sh", ["-c", "command -v openssl"], { encoding: "utf8" }).stdout.trim();
  assert.ok(real);
  const programs = join(root, "programs");
  mkdirSync(programs);
  const calls = join(root, "openssl-calls");
  writeFileSync(join(programs, "openssl"), `#!/bin/sh\nprintf '%s\\n' "$*" >>'${calls}'\nexec '${real}' "$@"\n`, { mode: 0o755 });

  const setUp = await runCommand(["set-up-certificates", "192.168.50.20"], { environment: { ...environment, PATH: programs } });

  assert.equal(setUp.status, 0, setUp.output);
  const called = readFileSync(calls, "utf8").trim().split("\n");
  assert.equal(called.filter((line) => line.startsWith("req -x509 ") && line.includes("-out " + join(environment.OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR))).length, 1, called.join("\n"));
  assert.equal(called.filter((line) => line.startsWith("x509 -req ")).length, 1, called.join("\n"));

  const { environment: other } = installation(t);
  const empty = join(dirname(other.OPENSKYFRAME_DATA_DIR), "no-programs");
  mkdirSync(empty);
  const without = await runCommand(["set-up-certificates", "192.168.50.20"], { environment: { ...other, PATH: empty } });
  assert.deepEqual(without, { status: 1, output: "OpenSSL was not found. Install the openssl package and run the command again. Nothing was changed." });
  assert.equal(existsSync(other.OPENSKYFRAME_TLS_CERT), false);
});

/** A port of this machine that nothing listens on. */
async function freePort() {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  assert.ok(address && typeof address !== "string");
  await new Promise((resolve) => listener.close(resolve));
  return address.port;
}

/** The fingerprint of the certificate a server presents on a port of this machine. */
function presented(port: number) {
  return new Promise<string>((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port, rejectUnauthorized: false }, () => {
      resolve(socket.getPeerX509Certificate()?.fingerprint256 ?? "");
      socket.destroy();
    });
    socket.once("error", reject);
  });
}

// The server is started from its entry point, which refuses to start on a Node outside the supported range, as in
// CI's job on the current Node release line.
const skippedWhereNodeIsUnsupported = { skip: nodeVersionRefusal(process.versions.node) };

test("renewal restarts the server through the service manager it is given and then checks health: the restarted server presents the new certificate and answers its health check", skippedWhereNodeIsUnsupported, async (t) => {
  const { root, environment: installed } = installation(t);
  const environment = { ...installed, OPENSKYFRAME_HOST: "127.0.0.1", OPENSKYFRAME_PORT: String(await freePort()) };
  assert.equal((await runCommand(["set-up-certificates", "127.0.0.1"], { environment })).status, 0);
  const port = Number(environment.OPENSKYFRAME_PORT);
  const standIn = fileURLToPath(new URL("./service-manager-stand-in.ts", import.meta.url));
  const processIdFile = join(root, "server.pid");
  const restarts = join(root, "restarts");
  const serviceManager = (action: string) => [process.execPath, standIn, action, processIdFile, restarts, join(root, "server-output")];
  t.after(() => {
    try {
      process.kill(Number(readFileSync(processIdFile, "utf8")), "SIGKILL");
    } catch {
      // Already ended.
    }
  });
  const [program = "", ...args] = serviceManager("start");
  assert.equal(spawnSync(program, args, { env: environment }).status, 0);
  const started = await runCommand(["health", "--wait", "20"], { environment });
  assert.equal(started.status, 0, started.output);
  const before = await presented(port);
  assert.equal(before, new X509Certificate(readFileSync(environment.OPENSKYFRAME_TLS_CERT)).fingerprint256);

  const renewed = await runCommand(["renew-certificate", "--restart", ...serviceManager("restart")], { environment });

  assert.equal(renewed.status, 0, renewed.output);
  assert.equal(readFileSync(restarts, "utf8"), "restarted\n");
  assert.match(renewed.output, /\nThe server was restarted\. OpenSkyframe \S+ is working, at schema version \d+\.$/);
  const renewedCertificate = new X509Certificate(readFileSync(environment.OPENSKYFRAME_TLS_CERT)).fingerprint256;
  assert.notEqual(renewedCertificate, before);
  assert.equal(await presented(port), renewedCertificate);
});

test("renewal whose restart fails says so and that the server presents the new certificate only once restarted", async (t) => {
  const { environment } = installation(t);
  assert.equal((await runCommand(["set-up-certificates", "127.0.0.1"], { environment })).status, 0);

  const renewed = await runCommand(["renew-certificate", "--restart", process.execPath, "--eval", "process.exit(3)"], { environment });

  assert.equal(renewed.status, 1);
  assert.match(renewed.output, /\nThe server could not be restarted with \S+\. Restart it through its service manager: it presents the new certificate once restarted\.$/);
});

test("the setup code's file is deleted when the server stops, and the next start keeps a new code that the setup-code command shows", async (t) => {
  const { environment } = installation(t);
  const directory = environment.OPENSKYFRAME_DATA_DIR;
  const origin = "https://192.168.50.20:8443";
  const first = openAdministration({ directory, origin });
  const firstCode = first.setupCode;
  first.close();

  assert.equal(existsSync(join(directory, setupCodeFile)), false);
  const stopped = await runCommand(["setup-code"], { environment });
  assert.equal(stopped.status, 1);
  assert.match(stopped.output, /the server is not running/);

  const second = openAdministration({ directory, origin });
  t.after(() => second.close());
  assert.ok(second.setupCode);
  assert.notEqual(second.setupCode, firstCode);
  assert.deepEqual(await runCommand(["setup-code"], { environment }), { status: 0, output: second.setupCode });
});

test("renewal gives the program that restarts the server as long as the native package's service unit may take to stop the server and start it again", () => {
  const unit = readFileSync(new URL("../packaging/server/openskyframe.service", import.meta.url), "utf8");
  const seconds = (setting: string, unset: number) => {
    const set = new RegExp(`^${setting}=(\\d+)$`, "m").exec(unit)?.[1];
    return set === undefined ? unset : Number(set);
  };
  // systemd's default limit for a stop or a start is 90 seconds.
  assert.ok(restartProgramLimit >= seconds("TimeoutStopSec", 90) + seconds("TimeoutStartSec", 90),
    `${restartProgramLimit} seconds is less than the unit's stop and start limits`);
  assert.match(unit, /^TimeoutStartSec=\d+$/m);
});
