# One profile filter per wall display, stored on the server as what it hides

Each paired **Wall display** has one **Profile filter**, stored by the server against the display's pairing as the profiles it hides and whether it hides events with no profile. It is not in the address and not in the browser. It stays as the household moves between months, opens an event and saves a change, it survives a restart, every calendar view applies it, and the **Disconnected calendar snapshot** holds the filtered calendar with the words that say what is hidden. Whenever anything is hidden the calendar says so in words and offers one "Show everyone" control.

Storing what is hidden, and not what is shown, makes a **Household profile** added later shown on every display without anyone changing a filter. The filter is forgotten when the display's pairing is revoked, and a restored household needs fresh pairing ([ADR-0009](0009-backup-encryption-and-recovery.md)), so a restored display starts unfiltered. Changing it needs a paired display and nothing more: it changes what one display shows, not the calendar.

## Considered Options

- **An address parameter.** Rejected because every form round trip and every wall address would have to carry it, and the snapshot could not say truthfully what it hides.
- **Browser storage.** Rejected because it needs JavaScript and the server could not render the filtered calendar.

## Consequences

A filter set on a shared display stays until someone changes it. The line that says what is hidden and "Show everyone" are the safeguard. The filter applies only while the calendar shows full details and the household has a profile, which is when its bar can be shown, so a stored filter never hides events with no way to undo it.
