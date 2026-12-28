// The chores widget (#165) where only a browser can show it: in the narrowest side region, with a heading that takes more
// than one line and an assignee whose name is one long word (#444), in the light and the dark theme and in the two fonts a wall
// display is most often drawn in.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Locator, Page } from "playwright-core";
import { defaultRegions, prepareWallLayout } from "../../src/wall-layout.ts";
import type { WidgetSize } from "../../src/wall-widgets.ts";
import { withDatabase } from "../recorded-household.ts";
import { pairedEditingWall, replaceWithNewPage } from "./support.ts";

// Household profiles with names as long as a name can be: one word, which no line of the widget holds, three words, and
// one word of the widest letter, which takes the heading past three lines in the wider font.
const oneWord = { id: "7d0f4a51-9c1e-4c0b-8a55-2f1f0c9f4e44", name: "Abcdefghijklmnopqrstuvwx" };
const threeWords = { id: "2b9c6e13-5d7f-4a28-9e06-c3a1d8f0b755", name: "Abcdefghi Klmnopqrs Uvwx" };
const widest = { id: "5e8a1d70-3f46-4b92-a7c1-96d2b0e4f318", name: "W".repeat(24) };
// All of them Wednesdays, whose short dates are the widest. The widget lists the oldest first.
const chores = [
  { date: "2026-09-16", title: "Take the recycling out to the kerb", due: "Wednesday, September 16, 2026" },
  { date: "2026-09-23", title: "Sweep the porch", due: "Wednesday, September 23, 2026" },
  { date: "2026-09-30", title: "Clean the fridge", due: "Wednesday, September 30, 2026" },
  { date: "2026-10-07", title: "Return the library books", due: "Wednesday, October 7, 2026" },
];
const fonts = ["Liberation Sans", "DejaVu Sans"] as const;
const heights: Partial<Record<WidgetSize, number>> = { medium: 320, large: 544 };
const listed: Partial<Record<WidgetSize, number>> = { medium: 1, large: 3 };

/** Stores the four overdue chores, assigned to the household profile with the identity given, or to the household. */
function storeChores(dataDirectory: string, assignee: string | null) {
  withDatabase(dataDirectory, (database) => {
    for (const [index, { date, title }] of chores.entries()) {
      const id = `${(assignee ?? "0").slice(0, 1)}1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5${index}`;
      database.prepare(`INSERT INTO chore_definitions (id, title, notes, schedule, first_date, weekdays, caught_up_to, profile_id, revision)
        VALUES (?, ?, '', 'once', ?, '', ?, ?, ?)`).run(id, title, date, date, assignee, id);
      database.prepare("INSERT INTO chore_occurrences (definition_id, due_date, profile_id) VALUES (?, ?, ?)").run(id, date, assignee);
    }
  });
}

/** Draws the page in the font given, and says what is wrong with the chores widget as Firefox laid it out. */
function measure(wall: Page, font: string) {
  return wall.evaluate(async (font) => {
    document.documentElement.style.fontFamily = `"${font}"`;
    await new Promise(requestAnimationFrame);
    const widget = document.querySelector<HTMLElement>('[data-widget="chores"]')!;
    const link = widget.querySelector<HTMLElement>(".widget-title > a")!;
    const problems: string[] = [];
    const round = (length: number) => Math.round(length * 10) / 10;

    // The font is there when its text is as wide whichever font stands behind it, and drawn when the heading is that wide.
    const context = document.createElement("canvas").getContext("2d")!;
    const width = (family: string, text: string) => {
      context.font = `600 18px ${family}`;
      return context.measureText(text).width;
    };
    const probe = widget.querySelector(".widget-title")!.appendChild(document.createElement("span"));
    probe.style.cssText = "position: absolute; white-space: nowrap";
    probe.textContent = "Wednesday, September 30";
    const drawn = probe.getBoundingClientRect().width;
    probe.remove();
    const [overMonospace, overSerif] = ["monospace", "serif"].map((behind) => width(`"${font}", ${behind}`, "Wednesday, September 30"));
    if (overMonospace !== overSerif || Math.abs(drawn - overMonospace) > 0.5) problems.push(`${font} is not the font drawn`);

    const frame = widget.getBoundingClientRect();
    const linesOf = (range: Range) => {
      const lines: { top: number; bottom: number; left: number; right: number }[] = [];
      for (const { top, bottom, left, right } of range.getClientRects()) {
        const line = lines.find((other) => Math.abs(other.top - top) < 2);
        if (line) Object.assign(line, { left: Math.min(line.left, left), right: Math.max(line.right, right) });
        else lines.push({ top, bottom, left, right });
      }
      return lines;
    };
    const within = (what: string, inner: { top: number; bottom: number; left: number; right: number }, outer: DOMRect) => {
      const past = Math.max(outer.top - inner.top, inner.bottom - outer.bottom, outer.left - inner.left, inner.right - outer.right);
      if (past > 0.5) problems.push(`${what} runs ${round(past)} px out of its room`);
    };

    // The heading: whole in its link, from the panel's own padding down. The line's height is what the stylesheet gives
    // it, which a range's boxes, as tall as the font, do not tell.
    const heading = document.createRange();
    heading.selectNodeContents(link);
    // A line past the last one the link has room for is laid out and not shown.
    const linkStyle = getComputedStyle(link);
    const room = link.getBoundingClientRect().bottom - parseFloat(linkStyle.borderBottomWidth);
    const laidOut = linesOf(heading);
    const lines = laidOut.filter(({ top, bottom }) => (top + bottom) / 2 < room);
    const lineHeight = parseFloat(linkStyle.lineHeight);
    const textTop = (lines[0].top + lines[0].bottom - lineHeight) / 2 - frame.top;
    const textBottom = (lines.at(-1)!.top + lines.at(-1)!.bottom + lineHeight) / 2 - frame.top;
    if (textTop < 12) problems.push(`the heading's text starts ${round(textTop)} px below the panel's top edge`);
    const linkBox = link.getBoundingClientRect();
    if (textBottom > linkBox.bottom - frame.top + 0.5) problems.push("the heading's text runs out of its link");
    for (const line of lines) within("the heading's text", { ...line, top: linkBox.top, bottom: linkBox.bottom }, linkBox);
    if (linkBox.height < 48) problems.push(`the heading's link is ${round(linkBox.height)} px tall`);

    // Everything in the widget, from the top down: each begins where the one before it has ended, inside the panel.
    const rows = [...widget.querySelectorAll<HTMLElement>(".widget-list-items > li")];
    const parts: [string, Element][] = [
      ["the heading's link", link],
      ...[...widget.querySelectorAll(".widget-chores-count")].map((count) => [`"${count.textContent}"`, count] as [string, Element]),
      ...rows.flatMap((row, index) => [
        [`chore ${index + 1}'s control`, row.querySelector("button")!], [`chore ${index + 1}'s line`, row.querySelector(".widget-chore-detail")!],
      ] as [string, Element][]),
      ["the link to the rest", widget.querySelector(".entries-more")!],
    ];
    for (const [index, [name, part]] of parts.entries()) {
      const box = part.getBoundingClientRect();
      within(name, box, frame);
      const next = parts[index + 1];
      const over = next ? box.bottom - next[1].getBoundingClientRect().top : 0;
      if (over > 0.5) problems.push(`${name} lies ${round(over)} px over ${next[0]}`);
    }

    // "Overdue" and the due date are whole; only the assignee's name after them may end in an ellipsis.
    const due = rows.map((row, index) => {
      const detail = row.querySelector<HTMLElement>(".widget-chore-detail")!;
      const words = document.createRange();
      words.setStart(detail, 0);
      words.setEndAfter(detail.querySelector("time")!);
      const box = detail.getBoundingClientRect();
      for (const line of linesOf(words)) within(`"${words}" of chore ${index + 1}`, line, box);
      if (detail.scrollWidth > detail.clientWidth) problems.push(`chore ${index + 1}'s line is cut off at its side`);
      return String(words);
    });
    const details = rows.map((row) => row.querySelector<HTMLElement>(".widget-chore-detail")!);
    const last = rows.at(-1)!.getBoundingClientRect().bottom;
    const more = parts.at(-1)![1];
    return {
      problems, due, lines: lines.length, cut: laidOut.length > lines.length,
      detailLines: details.map((detail) => round(detail.clientHeight / parseFloat(getComputedStyle(detail).lineHeight))),
      detailsCut: details.map((detail) => detail.scrollHeight > detail.clientHeight), height: round(frame.height), theme: getComputedStyle(document.documentElement).colorScheme,
      more: more.textContent, textTop: round(textTop), end: round(more.getBoundingClientRect().bottom - frame.top), spare: round(more.getBoundingClientRect().top - last),
    };
  }, font);
}

/**
 * Whether what is shown of a text cut off after its third line ends in an ellipsis: it looks, to the pixel, as the
 * longest beginning of it does that has room there with an ellipsis written after it. The text is put back afterwards.
 */
async function endsInEllipsis(cut: Locator) {
  const shown = await cut.screenshot();
  const whole = await cut.evaluate((element) => {
    const text = element.lastChild as Text;
    const whole = text.data;
    const { lineHeight, paddingTop } = getComputedStyle(element);
    const room = element.clientHeight - parseFloat(paddingTop);
    const words = document.createRange();
    words.selectNodeContents(element);
    // Three lines, however tall the font's own boxes are: from the first line's box to the last one's.
    const fits = () => {
      const boxes = [...words.getClientRects()];
      const tallest = Math.max(...boxes.map(({ bottom }) => bottom)) - Math.min(...boxes.map(({ top }) => top));
      return tallest < room + parseFloat(lineHeight) / 2;
    };
    let length = whole.length;
    do text.data = whole.slice(0, --length) + "\u2026"; while (length > 0 && !fits());
    return whole;
  });
  const written = await cut.screenshot();
  await cut.evaluate((element, whole) => { (element.lastChild as Text).data = whole; }, whole);
  return shown.equals(written);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`at 1920 by 1080 in the ${colorScheme} theme, in the narrowest side region, a chores widget with a heading on more than one line and overdue chores of an assignee whose name is one word of 24 letters shows its whole heading clear of its top edge, every chore it lists with its whole due date, and how many more there are, with nothing over anything else, in both fonts (#444)`, { timeout: 120_000 }, async (t) => {
    const { wall: paired, origin, dataDirectory } = await pairedEditingWall(t, { colorScheme, viewport: { width: 1920, height: 1080 } });
    withDatabase(dataDirectory, (database) => {
      const add = database.prepare("INSERT INTO household_profiles (id, name, colour, position) VALUES (?, ?, 'teal', ?)");
      for (const [position, { id, name }] of [oneWord, threeWords, widest].entries()) add.run(id, name, position);
    });
    let wall = paired;
    const problems: string[] = [];
    // Everyone's widget has only the first profile's chores to show: the others' are stored once it has been looked at.
    // A heading takes as many lines as its words need: "Chores:" stands alone above a word that no line holds.
    for (const { shows, label, store, assignee, lines, headingCut = [false, false], detailLines, nameCut } of [
      { shows: "everyone", label: "Everyone", store: oneWord.id, assignee: oneWord.name, lines: [1, 1], detailLines: [3, 3], nameCut: true },
      { shows: oneWord.id, label: oneWord.name, assignee: oneWord.name, lines: [3, 3], detailLines: [3, 3], nameCut: true },
      { shows: threeWords.id, label: threeWords.name, store: threeWords.id, assignee: threeWords.name, lines: [2, 2], detailLines: [3, 3], nameCut: false },
      { shows: widest.id, label: widest.name, store: widest.id, assignee: widest.name, lines: [3, 3], headingCut: [false, true], detailLines: [3, 3], nameCut: true },
      { shows: "household", label: "Shared chores", store: null, assignee: "Household", lines: [1, 2], detailLines: [2, 3], nameCut: false },
    ]) {
      if (store !== undefined) storeChores(dataDirectory, store);
      for (const size of ["medium", "large"] as const) {
        withDatabase(dataDirectory, (database) => prepareWallLayout(database).storeRegions({
          ...defaultRegions, right: { on: true, size: "narrow", placements: [{ type: "chores", size, options: { shows } }] },
        }));
        wall = await replaceWithNewPage(wall, origin + "/wall/calendar?month=2027-06");
        const widget = wall.getByRole("region", { name: `Chores: ${label}` });
        await widget.waitFor();
        const heading = widget.getByRole("link", { name: `Chores: ${label}, open the chores page`, exact: true });
        assert.equal(await heading.count(), 1, `Expected the heading's link of ${label} to have the whole name`);
        const names = await widget.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
        const shown = chores.slice(0, listed[size]);
        assert.deepEqual(names, shown.map(({ title, due }) => `Complete ${title}, ${assignee}, due ${due}`));
        for (const [at, font] of fonts.entries()) {
          const which = `${label}, ${size}, ${font}`;
          const seen = await measure(wall, font);
          t.diagnostic(`${which}: heading on ${seen.lines} line(s), ${seen.textTop} px below the edge; ${seen.spare} px between the last chore and "${seen.more}", which ends ${seen.end} px down the ${seen.height} px`);
          problems.push(...seen.problems.map((problem) => `${which}: ${problem}`));
          if (seen.cut !== headingCut[at]) problems.push(`${which}: the heading is ${seen.cut ? "" : "not "}cut off`);
          if (seen.lines !== lines[at]) problems.push(`${which}: the heading takes ${seen.lines} line(s), not ${lines[at]}`);
          assert.deepEqual({ theme: seen.theme, height: seen.height, more: seen.more }, {
            theme: colorScheme, height: heights[size], more: `${chores.length - shown.length} more`,
          }, which);
          for (const [index, tall] of seen.detailLines.entries()) {
            if (tall !== detailLines[at]) problems.push(`${which}: chore ${index + 1}'s line is ${tall} lines tall, not ${detailLines[at]}`);
            if (seen.detailsCut[index] !== nameCut) problems.push(`${which}: chore ${index + 1}'s assignee is ${nameCut ? "not " : ""}cut off`);
          }
          if (seen.cut && !await endsInEllipsis(heading)) problems.push(`${which}: the heading is cut off without an ellipsis`);
          // Every chore has the same assignee, so the first line under one stands for all.
          if (seen.detailsCut[0] && !await endsInEllipsis(widget.locator(".widget-chore-detail").first())) {
            problems.push(`${which}: the line under a chore is cut off without an ellipsis`);
          }
          assert.deepEqual(seen.due, shown.map(({ date }) => `Overdue, due Wed, ${new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`), which);
        }
      }
    }
    assert.deepEqual(problems, []);
  });
}
