# Appearance belongs to a wall display and travels in the snapshot reply

Each paired **Wall display** has its own **Appearance**, its **Theme** and its **Effects: Full/Reduced**, and only the **Administrator** sets it, in Household administration. It is stored on that display's pairing row (`wall_display`, by the migration "wall display appearance"), so revoking a display deletes its appearance with it, and a newly paired display starts light with full effects. Every page the server sends to a paired display states the appearance on its root element (`data-theme`, `data-effects`), and the snapshot reply carries it as one key, `appearance`, so an open page takes a change at its next check with the server and the **Disconnected calendar snapshot** keeps it while the server is unreachable.

A kiosk browser offers the household no way to set its own preferences, which is why the choice is the administrator's and per display: two wall displays in different rooms may want different appearances, and a household member at the wall cannot change one by accident.

These rules follow:

- A paired display ignores its browser's colour-scheme preference: its theme is the one the administrator chose. It still honours the browser's reduced-motion and reduced-transparency preferences, and forced colours: a browser that asks for less motion or transparency gets the opaque, still rendering whatever the appearance says. Pages that belong to no paired display (claiming, signing in, Household administration, connecting and pairing) follow the browser.
- A snapshot reply, or a kept snapshot, without the `appearance` key means light with full effects. The reply's version stays 1; a present but unknown appearance is refused like any other bad field.
- An expired or cleared snapshot follows the browser: the disconnected calendar page removes the stated appearance when it says "Connection lost".
- While the disconnected calendar page says "Reconnecting" it keeps the display's appearance until it navigates away, so a dark display does not flash bright on its way back to the live calendar.
- Every new colour needs a dark value: it is declared through the theme declarations in `src/design-tokens.ts`, which put it in the browser-preference block and in both stated-theme blocks, and the fast test fails on a colour declared for one theme only.

This was built by spec #80 (#123, #124).

## Considered options

- **Follow the browser's preferences only.** No storage and no migration, but a kiosk browser has no setting the household can reach, so a wall display in a dark room would stay a bright rectangle. Not chosen.
- **One appearance for the whole household.** Simpler to store, but wall displays in different rooms and light may need different themes. Not chosen.
- **Set from the wall display itself.** Anyone at the wall could change it, and a pairing that is revoked and made again would not be the administrator's choice. Not chosen: appearance is a setting, and settings are the administrator's (ADR-0005).
- **A separate request for the appearance.** An open page would need a second poll, and the disconnected calendar page could not fetch it. Not chosen: the snapshot reply already reaches every open page and is what the service worker keeps.

## Consequences

- The migration "wall display appearance" is one-way (ADR-0015): a server without it refuses a household database it has opened. Its number follows the order in which specs land on main: 7 on spec #80's branch, 9 on spec #81's, after household profiles (7) and integration secrets (8) and before the wall layout (10) and its regions (11), and higher again once spec #79's later migrations have landed.
- A colour added without a dark value leaves a display set to dark in the light colour, so the profile palette of household profiles must be declared through the theme declarations when it arrives.
- A later spec that builds or keeps snapshot replies keeps the `appearance` key, and a page that replaces the month view carries its stated appearance into what it keeps.
