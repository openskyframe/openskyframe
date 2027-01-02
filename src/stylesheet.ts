// The one stylesheet every page is drawn with. The server serves it at one fixed address and every page links it;
// the disconnected calendar page, which cannot ask the server for anything, carries the same text inline.
// It opens with the design tokens (design-tokens.ts) and names no colour of its own.
import { createHash } from "node:crypto";
import {
  endRegionsAttribute, filterRowAttribute, focusOutlineRoom, goesOnAttribute, headingFormClasses, headingYearClass, labelPlaceProperties, monthRoomAttribute, monthRowProperty, monthSpaceProperty, monthTextAttribute, monthWeekProperty,
  allDayHeightProperty, dayDateHeightProperty, navigationBarHeightProperty, timedRegion, timedRegionHookValues,
  toolbarHeadingHookValues, toolbarHeightProperty, wallHooks, weekHeadingProperty, weekLimits, weekViewHookValues,
} from "./browser/wall-markup.ts";
import type { MonthSpacing } from "./browser/wall-markup.ts";
import { paletteKeys, reducedEffectsDeclarations, rootFontSize, rootRem, sizes, tokenDeclarations, toolbarHeadingLineHeight } from "./design-tokens.ts";

/** Where the stylesheet is served: outside the wall display's addresses, to anyone, since it holds no household data. */
export const stylesheetPath = "/styles.css";

/**
 * What selects the root element of a page in reduced-effects mode, the appearance of a paired wall display that
 * states reduced effects: every surface opaque, nothing blurred and nothing moving, as for a browser that asks for
 * reduced motion or reduced transparency. It is as specific as :root, and comes after the theme a page states.
 */
export const reducedEffectsRoot = `[${wallHooks.appearanceEffects}="reduced"]`;

const reviewed = `[${wallHooks.reviewedEvent}]`;
const mutationStatus = `[${wallHooks.mutationStatus}]`;
const weekdays = `[${wallHooks.recurrenceWeekdays}]`;
const eventDetails = `[${wallHooks.eventDetails}]`;
const connectionMessage = `[${wallHooks.connectionMessage}]`;
const pairingCodeWarning = `[${wallHooks.pairingCodeWarning}]`;
const pairingCodeExpired = `[${wallHooks.pairingCodeExpired}]`;
const storedContent = `[${wallHooks.storedContent}]`;
const moreOnDate = `[${wallHooks.moreOnDate}]`;
// A month whose dates lay out what they draw in one of the ways given (MonthSpacing), as the page's script says it.
const monthLaid = (...spacings: MonthSpacing[]) => `.calendar:is(${spacings.map((spacing) => `[${monthRoomAttribute}="${spacing}"]`).join(", ")})`;
// What stands "+N more" at the end of the row of a date's number.
const moreBesideNumber = `position: absolute; top: var(${monthSpaceProperty}); right: var(--space-8); max-width: calc(100% - var(--touch) - 3 * var(--space-8));`;
// Where the month is short of room and a date is narrow, a number has no room beside its figures but what a touch area
// leaves. Today's figures need more for the round ends of their fill once the text is larger than usual, and none at the
// usual size. "+N more" beside them then has that much less room round its words.
const besideTodaysFigures = `max(0px, 0.85 * (1rem - ${rootFontSize}px))`;
// The width of today's fill for two figures, on a "+N more": a ch is a figure of its size, as bold.
const todaysWidth = `2ch * ${sizes.type.numeral / sizes.type.event} + 4px + 2 * ${besideTodaysFigures}`;
// The words of an empty month in the dates outside it, in a month that has what the selectors name.
const besideTheDates = (dates: string, ...also: string[]) => [monthLaid("numbers"), `[${monthRoomAttribute}]:has(td .meals)`]
  .map((calendar) => `${calendar}:has(${dates})${also.map((each) => each.startsWith(":") ? each : `:has(${each})`).join("")} > table ~ .empty`).join(", ");
const inOutsideDates = `display: flex; align-items: center; justify-content: center; left: auto; width: calc(2 / 7 * 100%); max-width: none; height: var(${monthWeekProperty});
  transform: none; padding: 0 var(--space-8); background: none; font-size: var(--type-label); line-height: 1.2; text-align: center;`;
// The list of a date that draws "+N more" and no event. Beside the number that takes no room under it but the list's own.
const withoutDrawnEntries = `td > .events:has(> li${moreOnDate}:not([hidden])):not(:has(> li:not([hidden], ${moreOnDate})))`;
// An event of a month's date that is drawn.
const drawnEntry = `.events > li:not([hidden], ${moreOnDate})`;
const toolbar = `[${wallHooks.toolbar}]`;
const region = (name?: string, size?: string) =>
  `[${wallHooks.region}${name ? `="${name}"` : ""}]${size ? `[${wallHooks.regionSize}="${size}"]` : ""}`;
const panelPage = `main[${wallHooks.eventPanel}]`;
const panel = `${panelPage} > section`;
/** The room at either side of what an event panel holds: less in a narrow window. */
const panelInset = "clamp(var(--space-16), 4vw, var(--space-32))";
const units = (count: number) => `[${wallHooks.widgetUnits}="${count}"]`;
// The surfaces of glass, each a capsule: a toolbar's heading and its controls, and the navigation bar.
const glass = ".wall-calendar header > *, .navigation-bar";
// A frame with any region in it, which holds the viewport and scrolls its centre within it. Any other scrolls the window.
const heldFrame = `.wall-calendar:has(> ${region()})`;
// The one lens edge, which every surface of glass has, frosted ones and the event panel among them.
const lensEdge = {
  surface: "position: relative; border: 0; box-shadow: var(--lens);",
  rim: `content: ""; position: absolute; inset: 0; padding: 2px; border-radius: inherit; background: var(--rim); pointer-events: none;
  mask: linear-gradient(currentColor 0 0) content-box exclude, linear-gradient(currentColor 0 0);`,
};
// The centre of a month that leaves the profile filter one row (text-size-fit.ts). A calendar that another stands in for
// says nothing, and nor does one that has meanwhile been given another view.
const oneFilterRow = `main:has(> .calendar[${filterRowAttribute}]:not([hidden]) > table)`;
/** How long the filter's toggles take to fade out at an end of their row: wider than the gap between two, so that one is always cut there. */
const filterFade = "calc(2 * var(--space-24))";
const frame = sizes.frame;
// A window tall enough, at its text size, for the calendar to scroll between bars that float over it. In a lower one, as
// wide as the calendar's least width, a frame with regions scrolls the window, without them, and its navigation bar
// keeps its place in the page. A narrower one, which the calendar may overflow sideways, still scrolls it in the centre.
const tallEnough = `(min-height: ${frame.leastHeight}rem)`;
const low = `(min-width: ${frame.calendar.width}px) and (max-height: calc(${frame.leastHeight}rem - 0.02px))`;
const holdsFrame = `${tallEnough}, (max-width: ${frame.calendar.width - 0.02}px)`;

// The timed region's grid: the hour axis, then as many tracks as every column count divides, and a row for each step.
// Each value a hook can carry has its rule (timedRegionHookValues), so that no place is written as a style: markup
// carries no style attribute, and a script sets only a sizing custom property through the CSSOM (ADR-0020).
const stepsInAnHour = 60 / timedRegion.stepMinutes;
const columnCounts = timedRegionHookValues[wallHooks.columns];
const tracks = columnCounts.reduce((lcm, count) => { let [a, b] = [lcm, count]; while (b) [a, b] = [b, a % b]; return lcm / a * count; }, 1);
const hook = (name: string, value: number) => `[${name}="${value}"]`;
const timedRegionPlaces = [
  ...timedRegionHookValues[wallHooks.firstHour].map((hour) => `${hook(wallHooks.firstHour, hour)} { grid-template-rows: ${hour ? `repeat(${hour * stepsInAnHour}, 0)` : "none"}; }`),
  ...timedRegionHookValues[wallHooks.startStep].map((step) => `${hook(wallHooks.startStep, step)} { grid-row-start: ${step + 1}; }`),
  ...timedRegionHookValues[wallHooks.endStep].map((step) => `${hook(wallHooks.endStep, step)} { grid-row-end: ${step + 1}; }`),
  ...columnCounts.flatMap((count) => timedRegionHookValues[wallHooks.column].filter((column) => column < count).map((column) =>
    `${hook(wallHooks.columns, count)}${hook(wallHooks.column, column)} { grid-column: ${2 + column * tracks / count} / span ${tracks / count}; }`)),
].join("\n");

// The week view's grid: the hour axis, then a column for each date; a row for the dates' headings, one for each lane
// its all-day region draws, one as tall as the longest list of meals under them, then one for the dates' timed regions. The
// headings stay in place while the meals and the timed regions scroll under them, and so do the lanes, unless they
// would take more than half of the height they share with the hours (all-day-room.ts). Each value a hook can carry has its rule (weekViewHookValues).
// The row of the week's date headings: its least height, or taller when a heading needs more, as the page's script
// measures it (text-size-fit.ts), so that a date of three lines and its focus outline stay whole. One row for all seven
// dates; the lanes, the timed regions and the band under the headings follow it. Without the script the row stays at
// its least height, 88 px, and a date that takes a third line, as with DejaVu Sans, runs past it: a case accepted in
// F12 of the accessibility record, as a wall page always runs its script and keeps its centre hidden until
// the script has run; with the default fonts every date takes at most two lines and fits (calendar-view-sizes.test.ts).
const weekDateRow = `max(var(--week-date-heading), var(${weekHeadingProperty}))`;

// The line height of a page's text.
const lineHeight = 1.45;
// Whether what reaches out of a size container is scrolled to. A browser that still gives such a container layout
// containment (Chrome before 129, Firefox before 133, Safari before 18.4) leaves it out of what the centre scrolls, and no hour
// could be reached there. None can be asked for that itself, so this asks for a property that came with it or later (Chrome
// 140, Firefox 145, Safari 18.4). Any other browser scrolls the hours alone in every window.
const overflowReachesOut = "(text-autospace: normal)";
// Where the hours have less than their least height, two of them, by the room they are given (below).
const hoursTooLow = `hours (height < ${rootRem(2 * sizes.timedRegion.hour)})`;
// The one line that says a view has nothing to show, its space and its edge among it.
const emptyLine = `calc(${lineHeight}em + 2 * var(--space-16) + 1px)`;
// The corners of what lies within the calendar's border.
const insideCalendar = "calc(var(--radius-calendar) - 1px)";
const weekDates = weekLimits.daysInAWeek;
/** A day view or a week view whose all-day events scroll away with the hours. */
const allDayScrolls = `[${wallHooks.allDayScrolls}]`;
const weekPlaces = [
  ...weekViewHookValues[wallHooks.lanes].map((lanes) => `.week-view${hook(wallHooks.lanes, lanes)} { grid-template-rows: ${weekDateRow} ${lanes ? `repeat(${lanes}, var(--week-lane)) ` : ""}min-content auto; }
.week-view${hook(wallHooks.lanes, lanes)} { scroll-padding-top: calc(${weekDateRow} + ${lanes} * var(--week-lane)); }
.week-view${hook(wallHooks.lanes, lanes)}::before { height: calc(${weekDateRow} + ${lanes} * var(--week-lane)); }`),
  ...weekViewHookValues[wallHooks.dayOfWeek].map((day) => {
    const date = hook(wallHooks.dayOfWeek, day);
    return `${date} > h2, ${date} > .blocks, ${date} > .meals, ${date}::before, ${date} > .lanes > li { grid-column-start: ${day + 2}; }`;
  }),
  ...weekViewHookValues[wallHooks.lane].map((lane) => `.lanes > ${hook(wallHooks.lane, lane)} { grid-row: ${lane + 2} / -1; top: calc(${weekDateRow} + ${lane} * var(--week-lane)); }`),
  // The lanes that scroll away do so under the headings, whose band ends above them, with its line in the 2 px that a
  // lane leaves above its entry.
  `.week-view${allDayScrolls} { scroll-padding-top: calc(${weekDateRow} + 2px); }
.week-view${allDayScrolls}::before { height: calc(${weekDateRow} + 2px); }
.week-view${allDayScrolls} .lanes > li { position: relative; top: auto; z-index: 1; }`,
  ...weekViewHookValues[wallHooks.days].map((days) => `.lanes > ${hook(wallHooks.days, days)} { grid-column-end: span ${days}; }`),
].join("\n");
// The sizes that follow a width here go down in steps, each a container query in rem and a size in rem. A size in a
// container's own unit would not do: Firefox enlarges it with the text, as it does any font size, past the width it was
// taken from. A size of a narrow week, in rem, is `slope` for each rem of the centre's width and `from` besides. The three slopes are such
// that in one window larger text always has larger dates and hours, and that "We", "30" and "AM" fit in DejaVu Sans.
const narrowWeekTypes = {
  date: { slope: 0.0793, from: 0.04, most: sizes.type.heading },
  weekday: { slope: 0.0635, from: 0.0137, most: 1.2 },
  hours: { slope: 0.057, from: 0.0225, most: sizes.type.secondary },
} as const;
const inThousandths = (rem: number) => Math.floor(rem * 1000 + 1e-6) / 1000;
const narrowWeekSteps = Array.from({ length: 26 }, (_, index) => 18.5 - index / 2).map((width) => {
  const declared = Object.entries(narrowWeekTypes).map(([name, { slope, from, most }]) => `--${name}-type: ${inThousandths(Math.min(most, slope * width + from))}rem;`);
  return `@container centre (width < ${width + 0.5}rem) { .week-view { ${declared.join(" ")} } }`;
}).join("\n");
// An event's title in the week, by the width that its entry has for it. A browser draws the ellipsis of a title only beside
// the whole of its first letter, "W" at the widest: together 2.11 times the letters' size. A little too narrow for that,
// the title is smaller; narrower than `leastTitle`, it is the ellipsis alone, no larger than its room.
const leastTitle = 1.8;
const steps = (from: number, to: number, step: number) => Array.from({ length: Math.ceil((from - to) / step - 1e-6) }, (_, index) => from - index * step);
const entryTitleSteps = [
  ...steps(2.11 * sizes.type.event, leastTitle, 0.05).map((width) =>
    `@container (width < ${inThousandths(width)}rem) { .week .event-title { font-size: ${inThousandths(Math.max(leastTitle, width - 0.05) / 2.11)}rem; } }`),
  `@container (width < ${leastTitle}rem) {
  .week .event-title { font-size: 0; }
  .week .event-title::after { content: "…"; font-size: var(--type-event); }
  .week li > :is(.event-timing, [role="paragraph"]) { position: absolute; clip-path: inset(50%); }
}`,
  ...steps(sizes.type.event, 0.2, 0.025).map((width) => `@container (width < ${inThousandths(width)}rem) { .week .event-title::after { font-size: ${inThousandths(width - 0.025)}rem; } }`),
].join("\n");
const weekend = [0, weekDates - 1].map((day) => hook(wallHooks.dayOfWeek, day));
// The layout editor's schematic draws the reference frame at the width of its figure: a length in the frame is that
// share of the figure's inline size. A row's unit is the frame's width, less its margins and the 11 gaps, over 12.
const inSchematic = (px: number) => `calc(${px} / ${frame.width} * 100cqi)`;
const rowUnit = (frame.width - 2 * frame.margin - (frame.rowUnits - 1) * frame.gap) / frame.rowUnits;
const schematicUnits = Array.from({ length: frame.rowUnits }, (_, index) => index + 1);
function schematicRules() {
  return [
    ...Object.entries(frame.sideRegion).map(([size, width]) =>
      `.schematic-left.schematic-size-${size}, .schematic-right.schematic-size-${size} { width: ${inSchematic(width)}; }`),
    ...Object.entries(frame.endRegion).map(([size, height]) =>
      `.schematic-top.schematic-size-${size}, .schematic-bottom.schematic-size-${size} { height: ${inSchematic(height)}; }`),
    ...schematicUnits.map((count) => `:is(.schematic-left, .schematic-right) .schematic-units-${count} { height: ${inSchematic(count * frame.unit + (count - 1) * frame.gap)}; }`),
    ...schematicUnits.map((count) => `:is(.schematic-top, .schematic-bottom) .schematic-units-${count} { width: ${inSchematic(Math.round((count * rowUnit + (count - 1) * frame.gap) * 100) / 100)}; }`),
  ].join("\n");
}

// Where the viewport cannot hold the regions that are on and the calendar's least size together, the frame shows the
// calendar and the navigation bar without regions, as calendar-only mode does. One rule for each combination of the
// side regions' widths and one for each of the top and bottom regions' heights.
function regionsHiddenBelow(
  axis: "width" | "height", [one, other]: [string, string], extents: Record<string, number>, least: number,
) {
  const choices = [undefined, ...Object.keys(extents)];
  const presence = (name: string, size: string | undefined) =>
    size === undefined ? `:not(:has(> ${region(name)}))` : `:has(> ${region(name, size)})`;
  return choices.flatMap((first) => choices.map((second) => {
    if (first === undefined && second === undefined) return "";
    // The regions' extents are declared in rem (design-tokens.ts) and grow with the text size, and so are counted here,
    // in a media query's rem, which is the browser's default text size: a larger text size hides the regions at a
    // larger viewport.
    const shown = [first, second].filter((size) => size !== undefined);
    const fixed = least + shown.length * frame.gap;
    const scaled = shown.reduce((total, size) => total + extents[size] / 16, 0);
    return `@media (max-${axis}: calc(${fixed - 0.02}px + ${scaled}rem)) { .wall-calendar${presence(one, first)}${presence(other, second)} > ${region()} { display: none; } }`;
  })).filter(Boolean).join("\n");
}

export const stylesheet = `${tokenDeclarations()}

/* Every page. */
*, *::before, *::after { box-sizing: border-box; }
html { color: var(--color-text-primary); background: var(--color-background);
  font: 400 var(--type-body)/${lineHeight} system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Liberation Sans", Arial, sans-serif;
  -webkit-text-size-adjust: 100%; text-size-adjust: 100%; scroll-padding: 140px 0 var(--space-24); }
body { margin: 0; min-height: 100dvh; padding: var(--frame-margin); }
h1, h2, p { margin: 0; }
a { color: var(--color-accent); text-underline-offset: 0.2em; }
a[href], button, summary, input, select, textarea {
  transition: background-color var(--motion), border-color var(--motion), color var(--motion), box-shadow var(--motion); }
:focus-visible { outline: 3px solid var(--color-accent); outline-offset: 3px; }
/* A control that Tab scrolls to stops clear of the window's edge, so its outline shows whole. */
a, button, summary, input, select, textarea { scroll-margin: var(--space-16); }
/* Said by a screen reader and not shown, such as the day an event's entry is on, which its place in the month shows,
   or the date of a clock whose widget holds its time alone. */
.visually-hidden, [${wallHooks.clockShows}="time"] > [${wallHooks.clockDate}] { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap; border: 0; }

/* The wall frame (wall-frame.ts), whose centre fills the frame, and the calendar in it on the month view and the disconnected
   calendar page. The wash lies behind it, still, as a layer of its own that never moves with what scrolls. */
.wall-calendar { display: flex; flex-direction: column; gap: var(--frame-gap); }
.wall-calendar::before { content: ""; position: fixed; inset: 0; z-index: -1; background: var(--wash); pointer-events: none; }
.wall-calendar main { flex: 1 0 auto; display: grid; grid-template-rows: auto 1fr; gap: var(--frame-gap); }
.wall-calendar > main { container: centre / inline-size; }
/* Glass and frosted surfaces share one lens edge: a gradient rim, a highlight inside the top and left, shading inside
   the foot and right, a hairline and a low shadow. None lies within another, since a backdrop filter blurs only what
   lies behind the nearest surface that has one. Only the toolbar and the navigation bar blur what scrolls. */
:is(${glass}) { background: var(--glass); backdrop-filter: var(--glass-backdrop); }
:is(${glass}, .widget) { ${lensEdge.surface} }
:is(${glass}, .widget)::before { ${lensEdge.rim} }
:is(${glass}) :focus-visible { outline-color: var(--color-text-primary); }
/* The skip link to the centre, out of sight until it has the keyboard's focus. Focused, it takes a place of its own at
   the top of the frame and moves the rest down, so that nothing lies over it or its outline, the glass toolbar included. */
.skip-link { position: absolute; top: var(--frame-margin); left: var(--frame-margin); z-index: 3; transform: translateY(calc(-100% - 2 * var(--frame-margin)));
  display: inline-flex; align-items: center; min-height: var(--control); padding: 0 var(--space-32); border-radius: var(--radius-pill);
  background: var(--color-accent); color: var(--color-surface-calendar); font-weight: 600; text-decoration: none; }
.skip-link:focus { position: static; transform: none; align-self: flex-start; justify-self: start; grid-area: skip; }
/* The navigation bar, a capsule at the top of the frame or, by default, floating at its foot over the calendar, which can
   be scrolled clear of it. The current destination is filled and heavier, so it is told by more than its colour, and
   says so to assistive technology. Its destinations keep one row on the wall display and wrap to more in a narrow
   window, which no row of them fits. Its destinations and its switch are padded less than other controls and stand closer
   together, so that at the calendar's least size the bar keeps one row with Edit layout and About among them; each
   stays at least as wide as a finger needs. */
.navigation-bar { flex: none; flex-wrap: wrap; gap: var(--space-8); justify-content: center; align-self: center; max-width: 100%; min-height: var(--navigation-bar);
  padding: var(--space-8); border-radius: var(--radius-capsule); }
.navigation-bar a { padding: 0 var(--space-12); border-radius: var(--radius-pill); background: var(--color-surface-calendar); }
.navigation-bar a:hover { background: var(--fill-accent); }
.navigation-bar a:active { background: var(--fill-accent-pressed); }
.navigation-bar a[aria-current="page"] { border-color: transparent; background: var(--color-accent); color: var(--color-surface-calendar); font-weight: 700; }
/* Whether the display may edit, last in the bar: quiet text, which no one presses. In a window too narrow for the
   bar's one row, as at 200% text or as the lists' pages and the meal plan reflow to 320 CSS px, the bar wraps it onto
   a row of its own, and only where that row cannot hold it either, as "Calendar editing permitted" at 200% text, does
   it wrap between its words. It stands further from the switch than the bar's controls do from each other, so that it
   does not read as part of it, and further still from the reference screen's width up, where every layout has room. */
.navigation-bar .access { margin: 0 var(--space-4); }
@media (min-width: ${frame.width}px) { .navigation-bar .access { margin: 0 var(--space-8); } }
/* The calendar-only switch, the one button of the bar: outlined as the destinations are, since it changes what the
   calendar is shown with and leads nowhere, and its label is the size of theirs. Where a row of the bar cannot hold its
   label, as at 320 px wide with 200% text, the label wraps between its words and the button grows taller, so that it
   stays inside the bar. */
.navigation-bar form { display: flex; margin: 0; }
.navigation-bar button { margin: 0; padding: 0 var(--space-12); font-size: var(--type-label); border-color: var(--color-text-secondary); background: var(--color-surface-calendar); color: var(--color-accent); text-align: center; }
.navigation-bar button:hover { background: var(--fill-accent); }
.navigation-bar button:active { background: var(--fill-accent-pressed); }
/* In a frame that scrolls the window, a navigation bar at the foot stays in sight over what scrolls and comes to rest
   under the end of it. In a window smaller than the calendar's least size, or low for its text size, it would take too much of what is seen, and
   keeps its place at the end. */
@media (min-width: ${frame.calendar.width}px) and (min-height: ${frame.calendar.height}px) and ${tallEnough} {
  .wall-calendar > main ~ .navigation-bar { position: sticky; bottom: var(--frame-margin); z-index: 4; }
  html:has(> .wall-calendar > main ~ .navigation-bar) { scroll-padding-bottom: calc(var(${navigationBarHeightProperty}) + 2 * var(--frame-margin)); }
}
html:has(> .wall-calendar) { scroll-padding-top: max(140px, var(${toolbarHeightProperty}) + var(--frame-margin) + var(--space-12)); }
/* The regions around the centre (wall-layout.ts). With any region in it, in a window tall enough for its text size, the frame is a grid that holds the viewport:
   a navigation bar at the top, the top region, the left region, the centre, the right region and the bottom region
   each keep to their own area, and the centre scrolls within its own when the calendar is taller than it. The centre
   reaches to the edges of the window, or to the region beside it, with padding of the same size, so that what it
   scrolls passes out of sight there and the shadows in it are whole. */
@media ${holdsFrame} {
${heldFrame} { display: grid; height: 100dvh; gap: 0;
  grid-template-columns: auto minmax(0, 1fr) auto; grid-template-rows: auto auto auto minmax(0, 1fr) auto;
  grid-template-areas: "skip skip skip" "top-bar top-bar top-bar" "top top top" "left centre right" "bottom bottom bottom"; }
${heldFrame} > main { grid-area: centre; min-height: 0; overflow: auto; scrollbar-width: none; grid-template-columns: minmax(0, 1fr);
  margin: calc(-1 * var(--frame-margin)); padding: var(--frame-margin) var(--frame-margin) 0;
  scroll-padding: calc(var(--frame-margin) + var(--space-12) + var(${toolbarHeightProperty})) 0 var(--frame-margin); }
${heldFrame} > :is(.navigation-bar, ${region("top")}, .skip-link:focus) ~ main { margin-top: calc(-1 * var(--frame-gap)); padding-top: var(--frame-gap); }
${heldFrame} > ${region("left")} ~ main { margin-left: calc(-1 * var(--frame-gap)); padding-left: var(--frame-gap); }
${heldFrame}:has(> ${region("right")}) > main { margin-right: calc(-1 * var(--frame-gap)); padding-right: var(--frame-gap); }
${heldFrame}:has(> ${region("bottom")}) > main { margin-bottom: calc(-1 * var(--frame-gap)); }
/* Room after the calendar to scroll its last row to the frame's margin, or clear of the navigation bar: a box, since a
   browser may leave a scrolling box's own padding out of what it scrolls to. With the gap before it, it ends a gap
   above the bar. */
${heldFrame} > main::after { content: ""; height: var(--space-8); }
${heldFrame} > main:has(~ .navigation-bar)::after { height: calc(var(${navigationBarHeightProperty}) + var(--frame-margin)); }
/* Over a bottom region the centre ends where the region begins, and not at the edge of the frame: what follows the
   calendar there is the bar and the gap under it, and the calendar ends one gap above them. */
${heldFrame}:has(> ${region("bottom")}) > main::after { height: 0; }
${heldFrame}:has(> ${region("bottom")}) > main:has(~ .navigation-bar)::after { height: calc(var(${navigationBarHeightProperty}) + var(--frame-gap)); }
${heldFrame} > main:has(~ .navigation-bar) { scroll-padding-bottom: calc(var(${navigationBarHeightProperty}) + 2 * var(--frame-margin)); }
/* The week and day views scroll their hours inside the calendar, which so reaches to the foot of the frame; their hours
   pass beneath the bar, with the same room after the last. */
${heldFrame} > main:has(.week-view, .day-view) { padding-bottom: var(--frame-margin); }
${heldFrame} > main:has(.week-view, .day-view)::after { content: none; }
/* What they scroll to ends at the bar, with no gap: an entry as high as the room between the dates and the bar is whole
   there from either side. A link that takes focus has its own margin for the outline. */
${heldFrame} > main:has(~ .navigation-bar) :is(.week-view, .meals-and-hours) { scroll-padding-bottom: var(${navigationBarHeightProperty}); }
${heldFrame} > main:has(.week-view, .day-view):has(~ .navigation-bar) { scroll-padding-bottom: calc(var(${navigationBarHeightProperty}) + var(--frame-margin)); }
${heldFrame} > main:has(~ .navigation-bar) .week-view > .hours { margin-bottom: calc(var(${navigationBarHeightProperty}) + var(--space-8)); }
${heldFrame} > main:has(~ .navigation-bar) .timed-region { padding-bottom: calc(var(${navigationBarHeightProperty}) + var(--frame-margin)); }
${heldFrame} > .navigation-bar { grid-area: top-bar; justify-self: center; margin-bottom: var(--frame-gap); }
${heldFrame} > .skip-link:focus { margin-bottom: var(--frame-gap); }
${heldFrame} > main ~ .navigation-bar { position: relative; bottom: auto; grid-area: centre; align-self: end; z-index: 4; margin: 0; }
}
${region("top")} { grid-area: top; margin-bottom: var(--frame-gap); }
${region("left")} { grid-area: left; margin-right: var(--frame-gap); }
${region("right")} { grid-area: right; margin-left: var(--frame-gap); }
${region("bottom")} { grid-area: bottom; margin-top: var(--frame-gap); }
/* A region cuts off a widget that it has no room for, beyond the edges and shadows of those it has. */
/* A region is one track of equal units: a side region a column of units 96 px tall, a top or bottom region a row of
   12 across its width. Each widget spans its units, packed from the start in its order. */
${region()} { display: grid; gap: var(--frame-gap); align-content: start; min-height: 0; overflow: clip; overflow-clip-margin: var(--space-24); }
${region("left")}, ${region("right")} { grid-auto-rows: var(--region-unit); }
${region("top")}, ${region("bottom")} { grid-template-columns: repeat(${frame.rowUnits}, minmax(0, 1fr)); grid-auto-rows: 100%; }
${Object.keys(frame.sideRegion).map((size) => `${region("left", size)}, ${region("right", size)} { width: var(--side-region-${size}); }`).join("\n")}
${Object.keys(frame.endRegion).map((size) => `${region("top", size)}, ${region("bottom", size)} { height: var(--end-region-${size}); }`).join("\n")}
${Array.from({ length: frame.rowUnits }, (_, index) => index + 1).map((count) =>
  `${region("left")} > ${units(count)}, ${region("right")} > ${units(count)} { grid-row: span ${count}; }\n`
  + `${region("top")} > ${units(count)}, ${region("bottom")} > ${units(count)} { grid-column: span ${count}; }`).join("\n")}
${regionsHiddenBelow("width", ["left", "right"], frame.sideRegion, frame.calendar.width + 2 * frame.margin)}
${regionsHiddenBelow("height", ["top", "bottom"], frame.endRegion, frame.calendar.height + 2 * frame.margin + frame.navigationBar + frame.gap)}
/* The rules above count the navigation bar in its one row, as it is drawn on the wall display. In a narrow window, or
   with larger text, it wraps onto more rows, and the script hides the top and bottom regions where those rows leave
   the calendar less than its least height (text-size-fit.ts). */
.wall-calendar[${endRegionsAttribute}="hidden"] > :is(${region("top")}, ${region("bottom")}) { display: none; }
@media ${low} { .wall-calendar > ${region()} { display: none; } }
/* A widget: a frosted section headed by its title, which draws nothing outside itself but its edge and shadow. Any text on
   it in a colour besides the two text roles has a solid fill of its own. */
.widget { display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; min-height: 0; overflow: hidden;
  padding: var(--space-12) var(--space-16); border-radius: var(--radius-calendar); background: var(--frosted); backdrop-filter: var(--frosted-backdrop); }
.widget-title { color: var(--color-text-secondary); font-size: var(--type-label); font-weight: 600; line-height: 1.2; }
.widget-error { padding: var(--space-4) var(--space-12); border-radius: var(--radius-compact); background: var(--fill-error); color: var(--color-error); font-weight: 600; }
/* A widget on the disconnected calendar page whose content is not kept: its title, and that it is unavailable. */
.widget-unavailable { color: var(--color-text-secondary); font-weight: 600; }
/* The clock: the time large, the date beneath it, and the whole of it a link back to today. The time's line is the
   font's own height, so that however tall a font draws its figures, they stay clear of the date. What its widget
   cannot hold runs below it rather than above, where the script (text-size-fit.ts) measures it. */
.widget > .clock { display: flex; flex-direction: column; align-items: flex-start; justify-content: safe center; flex: 1; min-height: var(--touch);
  padding: 0; border: 0; border-radius: var(--radius-compact); background: none; color: inherit; text-align: left; text-decoration: none; }
.widget > a.clock:hover { background: var(--fill-accent); }
.widget > a.clock:active { background: var(--fill-accent-pressed); }
.clock-time { font-size: var(--type-display); font-weight: 700; line-height: normal; font-variant-numeric: tabular-nums; }
.clock-date { font-size: var(--type-body); font-weight: 600; }
${units(1)} .clock-time { font-size: var(--type-heading); }
/* A calendar widget's entries (upcoming-widget.ts): a column of them in a side region, a row in a top or bottom
   region. Each is pressed as a whole, its day, "Now" and time above its title; the list draws nothing beyond the widget. */
.entries { display: flex; flex-direction: column; gap: var(--space-4); min-height: 0; margin: 0; padding: 0; list-style: none; }
${region("top")} .entries, ${region("bottom")} .entries { flex-direction: row; }
${region("top")} .entries > li, ${region("bottom")} .entries > li { flex: 1 1 0; min-width: 0; }
.entry { display: flex; flex-direction: column; justify-content: center; min-height: var(--touch); padding: var(--space-4) var(--space-8);
  border-radius: var(--radius-compact); color: inherit; text-decoration: none; }
a.entry:hover { background: var(--fill-accent); }
a.entry:active { background: var(--fill-accent-pressed); }
.entry-when, .entry-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.entry-when { color: var(--color-text-secondary); font-size: var(--type-secondary); line-height: 1.2; }
.entry-now { font-weight: 700; }
.entry-title { font-size: var(--type-event); font-weight: 600; line-height: 1.25; }
.widget-empty { color: var(--color-text-secondary); }
/* The agenda (agenda-widget.ts): its title and its last line are links to today in the calendar, each at least the
   touch size tall, reaching into the widget's padding so that its four entries keep their room. */
.widget-title > a { display: flex; align-items: center; min-height: var(--touch); margin: calc(-1 * var(--space-12)) 0 0;
  border-radius: var(--radius-compact); color: inherit; text-decoration: none; }
.entries-more { display: flex; align-items: center; flex: none; min-height: var(--touch); margin: 0 0 calc(-1 * var(--space-12));
  padding: 0 var(--space-8); border-radius: var(--radius-compact); color: var(--color-text-secondary); font-weight: 600; text-decoration: none; }
.widget-title > a:hover, .entries-more:hover { background: var(--fill-accent); }
.widget-title > a:active, .entries-more:active { background: var(--fill-accent-pressed); }
/* Reaching to the widget's edge, they draw their focus outline inside themselves, where the widget does not cut it off. */
.widget-title > a:focus-visible, .entries-more:focus-visible { outline-offset: -3px; }
/* The lists and the chores widget's titles name a list or a household profile, and may take more than one line: they start
   at the same height on one line and on more, and break a name too long for a line. On the third line a longer one ends in
   an ellipsis, and is whole in the link's name. Under the text the link has a transparent border, not padding, in which a
   fourth line would show. */
:where(.widget:is([${wallHooks.widget}="lists"], [${wallHooks.widget}="chores"])) > .widget-title > a { display: -webkit-box; -webkit-box-orient: vertical;
  -webkit-line-clamp: 3; overflow: hidden; padding-top: max(var(--space-12), (var(--touch) - 1.2em) / 2); border-bottom: var(--space-4) solid transparent;
  overflow-wrap: anywhere; }
/* The meals widget (meals-widget.ts): today's filled meal slots, each its slot name above its meal entry, on one line
   in the medium widget and up to three in the large one. Its title's link reaches over the whole widget, so that the
   widget is pressed as a whole; with nothing planned, a link to the meal plan stands under the words that say so. */
.widget[${wallHooks.widget}="meals"] > .widget-title > a::after { content: ""; position: absolute; inset: 0; }
.widget-meals { display: grid; align-content: start; gap: var(--space-8); min-height: 0; margin: 0; padding: 0; list-style: none; }
.widget-meals li { display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
.widget-meals .meal-entry { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; overflow: hidden; overflow-wrap: anywhere; }
${units(5)} > .widget-meals .meal-entry { -webkit-line-clamp: 3; }
.widget-plan-meal { position: relative; display: flex; align-items: center; align-self: flex-start; min-height: var(--touch); padding: 0 var(--space-16);
  border: 1px solid var(--color-text-secondary); border-radius: var(--radius-pill);
  background: var(--color-surface-calendar); color: var(--color-accent); font-weight: 600; text-decoration: none; }
.widget-plan-meal:hover { background: var(--fill-accent); }
.widget-plan-meal:active { background: var(--fill-accent-pressed); }
.widget-plan-meal:focus-visible { outline-offset: -3px; }
/* The lists widget (lists-widget.ts): how many items are unchecked, then its first unchecked items, each pressed as a
   whole to check it off, at least the touch size tall with an empty box before its text, then how many more there are. */
.widget-list-count, .widget-list-more { color: var(--color-text-secondary); font-size: var(--type-secondary); }
.widget-list-items { display: flex; flex-direction: column; min-height: 0; margin: 0; padding: 0; list-style: none; }
.widget-list-items form { display: block; }
.widget .widget-check { justify-content: flex-start; gap: var(--space-12); width: 100%; min-height: var(--touch); padding: 0 var(--space-8);
  border: 0; border-radius: var(--radius-compact); background: none; color: inherit; font-size: var(--type-event); text-align: left; }
.widget .widget-check:hover { background: var(--fill-accent); }
.widget .widget-check:active { background: var(--fill-accent-pressed); }
.widget .widget-check:focus-visible { outline-offset: -3px; }
.widget-check-box { flex: none; width: var(--space-24); height: var(--space-24); border: 2px solid var(--color-accent); border-radius: var(--radius-compact); }
.widget-item-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* The chores widget (chores-widget.ts): how many of today's chores are completed and how many are overdue, then in its
   list sizes the open ones, each pressed where its title is to complete it, as a list item is checked off, and
   under the title its due date, for an overdue one, and its assignee, which wrap onto up to three lines; then
   how many more there are, leading to the chores page. The due date comes before the assignee, and is whole; an assignee's
   name that would take a fourth line ends in an ellipsis on the third, and is whole in the control's name. The counts
   stand close together, which leaves the room three lines of heading need. */
.widget-chores-count { margin-bottom: calc(-1 * var(--space-4)); color: var(--color-text-secondary); font-size: var(--type-secondary); line-height: 1.2; }
.widget-chore-detail { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden;
  padding-left: calc(var(--space-8) + var(--space-24) + var(--space-12)); color: var(--color-text-secondary);
  font-size: var(--type-secondary); line-height: 1.2; overflow-wrap: anywhere; }
/* The header of a main screen: two capsules side by side, its heading and any receipt or count in the first, and its
   controls in the second, which takes the next row where the two do not fit. It stays in sight over what scrolls. */
.wall-calendar header { position: sticky; top: var(--frame-margin); z-index: 2; display: flex; flex-wrap: wrap; align-items: stretch; gap: var(--space-${sizes.toolbar.rowGap}) var(--space-16); }
@media ${holdsFrame} { ${heldFrame} header { top: 0; } }
.wall-calendar header > * { display: flex; align-items: center; max-width: 100%; padding: var(--space-${sizes.toolbar.padding}); border-radius: var(--radius-capsule); }
.wall-calendar header > :first-child { flex: 1 1 auto; flex-wrap: wrap; gap: var(--space-4) var(--space-24); min-height: var(--toolbar); padding-left: var(--space-32); }
.wall-calendar h1 { min-width: 0; font-size: var(--type-display); font-weight: 700; line-height: ${toolbarHeadingLineHeight}; letter-spacing: -0.02em; }
/* A calendar view's toolbar is one row of one height, 72 px (toolbarHeight in design-tokens.ts), whatever its heading or
   its controls. Where the centre is too narrow, at its text size, to hold the longest month's heading beside the month
   view's controls, the heading has a row of its own above them, and where it is narrower still the controls take two
   lines, broken before Previous. The centre's width and the text size alone decide it, so the calendar below never
   moves as the view, the month or whether the display may edit changes. */
.wall-calendar ${toolbar} { flex-wrap: nowrap; }
.wall-calendar ${toolbar} > :first-child { flex: 1 1 0; flex-wrap: nowrap; gap: var(--space-12); min-width: 0; }
.wall-calendar ${toolbar} > nav { flex: none; }
@container centre (width < ${sizes.toolbar.oneRow}rem) {
  .wall-calendar ${toolbar} { flex-direction: column; align-items: flex-start; }
  .wall-calendar ${toolbar} > :first-child { flex: none; align-self: stretch; }
}
@container centre (width < ${sizes.toolbar.oneLine}rem) {
  .wall-calendar ${toolbar} > nav { align-self: stretch; row-gap: 0; }
  .wall-calendar ${toolbar} > nav::after { content: ""; order: 1; flex: 0 0 100%; height: var(--space-${sizes.toolbar.rowGap}); }
  .wall-calendar ${toolbar} > nav > :is(.month-steps, .add-event) { order: 2; }
}
/* A calendar view's heading takes its capsule beside any receipt and keeps to one line, showing the longest
   of its forms that fits (toolbar-heading.ts): the heading is the container its width is queried on, in its own type
   size, against the width each form needs, so that a larger text size asks for more room. It keeps the room its
   shortest form needs, "Sep 2027" or "12/15/27 – 1/11/28", in figures of its own font, and a receipt beside it takes a
   second line in its pill for the rest, inside the toolbar's one height. Beside a receipt the figures of a week or an
   agenda leave out the year, so that they fit beside the receipt's longest word in a wide font too. Should even that
   not fit, the heading gives way and ends in an ellipsis. */
.wall-calendar ${toolbar} h1 { flex: 1 1 6em; min-width: 0; container-type: inline-size; white-space: nowrap; overflow-x: clip; text-overflow: ellipsis; }
.wall-calendar ${toolbar} h1[${wallHooks.shortHeadingNeeds}] { flex-basis: 15ch; }
.wall-calendar ${toolbar} .receipt { flex: 0 9999 auto; min-width: min-content; padding: var(--space-4) var(--space-12); line-height: 1.2; }
${toolbar} h1 > .${headingFormClasses[1]}, ${toolbar} h1 > .${headingFormClasses[2]} { display: none; }
${toolbar} h1:has(~ .receipt) .${headingYearClass} { display: none; }
${toolbarHeadingHookValues[wallHooks.headingNeeds].map((needs) => `@container (width < ${needs / 2}em) {
  ${toolbar} h1${hook(wallHooks.headingNeeds, needs)} > .${headingFormClasses[0]} { display: none; }
  ${toolbar} h1${hook(wallHooks.headingNeeds, needs)} > .${headingFormClasses[1]} { display: inline; }
}`).join("\n")}
${toolbarHeadingHookValues[wallHooks.shortHeadingNeeds].map((needs) => `@container (width < ${needs / 2}em) {
  ${toolbar} h1${hook(wallHooks.shortHeadingNeeds, needs)} > .${headingFormClasses[1]} { display: none; }
  ${toolbar} h1${hook(wallHooks.shortHeadingNeeds, needs)} > .${headingFormClasses[2]} { display: inline; }
}`).join("\n")}
.access, .connection { color: var(--color-text-primary); font-size: var(--type-label); font-weight: 600; }
/* A word that is wider than the line, such as "Disconnected" at large text in the narrowest window, breaks, as a heading's does. */
.wall-calendar .connection { max-width: 100%; overflow-wrap: anywhere; }
.connection time { font-variant-numeric: tabular-nums; }
.receipt, .connection${connectionMessage} { padding: var(--space-4) var(--space-16); border-radius: var(--radius-pill); font-size: var(--type-label); font-weight: 600; }
.receipt { background: var(--fill-success); color: var(--color-success); }
.connection${connectionMessage} { background: var(--fill-warning); color: var(--color-warning); }

/* Lists (lists-view.ts): under the toolbar, one panel with the lists or a list's items and the form that adds to them.
   A list's link fills its row, and its count of unchecked items is written beside its name. Each item has its
   control at the end of its row. */
.wall-calendar main > .lists { align-self: start; display: grid; gap: var(--space-16); }
/* The parts of the panel that show the lists, which the wall display's script replaces while the server is lost, are
   laid out as if what they hold stood in the panel itself. */
.lists > ${storedContent} { display: contents; }
/* A wall page's heading wraps between words: in a narrow window its display type steps down to a size at which a whole
   word fits the line (design-tokens.ts), and only a word longer than the line, such as a long list name, breaks. */
.wall-calendar h1 { overflow-wrap: anywhere; }
@media (max-width: ${sizes.narrow.width / 16}em) { .wall-calendar h1 { font-size: var(--type-display-narrow); } }
/* In such a window a calendar view's heading wraps between words too, rather than ending in an ellipsis: the toolbar
   keeps its fixed two rows on the wall display's own screen, which is far wider. */
@media (max-width: ${sizes.narrow.width / 16}em) { .wall-calendar ${toolbar} h1 { white-space: normal; } }
.lists h2 { font-size: var(--type-heading); font-weight: 700; line-height: 1.2; }
.shared-lists, .list-items { margin: 0; padding: 0; list-style: none; }
.shared-lists li + li, .list-items li + li { border-top: 1px solid var(--color-border); }
.shared-lists a { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-4) var(--space-16);
  min-height: var(--touch); padding: var(--space-12) var(--space-16); border-radius: var(--radius-compact);
  font-size: var(--type-event); font-weight: 600; text-decoration: none; overflow-wrap: anywhere; }
.shared-lists a:hover { background: var(--fill-accent); }
.shared-lists a:active { background: var(--fill-accent-pressed); }
.unchecked-count { color: var(--color-text-secondary); font-size: var(--type-label); }
.list-items li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-8) var(--space-16);
  padding: var(--space-8) var(--space-16); font-size: var(--type-event); overflow-wrap: anywhere; }
/* An item's link to its form and its one-press controls (move, remove, check off), outlined after its text and
   wrapping under it when the row is narrow; a checked item's text is struck through and quieter. */
.list-items .item-text { flex: 1 1 auto; }
.list-items a { flex: none; }
.list-items form { display: block; flex: none; }
.list-items button { border-color: var(--color-text-secondary); background: var(--color-surface-calendar); color: var(--color-accent); }
.list-items button:hover { background: var(--fill-accent); }
.list-items button:active { background: var(--fill-accent-pressed); }
.checked-items .item-text { color: var(--color-text-secondary); }

/* Meals (meals-view.ts): under the toolbar, the week's seven dates side by side as the month view's row runs, each a
   column of its four meal slots. Today's date is headed in the accent with the word Today and a bar above it, so it is
   told by more than its colour. Each slot fills its row and is pressable whether or not it holds a meal entry. */
.wall-calendar main > .meal-plan { align-self: start; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr)); gap: var(--space-12); }
.meal-day { display: grid; align-content: start; gap: var(--space-8); padding: var(--space-12); border-radius: var(--radius-card);
  background: var(--color-surface-calendar); box-shadow: var(--shadow-low); }
.meal-day.today { box-shadow: inset 0 4px 0 var(--color-accent), var(--shadow-low); }
/* A day's heading wraps within a word only when the word is wider than the day, as at doubled text in a narrow window. */
.meal-day h2 { font-size: var(--type-heading); font-weight: 700; line-height: 1.2; overflow-wrap: anywhere; }
.today-label { color: var(--color-accent); }
.meal-slots { display: grid; gap: var(--space-4); margin: 0; padding: 0; list-style: none; }
.meal-slots a { display: flex; flex-direction: column; justify-content: center; min-height: var(--touch); padding: var(--space-8) var(--space-12);
  border-radius: var(--radius-compact); text-decoration: none; overflow-wrap: anywhere; }
.meal-slots a:hover { background: var(--fill-accent); }
.meal-slots a:active { background: var(--fill-accent-pressed); }
.meal-slot-name { color: var(--color-text-secondary); font-size: var(--type-label); font-weight: 600; }
.meal-entry { font-size: var(--type-event); font-weight: 600; }
.meal-entry.empty { color: var(--color-text-secondary); font-weight: 400; }

/* Chores (chores-view.ts): under the toolbar, one panel with today's chore occurrences, and one with the overdue ones
   when there are any, each a row with its title, its assignee, its due date when overdue and its state in words beside
   the one control that changes it. A completed occurrence is told by its words, a tick before them, its title struck
   through and an outlined Undo in place of the filled Complete, an overdue one by its words and a mark before them, and
   a skipped one by its words, a dash before them and no control, not by colour. Administration lists the overdue
   occurrences by chore and chore history by month, each entry with its state in words. */
.wall-calendar main > .chores { align-self: start; display: grid; gap: var(--space-16); }
.wall-calendar main:has(> .chores + .chores) { grid-template-rows: none; align-content: start; }
.chores h2 { font-size: var(--type-heading); font-weight: 700; line-height: 1.2; }
.chore-occurrences { margin: 0; padding: 0; list-style: none; }
.chore-occurrences li + li { border-top: 1px solid var(--color-border); }
.chore-occurrence { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-8) var(--space-16);
  padding: var(--space-12) var(--space-16); }
.chore-text { display: grid; gap: var(--space-4); min-width: 0; overflow-wrap: anywhere; }
.chore-text p { margin: 0; }
.chore-title { font-size: var(--type-event); font-weight: 600; }
.chore-assignee, .chore-due, .chore-state { color: var(--color-text-secondary); font-size: var(--type-label); font-weight: 600; }
.chore-occurrence.completed .chore-title { text-decoration: line-through; }
.chore-occurrence.completed .chore-state::before { content: "\\2713\\00a0"; }
.chore-occurrence.overdue:not(.completed, .skipped) .chore-state::before { content: "!\\00a0"; }
.chore-occurrence.skipped .chore-state::before { content: "\\2013\\00a0"; }
.chore-occurrence form { display: block; }
.chore-occurrence form > button { margin-top: 0; }
.chore-definitions, .chore-overdue-occurrences, .chore-history { margin: 0 0 var(--space-24); padding: 0; list-style: none; }
.chore-assignment, .chore-schedule, .chore-archived { color: var(--color-text-secondary); }
.chore-status { font-weight: 600; }
.chore-finished { font-weight: 600; }
/* Under the heading for today and the overdue one, each assignee's occurrences follow a heading with its name. The
   profile filter sits in the header, a pill for each profile and, while filtered, Show everyone, as the header's other
   links are; the profile shown is filled, bolder and underlined, as the open view's segment is, with its boundary in
   the text colour, which keeps its contrast over the glass toolbar in either theme, so that it shows by
   more than colour, and the words beside it say whose chores are shown. */
.chores h3 { margin: var(--space-8) 0 0; font-size: var(--type-event); font-weight: 700; line-height: 1.2; }
.wall-calendar header .chore-filter { flex-wrap: wrap; gap: var(--space-8); }
.wall-calendar header .chore-filter > a[aria-current] { border-color: var(--color-text-primary); background: var(--color-accent); color: var(--color-surface-calendar);
  font-weight: 700; text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 0.3em; }
.wall-calendar header .chore-filter > a[aria-current]:hover { background: var(--accent-hover); }
.wall-calendar header .chore-filter > a[aria-current]:active { background: var(--accent-pressed); }
.chore-filter-status { font-size: var(--type-label); font-weight: 600; }

nav { display: flex; align-items: center; gap: var(--space-16); }
/* The calendar's own navigation wraps its groups onto another line when the centre is too narrow for them, as with
   regions beside it at a larger text size. */
.wall-calendar header nav { flex-wrap: wrap; }
/* Previous, Today and Next, the meal plan's week steps, and the view selector: each a segmented control. In the
   selector the open view is told by a filled segment, heavier type and an underline. */
:is(.month-steps, .week-steps, .view-selector) { display: flex; border-radius: var(--radius-pill); background: var(--color-surface-calendar); }
/* Previous and Next in a calendar view are arrows alone, each named in full for a screen reader. */
.month-steps .step { width: var(--control); padding: 0; }
.month-steps .step::before { content: ""; width: 0.72rem; height: 0.72rem; border: solid currentColor; border-width: 0 0 3px 3px; transform: translateX(3px) rotate(45deg); }
.month-steps .step-on::before { transform: translateX(-3px) rotate(225deg); }
nav a, .retry { display: inline-flex; align-items: center; justify-content: center; flex: none;
  min-width: var(--touch); min-height: var(--control); padding: 0 var(--space-24);
  border: 1.5px solid var(--color-text-secondary); font-weight: 600; text-decoration: none; white-space: nowrap; }
:is(.month-steps, .week-steps, .view-selector) a { margin-left: -1.5px; background: var(--color-surface-calendar); }
:is(.month-steps, .week-steps, .view-selector) a:first-child { margin-left: 0; border-top-left-radius: var(--radius-pill); border-bottom-left-radius: var(--radius-pill); }
:is(.month-steps, .week-steps, .view-selector) a:last-child { border-top-right-radius: var(--radius-pill); border-bottom-right-radius: var(--radius-pill); }
:is(.month-steps, .week-steps, .view-selector) a:hover { background: var(--fill-accent); }
:is(.month-steps, .week-steps, .view-selector) a:active { background: var(--fill-accent-pressed); }
:is(.month-steps, .week-steps, .view-selector) a:focus-visible { position: relative; z-index: 1; }
.view-selector a[aria-current] { border-color: var(--color-accent); background: var(--color-accent); color: var(--color-surface-calendar);
  font-weight: 700; text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 0.3em; }
.view-selector a[aria-current]:hover { background: var(--accent-hover); }
.view-selector a[aria-current]:active { background: var(--accent-pressed); }
/* The meal plan's week steps, in a window too narrow for their joined row, are three pills apart and wrap, as the
   navigation bar's destinations do, and a pill wraps between its words, and within a word that is wider than the line,
   when a line is too narrow for it, as at doubled text in a narrow window. The breakpoint is their own, taken from the
   joined row's width, and grows with the text size as the row does. The month steps and the view selector keep their
   row: the calendar views are shown only on the wall display. */
@media (max-width: ${sizes.weekSteps.width / 16}em) {
  .week-steps { flex-wrap: wrap; gap: var(--space-8); background: none; }
  .week-steps a, .week-steps a:first-child, .week-steps a:last-child { flex: 0 1 auto; margin-left: 0; border-radius: var(--radius-pill);
    white-space: normal; text-align: center; overflow-wrap: anywhere; }
}
/* The view selector in a centre too narrow for its four links in one row as they are (sizes.toolbar): first with less room
   beside their words, then two over two, as wide as the toolbar's panel. The month steps have less room there too. */
@container centre (width < ${sizes.toolbar.closeSelector}rem) { .view-selector a { padding: 0 var(--space-8); } }
@container centre (width < ${sizes.toolbar.foldedSelector}rem) {
  .view-selector { flex: 1 1 100%; flex-wrap: wrap; border-radius: var(--radius-card); }
  .view-selector a { flex: 1 1 auto; padding: 0 2px; }
  .view-selector::after { content: ""; order: 1; flex: 0 0 100%; }
  .view-selector a:nth-child(n) { border-radius: 0; }
  .view-selector a:nth-child(1) { border-top-left-radius: var(--radius-card); }
  .view-selector a:nth-child(2) { border-top-right-radius: var(--radius-card); }
  .view-selector a:nth-child(3) { margin-left: 0; border-bottom-left-radius: var(--radius-card); }
  .view-selector a:nth-child(4) { border-bottom-right-radius: var(--radius-card); }
  /* The second row lies over the first one's line by whole px, so that all under the toolbar stays on whole px too. */
  .view-selector a:nth-child(n + 3) { order: 2; margin-top: -2px; }
  .month-steps a:not(.step) { padding: 0 var(--space-8); }
}
/* A header's links outside the month steps sit on the calendar's surface as the month steps do, so that their text
   keeps its contrast over the glass toolbar. */
.wall-calendar header nav > a:not(.add-event) { border-radius: var(--radius-pill); background: var(--color-surface-calendar); }
.wall-calendar header nav > a:not(.add-event):hover { background: var(--fill-accent); }
.wall-calendar header nav > a:not(.add-event):active { background: var(--fill-accent-pressed); }
/* The meal overlay's toggle (meals-view.ts), beside the view selector: an outlined pill, as a segment of the selector
   is, since it changes what the calendar shows and leads nowhere. Pressed, it is filled, bolder and underlined, as the
   open view's segment is, so that its state shows by more than colour. */
.meal-overlay-switch { display: flex; margin: 0; }
.meal-overlay-switch button { margin: 0; padding: 0 var(--space-24); border-color: var(--color-text-secondary); border-radius: var(--radius-pill);
  background: var(--color-surface-calendar); color: var(--color-accent); font-weight: 600; white-space: nowrap; }
.meal-overlay-switch button:hover { background: var(--fill-accent); }
.meal-overlay-switch button:active { background: var(--fill-accent-pressed); }
.meal-overlay-switch button[aria-pressed="true"] { background: var(--color-accent); color: var(--color-surface-calendar);
  font-weight: 700; text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 0.3em; }
.meal-overlay-switch button[aria-pressed="true"]:hover { background: var(--accent-hover); }
.meal-overlay-switch button[aria-pressed="true"]:active { background: var(--accent-pressed); }
nav .add-event, .retry { padding: 0 var(--space-32); border-color: transparent; border-radius: var(--radius-pill);
  background: var(--color-accent); color: var(--color-surface-calendar); }
nav .add-event:hover, .retry:hover { background: var(--accent-hover); }
nav .add-event:active, .retry:active { background: var(--accent-pressed); }
.retry[aria-disabled="true"] { background: var(--fill-disabled); color: var(--color-text-secondary); }

/* The calendar cuts off what lies outside its rounded corners. It clips without becoming a scroll container, so it is
   never shorter than what it holds: in a frame with regions, whose centre has a fixed height, an agenda taller than
   the centre scrolls the centre rather than being cut off; it may still be narrower than what it holds, as before, so
   that a month fits the centre's width. A month fits the centre's height too: the script shares the room under its
   weekday headings among its weeks, and draws in each date as many events and then meals as its week holds
   (text-size-fit.ts), each event one line, its details left to the event view, and "+N more" for the rest. On a wall
   display's screen the month never scrolls. In a much lower window or with much larger text, where a week's share cannot
   hold a date's number and its "+N more", it is drawn as the server wrote it, with the weeks' least height, and scrolls. The day view scrolls its own timed region (below). */
.calendar { display: flex; flex-direction: column; overflow: clip; min-width: 0;
  border: 1px solid var(--color-border); border-radius: var(--radius-calendar); background: var(--color-surface-calendar); }
table { flex: 1; width: 100%; table-layout: fixed; border-collapse: collapse; }
th { height: var(--touch); padding: 0 var(--space-16); color: var(--color-text-secondary);
  font-size: var(--type-label); font-weight: 600; text-align: left; }
td { height: var(${monthWeekProperty}); padding: var(${monthSpaceProperty}) var(--space-8); vertical-align: top; border-top: 1px solid var(--color-border); }
th + th, td + td { border-left: 1px solid var(--color-border); }
/* A weekend is told by its place, its tint and its lighter figures; a date outside the month has no figure at all. */
th:first-child, th:last-child, td:first-child, td:last-child { background: var(--fill-weekend); }
th:first-child, th:last-child { font-weight: 400; }
td.outside { background: var(--color-background); }
/* As tall as its figures' line where that outgrows a touch area, at a large text size, with room beside them for the
   round ends of today's fill, which they lie in whole. */
.day-number { display: inline-grid; place-items: center; min-width: var(--touch); height: max(var(${monthRowProperty}), var(--type-numeral));
  padding: 0 max(var(--space-8), 0.375rem);
  border-radius: var(--radius-pill); font-size: var(--type-numeral); font-weight: 600; line-height: 1; font-variant-numeric: tabular-nums; }
td:first-child .day-number, td:last-child .day-number { color: var(--color-text-secondary); font-weight: 400; }
/* Today is told by a filled figure, heavier type and a bar across the top of its day. */
td:has(.day-number[aria-current]) { box-shadow: inset 0 4px 0 var(--color-accent); }
td .day-number[aria-current] { border: 2px solid transparent; background: var(--color-accent); color: var(--color-surface-calendar); font-weight: 700; }
/* A date's number, a date's heading in the week and in the agenda each open the date's day view: they look as they
   would without the link, are touch sized, and are underlined under the pointer. */
td > a, .week h2 a, .agenda h2 a { border-radius: var(--radius-pill); color: inherit; text-decoration: none; }
td > a { display: inline-block; vertical-align: top; }
.week h2 a, .agenda h2 a { display: inline-flex; align-items: center; min-width: var(--touch); min-height: var(--touch); max-width: 100%; }
td > a:hover .day-number, .week h2 a:hover, .agenda h2 a:hover { text-decoration: underline; }

/* An event's entry: its time above its title. A timed event is a tinted entry with a bar. An all-day event, whose
   entry gives no clock time, is filled. The time is the entry's first row and the title its second; the title, and
   its link, span both rows, so the whole entry is pressed as one, and the time takes as many lines as its text
   needs, at any text size, pushing the title down rather than running under it. */
.events { display: grid; gap: var(--space-4); margin: var(--space-8) 0 0; padding: 0; list-style: none;
  font-size: var(--type-event); line-height: 1.25; overflow-wrap: anywhere; }
.events > li { position: relative; display: grid; grid-template-rows: auto auto; border-radius: var(--radius-compact);
  background: var(--fill-accent); box-shadow: inset 4px 0 0 var(--color-accent); }
.events > li:not(:has(time)) { background: var(--color-accent); box-shadow: none; color: var(--color-surface-calendar); }
.event-timing { grid-area: 1 / 1; padding: 7px var(--space-8) 0 var(--space-16);
  color: var(--color-text-secondary); font-size: var(--type-secondary); font-weight: 600; font-variant-numeric: tabular-nums;
  pointer-events: none; }
.events > li:not(:has(time)) .event-timing { color: inherit; }
.events > li > strong { grid-area: 1 / 1 / 3 / 2; display: grid; grid-template-rows: subgrid; min-height: var(--touch);
  padding: 0 var(--space-8) 6px var(--space-16); font-weight: 600; }
.events > li > strong > a { grid-row: 1 / 3; display: grid; grid-template-rows: subgrid;
  margin: 0 calc(-1 * var(--space-8)) -6px calc(-1 * var(--space-16)); padding: inherit;
  border-radius: var(--radius-compact); color: inherit; text-decoration: none; }
.events .event-title { grid-row: 2; padding-top: 3.5px; }
/* Who the event is for comes under its title, and its details after that. */
.events > li > .profile-labels { grid-row: 3; }
.events > li > details { grid-row: 4; }
.events > li > strong > a:hover, .events summary:hover { text-decoration: underline; }
/* A pressed title or disclosure darkens its part of the entry; a timed event keeps its bar. */
.events > li > strong > a:active, .events summary:active { background: var(--fill-accent-pressed); }
.events > li > strong > a:active { box-shadow: inset 4px 0 0 var(--color-accent); }
.events > li:not(:has(time)) > strong > a:active, .events > li:not(:has(time)) summary:active { background: var(--accent-pressed); box-shadow: none; }
.events summary { position: relative; cursor: pointer; list-style: none; }
.events summary::-webkit-details-marker { display: none; }
.events summary::after { content: ""; position: absolute; right: var(--space-16); top: 50%; width: 9px; height: 9px; margin-top: -7px;
  border: solid currentColor; border-width: 0 2px 2px 0; transform: rotate(45deg); transition: transform var(--motion); }
.events details[open] > summary::after { margin-top: -2px; transform: rotate(-135deg); }
.events > li > strong ~ details > summary { display: flex; align-items: center; min-height: var(--touch); padding: 0 var(--space-32) 0 var(--space-16);
  border-top: 1px solid var(--color-border); border-radius: 0 0 var(--radius-compact) var(--radius-compact); color: var(--color-accent); font-size: var(--type-secondary); font-weight: 600; }
/* On a filled entry the disclosure takes the entry's own text colour, over the accent the rule above gives it. */
.events > li:not(:has(time)) details summary { color: inherit; }
.events [role="paragraph"] { padding: 0 var(--space-8) var(--space-8) var(--space-16); font-weight: 400; font-size: var(--type-label); white-space: pre-wrap; }
.events a:focus-visible, .events summary:focus-visible { outline-offset: 2px; }
.events > li:not(:has(time)) a:focus-visible, .events > li:not(:has(time)) summary:focus-visible { outline-color: var(--color-surface-calendar); outline-offset: -4px; }
/* An entry of the month is one line, at the text size of every entry: the time it starts, or "All day", in at most
   half of it, then its title, each cut short with an ellipsis where its date's cell is too narrow for it, which its
   link names in full. The title's link lies under the whole line, touch tall, and the entry's location, notes and
   profiles are left to its details. */
td .events { grid-template-columns: minmax(0, 1fr); }
td .events > li { grid-template-columns: fit-content(50%) minmax(0, 1fr); grid-template-rows: auto; align-items: center; }
td .events > li > strong { grid-area: 1 / 1 / 2 / 3; display: grid; grid-template-columns: subgrid; grid-template-rows: none; align-items: center;
  min-height: var(--touch); padding: 0; }
td .events > li > strong > a { grid-column: 1 / 3; grid-row: 1; display: grid; grid-template-columns: subgrid; grid-template-rows: none;
  align-items: center; align-self: stretch; margin: 0; padding: 0; }
td .events .event-timing { grid-area: 1 / 1; min-width: 0; padding: 0 0 0 var(--space-16); }
td .events .event-title { grid-area: 1 / 2; min-width: 0; padding: 0 var(--space-8); }
td .events :is(.event-timing, .event-title) { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
/* A date's "+N more" in the month view: an outlined entry, as the week's "N more" is, no taller than a card, which
   opens the date's day view. It is told from a card by its outline, its centred words and having no time. */
.events > li${moreOnDate} { display: block; background: var(--color-surface-calendar); box-shadow: inset 0 0 0 1.5px var(--color-text-secondary);
  color: var(--color-text-primary); font-weight: 600; }
.events > li${moreOnDate} > a, .events > li${moreOnDate} > span { display: flex; align-items: center; justify-content: center; min-height: var(${monthRowProperty});
  padding: 0 var(--space-16); border-radius: var(--radius-compact); color: inherit; text-decoration: none; }
.events > li${moreOnDate} > a:hover { background: var(--fill-accent); text-decoration: underline; }
.events > li${moreOnDate} > a:active { background: var(--fill-accent-pressed); }
.events > li${moreOnDate} > a:focus-visible { outline-color: var(--color-accent); outline-offset: 2px; }
/* What a date's week has no room for, and "+N more" while it counts none, are not drawn. Where a date's cell is wide
   enough at its text size, "+N more" stands at the end of the row of its number, so that every line its week holds
   has the room under the number; in a narrower one, it heads them, under the number. It is the first item of its
   list either way, so that it is read and reached where it is drawn. */
td > ul:not(:has(> li:not([hidden]))) { display: none; }
td > .events { margin-top: calc(var(${monthSpaceProperty}) / 2); }
@container centre (width >= ${sizes.monthMoreBesideNumber}rem) {
  td:has(> .events) { position: relative; }
  .events > li${moreOnDate} { ${moreBesideNumber} }
}
/* On a wall display's screen it stands there at any width where a row of its own would leave no room for one line
   (monthSpacing in text-size-fit.ts). In a narrower date the number and the words then have less room round them, and
   the words stay on one line, so that "+14 more" has room beside a number in a font as wide as DejaVu Sans. */
${monthLaid("beside", "close", "numbers")} td:has(> .events) { position: relative; }
/* Where no line fits, the list holds "+N more" alone, on the number's row, and takes no room under it. */
${monthLaid("numbers")} td > .events { margin-top: 0; }
${monthLaid("beside", "close", "numbers")} .events > li${moreOnDate} { ${moreBesideNumber} }
@container centre (width < ${sizes.monthMoreBesideNumber}rem) {
  ${monthLaid("beside", "close", "numbers")} td > :first-child { margin-left: calc(-1 * var(--space-4)); }
  ${monthLaid("beside", "close", "numbers")} .day-number { padding: 0; }
  ${monthLaid("beside", "close", "numbers")} .day-number[aria-current] { padding: 0 ${besideTodaysFigures}; }
  ${monthLaid("beside", "close", "numbers")} .events > li${moreOnDate} { right: var(--space-4); max-width: calc(100% - var(--touch) - 3 * var(--space-4)); white-space: nowrap; }
  ${monthLaid("beside", "close", "numbers")} td:has(.day-number[aria-current]) > .events > li${moreOnDate} { max-width: calc(100% - max(var(--touch), ${todaysWidth}) - 3 * var(--space-4)); }
  ${monthLaid("beside", "close", "numbers")} .events > li${moreOnDate} > :is(a, span) { padding: 0 var(--space-8); }
  ${monthLaid("beside", "close", "numbers")} td a:focus-visible { outline-offset: -3px; }
  ${monthLaid("beside", "close", "numbers")} td > a:focus-visible .day-number { font-size: 1.375rem; }
}
/* Where the lines are that close, a focus outline lies inside its link, where nothing cuts it off. Today's number is
   filled, so it takes the colour of the figure there. In a narrow date the figures are nearly as wide as their link in a
   font as wide as DejaVu Sans, so they step back from the outline while it is there. */
${monthLaid("close", "numbers")} td a:focus-visible { outline-offset: -3px; }
${monthLaid("beside", "close", "numbers")} td > a:has(.day-number[aria-current]):focus-visible { outline-offset: -5px; outline-color: var(--color-surface-calendar); }
/* The meal overlay in a day (meals-view.ts): after the day's events, a list of its own under a dashed rule, each meal
   its slot name above its meal entry on the calendar's surface, with neither the fill nor the bar of an event, so a
   meal is told from an event by its words and its place and never taken for one. */
.meals { display: grid; gap: var(--space-4); margin: var(--space-8) 0 0; padding: var(--space-4) 0 0; border-top: 1px dashed var(--color-border);
  list-style: none; font-size: var(--type-event); line-height: 1.25; overflow-wrap: anywhere; }
.meals li { display: flex; flex-direction: column; padding: var(--space-4) var(--space-8); }
.meals li:has(> a) { padding: 0; }
.meals a { display: flex; flex-direction: column; justify-content: center; min-height: var(--touch); padding: var(--space-4) var(--space-8);
  border-radius: var(--radius-compact); text-decoration: none; }
.meals a:hover { background: var(--fill-accent); }
.meals a:active { background: var(--fill-accent-pressed); }
.meals a:focus-visible { outline-offset: 2px; }
/* In the month a date's meals follow its events at the month's spacing. The rule parts them from the events, and is not
   drawn where no event is. On a date with meals that is too full (MonthText), events and meals have the least size they
   may have, and then each meal is one line, its entry cut short with an ellipsis, before any is left to "+N more". */
td > .meals { grid-template-columns: minmax(0, 1fr); gap: calc(var(${monthSpaceProperty}) / 2); margin-top: var(${monthSpaceProperty}); padding-top: calc(var(${monthSpaceProperty}) / 2); }
td:not(:has(> ${drawnEntry})) > .meals { margin-top: calc(var(${monthSpaceProperty}) / 2); padding-top: 0; border-top: 0; }
${withoutDrawnEntries} ~ .meals { margin-top: calc(var(${monthSpaceProperty}) / 2); }
@container centre (width >= ${sizes.monthMoreBesideNumber}rem) { ${withoutDrawnEntries} ~ .meals { margin-top: 0; } }
${monthLaid("beside", "close", "numbers")} ${withoutDrawnEntries} ~ .meals { margin-top: 0; }
td > .meals > li { justify-content: center; min-height: var(--touch); }
td[${monthTextAttribute}] :is(.event-title, .meal-slot-name, .meal-entry) { font-size: var(--type-secondary); }
td[${monthTextAttribute}] > .meals > li:not(:has(> a)), td[${monthTextAttribute}] > .meals a { padding-block: 2px; }
td[${monthTextAttribute}="one-line"] .meal-entry { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
/* In the agenda and the day view the meals stand beside each other under the date's events, in the events' columns. */
.agenda .meals, .meals-and-hours > .meals { grid-column: 2; grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr)); margin: 0; }
/* The rule parts them from the events they follow, and is not drawn where they follow none. */
.agenda h2 + .meals { padding-top: 0; border-top: 0; }
/* In the day view they scroll away with the timed region, for the reason the week's do (below), between the line under
   the all-day events and one of their own. */
.meals-and-hours > .meals { padding: var(--space-4) var(--space-24) var(--space-4) calc(var(--space-24) + var(--hour-axis) + var(--space-8)); border-top: 0;
  border-bottom: 2px solid var(--color-border); }
/* In the week view each date's are the last of its all-day region, in the row under the lanes. That row scrolls away
   with the timed regions, since a date's meals have no limit and what stays in place takes its room from the hours. A
   line under it, as under the lanes, ends the all-day region, and each date has its column in it, with meals or none.
   The line is there without meals too while the lanes scroll away, and takes no height of its own. */
.week .meals { grid-row: -3 / -2; align-content: start; min-width: 0; margin: 0; padding: var(--space-4); border-top: 0; }
.week-view:has(.meals) .week > li::before { content: ""; grid-row: -3 / -2; border-left: 1px solid var(--color-border); }
.week-view:is(:has(.meals), ${allDayScrolls})::after { content: ""; grid-column: 1 / -1; grid-row: -3 / -2; align-self: end; margin-top: -2px; border-bottom: 2px solid var(--color-border); }
.empty { padding: var(--space-16) var(--space-24); border-top: 1px solid var(--color-border); color: var(--color-text-secondary); }
/* A month with nothing in it says so inside its grid, at the foot of its last week, where no date draws anything, so
   that it takes no height from the weeks. */
.calendar:has(> table) { position: relative; }
.calendar > table ~ .empty { position: absolute; bottom: var(--space-8); left: 50%; transform: translateX(-50%); max-width: calc(100% - 2 * var(--space-16));
  padding: var(--space-8) var(--space-24); border: 0; border-radius: var(--radius-pill); background: var(--color-surface-calendar); pointer-events: none; }
/* Its last week is never too low to hold its numbers, which are taller than a touch area at a large text size,
   with the line under them; a week's share of the room is taller than that at the default size. */
.calendar:has(> table ~ .empty) tbody > tr:last-child > td { height: max(var(${monthWeekProperty}), calc(var(--space-8) + max(var(--touch), var(--type-numeral)) + 2rem + var(--space-8))); }
/* On a wall display's screen the script says how low the weeks are, and this one is as low as the others. Where no line
   fits under a number, or a date draws meals, the words stand in the dates outside the month, two or more side by side
   at the end of the last week or, of five weeks, at the start of the first. */
${monthLaid("close", "numbers")}:has(> table ~ .empty) tbody > tr:last-child > td { height: var(${monthWeekProperty}); }
${monthLaid("close", "numbers")} > table ~ .empty { bottom: var(${monthSpaceProperty}); }
${besideTheDates("tr:last-child > td.outside:nth-last-child(2)")} { ${inOutsideDates} right: 0; bottom: 0; }
${besideTheDates("tr:nth-child(5):last-child", "tr:first-child > td.outside:nth-child(2)", ":not(:has(tr:last-child > td.outside:nth-last-child(2)))")} { ${inOutsideDates} left: 0; bottom: calc(4 * var(${monthWeekProperty})); }
/* A month of four weeks may have no date outside it. Its weeks are higher, and hold the words under the numbers. */
${monthLaid("numbers")}:has(> table ~ .empty):not(:has(td.outside)) td { padding-top: 0; }
${monthLaid("numbers")}:not(:has(td.outside)) > table ~ .empty { bottom: 0; padding: 0 var(--space-16); font-size: var(--type-label); line-height: 1.15; }

/* The agenda view: a list of dates, each heading its entries. Today is told by a filled date, heavier type and a bar
   down its side, and says so in words when nothing is on it. */
.agenda { margin: 0; padding: 0; list-style: none; }
.agenda > li { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 3fr); align-items: start; gap: var(--space-8) var(--space-24);
  padding: var(--space-16) var(--space-24); border-top: 1px solid var(--color-border); }
.agenda > li:first-child { border-top: 0; }
.agenda h2 { font-size: var(--type-heading); font-weight: 600; line-height: 1.2; }
.agenda h2 time { display: inline-block; padding: var(--space-4) 0; }
.agenda > li:has(time[aria-current]) { box-shadow: inset 4px 0 0 var(--color-accent); }
.agenda .events { grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); margin: 0; }
.nothing-scheduled { padding: var(--space-8) 0; color: var(--color-text-secondary); }

/* The day view: its date, and under it what scrolls when it is taller than its space: its all-day region, its meals and
   its timed region. The all-day region stays in place on a solid sheet while the rest scrolls under it, and scrolls away
   with it where it would take more than half of the height they share (all-day-room.ts). Today's date is filled and heavier, with a bar down its side, as in the agenda. */
.calendar:has(.day-view, .week-view) { min-height: 0; }
.hours-room { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.day-view { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.day-view h2 { padding: var(--space-16) var(--space-24) var(--space-8); font-size: var(--type-heading); font-weight: 600; line-height: 1.2; }
.day-view h2 time { display: inline-block; padding: var(--space-4) 0; }
.day-view h2:has(time[aria-current]) { box-shadow: inset 4px 0 0 var(--color-accent); }
.meals-and-hours { flex: 1; min-height: 0; overflow-y: auto; scroll-padding-top: var(${allDayHeightProperty}); }
.day-view:not(${allDayScrolls}) .all-day-region { position: sticky; top: 0; z-index: 2; background: var(--color-surface-calendar); }
/* What scrolls away does so under a line at the foot of the date, which takes no height of its own. */
.day-view${allDayScrolls} > h2 { position: relative; }
.day-view${allDayScrolls} > h2::after { content: ""; position: absolute; inset: auto 0 0; border-bottom: 2px solid var(--color-border); }
.all-day-region { display: grid; grid-template-columns: var(--hour-axis) minmax(0, 1fr); align-items: start; gap: var(--space-8);
  padding: var(--space-8) var(--space-24) var(--space-16) var(--space-24); border-bottom: 2px solid var(--color-border); }
.all-day-region h3 { margin: 0; padding: var(--space-12) 0; color: var(--color-text-secondary); font-size: var(--type-label); font-weight: 600; }
.all-day-region .events { grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); margin: 0; }
.timed-region { display: grid; padding: 0 var(--space-24) var(--space-16) var(--space-24);
  grid-template-columns: var(--hour-axis) repeat(${tracks}, minmax(0, 1fr)); grid-auto-rows: calc(var(--hour-height) / ${stepsInAnHour}); }
/* The least height of the hours: two of them. In a frame that holds the viewport the room of a day or a week takes the
   height that the toolbar, the profile filter and the words over it leave, and its margins are what the dates and the navigation
   bar take of that, so it is as high as the hours have to scroll in, and whether that is enough is asked of it, whatever
   the window, the text, the font or the rows of a bar are. What is in it lies over its margins as if it had none. They are no
   padding, since Firefox does not ask again when a padding alone changes how high the content is.
   Where it is too low the centre scrolls all of the view, as it does an agenda: the toolbar goes out of sight with what is under it,
   and the dates stay in place at the top. The room keeps its height then, so the answer does not depend on itself, and
   what is in it reaches out of it and of the calendar's box, with the calendar's surface and edge about it. */
@supports ${overflowReachesOut} {
@media ${holdsFrame} {
  ${heldFrame} > main > .calendar:has(> .hours-room) { overflow: visible; }
  ${heldFrame} > main .hours-room { container: hours / size; --over-hours: var(${dayDateHeightProperty}); margin: var(--over-hours) 0 max(var(--bar-under-hours), var(--line-under-hours)); }
  ${heldFrame} > main .hours-room:has(> .week-view) { --over-hours: ${weekDateRow}; }
  ${heldFrame} > main:has(~ .navigation-bar) .hours-room { --bar-under-hours: var(${navigationBarHeightProperty}); }
  ${heldFrame} > main .hours-room:has(> .empty, > .day-view > .empty) { --line-under-hours: ${emptyLine}; }
  ${heldFrame} > main .hours-room > :first-child { margin-top: calc(-1 * var(--over-hours)); }
  ${heldFrame} > main .hours-room > :last-child { margin-bottom: calc(-1 * max(var(--bar-under-hours), var(--line-under-hours))); }
  ${heldFrame} > main .hours-room > .day-view { overflow: clip; }
  ${heldFrame} > main .calendar > .hours-room:first-child > :first-child { border-top-left-radius: ${insideCalendar}; border-top-right-radius: ${insideCalendar}; }
  ${heldFrame} > main .hours-room > :last-child { border-bottom-left-radius: ${insideCalendar}; border-bottom-right-radius: ${insideCalendar}; }
  /* These matter only where the centre scrolls: elsewhere it has nothing to scroll. */
  ${heldFrame} > main:has(.week-view, .day-view) > header { position: relative; }
  ${heldFrame} > main:has(.week-view) { scroll-padding-top: calc(${weekDateRow} + 2px); }
  ${heldFrame} > main:has(.day-view) { scroll-padding-top: calc(var(${dayDateHeightProperty}) + 2px); }
  @container ${hoursTooLow} {
    ${heldFrame} > main .hours-room > :is(.day-view, .week-view, .empty) { flex: none; overflow: clip; background: var(--color-surface-calendar); box-shadow: 0 0 0 1px var(--color-border); }
    ${heldFrame} > main .hours-room > :last-child { margin-bottom: 0; }
    ${heldFrame} > main .hours-room::after { content: ""; flex: none; height: var(--frame-margin); }
    ${heldFrame} > main .meals-and-hours { flex: none; overflow: visible; }
    ${heldFrame} > main .day-view > h2 { position: sticky; z-index: 3; background: var(--color-surface-calendar); }
    /* What stays in place keeps clear of the centre's own padding, in which the rest would show above it. */
    ${heldFrame} > main :is(.day-view > h2, .week h2), ${heldFrame} > main .week-view::before { top: calc(-1 * var(--frame-margin)); }
    ${heldFrame} > :is(.navigation-bar, ${region("top")}, .skip-link:focus) ~ main :is(.day-view > h2, .week h2), ${heldFrame} > :is(.navigation-bar, ${region("top")}, .skip-link:focus) ~ main .week-view::before { top: calc(-1 * var(--frame-gap)); }
  }
}
}
/* What scrolls is a keyboard stop of its own: its outline is drawn inside it, where nothing around it cuts it off. */
.meals-and-hours:focus-visible, .week-view:focus-visible { outline-offset: -3px; }
.timed-region > ol { display: contents; }
.timed-region li { display: block; }
/* An hour: its label in the axis and a line across the region. A skipped hour is an empty band. */
.hours > li { grid-column: 1 / -1; grid-row-end: span ${stepsInAnHour}; padding: 0 var(--space-8); border-top: 1px solid var(--color-border);
  color: var(--color-text-secondary); font-size: var(--type-secondary); font-weight: 600; font-variant-numeric: tabular-nums; }
/* A block: a timed event's tinted entry with its bar, cut short visibly when it is narrow; and a group's "N more". */
.blocks > li { position: relative; z-index: 1; min-width: 0; margin: 1px 2px; overflow: hidden; padding: var(--space-4) var(--space-8) var(--space-4) var(--space-16);
  border-radius: var(--radius-compact); background: var(--fill-accent); box-shadow: inset 4px 0 0 var(--color-accent);
  font-size: var(--type-event); line-height: 1.25; }
/* A block's or a bar's text that its width cannot hold is cut short with an ellipsis; its link's name and its event's
   details still give it whole. */
.blocks .event-title, .blocks .event-timing, .blocks [role="paragraph"], .lanes .event-title, .lanes .event-timing, .lanes [role="paragraph"] {
  display: block; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.blocks .event-timing { position: static; color: var(--color-text-secondary); font-size: var(--type-secondary); font-weight: 600; font-variant-numeric: tabular-nums; }
.blocks [role="paragraph"] { color: var(--color-text-secondary); font-size: var(--type-secondary); }
.blocks .continues { font-style: italic; }
/* A block's link is its title, laid over the whole block so that the whole block is pressed to follow it. */
.blocks > li > strong, .lanes > li > strong { display: block; height: 1.25em; }
.blocks > li > strong > a { position: absolute; inset: 0; overflow: hidden; padding: var(--space-4) var(--space-8) var(--space-4) var(--space-16); border-radius: var(--radius-compact);
  color: inherit; text-decoration: none; text-overflow: ellipsis; }
.blocks > li > strong > a:hover { text-decoration: underline; }
.blocks > li > strong > a:focus-visible { outline-offset: -3px; }
.blocks > li.more { display: flex; align-items: center; justify-content: center; padding: 0; background: var(--color-surface-calendar);
  box-shadow: inset 0 0 0 1.5px var(--color-text-secondary); font-weight: 600; }
.blocks > li.more > a { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; text-decoration: none; }
.blocks > li.more > a:hover { background: var(--fill-accent); }
.blocks > li.more > a:focus-visible, .lanes > li.more > a:focus-visible { outline-offset: -3px; }
${timedRegionPlaces}

/* The week view: its seven columns share the calendar's width, each as wide as the least a date's column is given or,
   where the text is so large that seven of those do not fit, a seventh of what there is, so it never scrolls sideways.
   The dates' headings stay in place on a solid sheet while the dates' timed regions scroll under them, and so do the
   all-day region's lanes unless they would take more than half of the height they share with the hours. What is focused there is scrolled clear of them. Each date's
   timed region is the day view's grid of steps, and the hours are labelled once across the week. A weekend is told
   by its tint and its lighter heading, and today by a filled date, heavier type and a bar across the top of its
   heading, as in the month. */
.week-view { flex: 1; min-height: 0; overflow-y: auto; scroll-padding-bottom: var(--space-16); display: grid; padding: 0 var(--space-24) var(--space-16) var(--space-24);
  grid-template-columns: var(--hour-axis) repeat(${weekDates}, minmax(min(var(--week-date-column), calc((100% - var(--hour-axis)) / ${weekDates})), 1fr)); }
.week-view::before { content: ""; position: sticky; top: 0; z-index: 2; grid-column: 1 / -1; grid-row: 1 / -1; align-self: start;
  border-bottom: 2px solid var(--color-border); background: var(--color-surface-calendar); }
.week, .week > li, .lanes { display: contents; }
.week h2 { position: sticky; top: 0; z-index: 3; grid-row: 1 / -1; align-self: start; display: flex; align-items: center;
  height: ${weekDateRow}; min-width: 0; padding: 0 var(--space-8); overflow: hidden; background: var(--color-surface-calendar);
  font-size: var(--type-heading); font-weight: 600; line-height: 1.2; }
.week h2:has(time[aria-current]) { box-shadow: inset 0 4px 0 var(--color-accent); }
/* A date's heading shows its weekday and date in full, on two lines, where its column has room for its longest weekday
   ("Wednesday," in heavier type with today's mark): the heading is the container its width is queried on, in its own
   type size, so that larger text asks for a wider column. In a narrower column it shows the short form, "Wed 9", which
   wraps its weekday above its day where even that does not fit. */
.week h2 { container-type: inline-size; }
.week h2 time { padding: var(--space-4) 0; }
.week h2 .short-date { display: none; }
@container (max-width: 6.9em) {
  .week h2 .full-date { display: none; }
  .week h2 .short-date { display: inline; }
}
/* Where the centre is narrow for its text (sizes.weekView), the dates' columns take the room at the sides of the week and
   most of the hours' column, whose labels are then on two lines, "10" over "AM", and each date has its weekday over its
   number, in smaller type. An entry has less room beside its words, and its time begins under its title. */
@container centre (width < ${sizes.weekView.narrow}rem) {
  .week-view { --weekday-type: ${narrowWeekTypes.weekday.most}rem;
    --hour-axis: calc(1.8 * var(--hours-type) + 3px); --entry-start: var(--space-8); --entry-end: var(--space-4); padding-inline: 0; }
  .week-view > .hours > li { padding: 0 calc(100% - var(--hour-axis)) 0 2px; font-size: var(--hours-type); }
  .week h2 { padding: 0 2px; font-size: var(--date-type); }
  /* A date nearly fills its column: the focus outline of its link lies close about it, over the edges of the columns beside. */
  .week h2:focus-within { z-index: 4; overflow: visible; }
  .week h2 a { min-width: min(100%, var(--touch)); }
  .week h2 a:focus-visible { outline-offset: 0; }
  .week .short-weekday { display: block; font-size: var(--weekday-type); }
  .week :is(.event-timing, [role="paragraph"]) { padding-inline: 0; }
}
/* Where it is narrower still, a weekday is two letters, "Th", which still tell each date from the others, and the letters
   are as large as a column holds of "We" and of "30" in the widest of the common fonts, DejaVu Sans. */
@container centre (width < ${sizes.weekView.twoLetters}rem) {
  .week-view { --entry-start: 5px; --entry-end: 0px; }
  .week h2 { padding: 0; }
  .week .third-letter { display: none; }
  .week .blocks > li, .lanes > li { margin-inline: 1px 0; }
}
${narrowWeekSteps}
/* In a window as narrow as a phone's, text at its usual size is not as large as its column holds, so that larger text
   still is larger there. */
@container centre (width >= 14rem) and (width < 400px) { .week-view { --date-type: 1rem; --weekday-type: 0.85rem; } }
/* Today's date in the agenda, the day view and the week view: filled, in heavier type, and in a week's column slim at
   its sides, so that a long date such as "September 30" keeps to the heading's two lines, centred, with corners small enough
   to hold the ends of those lines. */
.agenda h2 time[aria-current], .day-view h2 time[aria-current], .week h2 time[aria-current] { padding: var(--space-4) var(--space-16);
  border-radius: var(--radius-pill); background: var(--color-accent); color: var(--color-surface-calendar); font-weight: 700; }
.week h2 time[aria-current] { padding-inline: var(--space-4); border-radius: var(--radius-date); text-align: center; }
@container centre (width < ${sizes.weekView.twoLetters}rem) { .week h2 time[aria-current] { padding-inline: 1px; border-radius: 6px; } }
.week h2 a { border-radius: var(--radius-date); }
${weekend.map((date) => `${date} > h2`).join(", ")} { background: var(--fill-weekend); color: var(--color-text-secondary); font-weight: 400; }
${weekend.map((date) => `${date} > .blocks, ${date}::before`).join(", ")} { background: var(--fill-weekend); }
.week .blocks { grid-row: -2 / -1; display: grid; margin: 0; padding: 0; list-style: none; border-left: 1px solid var(--color-border);
  grid-template-columns: 0 repeat(${tracks}, minmax(0, 1fr)); grid-auto-rows: calc(var(--hour-height) / ${stepsInAnHour}); }
.week-view > .hours { grid-column: 1 / -1; grid-row: -2 / -1; display: grid; margin: 0; padding: 0; list-style: none;
  grid-template-columns: minmax(0, 1fr); grid-auto-rows: calc(var(--hour-height) / ${stepsInAnHour}); }
/* An entry of the all-day region: a bar across its dates, filled for an all-day event and tinted with a bar for a long
   timed one, its title, timing and words side by side as far as they fit; and a date's "N more". */
.lanes > li { position: sticky; z-index: 3; align-self: start; display: grid; grid-template-columns: minmax(0, max-content) minmax(0, 1fr);
  align-content: center; column-gap: var(--space-8); min-width: 0; height: calc(var(--week-lane) - 4px); margin: 2px;
  padding: 0 var(--space-8) 0 var(--space-16); overflow: hidden; border-radius: var(--radius-compact); background: var(--fill-accent);
  box-shadow: inset 4px 0 0 var(--color-accent); font-size: var(--type-event); line-height: 1.25; }
.lanes > li > strong { grid-area: 1 / 1 / 2 / -1; }
.lanes > li > :not(strong) { grid-row: 2; }
.lanes > li:not(:has(time)) { background: var(--color-accent); box-shadow: none; color: var(--color-surface-calendar); }
.lanes .event-timing { position: static; color: var(--color-text-secondary); font-size: var(--type-secondary); font-weight: 600; font-variant-numeric: tabular-nums; }
.lanes > li:not(:has(time)) .event-timing { color: inherit; }
.lanes .continues { font-size: var(--type-secondary); font-style: italic; }
.lanes > li > strong > a { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center; overflow: hidden;
  padding: 0 var(--space-8) 0 var(--space-16); border-radius: var(--radius-compact); color: inherit; text-decoration: none; }
.lanes > li > strong > a::after { content: ""; height: calc(var(--type-secondary) * 1.25); }
.lanes > li > strong > a:hover { text-decoration: underline; }
.lanes > li > strong > a:focus-visible { outline-offset: -3px; }
.lanes > li:not(:has(time)) > strong > a:focus-visible { outline-color: var(--color-surface-calendar); }
.lanes > li.more { display: flex; justify-content: center; padding: 0; background: var(--color-surface-calendar); box-shadow: inset 0 0 0 1.5px var(--color-text-secondary);
  color: var(--color-text-primary); font-weight: 600; }
.lanes > li.more > a { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; text-decoration: none; }
.lanes > li.more > a:hover { background: var(--fill-accent); }
/* An entry of the week, a block or a bar, is the container that the size of its title is queried on: a title that its room
   cannot hold ends in an ellipsis, which the narrowest entries hold alone. Its link names it whole in each. */
.week .blocks > li:not(.more), .lanes > li:not(.more) { container-type: inline-size; padding-inline: var(--entry-start) var(--entry-end); }
.week li:not(.more) > strong > a { padding-inline: var(--entry-start) var(--entry-end); }
@container centre (width < ${sizes.weekView.closeBlocks}rem) {
  .week .blocks > ${hook(wallHooks.columns, 2)} { --entry-start: var(--space-8); --entry-end: var(--space-4); }
  .week .blocks > ${hook(wallHooks.columns, 2)} > :is(.event-timing, [role="paragraph"]) { padding-inline: 0; }
}
@container centre (width < ${sizes.weekView.twoLetters}rem) { .week .blocks > ${hook(wallHooks.columns, 2)} { --entry-start: 5px; --entry-end: 0px; } }
${entryTitleSteps}
${weekPlaces}

/* Every other page: one solid sheet, as wide as a form reads well, in the middle of the frame. */
.sheet { display: grid; justify-items: center; align-content: center; }
.sheet main { width: min(100%, 760px); min-width: 0; }
.brand { width: fit-content; margin-bottom: var(--space-16); padding: var(--space-8) var(--space-24);
  border: 1px solid var(--color-border); border-radius: var(--radius-pill);
  background: var(--color-surface-calendar); box-shadow: var(--shadow-low);
  font-size: var(--type-label); font-weight: 700; }
section { padding: var(--space-32); border: 1px solid var(--color-border); border-radius: var(--radius-panel);
  background: var(--color-surface-calendar); box-shadow: var(--shadow-raised); }
section > :last-child { margin-bottom: 0; }
.sheet h1 { margin-bottom: var(--space-24); font-size: var(--type-title); font-weight: 700; line-height: 1.15; letter-spacing: -0.015em; overflow-wrap: anywhere; }
.sheet h2 { margin: var(--space-32) 0 var(--space-16); padding-top: var(--space-24); border-top: 1px solid var(--color-border);
  font-size: var(--type-heading); font-weight: 700; line-height: 1.2; overflow-wrap: anywhere; }
.sheet p { margin-bottom: var(--space-16); }
/* Diagnostics: named fields, a name beside each value. */
.sheet dl { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: var(--space-8) var(--space-16); margin-bottom: var(--space-16); }
.sheet dt { color: var(--color-text-secondary); font-weight: 600; }
.sheet dd { margin: 0; overflow-wrap: anywhere; }
.diagnostics-items { list-style: none; padding: 0; }
/* The About page's notices, as the notices file writes them: its lines kept, and a long address wrapped. */
.notices { white-space: pre-wrap; overflow-wrap: anywhere; }
.diagnostics-items li + li { padding-top: var(--space-16); border-top: 1px solid var(--color-border); }
/* An event's details open with the calendar it is in and, larger, when it is. */
.sheet ${eventDetails} > .panel-fields > p:first-child { margin-bottom: var(--space-8); color: var(--color-text-secondary); font-size: var(--type-label); font-weight: 600; }
.sheet ${eventDetails} > .panel-fields > p:first-child + p { font-size: var(--type-heading); font-weight: 600; line-height: 1.25; }
.notes { white-space: pre-wrap; }
/* The event, occurrence or series as it is now, shown for review beside the change that is asked for. */
${reviewed}, .current-meal { margin-bottom: var(--space-24); padding: var(--space-24); border-radius: var(--radius-card); background: var(--fill-weekend); }
${reviewed} > h2, .current-meal > h2 { margin-top: 0; padding-top: 0; border-top: 0; }
${reviewed} > :last-child, .current-meal > :last-child { margin-bottom: 0; }

.error, .sheet p[role="status"]:not(.help), .lists p${mutationStatus}, .unmatched > li, .layout-problems li { padding: var(--space-12) var(--space-16) var(--space-12) var(--space-24);
  border-radius: var(--radius-compact); font-weight: 600; }
.error { margin-bottom: var(--space-16); background: var(--fill-error); color: var(--color-error); box-shadow: inset 4px 0 0 var(--color-error); }
/* An error shown in the header, above a page's own bars, is an error and not a glass bar: its fill, its mark and its
   boundary in forced colours stay those of every error. */
.wall-calendar header > .error { background: var(--fill-error); box-shadow: inset 4px 0 0 var(--color-error); }
.wall-calendar header > .error::before { content: none; }
.sheet p[role="status"]:not(.help) { background: var(--fill-success); color: var(--color-success); box-shadow: inset 4px 0 0 var(--color-success); }
.sheet p[role="status"]${connectionMessage} { background: var(--fill-warning); color: var(--color-warning); box-shadow: inset 4px 0 0 var(--color-warning); }
.sheet p[role="status"]${mutationStatus}, .lists p${mutationStatus} { background: var(--fill-accent); color: var(--color-text-primary); box-shadow: inset 4px 0 0 var(--color-accent); }
.unmatched, .layout-problems { display: grid; gap: var(--space-8); margin: 0 0 var(--space-16); padding: 0; list-style: none; }
.unmatched > li, .layout-problems li { background: var(--fill-warning); box-shadow: inset 4px 0 0 var(--color-warning); font-weight: 400; }
.help { color: var(--color-text-secondary); font-size: var(--type-secondary); font-weight: 400; }

/* Forms. */
form { display: grid; grid-template-columns: auto auto 1fr; gap: var(--space-24) var(--space-12); }
form > * { grid-column: 1 / -1; }
form > button, form > .cancel { grid-column: auto; margin-top: var(--space-8); }
.event-fields { display: grid; gap: var(--space-24); }
.event-fields > p, .event-fields > .unmatched { margin-bottom: 0; }
label { display: grid; gap: var(--space-8); font-size: var(--type-label); font-weight: 600; }
form .help { margin-top: calc(-1 * var(--space-16)); }
/* What to do about a forgotten password, below the sign-in form's button. */
form[action="/sign-in"] + .help { margin-top: var(--space-24); }
input, select, textarea { width: 100%; min-width: 0; min-height: var(--control); padding: 0 var(--space-16);
  border: 1.5px solid var(--color-text-secondary); border-radius: var(--radius-compact);
  background-color: var(--color-surface-calendar); color: var(--color-text-primary);
  font-family: inherit; font-size: var(--type-body); font-weight: 400; }
input:hover, select:hover, textarea:hover { border-color: var(--color-accent); }
/* A field that cannot be changed answers no pointer. A disabled one is dashed, on the page's colour, with lighter text;
   a read-only one keeps its text, dotted, on a quiet tint. A select cannot be read-only in HTML, so it says so with ARIA. */
input:disabled, select:disabled, textarea:disabled, input:disabled:hover, select:disabled:hover, textarea:disabled:hover {
  background-color: var(--color-background); color: var(--color-text-secondary); }
input[readonly], textarea[readonly], select[aria-readonly="true"], input[readonly]:hover, textarea[readonly]:hover, select[aria-readonly="true"]:hover {
  border-style: dotted; border-color: var(--color-text-secondary); background-color: var(--fill-weekend); cursor: default; }
textarea { min-height: 112px; padding: var(--space-12) var(--space-16); line-height: 1.45; resize: vertical; }
select { appearance: none; padding-right: 48px; cursor: pointer;
  background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%);
  background-position: right 25px center, right 18px center; background-size: 7px 7px; background-repeat: no-repeat; }
fieldset { display: grid; gap: var(--space-16); min-width: 0; margin: 0; padding: var(--space-16) var(--space-24) var(--space-24);
  border: 1px solid var(--color-border); border-radius: var(--radius-card); }
legend { padding: 0 var(--space-8); color: var(--color-text-secondary); font-size: var(--type-label); font-weight: 600; }
fieldset .help { margin-top: calc(-1 * var(--space-8)); }
/* Start and end side by side, or one above the other when larger text leaves no room for both. */
.event-time { grid-template-columns: repeat(auto-fit, minmax(min(100%, 15em), 1fr)); }
.event-time > label:nth-of-type(n+3), .event-time > .help { grid-column: 1 / -1; }
/* The form's own control for a day and a time (event-time-control.ts), which the browser's fields have no way to be set
   by touch for. What it holds is drawn in the title's size and so are the signs of its steps, and everything else that is
   pressed or that answers a press in a button's, whatever it says. */
.event-time-control { display: grid; gap: var(--space-12); min-width: 0; }
.event-time > .event-time-control { grid-column: 1 / -1; }
.event-time-name { font-size: var(--type-label); font-weight: 600; }
.event-time-control button { min-width: var(--touch); padding: 0 var(--space-8); border-color: var(--color-text-secondary); border-radius: var(--radius-compact);
  background: var(--color-surface-calendar); color: var(--color-text-primary); touch-action: manipulation; user-select: none; }
.event-time-control button:hover { background: var(--fill-accent); }
.event-time-control button:active { background: var(--fill-accent-pressed); }
.event-time-control button[aria-pressed="true"] { border-color: var(--color-accent); background: var(--color-accent); color: var(--color-surface-calendar); }
.event-time-control button[aria-pressed="true"]:hover { border-color: var(--accent-hover); background: var(--accent-hover); }
.event-time-control button[aria-pressed="true"]:active { border-color: var(--accent-pressed); background: var(--accent-pressed); }
.event-time-control button[aria-expanded="true"]:not([aria-pressed="true"]) { border-color: var(--color-accent); box-shadow: inset 0 0 0 2px var(--color-accent); }
.event-time-control :is(.time-step, .day-chosen), .time-control strong { font-size: var(--type-title); font-weight: 600; line-height: 1.1; font-variant-numeric: tabular-nums; }
.event-time-control .time-step { min-width: var(--control); }
.previous-sign::before { content: "‹" / ""; }
.next-sign::before { content: "›" / ""; }
.minus-sign::before { content: "−" / ""; }
.plus-sign::before { content: "+" / ""; }
.day-control, .event-own-end { display: grid; gap: var(--space-12); min-width: 0; }
.day-control, .time-control, .event-own-end, .event-ends { scroll-margin: var(--space-16); }
.day-row, .month-head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: stretch; gap: var(--space-8); }
.time-control { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: var(--space-8); }
.time-stepped { display: flex; align-items: center; gap: var(--space-8); }
.time-stepped strong { min-width: 1.5em; text-align: center; }
.time-halves { display: flex; gap: var(--space-8); margin-left: var(--space-8); }
.time-halves button { min-width: 72px; }
.event-lengths { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 6.5em), 1fr)); gap: var(--space-8); }
.event-ends { font-size: var(--type-body); font-weight: 600; }
.event-ends-early { padding: var(--space-12) var(--space-16) var(--space-12) var(--space-24); border-radius: var(--radius-compact);
  background: var(--fill-warning); color: var(--color-warning); box-shadow: inset 4px 0 0 var(--color-warning); }
.month-choice { display: grid; gap: var(--space-8); padding: var(--space-12); border-radius: var(--radius-card); background: var(--fill-weekend); scroll-margin: var(--space-16); }
.month-choice[hidden], .event-own-end[hidden] { display: none; }
.month-head { align-items: center; text-align: center; }
.month-head strong { font-size: var(--type-body); font-weight: 600; }
.month-weekdays, .month-days { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: var(--space-4); text-align: center; }
.month-weekdays { font-size: var(--type-label); font-weight: 600; }
.month-days button { min-height: var(--touch); padding: 0; }
${[1, 2, 3, 4, 5, 6].map((weekday) => `.from-weekday-${weekday} { grid-column-start: ${weekday + 1}; }`).join("\n")}
/* Where seven days of the least size do not fit side by side, they follow one another in as many columns as do. */
.day-control { container: month / inline-size; }
@container month (width < ${7 * sizes.touch + 6 * 4 + 2 * 12}px) {
  .month-weekdays { display: none; }
  .month-days { grid-template-columns: repeat(auto-fill, minmax(var(--touch), 1fr)); }
  .month-days button { grid-column-start: auto; }
}
/* Too narrow for the day between its two buttons: one below the other. */
@container month (width < 17em) { .day-row { grid-template-columns: minmax(0, 1fr); } }
label.checkbox { display: flex; align-items: center; gap: var(--space-12); min-height: var(--touch); font-size: var(--type-body); font-weight: 400; cursor: pointer; }
input[type="checkbox"] { appearance: none; display: grid; place-content: center; flex: none; width: var(--touch); height: var(--touch); min-height: var(--touch);
  margin: 0; padding: 0; cursor: pointer; }
input[type="checkbox"]::before { content: ""; width: 24px; height: 13px; margin-top: -6px;
  border: solid transparent; border-width: 0 0 4px 4px; transform: rotate(-45deg); }
input[type="checkbox"]:checked { border-color: var(--color-accent); background-color: var(--color-accent); }
input[type="checkbox"]:checked::before { border-color: var(--color-surface-calendar); }
input[type="checkbox"]:active { background-color: var(--fill-accent-pressed); }
input[type="checkbox"]:checked:hover { border-color: var(--accent-hover); background-color: var(--accent-hover); }
input[type="checkbox"]:checked:active { border-color: var(--accent-pressed); background-color: var(--accent-pressed); }
/* A checkbox that cannot be changed, such as the start date's weekday of a weekly series, is a dashed box on the page's
   colour with a lighter tick, beside a lighter label: not the filled box of a choice that can be undone. */
input[type="checkbox"]:disabled, input[type="checkbox"]:disabled:hover { background-color: var(--color-background); }
input[type="checkbox"]:checked:disabled::before { border-color: var(--color-text-secondary); }
label.checkbox:has(> input:disabled) { color: var(--color-text-secondary); cursor: default; }
/* The weekdays of a weekly series, laid out as the week is in the calendar. */
fieldset${weekdays}, fieldset.chore-weekdays { grid-template-columns: repeat(auto-fit, minmax(5em, 1fr)); gap: var(--space-16) var(--space-4); }
${weekdays} label.checkbox, .chore-weekdays label.checkbox { flex-direction: column; gap: var(--space-4); font-size: var(--type-secondary); }
${weekdays} .help { grid-column: 1 / -1; margin-top: 0; }

/* Controls: a filled pill for what a page is for, an outlined pill for the ways out of it. */
button, .cancel, .event-actions a, section > a, .actions a, .list-items a { display: inline-flex; align-items: center; justify-content: center;
  min-width: var(--touch); min-height: var(--control); padding: 0 var(--space-32);
  border: 1.5px solid transparent; border-radius: var(--radius-pill);
  font-family: inherit; font-size: var(--type-body); font-weight: 600; line-height: 1.2; text-decoration: none; cursor: pointer; }
button { background: var(--color-accent); color: var(--color-surface-calendar); }
button:hover { background: var(--accent-hover); }
button:active { background: var(--accent-pressed); }
/* A link whose page the server is asked for before this one is left: a dashed ring in it, in every colour scheme. */
a[aria-busy="true"] { outline: 3px dashed currentColor; outline-offset: -6px; }
button.delete-event, button.delete-profile { background: var(--color-error); }
button.delete-event:hover, button.delete-profile:hover { background: var(--error-hover); }
button.delete-event:active, button.delete-profile:active { background: var(--error-pressed); }
button.cancel, a.cancel, .event-actions a, section > a, .actions a, .actions button, .displays button, .list-items a,
  .layout-editor fieldset button, button.undo { border-color: var(--color-text-secondary); background: var(--color-surface-calendar); color: var(--color-accent); }
button.cancel:hover, a.cancel:hover, .event-actions a:hover, section > a:hover, .actions a:hover, .actions button:hover, .displays button:hover,
  .list-items a:hover, .layout-editor fieldset button:hover, button.undo:hover { background: var(--fill-accent); }
button.cancel:active, a.cancel:active, .event-actions a:active, section > a:active, .actions a:active, .actions button:active, .displays button:active,
  .list-items a:active, .layout-editor fieldset button:active, button.undo:active { background: var(--fill-accent-pressed); }
.event-actions a.delete-event { color: var(--color-error); }
.event-actions a.delete-event:hover { background: var(--fill-error); }
.event-actions a.delete-event:active { background: var(--fill-error-pressed); }
button:disabled, button:disabled:hover { background: var(--fill-disabled); color: var(--color-text-secondary); }
/* Whatever cannot be used now, a button, Retry, a field or a checkbox, has a dashed boundary in the secondary text
   colour and answers no pointer, so that it differs from a ready control by more than colour. This comes after every
   rule above that draws those controls' boundaries. */
.retry[aria-disabled="true"], input:disabled, select:disabled, textarea:disabled, input:disabled:hover, select:disabled:hover,
textarea:disabled:hover, input[type="checkbox"]:disabled, input[type="checkbox"]:disabled:hover, button:disabled, button:disabled:hover {
  border-style: dashed; border-color: var(--color-text-secondary); cursor: default; }
/* The same for a button that keeps the focus while it cannot be pressed: every button of the layout editor and of a
   page about an entire series. */
:is(button[type="submit"], .layout-editor :is(fieldset, p) button)[aria-disabled="true"] {
  background: var(--fill-disabled); color: var(--color-text-secondary); border-style: dashed; border-color: var(--color-text-secondary); cursor: default; }
.event-actions { display: flex; flex-wrap: wrap; gap: var(--space-12); margin-top: var(--space-24); }
.sheet p.event-actions { margin-bottom: 0; }
.event-actions + .event-actions { margin-top: var(--space-16); }
.sheet p.actions, form.actions { margin: var(--space-32) 0 0; padding-top: var(--space-24); border-top: 1px solid var(--color-border); }
/* A link in a sentence is still pressed with a finger. */
.sheet p a:not(.cancel) { display: inline-flex; align-items: center; min-height: var(--touch); border-radius: var(--radius-compact); font-weight: 600; }
.sheet p:not(.event-actions, .actions) a:not(.cancel):hover { color: var(--accent-hover); text-decoration-thickness: 3px; }
.sheet p:not(.event-actions, .actions) a:not(.cancel):active { color: var(--accent-pressed); background: var(--fill-accent-pressed); }
.sheet p.event-actions a, .sheet p.actions a { min-height: var(--control); }
.sheet p.event-actions a { border-radius: var(--radius-pill); }

/* The panel an event is shown, added, edited or deleted in (event-panel.ts), over the calendar it was opened from. A browser
   without scripts has no use for the calendar, which it could not close the panel to: the page is a sheet like the others. */
.over-calendar > .sheet { min-height: calc(100dvh - 2 * var(--frame-margin)); }
.over-calendar > .wall-calendar { display: none; }
@media (scripting: enabled) {
.over-calendar { min-height: 0; padding: 0; }
.over-calendar::before { content: ""; position: fixed; inset: 0; z-index: -1; background: var(--wash); }
/* The calendar is blurred as one picture, once: nothing in it moves, and what is typed is drawn on layers over it. Its own
   glass blurs nothing meanwhile, which would be blurred a second time. */
.over-calendar > .wall-calendar { position: fixed; inset: 0; display: flex; padding: var(--frame-margin); overflow: hidden; }
.over-calendar > .sheet:not([hidden]) + .wall-calendar { filter: var(--behind); }
.over-calendar > ${heldFrame} { display: grid; }
.over-calendar > .sheet:not([hidden]) + .wall-calendar :is(header > *, .navigation-bar, .widget) { backdrop-filter: none; }
.over-calendar > .sheet { position: fixed; inset: 0; z-index: 1; grid-template: minmax(0, 1fr) / minmax(0, 1fr); align-content: stretch; align-items: center;
  min-height: 0; padding: var(--frame-margin); background: var(--dim); }
${panelPage} { display: flex; max-height: min(100%, 920px); }
${panelPage} > .brand { display: none; }
/* The panel: its heading and what it says about the form at its head and the form's buttons at its foot stay where they
   are, and the fields scroll between them. */
${panel} { ${lensEdge.surface} flex: 1; display: flex; flex-direction: column; min-width: 0; min-height: 0; padding: 0;
  border-radius: var(--radius-capsule); background: var(--panel); }
${panel}::before { ${lensEdge.rim} }
${panel} > * { flex: none; margin: 0 ${panelInset} var(--space-12); }
${panel} > ${connectionMessage} { margin-bottom: var(--space-24); }
${panel} > h1 { margin: var(--space-24) ${panelInset} var(--space-16); line-height: 1.15; }
${panel} > form { flex: 0 1 auto; grid-template-rows: minmax(0, 1fr); gap: 0 var(--space-12); min-height: 0; margin: 0; }
${panel} > form[hidden] { display: grid !important; visibility: hidden; }
${panel} .panel-fields { min-height: 0; padding: var(--space-24) ${panelInset}; overflow-y: auto; overscroll-behavior: contain;
  border: solid var(--color-border); border-width: 1px 0; }
${panel} .panel-fields:focus-visible { outline-offset: -3px; }
${panel} .panel-fields > :last-child { margin-bottom: 0; }
${panel} > form > :is(button, .cancel) { margin: var(--space-16) 0 var(--space-24); }
${panel} > form > .panel-fields + button { margin-left: ${panelInset}; }
${panel} > form > :focus-visible, ${panel} .panel-fields:focus-visible { outline-color: var(--color-text-primary); }
/* An event's details, which have no form: what they say scrolls, and the ways on and out stay at the foot. */
${panel} > ${eventDetails} { flex: 0 1 auto; display: flex; flex-direction: column; min-height: 0; margin: 0; }
${panel} > ${eventDetails} > .event-actions { flex: none; margin: var(--space-16) ${panelInset} 0; }
${panel} > ${eventDetails} > .event-actions:last-child { margin-bottom: var(--space-24); }
${panel} > ${eventDetails} a:focus-visible { outline-color: var(--color-text-primary); }
/* Text on the glass itself is in the one colour that reads on it, and what has a colour of its own lies on a solid fill. */
${panel} :is(.help, legend, ${eventDetails} > .panel-fields > p:first-child) { color: var(--color-text-primary); }
${panel} fieldset { background: var(--color-surface-calendar); }
${panel} ${eventDetails} .profile-label { padding: var(--space-4) var(--space-12); border-radius: var(--radius-card); background: var(--color-surface-calendar); }
/* Above an on-screen keyboard the panel takes all the height there is, and gives most of it to the fields. */
@media (max-height: 38rem) {
  .over-calendar > .sheet { padding: var(--space-8); }
  ${panel} > h1 { margin-block: var(--space-12) var(--space-8); font-size: var(--type-heading); }
  ${panel} .panel-fields { padding-block: var(--space-16); }
  ${panel} > form > :is(button, .cancel) { margin-block: var(--space-8); }
  /* Details may have three rows of ways on and out, and nothing in them brings up a keyboard: all of them scroll. */
  ${panel}:has(> ${eventDetails}) { overflow-y: auto; }
  ${panel} > ${eventDetails} { flex: none; }
  ${panel} > ${eventDetails} > .panel-fields { overflow: visible; }
}
/* Too low for its text size to keep its heading in place, as with doubled text above a keyboard: all of it scrolls but the
   buttons, which stay at the foot on an opaque strip, and what takes focus is brought clear of them. */
@media (max-height: 18rem) {
  ${panel} { overflow-y: auto; scroll-padding-bottom: calc(var(--control) + 2 * var(--space-8) + var(--space-12)); }
  ${panel} > form { flex: none; }
  ${panel} .panel-fields { overflow: visible; border-bottom-width: 0; }
  ${panel} > form > :is(button, .cancel) { grid-area: 2 / 1; position: sticky; bottom: var(--space-8); z-index: 2; }
  ${panel} > form > .cancel { grid-column: 2; }
  ${panel} > form::after { content: ""; grid-area: 2 / 1 / 3 / -1; position: sticky; bottom: 0; z-index: 1;
    border-top: 1px solid var(--color-border); background: var(--panel-opaque); }
}
}

/* The pairing code is what its page is read for, from the wall, by someone approving it elsewhere. */
output { display: block; margin-bottom: var(--space-24); padding: var(--space-32) var(--space-24); border-radius: var(--radius-card);
  background: var(--fill-weekend); text-align: center; }
output code { font: 700 var(--type-display)/1 ui-monospace, "SF Mono", "Cascadia Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace;
  letter-spacing: 0.08em; font-variant-numeric: slashed-zero; }
/* How long the code still lasts, in its last minute. Empty before that, it takes no room, but is there to be announced. */
.sheet ${pairingCodeWarning}:not(:empty) { margin-bottom: var(--space-24); padding: var(--space-12) var(--space-16) var(--space-12) var(--space-24);
  border-radius: var(--radius-compact); background: var(--fill-warning); color: var(--color-warning); box-shadow: inset 4px 0 0 var(--color-warning); font-weight: 600; }
@media (forced-colors: active) { .sheet ${pairingCodeWarning}:not(:empty) { border: 1px solid; } }
/* Side by side, or one above the other when larger text leaves no room for both. */
form:is(.pairing-actions, ${pairingCodeExpired}) { display: flex; flex-wrap: wrap; gap: var(--space-12); }
form:is(.pairing-actions, ${pairingCodeExpired}) > * { max-width: 100%; padding: var(--space-8) min(var(--space-32), 7%); text-align: center; }
form.pairing-actions > * { margin-top: 0; }
/* Where the sheet is hardly wider than a long word, the buttons take most of its margin and its long words hyphenate. */
@media (max-width: 15em) {
  form:is(.pairing-actions, ${pairingCodeExpired}) { margin-inline: calc(-1 * var(--space-24)); }
  .sheet section:has(> form:is(.pairing-actions, ${pairingCodeExpired})) > p { hyphens: auto; hyphenate-limit-chars: 12; overflow-wrap: anywhere; }
}
/* A code, key or fingerprint has no spaces to wrap at: on a narrow window it wraps anywhere rather than run off the sheet. */
.sheet code { overflow-wrap: anywhere; }
/* A recovery key is read once, to be copied whole: it wraps anywhere rather than run off the sheet. */
output code.recovery-key { font-size: var(--type-body); letter-spacing: 0; overflow-wrap: anywhere; }
.archives { display: grid; gap: var(--space-12); margin: 0 0 var(--space-24); padding: 0; list-style: none; }
.archives li { display: grid; gap: var(--space-4); padding-top: var(--space-12); border-top: 1px solid var(--color-border); overflow-wrap: anywhere; }
.archive-name { font-weight: 600; }
.displays { margin: var(--space-24) 0 0; padding: 0; list-style: none; }
/* Each paired wall display: its name, its appearance and its idle settings, each with the control that saves it, and the control that revokes it. */
.displays li { display: grid; justify-items: start; gap: var(--space-16); padding: var(--space-16) 0; border-top: 1px solid var(--color-border); }
.displays .display-name { font-weight: 600; }
.password-change > .error { margin-block: 0; }
.displays form { display: block; }
/* A wall display waiting to pair: its code, drawn as the wall draws it, to be compared with the wall. */
.displays.waiting { margin: 0 0 var(--space-24); }
.displays.waiting code { font: 700 var(--type-heading)/1.2 ui-monospace, "SF Mono", "Cascadia Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace;
  letter-spacing: 0.08em; font-variant-numeric: slashed-zero; }
.displays :is(form.appearance, form.idle) { display: flex; flex-wrap: wrap; justify-self: stretch; align-items: end; gap: var(--space-16); }
.displays :is(form.appearance, form.idle) > label { flex: 1 1 8em; }
.displays :is(form.appearance, form.idle) > button { flex: none; max-width: 100%; margin-top: 0; }
/* The longest choice is read whole, and what is said of it stands under it, before the two times in minutes. */
.displays form.idle > :is(label:first-of-type, .help, .error) { flex-basis: 100%; }
.displays form.idle > .error { margin-block: 0; }
.displays form.idle > label > select { text-overflow: ellipsis; }
.displays form.idle > .help { margin-top: calc(-1 * var(--space-8)); }
/* What is said of the night hours stands over their two times, which are both optional. */
.displays form.idle > .help ~ .help { margin-block: var(--space-8) 0; }

/* A profile label: the profile's name in its colour, beside a swatch of it. The name is always there, so the colour
   tells nothing the text does not. A palette option shows the same swatch beside the colour's name. */
.profile-label { display: inline-flex; align-items: center; gap: var(--space-8); font-weight: 600; overflow-wrap: anywhere; }
.profile-label::before, .profile-swatch { content: ""; flex: none; width: 16px; height: 16px; border-radius: var(--radius-pill); background: currentColor; }
${paletteKeys.map((key) => `.profile-${key} { color: var(--profile-${key}); }`).join("\n")}
/* Who an event is for. On an entry of the month each label has a surface of its own, so that its colour reads on the
   fill of an all-day event as it does on a timed event's. */
.profile-labels { display: flex; flex-wrap: wrap; gap: var(--space-4) var(--space-16); margin: 0; padding: 0; list-style: none; }
.sheet .profile-labels { margin-bottom: var(--space-16); }
.unmatched .profile-labels { margin: var(--space-8) 0 0; }
.events .profile-labels { gap: var(--space-4); padding: 0 var(--space-8) var(--space-8) var(--space-16); font-size: var(--type-secondary); }
.events .profile-label { padding: var(--space-4) var(--space-12); border-radius: var(--radius-card); background: var(--color-surface-calendar); }
/* In a block of a timed region, on a bar of the all-day region and under an entry of a calendar widget the labels keep
   to one line, as the rest of its text does, each on its own surface, and what the block's, the bar's or the widget's
   width cannot hold is cut off at its edge. */
.blocks .profile-labels, .lanes .profile-labels, .entries .profile-labels { flex-wrap: nowrap; gap: var(--space-4); min-width: 0; overflow: hidden;
  font-size: var(--type-secondary); }
.entries .profile-labels { padding: 0 var(--space-8) var(--space-4); }
.blocks .profile-label, .lanes .profile-label, .entries .profile-label { flex: none; padding: 0 var(--space-8); border-radius: var(--radius-card);
  background: var(--color-surface-calendar); white-space: nowrap; }
/* The profile filter under a calendar view's toolbar: a toggle for each profile and for events with no profile, outlined while its
   events are shown and dashed on the page's own background while they are hidden, where its text also says hidden;
   Show everyone is filled, as the one way out of the filter. The words that say what is hidden open the calendar. */
.wall-calendar main:has(> .profile-filter) { grid-template-rows: auto auto 1fr; }
/* The bar takes a row of the frame, so the month's weeks share what is left under it (text-size-fit.ts). Until the
   script has measured them, a day's least height gives way to the bar. */
.wall-calendar main:has(> .profile-filter) { ${monthWeekProperty}: 120px; }
form.profile-filter { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-12); }
.profile-filter-choices { display: contents; }
.profile-filter button { margin-top: 0; padding: 0 var(--space-24); }
.profile-filter button[aria-pressed] { border-color: var(--color-text-secondary); background: var(--color-surface-calendar); color: var(--color-text-primary); }
.profile-filter button[aria-pressed]:hover { background: var(--fill-accent); }
.profile-filter button[aria-pressed]:active { background: var(--fill-accent-pressed); }
.profile-filter button[aria-pressed="false"] { border-style: dashed; background: var(--color-background); }
.profile-filter-hidden { margin-left: var(--space-8); color: var(--color-text-secondary); font-size: var(--type-secondary); }
.profile-filter-status { padding: var(--space-12) var(--space-24); border-bottom: 1px solid var(--color-border);
  color: var(--color-text-secondary); font-size: var(--type-label); font-weight: 600; }
/* Where more rows would leave the month too little room, the filter is one: its toggles scroll sideways, by a swipe or as
   focus moves along them, and Show everyone and a receipt stand beside them, always in sight. The box they scroll in has
   room for a focus outline, which it would cut off. Its toggles fade out at an end that they go on past, and what takes
   focus is scrolled clear of that. The words that say what is hidden are cut to one line, and stay whole for a screen
   reader. They have less room round them, so that the lowest layout has a few px to spare for a font that is taller. */
${oneFilterRow} > form.profile-filter { flex-wrap: nowrap; }
${oneFilterRow} .profile-filter :is(button, .receipt) { flex: none; }
${oneFilterRow} .profile-filter-choices { display: flex; align-items: center; gap: var(--space-12); min-width: 0; margin: ${-focusOutlineRoom}px; padding: ${focusOutlineRoom}px;
  overflow-x: auto; overscroll-behavior-x: contain; scrollbar-width: none; scroll-padding-inline: ${filterFade}; }
.profile-filter-choices[${goesOnAttribute}="before"] { mask-image: linear-gradient(to right, transparent, currentColor ${filterFade}); }
.profile-filter-choices[${goesOnAttribute}="after"] { mask-image: linear-gradient(to left, transparent, currentColor ${filterFade}); }
.profile-filter-choices[${goesOnAttribute}="before after"] { mask-image: linear-gradient(to right, transparent, currentColor ${filterFade} calc(100% - ${filterFade}), transparent); }
${oneFilterRow} .profile-filter-status { padding-block: var(--space-8); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
fieldset.profile-choices { grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
.profiles { margin: 0 0 var(--space-24); padding: 0; list-style: none; }
.profiles li, .chore-definitions li, .chore-overdue-occurrences li, .chore-history li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-8) var(--space-16);
  padding: var(--space-12) 0; border-top: 1px solid var(--color-border); }
/* A profile's controls sit at the end of its line, outlined, with Delete in the error colour. */
.profile-actions, .profile-actions form { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-8); }
.profile-actions { margin-left: auto; }
.profile-actions a, .profile-actions button { display: inline-flex; align-items: center; justify-content: center; min-width: var(--touch); min-height: var(--touch);
  margin: 0; padding: 0 var(--space-24); border: 1.5px solid var(--color-text-secondary); border-radius: var(--radius-pill);
  background: var(--color-surface-calendar); color: var(--color-accent); font-size: var(--type-body); font-weight: 600; text-decoration: none; }
.profile-actions a:hover, .profile-actions button:hover { background: var(--fill-accent); }
.profile-actions a:active, .profile-actions button:active { background: var(--fill-accent-pressed); }
.profile-actions a.delete-profile { color: var(--color-error); }
.profile-actions a.delete-profile:hover, .profile-actions a.delete-profile:active { background: var(--fill-error); }
.refusals { margin: 0 0 var(--space-24); padding-left: var(--space-24); }
/* A chore's actions, its Edit and Archive, are outlined controls at its end. The Skip of an overdue chore occurrence
   and the Undo skip of a skipped one are at its end too. */
.chore-overdue-occurrences li > form, .chore-history li > form { margin-left: auto; }
.chore-definitions li > a { display: inline-flex; align-items: center; justify-content: center; min-width: var(--touch); min-height: var(--touch);
  padding: 0 var(--space-24); border: 1.5px solid var(--color-text-secondary); border-radius: var(--radius-pill);
  background: var(--color-surface-calendar); font-weight: 600; text-decoration: none; }
.chore-definitions li > a:first-of-type { margin-left: auto; }
.chore-definitions li > a:hover { background: var(--fill-accent); }
.chore-definitions li > a:active { background: var(--fill-accent-pressed); }
fieldset.palette { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
label.palette-option { display: flex; align-items: center; gap: var(--space-12); min-height: var(--touch); font-size: var(--type-body); font-weight: 400; cursor: pointer; }
input[type="radio"] { flex: none; width: 24px; height: 24px; min-height: 0; margin: 0; padding: 0; accent-color: var(--color-accent); cursor: pointer; }

/* The layout editor: the regions two by two under the navigation bar's position, each a field beside the button that
   applies it, and a schematic of the frame drawn from the draft, with every length a share of the reference frame. */
.sheet main:has(.layout-editor) { width: min(100%, 1120px); }
.layout-editor { grid-template-columns: repeat(2, minmax(0, 1fr)); }
/* One region a row in a narrow window, as at 400% zoom, where two columns leave a region no room for its controls. */
@media (max-width: 40rem) { .layout-editor { grid-template-columns: minmax(0, 1fr); } }
.layout-editor > fieldset { grid-column: auto; grid-template-columns: minmax(0, 1fr) auto; align-items: end; align-content: start; }
.layout-editor > fieldset:is(.layout-navigation, .layout-presets) { grid-column: 1 / -1; }
.layout-editor > fieldset.layout-presets { display: flex; flex-wrap: wrap; gap: var(--space-12); }
.layout-editor > fieldset.layout-presets > p { flex: 1 1 100%; }
.layout-editor > fieldset > :is(p, ol) { grid-column: 1 / -1; margin: 0; }
.layout-editor > fieldset > p.layout-units { grid-column: 1; align-self: center; font-weight: 600; }
.layout-editor button { padding: 0 var(--space-24); }
.layout-widgets { display: grid; gap: var(--space-8); padding: 0; list-style: none; }
.layout-widgets li { display: flex; flex-wrap: wrap; align-items: end; gap: var(--space-8) var(--space-12);
  padding-top: var(--space-8); border-top: 1px solid var(--color-border); }
.layout-widgets .layout-widget-name { flex: 1 0 100%; font-weight: 600; }
.layout-widgets label { flex: 1 1 200px; }
/* Where the editor's script runs: a handle that drags a widget, the place it would be dropped, and why a drop changed nothing. */
.layout-editor .layout-drag-handle { flex: none; min-width: var(--control); padding: 0 var(--space-8); touch-action: none; user-select: none; cursor: grab; }
/* Beside the handle, which is as wide as its label: with large text in a narrow window the name takes the next row. */
.layout-widgets .layout-drag-handle + .layout-widget-name { flex-basis: 60%; align-self: center; }
.layout-widgets li.layout-dragging { opacity: 0.6; }
.layout-editor > fieldset.layout-drop-region { outline: 2px dashed var(--color-accent); outline-offset: 2px; }
.layout-widgets li.layout-drop-before { box-shadow: inset 0 4px 0 var(--color-accent); }
.layout-widgets li.layout-drop-after { box-shadow: inset 0 -4px 0 var(--color-accent); }
.sheet p[role="status"]:is(.layout-drag-status, .layout-connection) { grid-column: 1 / -1; margin: 0; background: var(--fill-warning); color: var(--color-warning); box-shadow: inset 4px 0 0 var(--color-warning); }
.sheet p.layout-actions { display: flex; flex-wrap: wrap; gap: var(--space-12); margin: var(--space-8) 0 0; }
.layout-schematic { container-type: inline-size; margin: 0 0 var(--space-24); }
.layout-schematic figcaption { margin-bottom: var(--space-8); color: var(--color-text-secondary); font-size: var(--type-label); font-weight: 600; }
.schematic-frame { display: grid; aspect-ratio: ${frame.width} / ${frame.height}; overflow: hidden;
  grid-template: "bar-top bar-top bar-top" auto "top top top" auto "left calendar right" minmax(0, 1fr) "bottom bottom bottom" auto
    "bar-bottom bar-bottom bar-bottom" auto / auto minmax(0, 1fr) auto;
  gap: ${inSchematic(frame.gap)}; padding: ${inSchematic(frame.margin)};
  border: 1px solid var(--color-border); border-radius: var(--radius-card); background: var(--fill-weekend);
  font-size: var(--type-secondary); font-weight: 600; }
.schematic-bar, .schematic-calendar, .schematic-widget { display: grid; place-items: center; min-width: 0; overflow: hidden;
  border: 1px solid var(--color-border); border-radius: var(--radius-compact); background: var(--color-surface-calendar); text-align: center; }
.schematic-bar { height: ${inSchematic(frame.navigationBar)}; }
.schematic-bar-top { grid-area: bar-top; }
.schematic-bar-bottom { grid-area: bar-bottom; }
.schematic-calendar { grid-area: calendar; }
.schematic-region { display: flex; gap: ${inSchematic(frame.gap)}; min-width: 0; min-height: 0; overflow: hidden;
  border: 1px dashed var(--color-accent); border-radius: var(--radius-compact); }
.schematic-top { grid-area: top; }
.schematic-bottom { grid-area: bottom; }
.schematic-left { grid-area: left; flex-direction: column; }
.schematic-right { grid-area: right; flex-direction: column; }
.schematic-widget { flex: none; padding: 0 var(--space-4); border-color: var(--color-accent); color: var(--color-accent); }
${schematicRules()}

/* What lies over the whole page of an idle wall display (idle-display-browser.ts): the screensaver's canvas, or plain
   black once the display is dark. Clear, it stays until the touch that ended either is over. The page's own scroll bar is
   beside the layer and not under it: it is drawn in black too, which leaves the page's width and scroll position alone. */
.idle-layer { position: fixed; inset: 0; z-index: 10; width: 100%; height: 100%; touch-action: none; cursor: none; }
.idle-dark { background: var(--idle-dark); forced-color-adjust: none; }
html:has(> body > .idle-dark) { scrollbar-color: var(--idle-dark) var(--idle-dark); forced-color-adjust: none; }
.idle-over { opacity: 0; }
/* The frame of a screensaver plugin fills its layer, which takes the touches. The page shows through it until it has drawn:
   a frame whose colour scheme is another than its page's would be opaque. */
.idle-plugin { display: block; width: 100%; height: 100%; border: 0; color-scheme: light; pointer-events: none; }
/* What the page says over a picture, at the bottom right and a few px from there in each minute. A touch on it is one on
   the layer under it. */
.idle-label { position: fixed; right: var(--space-24); bottom: var(--space-24); z-index: 11; margin: 0; padding: var(--space-8) var(--space-16);
  border: 1px solid var(--color-text-secondary); border-radius: var(--radius-compact); background: var(--color-surface-calendar);
  color: var(--color-text-primary); font-weight: 600; pointer-events: none;
  transform: translate(var(${labelPlaceProperties.across}), var(${labelPlaceProperties.down})); }

/* Reduced effects: every surface opaque, nothing blurred and nothing moving. These are the same declarations for a
   browser that asks for reduced motion or reduced transparency as for reduced-effects mode. */
@media (prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce) {
  :root { ${reducedEffectsDeclarations()} }
}
${reducedEffectsRoot} { ${reducedEffectsDeclarations()} }

/* Forced colours draw no fills and no shadows: what a fill or a bar told apart keeps a boundary, and so does every
   control that a fill, an underline or its entry alone set apart. */
@media (forced-colors: active) {
  .events > li, .error, .sheet p[role="status"]:not(.help), .receipt, .connection${connectionMessage}, .unmatched > li, .layout-problems li, ${reviewed}, output,
  .lists p${mutationStatus}, .current-meal, .meal-day, td:has(.day-number[aria-current]), .agenda > li:has(time[aria-current]), .blocks > li, .lanes > li { border: 1px solid; }
  .wall-calendar header > .error { border: 1px solid; }
  .sheet p:not(.event-actions, .actions) a:not(.cancel), .events > li > strong > a, .events summary, .events > li${moreOnDate} > a { border: 1px solid; }
  .week h2 a, .agenda h2 a, .blocks > li a, .lanes > li a { border: 1px solid; }
  /* In the month a boundary takes no room from a week, which holds as many events as with other colours: a number's, an
     event's and that of "+N more" lie inside their height, an event's round its link, or round its words on the
     disconnected calendar, which has no links. So does today's in the last week, whose foot is the calendar's edge. */
  td .events > li { border: 0; }
  td > a .day-number, td .events > li > strong:not(:has(> a)), .events > li${moreOnDate} > span { border: 1px solid; }
  td .events > li > strong { border-radius: inherit; }
  table:has(tr:last-child > td .day-number[aria-current]) { margin-bottom: -1px; }
  .week h2 time[aria-current], .day-view h2 time[aria-current], .agenda h2 time[aria-current] { border: 1px solid; }
  /* The chosen half of the day, length or day of the month, whose filling is not drawn. */
  .event-time-control button[aria-pressed="true"] { border-width: 4px; }
  .event-ends-early { border: 1px solid; }
  :root { --wash: none; --rim: none; --glass: var(--glass-opaque); --glass-backdrop: none; --frosted: var(--frosted-opaque); --frosted-backdrop: none;
    --panel: var(--panel-opaque); --dim: var(--color-background); --behind: none; }
  :is(${glass}, .widget, ${panel}) { outline: 1px solid; outline-offset: -1px; }
  /* A line in place of the fade, which would take the contrast that was asked for. */
  .profile-filter-choices[${goesOnAttribute}] { mask-image: none; }
  .profile-filter-choices[${goesOnAttribute}~="before"] { border-left: 2px dotted; }
  .profile-filter-choices[${goesOnAttribute}~="after"] { border-right: 2px dotted; }
  .profile-label::before, .profile-swatch { border: 1px solid; }
  .events .profile-label, .blocks .profile-label, .lanes .profile-label, .entries .profile-label { border: 1px solid; }
  .skip-link, .widget > a.clock, a.entry, .widget-title > a, .entries-more, .shared-lists a, .widget .widget-check, .meal-slots a, .meals a { border: 1px solid; }
  /* These links look like links, also in the calendar shown for reading only, where they have no address. */
  .entries-more, .meals a { color: LinkText; }
}

/* A hidden element stays hidden whatever lays it out. The two noscript blocks, which reveal a page without scripts, outrank this. */
[hidden] { display: none !important; }
`;

/** The validator the stylesheet is served with, and what a policy that allows the same text inline names. */
export const stylesheetHash = createHash("sha256").update(stylesheet).digest("base64");
