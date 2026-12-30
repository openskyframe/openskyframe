// The paths of the addresses the server serves. Each is a fixed text of the source: what an address is about, such as
// an event or a date, is in its query, so no path holds anything of the household, a pairing code or a token.
import { displayAppearancePath, displayIdlePath, passwordChangePath } from "./admin-view.ts";
import { backupPaths } from "./backup-view.ts";
import * as wallAddresses from "./browser/wall-addresses.ts";
import { choresPaths } from "./chores.ts";
import { diagnosticsPaths } from "./diagnostics-fields.ts";
import { healthPath } from "./health.ts";
import { profilesPaths } from "./household-profiles.ts";
import { restoredPaths } from "./restore-view.ts";
import { stylesheetPath } from "./stylesheet.ts";
import { wallLayoutPaths } from "./wall-layout.ts";
import { wallPinPaths } from "./wall-pin.ts";

/** Every path the server serves, the wall's by being a text that begins with a slash in the module that declares them. */
export const servedPaths: ReadonlySet<string> = new Set([
  "/", "/setup", "/sign-in", "/sign-out", "/admin", "/admin/calendar", "/admin/displays", "/admin/displays/revoke",
  displayAppearancePath, displayIdlePath, passwordChangePath, healthPath, stylesheetPath,
  ...[backupPaths, choresPaths, diagnosticsPaths, profilesPaths, restoredPaths, wallLayoutPaths, wallPinPaths].flatMap((paths) => Object.values(paths)),
  ...Object.values(wallAddresses).filter((value) => typeof value === "string").filter((value) => value.startsWith("/")),
]);

/**
 * The path of a request as the log may show it. A browser can ask for any address, so one the server does not serve can
 * hold any text, line breaks included: it is named by one fixed word.
 */
export function loggedPath(address: string | undefined) {
  const path = URL.parse(address ?? "", "https://server.invalid")?.pathname;
  return path !== undefined && servedPaths.has(path) ? path : "not-served";
}
