import assert from "node:assert/strict";
import { test } from "node:test";
import { pageDocument } from "../src/page-shell.ts";
import { wallFramePage } from "../src/wall-frame.ts";
import { wallScript } from "../src/wall-view.ts";

const choresScreen = `
    <h1>Chores</h1>
    <ul><li>Take out the bins</li><li>Water the plants</li></ul>`;

test("content other than the calendar is rendered through the wall frame inside the page shell, with the wall page's script, in the frame's centre", () => {
  const page = wallFramePage({ title: "Chores", centre: choresScreen });

  const body = page.match(/<body class="wall-calendar">([\s\S]*)<\/body>/)?.[1];
  assert.ok(body !== undefined, page);
  assert.equal(page, pageDocument({ title: "Chores", layout: "wall-calendar", body }));
  assert.match(page, /<title>Chores · OpenSkyframe<\/title>/);
  assert.deepEqual(Array.from(page.matchAll(/<script>([\s\S]*?)<\/script>/g), ([, script]) => script), [wallScript]);
  assert.deepEqual(Array.from(page.matchAll(/<main id="centre" tabindex="-1">([\s\S]*?)<\/main>/g), ([, centre]) => centre), [choresScreen]);
});

test("the wall frame places a navigation bar and four regions around its centre in the order they are seen, a top bar first and a bottom bar last", () => {
  const regions = {
    top: '<aside id="top"></aside>', right: '<aside id="right"></aside>', bottom: '<aside id="bottom"></aside>', left: '<aside id="left"></aside>',
  };
  const ids = (page: string) => Array.from(page.matchAll(/<(?:aside|nav|section) id="([^"]+)"/g), ([, id]) => id);

  for (const position of ["top", "bottom"] as const) {
    const page = wallFramePage({
      title: "Chores", centre: '<section id="centre-content"></section>',
      navigation: { position, markup: '<nav id="navigation-bar"></nav>' }, regions,
    });
    const expected = ["top", "left", "centre-content", "right", "bottom"];
    assert.deepEqual(ids(page), position === "top" ? ["navigation-bar", ...expected] : [...expected, "navigation-bar"], position);
  }
});
