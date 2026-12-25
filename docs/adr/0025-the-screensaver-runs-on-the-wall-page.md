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
- The picture may not flash more than twice in any second (WCAG 2.3.1), whatever month it shows, however much of the calendar changes and however often. In Falling pieces:
  - A changed calendar, another theme or both come as one change from the picture as it was to the picture as it is to be. Both are drawn, at the same moment and with every piece that stays on the same path, so what has not changed is the same in both.
  - The change crosses the screen from its top to its bottom in 48 seconds, and a place that its front has reached takes 6 seconds. So a place that lies still changes once, in one direction, whatever the change is. A flash takes a quarter of a part of the screen getting lighter and a quarter getting darker in one second, a part being a third of the screen's height. The front covers 3/48 of a part in a second, a quarter of one of those quarters, and so adds about a quarter of a flash to what the pieces make as they move.
  - The pieces of a round do not come loose, and are not dealt back, exactly in their turn. Each goes up to 4 seconds of the round sooner or later, when the parts of the screen that it passes have the least moving in them. That takes no more time.
  - The opening shrinks the calendar by the same share of itself each second, at an even pace. It takes 12 seconds for an empty month 23 for a June with 17 entries and up to 124 for a month with three entries on every date, the most that the month view draws. A round takes 106 seconds for an empty month and 317 from 34 entries on. When a calendar changes to one with fewer entries, whose cards are larger, the rest of the round that is under way goes up to 1.4 times slower.
  - One change at a time. None begins in the opening, during another change, or with less of the round left than it takes, and only the latest calendar and theme wait. An added entry is on screen at the latest 3 times 54 seconds after the display has it, or in the opening 54 seconds after its end. That is within 3 minutes, 178 seconds at most, even under a calendar that never stops changing.
  - What is removed or made private does not wait: its words are gone from both pictures with the next frame. Its empty card stays until the change takes it, so that nothing gets lighter or darker in its place.
- How much the picture flashes is measured on a screen of 1920 by 1080 px and not reckoned, since pieces also cross the front and each other. The measure follows WCAG: a pixel that gets lighter or darker by a tenth or more in relative luminance, the darker below 0.8, counts for its share of a part, a third of the screen by a third (341 by 256 of 1024 by 768 px), and a flash is a quarter of the part doing both within a second.
  - The measure is stricter than WCAG on fine detail. WCAG counts concurrent flashes that are together a quarter of any 10 degrees of the visual field, and exempts a fine, balanced pattern with squares below 0.1 degree. Here every pixel counts, however small and scattered, and wherever in the second it changes, so the edge of each letter that passes is counted. Nothing is left out as too fine.
  - So the figure depends on the detail of the picture: the first measurements, at 1/20 of its size, came to about half of what a wall display shows. It settles at full size; twice as much detail adds less than a twentieth. In Firefox, with the most flashes in any second:

    | Scale | Opening, three entries a date | Front, both theme and calendar changing | A whole round |
    | --- | --- | --- | --- |
    | 1/20 | 0.74 | 0.79 | 0.92 |
    | 1/10 | 1.03 | 0.79 | 1.22 |
    | 1/6 | 1.11 | 1.14 | 1.29 |
    | 1/4 | 1.23 | 1.22 | 1.39 |
    | 1/3 | 1.33 | 1.30 | 1.39 |
    | 1/2 | 1.44 | 1.40 | 1.43 |
    | 1/1 | 1.58 | 1.51 | 1.36 |

    These are light pictures with three entries on every date, and for the round an ordinary June as it falls into a heap for each profile. The most at full size in any month tried, from none to three entries a date, light and dark, or drawn by lot, was 1.73 for an opening, 1.59 for a front and 1.68 for a round, the last two with one entry a date.

  - Before the pieces kept out of each other's way and the opening was slowed, the same measure at full size gave up to 9.1 for the opening as #359 had it (light, three entries a date; 2.4 for an ordinary June), 3.5 for a round of that kind, and up to 2.5 for the opening and 2.1 for a round as this ticket first had them.
  - `test/falling-pieces.test.ts` measures at full size as well, on a canvas for Node that has strokes for letters, looking at one pixel in 11 across and down. Its figures were within a quarter of a flash of Firefox's for the same stretches, above and below, but for up to 0.4 more in an opening. So it allows 1.8. It looks at the seconds that were worst, now or before.
  - What was found by trying is changes drawn by lot: `byLot` in that file makes a month, up to five changes of it or of the theme, and when they come. The long search is not in the repository's checks, as it takes 40 minutes. To run it, put this at the end of the file for a while, and run it by its name, a hundred seeds at a time:

    ```ts
    test("a long search", async () => {
      for (let seed = Number(process.env.SEED); seed < Number(process.env.SEED) + 100; seed++) {
        const { name, most } = byLot(seed);
        console.log((await most()).toFixed(2), name);
      }
    });
    ```

    `SEED=1000 node --max-old-space-size=2048 --test --test-name-pattern="a long search" test/falling-pieces.test.ts`

    Of seeds 1000 to 1599, months of up to 93 entries, which is as many as the month view draws, came to 1.81 at most, in an opening for which Firefox has 1.56. Fuller ones than any wall display can show came to 1.95. An earlier search found 1.97 (seed 1050), which is why a round goes slower when most of its entries go.
- A picture that fails is taken away and not started again before the next touch, so the household is left with its calendar.
- A dark screen in an ordinary browser can only be a black page, since a page cannot power a screen off. The kiosk session can.
- A display that nobody touches goes on drawing up to 30 frames a second, so a screensaver draws from pictures painted once and not from text and shapes each time.
