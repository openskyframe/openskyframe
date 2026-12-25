/**
 * The version grammar and the package version mapping, as packaging/update-loop.sh declares them once for every
 * packaging script and build (#354): a version is X.Y.Z with an optional "-" pre-release and never "+", a version tag
 * is "v" followed by a version, and a package's version has "~" wherever the version has "-", so that a pre-release
 * sorts before its release. The update scripts read the declaration where they source the loop; the release tree, the
 * package builds and the release workflow read it here.
 *
 * Usage: node packaging/version.ts <version tag> [--package]
 *
 * Prints the version the tag gives, or with --package the version of the packages that carry it, or refuses the tag.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const declaration = readFileSync(new URL("./update-loop.sh", import.meta.url), "utf8");

function declared(name: string) {
  const value = new RegExp(`^${name}='([^']+)'$`, "m").exec(declaration)?.[1];
  if (value === undefined) throw new Error(`packaging/update-loop.sh does not declare ${name}.`);
  return value;
}

/** The grammar of a version, as an extended regular expression for the whole of it. */
export const versionGrammar = declared("version_grammar");
const versionSeparator = declared("version_separator");
const packageVersionSeparator = declared("package_version_separator");
const wholeVersion = new RegExp(`^(?:${versionGrammar})$`);

export function isVersion(text: string) {
  return wholeVersion.test(text);
}

/** Why a version tag gives no version, or undefined when it gives one. */
export function versionTagRefusal(tag: string) {
  if (tag.includes("+")) return `A version never contains +, and the version tag ${tag} does.`;
  if (!tag.startsWith("v") || !isVersion(tag.slice(1))) return `The version tag ${tag} is not v followed by a version, such as v1.4.2 or v1.4.2-rc.1.`;
  return undefined;
}

/** The version of the packages that carry a version. */
export function packagedVersion(version: string) {
  return version.replaceAll(versionSeparator, packageVersionSeparator);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [tag, ...options] = process.argv.slice(2);
  if (tag === undefined || !(options.length === 0 || (options.length === 1 && options[0] === "--package"))) {
    console.error("Usage: node packaging/version.ts <version tag> [--package]");
    process.exit(2);
  }
  const refusal = versionTagRefusal(tag);
  if (refusal) {
    console.error(refusal);
    process.exit(1);
  }
  const version = tag.slice(1);
  console.log(options.length ? packagedVersion(version) : version);
}
