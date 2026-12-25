/**
 * The one entry point of the package builds (#354): builds the native server package (packaging/server-package.ts)
 * and the packaged client (packaging/client-package.ts) for one architecture, from one release tree assembled from
 * the checkout (packaging/release-tree.ts) and the exact Node runtime pinned in `.node-version`, downloaded from
 * nodejs.org and used only when its SHA-256 checksum is the one nodejs.org publishes for it. CI and the release
 * workflow both build with it.
 *
 * Usage: node packaging/packages.ts <output directory> --architecture amd64|arm64 [--version-tag vX.Y.Z]
 *          [--commit <commit>] [--only server|client] [--test-patch <patch>]
 *
 * With a version tag the packages carry the version the tag gives; without one they are development builds. The
 * build identity is the commit given, or else the one checked out. --only builds one of the two packages. A test patch,
 * one of packaging/test-patches/, is applied to a copy of the source before the release tree is assembled, to make a
 * test-only build with an injected fault: it is for the server package alone, and its version tag must carry a
 * pre-release, so that it is never versioned as a release. Building needs `tar`, `dpkg-deb` and, for a test patch, `git`.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildClientPackage } from "./client-package.ts";
import { assembleReleaseTree, AssemblyRefused, checkedOutCommit } from "./release-tree.ts";
import { buildServerPackage, type DebianArchitecture, nodeArchitectures, nodeArchiveName, PackageRefused, pinnedNodeVersion } from "./server-package.ts";
import { versionTagRefusal } from "./version.ts";

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const testPatches = join(repository, "packaging", "test-patches");
const usage = "Usage: node packaging/packages.ts <output directory> --architecture amd64|arm64 [--version-tag vX.Y.Z] "
  + "[--commit <commit>] [--only server|client] [--test-patch <patch>]";

export interface PackageBuildRequest {
  output: string;
  architecture: DebianArchitecture;
  versionTag?: string;
  /** The version the tag gives, or undefined for a development build. */
  version?: string;
  commit?: string;
  packages: readonly ("server" | "client")[];
  testPatch?: string;
}

/** The build the arguments ask for, or the reason they are refused. An option given empty counts as not given. */
export function packageBuildRequest(args: readonly string[]): PackageBuildRequest | string {
  const [output, ...options] = args;
  if (!output || output.startsWith("--")) return usage;
  const given = new Map<string, string>();
  for (let index = 0; index < options.length; index += 2) {
    const [flag, value] = [options[index] as string, options[index + 1]];
    if (value === undefined || given.has(flag)) return usage;
    if (!["--architecture", "--version-tag", "--commit", "--only", "--test-patch"].includes(flag)) return usage;
    if (value) given.set(flag, value);
  }
  const architecture = given.get("--architecture");
  if (!architecture || !Object.hasOwn(nodeArchitectures, architecture)) return usage;
  const only = given.get("--only");
  if (only !== undefined && only !== "server" && only !== "client") return usage;
  const versionTag = given.get("--version-tag");
  if (versionTag !== undefined) {
    const refusal = versionTagRefusal(versionTag);
    if (refusal) return refusal;
  }
  const testPatch = given.get("--test-patch");
  if (testPatch !== undefined) {
    if (only !== "server") return "A test patch changes the server alone: give --only server with it.";
    if (!versionTag?.includes("-")) return "A test build is never versioned as a release: give it a version tag with a pre-release, such as v0.1.0-ci.4-failing-migration.";
    if (basename(testPatch) !== testPatch || !existsSync(join(testPatches, testPatch))) return `${testPatch} is not a test patch in packaging/test-patches/.`;
  }
  return {
    output: resolve(output), architecture: architecture as DebianArchitecture, versionTag, version: versionTag?.slice(1),
    commit: given.get("--commit"), packages: only ? [only] : ["server", "client"], testPatch,
  };
}

async function download(url: string, path: string) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const reply = await fetch(url);
      if (!reply.ok) throw new PackageRefused(`${url} answered ${reply.status}.`);
      writeFileSync(path, Buffer.from(await reply.arrayBuffer()));
      return;
    } catch (error) {
      if (attempt === 3) throw error instanceof PackageRefused ? error : new PackageRefused(`${url} could not be downloaded: ${String(error)}`);
    }
  }
}

/** Builds the packages asked for into the output directory, and returns each package's path. */
export async function buildPackages({ output, architecture, versionTag, commit, packages, testPatch }: PackageBuildRequest) {
  const work = mkdtempSync(join(tmpdir(), "openskyframe-packages-"));
  try {
    const nodeVersion = pinnedNodeVersion();
    const published = `https://nodejs.org/dist/v${nodeVersion}`;
    const nodeArchive = join(work, nodeArchiveName(nodeVersion, architecture));
    const nodeChecksums = join(work, "SHASUMS256.txt");
    await download(`${published}/${basename(nodeArchive)}`, nodeArchive);
    await download(`${published}/SHASUMS256.txt`, nodeChecksums);

    // The source the tree is assembled from: the checkout, or a copy of what assembly reads with the test patch applied.
    let source = repository;
    if (testPatch) {
      source = join(work, "source");
      mkdirSync(source);
      for (const path of ["src", "LICENSE", "package.json"]) cpSync(join(repository, path), join(source, path), { recursive: true });
      execFileSync("git", ["apply", join(testPatches, testPatch)], { cwd: source });
    }
    const tree = join(work, "tree");
    assembleReleaseTree({ source, destination: tree, versionTag, commit: commit ?? checkedOutCommit(repository) });

    mkdirSync(output, { recursive: true });
    const built: string[] = [];
    if (packages.includes("server")) {
      built.push(buildServerPackage({ tree, archive: nodeArchive, checksums: nodeChecksums, output }).file);
    }
    if (packages.includes("client")) {
      built.push(buildClientPackage({ tree, output, architecture, nodeArchive, nodeChecksums }).path);
    }
    return built;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const request = packageBuildRequest(process.argv.slice(2));
  if (typeof request === "string") {
    console.error(request);
    process.exit(request === usage ? 2 : 1);
  }
  try {
    for (const path of await buildPackages(request)) {
      console.log(`Built ${basename(path)} with Node ${pinnedNodeVersion()}, checked against its published checksum: ${path}`);
    }
  } catch (error) {
    if (!(error instanceof AssemblyRefused || error instanceof PackageRefused)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
