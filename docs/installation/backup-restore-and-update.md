# Backups, restore, updates and recovery

This is what the **Administrator** of an OpenSkyframe server does to keep the **Household**'s data safe and the server up to date: set up backups and keep the **Recovery key**, choose where **Backup archives** go, copy an archive off the server, restore it onto a fresh server, reset a forgotten administrator password, open an archive without OpenSkyframe, update, end an update that did not finish, and read the health reply and the **Diagnostics report**.

It covers the two installation paths that run the server: the **Compose path**, a private-LAN installation from the Compose definition in [`packaging/compose`](../../packaging/compose/compose.yaml), and the **native server path**, the `openskyframe` package for Debian 13. The update sequence, the restore and the health and diagnostics commands are the same on both. What differs is how you run the server's command and the update script you run as root:

| | Compose path | Native server path |
| --- | --- | --- |
| Where you run commands | as root, in the installation directory that holds `compose.yaml` and `.env` | as root, anywhere |
| The server's command, with the server running | `docker compose exec openskyframe node src/command.ts <command>` | `openskyframe <command>` |
| The server's command, with the server stopped | `docker compose run --rm --no-deps openskyframe node src/command.ts <command>` | `openskyframe <command>` |
| The update script | `sh update.sh <version>` | `openskyframe-update <package file>` |
| The data directory | `/var/lib/openskyframe/household`, in the `household` data volume | `/var/lib/openskyframe` |

The hosted preview is a development deployment, not an installation path. Before redeploying it, choose **Back up now** in administration; this page has no procedure for it.

The commands below read shell variables that you set first, in the same shell:

- `archive`: the file name of a backup archive, such as `archive=openskyframe-scheduled-2026-12-24T03-00-00.000Z.sqlite3.gz.age`;
- `backup_dir`: a mounted directory for backup archives, such as `backup_dir=/media/openskyframe-backups`;
- `address`: the server's LAN address, an IP address or a host name, such as `address=192.168.1.20`;
- `version` (Compose path): the version to update to, such as `version=0.2.0`;
- `package` and `installed_package` (native server path): the package file of the version to update to, and of the version installed now, such as `package=openskyframe_0.2.0_amd64.deb`.

Every command block on this page is run as written by the continuous integration check of its path, against a build of that path, and the stock-tool procedure by the application tests.

## Set up backups and keep the recovery key

Backups are off until you set them up, and an update cannot start without them, because it needs a **Pre-update backup**. In administration, under **Backups**:

1. Choose **Set up backups**. The next page shows the recovery key once, beginning `AGE-SECRET-KEY-1`, and its fingerprint.
2. Save the recovery key off the server, such as in a password manager or on a printed page kept at home. OpenSkyframe keeps only its public half, which writes backup archives and cannot open them. Without the recovery key no backup archive can be opened, by you or by anyone else.
3. Type the recovery key back from where you saved it and choose **Confirm recovery key**. Nothing is stored until you do.

From then on the server writes a **Scheduled backup** at 03:00 each day in the household timezone, and one **Catch-up backup** when it starts after missing that time. It keeps the seven most recent scheduled backups and, counted apart, the three most recent backups written by **Back up now** or before an update. **Back up now** writes one at once. A failed backup is shown at the top of administration, and the earlier archives stay.

Every archive is listed with the fingerprint of the recovery key that opens it. To check that the key you saved is the right one, type it under **Check your recovery key**: it is tried against the newest archive and not kept. **Replace recovery key** sets up a new one; archives written before keep needing the old one, so keep the old key for as long as they are held.

## Where backup archives go

Unless you choose another **Backup destination**, archives go to `backups` in the data directory: `/var/lib/openskyframe/household/backups` in the data volume on the Compose path, `/var/lib/openskyframe/backups` on the native server path. That is the disk the household data is on, so they do not survive the loss of that disk. Copy them off the server (below), or write them to a mounted drive or share.

To write them to a mounted directory, mount it, then on the Compose path, in the installation directory:

<!-- run by: compose use-destination -->
```sh
install -d -o 1000 -g 1000 -m 0700 "$backup_dir"
printf 'COMPOSE_FILE=compose.yaml:backup-destination.yaml\nOPENSKYFRAME_BACKUP_DIR=%s\n' "$backup_dir" >>.env
docker compose up --detach --wait openskyframe
```

The directory belongs to the container's account, user 1000, and the server writes there through [`backup-destination.yaml`](../../packaging/compose/backup-destination.yaml). On the native server path:

<!-- run by: native use-destination -->
```sh
install -d -o openskyframe -g openskyframe -m 0700 "$backup_dir"
echo "OPENSKYFRAME_BACKUP_DESTINATION=$backup_dir" >>/etc/openskyframe/openskyframe.env
openskyframe-setup "$address"
```

`openskyframe-setup`, run again, changes no certificate and lets the service write to the directory.

Then, while the directory is mounted, choose **Use this destination** in the Backups section of administration. That writes a marker file there, and from then on a backup runs only while the marker is present: while the drive or share is not mounted, administration says the destination is not available, nothing is written to the disk beneath the mount point, and backups are tried again every 15 minutes. Archives already written to the earlier destination stay where they were.

## Copy a backup archive off the server

An archive is one file, named `openskyframe-<kind>-<time>.sqlite3.gz.age`, where the kind is `scheduled`, `on-demand` or `pre-update` and the time is in UTC. It is encrypted to your recovery key, so it is safe to keep anywhere, a USB drive, another computer or a cloud drive, as long as the recovery key is kept apart from it.

In a backup destination of your own, the archives are files in that directory: copy them with any tool. From the data directory on the Compose path, list the archives and copy one into the installation directory:

<!-- run by: compose copy-off -->
```sh
docker compose exec openskyframe ls /var/lib/openskyframe/household/backups
docker compose cp "openskyframe:/var/lib/openskyframe/household/backups/$archive" .
```

On the native server path, into the current directory:

<!-- run by: native copy-off -->
```sh
ls /var/lib/openskyframe/backups
install -m 0600 "/var/lib/openskyframe/backups/$archive" .
```

Then move the file to another machine, with `scp` or a removable drive.

## Restore onto a fresh server

A **Restore** puts the household's data back from a backup archive, with the recovery key. It refuses while a server is running on the data directory or an update is unfinished, and it changes nothing until it has opened and checked the whole archive. Restore with the same version of OpenSkyframe that wrote the archive or a later one: a later version migrates the restored data to its own schema version, and an earlier one refuses an archive newer than it supports.

What comes back: the calendar, its events and series, the lists, meals, chores, profiles and wall layouts, the household timezone, the administrator password, the wall PIN, each integration's settings, and backups set up with the same recovery key.

What does not come back, and what to do about each:

- **Display pairings.** No wall display is paired with the restored server. Each one shows a new pairing code by itself once it reaches the server: approve each under **Wall displays**, and set its theme and effects again.
- **Integration credentials, and the key file of the integration secret store.** An archive holds no integration's access, and the store's key file is never in an archive. Authorize each integration again; its settings come back from the archive, so you do not enter them again.
- **The TLS certificate and its key**, and the certificate authority that issued them. Issue a certificate on the fresh server, as below. Then trust its new certificate authority file, `ca.pem`, on the administrator's devices, and choose it on each packaged client's setup screen (`openskyframe-client --setup`, or `sudo openskyframe-client-kiosk-setup` on a kiosk) with the server's address.
- **The installation's own records**: its backup runs, update records, recovery key checks and backup destination confirmation. To keep using a backup destination, choose **Use this destination** again. Every browser signs in again.

The administrator password that comes back is the one the household had when the archive was made. An archive made before the password was changed brings the old password back, even one that was changed because someone else knew it: after restoring such an archive, sign in with the old password and change it again in Household administration. Choose **Back up now** after a change, so that the newest archive holds the new password. A change of the password leaves the recovery key as it is, and every archive opens with it as before.

The recovery key is asked for at the prompt; type or paste it and press Enter. It is never given as an argument, where other accounts and the shell's history could see it. The restore gives up when the key is not given within 15 minutes, counted from the prompt and not from the last key, and for piped input too. On the Compose path, a terminal that is closed at the prompt leaves the restore's container running, and it holds the data directory for up to 15 minutes: until then the server does not start and another restore is refused, unless you [remove the container](#reset-a-forgotten-administrator-password).

### On the Compose path

Install the Compose path on the fresh server with the version to restore with, as [`compose.yaml`](../../packaging/compose/compose.yaml) says, but do not start the server: copy the files and `.env`, and make the certificate directory. Issue the certificate authority and the server certificate:

<!-- run by: compose issue-certificate -->
```sh
docker compose run --rm certificate-setup set-up-certificates "$address"
```

Copy the archive into the installation directory, then restore it and start the server:

<!-- run by: compose restore -->
```sh
chown 1000:1000 "$archive"
docker compose run --rm --no-deps --volume "$PWD/$archive:/run/openskyframe-restore/$archive:ro" openskyframe node src/command.ts restore "/run/openskyframe-restore/$archive"
docker compose up --detach --wait openskyframe
```

### On the native server path

Install the package on the fresh server, with `apt install` as for any installation, but do not run `openskyframe-setup` yet. Copy the archive to the server, then restore it, and issue the certificate authority and the server certificate and start the server with `openskyframe-setup`:

<!-- run by: native restore -->
```sh
install -o openskyframe -g openskyframe -m 0600 "$archive" /var/lib/openskyframe/
openskyframe restore "/var/lib/openskyframe/$archive"
rm "/var/lib/openskyframe/$archive"
openskyframe-setup "$address"
```

### After the restore

Sign in with the administrator password the household had when the archive was made, or [reset it](#reset-a-forgotten-administrator-password) if it is forgotten. Administration says that the household was restored, from which archive and when, until you dismiss the notice. Then pair the wall displays and authorize the integrations again, and check the recovery key.

If the fresh server was already started, stop it first, with `docker compose stop openskyframe` or `systemctl stop openskyframe`. If it already has a household, the restore refuses to replace it unless `--replace-household` follows the archive's name; the household that was there is then set aside, owner-only, under a dated name in the data directory.

## Reset a forgotten administrator password

When nobody knows the administrator password any more, whoever can run commands on the server as its administrator sets a new one. The server is stopped for it, and the wall displays show the disconnected calendar until it has started again. If an update is unfinished, finish it first.

The command asks for the new password twice and shows neither. The rule is the one of administration: 15 to 256 characters, and a space at the start or the end counts. Never write the password into the command itself, where other accounts and the shell's history could see it. Run the lines one at a time, so that none of them is taken for the password. On the Compose path, in the installation directory:

<!-- run by: compose reset-administrator-password -->
```sh
docker compose stop openskyframe
docker compose run --rm --no-deps openskyframe node src/command.ts reset-administrator-password
docker compose up --detach --wait openskyframe
```

On the native server path:

<!-- run by: native reset-administrator-password -->
```sh
systemctl stop openskyframe
openskyframe reset-administrator-password
systemctl start openskyframe
```

When the command refuses, it says why and the old password stays in force: run it again, or start the server as it was. A script can give the password as one line on the command's standard input, where it is asked for once.

The command gives up when a line is not given within 15 minutes. The time starts again at each prompt, not at each key, and applies to piped input too. On the Compose path, a terminal that is closed at the prompt, or a lost SSH connection, leaves its container running until then. It does not keep the server from starting, and you can run the command again at once. To remove the container sooner, find its name with `docker ps --filter label=com.docker.compose.oneoff=True`, where it ends in `-run-` and a code, and give it to `docker rm --force`. If a terminal no longer shows what you type after the command was killed, type `stty sane`, or `reset`, and press Enter.

Then sign in with the new password. Everyone who was signed in to administration has to sign in again, and a wait after too many wrong passwords is over. Everything else is as it was: the calendar, the wall PIN, the paired wall displays, the backup setup and the recovery key, which opens the same archives as before.

An archive made before the reset still brings the forgotten password back when it is restored. Choose **Back up now** once you are signed in, so that the newest archive holds the new one. After a restore of an older archive, reset the password in the same way.

## Open a backup archive without OpenSkyframe

An archive is a file in [version 1 of the age format](https://age-encryption.org/v1), encrypted to the recovery key, holding the household database compressed with gzip. So a stock age tool, such as `age` from your distribution, and `gunzip` open it with no OpenSkyframe installed. In the directory that holds the archive:

<!-- run by: stock-tool open -->
```sh
(umask 077 && cat >recovery-key.txt)
age --decrypt --identity recovery-key.txt --output household.sqlite3.gz "$archive"
rm recovery-key.txt
gunzip household.sqlite3.gz
```

The first command waits for the recovery key: paste it, press Enter, then Ctrl+D. The second writes the compressed database, and the last leaves `household.sqlite3`, a SQLite 3 database that any SQLite program opens. It holds the household's data with no wall display's or integration's access in it, unencrypted: keep it private, and delete it when you are done.

OpenSkyframe's own `open-archive <backup archive> <output file>` command does the same, and checks the archive whole as it opens it.

## Update

An update is run with the update script of the path, as root, once backups are set up. It asks the **Update command** what to do next, one part at a time, and does it with the path's own tools. On the Compose path, in the installation directory:

<!-- run by: compose update -->
```sh
sh update.sh "$version"
```

On the native server path, the first update also needs the installed version's package, so that a rollback can install it again:

<!-- run by: native update-first -->
```sh
openskyframe-update "$package" "$installed_package"
```

Later updates need the new version's package alone, since the script keeps the installed version's package:

<!-- run by: native update -->
```sh
openskyframe-update "$package"
```

Do not install a newer package directly with `apt install` or `dpkg -i`: that restarts the server on the new version at once, with no backup taken and nothing to roll back to.

The update stops the server; writes the pre-update backup, keeps a **Rollback copy** of the household database and places the **Update hold**, with the version being left; installs the new version and starts it, which runs its migrations; checks its health, expecting the new version and its schema version; and completes the update, removing the rollback copy and the hold. While the hold is in place, changes to the household are paused.

When something fails, the update says so in its last line, exits with a non-zero status, and leaves a version running:

- **Not started.** When the pre-update backup cannot be written, there is not enough free space, or the household database fails its integrity check, nothing is changed and the version that was installed is started again.
- **Rolled back.** When the new version cannot be installed, does not start, a migration fails or its health check fails, the new version is stopped, the previous one installed again, the rollback copy put back as the household database, and the previous version started. The household's data is as it was before the update.

Administration's **Updates** section says how the last update ended, and why one was not started or was rolled back.

## Finish or roll back an unfinished update

A power cut, or an update script that was stopped, can leave an update unfinished. The update hold stays in place: the server, if it runs, refuses every change to the household, and administration says that an update is unfinished.

Run the update script again with the same version or package. It goes on from where the update stood, recorded in `update-progress.json` in the data directory, and completes it or rolls it back as above.

When the update script says instead that an update is unfinished and must be ended with `complete-update` or `roll-back-update`, because no record says where it stood, end it by hand. The Diagnostics report's **Installation** section names the version installed.

When the new version is installed and its health check passes, complete the update with it. On the Compose path:

<!-- run by: compose complete-update -->
```sh
docker compose exec openskyframe node src/command.ts complete-update
```

On the native server path:

<!-- run by: native complete-update -->
```sh
openskyframe complete-update
```

Otherwise, roll it back with the version being left installed. On the Compose path, set `OPENSKYFRAME_VERSION` in `.env` to the version being left, which administration names, then:

<!-- run by: compose roll-back-update -->
```sh
docker compose stop openskyframe
docker compose run --rm --no-deps openskyframe node src/command.ts roll-back-update --reason update-interrupted
docker compose up --detach --wait openskyframe
```

On the native server path, once that version's package is installed again (the update script keeps it in `/var/cache/openskyframe/packages` until the update is completed):

<!-- run by: native roll-back-update -->
```sh
systemctl stop openskyframe
openskyframe roll-back-update --reason update-interrupted
systemctl start openskyframe
```

The rollback puts the rollback copy back as the household database, records the update as rolled back because it was interrupted, and removes the hold. It needs no recovery key.

## Read the health reply

The server answers `/health` over HTTPS without a sign-in, with a JSON reply that holds no household data. A failing server answers with status 503, a working one with 200:

- `status`: `working`, or `failing` when the household database cannot be read or fails its quick check;
- `version` and, when the build supplied it, `buildIdentity`, the commit it was built from;
- `schemaVersion`: the **Schema version** of the household database;
- `writes`: `accepted`, or `paused` while an update is under way or unfinished;
- `backups`: `working`, `failing` when the last backup run failed, as runs do while the backup destination is not available, or `not-set-up`.

The health command asks the running server from its own shell, and exits with status 0 and one line, such as `OpenSkyframe 0.2.0 is working, at schema version 24.`, or with status 1 and the reason. On the Compose path:

<!-- run by: compose health -->
```sh
docker compose exec openskyframe node src/command.ts health
```

On the native server path:

<!-- run by: native health -->
```sh
openskyframe health
```

## Read the diagnostics report

The Diagnostics report is a plain text account of the installation that holds no household content and no secret, to read or to share when asking for help. Download it from **Diagnostics** in administration, or print it from the server's shell, which works even when the server does not start. On the Compose path:

<!-- run by: compose diagnostics -->
```sh
docker compose run --rm --no-deps openskyframe node src/command.ts diagnostics
```

On the native server path:

<!-- run by: native diagnostics -->
```sh
openskyframe diagnostics
```

Its sections:

- **Installation**: the application version, the build identity, the schema version of the household database and the newest one this version supports, the Node.js version, the operating system and architecture, and how long the server has run.
- **Household**: the household timezone, how many events and series it holds, and how many wall displays are paired.
- **Backups**: whether backups are set up and working, whether a backup destination is configured and available, the last successful backup, and the last check of the recovery key.
- **Recent backup runs**: each run's kind, times, outcome and the reason a run failed.
- **Last update**: whether an update is unfinished or under way, at which stage and to which version, and how the last update ended, with its versions and reason.
- **Last restore**: when the household was last restored, and when its archive was made.
- **Migrations applied**: each migration the household database has received, by number and name.

When the household database is newer than the version installed supports, the report says so at the top and the command exits with status 1: install that version or a later one.
