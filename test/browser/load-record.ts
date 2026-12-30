// Why a page did not load in time, for a test's log: a `goto` that runs out of time says by itself only which address it
// went to, not whether the server ever had the request (seen once, for the layout editor, in CI). CI's logs are public,
// so a request is told by its method and path alone: no query, header, cookie or body.
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";
import { errors, type BrowserContext, type Page, type Request } from "playwright-core";

/** How long a page that did not load is given to tell of its service workers, each time it is asked, in ms. */
const workerAnswerTimeout = 2_000;

const pathOf = (address: string, origin: string) => {
  const url = new URL(address, origin);
  return url.origin === new URL(origin).origin ? url.pathname : `${url.pathname} at another origin`;
};

/** Notes the requests of a load as they come, to the servers of this process and from `page`, until `stop`. */
function recordLoad(page: Page, address: string) {
  const began = performance.now();
  const at = () => `at ${Math.round(performance.now() - began)} ms`;
  const served: { asked: string; response: ServerResponse; answered?: string }[] = [];
  const asked = new Map<Request, { asked: string; ended: string }>();

  // Node's own channel for each request that an HTTP or HTTPS server of the process begins to answer.
  const reached = (message: unknown) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
    const entry: (typeof served)[number] = { asked: `${request.method} ${pathOf(request.url ?? "/", address)} ${at()}`, response };
    served.push(entry);
    response.once("finish", () => { entry.answered = at(); });
  };
  const started = (request: Request) => { asked.set(request, { asked: `${request.method()} ${pathOf(request.url(), address)} ${at()}`, ended: "not finished" }); };
  const ended = (how: (request: Request) => string) => (request: Request) => {
    const entry = asked.get(request);
    if (entry) entry.ended = `${how(request)} ${at()}`;
  };
  const finished = ended(() => "finished");
  const failed = ended((request) => `failed with ${request.failure()?.errorText}`);

  subscribe("http.server.request.start", reached);
  page.on("request", started).on("requestfinished", finished).on("requestfailed", failed);

  const outcome = ({ response, answered }: (typeof served)[number]) => {
    if (answered) return `answered ${response.statusCode} ${answered}`;
    if (response.destroyed) return "its connection closed before it was answered";
    return response.headersSent ? `answer ${response.statusCode} begun and not ended` : "not answered";
  };
  const list = (lines: string[]) => lines.length ? lines.map((line) => `\n    ${line}`).join("") : " nothing";
  return {
    stop() {
      unsubscribe("http.server.request.start", reached);
      page.off("request", started).off("requestfinished", finished).off("requestfailed", failed);
    },
    told: () => `While the page was loading, in ms since its navigation began:
  The server had:${list(served.map((entry) => `${entry.asked}, ${outcome(entry)}`))}
  The browser asked for:${list([...asked.values()].map((entry) => `${entry.asked}, ${entry.ended}`))}`,
  };
}

/**
 * The service workers of the page now showing, which is the one before when the new one never came: the one in charge of
 * it, and each worker of the registration for its scope, which Firefox asks about a load whether or not the page showing
 * has one in charge. Never waits longer than `workerAnswerTimeout`.
 */
async function workersOf(page: Page) {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string>((resolve) => { timer = setTimeout(resolve, workerAnswerTimeout, "the page did not answer"); });
  const told = page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return "the page has no service workers";
    const described = (worker?: ServiceWorker | null) => worker ? `${new URL(worker.scriptURL).pathname} ${worker.state}` : "none";
    const { controller } = navigator.serviceWorker;
    const registration = await navigator.serviceWorker.getRegistration();
    const registered = registration
      ? `registered for ${new URL(registration.scope).pathname}: installing ${described(registration.installing)}, waiting ${described(registration.waiting)}, active ${described(registration.active)}`
      : "none registered";
    return `in charge ${described(controller)}; ${registered}`;
  }).catch(() => "the page could not tell");
  try {
    return await Promise.race([told, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The service workers as the load ran out of time and a second later, by which a worker that is only slow has moved on. */
async function workersTold(page: Page) {
  const shown = new URL(page.url()).pathname;
  const first = await workersOf(page);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  return `Service workers of the page showing, ${shown}:\n    at the time-out: ${first}\n    a second later: ${await workersOf(page)}`;
}

/**
 * Has every `goto` of the browser's pages, open now or later, that runs out of time say which requests reached the
 * server, what the browser saw of its own, and the state of its service workers. A load that ends any other way is as it
 * was, and none is given longer or tried again.
 */
export function explainLoadTimeouts(context: BrowserContext) {
  const explain = (page: Page) => {
    const goto = page.goto.bind(page);
    page.goto = async (address, options) => {
      if (!URL.canParse(address) || new URL(address).origin === "null") return goto(address, options);
      const load = recordLoad(page, address);
      try {
        return await goto(address, options);
      } catch (error) {
        if (error instanceof errors.TimeoutError) {
          const plain = error.message;
          const told = load.told();
          error.message = `${plain.trimEnd()}\n${told}\n  ${await workersTold(page)}\n`;
          error.stack = error.stack?.replace(plain, () => error.message);
        }
        throw error;
      } finally {
        load.stop();
      }
    };
  };
  context.pages().forEach(explain);
  context.on("page", explain);
}
