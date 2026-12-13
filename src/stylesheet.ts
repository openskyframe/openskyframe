// The one stylesheet every page is drawn with. The server serves it at one fixed address and every page links it;
// the disconnected calendar page, which cannot ask the server for anything, carries the same text inline.
// It opens with the design tokens (design-tokens.ts) and names no colour of its own.
import { createHash } from "node:crypto";
import { wallHooks } from "./browser/wall-markup.ts";
import { paletteKeys, reducedEffectsDeclarations, tokenDeclarations } from "./design-tokens.ts";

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

export const stylesheet = `${tokenDeclarations()}

/* Every page. */
*, *::before, *::after { box-sizing: border-box; }
html { color: var(--color-text-primary); background: var(--color-background);
  font: 400 var(--type-body)/1.45 system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Liberation Sans", Arial, sans-serif;
  -webkit-text-size-adjust: 100%; text-size-adjust: 100%; scroll-padding: 140px 0 var(--space-24); }
body { margin: 0; min-height: 100dvh; padding: var(--frame-margin); }
h1, h2, p { margin: 0; }
a { color: var(--color-accent); text-underline-offset: 0.2em; }
a, button, summary, input, select, textarea {
  transition: background-color var(--motion), border-color var(--motion), color var(--motion), box-shadow var(--motion); }
:focus-visible { outline: 3px solid var(--color-accent); outline-offset: 3px; }
/* A control that Tab scrolls to stops clear of the window's edge, so its outline shows whole. */
a, button, summary, input, select, textarea { scroll-margin: var(--space-16); }
/* Said by a screen reader and not shown, such as the day an event's entry is on, which its place in the month shows. */
.visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap; border: 0; }

/* The month view and the disconnected calendar page: a toolbar of glass over a calendar that fills the frame. */
.wall-calendar main { display: grid; grid-template-rows: auto 1fr; gap: var(--frame-gap);
  min-height: calc(100dvh - 2 * var(--frame-margin)); }
.wall-calendar header { position: sticky; top: var(--space-12); z-index: 2;
  display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-12) var(--space-32);
  padding: var(--space-16) var(--space-16) var(--space-16) var(--space-32);
  border: 1px solid var(--glass-edge); border-radius: var(--radius-panel);
  background: var(--glass); backdrop-filter: var(--glass-backdrop); box-shadow: var(--shadow-low); }
.wall-calendar header > div { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-4) var(--space-24); }
.wall-calendar h1 { font-size: var(--type-display); font-weight: 700; line-height: 1.1; letter-spacing: -0.02em; }
.access, .connection { color: var(--color-text-secondary); font-size: var(--type-label); font-weight: 600; }
.connection time { font-variant-numeric: tabular-nums; }
.receipt, .connection${connectionMessage} { padding: var(--space-4) var(--space-16); border-radius: var(--radius-pill); font-size: var(--type-label); font-weight: 600; }
.receipt { background: var(--fill-success); color: var(--color-success); }
.connection${connectionMessage} { background: var(--fill-warning); color: var(--color-warning); }

nav { display: flex; align-items: center; gap: var(--space-16); }
.month-steps { display: flex; border-radius: var(--radius-pill); background: var(--color-surface-calendar); }
nav a, .retry { display: inline-flex; align-items: center; justify-content: center; flex: none;
  min-width: var(--touch); min-height: var(--control); padding: 0 var(--space-24);
  border: 1.5px solid var(--color-text-secondary); font-weight: 600; text-decoration: none; white-space: nowrap; }
.month-steps a { margin-left: -1.5px; background: var(--color-surface-calendar); }
.month-steps a:first-child { margin-left: 0; border-top-left-radius: var(--radius-pill); border-bottom-left-radius: var(--radius-pill); }
.month-steps a:last-child { border-top-right-radius: var(--radius-pill); border-bottom-right-radius: var(--radius-pill); }
.month-steps a:hover { background: var(--fill-accent); }
.month-steps a:active { background: var(--fill-accent-pressed); }
.month-steps a:focus-visible { position: relative; z-index: 1; }
nav .add-event, .retry { padding: 0 var(--space-32); border-color: transparent; border-radius: var(--radius-pill);
  background: var(--color-accent); color: var(--color-surface-calendar); }
nav .add-event:hover, .retry:hover { background: var(--accent-hover); }
nav .add-event:active, .retry:active { background: var(--accent-pressed); }
.retry[aria-disabled="true"] { background: var(--fill-disabled); color: var(--color-text-secondary); }

.calendar { display: flex; flex-direction: column; overflow: hidden;
  border: 1px solid var(--color-border); border-radius: var(--radius-panel); background: var(--color-surface-calendar); }
table { flex: 1; width: 100%; table-layout: fixed; border-collapse: collapse; }
th { height: var(--touch); padding: 0 var(--space-16); color: var(--color-text-secondary);
  font-size: var(--type-label); font-weight: 600; text-align: left; }
td { height: 132px; padding: var(--space-8); vertical-align: top; border-top: 1px solid var(--color-border); }
th + th, td + td { border-left: 1px solid var(--color-border); }
/* A weekend is told by its place, its tint and its lighter figures; a date outside the month has no figure at all. */
th:first-child, th:last-child, td:first-child, td:last-child { background: var(--fill-weekend); }
th:first-child, th:last-child { font-weight: 400; }
td.outside { background: var(--color-background); }
.day-number { display: inline-grid; place-items: center; min-width: 44px; height: 44px; padding: 0 var(--space-8);
  border-radius: var(--radius-pill); font-size: var(--type-numeral); font-weight: 600; line-height: 1; font-variant-numeric: tabular-nums; }
td:first-child .day-number, td:last-child .day-number { color: var(--color-text-secondary); font-weight: 400; }
/* Today is told by a filled figure, heavier type and a bar across the top of its day. */
td:has(> .day-number[aria-current]) { box-shadow: inset 0 4px 0 var(--color-accent); }
td .day-number[aria-current] { border: 2px solid transparent; background: var(--color-accent); color: var(--color-surface-calendar); font-weight: 700; }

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
.event-title { grid-row: 2; padding-top: 3.5px; }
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
.events p { padding: 0 var(--space-8) var(--space-8) var(--space-16); font-weight: 400; font-size: var(--type-label); white-space: pre-wrap; }
.events a:focus-visible, .events summary:focus-visible { outline-offset: 2px; }
.events > li:not(:has(time)) a:focus-visible, .events > li:not(:has(time)) summary:focus-visible { outline-color: var(--color-surface-calendar); outline-offset: -4px; }
.empty { padding: var(--space-16) var(--space-24); border-top: 1px solid var(--color-border); color: var(--color-text-secondary); }

/* Every other page: one solid sheet, as wide as a form reads well, in the middle of the frame. */
.sheet { display: grid; justify-items: center; align-content: center; }
.sheet main { width: min(100%, 760px); min-width: 0; }
.brand { width: fit-content; margin-bottom: var(--space-16); padding: var(--space-8) var(--space-24);
  border: 1px solid var(--glass-edge); border-radius: var(--radius-pill);
  background: var(--glass); backdrop-filter: var(--glass-backdrop); box-shadow: var(--shadow-low);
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
.diagnostics-items li + li { padding-top: var(--space-16); border-top: 1px solid var(--color-border); }
/* An event's details open with the calendar it is in and, larger, when it is. */
.sheet ${eventDetails} > p:first-child { margin-bottom: var(--space-8); color: var(--color-text-secondary); font-size: var(--type-label); font-weight: 600; }
.sheet ${eventDetails} > p:first-child + p { font-size: var(--type-heading); font-weight: 600; line-height: 1.25; }
.notes { white-space: pre-wrap; }
/* The event, occurrence or series as it is now, shown for review beside the change that is asked for. */
${reviewed} { margin-bottom: var(--space-24); padding: var(--space-24); border-radius: var(--radius-card); background: var(--fill-weekend); }
${reviewed} > h2 { margin-top: 0; padding-top: 0; border-top: 0; }
${reviewed} > :last-child { margin-bottom: 0; }

.error, .sheet p[role="status"]:not(.help), .unmatched > li { padding: var(--space-12) var(--space-16) var(--space-12) var(--space-24);
  border-radius: var(--radius-compact); font-weight: 600; }
.error { margin-bottom: var(--space-16); background: var(--fill-error); color: var(--color-error); box-shadow: inset 4px 0 0 var(--color-error); }
.sheet p[role="status"]:not(.help) { background: var(--fill-success); color: var(--color-success); box-shadow: inset 4px 0 0 var(--color-success); }
.sheet p[role="status"]${mutationStatus} { background: var(--fill-accent); color: var(--color-text-primary); box-shadow: inset 4px 0 0 var(--color-accent); }
.unmatched { display: grid; gap: var(--space-8); margin: 0 0 var(--space-16); padding: 0; list-style: none; }
.unmatched > li { background: var(--fill-warning); box-shadow: inset 4px 0 0 var(--color-warning); font-weight: 400; }
.help { color: var(--color-text-secondary); font-size: var(--type-secondary); font-weight: 400; }

/* Forms. */
form { display: grid; grid-template-columns: auto auto 1fr; gap: var(--space-24) var(--space-12); }
form > * { grid-column: 1 / -1; }
form > button, form > .cancel { grid-column: auto; margin-top: var(--space-8); }
.event-fields { display: grid; gap: var(--space-24); }
.event-fields > p, .event-fields > .unmatched { margin-bottom: 0; }
label { display: grid; gap: var(--space-8); font-size: var(--type-label); font-weight: 600; }
form .help { margin-top: calc(-1 * var(--space-16)); }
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
fieldset${weekdays} { grid-template-columns: repeat(auto-fit, minmax(5em, 1fr)); gap: var(--space-16) var(--space-4); }
${weekdays} label.checkbox { flex-direction: column; gap: var(--space-4); font-size: var(--type-secondary); }
${weekdays} .help { grid-column: 1 / -1; margin-top: 0; }

/* Controls: a filled pill for what a page is for, an outlined pill for the ways out of it. */
button, .cancel, .event-actions a, section > a, .actions a { display: inline-flex; align-items: center; justify-content: center;
  min-width: var(--touch); min-height: var(--control); padding: 0 var(--space-32);
  border: 1.5px solid transparent; border-radius: var(--radius-pill);
  font-family: inherit; font-size: var(--type-body); font-weight: 600; line-height: 1.2; text-decoration: none; cursor: pointer; }
button { background: var(--color-accent); color: var(--color-surface-calendar); }
button:hover { background: var(--accent-hover); }
button:active { background: var(--accent-pressed); }
button.delete-event, button.delete-profile { background: var(--color-error); }
button.delete-event:hover, button.delete-profile:hover { background: var(--error-hover); }
button.delete-event:active, button.delete-profile:active { background: var(--error-pressed); }
button.cancel, a.cancel, .event-actions a, section > a, .actions a, .actions button, .displays button {
  border-color: var(--color-text-secondary); background: var(--color-surface-calendar); color: var(--color-accent); }
button.cancel:hover, a.cancel:hover, .event-actions a:hover, section > a:hover, .actions a:hover, .actions button:hover, .displays button:hover { background: var(--fill-accent); }
button.cancel:active, a.cancel:active, .event-actions a:active, section > a:active, .actions a:active, .actions button:active, .displays button:active { background: var(--fill-accent-pressed); }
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
.event-actions { display: flex; flex-wrap: wrap; gap: var(--space-12); margin-top: var(--space-24); }
.sheet p.event-actions { margin-bottom: 0; }
.event-actions + .event-actions { margin-top: var(--space-16); }
.sheet p.actions, form.actions { margin: var(--space-32) 0 0; padding-top: var(--space-24); border-top: 1px solid var(--color-border); }
/* A link in a sentence is still pressed with a finger. */
.sheet p a:not(.cancel) { display: inline-flex; align-items: center; min-height: var(--touch); border-radius: var(--radius-compact); font-weight: 600; }
.sheet p:not(.event-actions, .actions) a:not(.cancel):hover { color: var(--accent-hover); text-decoration-thickness: 3px; }
.sheet p:not(.event-actions, .actions) a:not(.cancel):active { color: var(--accent-pressed); background: var(--fill-accent-pressed); }
.sheet p.event-actions a, .sheet p.actions a { min-height: var(--control); }

/* The pairing code is what its page is read for, from the wall, by someone typing it elsewhere. */
output { display: block; margin-bottom: var(--space-24); padding: var(--space-32) var(--space-24); border-radius: var(--radius-card);
  background: var(--fill-weekend); text-align: center; }
output code { font: 700 var(--type-display)/1 ui-monospace, "SF Mono", "Cascadia Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace;
  letter-spacing: 0.08em; font-variant-numeric: slashed-zero; }
/* A code, key or fingerprint has no spaces to wrap at: on a narrow window it wraps anywhere rather than run off the sheet. */
.sheet code { overflow-wrap: anywhere; }
/* A recovery key is read once, to be copied whole: it wraps anywhere rather than run off the sheet. */
output code.recovery-key { font-size: var(--type-body); letter-spacing: 0; overflow-wrap: anywhere; }
.archives { display: grid; gap: var(--space-12); margin: 0 0 var(--space-24); padding: 0; list-style: none; }
.archives li { display: grid; gap: var(--space-4); padding-top: var(--space-12); border-top: 1px solid var(--color-border); overflow-wrap: anywhere; }
.archive-name { font-weight: 600; }
.displays { margin: var(--space-24) 0 0; padding: 0; list-style: none; }
/* Each paired wall display: its name, its appearance with the control that saves it, and the control that revokes it. */
.displays li { display: grid; justify-items: start; gap: var(--space-16); padding: var(--space-16) 0; border-top: 1px solid var(--color-border); }
.displays .display-name { font-weight: 600; }
.displays form { display: block; }
.displays form.appearance { display: flex; flex-wrap: wrap; justify-self: stretch; align-items: end; gap: var(--space-16); }
.displays form.appearance > label { flex: 1 1 8em; }
.displays form.appearance > button { flex: none; max-width: 100%; margin-top: 0; }

/* A surface for widgets and popovers: frosted, thicker than glass, so that text on it reads whatever lies under it. */
.frosted { border: 1px solid var(--glass-edge); border-radius: var(--radius-card);
  background: var(--frosted); backdrop-filter: var(--frosted-backdrop); box-shadow: var(--shadow-low); }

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
/* The profile filter above the month: a toggle for each profile and for events with no profile, outlined while its
   events are shown and dashed on the page's own background while they are hidden, where its text also says hidden;
   Show everyone is filled, as the one way out of the filter. The words that say what is hidden open the calendar. */
.wall-calendar main:has(> .profile-filter) { grid-template-rows: auto auto 1fr; }
/* The bar takes a row of the frame, so a day's least height gives way enough that six weeks still fit it whole; the
   table still stretches its weeks to fill what is left. */
.wall-calendar main:has(> .profile-filter) td { height: 120px; }
form.profile-filter { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-12); }
.profile-filter > button { margin-top: 0; padding: 0 var(--space-24); }
.profile-filter > button[aria-pressed] { border-color: var(--color-text-secondary); background: var(--color-surface-calendar); color: var(--color-text-primary); }
.profile-filter > button[aria-pressed]:hover { background: var(--fill-accent); }
.profile-filter > button[aria-pressed]:active { background: var(--fill-accent-pressed); }
.profile-filter > button[aria-pressed="false"] { border-style: dashed; background: var(--color-background); }
.profile-filter-hidden { margin-left: var(--space-8); color: var(--color-text-secondary); font-size: var(--type-secondary); }
.profile-filter-status { padding: var(--space-12) var(--space-24); border-bottom: 1px solid var(--color-border);
  color: var(--color-text-secondary); font-size: var(--type-label); font-weight: 600; }
fieldset.profile-choices { grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
.profiles { margin: 0 0 var(--space-24); padding: 0; list-style: none; }
.profiles li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-8) var(--space-16);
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
fieldset.palette { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
label.palette-option { display: flex; align-items: center; gap: var(--space-12); min-height: var(--touch); font-size: var(--type-body); font-weight: 400; cursor: pointer; }
.palette-option input { flex: none; width: 24px; height: 24px; min-height: 0; margin: 0; padding: 0; accent-color: var(--color-accent); cursor: pointer; }

/* Reduced effects: every surface opaque, nothing blurred and nothing moving. These are the same declarations for a
   browser that asks for reduced motion or reduced transparency as for reduced-effects mode. */
@media (prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce) {
  :root { ${reducedEffectsDeclarations()} }
}
${reducedEffectsRoot} { ${reducedEffectsDeclarations()} }

/* Forced colours draw no fills and no shadows: what a fill or a bar told apart keeps a boundary, and so does every
   control that a fill, an underline or its entry alone set apart. */
@media (forced-colors: active) {
  .events > li, .error, .sheet p[role="status"]:not(.help), .receipt, .connection${connectionMessage}, .unmatched > li, ${reviewed}, output,
  td:has(> .day-number[aria-current]) { border: 1px solid; }
  .sheet p:not(.event-actions, .actions) a:not(.cancel), .events > li > strong > a, .events summary { border: 1px solid; }
  .profile-label::before, .profile-swatch { border: 1px solid; }
  .events .profile-label { border: 1px solid; }
}

/* A hidden element stays hidden whatever lays it out. The two noscript blocks, which reveal a page without scripts, outrank this. */
[hidden] { display: none !important; }
`;

/** The validator the stylesheet is served with, and what a policy that allows the same text inline names. */
export const stylesheetHash = createHash("sha256").update(stylesheet).digest("base64");
