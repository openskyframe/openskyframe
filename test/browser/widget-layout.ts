// What the Firefox tests of the lists widget and the chores widget in the narrowest side region share: how each is laid
// out, in the two fonts a wall display is most often drawn in, and whether a text cut off ends in an ellipsis.
import type { Locator } from "playwright-core";

export const widgetFonts = ["Liberation Sans", "DejaVu Sans"] as const;
type WidgetFont = typeof widgetFonts[number];

/**
 * Draws the page in the font given, and says what is wrong with a lists widget or a chores widget as Firefox laid it out:
 * its heading, how many there are, each item or chore listed, and how many more there are.
 */
export function measureWidget(measured: Locator, font: WidgetFont) {
  return measured.evaluate(async (element, font) => {
    document.documentElement.style.fontFamily = `"${font}"`;
    await new Promise(requestAnimationFrame);
    const widget = element as HTMLElement;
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
    const called = widget.dataset.widget === "chores" ? "chore" : "item";
    const rows = [...widget.querySelectorAll<HTMLElement>(".widget-list-items > li")];
    const parts: [string, Element][] = [
      ["the heading's link", link],
      ...[...widget.querySelectorAll(".widget-chores-count, .widget-list-count")].map((count) => [`"${count.textContent}"`, count] as [string, Element]),
      ...rows.flatMap((row, index) => [
        [`${called} ${index + 1}'s control`, row.querySelector("button")!],
        ...[...row.querySelectorAll(".widget-chore-detail")].map((detail) => [`${called} ${index + 1}'s line`, detail]),
      ] as [string, Element][]),
      [called === "chore" ? "the link to the rest" : "the count of the rest", widget.querySelector(".entries-more, .widget-list-more")!],
    ];
    for (const [index, [name, part]] of parts.entries()) {
      const box = part.getBoundingClientRect();
      within(name, box, frame);
      const next = parts[index + 1];
      const over = next ? box.bottom - next[1].getBoundingClientRect().top : 0;
      if (over > 0.5) problems.push(`${name} lies ${round(over)} px over ${next[0]}`);
    }

    for (const [index, control] of rows.map((row) => row.querySelector("button")!).entries()) {
      const box = control.getBoundingClientRect();
      if (box.height < 48) problems.push(`${called} ${index + 1}'s control is ${round(box.height)} px tall`);
      within(`${called} ${index + 1}'s text`, control.querySelector(".widget-item-text")!.getBoundingClientRect(), box);
    }

    // "Overdue" and a chore's due date are whole; only the assignee's name after them may end in an ellipsis.
    const details = [...widget.querySelectorAll<HTMLElement>(".widget-chore-detail")];
    const due = details.map((detail, index) => {
      const words = document.createRange();
      words.setStart(detail, 0);
      words.setEndAfter(detail.querySelector("time")!);
      const box = detail.getBoundingClientRect();
      for (const line of linesOf(words)) within(`"${words}" of chore ${index + 1}`, line, box);
      if (detail.scrollWidth > detail.clientWidth) problems.push(`chore ${index + 1}'s line is cut off at its side`);
      return String(words);
    });
    const last = rows.at(-1)!.getBoundingClientRect().bottom;
    const more = parts.at(-1)![1];
    return {
      problems, due, lines: lines.length, cut: laidOut.length > lines.length,
      detailLines: details.map((detail) => round(detail.clientHeight / parseFloat(getComputedStyle(detail).lineHeight))),
      detailsCut: details.map((detail) => detail.scrollHeight > detail.clientHeight), height: round(frame.height), theme: getComputedStyle(document.documentElement).colorScheme,
      // From the top of the panel: the heading's link's end, the first count, the first control and the count of the rest.
      tops: [linkBox.bottom, ...[parts[1][1], rows[0].querySelector("button")!, more].map((part) => part.getBoundingClientRect().top)].map((top) => round(top - frame.top)),
      more: more.textContent, textTop: round(textTop), end: round(more.getBoundingClientRect().bottom - frame.top), spare: round(more.getBoundingClientRect().top - last),
    };
  }, font);
}

/**
 * Whether what is shown of a text cut off after its third line ends in an ellipsis: it looks, to the pixel, as its three
 * lines do with an ellipsis written after them, less the letters it takes the place of. The text is put back afterwards.
 */
export async function endsInEllipsis(cut: Locator) {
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
    // The last letter shown is in the third line: the word after it stands on the fourth, even where a part of it would fit.
    const { bottom } = element.getBoundingClientRect();
    const letter = document.createRange();
    const isShown = (at: number) => {
      letter.setStart(text, at);
      letter.setEnd(text, at + 1);
      const box = letter.getBoundingClientRect();
      return box.width > 0 && (box.top + box.bottom) / 2 < bottom;
    };
    let length = whole.length;
    while (length > 0 && !isShown(length - 1)) length--;
    do text.data = whole.slice(0, length--).trimEnd() + "\u2026"; while (length > 0 && !fits());
    return whole;
  });
  const written = await cut.screenshot();
  await cut.evaluate((element, whole) => { (element.lastChild as Text).data = whole; }, whole);
  return shown.equals(written);
}
