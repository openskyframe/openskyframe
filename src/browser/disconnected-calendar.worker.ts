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
   * disconnected calendar page.
   */
  onePressPaths: string[];
  /**
   * The paths a form that holds a draft is posted to by the browser. Such a post is sent once too. When it gets no
   * answer, the browser stays on the page that sent it, which has the draft. A form posted anywhere else is left to
   * the browser.
   */
  draftPaths: string[];
  /** What the wall display's pages are then sent. It says nothing of what was posted. */
  unansweredPost: string;
  /** How an address asks for the disconnected calendar page itself. Answered at once, without asking the server. */
  disconnectedCalendar: { path: string; parameter: string; value: string };
  /** The whole disconnected calendar page. It needs nothing from the server. */
  page: string;
  pageHeaders: Record<string, string>;
  /** How long the server may send nothing, before it answers a navigation or within its answer, in milliseconds. */
  networkTimeout: number;
  /** The paths whose posts can carry a password or a wall PIN, which the server may take its time to check. */
  passwordPaths: string[];
  /** How long the server has to begin its answer to such a post, in milliseconds. */
  passwordTimeout: number;
};

export function deliverDisconnectedCalendar(worker: ServiceWorkerGlobalScope, delivery: DisconnectedCalendarDelivery) {
  const wallDisplayPaths = new Set(delivery.wallDisplayPaths);
  const onePressPaths = new Set(delivery.onePressPaths);
  const draftPaths = new Set(delivery.draftPaths);
  const passwordPaths = new Set(delivery.passwordPaths);

  /** How long the server has to begin its answer. */
  function answerLimit({ method, url }: Request) {
    return method === "POST" && passwordPaths.has(new URL(url).pathname) ? delivery.passwordTimeout : delivery.networkTimeout;
  }

  function disconnectedResponse() {
    return new Response(delivery.page, { headers: delivery.pageHeaders });
  }

  /**
   * Has the browser stay on the page it is on, as it does on a reply with no content, and tells the pages that a post
   * got no answer: that page hears nothing of it from the browser. Nothing waits for the telling, least of all the
   * worker's own end: Firefox can leave what a worker asks of its clients waiting for good (#538).
   */
  function stayOnPage() {
    void worker.clients.matchAll({ type: "window", includeUncontrolled: true }).then((pages) => {
      for (const page of pages) page.postMessage(delivery.unansweredPost);
    }).catch(() => undefined);
    return new Response(null, { status: 204 });
  }

  /**
   * The server's reply once all of it is there. The browser leaves the page before it on screen until then: given the
   * reply as it arrives, it would draw the frame while the calendar, which the page's script at its end shows, is still
   * hidden. Rejects when the server cannot be reached, or has sent nothing for `networkTimeout` within its reply, or
   * for `answerLimit` before it: a page that keeps arriving over a slow network is waited for, however long all of it takes.
   */
  async function wholeReply(request: Request) {
    const silence = new AbortController();
    let limit: number | undefined;
    const heard = (mayBeSilentFor = delivery.networkTimeout) => {
      clearTimeout(limit);
      limit = setTimeout(() => silence.abort(), mayBeSilentFor);
    };
    try {
      heard(answerLimit(request));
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

  /**
   * The server's reply to a form with a draft, passed on as it arrives, as the browser itself would show it: a page that
   * answers such a form is made to be shown before the end of it has come. Rejects when the server cannot be reached, or
   * has not begun to answer within `answerLimit`.
   */
  async function begunReply(request: Request) {
    const silence = new AbortController();
    const limit = setTimeout(() => silence.abort(), answerLimit(request));
    try {
      return await fetch(request, { signal: silence.signal });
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
    if (request.mode !== "navigate" || url.origin !== worker.location.origin) return;
    const { path, parameter, value } = delivery.disconnectedCalendar;
    // Going back to a page that answered a form, which the browser asks for from what it kept: "only-if-cached" when the
    // answer had come to it directly, and "force-cache" when it had come through this worker. Passed on, the latter would
    // send the form again. The disconnected calendar page leads on to the calendar instead.
    if (request.method === "POST" && ["only-if-cached", "force-cache"].includes(request.cache) && (draftPaths.has(url.pathname) || onePressPaths.has(url.pathname))) {
      event.respondWith(Promise.resolve(disconnectedResponse()));
      return;
    }
    if (request.method === "POST" && draftPaths.has(url.pathname)) {
      event.respondWith(begunReply(request).catch(stayOnPage));
      return;
    }
    const paths = request.method === "GET" ? wallDisplayPaths : request.method === "POST" ? onePressPaths : undefined;
    if (!paths?.has(url.pathname)) return;
    if (url.pathname === path && url.searchParams.get(parameter) === value) {
      event.respondWith(Promise.resolve(disconnectedResponse()));
    } else {
      event.respondWith(wholeReply(request).catch(disconnectedResponse));
    }
  });
}
