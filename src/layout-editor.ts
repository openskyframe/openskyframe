// The layout editor in household administration. It works without JavaScript: the whole draft travels in its form,
// and every control that changes the arrangement posts the draft and is answered with the editor showing the new
// draft. Nothing is stored until Save, which the layout module decides (wall-layout.ts). This module reads a posted
// draft, refusing one that names anything the layout does not know, applies one step to it, and draws the editor's
// page: each region with its switch, its size, its units used and its widgets, an "Add widget" choice, the problems
// the draft has, and a schematic of the frame drawn from the draft.
import { adminPage, errorMessage, escapeHtml, type PageError } from "./admin-view.ts";
import { inScopeOfItsOwn, linkBrowserScript } from "./browser-script.ts";
import { cannotBePlacedSentence, dropAction } from "./browser/layout-drag.ts";
import { wallCalendarPath, wallLayoutEditorPath, wallScriptPath } from "./browser/wall-addresses.ts";
import { wallFormFields, wallHooks } from "./browser/wall-markup.ts";
import { calendarOnlySwitch } from "./navigation-bar.ts";
import {
  defaultLayout, endRegionSizes, isNavigationPosition, layoutPresets, layoutProblems, navigationPositions, orientationOf, regionCapacity, regionNames, regionUnitsUsed,
  sideRegionSizes, wallLayoutPaths, widgetTitle,
  type LayoutArrangement, type LayoutPreset, type LayoutProblem, type NavigationPosition, type RegionLayout, type RegionName, type RegionSize, type WidgetPlacement,
} from "./wall-layout.ts";
import { wallPinEditorField, type wallPinField } from "./wall-pin.ts";
import { optionsWithDefaults, optionValues, widgetSizes, widgetUnits, type Orientation, type WidgetSize, type WidgetType } from "./wall-widgets.ts";

/**
 * The editor page's script, which is browser source (ADR-0013): the drag handles, linked with the line that hands
 * them the page. The editor works without it. At a wall display it comes after the wall script, which declares the same
 * names, so it has a scope of its own.
 */
export const layoutEditorScript = inScopeOfItsOwn(linkBrowserScript("layout-editor-page.ts") + "\nstartLayoutEditor(globalThis);");

/**
 * The editor's form fields: the held revision, the navigation bar's position and the action of the button pressed,
 * then for each region `<region>.on`, `<region>.size` and `<region>.add` (the type chosen to add), and for each of its
 * placements, numbered from 1 in order, `<region>.<n>.type`, `<region>.<n>.size` and `<region>.<n>.option.<name>`.
 */
export const layoutEditorFields = { revision: "revision", navigation: "navigation", action: wallFormFields.layoutAction, saveUnanswered: "saveUnanswered" } as const;

const regionField = (region: RegionName, part: "on" | "size" | "add") => `${region}.${part}`;
const placementField = (region: RegionName, index: number, part: "type" | "size") => `${region}.${index + 1}.${part}`;
const optionField = (region: RegionName, index: number, option: string) => `${region}.${index + 1}.option.${option}`;

/**
 * What a button asks of the draft: the action field's value names it, and the region and placement it is about. A
 * widget's size and options, like a region's size and the navigation bar's position, are fields: the step `show`
 * applies them as posted.
 */
export type EditorStep =
  | { kind: "show" }
  | { kind: "turn-on" | "turn-off" | "add"; region: RegionName }
  | { kind: "remove" | "move-earlier" | "move-later"; region: RegionName; index: number }
  | { kind: "move"; region: RegionName; index: number; to: RegionName }
  | { kind: "drop"; region: RegionName; index: number; to: RegionName; position: number }
  | { kind: "preset"; preset: LayoutPreset }
  | { kind: "restore-default" }
  | { kind: "save" };

const stepValue = (step: EditorStep) => {
  switch (step.kind) {
    case "show": case "save": case "restore-default": return step.kind;
    case "preset": return `preset:${step.preset.name}`;
    case "remove": case "move-earlier": case "move-later": return `${step.kind}:${step.region}:${step.index + 1}`;
    case "move": return `move:${step.region}:${step.index + 1}:${step.to}`;
    case "drop": return dropAction(step.region, step.index, step.to, step.position);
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
  | { status: "draft"; layout: LayoutArrangement; revision: string; step: EditorStep; adding: Partial<Record<RegionName, string>>; saveUnanswered: boolean }
  | { status: "refused"; sentence: string };

/**
 * Reads the draft the editor's form posted. A draft that names a region, a region size, a widget size, a type, an
 * option or an option value the layout does not know, or a field the form does not have, is refused whole. A type
 * that is not registered, and an option value its component's data no longer has (a list that was deleted), are known
 * when the stored layout holds them: each is kept, and its widget can be changed, moved or removed.
 */
export function readPostedDraft(form: URLSearchParams, registry: readonly WidgetType[], stored: LayoutArrangement): PostedDraft {
  const storedPlacements = regionNames.flatMap((region) => stored.regions[region].placements);
  const keptTypes = new Set(storedPlacements.map(({ type }) => type));
  const keptValue = (type: string, option: string, value: string) =>
    storedPlacements.some((placement) => placement.type === type && placement.options[option] === value);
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
        if (type && declared && !optionValues(declared).includes(value) && !keptValue(type.type, name, value)) {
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
  return { status: "draft", layout: { navigation, regions }, revision, step, adding, saveUnanswered: fields.get(layoutEditorFields.saveUnanswered) === "yes" };
}

function readStep(value: string, regions: Record<RegionName, RegionLayout>): EditorStep | undefined {
  if (value === "show" || value === "save" || value === "restore-default") return { kind: value };
  if (value.startsWith("preset:")) {
    const preset = layoutPresets.find(({ name }) => name === value.slice("preset:".length));
    return preset && { kind: "preset", preset };
  }
  const [kind, region, position, to, ...more] = value.split(":");
  if (kind === "drop") return readDrop(region, position, to, more, regions);
  if (!isRegionName(region ?? "") || more.length > 0) return undefined;
  const named = region as RegionName;
  if ((kind === "turn-on" || kind === "turn-off" || kind === "add") && position === undefined) return { kind, region: named };
  const index = Number(position) - 1;
  const count = regions[named].placements.length;
  if (!Number.isInteger(index) || index < 0 || index >= count) return undefined;
  if (kind === "move") return to !== undefined && isRegionName(to) && to !== named ? { kind, region: named, index, to } : undefined;
  if (to !== undefined) return undefined;
  if (kind === "remove") return { kind, region: named, index };
  if (kind === "move-earlier" && index > 0) return { kind, region: named, index };
  if (kind === "move-later" && index < count - 1) return { kind, region: named, index };
  return undefined;
}

/**
 * The step a drag in the editor posts (layout-drag.ts): the widget at a place in one region, and the place it takes in
 * the same region or another, counted as the places are after the move. A drop that would leave the draft as it is,
 * or a place outside the region, is no step.
 */
function readDrop(region: string | undefined, position: string | undefined, to: string | undefined, more: string[], regions: Record<RegionName, RegionLayout>) {
  const [place, ...beyond] = more;
  if (!isRegionName(region ?? "") || !isRegionName(to ?? "") || beyond.length > 0) return undefined;
  const [from, into] = [region as RegionName, to as RegionName];
  const [index, target] = [Number(position) - 1, Number(place) - 1];
  const count = regions[from].placements.length;
  const places = from === into ? count : regions[into].placements.length + 1;
  if (!Number.isInteger(index) || index < 0 || index >= count || !Number.isInteger(target) || target < 0 || target >= places) return undefined;
  if (from === into && target === index) return undefined;
  return { kind: "drop", region: from, index, to: into, position: target } as const;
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
  // A preset replaces the draft's regions and widgets, and leaves the navigation bar where it is; the default also puts it at the bottom.
  if (step.kind === "preset") return { layout: { ...layout, regions: step.preset.regions } };
  if (step.kind === "restore-default") return { layout: { ...layout, navigation: defaultLayout.navigation, regions: defaultLayout.regions } };
  const region = layout.regions[step.region];
  const changed = (next: Partial<RegionLayout>, more: Partial<Record<RegionName, RegionLayout>> = {}) =>
    ({ layout: { ...layout, regions: { ...layout.regions, [step.region]: { ...region, ...next }, ...more } } });
  const swapped = (one: number, other: number) => changed({
    placements: region.placements.map((placement, index) => index === one ? region.placements[other] : index === other ? region.placements[one] : placement),
  });
  switch (step.kind) {
    case "turn-on": return changed({ on: true });
    case "turn-off": return changed({ on: false });
    case "remove": return changed({ placements: region.placements.filter((_, index) => index !== step.index) });
    case "move-earlier": return swapped(step.index - 1, step.index);
    case "move-later": return swapped(step.index, step.index + 1);
    case "drop": {
      // The buttons pressed in turn: "Move to" the other region, which places the widget last, then "Move earlier" or
      // "Move later" until it has its place.
      let next = step.to === step.region ? { layout } : applyStep(layout, { kind: "move", region: step.region, index: step.index, to: step.to }, adding, registry);
      let at = step.to === step.region ? step.index : next.layout.regions[step.to].placements.length - 1;
      for (; !next.error && at > step.position; at -= 1) next = applyStep(next.layout, { kind: "move-earlier", region: step.to, index: at }, adding, registry);
      for (; !next.error && at < step.position; at += 1) next = applyStep(next.layout, { kind: "move-later", region: step.to, index: at }, adding, registry);
      return next.error ? { layout, error: next.error } : next;
    }
    case "move": {
      const placement = region.placements[step.index];
      const size = movedSize(placement, step.to, registry);
      if (!size) return { layout, error: cannotBePlacedSentence(placementName(placement, registry), step.to) };
      const target = layout.regions[step.to];
      return changed({ placements: region.placements.filter((_, index) => index !== step.index) }, {
        [step.to]: { ...target, placements: [...target.placements, { ...placement, size }] },
      });
    }
    case "add": {
      const choice = addChoices(layout, step.region, registry).find(({ value }) => value === adding[step.region]);
      if (!choice) return { layout, error: `Choose a widget the ${regionLabel(step.region)} offers.` };
      return changed({ placements: [...region.placements, choice.placement] });
    }
  }
}

/**
 * The size a widget moved to the region given has there: its present size when its type declares it for that
 * region's orientation, or else the size it would be added at. Nothing when its type declares no size there, or is
 * not registered.
 */
function movedSize(placement: WidgetPlacement, to: RegionName, registry: readonly WidgetType[]): WidgetSize | undefined {
  const type = registry.find(({ type: registered }) => registered === placement.type);
  if (!type) return undefined;
  const orientation = orientationOf(to);
  return widgetUnits(type, orientation, placement.size) !== undefined ? placement.size : addedSize(type, orientation);
}

/** What the editor tells beside the draft: the layout was saved, there was nothing to save, or it changed elsewhere. */
export type EditorNotice = "saved" | "unchanged" | "stale" | "stale after an unanswered save";

const notices: Record<EditorNotice, string> = {
  saved: '<p role="status">Wall layout saved. Every paired wall display shows it at its next check.</p>',
  unchanged: '<p role="status">Nothing to save: the draft is the stored wall layout.</p>',
  stale: '<p class="error" role="alert">The wall layout was changed elsewhere after this editor was opened. '
    + "Saving again stores this draft in its place.</p>",
  "stale after an unanswered save": '<p class="error" role="alert">The wall layout has changed since this editor was opened. '
    + "The change may be the save that got no answer. Saving again stores this draft in its place.</p>",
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

const unitsText = (units: number) => `${units} ${units === 1 ? "unit" : "units"}`;

/**
 * A choice that also holds the value given, so that the field posts it as it is when it is not among the choices,
 * labelled as its option calls a value its component no longer has, when it does.
 */
function holding(choices: readonly { value: string; label: string }[], value: string, goneLabel?: string) {
  return choices.some((choice) => choice.value === value) ? choices
    : [{ value, label: goneLabel ?? `${capitalised(value)}, not offered here` }, ...choices];
}

/**
 * A widget's size and options as fields of the form, with the button that applies them: the size chosen from the
 * sizes its type declares for the region's orientation, and each option from its values. The option that tells a
 * repeatable type's widgets apart (which list) is chosen as the others are, from every value it has: a value another
 * widget of the type shows is a problem at Save.
 */
function placementSettings(type: WidgetType, placement: WidgetPlacement, region: RegionName, index: number, where: string) {
  const orientation = orientationOf(region);
  const sizes = widgetSizes.flatMap((size) => {
    const units = widgetUnits(type, orientation, size);
    return units === undefined ? [] : [{ value: size as string, label: `${capitalised(size)}, ${unitsText(units)}` }];
  });
  const values = optionsWithDefaults(type, placement.options);
  const options = type.options.map((option) => {
    const choices = option.kind === "switch" ? [{ value: "on", label: "On" }, { value: "off", label: "Off" }] : (option.values?.() ?? []);
    return select(optionField(region, index, option.name), `${option.label} for ${where}`, holding(choices, values[option.name], option.goneLabel),
      values[option.name]);
  });
  const shown = options.some((option) => option.startsWith("<label>"));
  return select(placementField(region, index, "size"), `Size of ${where}`, holding(sizes, placement.size), placement.size)
    + options.join("") + button({ kind: "show" }, "Set", `Set size ${shown ? "and options " : ""}of ${where}`);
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
    const sizeText = units === undefined ? `${placement.size}` : `${placement.size}, ${unitsText(units)}`;
    const where = `${name} in the ${label}`;
    const movesTo = type ? regionNames.filter((to) => to !== region && movedSize(placement, to, [type]) !== undefined) : [];
    const order = [
      index > 0 ? button({ kind: "move-earlier", region, index }, "Move earlier", `Move earlier: ${name} in the ${label}`) : "",
      index < placements.length - 1 ? button({ kind: "move-later", region, index }, "Move later", `Move later: ${name} in the ${label}`) : "",
      ...movesTo.map((to) => button({ kind: "move", region, index, to }, `Move to ${to}`, `Move to ${to}: ${name} from the ${label}`)),
    ].join("");
    return `<li ${wallHooks.layoutWidget}="${escapeHtml(name)}" ${wallHooks.layoutMovesTo}="${movesTo.join(" ")}"><span class="layout-widget-name">${escapeHtml(type ? `${name}, ${sizeText}` : capitalised(name))}</span>`
      + hidden(placementField(region, index, "type"), placement.type)
      + (type ? placementSettings(type, placement, region, index, where) : hidden(placementField(region, index, "size"), placement.size)
        + Object.entries(placement.options).map(([option, value]) => hidden(optionField(region, index, option), value)).join(""))
      + order + button({ kind: "remove", region, index }, "Remove", `Remove ${name} from the ${label}`) + "</li>";
  }).join("");
  const choices = addChoices(layout, region, registry);
  const add = choices.length === 0 ? `<p class="help">No widget is left to add to the ${label}.</p>`
    : select(regionField(region, "add"), `Widget to add to the ${label}`, choices)
      + button({ kind: "add", region }, "Add widget", `Add widget to the ${label}`);
  return `
      <fieldset class="layout-region" ${wallHooks.layoutRegion}="${region}">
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
 * The editor as a wall display is given it, which has a wall PIN set: the household's current month (YYYY-MM), which
 * its script leaves for when the connection is lost, and whether the draft differs from the stored layout.
 */
export interface WallDoor {
  month: string;
  draftChanged: boolean;
  /** Whether a Save of this draft got no answer, so that the stored layout may have changed by it. */
  saveUnanswered?: boolean;
}

/**
 * The layout editor's page, showing the draft given, held at the revision given, with every problem it has as Save
 * would find it, and a notice or an error when there is one. In administration, or at a wall display (`wall`): there
 * it posts to the wall's address, Save carries the wall PIN, whose field the error may be about, Cancel returns to
 * the calendar, and the wall display's script keeps it current with the server.
 */
export function layoutEditorPage(
  layout: LayoutArrangement, revision: string, registry: readonly WidgetType[],
  { notice, error, wall }: { notice?: EditorNotice; error?: PageError<typeof wallPinField>; wall?: WallDoor } = {},
) {
  const wallForm = wall
    ? ` ${wallHooks.wallLayoutEditor}="${escapeHtml(wall.month)}" ${wallHooks.layoutDraftChanged}="${wall.draftChanged}"` : "";
  return adminPage("Wall layout", `
    <p>Every paired wall display shows this layout. A change is a draft until it is saved${wall ? " with the wall PIN" : ""}.</p>
    ${notice ? notices[notice] : ""}
    ${errorMessage(error?.message)}
    ${problemList(layoutProblems(layout, registry))}
    ${schematic(layout, registry)}
    <form method="post" action="${wall ? wallLayoutEditorPath : wallLayoutPaths.editor}" class="layout-editor"${wallForm}>
      ${hidden(layoutEditorFields.revision, revision)}
      <fieldset class="layout-navigation">
        <legend>Navigation bar</legend>
        ${select(layoutEditorFields.navigation, "Navigation bar position", navigationPositions.map((value) => ({ value, label: positionLabels[value] })), layout.navigation)}
        ${button({ kind: "show" }, "Move", "Move the navigation bar")}
      </fieldset>
      <fieldset class="layout-presets">
        <legend>Layout presets</legend>
        <p class="help">A preset replaces the regions and widgets of the draft, and leaves the navigation bar where it is. Restore default also puts the navigation bar at the bottom.</p>
        ${layoutPresets.map((preset) => button({ kind: "preset", preset }, preset.label, `Apply the ${preset.label} preset`)).join("")}
        ${button({ kind: "restore-default" }, "Restore default", "Restore default layout")}
      </fieldset>${regionNames.map((region) => regionFieldset(layout, region, registry)).join("")}${wall ? `
      <input type="hidden" name="${layoutEditorFields.saveUnanswered}" value="${wall.saveUnanswered ? "yes" : ""}" ${wallHooks.layoutSaveUnanswered}>
      <p class="layout-connection" role="status" ${wallHooks.layoutEditorStatus} hidden></p>
      ${wallPinEditorField(error)}` : ""}
      <p class="layout-actions">
        ${button({ kind: "save" }, "Save wall layout", "Save wall layout")}
        <a class="cancel" href="${wall ? wallCalendarPath : "/admin"}">Cancel</a>
      </p>
    </form>`, wall ? [wallScriptPath, wallLayoutPaths.editorScript] : wallLayoutPaths.editorScript);
}

/**
 * The answer to a draft that names something the layout does not know: nothing is shown of it, and nothing is stored.
 * It leads back to the editor it was posted from, in administration or at the wall display.
 */
export function refusedDraftPage(sentence: string, editor: string = wallLayoutPaths.editor) {
  return adminPage("Wall layout not changed", `
    ${errorMessage(sentence)}
    <p class="actions"><a href="${editor}">Open the layout editor again</a></p>`);
}

/**
 * The wall layout's section of the household administration page: calendar-only mode, as it is, with its switch, and
 * the way into the layout editor.
 */
export function wallLayoutSection(calendarOnly: boolean) {
  return `
    <h2>Wall layout</h2>
    <p>Every paired wall display shows the household's one layout: the regions around the calendar, their widgets and the navigation bar.</p>
    <p>${calendarOnly
      ? "Calendar-only mode is on: every wall display shows the calendar without its regions, and the layout keeps them for when it is turned off."
      : "Calendar-only mode is off: every wall display shows its regions around the calendar."}</p>
    ${calendarOnlySwitch(wallLayoutPaths.calendarOnly, calendarOnly)}
    <p><a href="${wallLayoutPaths.editor}">Edit the wall layout</a></p>`;
}
