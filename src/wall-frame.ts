// The wall frame: how a main screen of the wall display is arranged inside the one page shell. It has a place for
// the navigation bar at the top or the bottom, four places for regions around the centre, and the centre, which holds
// the screen's own content: the calendar, or another part of OpenSkyframe. Its rules are in the one stylesheet.
import { pageDocument, revealedWithoutScripts } from "./page-shell.ts";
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
  /** The stylesheet's whole text, given only for the disconnected calendar page (see `pageDocument`). */
  styles?: string;
};

/** The centre's id, which the skip link leads to. */
export const centreId = "centre";

export function wallFramePage(
  { title, centre, navigation, regions = {}, script = wallScript, guardLiveView = false, styles }: WallFrame,
) {
  // The document order is the order the frame is seen in, after a skip link to the centre: a top bar, the top
  // region, the left region, the centre, the right region, the bottom region, a bottom bar.
  const bar = (position: "top" | "bottom") => navigation?.position === position ? navigation.markup : "";
  const before = [bar("top"), regions.top, regions.left].join("");
  const after = [regions.right, regions.bottom, bar("bottom")].join("");
  return pageDocument({
    title, layout: "wall-calendar", styles,
    head: guardLiveView ? revealedWithoutScripts("page") : "",
    body: `
  <a class="skip-link" href="#${centreId}">Skip to main content</a>${before}<main id="${centreId}"${guardLiveView ? " hidden" : ""}>${centre}</main>${after}
  <script>${script}</script>
`,
  });
}
