// The lists widget (#174) where only a browser can show it: in the narrowest side region, with a heading that takes more
// than one line (#454), in the light and the dark theme and in the two fonts a wall display is most often drawn in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultRegions, prepareWallLayout } from "../../src/wall-layout.ts";
import type { WidgetSize } from "../../src/wall-widgets.ts";
import { withDatabase } from "../recorded-household.ts";
import { assertKeyboardReachesEveryControl } from "./page-semantics.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";
import { endsInEllipsis, measureWidget, widgetFonts } from "./widget-layout.ts";

// How many lines a heading takes, "Shared list: " and the list's name, and whether it is cut off at the third. The last
// two names are as long as a list's name can be, 80 characters: in several words, and in one that no line holds.
const names = [
  { name: "Food", lines: 1, cut: false },
  { name: "Hardware store", lines: 2, cut: false },
  { name: "Things to pack for the weekend away", lines: 3, cut: false },
  { name: "Things to pack for the weekend away with all the children, the tent and our dogs", lines: 3, cut: true },
  { name: "Abcdefghijklmnopqrstuvwxyz".repeat(4).slice(0, 80), lines: 3, cut: true },
];
const itemCount = 12;
// Each size with its height, how many items it lists, and where "N more" starts under a heading on one line, as it was
// before #454.
const sizes: { size: WidgetSize; region: "left" | "right"; height: number; listed: number; moreTop: number }[] = [
  { size: "small", region: "left", height: 208, listed: 1, moreTop: 140.5 },
  { size: "medium", region: "right", height: 320, listed: 3, moreTop: 252.5 },
  { size: "large", region: "right", height: 544, listed: 7, moreTop: 476.5 },
];

for (const colorScheme of ["light", "dark"] as const) {
  test(`at 1920 by 1080 in the ${colorScheme} theme, in the narrowest side region, a lists widget of each size shows its heading clear of its top edge on one line, two and three, a longer one ending in an ellipsis on the third, with every item it lists and how many more there are, nothing over anything else, in both fonts (#454)`, { timeout: 120_000 }, async (t) => {
    const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { colorScheme, viewport: { width: 1920, height: 1080 } });
    // A list of each name for each size, since a list is shown by one widget.
    const idOf = (at: number, size: WidgetSize) => `list-${at}-${size}`;
    withDatabase(dataDirectory, (database) => {
      for (const [at, { name }] of names.entries()) {
        for (const { size } of sizes) {
          database.prepare("INSERT INTO shared_lists (id, name, revision) VALUES (?, ?, ?)").run(idOf(at, size), name, "first");
          for (let item = 1; item <= itemCount; item++) {
            database.prepare("INSERT INTO shared_list_items (id, list_id, text, position) VALUES (?, ?, ?, ?)").run(`${idOf(at, size)}-${item}`, idOf(at, size), `Item ${item}`, item);
          }
        }
      }
    });
    let wall = paired;
    const problems: string[] = [];
    for (const [at, { name, lines, cut }] of names.entries()) {
      const placed = (region: "left" | "right") => ({
        on: true, size: "narrow" as const,
        placements: sizes.filter((each) => each.region === region).map(({ size }) => ({ type: "lists", size, options: { list: idOf(at, size) } })),
      });
      withDatabase(dataDirectory, (database) => prepareWallLayout(database).storeRegions({ ...defaultRegions, left: placed("left"), right: placed("right") }));
      wall = await replaceWithNewPage(wall, origin + "/wall/calendar?month=2027-06");
      for (const { size, region, height, listed, moreTop } of sizes) {
        const widget = wall.locator(`[data-region="${region}"] > .widget`).nth(sizes.filter((each) => each.region === region).findIndex((each) => each.size === size));
        await widget.waitFor();
        const heading = widget.getByRole("link", { name: `Shared list: ${name}, open the list`, exact: true });
        assert.equal(await heading.count(), 1, `Expected the heading's link of ${name} to have the whole name`);
        assert.equal(await widget.getByRole("button").count(), listed, `${name}, ${size}`);
        for (const font of widgetFonts) {
          const which = `${name}, ${size}, ${font}`;
          const seen = await measureWidget(widget, font);
          t.diagnostic(`${which}: heading on ${seen.lines} line(s), ${seen.textTop} px below the edge; ${seen.spare} px between the last item and "${seen.more}", which ends ${seen.end} px down the ${seen.height} px; ${seen.tops.join(", ")}`);
          problems.push(...seen.problems.map((problem) => `${which}: ${problem}`));
          if (seen.lines !== lines) problems.push(`${which}: the heading takes ${seen.lines} line(s), not ${lines}`);
          if (seen.cut !== cut) problems.push(`${which}: the heading is ${seen.cut ? "" : "not "}cut off`);
          if (seen.cut && !await endsInEllipsis(heading)) problems.push(`${which}: the heading is cut off without an ellipsis`);
          assert.deepEqual({ theme: seen.theme, height: seen.height, more: seen.more }, { theme: colorScheme, height, more: `${itemCount - listed} more` }, which);
          // On one line nothing is where it was not before: the link's end, the count, the first item and "N more".
          if (lines === 1) assert.deepEqual([seen.textTop, ...seen.tops], [13.2, 48, 52, 88.5, moreTop], which);
        }
      }
      // Every control's focus outline is drawn whole, the headings' on three lines among them.
      if (cut) await assertKeyboardReachesEveryControl(wall, `month view with lists widgets of ${name}`);
    }
    assert.deepEqual(problems, []);
  });
}
