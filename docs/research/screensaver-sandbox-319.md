# Running untrusted screensaver code on the wall page (#319)

Research for [Wayfinder: Screensaver on the wall display](https://github.com/openskyframe/openskyframe/issues/318). The question: how the wall page can run a community screensaver plugin that is read-only, draw-only, has no network and sees no household data beyond what is on screen; and what that costs on the reference NUC at 1920 × 1080. The target browser is Firefox ESR 153.

Checked on 2026-12-12. Browser support comes from MDN's browser-compat-data (BCD) as of that day, and Firefox defaults come from the `main` branch of the Firefox source. The ESR 153 build on the device must confirm both, and the checks are listed at the end.

## The answer in brief

- **Use both: a sandboxed iframe that runs only a small trusted shim, and a dedicated worker inside it that runs the plugin and draws to an OffscreenCanvas.** Each one closes a gap the other leaves open:
  - **The sandboxed frame gives an opaque origin.** A worker started by the wall page directly would share the wall's origin, with its storage and its same-origin requests.
  - **The worker keeps the plugin off the main thread.** Firefox puts a sandboxed frame from the wall's own site into the wall's content process, so plugin code in the frame itself could hold up the waking touch. A worker also has no DOM, no `RTCPeerConnection` and no navigation, and the frame can end it with `terminate()` at any time.
- **Serve the frame from its own URL with its own strict policy.** Use `src`, not `srcdoc`, blob or data. A `srcdoc`, blob or data document copies the wall page's policy, which allows `connect-src 'self'`, and Firefox does not support the iframe `csp` attribute.
  - The frame's header: `default-src 'none'; script-src 'sha256-<shim>'; worker-src blob:; sandbox allow-scripts; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`.
  - The plugin worker is a blob worker, so it inherits that policy. Its only way out is `postMessage` to the shim.
- **Hand in structured data, not pixels or DOM.** Give the plugin a small JSON picture of what is on screen: the month, the day cells and their visible event titles and times, colours and today. A web page cannot take a screenshot of itself. `drawWindow` is chrome-only, and `getDisplayMedia` always prompts the user. DOM nodes cannot be posted, and a serialized copy of the DOM leaks links and event addresses. If a plugin needs a bitmap to scramble, the trusted shim can paint the calendar from the same data into an `ImageBitmap` and transfer it. That leaks nothing beyond the data.
- **No network:** `default-src 'none'` in the frame's header (inherited by the blob worker) covers fetch, XHR, WebSocket, EventSource, `importScripts`, module imports, `FontFace` URLs and nested workers. CSP cannot block WebRTC in Firefox: the `webrtc` directive is unimplemented ([bug 1783489](https://bugzilla.mozilla.org/show_bug.cgi?id=1783489)). Plugin code in a worker cannot reach `RTCPeerConnection`, and the kiosk's `policies.json` can also lock `media.peerconnection.enabled` to false.
- **Cost:** no extra process. One 1920 × 1080 RGBA buffer is 7.9 MiB, and a plugin uses a few. CPU is whatever the plugin spends, so the slot needs a frame budget and a watchdog. No primary source gives Firefox figures for this hardware: the numbers must be measured on the NUC (list at the end).

## The wall page's policy today

Read from the code on `main` (`src/administration.ts`, `wallHtml`, and `src/page-shell.ts`):

```
default-src 'none'; style-src 'self' 'sha256-…'; form-action 'self'; frame-ancestors 'none'; base-uri 'none';
script-src 'self' 'sha256-<wall script>'; connect-src 'self'; worker-src 'self'
```

What this means for a screensaver:

- No `frame-src` or `child-src` is set, so frames fall back to `default-src 'none'` ([CSP3 §1.3, frame-src defers to child-src, then default-src](https://w3c.github.io/webappsec-csp/#changes-from-level-2)). Today the wall page can embed no frame at all. The plugin frame needs `frame-src 'self'` added to the wall's policy.
- `worker-src 'self'` allows same-origin worker scripts only. A blob worker started by the wall page itself would be refused. In the recommended design the blob worker is started by the frame and checked against the frame's policy, so the wall page's `worker-src` does not change.
- The page uses no inline styles. The frame's size, its stacking under a touch layer and `pointer-events: none` go in the shared stylesheet as a class.
- The page keeps household data in its origin's storage. `src/browser/calendar-snapshot.ts` stores the **Disconnected calendar snapshot**, including its `calendarHtml`, in `localStorage`. The pairing cookie is `HttpOnly; SameSite=Strict` (`src/administration.ts`). Anything running in the wall's origin can reach that storage, and with a permissive `connect-src` it can send credentialed requests to the server. Plugin code therefore must not run in the wall's origin.

## Isolation: sandboxed iframe, worker, or both

### What a sandboxed iframe gives in Firefox ESR 153

- `sandbox` without `allow-same-origin` forces an opaque origin ("This flag forces content into an opaque origin, thus preventing it from accessing other content from the same origin", [HTML, sandboxed origin browsing context flag](https://html.spec.whatwg.org/multipage/browsers.html#sandboxed-origin-browsing-context-flag)). Storage throws in an opaque origin: `localStorage` throws a `SecurityError` when the origin is opaque ([HTML Web Storage](https://html.spec.whatwg.org/multipage/webstorage.html#dom-localstorage)). Cookies are not sent on the frame's requests either, because they are cross-origin from an opaque origin.
- Leaving out `allow-forms`, `allow-popups`, `allow-top-navigation*`, `allow-modals` and `allow-downloads` keeps their sandbox flags set. These flags block forms, new windows and navigation of the top page ([HTML sandboxing flags](https://html.spec.whatwg.org/multipage/browsers.html#sandboxing-flag-set)). Do not combine `allow-scripts` with `allow-same-origin`. MDN warns that for a same-origin document the pair "lets the embedded document remove the `sandbox` attribute" ([MDN `<iframe>`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe)).
- Firefox has supported `sandbox` since 17, `allow-scripts` since 49 or earlier and `srcdoc` since 25 ([BCD html.elements.iframe](https://github.com/mdn/browser-compat-data/blob/main/html/elements/iframe.json)).
- **The iframe `csp` attribute (CSP Embedded Enforcement) is not available.** BCD lists it as experimental, with Firefox `version_added: false` ([BCD api.HTMLIFrameElement.csp](https://github.com/mdn/browser-compat-data/blob/main/api/HTMLIFrameElement.json); [MDN](https://developer.mozilla.org/en-US/docs/Web/API/HTMLIFrameElement/csp)). The parent cannot impose a policy on the frame. The frame must carry its own.
- The CSP `sandbox` directive (Firefox 50, [BCD](https://github.com/mdn/browser-compat-data/blob/main/http/headers/Content-Security-Policy.json)) applies the same sandbox to the frame's document even when it is opened on its own. It also applies to workers, "just as though it had been included in an iframe with a sandbox property" ([CSP3 §6.3.2](https://w3c.github.io/webappsec-csp/#directive-sandbox)).

### Which policy each kind of frame document gets

The [HTML policy container rules](https://html.spec.whatwg.org/multipage/browsers.html#policy-containers) decide this ("determining navigation params policy container" and "create a policy container from a fetch response"):

| Frame source | Policy it runs under |
|---|---|
| `srcdoc` (`about:srcdoc`) | "Return a clone of parentPolicyContainer": **the wall page's policy**, including `connect-src 'self'` and `script-src 'self'` |
| `data:` (local scheme) | a clone of the **initiator's** policy, which is the wall page's |
| `blob:` | a clone of the **blob URL creator's** policy, which is the wall page's |
| a server URL (`src="/screensaver/frame"`) | **the CSP headers of its own response** |

A copied policy keeps the wall's self-origin. The spec notes that the CSP list's self-origin exists "to facilitate the 'self' checks of local scheme documents/workers that have inherited their policy but have an opaque origin" ([CSP3 §2.2](https://w3c.github.io/webappsec-csp/#csp-list-self-origin)). A `srcdoc` plugin frame would therefore still be allowed to make requests to the household server. A `<meta>` policy inside the `srcdoc` could add restrictions, but the wall's own `script-src` would still have to admit the plugin script. **Serve the frame from its own URL.** For a response-delivered policy, the self-origin is "response's url's origin" ([CSP3 §2.2.2](https://w3c.github.io/webappsec-csp/#parse-response-csp)), so `'self'` in the frame's header still names the server even though the document's origin is opaque. The recommended header therefore avoids `'self'` for anything but `frame-ancestors`.

### Firefox does not give the frame its own process

Firefox's process selection strips a sandboxed (null-principal) document down to its **precursor** origin: "We don't want to load documents with sandboxed null principals … [process selection uses the] precursor principal to make process selection decisions" ([`dom/ipc/ProcessIsolation.cpp`](https://github.com/mozilla-firefox/firefox/blob/main/dom/ipc/ProcessIsolation.cpp), around the `isNullPrincipalPrecursor` logic). A sandboxed frame served by the wall's own server therefore shares the wall page's content process.

This has two consequences:

- **Protection is by origin rules only.** There is no process boundary. That is acceptable for draw-only plugins, given the origin rules above, but a browser engine bug would not be contained.
- **The frame's script can hold up the wall page.** The frame's script runs in the same content process as the wall page, which makes a busy-looping plugin that runs in the frame able to delay the waking touch. Firefox's slow-script limit for content is 10 s (`dom.max_script_run_time`, [StaticPrefList.yaml](https://github.com/mozilla-firefox/firefox/blob/main/modules/libpref/init/StaticPrefList.yaml)). That is far too slow for "a touch always wakes the real calendar at once". **This is the reason the plugin itself runs in a worker, not in the frame's main thread.** Measure it on the device (check 2 at the end).

### What a dedicated worker gives

- OffscreenCanvas, `transferControlToOffscreen()` and `FontFace` in workers, with `self.fonts`, are in Firefox from 105 ([BCD api.OffscreenCanvas](https://github.com/mdn/browser-compat-data/blob/main/api/OffscreenCanvas.json), [api.HTMLCanvasElement](https://github.com/mdn/browser-compat-data/blob/main/api/HTMLCanvasElement.json), [api.FontFace](https://github.com/mdn/browser-compat-data/blob/main/api/FontFace.json)). `requestAnimationFrame` in a dedicated worker is in Firefox from 99 ([BCD api.DedicatedWorkerGlobalScope](https://github.com/mdn/browser-compat-data/blob/main/api/DedicatedWorkerGlobalScope.json)). OffscreenCanvas and ImageBitmap are transferable ([HTML, OffscreenCanvas](https://html.spec.whatwg.org/multipage/canvas.html#the-offscreencanvas-interface)).
- A worker has no DOM, and so no way to navigate anything, submit a form or open a window. `RTCPeerConnection` is exposed to windows only.
- **A worker's origin is its creator's** ("a unique opaque origin if worker global scope's url's scheme is "data"; otherwise outside settings's origin", [HTML, set up a worker environment settings object](https://html.spec.whatwg.org/multipage/workers.html#set-up-a-worker-environment-settings-object)). A worker started by the wall page shares the wall's origin. It cannot read `localStorage`, but it can reach the origin's IndexedDB, Cache Storage, BroadcastChannel, `navigator.storage` (Firefox 57) and `navigator.serviceWorker` (Firefox 133, [BCD api.WorkerNavigator](https://github.com/mdn/browser-compat-data/blob/main/api/WorkerNavigator.json)). CSP blocks none of these. **A worker alone does not meet "no household data beyond what is on screen".**
- **A worker's policy:** a non-local worker script takes the CSP from its own response. A `data:` worker clones its owner's policy. A `blob:` worker clones the policy of the environment that created the blob URL ([HTML, initialize a worker global scope's policy container](https://html.spec.whatwg.org/multipage/browsers.html#policy-containers) and "create a policy container from a fetch response"). Firefox has had CSP for workers since 50 ([bug 959388](https://bugzilla.mozilla.org/show_bug.cgi?id=959388); [BCD worker_support](https://github.com/mdn/browser-compat-data/blob/main/http/headers/Content-Security-Policy.json)).
  - Firefox passes the web-platform test in which a blob worker inherits its creator's `connect-src` and has an XHR blocked ([wpt `worker-from-guid.sub.html`](https://github.com/web-platform-tests/wpt/blob/master/content-security-policy/connect-src/worker-from-guid.sub.html)). Firefox's expectation file lists no desktop failure for it ([Firefox wpt meta](https://github.com/mozilla-firefox/firefox/blob/main/testing/web-platform/meta/content-security-policy/connect-src/worker-from-guid.sub.html.ini)).

### The recommended shape

1. The wall page, on entering the screensaver slot, adds `<iframe sandbox="allow-scripts" src="/screensaver/frame" inert>` with a stylesheet class that fills the screen and sets `pointer-events: none`. A wake layer in the wall page above it takes every touch.
   - `inert` is in Firefox from 112 ([BCD api.HTMLElement](https://github.com/mdn/browser-compat-data/blob/main/api/HTMLElement.json)).
   - The wall's policy gains `frame-src 'self'`.
2. `/screensaver/frame` answers with a fixed page holding a canvas and a hashed shim script, and with the header:
   `default-src 'none'; script-src 'sha256-<shim>'; worker-src blob:; sandbox allow-scripts; frame-ancestors 'self'; base-uri 'none'; form-action 'none'`.
   Its `frame-ancestors 'self'` matches the wall page, because the policy's self-origin is the response URL's origin.
3. The plugin's source arrives as text. The wall page can fetch it under its existing `connect-src 'self'` and post it, or the frame page can carry it in a non-executing data block. The shim wraps it in a Blob, starts `new Worker(blobURL)` and transfers `canvas.transferControlToOffscreen()` to the worker.
   - The worker inherits the frame's policy (blob rule), so `default-src 'none'` applies inside it.
   - The worker's origin is the frame's opaque origin.
4. The shim relays the calendar picture (below) to the worker. It accepts nothing from the worker except plain status messages, and it keeps a watchdog: no heartbeat, or frames over budget, leads to `worker.terminate()` and the still calendar or dark.
5. On wake, the wall page removes the iframe, which ends the worker with it, and shows the real page. The real page was never touched. On reduced motion the wall page never creates the frame.

`default-src 'none'` without `'unsafe-eval'` also blocks `eval` and `new Function` in the plugin. WebAssembly would need `'wasm-unsafe-eval'` (Firefox 102). Whether plugins may use either is a contract decision for #318.

## Input: "a picture of the calendar"

| Form | How | What it leaks | Verdict |
|---|---|---|---|
| **Structured data** | `postMessage` of a plain object: month, weeks, day numbers, the visible event titles and times, colours, today, weekend flags, locale | exactly the fields chosen, which can be limited to what is drawn on screen | **recommended** |
| **Bitmap of the real page** | no web API. `drawWindow` "cannot currently be used by Web content. It is chrome and Web Extensions (with a permission) only" ([CanvasRenderingContext2D.webidl](https://github.com/mozilla-firefox/firefox/blob/main/dom/webidl/CanvasRenderingContext2D.webidl)). `getDisplayMedia` always has the browser "ask the user to confirm the sharing request, and to select the content to share" ([MDN, Using the Screen Capture API](https://developer.mozilla.org/en-US/docs/Web/API/Screen_Capture_API/Using_Screen_Capture)), and it rides on the WebRTC media stack that should be turned off (below). html2canvas re-implements layout in script and is ruled out by the ticket. Drawing an SVG `foreignObject` copy of the DOM needs `img-src blob:` or `data:` on the wall page, which has no `img-src` now; it was not tested | if it worked, every pixel, including any overlay on screen | **not available** |
| **Bitmap painted from the data** | the trusted shim draws the month into an OffscreenCanvas from the structured data, with the system fonts the wall page uses (the wall policy loads no web fonts), and transfers an `ImageBitmap` | the same as the data | **option** for plugins that warp pixels (the Enderman example), at the cost of a second, canvas renderer of the month |
| **DOM clone** | DOM nodes cannot be posted: structured clone throws `DataCloneError` for platform objects that are not serializable ([HTML, StructuredSerializeInternal](https://html.spec.whatwg.org/multipage/structured-data.html#structuredserializeinternal)). The only route is an HTML string | more than is seen: event detail links (`href` with event addresses, `src/month-view.ts`), hook attributes, hidden elements such as the snapshot container and the connection message, and the revision and refresh time. Rendering it in the frame would also need `style-src` for the stylesheet | **avoid** |

Structured data also suits the open questions on the map. A disconnected screensaver can be given the data the **Disconnected calendar snapshot** shows, and the slot decides what goes in, so a plugin can never ask for more.

## No network: what blocks what

With `default-src 'none'` in the frame's response, inherited by the blob worker:

| Path out | Blocked by | Source |
|---|---|---|
| `fetch()`, XHR, EventSource, `sendBeacon`, `<a ping>` | `connect-src` (falls back to `default-src`) | [CSP3 §6.1.2](https://w3c.github.io/webappsec-csp/#directive-connect-src): "This includes APIs like fetch(), [XHR], [EVENTSOURCE], [BEACON], and a's ping" |
| WebSocket | `connect-src` | same section: "This directive also controls WebSocket connections". **Firefox's own expectations mark the WebSocket-in-worker subtest as FAIL or TIMEOUT** ([meta file](https://github.com/mozilla-firefox/firefox/blob/main/testing/web-platform/meta/content-security-policy/inside-worker/dedicatedworker-connect-src.html.ini) for [the test](https://github.com/web-platform-tests/wpt/blob/master/content-security-policy/inside-worker/dedicatedworker-connect-src.html)). That subtest also fails if the violation report names the URL differently, so it may be a reporting difference only. Whether the socket is refused must be checked on ESR 153 (check 1) |
| `importScripts`, module `import`, nested `new Worker` | `script-src` and `worker-src` (fall back to `default-src`) | [CSP3 §6.1.10, §6.2.2](https://w3c.github.io/webappsec-csp/#directive-worker-src). Firefox times out on the nested-worker `worker-src` subtest ([meta](https://github.com/mozilla-firefox/firefox/blob/main/testing/web-platform/meta/content-security-policy/inside-worker/dedicatedworker-worker-src.html.ini)), so check this too |
| `FontFace` from a URL; CSS `url()`, `@font-face`, images | `font-src`, `img-src`, `style-src` (fall back to `default-src`) | [CSP3 §6.1.4, §6.1.6, §6.1.13](https://w3c.github.io/webappsec-csp/#directive-font-src). A worker has no CSS. `FontFace` from an ArrayBuffer is not a request, so plugins can bundle fonts in their code |
| Navigation of the frame | the frame's own `frame-src` (`'none'` by fallback) and the sandbox flags; plugin code in a worker cannot navigate | in HTML a navigation request carries the **initiator's** policy container ([create navigation params by fetching](https://html.spec.whatwg.org/multipage/browsing-the-web.html#create-navigation-params-by-fetching)), checked by [CSP3 §4.2.4](https://w3c.github.io/webappsec-csp/#should-block-navigation-request) |
| Form submission, popups, top navigation | sandbox flags; `form-action 'none'` | [HTML sandboxing flags](https://html.spec.whatwg.org/multipage/browsers.html#sandboxing-flag-set) |
| **WebRTC** | **not by CSP in Firefox.** `webrtc 'block'` is in the spec ([CSP3 §6.2.1](https://w3c.github.io/webappsec-csp/#directive-webrtc)), is not a fetch directive, so `default-src` does not cover it, and Firefox has not implemented it ([bug 1783489](https://bugzilla.mozilla.org/show_bug.cgi?id=1783489), NEW; absent from BCD) | a worker cannot construct `RTCPeerConnection`. Also lock `media.peerconnection.enabled` to `false` in the kiosk's `policies.json`. The Preferences policy accepts the `media.` prefix ([policy-templates](https://github.com/mozilla/policy-templates/blob/master/docs/index.md#preferences)), and the pref "enables RTCPeerConnection support … navigator.mediaDevices and getUserMedia() support as well" ([StaticPrefList.yaml](https://github.com/mozilla-firefox/firefox/blob/main/modules/libpref/init/StaticPrefList.yaml)). The wall uses neither |

The worker's remaining channel is `postMessage` to the shim, which drops anything but status messages. Timing and side channels are not addressed by any of this, but the plugin only ever holds what is on screen.

## Cost on the NUC11 at 1920 × 1080

What the sources and arithmetic give:

- **No extra process.** The frame shares the wall's content process (`ProcessIsolation.cpp`, above), and a dedicated worker is a thread in that process. The packaging spike measured about 1.25 GiB of summed RSS for the Firefox kiosk session on the disconnected snapshot ([packaging-spike-225.md](packaging-spike-225.md)). The screensaver adds to one existing process, not a new one.
- **Canvas memory:** one 1920 × 1080 RGBA surface is 1920 × 1080 × 4 = 8 294 400 bytes (7.9 MiB). Expect several: the OffscreenCanvas's buffers, the compositor's copy and, if used, the painted calendar `ImageBitmap`. That is tens of MiB, not hundreds.
- **GPU canvas:** `gfx.canvas.accelerated` defaults to true on Linux in current Firefox ([StaticPrefList.yaml](https://github.com/mozilla-firefox/firefox/blob/main/modules/libpref/init/StaticPrefList.yaml)). Whether ESR 153 on iris (Iris Xe, Gen12) actually accelerates Canvas2D, and in a worker, shows in `about:support`.
- **CPU:** set by the plugin. A worker's `requestAnimationFrame` follows the display's refresh rate, 60 Hz on a typical panel. The platform caps nothing else, so the slot must set a budget: a frame rate limit given in the contract (for example 30 fps or less), a per-frame time budget measured by the shim, and termination on breach. The CPU is a Core i5-1135G7, 4 cores and 8 threads, 28 W TDP ([Intel](https://www.intel.com/content/www/us/en/products/sku/208658/intel-core-i51135g7-processor-8m-cache-up-to-4-20-ghz/specifications.html)). A full-screen 2D redraw at 30 to 60 fps is plausibly a small share of one core, but **no primary source gives a Firefox figure for this chip, so none is claimed here.**

### Must be measured on the reference hardware

For #238 and the [72-hour soak](https://github.com/openskyframe/openskyframe/issues/263), with a test plugin of each kind: still, a light 30 fps animation, a full-screen 60 fps redraw, and a busy loop.

1. **Content-process CPU** (`pidstat` on the wall's content process) and **package power** (RAPL, `turbostat` or `perf stat -e power/energy-pkg/`) over 1 h each, against the dark screen and the still calendar.
2. **Memory:** PSS of the content process (`smem`), and `about:memory` for the worker and canvas, at start and after 72 h, looking for growth.
3. **GPU:** `intel_gpu_top` busy %, and whether Canvas2D is accelerated in `about:support`.
4. **Heat:** CPU package temperature and fan behaviour over a night.
5. **Wake latency:** touch to real calendar, with each plugin, including the busy-loop plugin in the worker. Repeat with the busy loop in the frame's main thread to confirm the reason for the worker.
6. **Watchdog:** time from a plugin going over budget to `terminate()` and the fallback.

## Checks to run on Firefox ESR 153 before the spec relies on them

1. In a blob worker started by a sandboxed frame whose policy is `default-src 'none'`: `fetch`, XHR, `new WebSocket('wss://…')`, EventSource, `importScripts`, a module `import`, `new FontFace(name, 'url(…)')` and a nested `new Worker` are all refused, and the frame logs violations. This includes the WebSocket case that Firefox's wpt expectations mark as failing.
2. A busy loop in the frame's main thread delays the wall page's touch handling (the shared-process claim), and the same loop in the worker does not.
3. `new Worker(blobURL)` works from a sandboxed opaque-origin frame. Its `self.origin` is `"null"`, and `indexedDB.open`, `caches.open` and `navigator.storage.estimate()` reject in it.
4. `frame-src 'self'` on the wall page and `frame-ancestors 'self'` on the frame admit the frame. The frame cannot navigate itself to another URL.
5. With `media.peerconnection.enabled` locked false, `RTCPeerConnection` is undefined in the frame.
6. `transferControlToOffscreen()` and worker `requestAnimationFrame` run at the panel's rate under labwc, and Canvas2D is accelerated (`about:support`).

## Sources

Each claim links its primary source inline: the WHATWG HTML Standard, W3C CSP Level 3 (editor's draft), MDN and its browser-compat-data, the Firefox source (`ProcessIsolation.cpp`, `StaticPrefList.yaml`, `CanvasRenderingContext2D.webidl`, web-platform-test expectation files), Bugzilla, Mozilla's policy-templates, and the repository's own code on `main`. Nothing here was run on hardware. The two lists above are the measurements and checks that remain.
