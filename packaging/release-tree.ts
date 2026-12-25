/**
 * Assembles the release tree: the one copy of a release's application from which the runtime image and the server
 * package are built, so that no two installation paths carry a different application. It holds the server and browser
 * sources, the licence, the notices file, a manifest that makes the sources modules, the version file and the build
 * identity, and nothing else.
 *
 * Usage: node packaging/release-tree.ts <destination> [--version-tag vX.Y.Z] [--commit <commit>]
 *
 * With a version tag the release takes its version from the tag. Without one it is a development build, whose
 * version is the package manifest's with `-dev` appended. A version never contains `+`. The build identity is the
 * commit given, or else the commit checked out in the source directory. An option given empty counts as not given, as
 * a Dockerfile build argument left unset does. The destination must not exist yet: a refused assembly writes nothing.
 * The same commit and version always give the same tree: the same paths, bytes and modes.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const versionFile = "src/application-version.ts";
const buildIdentityFile = "src/build-identity.ts";

export class AssemblyRefused extends Error {}

export interface Assembly {
  /** The checkout the release is assembled from. */
  source: string;
  destination: string;
  versionTag?: string;
  commit?: string;
}

/** Assembles the release tree into its destination and returns the version and the build identity it carries. */
export function assembleReleaseTree({ source, destination, versionTag, commit }: Assembly) {
  const version = versionTag ? taggedVersion(versionTag) : developmentVersion(source);
  const buildIdentity = commit ?? checkedOutCommit(source);
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(buildIdentity)) {
    throw new AssemblyRefused(`The commit ${buildIdentity} is not a full commit name in lowercase hexadecimal.`);
  }
  if (existsSync(destination)) throw new AssemblyRefused(`${destination} exists already: give a destination that does not.`);

  const stamped = new Map([
    [versionFile, stamp(source, versionFile, /^export const applicationVersion = "[^"]*";$/m, `export const applicationVersion = ${JSON.stringify(version)};`)],
    [buildIdentityFile, stamp(source, buildIdentityFile, /^export const assembledBuildIdentity: string \| undefined = [^;\n]*;$/m,
      `export const assembledBuildIdentity: string | undefined = ${JSON.stringify(buildIdentity)};`)],
  ]);
  directory(destination);
  file(join(destination, "LICENSE"), readFileSync(join(source, "LICENSE")));
  file(join(destination, "NOTICES"), notices(version));
  file(join(destination, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  directory(join(destination, "src"));
  for (const path of (readdirSync(join(source, "src"), { recursive: true }) as string[]).map((entry) => `src/${entry}`).sort()) {
    const stat = statSync(join(source, path));
    if (stat.isDirectory()) directory(join(destination, path));
    else if (stat.isFile()) file(join(destination, path), stamped.get(path) ?? readFileSync(join(source, path)));
    else throw new AssemblyRefused(`${path} is neither a file nor a directory.`);
  }
  return { version, buildIdentity };
}

function taggedVersion(tag: string) {
  if (tag.includes("+")) throw new AssemblyRefused(`A version never contains +, and the version tag ${tag} does.`);
  const version = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag)?.[1];
  if (!version) throw new AssemblyRefused(`The version tag ${tag} is not v followed by a version, such as v1.4.2 or v1.4.2-rc.1.`);
  return version;
}

function developmentVersion(source: string) {
  const { version } = JSON.parse(readFileSync(join(source, "package.json"), "utf8")) as { version?: unknown };
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new AssemblyRefused(`The package manifest's version ${String(version)} is not major.minor.patch.`);
  }
  return `${version}-dev`;
}

/** The commit checked out in a git checkout, read from its git directory, since a build stage may have no git. */
function checkedOutCommit(source: string) {
  const refused = new AssemblyRefused("Give the commit the release is assembled from with --commit: the source directory is not a git checkout whose commit can be read.");
  const dotGit = join(source, ".git");
  if (!existsSync(dotGit)) throw refused;
  // In a linked worktree, .git is a file naming the worktree's git directory, which names the common one.
  const gitDirectory = statSync(dotGit).isFile()
    ? resolve(source, /^gitdir: (.+)$/m.exec(readFileSync(dotGit, "utf8"))?.[1] ?? "") : dotGit;
  const commonFile = join(gitDirectory, "commondir");
  const common = existsSync(commonFile) ? resolve(gitDirectory, readFileSync(commonFile, "utf8").trim()) : gitDirectory;
  const head = readFileSync(join(gitDirectory, "HEAD"), "utf8").trim();
  const ref = /^ref: (.+)$/.exec(head)?.[1];
  if (!ref) return head;
  for (const directory of [gitDirectory, common]) {
    if (existsSync(join(directory, ref))) return readFileSync(join(directory, ref), "utf8").trim();
  }
  const packed = join(common, "packed-refs");
  const line = existsSync(packed) ? readFileSync(packed, "utf8").split("\n").find((entry) => entry.endsWith(` ${ref}`)) : undefined;
  if (!line) throw refused;
  return line.split(" ")[0] ?? "";
}

/** A source file with the one line the pattern finds replaced. */
function stamp(source: string, path: string, pattern: RegExp, line: string) {
  const text = readFileSync(join(source, path), "utf8");
  const found = text.match(new RegExp(pattern.source, "gm")) ?? [];
  if (found.length !== 1) throw new AssemblyRefused(`${path} does not hold the one line assembly stamps.`);
  return text.replace(pattern, line);
}

function notices(version: string) {
  return [
    `OpenSkyframe ${version}`,
    "",
    "OpenSkyframe is licensed under the GNU Affero General Public License, version 3 only: see LICENSE.",
    "Its server runs on the built-in modules of Node.js and includes no third-party package.",
    "The notices of the Node.js runtime an installation path carries are added here when that path carries it.",
    "",
  ].join("\n");
}

// Modes are set, not inherited from the checkout or the umask, so that two assemblies give the same tree.
function directory(path: string) {
  mkdirSync(path);
  chmodSync(path, 0o755);
}

function file(path: string, contents: string | Buffer) {
  writeFileSync(path, contents);
  chmodSync(path, 0o644);
}

function readArguments(args: readonly string[]) {
  const [destination, ...options] = args;
  const given: { versionTag?: string; commit?: string } = {};
  if (!destination || destination.startsWith("--")) return undefined;
  for (let index = 0; index < options.length; index += 2) {
    const [flag, value] = [options[index], options[index + 1]];
    if (value === undefined) return undefined;
    if (flag === "--version-tag") given.versionTag = value || undefined;
    else if (flag === "--commit") given.commit = value || undefined;
    else return undefined;
  }
  return { destination: resolve(destination), ...given };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const asked = readArguments(process.argv.slice(2));
  if (!asked) {
    console.error("Usage: node packaging/release-tree.ts <destination> [--version-tag vX.Y.Z] [--commit <commit>]");
    process.exit(2);
  }
  try {
    const source = dirname(dirname(fileURLToPath(import.meta.url)));
    const { version, buildIdentity } = assembleReleaseTree({ source, ...asked });
    console.log(`Assembled OpenSkyframe ${version}, build ${buildIdentity}, in ${asked.destination}.`);
  } catch (error) {
    if (!(error instanceof AssemblyRefused)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
