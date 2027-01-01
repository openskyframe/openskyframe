// The text of the wall display's service worker: the worker, and inside it the whole disconnected calendar page
// that it delivers when the server cannot be reached.
import { createHash } from "node:crypto";
import { linkBrowserScript } from "./browser-script.ts";
import { kioskLinkOrigin } from "./browser/kiosk-link.ts";
import { disconnectedCalendarMark, unansweredPostMessage, wallCalendarPath, wallListDeletePath } from "./browser/wall-addresses.ts";
import { passwordAnswerTimeout, serverAnswerTimeout } from "./browser/wall-connection-timing.ts";
import { stylesheet, stylesheetHash } from "./stylesheet.ts";

// The disconnected calendar page runs on the connection module and the idle module, as the live wall pages do. Its script
// is these, the built-in screensaver and their browser adapters, whole and inline, because the page has to work with the server unreachable.
const disconnectedCalendarScript = linkBrowserScript("disconnected-page.ts") + "\nstartDisconnectedPage(globalThis);\n";

// The service worker is browser source (ADR-0013). The server hands it the page to deliver and the browser hands it `self`.
const snapshotWorkerSource = linkBrowserScript("disconnected-calendar.worker.ts");

/**
 * The service worker's text. A navigation to one of `wallDisplayPaths`, and a form a page posts to one of
 * `onePressPaths`, is answered with the disconnected calendar page when the server cannot be reached, or took the
 * request and its answer never arrived. After such a form posted to one of `draftPaths` the browser stays on the page
 * that holds the draft.
 */
export function wallSnapshotWorker(
  renderDisconnectedPage: (script: string, styles: string) => string, wallDisplayPaths: string[], onePressPaths: string[] = [],
  draftPaths: readonly string[] = [],
) {
  const disconnectedPage = renderDisconnectedPage(disconnectedCalendarScript, stylesheet);
  const scriptHash = createHash("sha256").update(disconnectedCalendarScript).digest("base64");
  const disconnectedPageHeaders = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${scriptHash}'; connect-src 'self' ${kioskLinkOrigin}; style-src 'sha256-${stylesheetHash}'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
  };
  const delivery = {
    wallDisplayPaths,
    onePressPaths,
    draftPaths,
    unansweredPost: unansweredPostMessage,
    disconnectedCalendar: { path: wallCalendarPath, ...disconnectedCalendarMark },
    page: disconnectedPage,
    pageHeaders: disconnectedPageHeaders,
    networkTimeout: serverAnswerTimeout,
    passwordPaths: [...draftPaths, wallListDeletePath],
    passwordTimeout: passwordAnswerTimeout,
  };
  return `${snapshotWorkerSource}\ndeliverDisconnectedCalendar(self, ${JSON.stringify(delivery)});\n`;
}
