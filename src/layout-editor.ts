// The layout editor in household administration. It works without JavaScript: the whole draft travels in its form,
// and every control that changes the arrangement posts the draft and is answered with the editor showing the new
// draft. Nothing is stored until Save, which the layout module decides (wall-layout.ts). This module reads a posted
// draft, refusing one that names anything the layout does not know, applies one step to it, and draws the editor's
// page: each region with its switch, its size, its units used and its widgets, an "Add widget" choice, the problems
// the draft has, and a schematic of the frame drawn from the draft.
import { adminPage, errorMessage, escapeHtml } from "./admin-view.ts";
import {
  endRegionSizes, isNavigationPosition, layoutProblems, navigationPositions, orientationOf, regionCapacity, regionNames, regionUnitsUsed,
  sideRegionSizes, wallLayoutPaths, widgetTitle,
  type LayoutArrangement, type LayoutProblem, type NavigationPosition, type RegionLayout, type RegionName, type RegionSize, type WidgetPlacement,
} from "./wall-layout.ts";
import { optionsWithDefaults, optionValues, widgetSizes, widgetUnits, type Orientation, type WidgetSize, type WidgetType } from "./wall-widgets.ts";

/**
 * The editor's form fields: the held revision, the navigation bar's position and the action of the button pressed,
 * then for each region `<region>.on`, `<region>.size` and `<region>.add` (the type chosen to add), and for each of its
 * placements, numbered from 1 in order, `<region>.<n>.type`, `<region>.<n>.size` and `<region>.<n>.option.<name>`.
 */
export const layoutEditorFields = { revision: "revision", navigation: "navigation", action: "action" } as const;

const regionField = (region: RegionName, part: "on" | "size" | "add") => `${region}.${part}`;
const placementField = (region: RegionName, index: number, part: "type" | "size") => `${region}.${index + 1}.${part}`;
const optionField = (region: RegionName, index: number, option: string) => `${region}.${index + 1}.option.${option}`;

/** What a button asks of the draft: the action field's value names it, and the region and placement it is about. */
export type EditorStep =
  | { kind: "show" }
  | { kind: "turn-on" | "turn-off" | "add"; region: RegionName }
  | { kind: "remove"; region: RegionName; index: number }
  | { kind: "save" };

const stepValue = (step: EditorStep) => {
  switch (step.kind) {
    case "show": case "save": return step.kind;
    case "remove": return `remove:${step.region}:${step.index + 1}`;
    default: return `${step.kind}:${step.region}`;
  }
};

const regionLabel = (region: RegionName) => `${region} region`;
const sizesOf = (region: RegionName): readonly RegionSize[] => orientationOf(region) === "column" ? sideRegionSizes : endRegionSizes;
const capitalised = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

function isRegionName(value: string): value is RegionName {
  return (regionNames as readonly string[]).includes(value);
}

/** A posted draft, read: the arrangement, the revision it was held at and the step asked for; or why it is refused. */
export type PostedDraft =
  | { status: "draft"; layout: LayoutArrangement; revision: string; step: EditorStep; adding: Partial<Record<RegionName, string>> }
  | { status: "refused"; sentence: string };

/**
 * Reads the draft the editor's form posted. A draft that names a region, a region size, a widget size, a type, an
 * option or an option value the layout does not know, or a field the form does not have, is refused whole. A type
 * that is not registered is known when the stored layout holds it (`keptTypes`): it is kept, and can be removed.
 */
export function readPostedDraft(form: URLSearchParams, registry: readonly WidgetType[], keptTypes: ReadonlySet<string>): PostedDraft {
  const refused = (sentence: string) => ({ status: "refused", sentence }) as const;
  const fields = new Map<string, string>();
  for (const [name, value] of form) {
    if (fields.has(name)) return refused(`The draft holds the field “${name}” more than once.`);
    fields.set(name, value);
  }
  const revision = fields.get(layoutEditorFields.revision);
  const navigation = fields.get(layoutEditorFields.navigation);
  if (revision === undefined) return refused("The draft holds no revision.");
  if (!isNavigationPosition(navigation)) return refused(`There is no navigation bar position named “${navigation ?? ""}”: choose top or bottom.`);

  type PostedRegion = { on?: string; size?: string; add?: string; placements: Map<number, Record<string, string>> };
  const posted = new Map<RegionName, PostedRegion>();
  for (const [name, value] of fields) {
    if ((Object.values(layoutEditorFields) as string[]).includes(name)) continue;
    const match = name.match(/^([^.]+)\.(?:(on|size|add)|([1-9]\d{0,2})\.(type|size|option\.(.+)))$/);
    if (!match) return refused(`The draft holds a field the layout editor does not have: “${name}”.`);
    const [, region, regionPart, position, placementPart, option] = match;
    if (!isRegionName(region)) return refused(`There is no region named “${region}”: the regions are top, right, bottom and left.`);
    const held: PostedRegion = posted.get(region) ?? { placements: new Map() };
    posted.set(region, held);
    if (regionPart) held[regionPart as "on" | "size" | "add"] = value;
    else {
      const placement = held.placements.get(Number(position)) ?? {};
      placement[option === undefined ? placementPart : `option.${option}`] = value;
      held.placements.set(Number(position), placement);
    }
  }

  const regions = {} as Record<RegionName, RegionLayout>;
  const adding: Partial<Record<RegionName, string>> = {};
  for (const region of regionNames) {
    const held = posted.get(region);
    if (!held || (held.on !== "on" && held.on !== "off")) return refused(`The draft does not say whether the ${regionLabel(region)} is on.`);
    if (!(sizesOf(region) as readonly string[]).includes(held.size ?? "")) {
      return refused(`The ${regionLabel(region)} has no size named “${held.size ?? ""}”.`);
    }
    if (held.add !== undefined) adding[region] = held.add;
    const placements: WidgetPlacement[] = [];
    for (const [, { type: typeName = "", size = "", ...rest }] of [...held.placements].sort(([one], [other]) => one - other)) {
      const type = registry.find(({ type: registered }) => registered === typeName);
      if (!type && !keptTypes.has(typeName)) return refused(`There is no widget type named “${typeName}”.`);
      if (!(widgetSizes as readonly string[]).includes(size)) return refused(`There is no widget size named “${size}”: the sizes are small, medium and large.`);
      const options: Record<string, string> = {};
      for (const [field, value] of Object.entries(rest)) {
        if (!field.startsWith("option.")) return refused(`The draft holds a field the layout editor does not have: “${field}”.`);
        const name = field.slice("option.".length);
        const declared = type?.options.find((each) => each.name === name);
        if (type && !declared) return refused(`The ${type.title} widget has no option named “${name}”.`);
        if (type && declared && !optionValues(declared).includes(value)) {
          return refused(`The ${type.title} widget cannot have “${value}” for ${declared.label}.`);
        }
        options[name] = value;
      }
      placements.push({ type: typeName, size: size as WidgetSize, options });
    }
    regions[region] = { on: held.on === "on", size: held.size as RegionSize, placements };
  }

  const step = readStep(fields.get(layoutEditorFields.action) ?? "", regions);
  if (!step) return refused(`The layout editor has no action named “${fields.get(layoutEditorFields.action) ?? ""}”.`);
  return { status: "draft", layout: { navigation, regions }, revision, step, adding };
}

function readStep(value: string, regions: Record<RegionName, RegionLayout>): EditorStep | undefined {
  if (value === "show" || value === "save") return { kind: value };
  const [kind, region, position, ...more] = value.split(":");
  if (!isRegionName(region ?? "") || more.length > 0) return undefined;
  const named = region as RegionName;
  if ((kind === "turn-on" || kind === "turn-off" || kind === "add") && position === undefined) return { kind, region: named };
  const index = Number(position) - 1;
  if (kind === "remove" && Number.isInteger(index) && index >= 0 && index < regions[named].placements.length) return { kind, region: named, index };
  return undefined;
}

/** One widget the "Add widget" choice of a region offers: the field's value, its label, and the placement it adds. */
interface AddChoice {
  value: string;
  label: string;
  placement: WidgetPlacement;
}

/**
 * The size a widget is added at: medium where its type declares it for the region's orientation, or else the
 * first size it declares there.
 */
function addedSize(type: WidgetType, orientation: Orientation): WidgetSize | undefined {
  return widgetUnits(type, orientation, "medium") !== undefined
    ? "medium" : widgetSizes.find((size) => widgetUnits(type, orientation, size) !== undefined);
}

/**
 * The widgets a region offers to add: the available types that fit the region's orientation and are not already
 * placed as often as they allow, anywhere in the layout. A repeatable type is offered once for each value of its
 * distinguishing option that no placement has.
 */
export function addChoices(layout: LayoutArrangement, region: RegionName, registry: readonly WidgetType[]): AddChoice[] {
  const orientation = orientationOf(region);
  const placed = regionNames.flatMap((each) => layout.regions[each].placements);
  return registry.flatMap((type) => {
    const size = addedSize(type, orientation);
    if (!type.available() || size === undefined) return [];
    const ofType = placed.filter((placement) => placement.type === type.type);
    if (type.repeatableBy === undefined) {
      return ofType.length > 0 ? [] : [{ value: type.type, label: type.title, placement: { type: type.type, size, options: {} } }];
    }
    const by = type.repeatableBy;
    const taken = new Set(ofType.map((placement) => optionsWithDefaults(type, placement.options)[by]));
    const option = type.options.find(({ name }) => name === by);
    return (option?.values?.() ?? []).filter(({ value }) => !taken.has(value)).map(({ value }) => {
      const options = { [by]: value };
      return { value: `${type.type}:${value}`, label: widgetTitle(type, options), placement: { type: type.type, size, options } };
    });
  });
}

/** The draft after one step that is not Save, or the draft as it was and why the step could not be taken. */
export function applyStep(
  layout: LayoutArrangement, step: Exclude<EditorStep, { kind: "save" }>, adding: Partial<Record<RegionName, string>>, registry: readonly WidgetType[],
): { layout: LayoutArrangement; error?: string } {
  if (step.kind === "show") return { layout };
  const region = layout.regions[step.region];
  const changed = (next: Partial<RegionLayout>) => ({ layout: { ...layout, regions: { ...layout.regions, [step.region]: { ...region, ...next } } } });
  switch (step.kind) {
    case "turn-on": return changed({ on: true });
    case "turn-off": return changed({ on: false });
    case "remove": return changed({ placements: region.placements.filter((_, index) => index !== step.index) });
    case "add": {
      const choice = addChoices(layout, step.region, registry).find(({ value }) => value === adding[step.region]);
      if (!choice) return { layout, error: `Choose a widget the ${regionLabel(step.region)} offers.` };
      return changed({ placements: [...region.placements, choice.placement] });
    }
  }
}

/** What the editor tells beside the draft: the layout was saved, there was nothing to save, or it changed elsewhere. */
export type EditorNotice = "saved" | "unchanged" | "stale";

const notices: Record<EditorNotice, string> = {
  saved: '<p role="status">Wall layout saved. Every paired wall display shows it at its next check.</p>',
  unchanged: '<p role="status">Nothing to save: the draft is the stored wall layout.</p>',
  stale: '<p class="error" role="alert">The wall layout was changed elsewhere after this editor was opened. '
    + "Saving again stores this draft in its place.</p>",
};

const positionLabels: Record<NavigationPosition, string> = { top: "Top", bottom: "Bottom" };

/** A placement as the editor lists it: its title and size, or that its type is unavailable. */
function placementName(placement: WidgetPlacement, registry: readonly WidgetType[]) {
  const type = registry.find(({ type: registered }) => registered === placement.type);
  return type ? widgetTitle(type, optionsWithDefaults(type, placement.options)) : `the unavailable ${placement.type} widget`;
}

function button(step: EditorStep, text: string, name: string) {
  return `<button type="submit" name="${layoutEditorFields.action}" value="${escapeHtml(stepValue(step))}" aria-label="${escapeHtml(name)}">${escapeHtml(text)}</button>`;
}

function hidden(name: string, value: string) {
  return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
}

function select(name: string, label: string, values: readonly { value: string; label: string }[], chosen?: string) {
  return `<label>${escapeHtml(label)}<select name="${escapeHtml(name)}">${values.map(({ value, label: text }) =>
    `<option value="${escapeHtml(value)}"${value === chosen ? " selected" : ""}>${escapeHtml(text)}</option>`).join("")}</select></label>`;
}

/** One region of the draft: its switch, its size, its units used, its widgets in order, and its "Add widget" choice. */
function regionFieldset(layout: LayoutArrangement, region: RegionName, registry: readonly WidgetType[]) {
  const { on, size, placements } = layout.regions[region];
  const label = regionLabel(region);
  const orientation = orientationOf(region);
  const widgets = placements.map((placement, index) => {
    const type = registry.find(({ type: registered }) => registered === placement.type);
    const name = placementName(placement, registry);
    const units = type && widgetUnits(type, orientation, placement.size);
    const sizeText = units === undefined ? `${placement.size}` : `${placement.size}, ${units} ${units === 1 ? "unit" : "units"}`;
    return `<li><span>${escapeHtml(type ? `${name}, ${sizeText}` : capitalised(name))}</span>`
      + hidden(placementField(region, index, "type"), placement.type) + hidden(placementField(region, index, "size"), placement.size)
      + Object.entries(placement.options).map(([option, value]) => hidden(optionField(region, index, option), value)).join("")
      + button({ kind: "remove", region, index }, "Remove", `Remove ${name} from the ${label}`) + "</li>";
  }).join("");
  const choices = addChoices(layout, region, registry);
  const add = choices.length === 0 ? `<p class="help">No widget is left to add to the ${label}.</p>`
    : select(regionField(region, "add"), `Widget to add to the ${label}`, choices)
      + button({ kind: "add", region }, "Add widget", `Add widget to the ${label}`);
  return `
      <fieldset class="layout-region">
        <legend>${capitalised(label)}</legend>
        ${hidden(regionField(region, "on"), on ? "on" : "off")}
        <p class="layout-units">${on ? "On" : "Off"}: ${regionUnitsUsed(layout, region, registry)} of ${regionCapacity(layout, region)} units used</p>
        ${on ? button({ kind: "turn-off", region }, "Turn off", `Turn off the ${label}`) : button({ kind: "turn-on", region }, "Turn on", `Turn on the ${label}`)}
        ${select(regionField(region, "size"), `Size of the ${label}`, sizesOf(region).map((value) => ({ value, label: capitalised(value) })), size)}
        ${button({ kind: "show" }, "Set size", `Set size of the ${label}`)}
        ${widgets ? `<ol class="layout-widgets">${widgets}</ol>` : `<p class="help">The ${label} holds no widget.</p>`}
        ${add}
      </fieldset>`;
}

/**
 * The schematic of the frame drawn from the draft: the navigation bar, the regions that are on with the widgets each
 * renders, in order, and the calendar between them. Sizes are names the stylesheet gives dimensions to.
 */
function schematic(layout: LayoutArrangement, registry: readonly WidgetType[]) {
  const bar = `<div class="schematic-bar schematic-bar-${layout.navigation}">Navigation bar</div>`;
  const region = (name: RegionName) => {
    const { on, size, placements } = layout.regions[name];
    if (!on) return "";
    const widgets = placements.flatMap((placement) => {
      const type = registry.find(({ type: registered }) => registered === placement.type);
      const units = type && widgetUnits(type, orientationOf(name), placement.size);
      return type && units !== undefined
        ? [`<span class="schematic-widget schematic-units-${units}">${escapeHtml(widgetTitle(type, optionsWithDefaults(type, placement.options)))}</span>`] : [];
    });
    return `<div class="schematic-region schematic-${name} schematic-size-${size}">${widgets.join("")}</div>`;
  };
  return `
    <figure class="layout-schematic">
      <figcaption>The wall display with this draft</figcaption>
      <div class="schematic-frame">${layout.navigation === "top" ? bar : ""}${region("top")}${region("left")}<div class="schematic-calendar">Calendar</div>${region("right")}${region("bottom")}${layout.navigation === "bottom" ? bar : ""}</div>
    </figure>`;
}

function problemList(problems: readonly LayoutProblem[]) {
  if (problems.length === 0) return "";
  return `<p class="error">This layout does not fit the wall display. Fix each problem before saving:</p>
    <ul class="layout-problems">${problems.map(({ sentence }) => `<li>${escapeHtml(sentence)}</li>`).join("")}</ul>`;
}

/**
 * The layout editor's page, showing the draft given, held at the revision given, with every problem it has as Save
 * would find it, and a notice or an error when there is one.
 */
export function layoutEditorPage(
  layout: LayoutArrangement, revision: string, registry: readonly WidgetType[], { notice, error }: { notice?: EditorNotice; error?: string } = {},
) {
  return adminPage("Wall layout", `
    <p>Every paired wall display shows this layout. A change is a draft until it is saved.</p>
    ${notice ? notices[notice] : ""}
    ${errorMessage(error)}
    ${problemList(layoutProblems(layout, registry))}
    ${schematic(layout, registry)}
    <form method="post" action="${wallLayoutPaths.editor}" class="layout-editor">
      ${hidden(layoutEditorFields.revision, revision)}
      <fieldset class="layout-navigation">
        <legend>Navigation bar</legend>
        ${select(layoutEditorFields.navigation, "Navigation bar position", navigationPositions.map((value) => ({ value, label: positionLabels[value] })), layout.navigation)}
        ${button({ kind: "show" }, "Move", "Move the navigation bar")}
      </fieldset>${regionNames.map((region) => regionFieldset(layout, region, registry)).join("")}
      <p class="layout-actions">
        ${button({ kind: "save" }, "Save wall layout", "Save wall layout")}
        <a class="cancel" href="/admin">Cancel</a>
      </p>
    </form>`);
}

/** The answer to a draft that names something the layout does not know: nothing is shown of it, and nothing is stored. */
export function refusedDraftPage(sentence: string) {
  return adminPage("Wall layout not changed", `
    ${errorMessage(sentence)}
    <p class="actions"><a href="${wallLayoutPaths.editor}">Open the layout editor again</a></p>`);
}

/** The wall layout's section of the household administration page: the way into the layout editor. */
export function wallLayoutSection() {
  return `
    <h2>Wall layout</h2>
    <p>Every paired wall display shows the household's one layout: the regions around the calendar, their widgets and the navigation bar.</p>
    <p><a href="${wallLayoutPaths.editor}">Edit the wall layout</a></p>`;
}
