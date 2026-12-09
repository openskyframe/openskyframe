// The household's layout of the wall display: one arrangement that every paired wall display shows. It holds the
// navigation bar's position and the four regions around the calendar, each on or off, with its size and its ordered
// widget placements; calendar-only mode joins it later. It is stored as records beside the household record, and a
// household with none stored is shown the default. This module decides whether a layout fits the reference frame,
// and renders the regions with the widgets registered against the widget contract (wall-widgets.ts).
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { escapeHtml } from "./page-shell.ts";
import { unavailableWhileDisconnected } from "./browser/kept-regions.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import type { TableDeclaration } from "./credential-registry.ts";
import { sizes } from "./design-tokens.ts";
import type { Period } from "./event-timing.ts";
import type { WallCalendar } from "./native-calendar.ts";
import { noOperationalLog, type OperationalLog } from "./operational-log.ts";
import {
  optionsWithDefaults, optionValues, widgetSizes, widgetUnits, type Orientation, type WidgetRendering, type WidgetSize, type WidgetType,
} from "./wall-widgets.ts";

/** Where the navigation bar sits: stable wire names, stored and posted as they are written here. */
export const navigationPositions = ["top", "bottom"] as const;
export type NavigationPosition = typeof navigationPositions[number];

/** The four regions around the calendar, in the order the layout lists them: stable wire names. */
export const regionNames = ["top", "right", "bottom", "left"] as const;
export type RegionName = typeof regionNames[number];

/** A side region's sizes, its width, and a top or bottom region's, its height: stable wire names. */
export const sideRegionSizes = ["narrow", "medium", "wide"] as const;
export const endRegionSizes = ["short", "medium", "tall"] as const;
export type RegionSize = typeof sideRegionSizes[number] | typeof endRegionSizes[number];

/** One widget in one region, with its size and its type's options. */
export interface WidgetPlacement {
  type: string;
  size: WidgetSize;
  options: Readonly<Record<string, string>>;
}

export interface RegionLayout {
  on: boolean;
  size: RegionSize;
  /** In the order they are packed from the start of the region, with no holes. */
  placements: readonly WidgetPlacement[];
}

export interface WallLayout {
  navigation: NavigationPosition;
  regions: Readonly<Record<RegionName, RegionLayout>>;
  /** Drawn anew by every stored change, so that a wall display can tell the layout changed. */
  revision: string;
}

/**
 * The regions of a household that has stored none, the default ("Right rail"): the right region at medium width
 * holding the clock small, and below it upcoming events and the agenda, each medium, 7 of its 8 units; the other
 * three off at their middle size.
 */
export const defaultRegions: Readonly<Record<RegionName, RegionLayout>> = {
  top: { on: false, size: "medium", placements: [] },
  right: { on: true, size: "medium", placements: [
    { type: "clock", size: "small", options: {} }, { type: "upcoming", size: "medium", options: {} },
    { type: "agenda", size: "medium", options: {} },
  ] },
  bottom: { on: false, size: "medium", placements: [] },
  left: { on: false, size: "medium", placements: [] },
};

/** The layout of a household that has stored none: the navigation bar at the bottom, and the default regions. */
export const defaultLayout: WallLayout = { navigation: "bottom", regions: defaultRegions, revision: "default" };

/** A side region (left, right) is a column of units; a top or bottom region is a row of them. */
export function orientationOf(region: RegionName): Orientation {
  return region === "left" || region === "right" ? "column" : "row";
}

const regionLabels: Record<RegionName, string> = { top: "Top region", right: "Right region", bottom: "Bottom region", left: "Left region" };

/**
 * A layout as it may arrive from a draft, with nothing checked: any region name, size, type and option. A stored
 * layout is one too.
 */
export interface LayoutDraft {
  regions: Readonly<Record<string, { on: boolean; size: string; placements: readonly { type: string; size: string; options: Readonly<Record<string, string>> }[] }>>;
}

const frame = sizes.frame;

/**
 * How many units a region has in the reference frame. A top or bottom region always has 12. A side region has one for
 * each 96 px of its height plus a 16 px gap, and its height is what the frame leaves between the top and bottom
 * regions that are on, under the navigation bar.
 */
export function regionCapacity(draft: LayoutDraft, region: RegionName) {
  if (orientationOf(region) === "row") return frame.rowUnits;
  const heightOf = (end: "top" | "bottom") => {
    const { on, size } = draft.regions[end] ?? { on: false, size: "" };
    const height = (frame.endRegion as Record<string, number>)[size];
    return on && height !== undefined ? height + frame.gap : 0;
  };
  const height = frame.height - 2 * frame.margin - frame.navigationBar - frame.gap - heightOf("top") - heightOf("bottom");
  return Math.floor((height + frame.gap) / (frame.unit + frame.gap));
}

/** How many of a region's units its widgets take: a placement whose type is not registered, or that does not fit there, takes none. */
export function regionUnitsUsed(draft: LayoutDraft, region: RegionName, registry: readonly WidgetType[]) {
  const orientation = orientationOf(region);
  return (draft.regions[region]?.placements ?? []).reduce((used, placement) => {
    const type = registry.find(({ type: registered }) => registered === placement.type);
    return used + ((type && widgetUnits(type, orientation, placement.size)) ?? 0);
  }, 0);
}

/** One reason a layout does not fit, with the region it is about. */
export interface LayoutProblem {
  region: string;
  sentence: string;
}

const listed = (values: readonly string[]) => values.length < 2 ? values.join("")
  : `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`;

/**
 * Every reason the layout given does not fit the reference frame with the widget types registered, each naming its
 * region, in the order of the layout's regions and placements. A layout that fits has none. A placement whose type is
 * not registered is no problem: it is kept, and counts once its type is registered again.
 */
export function layoutProblems(draft: LayoutDraft, registry: readonly WidgetType[]): LayoutProblem[] {
  const problems: LayoutProblem[] = [];
  const placed = new Map<string, number>();
  for (const [name, { on, size, placements }] of Object.entries(draft.regions)) {
    if (!(regionNames as readonly string[]).includes(name)) {
      problems.push({ region: name, sentence: `There is no region named “${name}”: the regions are top, right, bottom and left.` });
      continue;
    }
    const region = name as RegionName;
    const label = regionLabels[region].toLowerCase();
    const orientation = orientationOf(region);
    const regionSizes = orientation === "column" ? sideRegionSizes : endRegionSizes;
    if (!(regionSizes as readonly string[]).includes(size)) {
      problems.push({ region, sentence: `The ${label} has no size named “${size}”: choose ${listed(regionSizes)}.` });
    }
    for (const placement of placements) {
      const type = registry.find(({ type: registered }) => registered === placement.type);
      if (!type) continue;
      const title = type.title;
      const units = widgetUnits(type, orientation, placement.size);
      const declared = Object.keys(type.fits[orientation] ?? {});
      if (!(widgetSizes as readonly string[]).includes(placement.size)) {
        problems.push({ region, sentence: `The ${title} widget in the ${label} has no size named “${placement.size}”: choose ${listed(widgetSizes)}.` });
      } else if (declared.length === 0) {
        problems.push({ region, sentence: `The ${title} widget cannot be placed in the ${label}.` });
      } else if (units === undefined) {
        problems.push({ region, sentence: `The ${title} widget cannot be ${placement.size} in the ${label}: it can be ${listed(declared)} there.` });
      }
      for (const [option, value] of Object.entries(placement.options)) {
        const declaredOption = type.options.find(({ name: optionName }) => optionName === option);
        if (!declaredOption) {
          problems.push({ region, sentence: `The ${title} widget in the ${label} has no option named “${option}”.` });
        } else if (!optionValues(declaredOption).includes(value)) {
          problems.push({ region, sentence: `The ${title} widget in the ${label} cannot have “${value}” for ${declaredOption.label}: choose ${listed(optionValues(declaredOption))}.` });
        }
      }
      const distinctBy = type.repeatableBy === undefined ? "" : optionsWithDefaults(type, placement.options)[type.repeatableBy];
      const key = JSON.stringify([type.type, distinctBy]);
      const times = (placed.get(key) ?? 0) + 1;
      placed.set(key, times);
      if (times === 2) {
        problems.push({
          region, sentence: type.repeatableBy === undefined
            ? `The ${title} widget is placed more than once, the second time in the ${label}: a layout holds one. Remove one of them.`
            : `The ${title} widget for “${distinctBy}” is placed more than once, the second time in the ${label}: a layout holds one for each. Remove one of them.`,
        });
      }
    }
    if (on) {
      const capacity = regionCapacity(draft, region);
      const needed = regionUnitsUsed(draft, region, registry);
      if (needed > capacity) {
        problems.push({
          region, sentence: `The ${label} holds ${capacity} units and its widgets need ${needed}. `
            + "Removing or shrinking a widget, or turning off a region, will fix it.",
        });
      }
    }
  }
  return problems;
}

/** The heading of a placed widget: its type's title, and for a repeatable type the option value that tells it apart. */
function widgetTitle(type: WidgetType, options: Readonly<Record<string, string>>) {
  if (type.repeatableBy === undefined) return type.title;
  const option = type.options.find(({ name }) => name === type.repeatableBy);
  const value = options[type.repeatableBy] ?? "";
  return `${type.title}: ${option?.values?.().find((choice) => choice.value === value)?.label ?? value}`;
}

/** What every widget on a page is rendered with: what the page was rendered with. */
export interface WidgetPage {
  householdTimezone: string;
  now: number;
  canEdit: boolean;
  returnTo: string;
  /**
   * The wall display's authorized view of a period a widget asked for (`widgetPeriods`), read in the same transaction
   * as the calendar the page shows. A widget that asks for a period it is not given is shown in its error state.
   */
  calendarOf?: (period: Period) => WallCalendar | undefined;
}

/** The placements that are rendered: those in regions that are on, whose type is registered and fits where it is. */
function renderedPlacements(layout: Pick<WallLayout, "regions">, registry: readonly WidgetType[]) {
  return regionNames.flatMap((region) => {
    const { on, placements } = layout.regions[region];
    if (!on) return [];
    const orientation = orientationOf(region);
    return placements.map((placement, index) => {
      const type = registry.find(({ type: registered }) => registered === placement.type);
      const units = type && widgetUnits(type, orientation, placement.size);
      return { region, orientation, index, placement, type, units };
    });
  });
}

/** The same period, however many widgets ask for it, is read once. */
export function periodKey(period: Period) {
  return JSON.stringify([period.householdTimezone, period.firstDate, period.lastDate]);
}

/**
 * The periods the widgets of the regions that are on ask for, each once: the store reads the wall display's
 * authorized view of each in the transaction it reads the calendar in, and the page gives them back (`calendarOf`).
 */
export function widgetPeriods(
  layout: Pick<WallLayout, "regions">, registry: readonly WidgetType[], { householdTimezone, now }: Pick<WidgetPage, "householdTimezone" | "now">,
): Period[] {
  const periods = new Map<string, Period>();
  for (const { type, units, placement } of renderedPlacements(layout, registry)) {
    if (!type?.period || units === undefined) continue;
    const period = type.period({ options: optionsWithDefaults(type, placement.options), householdTimezone, now });
    periods.set(periodKey(period), period);
  }
  return [...periods.values()];
}

/**
 * The regions of a layout that are on, each with its widgets in order, ready for the wall frame. A placement whose
 * type is not registered, or that does not fit where it is, is rendered as nothing. A widget whose rendering throws
 * is shown in its error state, and the failure is logged with the type and nothing of its content.
 */
export function wallRegions(
  layout: Pick<WallLayout, "regions">, registry: readonly WidgetType[], page: WidgetPage, log: OperationalLog = noOperationalLog,
  { disconnected = false }: { disconnected?: boolean } = {},
): Partial<Record<RegionName, string>> {
  const { calendarOf, ...given } = page;
  const placed = renderedPlacements(layout, registry);
  const rendered: Partial<Record<RegionName, string>> = {};
  for (const region of regionNames) {
    const { on, size } = layout.regions[region];
    if (!on) continue;
    const widgets = placed.filter((each) => each.region === region).map(({ orientation, index, placement, type, units }) => {
      if (!type || units === undefined) return "";
      const options = optionsWithDefaults(type, placement.options);
      const title = escapeHtml(widgetTitle(type, options));
      let rendering: WidgetRendering;
      if (disconnected && !type.keptWhileDisconnected) {
        // Its content is not kept: nothing of it is rendered, and its title says why it is missing.
        rendering = { state: "disconnected", content: `<p class="widget-unavailable">${unavailableWhileDisconnected}</p>` };
      } else {
        try {
          const calendar = type.period && calendarOf?.(type.period({ options, householdTimezone: page.householdTimezone, now: page.now }));
          if (type.period && !calendar) throw new Error("The widget was given no calendar for its period.");
          rendering = type.render({ region, orientation, size: placement.size, options, ...given, ...(calendar ? { calendar } : {}) });
        } catch {
          log({ step: "widget", outcome: "failed", type: type.type });
          rendering = { state: "error", content: `<p class="widget-error">${title} could not be shown.</p>` };
        }
      }
      const heading = `widget-${region}-${index + 1}`;
      const headingText = rendering.heading
        ? `<a href="${escapeHtml(rendering.heading.href)}" aria-label="${escapeHtml(rendering.heading.name)}">${title}</a>` : title;
      const kept = type.keptWhileDisconnected ? ` ${wallHooks.widgetKept}` : "";
      const section = `<section class="widget" ${wallHooks.widget}="${escapeHtml(type.type)}"${kept} ${wallHooks.widgetUnits}="${units}" `
        + `${wallHooks.widgetState}="${rendering.state}" aria-labelledby="${heading}"><h2 id="${heading}">${headingText}</h2>${rendering.content}</section>`;
      return disconnected ? withoutLinksOrForms(section) : section;
    });
    rendered[region] = `<aside class="region" ${wallHooks.region}="${region}" ${wallHooks.regionSize}="${size}" aria-label="${regionLabels[region]}">${widgets.join("")}</aside>`;
  }
  return rendered;
}

/**
 * Widget markup with nothing in it that can be tapped, as the disconnected calendar snapshot keeps it: each form is
 * removed, and each link becomes a span that keeps its class, its hooks and its text, without its address or the
 * accessible name that named it as a link (browser/kept-regions.ts does the same to a page's own markup). The markup
 * is the server's own, whose attribute values are escaped, so no `>` stands inside a tag.
 */
function withoutLinksOrForms(markup: string) {
  return markup.replace(/<form\b[\s\S]*?<\/form>/g, "")
    .replace(/<a\b([^>]*)>/g, (_link, attributes: string) => `<span${attributes.replace(/\s(?:href|aria-label)="[^"]*"/g, "")}>`)
    .replaceAll("</a>", "</span>");
}

/**
 * The regions as the disconnected calendar page shows them, in the frame's document order (top, left, right, bottom):
 * kept widgets' content without links or forms, and every other widget's title and "Unavailable while disconnected".
 * Empty when no region is on.
 */
export function disconnectedRegions(
  layout: Pick<WallLayout, "regions">, registry: readonly WidgetType[], page: WidgetPage, log: OperationalLog = noOperationalLog,
) {
  const regions = wallRegions(layout, registry, page, log, { disconnected: true });
  return (["top", "left", "right", "bottom"] as const).map((region) => regions[region] ?? "").join("");
}

/** Where administration changes the layout, and the field the navigation bar's position is posted in. */
export const wallLayoutPaths = { navigation: "/admin/layout/navigation" } as const;
export const navigationPositionField = "position";

/** The layout holds no secret. A restored household keeps it. */
export const wallLayoutTables: readonly TableDeclaration[] = [
  { table: "wall_layout", holds: "no-secret", onRestore: "kept" },
  { table: "wall_layout_region", holds: "no-secret", onRestore: "kept" },
  { table: "wall_widget_placement", holds: "no-secret", onRestore: "kept" },
];

export function isNavigationPosition(value: unknown): value is NavigationPosition {
  return typeof value === "string" && (navigationPositions as readonly string[]).includes(value);
}

function isOneOf<Value extends string>(values: readonly Value[], value: unknown): value is Value {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

export function prepareWallLayout(database: DatabaseSync) {
  const read = database.prepare("SELECT navigation_position, revision FROM wall_layout WHERE singleton = 1");
  const readRegions = database.prepare("SELECT region, turned_on, size FROM wall_layout_region");
  const readPlacements = database.prepare("SELECT region, type, size, options FROM wall_widget_placement ORDER BY region, position");
  const write = database.prepare(`
    INSERT INTO wall_layout (singleton, navigation_position, revision) VALUES (1, ?, ?)
    ON CONFLICT (singleton) DO UPDATE SET navigation_position = excluded.navigation_position, revision = excluded.revision
  `);
  const removePlacements = database.prepare("DELETE FROM wall_widget_placement");
  const removeRegions = database.prepare("DELETE FROM wall_layout_region");
  const writeRegion = database.prepare("INSERT INTO wall_layout_region (region, turned_on, size) VALUES (?, ?, ?)");
  const writePlacement = database.prepare("INSERT INTO wall_widget_placement (region, position, type, size, options) VALUES (?, ?, ?, ?, ?)");
  const invalid = () => new Error("The stored wall layout is invalid.");

  /** The stored regions, or the default's when none are stored. */
  function storedRegions(): Record<RegionName, RegionLayout> {
    const rows = readRegions.all();
    if (rows.length === 0) return { ...defaultRegions };
    const placements = readPlacements.all();
    const regions = { ...defaultRegions };
    for (const region of regionNames) {
      const row = rows.find((stored) => stored.region === region);
      if (!row || !isOneOf([...sideRegionSizes, ...endRegionSizes], row.size)) throw invalid();
      const held = placements.filter((placement) => placement.region === region).map(({ type, size, options }) => {
        if (typeof type !== "string" || !isOneOf(widgetSizes, size) || typeof options !== "string") throw invalid();
        const parsed: unknown = JSON.parse(options);
        if (typeof parsed !== "object" || parsed === null || Object.values(parsed).some((value) => typeof value !== "string")) throw invalid();
        return { type, size, options: parsed as Record<string, string> };
      });
      regions[region] = { on: row.turned_on === 1, size: row.size, placements: held };
    }
    return regions;
  }

  function stored(): WallLayout {
    const row = read.get();
    const regions = storedRegions();
    if (!row) return { ...defaultLayout, regions };
    const { navigation_position: navigation, revision } = row;
    if (!isNavigationPosition(navigation) || typeof revision !== "string") throw invalid();
    return { navigation, regions, revision };
  }

  return {
    /** The layout every paired wall display shows: the stored one, or the default. */
    read: stored,
    /** Stores the navigation bar's position under a new revision, unless it is the position the layout has. */
    moveNavigationBar(navigation: NavigationPosition) {
      if (stored().navigation === navigation) return;
      write.run(navigation, randomUUID());
    },
    /**
     * Stores the regions given, all four, under a new revision, keeping the navigation bar where it is. The caller
     * has checked that they fit (`layoutProblems`) inside the transaction it stores them in.
     */
    storeRegions(regions: Readonly<Record<RegionName, RegionLayout>>) {
      const { navigation } = stored();
      removePlacements.run();
      removeRegions.run();
      for (const region of regionNames) {
        const { on, size, placements } = regions[region];
        writeRegion.run(region, on ? 1 : 0, size);
        placements.forEach(({ type, size: widgetSize, options }, position) => {
          writePlacement.run(region, position, type, widgetSize, JSON.stringify(options));
        });
      }
      write.run(navigation, randomUUID());
    },
  };
}

/**
 * The revision the calendar page carries and the snapshot reply gives: it covers the calendar the page shows, the
 * layout it is arranged in and the regions as rendered, so a wall display reloads when any of them changes.
 */
export function calendarPageRevision(calendarRevision: string, layout: WallLayout, regions: Partial<Record<RegionName, string>>) {
  return createHash("sha256").update(JSON.stringify({ calendar: calendarRevision, layout: layout.revision, regions })).digest("hex");
}

const positionLabels: Record<NavigationPosition, string> = { top: "Top", bottom: "Bottom" };

/** The wall layout's section of the household administration page. */
export function wallLayoutSection(layout: WallLayout, saved: boolean) {
  return `
    <h2>Wall layout</h2>
    ${saved ? '<p role="status">Wall layout saved.</p>' : ""}
    <form method="post" action="${wallLayoutPaths.navigation}">
      <label>Navigation bar position<select name="${navigationPositionField}">
        ${navigationPositions.map((position) =>
          `<option value="${position}"${position === layout.navigation ? " selected" : ""}>${escapeHtml(positionLabels[position])}</option>`).join("")}
      </select></label>
      <button type="submit">Save wall layout</button>
    </form>`;
}
