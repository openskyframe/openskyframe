// The layout editor's form read as a browser submits it: its hidden fields and the chosen option of each select, in
// document order, and the field a pressed button adds. Shared by the request-level tests that drive the editor.
import assert from "node:assert/strict";
import type { ListedWidget } from "../src/browser/layout-drag.ts";

const unescaped = (value: string) => value.replaceAll("&quot;", '"').replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&amp;", "&");

/** The editor's form on a page, in administration or at the wall display: the markup between its opening and closing tags. */
export function editorForm(page: string) {
  const form = page.match(/<form method="post" action="\/(?:admin|wall)\/layout"[^>]*>([\s\S]*?)<\/form>/)?.[1];
  assert.ok(form, "Expected the layout editor's form");
  return form;
}

/** What the form posts as it stands, before a button is pressed. */
export function editorFields(page: string): [string, string][] {
  const fields: [string, string][] = [];
  for (const [, hidden, value, select, options] of editorForm(page)
    .matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">|<select name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    if (hidden !== undefined) fields.push([unescaped(hidden), unescaped(value)]);
    else {
      const chosen = options.match(/<option value="([^"]*)" selected>/) ?? options.match(/<option value="([^"]*)"/);
      if (chosen) fields.push([unescaped(select), unescaped(chosen[1])]);
    }
  }
  return fields;
}

/** The buttons of the form, each with its accessible name and the action it posts. */
export function editorButtons(page: string) {
  return Array.from(editorForm(page).matchAll(/<button type="submit" name="action" value="([^"]*)"(?: aria-label="([^"]*)")?[^>]*>([^<]*)<\/button>/g),
    ([, action, label, text]) => ({ action: unescaped(action), name: unescaped(label ?? text) }));
}

/**
 * The fields the form posts when the button with the accessible name given is pressed, with the fields in `changes`
 * set as a person would set them first (a select chosen, or a hidden field a later control will hold).
 */
export function pressed(page: string, button: string, changes: Record<string, string> = {}): [string, string][] {
  const found = editorButtons(page).find(({ name }) => name === button);
  assert.ok(found, `Expected a button named “${button}”, found ${editorButtons(page).map(({ name }) => name).join(", ")}`);
  const fields = editorFields(page).map(([name, value]): [string, string] => [name, changes[name] ?? value]);
  for (const [name, value] of Object.entries(changes)) if (!fields.some(([field]) => field === name)) fields.push([name, value]);
  return [...fields, ["action", found.action]];
}

/** The widgets of the draft as the editor's script reads them from the page: by region, in order, each with its name and the other regions it can be moved to. */
export function editorWidgets(page: string): ListedWidget[] {
  return Array.from(editorForm(page).matchAll(/<fieldset class="layout-region" data-layout-region="(\w+)">([\s\S]*?)<\/fieldset>/g), ([, region, body]) =>
    Array.from(body.matchAll(/<li data-layout-widget="([^"]*)" data-layout-moves-to="([^"]*)">/g), ([, name, movesTo], index) =>
      ({ region, index, name: unescaped(name), movesTo: movesTo.split(" ").filter((to) => to !== "") }))).flat();
}
