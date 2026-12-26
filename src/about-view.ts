// The About page: the running version, the licence, the notices and a link to the source of exactly that version, as
// AGPL-3.0's promise to network users asks. It is served only to a paired wall display and to a signed-in
// administrator, and shows nothing about the household (as ruled on 2026-12-25).
import { readFileSync } from "node:fs";
import { adminPage, escapeHtml } from "./admin-view.ts";
import { aboutPath, carriedCalendarUrl, wallScriptPath, type CarriedCalendarView } from "./browser/wall-addresses.ts";
import { wallHooks } from "./browser/wall-markup.ts";

export { aboutPath };

/** Where the source of every version is published. */
export const sourceRepository = "https://github.com/openskyframe/openskyframe";

/** The marker a development build's version ends with: any build not assembled from a version tag. */
const developmentMarker = "-dev";

/** The licence the application is distributed under, as the page names it. */
const licence = "GNU Affero General Public License, version 3 only (AGPL-3.0-only)";

/**
 * The address of the source of exactly the running version: a release's, named in the repository by v and its
 * version, or a development build's commit, its build identity. A development build given no build identity names neither, and leads to the repository.
 */
export function sourceAddress(version: string, buildIdentity: string | undefined) {
  if (!version.endsWith(developmentMarker)) return `${sourceRepository}/tree/v${encodeURIComponent(version)}`;
  return buildIdentity ? `${sourceRepository}/tree/${encodeURIComponent(buildIdentity)}` : sourceRepository;
}

/**
 * The notices file at the root of the application tree this server runs from, beside its source directory, which a
 * release carries. A source directory holds none.
 */
export function readNotices(tree: URL = new URL("..", import.meta.url)) {
  try {
    return readFileSync(new URL("NOTICES", tree), "utf8");
  } catch {
    return undefined;
  }
}

/**
 * The About page. At a paired wall display (`wall`) it is a wall page that leads back to the calendar view its address
 * carries and leaves for the disconnected calendar when the server is lost; anywhere else it leads back to
 * administration and carries no script.
 */
export function aboutPage(
  { version, buildIdentity, notices, wall }: {
    version: string; buildIdentity: string | undefined; notices: string | undefined; wall?: { view: CarriedCalendarView };
  },
) {
  const source = sourceAddress(version, buildIdentity);
  const unnamed = version.endsWith(developmentMarker) && !buildIdentity
    ? "<p>This development build was given no build identity, so the commit it was made from is not known.</p>" : "";
  return adminPage("About OpenSkyframe", `
    <dl class="about"${wall ? ` ${wallHooks.aboutPage}` : ""}>
      <dt>Version</dt>
      <dd>${escapeHtml(version)}</dd>
      <dt>Licence</dt>
      <dd>${licence}</dd>
      <dt>Source</dt>
      <dd>${escapeHtml(source)}</dd>
    </dl>
    <p><a href="${escapeHtml(source)}">Get the source of this version</a></p>
    ${unnamed}
    <h2>Notices</h2>
    ${notices === undefined
      ? "<p>This build holds no notices file. Each release carries one, with the licences of everything it distributes.</p>"
      : `<div class="notices">${escapeHtml(notices)}</div>`}
    <p class="actions">${wall
      ? `<a href="${escapeHtml(carriedCalendarUrl(wall.view))}">Return to calendar</a>`
      : '<a href="/admin">Return to administration</a>'}</p>`, wall ? wallScriptPath : undefined);
}
