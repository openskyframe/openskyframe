// The wall frame: how a main screen of the wall display is arranged inside the one page shell. It has a place for
// the navigation bar at the top or the bottom, four places for regions around the centre, and the centre, which holds
// the screen's own content: the calendar, or another part of OpenSkyframe. Its rules are in the one stylesheet.
import { pageDocument, revealedWithoutScripts, stylesheetFirst } from "./page-shell.ts";
import type { RegionName } from "./wall-layout.ts";
import { wallScript } from "./wall-view.ts";

export type WallFrame = {
  title: string;
  /** The screen's own content, which the frame puts in its centre. */
  centre: string;
  navigation?: { position: "top" | "bottom"; markup: string };
  /** The regions that are on, as the layout module renders them (`wallRegions`). */
  regions?: Partial<Record<RegionName, string>>;
  /** The script the page runs: the live wall pages' script unless the page is the disconnected calendar page. */
  script?: string;
  /** Serves the centre hidden for the script to reveal, and reveals it without scripts. */
  guardLiveView?: boolean;
  /** On a page whose centre is served hidden: what its head has for a script that fails to reveal it (`calendarFallback`). */
  fallback?: string;
  /** The stylesheet's whole text, given only for the disconnected calendar page (see `pageDocument`). */
  styles?: string;
};

/** The centre's id, which the skip link leads to. */
export const centreId = "centre";

/** What a frame holds, without the page and its skip link: the page's own, or the calendar behind an event panel. */
export function wallFrameContents(
  { centre, navigation, regions = {}, guardLiveView = false }: Pick<WallFrame, "centre" | "navigation" | "regions" | "guardLiveView">,
) {
  // The document order is the order the frame is seen in, after a skip link to the centre: a top bar, the top
  // region, the left region, the centre, the right region, the bottom region, a bottom bar.
  const bar = (position: "top" | "bottom") => navigation?.position === position ? navigation.markup : "";
  const before = [bar("top"), regions.top, regions.left].join("");
  const after = [regions.right, regions.bottom, bar("bottom")].join("");
  // The centre takes focus from the skip link, and never from Tab. With regions it scrolls what it holds, and Firefox
  // would otherwise give it a stop of its own only while it has more to scroll than it shows: the skip link, which
  // takes a place at the top of the frame while it has focus, can make it so, and as Tab left the skip link the centre
  // lost the focus it had just been given, leaving focus nowhere (#306). Tab reaches each control the centre holds and
  // scrolls it into sight; the skip link leads to the centre, and the arrow keys then scroll it.
  const centreAttributes = ` id="${centreId}" tabindex="-1"${guardLiveView ? " hidden" : ""}`;
  return `${before}<main${centreAttributes}>${centre}</main>${after}`;
}

export function wallFramePage({ title, script = wallScript, styles, fallback = "", ...frame }: WallFrame) {
  return pageDocument({
    title, layout: "wall-calendar", styles,
    // The disconnected calendar page carries its styles, and waits for no stylesheet.
    head: frame.guardLiveView ? (styles === undefined ? `<script>${stylesheetFirst}</script>` : "") + revealedWithoutScripts("page") + fallback : "",
    body: `
  <a class="skip-link" href="#${centreId}">Skip to main content</a>${wallFrameContents(frame)}
  <script>${script}</script>
`,
  });
}
