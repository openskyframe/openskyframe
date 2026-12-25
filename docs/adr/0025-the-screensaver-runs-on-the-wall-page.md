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
  - What flashes as a piece moves is its edges: those of its letters, of its card and of the card's shadow. A place gets lighter or darker once for each edge that passes it, however fast. So a piece that moves a px makes as many px change as it has edges, and what it flashes on its way is known before it moves. `falling-pace.ts` reads the edges from the pixels of each piece as it is painted, along its lines and across them, with the font, the theme and the size that it has on that screen, over the lightest and over the darkest that it can pass, and takes the more. This is an upper bound of what the pieces paint and not a fit: pieces that cover each other hide edges and add none, and a picture that is drawn less often misses some. What is not in the count is the front of a change, a quarter of a flash at most, and what fades: the colours of the opening, the grid and the big clock. The room from 1.75 to 2 is for these, and for what is measured over the count.
  - Before a round begins, its flashes are added up in bins of 1/8 of a second of the round for each twelfth by twelfth of the screen, and each moment goes as slowly as the fullest part of the screen asks for, a part being any four by four of these. No second of a part is counted at more than 1.75 flashes (`mostInASecond`). That needs no arrangement of the pieces to be found, since anything that moves can move slowly enough, so it holds for every month, every screen and every change. The pace changes by no more than a factor e in 4 seconds of the round.
  - What is counted is bounded by how the pace is made. That the whole stays under 2 is measured and not proven. On paper it does not: a round at 1.75, over its count by the 8% that is the most an opening was measured over its own, and a quarter for a front come to 2.14. In practice they do not add up so. A front or a fade changes a place in one direction only, and a flash needs both, so it adds only where the pieces make the other half at the same moment. A display that is resized, and a touch that ends the picture, cut from one picture to another once, outside the count.
  - The pieces still keep out of each other's way: each begins up to 14 seconds of the round before or after its turn, when the parts that it passes have the least in them. That is only for a round to take less time. For the same reason a piece falls no faster than 130 px a second of the round, as in air.
  - It replaced a count that was fitted to what 28 rounds measured, by a piece's size, and a search for moments at which no second was counted at more than 1.3. The fit was a middle and not a bound: it knew nothing of what is painted on a card or of cards that pass over each other, what was measured was up to 1.35 times the count, and it had been measured in pictures drawn 15 times a second, where a fast piece flashes less than on a wall that draws 30. And the search did not always find such moments. A June of one entry a date, each for one person in turn, came to 2.4 so.
  - When the round is sorted by whom an entry is for, the heap of each profile is as wide as it has entries. A month whose entries are all for the same one would else fall past one place.
  - When a calendar changes in the middle of a round, both pictures move for as long as the change crosses the screen. Both are counted, each where it shows, and what is left of the round goes as slowly as the two ask for together, and never faster than it was to. What has not changed goes on along its path.
  - The opening is paced by a count of the same kind, at 1.6 flashes (`mostInOpening`), as the entries also take on their colours in it. There the whole calendar is drawn from one picture at the page's size, made smaller, so the edges are read from that picture, in 14 by 24 patches. All that is in it goes by in a place as it moves, also what is too fine for a single frame to show, so it has the edges of its full size all the way. Read piece by piece and at the size at which it ends, they were too few: up to 3 times for eight entries a date, and on a narrow page, where names run out past their cards, an opening came to 1.95. The calendar shrinks by the same share of itself each second.
  - None of this knows how many entries a date has, so it holds for as many as fit. What grows with them is time. In Firefox, in seconds, the least and the most over months for one, for nobody and for everybody, with short times and with long ones, in four rounds of each:

    | Entries a date | Opening, 1920 by 1080 | Round, 1920 by 1080 | Opening, 1080 by 1920 | Round, 1080 by 1920 |
    | --- | --- | --- | --- | --- |
    | 0 | 12 | 106 | 12 | 106 |
    | 1 | 12 to 56 | 230 to 355 | 13 to 25 | 212 to 331 |
    | 2 | 30 to 138 | 260 to 392 | 18 to 80 | 244 to 398 |
    | 3 | 54 to 217 | 272 to 409 | 23 to 176 | 287 to 463 |
    | 4 | 104 to 272 | 311 to 447 | 50 to 261 | 378 to 499 |
    | 6 | 159 to 347 | 305 to 446 | 117 to 433 | 434 to 537 |
    | 8 | 208 to 410 | 294 to 454 | 177 to 563 | 439 to 558 |
    | 12 | 265 to 501 | 266 to 429 | 296 to 755 | 404 to 589 |

    Other months took a little longer to open: up to 65 seconds with one entry a date, and 224 with three. On 800 by 480 px and 360 by 640 px no opening took longer than 295 and no round longer than 324. A change makes its round longer. With the calendar changing about every minute, rounds took up to 510 seconds on a wide screen and 560 on a tall one. The month view shows three entries a date at most; the rows below that are for a month view that shows more.
  - One change at a time, and each over before the opening or the round that it began in is. It is worked out for 2 seconds before it begins, a little with each frame. Only the latest calendar and theme wait. An added entry is on screen at the latest after the change under way, less than the length of another to the next round, and its own: 3 times 54 seconds and what it takes to work them out, which is within 3 minutes, in the opening as well, and even under a calendar that never stops changing.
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

    These are light pictures with three entries on every date, and for the round an ordinary June as it falls into a heap for each profile, taken when the pace did not yet go by what is painted.

  - With the pace that goes by what is painted, 369 stretches at full size in Firefox, on a laptop, with those that were worst before and with months, themes and changes drawn by lot, in pictures drawn 15 or 30 times a second, had at most so many flashes in any second:

    | Screen | Opening | Falling | Dealt out | While a change crosses |
    | --- | --- | --- | --- | --- |
    | 1920 by 1080 | 1.70 | 1.52 | 1.44 | 1.42 |
    | 1080 by 1920 | 1.73 | 1.65 | 1.53 | 1.54 |
    | 800 by 480 | 1.70 | 1.24 | 1.27 | 0.96 |
    | 360 by 640 | 1.64 | 1.55 | 1.40 | 1.60 |

    The most was in an opening on a tall screen: 1.73, where the count allows 1.6, which is 8% over. No round came to more than its 1.75. A picture drawn 30 times a second had up to an eighth more than one drawn 15 times, as less of it is missed. The aim is 1.8, so that what no measurement met still has room to 2. These stretches are a sample and not every month.
  - `test/falling-pace.test.ts` holds the count to its bound, with the figure written out, so that a looser one fails, for months by lot on four screens, as they are and with another month coming in the middle of the round. `test/falling-pieces.test.ts` measures the picture itself at full size, on a canvas for Node whose letters have as many edges as Firefox's, looking at one pixel in 11 across and down, or in 5 in an opening, where fewer tell too much by chance. For the rounds that came to 2.2 to 2.4 in Firefox before, it has 1.6 to 1.8, so it allows 1.5 in a round, and 1.8 in an opening. It looks at the seconds that were worst, now or before.
- A picture that fails is taken away and not started again before the next touch, so the household is left with its calendar.
- A dark screen in an ordinary browser can only be a black page, since a page cannot power a screen off. The kiosk session can.
- A display that nobody touches goes on drawing up to 30 frames a second, so a screensaver draws from pictures painted once and not from text and shapes each time.
