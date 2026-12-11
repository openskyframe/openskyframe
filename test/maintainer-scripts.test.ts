// The packages' removal scripts (packaging/client/prerm and postrm, packaging/server/prerm), run from copies whose
// fixed system paths name a directory of the test's own instead, against stand-ins for the service manager and for
// kiosk autostart's command that record what they are asked. The packages installed and removed under systemd are
// checked in CI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const packaging = join(dirname(dirname(fileURLToPath(import.meta.url))), "packaging");

function standIn(bin: string, name: string, body: string) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

/**
 * A machine to run a package's removal scripts on: a copy of each script with every system path given put under the
 * machine's own directory, and a service manager stand-in that answers as `systemctl` is given here.
 */
function machine(t: TestContext, systemPaths: readonly string[], systemctl: string) {
  const directory = mkdtempSync(join(tmpdir(), "openskyframe-maintainer-scripts-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bin = join(directory, "bin");
  mkdirSync(bin);
  standIn(bin, "systemctl", `echo "systemctl $*" >>"$MACHINE/asked"\n${systemctl}`);
  const at = (path: string) => join(directory, path);
  return {
    at,
    bin,
    run(script: string, ...args: string[]) {
      let text = readFileSync(join(packaging, script), "utf8");
      for (const path of systemPaths) text = text.replaceAll(path, at(path));
      const copy = join(directory, script.replaceAll("/", "-"));
      writeFileSync(copy, text);
      const run = spawnSync("sh", [copy, ...args], { env: { PATH: `${bin}:${process.env.PATH}`, MACHINE: directory }, encoding: "utf8", timeout: 30_000 });
      return { status: run.status, output: run.stdout + run.stderr };
    },
    asked: () => existsSync(at("asked")) ? readFileSync(at("asked"), "utf8").trim().split("\n") : [],
  };
}

const clientPaths = ["/usr/sbin/openskyframe-client-kiosk-autostart", "/var/lib/openskyframe-client", "/run/systemd/system"];

/** A machine with the client installed, kiosk autostart on or off, and its command succeeding or failing. */
function clientMachine(t: TestContext, { sessionEnabled, recorded, turningOff }: { sessionEnabled: boolean; recorded: boolean; turningOff: "succeeds" | "fails" }) {
  const client = machine(t, clientPaths, `[ "$1" = --quiet ] && shift
case $1 in is-enabled) ${sessionEnabled ? "exit 0" : "exit 1"} ;; *) exit 0 ;; esac`);
  mkdirSync(client.at("/usr/sbin"), { recursive: true });
  mkdirSync(client.at("/run/systemd/system"), { recursive: true });
  mkdirSync(client.at("/var/lib/openskyframe-client"), { recursive: true });
  if (recorded) writeFileSync(client.at("/var/lib/openskyframe-client/kiosk-autostart"), "gdm3.service\n");
  writeFileSync(client.at("/usr/sbin/openskyframe-client-kiosk-autostart"), `#!/bin/sh
echo "kiosk-autostart $*" >>"$MACHINE/asked"
${turningOff === "succeeds" ? `rm -f "$MACHINE/var/lib/openskyframe-client/kiosk-autostart"` : `echo "Failed to enable unit gdm3.service." >&2; exit 1`}
`);
  chmodSync(client.at("/usr/sbin/openskyframe-client-kiosk-autostart"), 0o755);
  return client;
}

test("removing the client turns kiosk autostart off, and an upgrade leaves it on", (t) => {
  const client = clientMachine(t, { sessionEnabled: true, recorded: true, turningOff: "succeeds" });
  assert.equal(client.run("client/prerm", "upgrade").status, 0);
  assert.ok(!client.asked().includes("kiosk-autostart off"));
  const removed = client.run("client/prerm", "remove");
  assert.equal(removed.status, 0, removed.output);
  assert.ok(client.asked().includes("kiosk-autostart off"));
});

test("removing the client fails, saying how to turn kiosk autostart off, when kiosk autostart cannot be turned off", (t) => {
  const client = clientMachine(t, { sessionEnabled: true, recorded: true, turningOff: "fails" });
  const removed = client.run("client/prerm", "remove");
  assert.equal(removed.status, 1);
  assert.match(removed.output, /kiosk autostart could not be turned off, so the client was not removed\. Run "sudo openskyframe-client-kiosk-autostart off"/);
});

test("removing the client finishes turning kiosk autostart off when an earlier turning off stopped with the display manager not yet given back", (t) => {
  const client = clientMachine(t, { sessionEnabled: false, recorded: true, turningOff: "succeeds" });
  assert.equal(client.run("client/prerm", "remove").status, 0);
  assert.ok(client.asked().includes("kiosk-autostart off"));

  const never = clientMachine(t, { sessionEnabled: false, recorded: false, turningOff: "fails" });
  assert.equal(never.run("client/prerm", "remove").status, 0);
  assert.ok(!never.asked().includes("kiosk-autostart off"));
});

test("purging the client deletes what kiosk autostart kept, except the record of the display manager to give back while kiosk autostart is still recorded as on", (t) => {
  const on = clientMachine(t, { sessionEnabled: false, recorded: true, turningOff: "fails" });
  const kept = on.run("client/postrm", "purge");
  assert.equal(kept.status, 0, kept.output);
  assert.equal(readFileSync(on.at("/var/lib/openskyframe-client/kiosk-autostart"), "utf8"), "gdm3.service\n");
  assert.match(kept.output, /kiosk autostart is still recorded as on, so \S+ is kept/);

  const off = clientMachine(t, { sessionEnabled: false, recorded: false, turningOff: "fails" });
  assert.equal(off.run("client/postrm", "purge").status, 0);
  assert.equal(existsSync(off.at("/var/lib/openskyframe-client")), false);
});
