# Linux deployment and release validation

For v0.1, name one supported Linux distribution release for the native server and client. Use the same release on AMD64 and ARM64 if validation passes. Verify the supported Compose/browser kiosk, packaged Linux client, and container-free installation paths on both architectures. Also test at least one mixed-architecture server and wall display pair over the LAN. Choose the supported distribution release after hardware validation.

The wall display accepts a manually entered server URL and shows a pairing code. After pairing it saves the server URL for reconnecting after restart. Automatic server discovery is deferred.

The server starts at boot after installation. Automatic kiosk launch is an explicit display setup option. Deployment-specific update commands are sufficient if they enforce the same backup, write pause, and rollback rules across supported installation paths.
