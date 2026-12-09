# Linux deployment and release validation

For v0.1, name one supported Linux distribution release for the native server and client. Use the same release on AMD64 and ARM64 if validation passes. Verify the supported Compose/browser kiosk, packaged Linux client, and container-free installation paths on both architectures. Also test at least one mixed-architecture server and wall display pair over the LAN. Choose the supported distribution release after hardware validation.

The wall display accepts a manually entered server URL and shows a pairing code. After pairing it saves the server URL for reconnecting after restart. Automatic server discovery is deferred.

The server starts at boot after installation. Automatic kiosk launch is an explicit display setup option. Deployment-specific update commands are sufficient if they enforce the same backup, write pause, and rollback rules across supported installation paths.

## Amendment: one update command for every installation path (#90)

The last sentence above, that deployment-specific update commands are sufficient, no longer holds. Updates go through one update command (#279), the same on every installation path. It holds the order of an update's steps and decides, at each step, what happens next, including rolling back.

Each installation path ships an update script that asks the update command for each next part of the install step and performs it with that path's own tools. The install step has four parts: stop the server, install a given version, start it and wait for its health, and check its health.

Until an update completes, the Compose path keeps the previous image and the native path keeps the previous package, so that a rollback can install it again.

The hosted preview is a development deployment, not an installation path. It is updated by redeploying after a backup.
