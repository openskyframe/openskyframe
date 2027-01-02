// The part of the kiosk session's check (kiosk-blanking.ts) in which each kind of field of the event form is tapped once:
// a tap brings up the on-screen keyboard, or the field has a control of the form's own, which a tap answers (#570). A
// field of the browser's own that does neither cannot be set at a wall display with no keyboard, and is named. The
// selects are left out: the browser lists their choices itself, which a page does not see.
import type { Locator, Page } from "playwright-core";

export type FieldCheck = {
  /** The kiosk's wall display, on its add form. */
  wall: Page;
  /** Taps a control through the compositor. */
  tap(control: Locator): Promise<void>;
  /** Resolves with whether the on-screen keyboard came up, or went away, within the time it is given. */
  keyboardIs(shown: boolean): Promise<boolean>;
  /** What the kiosk shows of a tap, made at the time given, that brought up no keyboard: for the failure message. */
  silence(since: number): Promise<string>;
};

/** Rejects naming the fields that a tap does nothing for. Returns the kinds of field and of control it tapped. */
export async function everyKindOfFieldAnswersATap({ wall, tap, keyboardIs, silence }: FieldCheck) {
  const answered: string[] = [], silent: string[] = [], found: string[] = [];
  // Every field there is: a series that ends after a number of occurrences has one of its own.
  await wall.getByRole("combobox", { name: "Repeats", exact: true }).selectOption("weekly");
  await wall.getByRole("combobox", { name: "Ends", exact: true }).selectOption("after-count");

  // One of each kind that is in sight: what the form's own control stands in for is inert.
  const seen = new Set<string>();
  for (const field of await wall.locator(":is(input:not([type=checkbox], [type=hidden]), textarea):not([inert] *)").filter({ visible: true }).all()) {
    const [name, type, mode] = [await field.getAttribute("name"), await field.getAttribute("type"), await field.getAttribute("inputmode")];
    const kind = type ?? mode ?? (await wall.locator(`textarea[name="${name}"]`).count() ? "several lines" : "text");
    if (seen.has(kind)) continue;
    seen.add(kind);
    await field.scrollIntoViewIfNeeded();
    const tappedAt = Date.now();
    await tap(field);
    if (await keyboardIs(true)) answered.push(`${name} (${kind}): the on-screen keyboard`);
    else {
      silent.push(`${name} (${kind})`);
      found.push(`After the tap on ${name}:\n  ${await silence(tappedAt)}`);
    }
    await field.blur();
    if (!await keyboardIs(false)) throw new Error(`the on-screen keyboard stayed after the field ${name} was left`);
  }

  // The controls of the form's own, each by what a tap on it changes.
  const time = wall.locator(".time-control").first();
  const controls: [what: string, control: Locator, shown: () => Promise<string | null>][] = [
    ["the time's plus", wall.getByRole("button", { name: "Start, an hour later", exact: true }), () => time.textContent()],
    ["the day", wall.getByRole("button", { name: /^Start, \w{3}, / }), () => wall.locator(".month-days").first().textContent()],
    ["a length", wall.getByRole("button", { name: "End after 45 min", exact: true }), () => wall.locator(".event-ends").textContent()],
  ];
  for (const [what, control, shown] of controls) {
    await control.scrollIntoViewIfNeeded();
    const before = await shown();
    await tap(control);
    const deadline = Date.now() + 5_000;
    while (await shown() === before && Date.now() < deadline) await wall.waitForTimeout(200);
    if (await shown() === before) silent.push(what);
    else answered.push(`${what}: the form's own control`);
  }
  if (silent.length) throw new Error(`a tap on ${silent.join(", ")} brought up neither the on-screen keyboard nor a control of the form's own${found.map((each) => `\n${each}`).join("")}`);
  return answered;
}
