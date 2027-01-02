// The automated accessibility audit: axe-core, an established rule engine, run on a page as Firefox drew it, with the
// rules that test WCAG 2.2 at levels A and AA. The engine is a development tool and never reaches the server: its
// source is read from node_modules and evaluated in the page by the test (docs/accessibility/wcag-2.2-record.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "playwright-core";
import { wallHooks } from "../../src/browser/wall-markup.ts";
import { assertControlsAreNamed, scrollToStart } from "./page-semantics.ts";
import type { PageAddress } from "./page-coverage.ts";
import { describeShortContrast, measureContrast } from "./rendered-contrast.ts";
import { holdAttribute } from "./support.ts";

const engine = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

/** The engine's tags for the success criteria of WCAG 2.0, 2.1 and 2.2 at levels A and AA. */
export const wcagLevels = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"];

/**
 * What the engine may leave for review rather than decide, and the named check that decides it instead. The engine
 * cannot compute a contrast over a translucent or blurred surface, over a pseudo-element or where text overlaps
 * another element; `measureContrast` (rendered-contrast.ts) measures every such text and boundary over the lightest
 * and the darkest backdrop the material declares, and the walk runs it on every entry. Anything else the engine
 * leaves for review fails the audit until it is given a check here or a line in the manual record.
 */
export const reviewedElsewhere: Record<string, string> = {
  "color-contrast": "assertRenderedContrast in touch-target-walk.ts, with measureContrast in rendered-contrast.ts",
};

type Finding = { id: string; impact: string | null; help: string; nodes: { target: string[]; failureSummary?: string }[] };

/**
 * Runs the engine over the whole page and returns what violates WCAG 2.2 A or AA, and what it could not decide. The
 * page is read from its start, as it opens, wherever the check before left it scrolled: the engine counts a control
 * that has been scrolled partly beneath the toolbar as covered (#432).
 */
export async function audit(page: Page) {
  await scrollToStart(page);
  // Evaluated by the test, as a script of its own, which the page's policy does not govern: no page script could.
  if (!await page.evaluate(() => "axe" in window)) await page.evaluate(`${engine}\n;undefined`);
  return page.evaluate(async (tags) => {
    const global = window as unknown as { axe: { run: (context: Document, options: object) => Promise<{ violations: Finding[]; incomplete: Finding[] }> } };
    // A theme just changed fades its controls' colours, and the audit judges what they come to, as measureContrast does.
    for (const animation of document.getAnimations()) animation.finish();
    const { violations, incomplete } = await global.axe.run(document, { runOnly: { type: "tag", values: tags }, resultTypes: ["violations", "incomplete"] });
    const brief = ({ id, impact, help, nodes }: Finding) => ({ id, impact, help, nodes: nodes.map(({ target, failureSummary }) => ({ target: target.map(String), failureSummary })) });
    return { violations: violations.map(brief), incomplete: incomplete.map(brief) };
  }, wcagLevels);
}

/**
 * Fails on any violation of WCAG 2.2 A or AA the engine finds on the page, and on anything it leaves for review that
 * no named check in `reviewedElsewhere` decides. Each finding names the rule, the element and what to fix.
 */
export async function assertNoWcagViolations(page: Page, screen: string) {
  const { violations, incomplete } = await audit(page);
  const describe = ({ id, help, nodes }: Finding) => nodes.map(({ target, failureSummary }) =>
    `${screen}: ${id} (${help}) at ${target.join(" ")}${failureSummary ? `: ${failureSummary.replace(/\s+/g, " ")}` : ""}`);
  assert.deepEqual(violations.flatMap(describe), [], `${screen}: expected no WCAG 2.2 A or AA violation from the audit`);
  assert.deepEqual(incomplete.filter(({ id }) => !(id in reviewedElsewhere)).flatMap(describe), [],
    `${screen}: expected everything the audit leaves for review to be decided by a named check`);
}

/**
 * The pages the audit opens beyond those of the walk, which runs it on every entry: each address with the screens of
 * the tests that open it with `assertAuditedInEveryAppearance`, which asserts the page is there. With the walk's
 * pages, these are the audit's list, which page-coverage.test.ts compares with the pages the application serves.
 */
export const auditedBeyondTheWalk: ReadonlyMap<PageAddress, readonly string[]> = new Map([
  ["/wall/events/edit", ["edit form with the current event", "an event form that arrived only in part"]],
  ["/wall/calendar", ["a calendar view whose script failed"]],
  ["/wall/events/view", ["a page with the connection lost"]],
  ["/wall/lists", ["a page with the connection lost"]],
  ["/wall/chores", ["a page with the connection lost"]],
  ["/wall/meals", ["a page with the connection lost"]],
  ["/wall/layout", ["a page with the connection lost"]],
]);

/**
 * For a state the walk does not reach, which a test of its own opens: the audit, rendered contrast and named controls
 * as the page is drawn, then in the dark theme, stated on the root element as a wall display's appearance states it,
 * and in reduced-effects mode, asked for with the reduced-motion preference. What the page stated is put back. `named`
 * is what a finding calls the page, where several addresses share the screen's name.
 */
export async function assertAuditedInEveryAppearance(page: Page, screen: string, named = screen) {
  const address = new URL(page.url()).pathname as PageAddress;
  assert.ok(auditedBeyondTheWalk.get(address)?.includes(screen), `Expected ${screen} at ${address} among the pages the audit opens beyond the walk`);
  const check = async (shown: string) => {
    await assertNoWcagViolations(page, shown);
    assert.deepEqual(describeShortContrast(shown, (await measureContrast(page)).short), [], `${shown}: expected WCAG 2.2 AA contrast as the browser drew it`);
    await assertControlsAreNamed(page, shown);
  };
  await check(named);
  const release = await holdAttribute(page.locator(":root"), wallHooks.appearanceTheme, "dark");
  await check(`${named} in the dark theme`);
  await release();
  // The caller's reduced-motion setting is put back afterwards, whichever it was.
  const reducedBefore = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await check(`${named} in reduced-effects mode`);
  await page.emulateMedia({ reducedMotion: reducedBefore ? "reduce" : "no-preference" });
}
