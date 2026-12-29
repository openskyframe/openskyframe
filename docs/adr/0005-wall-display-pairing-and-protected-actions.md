# Wall displays pair through protected administration

A new wall display shows a short-lived, single-use pairing code. In an already signed-in admin session, the administrator chooses the display that shows that code from the list of displays waiting to pair, or types the code. Either way the approval names one display, whose code has not expired or been used. Anyone who can reach the server can put a display in that list, so the list shows each code in full for the administrator to compare with the wall, and being listed gives a display no access. At most 10 waiting displays are listed, so that a flood of requests cannot bury the page; the code of one that is not listed can still be typed. Pairing grants access specific to that display, which the administrator can revoke from another device.

The optional wall PIN unlocks local layout changes. Resolving a sync conflict and changing calendar permissions require an administrator session authenticated with the administrator password.

Editing or deleting an entire series at a wall display requires the administrator password for that one action and creates no administrator session on the wall display. An administrator session left on a shared wall display would stay usable by anyone in the household for the rest of its lifetime, which defeats the purpose of requiring the password holder's approval.

Anyone at a wall-editable calendar can create a new series. Turning an existing event into a series, or changing or removing a series' recurrence rule, is a series edit and requires the administrator password.

The password is sent together with the change and is checked only on the action that saves, after the scope (occurrence or entire series) is already on screen. For a series edit that saves directly, it is entered in the editor itself. When a series edit needs a review of unmatched exceptions, the password is asked for on the review step, and one entered in the editor is neither checked nor kept. Deleting a series asks for the password on its confirmation. The password is never sent back to the wall display. A wrong password saves nothing and leaves the person's work in progress intact.

Wrong passwords at the wall are limited per wall display, so repeated failures at one wall display cannot lock the administrator out of signing in elsewhere. The limit at a wall display does not outlast a server restart, and a correct password clears it. The limit at the administrator sign-in page is a separate decision: see [wrong passwords at sign-in](0019-wrong-passwords-at-sign-in-counted-per-recognized-browser.md).
