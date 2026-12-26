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
 * It is built through packaging/packages.ts, the one entry point of the package builds, from a release tree and the
 * pinned Node's archive, which is used only when its SHA-256 checksum is the one nodejs.org publishes for it, as the
 * server package checks it (packaging/server-package.ts). Building needs `tar` and `dpkg-deb`.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type DebianArchitecture, nodeArchiveName, packageVersion, pinnedNodeVersion, releaseTreeVersion, verifiedNodeArchive } from "./server-package.ts";

export const clientPackageName = "openskyframe-client";
/** Where the package installs the client's files. */
export const clientInstallDirectory = `/usr/lib/${clientPackageName}`;

/** The kiosk session's files and the maintainer scripts, as the package installs them. */
const kioskFiles = join(dirname(fileURLToPath(import.meta.url)), "client");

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
  /** The release tree the package carries. */
  tree: string;
  output: string;
  architecture: DebianArchitecture;
  /** The pinned Node's archive for the architecture, and the checksum file nodejs.org publishes beside it. */
  nodeArchive: string;
  nodeChecksums: string;
}

/** Builds the package into the output directory and returns its path and version. */
export function buildClientPackage({ tree, output, architecture, nodeArchive, nodeChecksums }: ClientPackageBuild) {
  const nodeVersion = pinnedNodeVersion();
  const archiveName = nodeArchiveName(nodeVersion, architecture);
  const archive = readFileSync(nodeArchive);
  verifiedNodeArchive(archive, archiveName, readFileSync(nodeChecksums, "utf8"), nodeVersion);
  const version = releaseTreeVersion(tree);

  const work = mkdtempSync(join(tmpdir(), "openskyframe-client-package-"));
  try {
    const root = join(work, "root");
    const installed = join(root, clientInstallDirectory.slice(1));
    directory(installed);
    cpSync(tree, join(installed, "app"), { recursive: true });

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
