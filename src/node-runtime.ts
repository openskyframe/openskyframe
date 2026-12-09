import { applicationVersion } from "./application-version.ts";

/**
 * The Node versions the server and every command run on: at or above the minimum, below the next major after the
 * pinned Node 24 (ADR-0016). It is the package manifest's `engines.node`, held here because an installation ships the
 * source directory without the manifest. A test holds the two equal, and the pinned version in .node-version inside.
 * The bounds the check compares with are read from this text, so the range is stated once.
 */
export const supportedNodeRange = ">=22.18.0 <25";

const [minimumVersion, firstUnsupportedMajor] = (() => {
  const bounds = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)$/.exec(supportedNodeRange)?.slice(1).map(Number);
  if (bounds?.length !== 4) throw new Error("The supported Node range is not written as >=major.minor.patch <major.");
  return [bounds.slice(0, 3), bounds[3] as number] as const;
})();

/**
 * Why OpenSkyframe refuses to run on a Node version, such as `process.versions.node`, naming that version and the
 * supported range; nothing when the version is inside the range, or when there is no version to check, as when a test
 * drives an entry point's function without one.
 */
export function nodeVersionRefusal(nodeVersion: string | undefined, version: string = applicationVersion): string | undefined {
  if (nodeVersion === undefined) return undefined;
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(nodeVersion)?.slice(1).map(Number);
  const supported = parts !== undefined && (parts[0] as number) < firstUnsupportedMajor && compare(parts, minimumVersion) >= 0;
  return supported ? undefined : `OpenSkyframe ${version} cannot run on Node ${nodeVersion}: it runs on Node ${supportedNodeRange}.`;
}

function compare(a: readonly number[], b: readonly number[]) {
  for (let index = 0; index < b.length; index += 1) {
    if (a[index] !== b[index]) return (a[index] as number) - (b[index] as number);
  }
  return 0;
}
