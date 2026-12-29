// The About page: the running version, the licence, the notices and the address of the source of exactly that version,
// as AGPL-3.0's promise to network users asks. It is served only to a paired wall display and to a signed-in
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

/** The notices file as the server found it: its text, or that there is none, or that there is one it could not read. */
type NoticesFile = { state: "read"; text: string } | { state: "absent" | "unreadable" };

/**
 * The notices file at the root of the application tree this server runs from, beside its source directory, which a
 * release carries. A source directory holds none. A file that cannot be read does not stop the server: the page says so.
 */
export function readNotices(tree: URL = new URL("..", import.meta.url)): NoticesFile {
  try {
    return { state: "read", text: readFileSync(new URL("NOTICES", tree), "utf8") };
  } catch (error) {
    return { state: error instanceof Error && "code" in error && error.code === "ENOENT" ? "absent" : "unreadable" };
  }
}

/** The notices as the page shows them, or why it shows none. */
function noticesShown(notices: NoticesFile) {
  if (notices.state === "read") return `<div class="notices">${escapeHtml(notices.text)}</div>`;
  return notices.state === "absent"
    ? "<p>This build holds no notices file. Each release carries one, with the licences of everything it distributes.</p>"
    : "<p>This build's notices file could not be read.</p>";
}

/**
 * The About page. At a paired wall display (`wall`) it is a wall page that leads back to the calendar view its address
 * carries and leaves for the disconnected calendar when the server is lost. It names the source's address without
 * linking it, as a kiosk has no way back from another site (as ruled on 2026-12-27). Anywhere else the page links the
 * source, leads back to administration and carries no script.
 */
export function aboutPage(
  { version, buildIdentity, notices, wall }: {
    version: string; buildIdentity: string | undefined; notices: NoticesFile; wall?: { view: CarriedCalendarView };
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
    ${wall ? "" : `<p><a href="${escapeHtml(source)}">Get the source of this version</a></p>`}
    ${unnamed}
    <h2>Notices</h2>
    ${noticesShown(notices)}
    <p class="actions">${wall
      ? `<a href="${escapeHtml(carriedCalendarUrl(wall.view))}">Return to calendar</a>`
      : '<a href="/admin">Return to administration</a>'}</p>`, wall ? wallScriptPath : undefined);
}
