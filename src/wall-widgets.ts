// The widget contract: what a widget type declares to the layout module, and what the frame gives every widget. A
// widget type is built into the server and registered here; there are no external or executable add-ons (PRD §5).
// The layout module (wall-layout.ts) validates placements against these declarations, places the widgets in their
// regions and draws each one inside the same outer element, a section headed by the type's display title.
import { agendaWidget } from "./agenda-widget.ts";
import { clockWidget } from "./clock-widget.ts";
import type { Period } from "./event-timing.ts";
import type { WallCalendar } from "./native-calendar.ts";
import { upcomingWidget } from "./upcoming-widget.ts";
import type { RegionName } from "./wall-layout.ts";

/** A side region is a column of units, a top or bottom region a row of them. */
export type Orientation = "column" | "row";

/** The sizes a widget may have: stable wire names, stored in a placement as they are written here. */
export const widgetSizes = ["small", "medium", "large"] as const;
export type WidgetSize = typeof widgetSizes[number];

/** DESIGN.md §7's states. Every state has visible text. */
export const widgetStates = ["loading", "empty", "ready", "stale", "disconnected", "permission denied", "error"] as const;
export type WidgetState = typeof widgetStates[number];

/** The values of an on/off option. */
export const switchValues = ["on", "off"] as const;

/**
 * One option of a widget type. The layout module validates and stores it, and never interprets it: the type reads
 * its value from the placement it renders.
 */
export interface WidgetOption {
  /** The stable name the placement stores the value under. */
  name: string;
  /** What the layout editor calls it. */
  label: string;
  /** A choice from a list of values, or an on/off switch whose values are `on` and `off`. */
  kind: "choice" | "switch";
  default: string;
  /** For a choice, its values now: a fixed list, or the current values of the component's data (which list). */
  values?: () => readonly { value: string; label: string }[];
  /**
   * For a choice whose values come from the component's data: what a stored value is called once the data no longer
   * has it, such as a list that was deleted. The layout keeps such a value until it is changed.
   */
  goneLabel?: string;
}

/** What the frame gives a widget to render: its placement, and what the page it is on was rendered with. */
export interface WidgetInput {
  region: RegionName;
  orientation: Orientation;
  size: WidgetSize;
  /** Every option the type declares, with its default where the placement stores none. */
  options: Readonly<Record<string, string>>;
  householdTimezone: string;
  /** The request's one reading of the server's clock, in milliseconds. */
  now: number;
  /** Whether this wall display may edit. */
  canEdit: boolean;
  /**
   * The calendar address the widget is shown on, which its links and forms return to. A widget's own links and
   * forms lead only to its own component's wall addresses.
   */
  returnTo: string;
  /**
   * For a type that asks for a period, the wall display's authorized view of that period, read in the same
   * transaction as the calendar the page shows: Calendar visibility is applied to it as to the calendar's views.
   */
  calendar?: WallCalendar;
}

/** What a type that needs calendar data is told when it asks for its period. */
export type WidgetPeriodInput = Pick<WidgetInput, "options" | "householdTimezone" | "now">;

/** A widget's rendering: its state, and its content, which the frame puts under the widget's title. */
export interface WidgetRendering {
  state: WidgetState;
  /** Markup with visible text, and no style attribute: sizes are the frame's, given by the stylesheet. */
  content: string;
  /**
   * When the title is a link: where it leads, a wall address, and its accessible name, which begins with the title
   * and tells it apart from the page's other links.
   */
  heading?: { href: string; name: string };
}

/** One placement and the state its rendering is in, which the conformance check renders and asserts. */
export interface WidgetExample {
  state: WidgetState;
  /** The options of the placement, beside the defaults. */
  options?: Readonly<Record<string, string>>;
  /** For a type that asks for a period: the authorized view it is given, at the conformance check's reading of the clock. */
  calendar?: (now: number) => WallCalendar;
}

export interface WidgetType {
  /** The stable type name the stored layout holds. */
  type: string;
  /** The widget's title, the label that names its section, and its name in the layout editor. */
  title: string;
  /**
   * Where it fits: for each orientation, the sizes it supports and the units each takes. A type that declares no
   * size for an orientation cannot be placed in the regions of that orientation.
   */
  fits: Partial<Record<Orientation, Partial<Record<WidgetSize, number>>>>;
  /**
   * Absent: the type is placed at most once. The name of one of its options: it is placed once for each distinct value
   * of that option, and each of its widgets is named by that value, so no two share an accessible name.
   */
  repeatableBy?: string;
  options: readonly WidgetOption[];
  /**
   * A type that needs calendar data asks for a period, and is given the wall display's authorized view of it
   * (`WidgetInput.calendar`). A type of another component reads its own component's data through that component.
   */
  period?(input: WidgetPeriodInput): Period;
  /** Whether the layout editor offers the type. A placed widget of an unavailable type is still rendered, by the type. */
  available(): boolean;
  /** Its rendering. Rendering that throws is shown as this one widget's error state, and is logged without its content. */
  render(input: WidgetInput): WidgetRendering;
  /**
   * Whether its rendered content may be kept in the disconnected calendar snapshot. When not, a disconnected wall
   * display shows its title and "Unavailable while disconnected".
   */
  keptWhileDisconnected: boolean;
  /** Placements that bring out each state it renders, for the conformance check; the frame's error state is checked for every type. */
  examples: readonly WidgetExample[];
}

/**
 * Every widget type the server holds. A component adds its type to this list: the layout module renders it, the
 * layout editor offers it, and the conformance check (test/wall-widgets.test.ts) runs it in every orientation and size
 * it declares.
 */
export const registeredWidgetTypes: readonly WidgetType[] = [clockWidget, upcomingWidget, agendaWidget];

/** The units a type's widget takes at a size in an orientation, or nothing when the type does not declare that size there. */
export function widgetUnits(type: WidgetType, orientation: Orientation, size: string) {
  return (type.fits[orientation] as Partial<Record<string, number>> | undefined)?.[size];
}

/** The placement's options, each the type declares, with the type's default where the placement stores none. */
export function optionsWithDefaults(type: WidgetType, stored: Readonly<Record<string, string>>) {
  return Object.fromEntries(type.options.map((option) => [option.name, stored[option.name] ?? option.default]));
}

/** The values an option may take: on and off for a switch, the values of a choice. */
export function optionValues(option: WidgetOption): readonly string[] {
  return option.kind === "switch" ? switchValues : (option.values?.() ?? []).map(({ value }) => value);
}
