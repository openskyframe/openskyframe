# Doorbell overlays preserve work in progress

The administrator opts in by mapping a doorbell press source to an approved camera. Manual camera access alone does not enable automatic overlays. When a mapped doorbell rings during normal viewing, the wall display opens the camera overlay. If an editor or protected screen is open, show a small tappable notice and keep the current screen and work in progress intact.

The overlay is immediately dismissible and defaults to a 30-second timeout, which the administrator can change. Repeated presses from the same doorbell while its overlay is open leave the original timeout in effect. If the camera stream fails, show a brief “Doorbell rang · Camera unavailable” notice and keep the underlying screen usable.

If a different mapped doorbell rings while a camera is already open in a doorbell overlay, display both feeds side by side. Each feed has its own timeout and dismiss control. When one closes, the remaining feed expands. If a third doorbell rings, keep both feeds open and show a notice that lets the person at the wall choose which feed to replace.

Open overlays only for new presses received while the display is connected. A doorbell press respects the display's sleep or blanking state and does not wake it.

Each doorbell camera opens muted. A person can deliberately unmute a feed. Unmuting one feed mutes the other when both are open. A new view starts muted regardless of the previous view's audio state.
