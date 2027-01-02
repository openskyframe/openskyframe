// The one shell every page is sent in: the wall display's pages and the administrator's.
import { createHash } from "node:crypto";
import type { Appearance } from "./browser/appearance.ts";
import type { IdleSettings } from "./browser/idle-settings.ts";
import { idleSettingsAttributes } from "./browser/stated-idle-settings.ts";
import { wallHooks } from "./browser/wall-markup.ts";
import { stylesheetPath } from "./stylesheet.ts";

/** Text made safe to write into markup, as an element's content or an attribute's value. */
export function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/**
 * The two style blocks a page may carry itself, each inside a noscript element: they reveal what a page serves
 * hidden for its script to reveal, which are the month view and a form that changes an event. Every page's
 * policy allows exactly these two by hash, and each outranks the stylesheet's rule that a hidden element stays hidden.
 */
export const revealWithoutScripts = {
  page: "main[hidden]{display:grid!important}",
  form: `form[${wallHooks.eventMutation}][hidden]{display:grid!important}`,
} as const;

export function revealedWithoutScripts(what: keyof typeof revealWithoutScripts) {
  return `<noscript><style>${revealWithoutScripts[what]}</style></noscript>`;
}

/** What a page's policy says about styles: the server's own stylesheet, and the two noscript blocks by hash. */
export const pageStyleSources = ["'self'", ...Object.values(revealWithoutScripts).map((style) =>
  `'sha256-${createHash("sha256").update(style).digest("base64")}'`)].join(" ");

/**
 * A script that does nothing, for the head of a page that serves its calendar or its form hidden for its script to show,
 * and of an event's details. No script runs before the stylesheets above it have arrived, and what comes after a script
 * waits for it. Without this one the body is there first, and as the stylesheet arrives Firefox can paint it before the
 * script at its end has run: the frame without its calendar, or the panel with its heading alone. With it there is no
 * body to paint until then, and the page before stays on screen.
 */
export const stylesheetFirst = "0;";

/** The root element of every page, as it opens. */
const rootElement = '<html lang="en">';

/**
 * A page as it is sent to a paired wall display: its root element states the display's appearance, the default
 * among them, and the stylesheet draws the page by it. It says too when the display's screensaver is a plugin. A page sent to any other browser states none, and follows that
 * browser's preferences.
 */
export function statingAppearance(page: string, { theme, effects }: Appearance, screensaverPlugin = false) {
  if (!page.includes(rootElement)) throw new Error("A page states an appearance only on the root element the page shell writes.");
  return page.replace(rootElement, `<html lang="en" ${wallHooks.appearanceTheme}="${theme}" ${wallHooks.appearanceEffects}="${effects}"${screensaverPlugin ? ` ${wallHooks.screensaverPlugin}` : ""}>`);
}

/**
 * Has a page that states a display's appearance state its idle settings beside that, the default ones among them, and
 * with night hours the server's clock, which they follow.
 */
export function statingIdleSettings(page: string, settings: IdleSettings, now: number) {
  const stated = [...idleSettingsAttributes(settings), [wallHooks.servedAt, settings.nightHours && String(now)]] as const;
  const attributes = stated.map(([hook, value]) => value === undefined ? "" : ` ${hook}="${escapeHtml(value)}"`).join("");
  return page.replace(/<html lang="en"[^>]*(?=>)/, (root) => root + attributes);
}

/**
 * A page. `layout` is the calendar that fills the frame, the sheet in the middle of it, or an event panel over the
 * calendar (event-panel.ts). `styles` is given only for
 * the disconnected calendar page, which carries the stylesheet's text because it cannot ask the server for it.
 */
export function pageDocument(
  { title, layout, head = "", body, styles }: { title: string; layout: "wall-calendar" | "sheet" | "over-calendar"; head?: string; body: string; styles?: string },
) {
  return `<!doctype html>
${rootElement}
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · OpenSkyframe</title>
  ${styles === undefined ? `<link rel="stylesheet" href="${stylesheetPath}">` : `<style>${styles}</style>`}
  ${head}
</head>
<body class="${layout}">${body}</body>
</html>`;
}
