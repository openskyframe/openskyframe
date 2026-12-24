// The service worker of a wall display. Its one job: when the wall display opens one of its pages and the server
// cannot be reached, answer with the disconnected calendar page.
// Browser source (ADR-0013), with one difference from the modules beside it: it runs in a service worker, so it is
// checked against the service worker types by tsconfig.worker.json and Node code does not import it.

export type DisconnectedCalendarDelivery = {
  /** The paths of the wall display's pages. A navigation anywhere else is left to the browser. */
  wallDisplayPaths: string[];
  /**
   * The paths a one-press control of a wall page posts its form to. Such a post is not queued and not sent again:
   * when the server cannot be reached the wall display lands on the disconnected calendar page. A form posted
   * anywhere else is left to the browser.
   */
  onePressPaths: string[];
  /** How an address asks for the disconnected calendar page itself. Answered at once, without asking the server. */
  disconnectedCalendar: { path: string; parameter: string; value: string };
  /** The whole disconnected calendar page. It needs nothing from the server. */
  page: string;
  pageHeaders: Record<string, string>;
  /** How long the server has to answer a navigation, in milliseconds. */
  networkTimeout: number;
};

export function deliverDisconnectedCalendar(worker: ServiceWorkerGlobalScope, delivery: DisconnectedCalendarDelivery) {
  const wallDisplayPaths = new Set(delivery.wallDisplayPaths);
  const onePressPaths = new Set(delivery.onePressPaths);

  function disconnectedResponse() {
    return new Response(delivery.page, { headers: delivery.pageHeaders });
  }

  // Take over at once, without waiting for open pages to close.
  worker.addEventListener("install", (event) => event.waitUntil(worker.skipWaiting()));
  worker.addEventListener("activate", (event) => event.waitUntil(worker.clients.claim()));

  worker.addEventListener("fetch", (event) => {
    const request = event.request;
    const url = new URL(request.url);
    const paths = request.method === "GET" ? wallDisplayPaths : request.method === "POST" ? onePressPaths : undefined;
    if (request.mode !== "navigate" || url.origin !== worker.location.origin || !paths?.has(url.pathname)) return;
    const { path, parameter, value } = delivery.disconnectedCalendar;
    if (url.pathname === path && url.searchParams.get(parameter) === value) {
      event.respondWith(Promise.resolve(disconnectedResponse()));
    } else {
      event.respondWith(fetch(request, { signal: AbortSignal.timeout(delivery.networkTimeout) }).catch(disconnectedResponse));
    }
  });
}
