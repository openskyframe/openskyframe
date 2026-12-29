# The event panel is a page of its own address, served with its calendar behind it

Adding, editing and deleting an **Event** open on the **Wall display** as a panel over the calendar they were opened from. The panel is still the page it was, at its own address. The server draws the calendar view the page leads back to into the same reply, after the form, inert and hidden from assistive technology, and the stylesheet lays the form over it when the browser runs scripts. Without scripts the calendar is not displayed, and the page is the one there was before.

Every answer to an event form is a whole page: a refused save, a wrong administrator password, a conflict, the review of a series edit. Each of them has the calendar behind it for the same reason the first page has, with nothing in the browser that has to put it there. The form keeps its connection behaviour: it asks for the snapshot of its calendar view every 15 seconds, keeps its draft when the server is lost, and never sends a change twice. When the snapshot has another revision, the calendar behind is drawn again from it, by the same code that draws a changed calendar for reading only. So an administrator's change of what the display may show takes effect behind an open panel too, and a revoked pairing takes away the calendar and the panel together.

An **Event**'s details, which a tap on it opens, are the same: a page at its own address, in the same panel, with its calendar behind it from the same reply. They keep their own connection behaviour, which reads the event again every 15 seconds. When the event has changed or is gone, the page is asked for again, and when it may no longer be shown, or the server is lost, the display goes to the calendar. Edit and Delete are links to the pages of those forms, each of which comes with the calendar behind it as well. Nothing is typed into the details, so closing them neither keeps a draft nor discards one.

Closing the panel goes to the calendar view's own address. What was changed in the form is kept in the window's session storage for up to 24 hours, by event, and is there again when the same form opens, which says so; a password is never kept. Cancel, a save, and the event's deletion or restriction discard it. A restriction discards every draft about the event, and so does the deletion of an event or a series from its own form. When the server reports an occurrence missing, its reply does not say whether that occurrence or the whole series is gone, so only the occurrence's draft is discarded. A draft for the entire series then stays for the rest of its 24 hours.

Only what differs from what the server rendered is kept. An untouched field, a date above all, comes from the panel as it is opened now. Fields that say one thing together, as the event type with its times or the recurrence controls, are kept and put back together. When the add form is opened for another date, as from another month or after midnight, a start whose day was typed comes back with its end as both were typed. The draft records that the day was typed, since a form opened for that very day has it as no change. A start whose day nobody changed takes the date the form is opened for, and its end moves by as many days, so that an event over several days keeps its length. Times that make no whole pair are not moved, nor is a last day of the series that would be before its start: the form keeps its own. The panel says which of the three happened.

The calendar behind is blurred with a filter of its own, not with a backdrop filter on what lies over it. The browser keeps the blurred picture and draws it again only when the calendar or the window's size changes. A backdrop filter over the whole screen, or on the panel, was worked out again for each blink of the caret and each letter typed, at about eight times the processor time.

## Considered Options

- **A panel that a script opens in the calendar page.** The browser would fetch the form and put each answer into the page. Rejected because every answer would then need a second path in the browser beside the one without scripts, and the calendar page and the form each have a connection behaviour that would have to run as one.
- **A frame that holds the present page over the calendar.** Rejected because the policy on what the pages may load forbids frames, and focus, Escape, the on-screen keyboard and the idle display would each have to work across two documents.
- **A picture of the calendar kept by the browser.** Rejected because titles that an administrator has since hidden would stay in it.

## Consequences

The reply for an event form or an event's details is as large as its calendar view's besides its own, and opening or closing the panel is a page load, not a change on one page. A calendar view must be able to be drawn as something behind another page: its markup must not rely on being the only `main` or the only heading. Whatever looks for a control in a page has to pass over what is inert.

## Amendment: a form whose wall script does not show it (#417)

The form is served hidden, and the wall script shows it once it has cleared what a disconnection left behind. That script is inline in the panel's page, so its address cannot fail to answer, but it can throw, and an answer to a posted form can stop arriving before the script's end: the service worker hands over only whole pages, and it is not asked about those. The panel then had a heading and no control.

A second inline script, before the form, shows the form in that case (`src/browser/form-fallback.ts`). It waits for `DOMContentLoaded`: the browser has then read the page to its end, so the wall script has run or never will. The wall script takes the fallback's element off the page in the moment it has asked to clear the snapshot, and with it undertakes to show the form. The fallback shows the form only when its element is still there. No time limit is involved but the one for a page that the browser began to leave (below), so a page that arrives slowly, or that waits for another page's lock on the snapshot, is not overtaken. A form that arrived only in part stays hidden, since it could be sent without some of its fields, and the page says so and offers the way back to the calendar. Once the wall script has undertaken to show the form, only a lock on the snapshot that is never granted hides it for good, as before this change.

The fallback works only once its own script has arrived whole and the connection has closed. An answer that is cut inside or before that script, or whose connection stays open while nothing more arrives, still leaves a heading alone.

The fallback sends nothing. What the household then sends is the browser's own post, which the server answers as it does for a browser without scripts. The panel has the draft it gave back count as sent with that post too, when the wall script threw after giving it back. The calendar that says the event was saved then discards the draft, and a form that comes back in its place keeps it. Cancel discards the draft on such a page too.

It runs once, as the page is first read, and never when the page comes back from the back-forward cache. Without scripts the `noscript` style shows the form, as before. The policy of the wall pages names this script by its hash beside the wall script's and allows no other inline script.

Not chosen:

- **A style that shows the form after some seconds.** It needs no script, but a page that arrives slowly would show its form before the snapshot is cleared.
- **Catching errors in the wall script alone.** It covers a throw, and not a script whose end never arrived.
- **A fallback at an address of its own.** The policy would stay as it is, but the fallback could fail to load just as what it stands in for.
- **Serving the form shown, for a script to hide.** The form would be on screen until that script ran, and nothing would show it again after a throw.

## Amendment: a calendar view whose wall script does not show it (#468)

A calendar view is served with its centre hidden for the same reason as an event form, and stayed blank when the wall script failed: in Firefox, in the month, week, day and agenda views. The owner decided that such a page says so and offers to open the calendar again, and shows no calendar. A failed script has not found whether the page is older than a disconnection, and never asks the server again, so the calendar could be one that may no longer be shown, or go out of date without saying so.

The fallback (`src/browser/calendar-fallback.ts`) works as that of an event form does: a script of its own, inline, named by its hash in the policy, which waits for `DOMContentLoaded` and does nothing when the wall script has taken it off the page. The wall script does that as soon as it has asked to keep the page's calendar. It stands in the page's head with a template of the message, so that it is there wherever the page was cut short after that. It takes the calendar and the regions around it off the page, since a region can hold events too, and puts the message in the centre, laid out as the header of the disconnected calendar page. The navigation bar stays. The button is a link to the page's own address.

The wall script says the same itself when it cannot keep the calendar after it undertook to show it, as when the browser refuses the lock. It says so too when the calendar is on screen already, from a page that showed it for reading only: such a page never asks the server again. A lock that is never granted, and a connection that stalls without closing, still leave the page blank.

Firefox ends a page that is still arriving as it begins to leave it, for a pressed link or a reload, tells it so with `beforeunload` and then `DOMContentLoaded`, and keeps it on screen until the next page is there. Nothing has failed then, so the fallback says nothing, unless the browser has not left the page 30 seconds later. This is the one time limit in it. The fallback of an event form flashed its form, or its message, in the same way when its page was left while still arriving (#498), and both now have the one rule of `src/browser/page-read.ts`.

A script that throws once the calendar is on screen leaves it there. A service worker hands over only whole pages, so a page cut short reaches the display only while it has none; otherwise the disconnected calendar page opens.
