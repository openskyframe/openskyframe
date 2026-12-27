// A calendar view's heading in its toolbar, which keeps to one line: its full form, "Wednesday, September 29, 2027",
// where the toolbar's row has room for it, and otherwise a shorter form naming the same dates, "Wed, Sep 29, 2027",
// then "9/29/27" (calendar-heading.ts). Every form is in the markup and the stylesheet shows one, by the width of the
// heading against the width each form needs, with a container query in the heading's own type size, so that a larger
// text size asks for more room. The heading is named by its full form whichever is shown, and the forms not shown are
// not drawn, so that one is ever read.
import { escapeHtml } from "./admin-view.ts";
import { headingNeeds } from "./browser/calendar-heading.ts";
import { headingFormClasses, wallHooks } from "./browser/wall-markup.ts";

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
