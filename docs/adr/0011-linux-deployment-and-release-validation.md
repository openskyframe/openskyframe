# Linux deployment and release validation

For v0.1, name one supported Linux distribution release for the native server and client. Use the same release on AMD64 and ARM64 if validation passes. Verify the supported Compose/browser kiosk, packaged Linux client, and container-free installation paths on both architectures. Also test at least one mixed-architecture server and wall display pair over the LAN. Choose the supported distribution release after hardware validation.

The wall display accepts a manually entered server URL and shows a pairing code. After pairing it saves the server URL for reconnecting after restart. Automatic server discovery is deferred.

The server starts at boot after installation. Automatic kiosk launch is an explicit display setup option. Deployment-specific update commands are sufficient if they enforce the same backup, write pause, and rollback rules across supported installation paths.

## Amendment: one update command for every installation path (#90)

The last sentence above, that deployment-specific update commands are sufficient, no longer holds. Updates go through one update command (#279), the same on every installation path. It holds the order of an update's steps and decides, at each step, what happens next, including rolling back.

Each installation path ships an update script that asks the update command for each next part of the install step and performs it with that path's own tools. The install step has four parts: stop the server, install a given version, start it and wait for its health, and check its health.

Until an update completes, the Compose path keeps the previous image and the native path keeps the previous package, so that a rollback can install it again.

The hosted preview is a development deployment, not an installation path. It is updated by redeploying after a backup.

## Amendment: the packaged client hands its saved address to the wall page (#305)

The second paragraph above still holds for a browser: on the connect page the household enters the server URL itself. It has one narrow exception. The packaged client's setup screen asks for the server's HTTPS address, verifies the server's certificate and saves the address. It then opens the wall page with that address in the URL fragment, `/wall#connect=<address>`. The wall page's script fills in the server URL and submits the connect form from the page itself only when the fragment names exactly the address the page was opened from. Any other fragment, or none, leaves the connect page waiting for the household to enter the address.

A handover is remembered for the browser session, in the page's session storage, so that it outlives the first load. When a pairing code expires or the display pairing is revoked, the wall display goes back to the bare `/wall` address, which carries no fragment. In the same session, the connect page there connects with the remembered address in the same way, and the page of an expired code asks for a new one (#310), so the wall display shows a new pairing code without the address being entered on the touchscreen. It does so only while the remembered address is still exactly the address the page was opened from. A connect page shown again straight after one that submitted itself waits for the household, so that a browser that keeps no cookie does not submit over and over. Session storage ends with the browser window, and the packaged client hands the address over again at every launch.

The household has already entered and checked the address on the setup screen, so asking again on the touchscreen added nothing. The alternatives were worse. The client could send the connect request itself and copy the pairing cookie into Firefox, but that gets around the check that a connect request comes from the server's own pages. Driving Firefox over a remote-control port would leave that port open to the paired profile.

The trade-off: any link that carries this fragment makes a browser request a pairing code without the household confirming the address, then and again whenever that browser window is back at the connect page. This is accepted. The address handed over must be the page's own, so the browser can only pair with the server it already opened. The connect request still comes from the server's own page. The server is unchanged, and the fragment never reaches it. A wall display is paired only when an administrator enters the pairing code it shows.
