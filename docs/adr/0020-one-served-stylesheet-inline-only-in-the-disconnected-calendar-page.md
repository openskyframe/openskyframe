# Styles are one stylesheet served by the server, and inline only in the disconnected calendar page

Every page the server sends, for the **Wall display** and for the **Administrator**, is drawn by one stylesheet. The server assembles it once at start (`src/stylesheet.ts`), opening with the one declaration of the design tokens (`src/design-tokens.ts`), and serves it at one fixed address, `/styles.css`, outside the wall display's addresses and without sign-in or pairing, since it holds no household data. It is served with a validator (`ETag`) and `Cache-Control: no-cache`, so the browser revalidates it on each use: a new server version is seen at once, a matching conditional request is answered as not modified, and the address never changes. The address carries no content hash.

Every page links that stylesheet from the one page shell (`src/page-shell.ts`) and carries no style of its own. No element has a style attribute, and the only style blocks in page markup are the two `noscript` blocks that reveal a page without scripts. Each page's Content Security Policy allows styles from the server and those two blocks by hash, and does not allow inline styles.

The disconnected calendar page is the one exception. It exists only as text inside the service worker, it is shown when the server cannot be reached, and the service worker keeps no cache (ADR-0013), so it cannot fetch the stylesheet. The stylesheet text is placed whole inside that page when the service worker's text is built, exactly as its script is, and its policy allows that one style block by its hash. The service worker still intercepts navigations only, so a live page's request for the stylesheet goes to the server.

The comparison of recorded wall pages and snapshot replies (`test/recorded/`) reads neither inline script text nor inline style text. A styling change therefore touches the stylesheet and no recorded page, including the recorded disconnected calendar page; a markup change is recorded again with one command, `npm run record`.

This was built in pull request #75 and is recorded here by spec #80 (#119).

## Context

Before #75 each page carried its own styles inline and its policy allowed inline styles. Every change of colour or spacing rewrote every recorded wall page, so a reviewer could not tell a styling change from a change of markup, and the policy was weaker than it needed to be. Seven components (calendar views, layout and widgets, household profiles, chores, lists, meals, Home Assistant) are about to add pages on the same base, so the arrangement is hard to reverse once they do. Beside ADR-0013's "one inline script per page", an inline stylesheet in one page and a linked one everywhere else looks inconsistent without the reasoning below.

## Considered options

- **Styles inline in each page.** What the pages did before #75. It needs no extra request and no route, but every recorded page changes with every styling change, each page repeats the whole stylesheet, and every page's policy must allow inline styles or carry a hash that changes with each edit. Not chosen: it defeats the review of recorded pages and weakens every page's policy to serve the one page that needs it.
- **An address carrying a content hash** (such as `/styles.<hash>.css`, kept by the browser without checking). It saves the revalidation request. But each page's markup would name the hash, so every recorded page would change with every styling change again, which is the cost this arrangement removes. The server is on the household's own network, where a conditional request answered as not modified is cheap. Not chosen.
- **A service worker cache for the disconnected calendar page**, so that it could link the stylesheet like every other page. The service worker deliberately keeps no cache and intercepts navigations only (ADR-0013). A cache would need its own versioning and clean-up, could serve a stylesheet older than the page, and would make the worker responsible for subresources it now never touches. Not chosen: carrying the text inline by hash, as its script already is, adds nothing the worker does not already do.

## Consequences

- A new page links the stylesheet through the page shell and adds no style of its own; a new look is a rule in `src/stylesheet.ts`. A colour it draws is made from the colour roles in `src/design-tokens.ts` and declared as a pairing there, which the fast contrast test computes.
- A rule moves, or lets the page show through, only by the motion token and the material tokens (`--glass`, `--glass-backdrop`, `--frosted`, `--frosted-backdrop`). The opaque, still rendering is one declaration of those tokens (`reducedEffectsDeclarations` in `src/design-tokens.ts`), which the browser's reduced-motion and reduced-transparency preferences and reduced-effects mode (`data-effects="reduced"` on the root element, the selector `reducedEffectsRoot` of `src/stylesheet.ts`) all select, so a new rule that moves or is translucent is covered by all three at once.
- A styling change leaves every recorded page unchanged. The disconnected calendar page carries the new text, and its policy the new hash, on the next service worker update, both built from the same stylesheet.
- A browser makes one more request per page load, answered as not modified when nothing changed.
- A page drawn by an older server's stylesheet and a newer one's markup cannot persist: the stylesheet is revalidated on each use, and the disconnected calendar page carries both from the same server version.
