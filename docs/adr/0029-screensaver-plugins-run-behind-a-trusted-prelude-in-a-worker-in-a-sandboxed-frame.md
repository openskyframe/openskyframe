# Screensaver plugins run behind a trusted prelude, in a worker, in a sandboxed frame, and trust rests on that alone

A **Screensaver plugin** is code that nobody at OpenSkyframe made or read. It gets the calendar as data and a canvas, and nothing else: no network, no storage, no page. It is not signed and not reviewed, so what confines it has to hold whatever it does.

Two isolations and a prelude hold it, each for what the others leave open:

- **A frame with an origin of its own.** The wall page adds an inert frame with `sandbox="allow-scripts"`, whose page (`/wall/screensaver/frame`, `src/screensaver-frame.ts`) holds a canvas and one small script of ours. Its origin is opaque, so nothing in it has the display's pairing cookie, its kept snapshot or its storage.
- **A worker in that frame.** Firefox gives the frame no process of its own, and its script shares a thread with the wall page: a plugin that looped there would hold up the waking touch. No code of a plugin ever runs in the frame's own script. The worker can be ended at any time, by taking the frame off the page.
- **A trusted prelude in that worker** (`src/browser/screensaver-prelude.worker.ts`). It is the worker's only script. Before any code of the plugin runs it takes every name off the worker's global object and its prototypes that is not on a fixed list (`pluginNames`): the language, without `eval`, `Atomics`, `SharedArrayBuffer` and `WebAssembly`, and what draws. `Worker` and `postMessage` go with everything else. If a name cannot be taken away the plugin is not started, and the run counts as failed.

The prelude then loads the plugin with `import()`, as a second script from a blob address of its own. The two texts are never joined: in one script a plugin's `function Set() {…}` exists before the prelude's first line runs, and it defeated the prelude when tried. After that the prelude uses no method that the plugin could have replaced on a prototype.

**The frame's policy is its own**, sent with its page and inherited by the worker:

```
default-src 'none'; script-src 'sha256-<the frame's script>' blob:; worker-src blob:; sandbox allow-scripts; frame-ancestors 'self'; base-uri 'none'; form-action 'none'
```

A live wall page's policy gains `frame-src 'self'` and nothing else. That is what holds the frame to this server, not the frame's own policy: never widen it. The disconnected calendar page's policy is unchanged, so it runs **Falling pieces** alone.

**The wall page brings the plugin's text**, from `/wall/screensaver/plugin`, where it has a type that no browser runs, and posts it into the frame. Both addresses answer only a paired wall display, and the service worker answers neither.

**What comes out is four plain statuses**: `started`, with which of the optional calls the plugin has, `done`, `moved` and `failed`. Only the prelude can send any. It sends one for each call, `moved` once a run, and nothing after the first error. The frame's script passes on nothing else, and the wall page looks at the sender's window and the exact shape again.

**The idle module runs a plugin as it runs Falling pieces**, with the same calls at the same moments, but waits for each answer. A frame is asked for only when all before it is done. A plugin that has drawn nothing 5 seconds after its start, that takes more than 2 seconds for a later call, or in which anything throws is ended, and the **Still calendar** shows until the next touch. The page, or the picture before, stays on screen until the plugin's first frame is drawn. A plugin whose text the server does not send has not failed: **Falling pieces** shows in its place.

There is no upload yet. The text is an option of opening the application (`screensaverPlugin`), which only a test fills.

This was researched in #319, decided in spec #358 and built in #368.

## Considered options

- **A frame alone.** The plugin would share the wall page's thread. With a loop in the frame's own script the display did not wake within 70 seconds. Not chosen.
- **A worker alone, started by the wall page.** It would have the wall's origin, with its stores and its requests. Not chosen.
- **Both, without the prelude.** The policy stops the network but not a worker that starts more workers from blobs. In Firefox ESR 153.9.0, of 32 busy ones asked for, those that had started kept running after `terminate()`, after the frame was removed and after the page was loaded again. And with `postMessage` in reach one message of 4 million small objects held up the wall page for 333 ms, and a loop of small ones took the browser's memory to 4 GB in about 2 seconds. Not chosen.
- **Plugins with the page's own rights**, as every surveyed project has them (#320). Not chosen: the wall page has the household's calendar and can ask the server.
- **A frame from a `srcdoc`, a blob or a data address.** Such a frame runs under a copy of the wall page's policy, which allows requests to the server. Not chosen.
- **Pictures of the page in place of data.** A web page cannot take one, and data says no more than was chosen to be said. Not chosen.
- **Signing or reviewing plugins.** Not chosen: the sandbox has to hold without it, and it would promise what nobody here can keep.

## What was checked

Run on 2026-12-24 with Firefox ESR 153.9.0 and Playwright's Firefox 153.0, on a laptop with Intel graphics, in a private Sway session without a screen. Requests were counted at a listening server, and a permissive policy proved that the listener hears them.

| # | Check | Result | What follows |
| --- | --- | --- | --- |
| 1 | In the blob worker under `default-src 'none'`, each of these is refused: `fetch`, XHR, WebSocket, EventSource, `importScripts`, a module `import`, a font from an address, a nested worker | Passed for the network, failed for nested workers. No request arrived, also with `blob:` in `script-src`. A nested worker from a blob does start. | The prelude removes `Worker`. A walk over every object a plugin can reach found no way back to it. |
| 2 | A busy loop in the frame's own script delays the wall page's touch; the same loop in the worker does not | Passed. In the frame: no wake within 70 s. In the worker: 19 ms at worst from press to picture. | Plugin code never runs in the frame's own script. |
| 3 | The worker starts from a blob in the opaque-origin frame, its origin is `null`, and IndexedDB, Cache Storage and the storage estimate are refused | Passed. The storage estimate gives nothing and ends the calling script. A BroadcastChannel opens but does not reach the wall's. | The prelude removes these names as well. |
| 4 | `frame-src 'self'` and `frame-ancestors 'self'` admit the frame, and the frame cannot go to another address | Passed in part. The frame is admitted and cannot go to another server. It can go to another address of the wall's own server; no cookie was sent. | Only our own script runs in the frame, and a worker cannot navigate. It is the wall page's `frame-src` that holds the frame. |
| 5 | With the browser's peer connection setting off, `RTCPeerConnection` is absent in the frame | Passed. With the setting on it is there and works in spite of the policy. | The packaged client turns it off (#375). The worker has none either way. |
| 6 | The off-screen canvas and the worker's animation frames run at the panel's rate under labwc, and drawing is accelerated | Under labwc: not tested. Under Sway: 60 frames a second at 60 Hz, and `about:support` lists accelerated canvas as available. | Measured on the reference hardware (#376). The wall page asks for at most 30 frames a second. |
| 7 | The blob worker can be a module, so that a plugin can `export function start` | Passed. A module worker runs. So does the design above: a classic worker whose prelude loads the plugin with `import()`. | The second is used, since the prelude must come first. |

The Firefox tests (`test/browser/screensaver-plugin*.test.ts`) run checks 1, 3 and 5 again in Playwright's Firefox with the browser's default settings, and ask for more than was measured then: that a plugin finds no `Worker`, with the walk of what it can reach also run where nothing was taken away, so that a walk that sees nothing is found out. No test looks for workers that outlive the frame. Playwright's Firefox did not show them in six tries, so such a test would pass without the prelude.

## Not verified

- **Memory.** 512 MB taken by a plugin did not delay wake and was given back. Nothing caps it, and the plugin shares the wall page's process. What happens when memory runs out was not tried; the page may crash.
- **Graphics.** WebGL stays in reach through the canvas. Work that hangs the graphics driver was not tried.
- The reference hardware, labwc, a real touchscreen, a run of 72 hours, and name look-ups that send no request.
- Whether 5 and 2 seconds are the right limits.
- **Any browser other than Firefox.** The same page code runs there, and a plugin is not started when a name cannot be removed. Nothing here says that the sandbox holds in those browsers.

## Consequences

- **The sandbox does not rest on the browser's settings.** Not every wall display uses the packaged client. In an ordinary Firefox WebRTC stays available to the frame's own script, which is ours, and not to the plugin. The page does not try to detect the settings.
- Nested workers are stopped by the prelude alone. If someone finds a way round it, workers can go on using the processor after wake.
- A name that a new Firefox adds is taken away without anyone naming it, and a new object of the language has to be added to `pluginNames` before a plugin can use it. A new name that cannot be taken away stops every plugin until the list or the prelude is changed: the still calendar shows, and the Firefox tests fail.
- A plugin's frame loads from the server. With the server lost a running plugin goes on, but one that has to be started again, as when the window's size changes and it has no `resize`, gives way to Falling pieces.
- A plugin can still draw what is false, flash, and use processor time and memory while it runs.
