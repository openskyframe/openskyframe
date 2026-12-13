/**
 * Builds the packaged client's `.deb` for one architecture (ADR-0017): the release tree, the exact pinned Node runtime
 * the client's launcher and setup screen run on, the `openskyframe-client` command and two desktop entries, one that
 * opens the wall display and one that opens the setup screen, and kiosk autostart: its setup command
 * `openskyframe-client-kiosk-autostart`, the kiosk session it turns on, and `openskyframe-client-kiosk-setup`, which
 * reopens the kiosk's setup screen, from packaging/client/. It depends on
 * Debian's Firefox ESR, which it launches and does not ship, on NSS's certutil, which imports the household's
 * certificate authority into the client's own profile, and on what the kiosk session runs: labwc, squeekboard, swayidle,
 * wlopm and wlrctl, which blank the display after idle and wake it, a login session of its own (libpam-systemd) with its
 * session bus, and adduser for the kiosk account.
 *
 * Usage: node packaging/client-package.ts <output directory> --architecture amd64|arm64
 *          [--version-tag vX.Y.Z] [--commit <commit>] [--node-archive <file> --node-checksums <file>]
 *
 * The Node archive is downloaded from nodejs.org unless given, and is used only when its SHA-256 checksum is the one
 * nodejs.org publishes for it, as the server package checks it (packaging/server-package.ts). Building needs `tar` and `dpkg-deb`.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assembleReleaseTree, AssemblyRefused } from "./release-tree.ts";
import { packageVersion, PackageRefused, pinnedNodeVersion, verifiedNodeArchive } from "./server-package.ts";

export const clientPackageName = "openskyframe-client";
/** Where the package installs the client's files. */
export const clientInstallDirectory = `/usr/lib/${clientPackageName}`;

/** The kiosk session's files and the maintainer scripts, as the package installs them. */
const kioskFiles = join(dirname(fileURLToPath(import.meta.url)), "client");

const nodeArchitectures = { amd64: "x64", arm64: "arm64" } as const;
export type DebianArchitecture = keyof typeof nodeArchitectures;

/** The package's control file. */
export function clientControl(version: string, architecture: DebianArchitecture, installedKiB: number) {
  return [
    `Package: ${clientPackageName}`,
    `Version: ${packageVersion(version)}`,
    `Architecture: ${architecture}`,
    "Maintainer: OpenSkyframe project <https://github.com/openskyframe/openskyframe/issues>",
    `Installed-Size: ${installedKiB}`,
    "Depends: firefox-esr, libnss3-tools, adduser, labwc, squeekboard, swayidle, wlopm, wlrctl, libpam-systemd, dbus-user-session",
    "Section: misc",
    "Priority: optional",
    "Homepage: https://github.com/openskyframe/openskyframe",
    `Description: OpenSkyframe packaged client ${version}`,
    " Makes this machine a wall display of a separate OpenSkyframe server: it opens the server's",
    " wall page full-screen in Debian's Firefox ESR, in a profile of its own. Its setup screen asks",
    " for the server's HTTPS address and, when needed, the household's certificate authority file.",
    " Kiosk autostart, off until openskyframe-client-kiosk-autostart turns it on, boots the machine",
    " straight into the wall display in labwc, with an on-screen keyboard, and blanks the display",
    " after an idle time chosen on the setup screen.",
    "",
  ].join("\n");
}

/** The file name nodejs.org publishes the Linux archive of a Node version under, for an architecture. */
export function nodeArchiveName(version: string, architecture: DebianArchitecture) {
  return `node-v${version}-linux-${nodeArchitectures[architecture]}.tar.xz`;
}

async function download(url: string) {
  const reply = await fetch(url);
  if (!reply.ok) throw new AssemblyRefused(`${url} answered ${reply.status}.`);
  return Buffer.from(await reply.arrayBuffer());
}

function directory(path: string) {
  mkdirSync(path, { recursive: true });
  chmodSync(path, 0o755);
}

function file(path: string, contents: string | Buffer, mode = 0o644) {
  directory(dirname(path));
  writeFileSync(path, contents);
  chmodSync(path, mode);
}

function desktopEntry(name: string, comment: string, exec: string) {
  return ["[Desktop Entry]", "Type=Application", `Name=${name}`, `Comment=${comment}`, `Exec=${exec}`, "Terminal=false", "Categories=Utility;", ""].join("\n");
}

export interface ClientPackageBuild {
  source: string;
  output: string;
  architecture: DebianArchitecture;
  versionTag?: string;
  commit?: string;
  nodeArchive?: string;
  nodeChecksums?: string;
}

/** Builds the package into the output directory and returns its path and version. */
export async function buildClientPackage({ source, output, architecture, versionTag, commit, nodeArchive, nodeChecksums }: ClientPackageBuild) {
  const nodeVersion = pinnedNodeVersion();
  const archiveName = nodeArchiveName(nodeVersion, architecture);
  const published = `https://nodejs.org/dist/v${nodeVersion}`;
  const archive = nodeArchive ? readFileSync(nodeArchive) : await download(`${published}/${archiveName}`);
  const checksums = nodeChecksums ? readFileSync(nodeChecksums, "utf8") : (await download(`${published}/SHASUMS256.txt`)).toString("utf8");
  verifiedNodeArchive(archive, archiveName, checksums, nodeVersion);

  const work = mkdtempSync(join(tmpdir(), "openskyframe-client-package-"));
  try {
    const root = join(work, "root");
    const installed = join(root, clientInstallDirectory.slice(1));
    directory(installed);
    const { version } = assembleReleaseTree({ source, destination: join(installed, "app"), versionTag, commit });

    // The Node runtime: its program and its licence, and not npm, which the client never runs.
    const unpacked = join(work, "node");
    mkdirSync(unpacked);
    writeFileSync(join(work, archiveName), archive);
    const top = archiveName.replace(/\.tar\.xz$/, "");
    execFileSync("tar", ["-xJf", join(work, archiveName), "-C", unpacked, `${top}/bin/node`, `${top}/LICENSE`]);
    file(join(installed, "node", "bin", "node"), readFileSync(join(unpacked, top, "bin", "node")), 0o755);
    file(join(installed, "node", "LICENSE"), readFileSync(join(unpacked, top, "LICENSE")));

    file(join(root, "usr", "bin", clientPackageName), [
      "#!/bin/sh",
      `exec ${clientInstallDirectory}/node/bin/node ${clientInstallDirectory}/app/src/client/launcher.ts "$@"`,
      "",
    ].join("\n"), 0o755);
    file(join(root, "usr", "share", "applications", `${clientPackageName}.desktop`),
      desktopEntry("OpenSkyframe wall display", "Open this wall display full-screen", clientPackageName));
    file(join(root, "usr", "share", "applications", `${clientPackageName}-setup.desktop`),
      desktopEntry("OpenSkyframe wall display setup", "Change the server address this wall display opens", `${clientPackageName} --setup`));
    // Kiosk autostart: its setup command, the command that reopens the kiosk's setup screen, the kiosk session's unit,
    // its programs and labwc's configuration for it.
    for (const command of ["openskyframe-client-kiosk-autostart", "openskyframe-client-kiosk-setup"]) {
      file(join(root, "usr", "sbin", command), readFileSync(join(kioskFiles, command)), 0o755);
    }
    file(join(root, "usr", "lib", "systemd", "system", "openskyframe-client-kiosk.service"), readFileSync(join(kioskFiles, "openskyframe-client-kiosk.service")));
    for (const program of ["kiosk-session", "kiosk-client", "kiosk-idle", "kiosk-window", "display-power"]) file(join(installed, program), readFileSync(join(kioskFiles, program)), 0o755);
    for (const configuration of ["rc.xml", "menu.xml", "autostart"]) file(join(installed, "kiosk", configuration), readFileSync(join(kioskFiles, "kiosk", configuration)));
    for (const script of ["postinst", "prerm", "postrm"]) file(join(root, "DEBIAN", script), readFileSync(join(kioskFiles, script)), 0o755);
    const notices = `${readFileSync(join(installed, "app", "NOTICES"), "utf8")}\nThis package carries Node.js ${nodeVersion}, whose licence is in ${clientInstallDirectory}/node/LICENSE.\n`;
    file(join(root, "usr", "share", "doc", clientPackageName, "copyright"), notices);

    const installedKiB = Math.ceil(Number(execFileSync("du", ["-s", "-k", "--apparent-size", join(root, "usr")], { encoding: "utf8" }).split("\t")[0]));
    file(join(root, "DEBIAN", "control"), clientControl(version, architecture, installedKiB));
    directory(join(root, "DEBIAN"));
    mkdirSync(output, { recursive: true });
    const built = join(output, `${clientPackageName}_${packageVersion(version)}_${architecture}.deb`);
    execFileSync("dpkg-deb", ["--root-owner-group", "-Zxz", "--build", root, built], { stdio: ["ignore", "ignore", "inherit"] });
    return { path: built, version };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function readArguments(args: readonly string[]) {
  const [output, ...options] = args;
  if (!output || output.startsWith("--")) return undefined;
  const given = new Map<string, string>();
  for (let index = 0; index < options.length; index += 2) {
    const [flag, value] = [options[index] as string, options[index + 1]];
    if (value === undefined || given.has(flag)) return undefined;
    if (!["--architecture", "--version-tag", "--commit", "--node-archive", "--node-checksums"].includes(flag)) return undefined;
    given.set(flag, value);
  }
  const architecture = given.get("--architecture");
  if (architecture !== "amd64" && architecture !== "arm64") return undefined;
  if (given.has("--node-archive") !== given.has("--node-checksums")) return undefined;
  return {
    output: resolve(output), architecture, versionTag: given.get("--version-tag") || undefined, commit: given.get("--commit") || undefined,
    nodeArchive: given.get("--node-archive"), nodeChecksums: given.get("--node-checksums"),
  } as const;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const asked = readArguments(process.argv.slice(2));
  if (!asked) {
    console.error("Usage: node packaging/client-package.ts <output directory> --architecture amd64|arm64 [--version-tag vX.Y.Z] [--commit <commit>] [--node-archive <file> --node-checksums <file>]");
    process.exit(2);
  }
  try {
    const source = dirname(dirname(fileURLToPath(import.meta.url)));
    const { path, version } = await buildClientPackage({ source, ...asked });
    console.log(`Built the OpenSkyframe packaged client ${version} for ${asked.architecture}: ${path}`);
  } catch (error) {
    if (!(error instanceof AssemblyRefused || error instanceof PackageRefused)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
