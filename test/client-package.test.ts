// The packaged client's .deb as its build describes it: the version Debian orders it by, and the pinned Node runtime
// it carries, taken only with the checksum nodejs.org publishes. CI builds the package itself, installs it in Debian 13
// and runs the install check with it as the wall display.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { clientControl, debianVersion, nodeArchiveName, verifyNodeArchive } from "../packaging/client-package.ts";
import { AssemblyRefused } from "../packaging/release-tree.ts";

test("a pre-release or development version is ordered by Debian before its release", () => {
  assert.equal(debianVersion("1.4.2"), "1.4.2");
  assert.equal(debianVersion("1.4.2-rc.1"), "1.4.2~rc.1");
  assert.equal(debianVersion("0.1.0-dev"), "0.1.0~dev");
  assert.match(clientControl("0.1.0-dev", "arm64", 120_000), /^Version: 0\.1\.0~dev\nArchitecture: arm64\n/m);
  assert.match(clientControl("0.1.0-dev", "amd64", 120_000), /^Depends: firefox-esr, libnss3-tools$/m);
});

test("the Node archive is taken only when its checksum is the one published for its name", () => {
  const name = nodeArchiveName("24.23.0", "arm64");
  assert.equal(name, "node-v24.23.0-linux-arm64.tar.xz");
  const archive = Buffer.from("a Node archive");
  const published = `${createHash("sha256").update(archive).digest("hex")}  ${name}\n`;
  verifyNodeArchive(archive, name, published);
  assert.throws(() => verifyNodeArchive(Buffer.from("another archive"), name, published), AssemblyRefused);
  assert.throws(() => verifyNodeArchive(archive, nodeArchiveName("24.23.0", "amd64"), published), AssemblyRefused);
});
