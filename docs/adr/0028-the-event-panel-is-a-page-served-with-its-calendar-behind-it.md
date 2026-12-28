# The event panel is a page of its own address, served with its calendar behind it

Adding, editing and deleting an **Event** open on the **Wall display** as a panel over the calendar they were opened from. The panel is still the page it was, at its own address. The server draws the calendar view the page leads back to into the same reply, after the form, inert and hidden from assistive technology, and the stylesheet lays the form over it when the browser runs scripts. Without scripts the calendar is not displayed, and the page is the one there was before.

Every answer to an event form is a whole page: a refused save, a wrong administrator password, a conflict, the review of a series edit. Each of them has the calendar behind it for the same reason the first page has, with nothing in the browser that has to put it there. The form keeps its connection behaviour: it asks for the snapshot of its calendar view every 15 seconds, keeps its draft when the server is lost, and never sends a change twice. When the snapshot has another revision, the calendar behind is drawn again from it, by the same code that draws a changed calendar for reading only. So an administrator's change of what the display may show takes effect behind an open panel too, and a revoked pairing takes away the calendar and the panel together.

Closing the panel goes to the calendar view's own address. What was changed in the form is kept in the window's session storage for up to 24 hours, by event, and is there again when the same form opens, which says so; a password is never kept. Cancel, a save, and the event's deletion or restriction discard it.

Only what differs from what the server rendered is kept. An untouched field, a date above all, comes from the panel as it is opened now. Fields that say one thing together, as the event type with its times or the recurrence controls, are kept and put back together. When the add form is opened for another date, as from another month or after midnight, a start whose day was typed comes back with its end as both were typed. The draft records that the day was typed, since a form opened for that very day has it as no change. A start whose day nobody changed takes the date the form is opened for, and its end moves by as many days, so that an event over several days keeps its length. Times that make no whole pair are not moved, nor is a last day of the series that would be before its start: the form keeps its own. The panel says which of the three happened.

The calendar behind is blurred with a filter of its own, not with a backdrop filter on what lies over it. The browser keeps the blurred picture and draws it again only when the calendar or the window's size changes. A backdrop filter over the whole screen, or on the panel, was worked out again for each blink of the caret and each letter typed, at about eight times the processor time.

## Considered Options

- **A panel that a script opens in the calendar page.** The browser would fetch the form and put each answer into the page. Rejected because every answer would then need a second path in the browser beside the one without scripts, and the calendar page and the form each have a connection behaviour that would have to run as one.
- **A frame that holds the present page over the calendar.** Rejected because the policy on what the pages may load forbids frames, and focus, Escape, the on-screen keyboard and the idle display would each have to work across two documents.
- **A picture of the calendar kept by the browser.** Rejected because titles that an administrator has since hidden would stay in it.

## Consequences

An event form's reply is as large as its calendar view's besides its own, and opening or closing the panel is a page load, not a change on one page. A calendar view must be able to be drawn as something behind another page: its markup must not rely on being the only `main` or the only heading. Whatever looks for a control in a page has to pass over what is inert.
