# The screensaver runs on the wall page, and the kiosk session only powers the screen

What an idle **Wall display** shows is decided by the wall page itself. The idle module in the page's one script (`src/browser/idle-display.ts`, ADR-0013) keeps the time of the last touch, starts the **Screensaver** once nobody has touched the display for 10 minutes, draws it on a canvas over the page, and takes the touch that ends it. The kiosk session of ADR-0017 powers the screen off and on, and starts no picture of its own.

While the calendar stays as it is, the page underneath is not changed. It keeps its address, its scroll position, its focus and what was typed into it, so the calendar is back the moment the picture ends. The waking touch reaches nothing on it: the canvas takes the press, ends the picture at once, and stays, clear, until that touch and whatever the browser makes of it (a click, the mouse events after a touch, the end of a drag) are over. A waking key is taken until it is released.

A screensaver is a module that is handed a canvas, the calendar as data, the time and the theme's colours (`src/browser/screensaver.ts`), and draws the picture for the time it is given. It is told only what the calendar view on screen shows of its events: a title, a time and whom it is for. It is never handed the page. The one that comes with OpenSkyframe, **Falling pieces**, runs in the page's own script, so that it needs no request of its own. The disconnected calendar page has a script of its own and no screensaver yet: with the server lost, the kept calendar stays on screen and its touches are counted, so that the live page the display returns to does not start a picture at once.

The last touch is kept in the display's browser storage, not on the server, because the wall page is replaced by itself (a changed calendar, a new day), and a page that opens so must not start the ten minutes again.

**A page that is out of date is held under the picture** (#360). The connection module goes on asking the server every 15 seconds. When a reply would have the page loaded again or lead to another, the page and its regions are hidden at once, the reply's calendar goes to the running screensaver, and the move is made once, when the picture and the touch that ended it are over. So the picture is not started again, nothing the calendar may no longer show is seen on wake, and no part of the waking touch can land on the page that is then loaded. A revoked pairing is not held: the picture ends, the kept snapshot is cleared and the display leaves for pairing. Nor, for now, is a lost server, which is followed as it is with no picture running (#365).

This was decided in #324 and spec #358, and first built in #359.

## Considered options

- **The kiosk session's idle watcher starts the picture**, as it does blanking. It already watches for input across the whole session. But an ordinary browser, which is a supported way to run a wall display, has no such watcher; the picture would need a way to learn what the calendar shows; and the touch that ends it would reach the page underneath unless the page took part anyway. Not chosen.
- **A separate screensaver page** that the wall display opens when idle and leaves on a touch. The picture could not begin as the calendar on screen, coming back would take a page load and need the server, and the scroll position, the focus and a half-written form would be lost. Not chosen.
- **Reloading the page under the picture when the calendar changes.** What #359 did, so that a change of the calendar started the picture again on the new page. Everyone in the room sees that, and a community screensaver cannot always resume. Not chosen.
- **Bringing the page under the picture up to date in place.** The snapshot reply carries the calendar without its links and the regions as the disconnected calendar page keeps them, so a page made of it would be read-only and partly say "Unavailable while disconnected". Putting a whole new page in place of the old one would need every behaviour of the page's script to be able to stop and start again. Not chosen, for that cost and not because it would seldom matter: a wake to a page that was replaced is ordinary. The revision covers the widgets as well as the calendar, and the upcoming and agenda widgets drop an event as it ends, so any event that ends, and midnight, make the page out of date with nobody having changed anything. Such a wake is blank for the moment that the touch and the load take.

## Consequences

- The live calendar page states the household timezone on its calendar element, whatever widgets it shows. The time on a screensaver is told in that timezone and never in the browser's own: without it, no time and no date are drawn.
- The clear canvas stays for at most half a minute after the last press or lift, and a new press counts on its own, so that a contact a panel goes on holding cannot keep the page covered. A waking touch held for longer still has its lift and its click taken.
- A wake after the calendar has changed shows the page without its calendar until the touch is over, 0.3 seconds after its lift, and the page has loaded. A finger that stays down keeps it so for half a minute at most. With the server lost since the last check, the disconnected calendar page comes in place of the page, with the calendar of that check: at once if the server refuses, and after the 4 seconds it has to answer if it is silent.
- A page that was hidden so stays marked for replacement until it is replaced. If the household seemed to be leaving it as the display woke and the browser did not leave after all, the end of the next request replaces it, whatever the answer.
- The idle time is counted by the display's own clock. A last touch later than that clock, which a clock set back leaves behind, counts as now.
- With **Effects: Reduced**, or a browser that asks for less motion, no picture starts.
- A picture that fails is taken away and not started again before the next touch, so the household is left with its calendar.
- A dark screen in an ordinary browser can only be a black page, since a page cannot power a screen off. The kiosk session can.
- A display that nobody touches goes on drawing up to 30 frames a second, so a screensaver draws from pictures painted once and not from text and shapes each time.
