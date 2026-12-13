// A calendar view's heading in its toolbar, which keeps to one line: its full form, "Wednesday, September 29, 2027",
// where the toolbar's row has room for it, and otherwise a shorter form naming the same dates, "Wed, Sep 29, 2027",
// then "9/29/27" (calendar-date.ts). Every form is in the markup and the stylesheet shows one, by the width of the
// heading against the width each form needs, with a container query in the heading's own type size, so that a larger
// text size asks for more room. The heading is named by its full form whichever is shown, and the forms not shown are
// not drawn, so that one is ever read.
import { escapeHtml } from "./admin-view.ts";
import { headingFormClasses, mostHeadingNeeds, wallHooks } from "./browser/wall-markup.ts";

// How wide each character a heading writes is drawn in bold, in ems: the widest of DejaVu Sans, Liberation Sans, Noto
// Sans and Cantarell, as Firefox drew them at 1000 px, rounded up. A heading's width is taken as the sum of its
// characters', without its kerning or its slightly negative letter spacing, so it errs wide: a form is shown only
// where it fits with every one of those fonts. A character not listed is taken as wider than any listed.
const characterWidths: Readonly<Record<string, number>> = {
  "0": 0.696, "1": 0.696, "2": 0.696, "3": 0.696, "4": 0.696, "5": 0.696, "6": 0.696, "7": 0.696, "8": 0.696, "9": 0.696,
  "A": 0.774, "B": 0.763, "C": 0.734, "D": 0.831, "E": 0.684, "F": 0.684, "G": 0.821, "H": 0.837, "I": 0.39, "J": 0.557,
  "K": 0.778, "L": 0.667, "M": 0.996, "N": 0.837, "O": 0.851, "P": 0.733, "Q": 0.851, "R": 0.771, "S": 0.68, "T": 0.703,
  "U": 0.813, "V": 0.774, "W": 1.104, "X": 0.771, "Y": 0.725, "Z": 0.726, "a": 0.675, "b": 0.716, "c": 0.593, "d": 0.716,
  "e": 0.679, "f": 0.406, "g": 0.716, "h": 0.712, "i": 0.343, "j": 0.343, "k": 0.666, "l": 0.343, "m": 1.042, "n": 0.712,
  "o": 0.688, "p": 0.716, "q": 0.716, "r": 0.494, "s": 0.596, "t": 0.479, "u": 0.712, "v": 0.652, "w": 0.924, "x": 0.646,
  "y": 0.652, "z": 0.583, " ": 0.349, ",": 0.38, "–": 0.557, "/": 0.415, ".": 0.38,
};
const unlistedWidth = 1.2;


/** The width a heading form needs, in half ems of its type size, rounded up and at most mostHeadingNeeds. */
export function headingNeeds(form: string) {
  const ems = [...form].reduce((sum, character) => sum + (characterWidths[character] ?? unlistedWidth), 0);
  return Math.min(mostHeadingNeeds, Math.ceil(ems * 2));
}

/**
 * The heading of a calendar view, from its full form and its shorter forms, longest first: at most two, and the
 * stylesheet shows the last when none fits.
 */
export function toolbarHeading(full: string, shorter: readonly [string] | readonly [string, string]) {
  const [short, shortest] = shorter;
  const needs = ` ${wallHooks.headingNeeds}="${headingNeeds(full)}"`
    + (shortest === undefined ? "" : ` ${wallHooks.shortHeadingNeeds}="${headingNeeds(short)}"`);
  const forms = [full, ...shorter].map((form, index) => `<span class="${headingFormClasses[index]}">${escapeHtml(form)}</span>`);
  return `<h1 aria-label="${escapeHtml(full)}"${needs}>${forms.join("")}</h1>`;
}
