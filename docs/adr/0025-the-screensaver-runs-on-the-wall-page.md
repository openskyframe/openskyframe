# The screensaver runs on the wall page, and the kiosk session only powers the screen

What an idle **Wall display** shows is decided by the wall page itself. The idle module in the page's one script (`src/browser/idle-display.ts`, ADR-0013) keeps the time of the last touch, starts the **Screensaver** once nobody has touched the display for 10 minutes, draws it on a canvas over the page, and takes the touch that ends it. The kiosk session of ADR-0017 powers the screen off and on, and starts no picture of its own.

The page underneath is never changed. It keeps its address, its scroll position, its focus and what was typed into it, so the calendar is back the moment the picture ends. The waking touch reaches nothing on it: the canvas takes the press, ends the picture at once, and stays, clear, until that touch and whatever the browser makes of it (a click, the mouse events after a touch, the end of a drag) are over. A waking key is taken until it is released.

A screensaver is a module that is handed a canvas, the calendar as data, the time and the theme's colours (`src/browser/screensaver.ts`), and draws the picture for the time it is given. It is told only what the calendar view on screen shows of its events: a title, a time and whom it is for. It is never handed the page. The one that comes with OpenSkyframe, **Falling pieces**, runs in the page's own script, so that it needs no request of its own. The disconnected calendar page has a script of its own and no screensaver yet: with the server lost, the kept calendar stays on screen and its touches are counted, so that the live page the display returns to does not start a picture at once.

The last touch is kept in the display's browser storage, not on the server, because the wall page is replaced by itself (a changed calendar, a new day), and a page that opens so must not start the ten minutes again.

This was decided in #324 and spec #358, and first built in #359.

## Considered options

- **The kiosk session's idle watcher starts the picture**, as it does blanking. It already watches for input across the whole session. But an ordinary browser, which is a supported way to run a wall display, has no such watcher; the picture would need a way to learn what the calendar shows; and the touch that ends it would reach the page underneath unless the page took part anyway. Not chosen.
- **A separate screensaver page** that the wall display opens when idle and leaves on a touch. The picture could not begin as the calendar on screen, coming back would take a page load and need the server, and the scroll position, the focus and a half-written form would be lost. Not chosen.
- **Reloading the page under the picture when the calendar changes.** What the connection module does today, so a change of the calendar starts the picture again on the new page. Spec #358 has the page held while the display is idle and moved on wake, in a ticket of its own.

## Consequences

- The live calendar page states the household timezone on its calendar element, whatever widgets it shows. The time on a screensaver is told in that timezone and never in the browser's own: without it, no time and no date are drawn.
- The clear canvas stays for at most half a minute after the last press or lift, and a new press counts on its own, so that a contact a panel goes on holding cannot keep the page covered. A waking touch held for longer still has its lift and its click taken.
- The idle time is counted by the display's own clock. A last touch later than that clock, which a clock set back leaves behind, counts as now.
- With **Effects: Reduced**, or a browser that asks for less motion, no picture starts.
- A picture that fails is taken away and not started again before the next touch, so the household is left with its calendar.
- A dark screen in an ordinary browser can only be a black page, since a page cannot power a screen off. The kiosk session can.
- A display that nobody touches goes on drawing up to 30 frames a second, so a screensaver draws from pictures painted once and not from text and shapes each time.
