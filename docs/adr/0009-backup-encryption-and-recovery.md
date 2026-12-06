# Encrypt household backups and issue fresh integration credentials on restore

OpenSkyframe runs an automatic nightly backup and retains the seven most recent successful scheduled backups. A failed run is visible in administration and leaves the previous successful backups available. Backups are encrypted by default because household data is private. The administrator saves a separate recovery key that can restore a backup on a fresh server.

The default backup destination is a local directory on the server. The administrator can choose another mounted destination, such as an external drive or network share. A household can copy the encrypted archive to Google Drive and download it before restoring. OpenSkyframe writes to the local or mounted destination in v0.1, and the Google Drive copy is managed separately.

If a configured destination is unavailable, report a failure, keep the last successful backup visible, and wait for the configured destination. If the server was off at backup time, run one catch-up backup on startup even if it missed several scheduled runs.

Backups preserve household data and integration settings. A restored installation requires reauthorizing Google and Home Assistant and pairing displays again. This gives the restored installation fresh credentials.

Restored Google Calendar edits remain held for administrator review after the original account is reauthorized. Refresh Google's current state before reviewing edits from the archive so they cannot replay automatically against changes that happened after the backup.

Backup setup offers an administrator a check that their saved recovery key opens an archive while the live household continues running.

Before an administrator-initiated update that can change stored data, OpenSkyframe requires a successful pre-update backup. If the backup fails, the existing version keeps running and administration shows the failure.

Pause household writes during an update that can change stored data. If migration or the updated version's health check fails, restore the previous version together with its pre-update data before resuming writes.

Keep a temporary, access-restricted rollback copy on the server in addition to the encrypted backup. Automatic rollback uses this copy while the administrator keeps the backup recovery key offline. Remove the temporary copy after the update or rollback is verified.
