# Doorbell overlays preserve work in progress

The administrator opts in by mapping a doorbell press source to an approved camera. Manual camera access alone does not enable automatic overlays. When a mapped doorbell rings during normal viewing, the wall display opens the camera overlay. If an editor or protected screen is open, show a small tappable notice and keep the current screen and work in progress intact.

The overlay is immediately dismissible and defaults to a 30-second timeout, which the administrator can change. Repeated presses from the same doorbell while its overlay is open leave the original timeout in effect. If the camera stream fails, show a brief “Doorbell rang · Camera unavailable” notice and keep the underlying screen usable.

If a different mapped doorbell rings while a camera is already open in a doorbell overlay, display both feeds side by side. Each feed has its own timeout and dismiss control. When one closes, the remaining feed expands. If a third doorbell rings, keep both feeds open and show a notice that lets the person at the wall choose which feed to replace.

Open overlays only for new presses received while the display is connected. A doorbell press respects the display's sleep or blanking state and does not wake it. A **Screensaver** counts as neither sleep nor blanking: the display is still showing its calendar's page, under a picture, so a mapped press ends the screensaver and is handled as on that page (amended by spec #358).

Each doorbell camera opens muted. A person can deliberately unmute a feed. Unmuting one feed mutes the other when both are open. A new view starts muted regardless of the previous view's audio state.

## Amendment: camera feeds are silent in v0.1 (#223)

The paragraph above on muting does not apply in v0.1. The owner ruled that camera feeds carry no sound in v0.1: the wall display shows a camera's pictures only, in the gallery, the live view and the doorbell overlay, and shows no mute or unmute control. The overlay's mute rules, which #220 and #222 built and test, stay as written for a later release whose feeds carry sound, and have no visible effect until then.

A feed with sound would need a transport that passes through the OpenSkyframe server, uses no bundled third-party browser library, and loosens the wall pages' Content-Security-Policy by at most a same-origin media source. The ruling was made before the camera spike, #216, reported whether any transport meets those constraints, so v0.1 does not wait on that answer or take on its cost. Choosing a sound-carrying transport later needs its own ruling and a new amendment here.
