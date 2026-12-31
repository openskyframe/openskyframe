// The service worker of a wall display. Its one job: when the wall display opens one of its pages and the server
// cannot be reached, answer with the disconnected calendar page.
// Browser source (ADR-0013), with one difference from the modules beside it: it runs in a service worker, so it is
// checked against the service worker types by tsconfig.worker.json and Node code does not import it.

export type DisconnectedCalendarDelivery = {
  /** The paths of the wall display's pages. A navigation anywhere else is left to the browser. */
  wallDisplayPaths: string[];
  /**
   * The paths a one-press control of a wall page posts its form to. Such a post is not queued and not sent again:
   * when the server cannot be reached, or took the post and its answer never arrived, the wall display lands on the
   * disconnected calendar page. A form posted anywhere else is left to the browser.
   */
  onePressPaths: string[];
  /** How an address asks for the disconnected calendar page itself. Answered at once, without asking the server. */
  disconnectedCalendar: { path: string; parameter: string; value: string };
  /** The whole disconnected calendar page. It needs nothing from the server. */
  page: string;
  pageHeaders: Record<string, string>;
  /** How long the server may send nothing, before it answers a navigation or within its answer, in milliseconds. */
  networkTimeout: number;
};

export function deliverDisconnectedCalendar(worker: ServiceWorkerGlobalScope, delivery: DisconnectedCalendarDelivery) {
  const wallDisplayPaths = new Set(delivery.wallDisplayPaths);
  const onePressPaths = new Set(delivery.onePressPaths);

  function disconnectedResponse() {
    return new Response(delivery.page, { headers: delivery.pageHeaders });
  }

  /**
   * The server's reply once all of it is there. The browser leaves the page before it on screen until then: given the
   * reply as it arrives, it would draw the frame while the calendar, which the page's script at its end shows, is still
   * hidden. Rejects when the server cannot be reached, or has sent nothing for `networkTimeout`, before its reply or
   * within it: a page that keeps arriving over a slow network is waited for, however long all of it takes.
   */
  async function wholeReply(request: Request) {
    const silence = new AbortController();
    let limit: number | undefined;
    const heard = () => {
      clearTimeout(limit);
      limit = setTimeout(() => silence.abort(), delivery.networkTimeout);
    };
    try {
      heard();
      const reply = await fetch(request, { signal: silence.signal });
      // Handed over as they are: a redirect the browser is to follow itself, which has no body, and what may have none.
      if (reply.body === null || [204, 205, 304].includes(reply.status)) return reply;
      const reader = reply.body.getReader();
      const parts: Uint8Array<ArrayBuffer>[] = [];
      for (;;) {
        heard();
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
      }
      const { status, statusText, headers } = reply;
      return new Response(new Blob(parts), { status, statusText, headers });
    } finally {
      clearTimeout(limit);
    }
  }

  // A changed worker takes over at once, without waiting for open pages to close. On activation it claims none of
  // them: it answers page loads alone, which come to it by its scope, claimed or not, and Firefox can leave
  // `clients.claim()` waiting for good. An activation that waits for it holds back every page of the server for about
  // a minute, and then fails it (#538).
  worker.addEventListener("install", (event) => event.waitUntil(worker.skipWaiting()));

  worker.addEventListener("fetch", (event) => {
    const request = event.request;
    const url = new URL(request.url);
    const paths = request.method === "GET" ? wallDisplayPaths : request.method === "POST" ? onePressPaths : undefined;
    if (request.mode !== "navigate" || url.origin !== worker.location.origin || !paths?.has(url.pathname)) return;
    const { path, parameter, value } = delivery.disconnectedCalendar;
    if (url.pathname === path && url.searchParams.get(parameter) === value) {
      event.respondWith(Promise.resolve(disconnectedResponse()));
    } else {
      event.respondWith(wholeReply(request).catch(disconnectedResponse));
    }
  });
}
