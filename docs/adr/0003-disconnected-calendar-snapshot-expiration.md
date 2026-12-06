# Disconnected calendar snapshots expire after 24 hours

A wall display that loses contact with the local server shows its last authorized calendar snapshot in read-only mode with the last refresh time and a disconnected indicator. The display clears the snapshot 24 hours after the last authorized refresh and shows the connection-loss screen. This limits how long previously visible details can remain on the wall when a privacy change cannot reach a disconnected display.

A restart preserves the snapshot's original expiry time. A display that cannot establish that its snapshot is still valid shows the connection-loss screen.

On reconnect, clear the previous snapshot and verify current permissions before showing a refreshed calendar or accepting edits. If the display's access has been revoked, clear the snapshot and show the pairing screen.
