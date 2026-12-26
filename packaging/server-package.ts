/**
 * Builds the native server package (ADR-0017): one `.deb` for one architecture, from the release tree and the exact
 * Node runtime pinned in `.node-version` (ADR-0016), whose archive is checked against the checksum Node.js publishes
 * for it before anything of it is used. The package holds the release tree, the Node binary and its licence, without
 * npm or any other package manager, the systemd unit and the commands in `packaging/server/`, and nothing of a
 * household: the data directory is made by the package's scripts on the machine it is installed on.
 *
 * It is built through packaging/packages.ts, the one entry point of the package builds. The architecture is the one
 * the Node archive is built for. The package's version is the release tree's, with "~" wherever the version has "-"
 * (packaging/version.ts), so that a pre-release sorts before its release. Building needs dpkg-deb and tar.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isVersion, packagedVersion } from "./version.ts";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const packaging = join(repository, "packaging");
const commands = join(packaging, "server");

export class PackageRefused extends Error {}

/** The Node build of each Debian architecture the packages are made for. */
export const nodeArchitectures = { amd64: "x64", arm64: "arm64" } as const;
export type DebianArchitecture = keyof typeof nodeArchitectures;

/** The Debian architecture of each Node build the packages are made for. */
export const architectures = { x64: "amd64", arm64: "arm64" } as const satisfies Record<(typeof nodeArchitectures)[DebianArchitecture], DebianArchitecture>;

/** The file name nodejs.org publishes the Linux archive of a Node version under, for an architecture. */
export function nodeArchiveName(version: string, architecture: DebianArchitecture) {
  return `node-v${version}-linux-${nodeArchitectures[architecture]}.tar.xz`;
}

/** The exact Node version supported installations run. */
export function pinnedNodeVersion() {
  return readFileSync(join(repository, ".node-version"), "utf8").trim();
}

/**
 * Checks a Node archive against the published checksums: it must be the pinned version's Linux build for one of the
 * package's architectures, and its SHA-256 the one the checksum file gives for its name. Returns the Debian
 * architecture it is for.
 */
export function verifiedNodeArchive(archive: Buffer, name: string, checksums: string, pinned = pinnedNodeVersion()) {
  const match = new RegExp(`^node-v${pinned.replaceAll(".", "\\.")}-linux-(x64|arm64)\\.tar\\.xz$`).exec(name);
  if (!match) throw new PackageRefused(`${name} is not the Linux archive of the pinned Node ${pinned} for amd64 or arm64.`);
  const published = checksums.split("\n").map((line) => line.trim().split(/\s+/)).filter(([, file]) => file === name);
  if (published.length !== 1 || !/^[0-9a-f]{64}$/.test(published[0][0])) {
    throw new PackageRefused(`The checksum file does not give one SHA-256 checksum for ${name}.`);
  }
  const actual = createHash("sha256").update(archive).digest("hex");
  if (actual !== published[0][0]) {
    throw new PackageRefused(`${name} has the SHA-256 checksum ${actual}, and the published one is ${published[0][0]}.`);
  }
  return architectures[match[1] as keyof typeof architectures];
}

/** The version of the package that carries a release's version: "~" wherever the version has "-". */
export function packageVersion(version: string) {
  if (!isVersion(version)) throw new PackageRefused(`${version} is not a release tree's version.`);
  return packagedVersion(version);
}

/** The version a release tree carries, as its version file holds it. */
export function releaseTreeVersion(tree: string) {
  const text = readFileSync(join(tree, "src", "application-version.ts"), "utf8");
  const version = /^export const applicationVersion = "([^"]+)";$/m.exec(text)?.[1];
  if (!version) throw new PackageRefused(`${tree} does not hold a release tree's version file.`);
  return version;
}

/** The package's control file. */
export function controlFile({ version, architecture, installedSize }: { version: string; architecture: string; installedSize: number }) {
  return [
    "Package: openskyframe",
    `Version: ${packageVersion(version)}`,
    `Architecture: ${architecture}`,
    "Maintainer: OpenSkyframe <openskyframe@invalid>",
    `Installed-Size: ${installedSize}`,
    "Depends: libc6, libstdc++6, libatomic1, adduser, openssl, systemd, util-linux",
    "Section: web",
    "Priority: optional",
    "Homepage: https://github.com/openskyframe/openskyframe",
    `Description: OpenSkyframe household server ${version}`,
    " The OpenSkyframe server for one household, with the Node runtime it runs on,",
    " started at boot by systemd as an unprivileged account.",
    "",
  ].join("\n");
}

/**
 * Where each file the package installs comes from in packaging/, and its mode. The update loop, which the update
 * script sources, goes beside the install step.
 */
const installed: readonly [string, string, number][] = [
  ["server/openskyframe.service", "usr/lib/systemd/system/openskyframe.service", 0o644],
  ["server/openskyframe.env", "etc/openskyframe/openskyframe.env", 0o644],
  ["server/openskyframe", "usr/bin/openskyframe", 0o755],
  ["server/openskyframe-setup", "usr/sbin/openskyframe-setup", 0o755],
  ["server/openskyframe-update", "usr/sbin/openskyframe-update", 0o755],
  ["update-loop.sh", "usr/lib/openskyframe/update-loop.sh", 0o644],
  ["server/install-step", "usr/lib/openskyframe/install-step", 0o755],
];

function directorySize(path: string): number {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.size;
  return (readdirRecursive(path)).reduce((total, entry) => total + statSync(join(path, entry)).size, 0);
}

function readdirRecursive(path: string) {
  return execFileSync("find", [path, "-type", "f", "-printf", "%P\n"], { encoding: "utf8" }).split("\n").filter(Boolean);
}

/** Builds the package into the output directory and returns its path. */
export function buildServerPackage({ tree, archive, checksums, output }: { tree: string; archive: string; checksums: string; output: string }) {
  const architecture = verifiedNodeArchive(readFileSync(archive), basename(archive), readFileSync(checksums, "utf8"));
  const version = releaseTreeVersion(tree);
  const root = mkdtempSync(join(tmpdir(), "openskyframe-server-package-"));
  try {
    const prefix = join(root, "usr", "lib", "openskyframe");
    mkdirSync(join(prefix, "node", "bin"), { recursive: true });
    const top = basename(archive).replace(/\.tar\.xz$/, "");
    // The Node binary and its licence alone: no npm, npx or corepack, and no headers.
    execFileSync("tar", ["-xJf", archive, "-C", join(prefix, "node"), "--strip-components=1", "--no-same-owner",
      `${top}/bin/node`, `${top}/LICENSE`]);
    cpSync(tree, join(prefix, "app"), { recursive: true });
    for (const [from, to, mode] of installed) {
      mkdirSync(dirname(join(root, to)), { recursive: true });
      cpSync(join(packaging, from), join(root, to));
      chmodSync(join(root, to), mode);
    }
    const documentation = join(root, "usr", "share", "doc", "openskyframe");
    mkdirSync(documentation, { recursive: true });
    cpSync(join(tree, "LICENSE"), join(documentation, "copyright"));
    cpSync(join(prefix, "node", "LICENSE"), join(documentation, "node-LICENSE"));
    const control = join(root, "DEBIAN");
    mkdirSync(control);
    for (const script of ["postinst", "prerm", "postrm"]) {
      cpSync(join(commands, script), join(control, script));
      chmodSync(join(control, script), 0o755);
    }
    writeFileSync(join(control, "conffiles"), "/etc/openskyframe/openskyframe.env\n");
    const installedSize = Math.ceil(directorySize(join(root, "usr")) / 1024) + 1;
    writeFileSync(join(control, "control"), controlFile({ version, architecture, installedSize }));
    execFileSync("find", [root, "-type", "d", "-exec", "chmod", "0755", "{}", "+"]);
    mkdirSync(output, { recursive: true });
    const file = join(output, `openskyframe_${packageVersion(version)}_${architecture}.deb`);
    execFileSync("dpkg-deb", ["--root-owner-group", "-Zxz", "--build", root, file], { stdio: ["ignore", "ignore", "inherit"] });
    return { file, version, architecture };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
