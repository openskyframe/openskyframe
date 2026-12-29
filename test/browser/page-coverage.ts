// Whether the accessibility checks open every page the application serves (#255). The pages are found from the
// application itself, by following every link and form of every page it answers, as each browser of a household
// meets them; each is then looked for in the list of pages a check opens and, failing that, in the check's
// exceptions, each with its written reason.
import assert from "node:assert/strict";
import type { BrowserContext } from "playwright-core";

/**
 * A page the application serves, named by its address's path. A page's states (an error, a dialog open, another
 * month) share its path; the walk opens those as entries of their own, and this check asks only that each path is
 * opened at all.
 */
export type PageAddress = `/${string}`;

/** What one browser of the household receives when it asks for an address, after any redirect. */
export type Answer = { url: string; contentType: string; body: string };

/** A browser of the household as the crawl uses it: one that holds its own cookies, as a wall display or the administrator's does. */
export type Visitor = { name: string; get(address: string): Promise<Answer> };

/** A page a check does not open, and why it need not. */
export type Exception = { address: PageAddress; reason: string };

/**
 * A browser context of the Firefox suite as a visitor: its requests carry its cookies, as its pages' do. They are
 * made outside Firefox, which alone trusts the test certificate authority, so the certificate is not checked; the
 * address is the test's own server.
 */
export function browserVisitor(name: string, context: BrowserContext, origin: string): Visitor {
  return {
    name,
    async get(address) {
      const answer = await context.request.get(new URL(address, origin).href, { ignoreHTTPSErrors: true });
      return { url: answer.url(), contentType: answer.headers()["content-type"] ?? "", body: await answer.text() };
    },
  };
}

const entities: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", "#39": "'" };
const unescape = (value: string) => value.replace(/&(amp|quot|apos|lt|gt|#39);/g, (_, name: string) => entities[name]);
const attribute = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));

/** The same-origin links of a page, and the addresses its forms send to with the method each sends with. */
function destinations(body: string, base: string) {
  const found: { url: URL; method: "get" | "post" }[] = [];
  const add = (address: string | undefined, method: "get" | "post") => {
    if (address === undefined) return;
    const url = new URL(unescape(address), base);
    if (url.origin === new URL(base).origin) found.push({ url, method });
  };
  for (const [tag] of body.matchAll(/<a\s[^>]*>/gi)) {
    const href = attribute(tag, "href");
    if (href) add(href[1] ?? href[2], "get");
  }
  for (const [tag] of body.matchAll(/<form(\s[^>]*)?>/gi)) {
    const action = attribute(tag, "action");
    const method = attribute(tag, "method");
    add(action ? action[1] ?? action[2] : "", (method?.[1] ?? method?.[2] ?? "get").toLowerCase() === "post" ? "post" : "get");
  }
  return found;
}

/**
 * Every page the application serves to `visitors`, each from the addresses it starts at: every address a page links
 * to that is answered with a page, every page an answer redirects to, and every address a form posts to, which is
 * answered with a page of its own whenever it is not redirected (the recovery key, a form returned with its error).
 * An address is asked for once for each set of query parameters it is linked with, so that the months before and
 * after a month are not followed for ever. Each page is mapped to where it was found.
 */
export async function servedPages(visitors: { visitor: Visitor; startAt: string[] }[]) {
  const pages = new Map<PageAddress, string>();
  for (const { visitor, startAt } of visitors) {
    const asked = new Set<string>();
    const queue = startAt.map((address) => ({ address, from: `${visitor.name}, starting at ${address}` }));
    while (queue.length) {
      const { address, from } = queue.shift()!;
      const answer = await visitor.get(address);
      if (!/^text\/html\b/.test(answer.contentType)) continue;
      const here = new URL(answer.url);
      if (!pages.has(here.pathname as PageAddress)) pages.set(here.pathname as PageAddress, from);
      for (const { url, method } of destinations(answer.body, answer.url)) {
        if (method === "post") {
          if (!pages.has(url.pathname as PageAddress)) pages.set(url.pathname as PageAddress, `${visitor.name}, a form posting from ${here.pathname}`);
          continue;
        }
        const key = url.pathname + "?" + [...new Set(url.searchParams.keys())].sort().join("&");
        if (asked.has(key)) continue;
        asked.add(key);
        queue.push({ address: url.pathname + url.search, from: `${visitor.name}, linked from ${here.pathname}` });
      }
    }
  }
  return pages;
}

/**
 * The pages served that a check neither opens nor excepts, each named with where it was found; and the exceptions
 * that name a page the check opens anyway or one that is not served, which are no longer needed.
 */
export function uncoveredPages(served: Map<PageAddress, string>, opened: Iterable<PageAddress>, exceptions: readonly Exception[]) {
  const covered = new Set<string>(opened);
  const excepted = new Set<string>(exceptions.map(({ address }) => address));
  return {
    missing: [...served].filter(([address]) => !covered.has(address) && !excepted.has(address)).map(([address, from]) => `${address} (${from})`).sort(),
    unneeded: exceptions.filter(({ address }) => covered.has(address) || !served.has(address)).map(({ address }) => address),
  };
}

/** Fails naming each page served that `check` neither opens nor excepts, and each exception no longer needed. */
export function assertEveryPageIsOpened(check: string, served: Map<PageAddress, string>, opened: Iterable<PageAddress>, exceptions: readonly Exception[]) {
  assert.deepEqual(exceptions.filter(({ reason }) => !reason.trim()), [], `Expected each exception of ${check} to give its reason`);
  const { missing, unneeded } = uncoveredPages(served, opened, exceptions);
  assert.deepEqual(missing, [], `Expected ${check} to open every page the application serves, or to give its reason not to`);
  assert.deepEqual(unneeded, [], `Expected each exception of ${check} to name a page served that it does not open`);
}
