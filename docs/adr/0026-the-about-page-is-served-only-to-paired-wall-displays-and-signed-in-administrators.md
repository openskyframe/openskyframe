# The About page is served only to paired wall displays and signed-in administrators

The About page shows the running version, the licence, the **Notices** and the address of the source of exactly that version. An **Administrator** is shown that address as a link. A paired **Wall display** shows it as plain text and links to no other site, because a kiosk has no way back from one: the owner ruled so on 2026-12-27. It is served only to a paired **Wall display** and to a signed-in **Administrator**. Every other request is refused: one with no credentials is redirected to sign-in, as the Diagnostics page does, and a wall display that is not paired is answered as it is on every other wall page. This holds whether the request comes from the private LAN or through the hosted preview's tunnel. The owner ruled so on 2026-12-25. The household reaches the server only through a paired wall display or as the administrator, and both are shown the page. So AGPL-3.0's promise to network users, which the page exists to keep, is still kept.

## Considered Options

- **Served with no credentials.** This was spec 91's proposal (#91), and the 2026-12-25 ruling supersedes it. Served that way, the page would be open to anyone who reaches a hosted preview through its tunnel, because the server cannot tell such a request from one on the private LAN.
