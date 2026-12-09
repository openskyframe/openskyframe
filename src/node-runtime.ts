import { applicationVersion } from "./application-version.ts";

/**
 * The Node versions the server and every command run on: at or above the minimum, below the next major after the
 * pinned Node 24 (ADR-0016). It is the package manifest's `engines.node`, held here because an installation ships the
 * source directory without the manifest. A test holds the two equal, and the pinned version in .node-version inside.
 */
export const supportedNodeRange = ">=22.18.0 <25";

const minimum = [22, 18, 0] as const;
const belowMajor = 25;

/**
 * Why OpenSkyframe refuses to run on a Node version, such as `process.versions.node`, naming that version and the
 * supported range; nothing when the version is inside the range.
 */
export function nodeVersionRefusal(nodeVersion: string, version: string = applicationVersion): string | undefined {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(nodeVersion)?.slice(1).map(Number);
  const supported = parts !== undefined && parts[0] < belowMajor && compare(parts, minimum) >= 0;
  return supported ? undefined : `OpenSkyframe ${version} cannot run on Node ${nodeVersion}: it runs on Node ${supportedNodeRange}.`;
}

function compare(a: readonly number[], b: readonly number[]) {
  for (let index = 0; index < b.length; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}
