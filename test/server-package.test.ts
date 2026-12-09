// The native server package's build (packaging/server-package.ts): the Node archive it bundles is checked against
// the published checksum before it is used, and the package's version and control file. CI builds the package
// itself on each architecture and installs it (the "server package" jobs).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { controlFile, packageVersion, PackageRefused, pinnedNodeVersion, verifiedNodeArchive } from "../packaging/server-package.ts";

const pinned = pinnedNodeVersion();
const archive = Buffer.from("a stand-in for the Node archive");
const checksum = createHash("sha256").update(archive).digest("hex");
const name = (architecture: string, version = pinned) => `node-v${version}-linux-${architecture}.tar.xz`;
const checksums = (lines: string[]) => lines.join("\n") + "\n";

test("the bundled Node archive is accepted only when its SHA-256 checksum is the one published for its name, and only for the pinned version on amd64 and arm64", () => {
  const published = checksums([`${"0".repeat(64)}  node-v${pinned}-headers.tar.gz`, `${checksum}  ${name("x64")}`, `${checksum}  ${name("arm64")}`]);
  assert.equal(verifiedNodeArchive(archive, name("x64"), published), "amd64");
  assert.equal(verifiedNodeArchive(archive, name("arm64"), published), "arm64");

  assert.throws(() => verifiedNodeArchive(Buffer.from("another archive"), name("x64"), published),
    (error) => error instanceof PackageRefused && error.message.includes(`and the published one is ${checksum}`));
  assert.throws(() => verifiedNodeArchive(archive, name("x64"), checksums([`${checksum}  ${name("arm64")}`])),
    (error) => error instanceof PackageRefused && error.message === `The checksum file does not give one SHA-256 checksum for ${name("x64")}.`);
  assert.throws(() => verifiedNodeArchive(archive, name("x64", "24.0.0"), published), PackageRefused);
  assert.throws(() => verifiedNodeArchive(archive, name("armv7l"), published), PackageRefused);
});

test("the pinned Node version the package bundles is the one in .node-version", () => {
  assert.equal(pinned, readFileSync(new URL("../.node-version", import.meta.url), "utf8").trim());
});

test("the package's version is the release's, with ~ for -, so that a pre-release sorts before its release", () => {
  assert.equal(packageVersion("1.4.2"), "1.4.2");
  assert.equal(packageVersion("0.1.0-dev"), "0.1.0~dev");
  assert.equal(packageVersion("0.1.0-ci.2"), "0.1.0~ci.2");
  assert.throws(() => packageVersion("1.4"), PackageRefused);
});

test("the package depends on openssl, which the certificate setup command uses, and names its architecture", () => {
  const control = controlFile({ version: "0.1.0-ci.1", architecture: "arm64", installedSize: 100 });
  assert.match(control, /^Depends: .*\bopenssl\b/m);
  assert.match(control, /^Architecture: arm64$/m);
  assert.match(control, /^Version: 0\.1\.0~ci\.1$/m);
  assert.doesNotMatch(control, /\bnodejs\b|\bnpm\b/);
});

test("each test patch that injects a fault into a test build still applies to the source, so that the server package's CI check can build its faulty versions", () => {
  for (const patch of ["failing-migration.patch", "failing-health-check.patch"]) {
    execFileSync("git", ["apply", "--check", `test/server-package/${patch}`], { cwd: new URL("..", import.meta.url), stdio: "pipe" });
  }
});
