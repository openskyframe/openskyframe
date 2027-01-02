# OpenSkyframe

OpenSkyframe is a self-hosted family calendar for a shared wall display. The first checkpoint starts with setting up the household administrator on a private LAN. The [administrator guide](docs/guides/administrator-guide.md) takes an installed server to a working household. See the [product requirements](docs/product/PRD.md) and [first-run decision](docs/adr/0006-first-run-administration-on-a-private-lan.md).

## Claim the first administrator

The supported runtime is the one Node.js 24 version pinned in [`.node-version`](.node-version), which the runtime image and the native server package carry. Running from source on Node.js 22.18 or later is a development configuration, not a supported installation. The server and every command refuse to run on a Node.js version outside `>=22.18.0 <25`, naming the version found and that range, before they read a setting or open the household's data ([ADR-0016](docs/adr/0016-supported-node-versions-are-pinned-and-bounded.md)). A Node.js too old to load the server's TypeScript sources fails in Node's own module loader before the check runs, with Node's error instead of that message, and never opens the household's data either. The server uses Node's built-in HTTPS and SQLite support and runs without installing npm packages. Its first line at start is its version.

Provide a TLS certificate and key for the LAN address that a browser will open. If you already have a trusted certificate for that address, use it in the start command below. Otherwise, issue a private certificate authority and a server certificate for the server's LAN address (an IP address or a host name) with the certificate setup command, which runs `openssl` and needs it on the `PATH`:

```bash
server_ip=192.168.1.25
export OPENSKYFRAME_TLS_CERT=.openskyframe-tls/server.pem
export OPENSKYFRAME_TLS_KEY=.openskyframe-tls/server.key
export OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR=.openskyframe-certificate-authority
node src/command.ts set-up-certificates "$server_ip"
```

The command writes the server certificate and its key where `OPENSKYFRAME_TLS_CERT` and `OPENSKYFRAME_TLS_KEY` say, each key readable only by the account that owns it. The certificate authority's key and certificate go in `OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR`, a directory only the account running the command can enter, which must lie apart from the certificate directory and the data directory, so that the server's account cannot read the key. Run as root, the command gives the server certificate and its key to the account that owns the certificate directory, which should be the server's. Its output names the certificate authority file, `ca.pem` beside the server certificate. Run again, it changes no key or certificate and says so.

Copy the certificate authority file to the administrator's device over a trusted channel and trust it in the browser or system trust store. In Firefox, open **Settings → Privacy & Security → Certificates → View Certificates → Authorities**. Import the certificate authority and trust it to identify websites. [Firefox certificate authority setup](https://support.mozilla.org/en-US/kb/setting-certificate-authorities-firefox)

The server certificate is valid for 365 days and the certificate authority for ten years. Renew the server certificate before it expires, with the same settings:

```bash
node src/command.ts renew-certificate --restart systemctl restart openskyframe
```

Renewal issues a new server certificate and key from the same certificate authority, so a device that already trusts it needs no change. `--address <address>` issues it for another address. With `--restart`, the rest of the line is the program, and its arguments, that restarts the server through the installation's service manager; the command runs it and then runs the health check, which accepts exactly the new certificate. Without `--restart`, restart the server yourself: it presents the new certificate only once restarted.

```bash
OPENSKYFRAME_HOST="$server_ip" npm start
```

On the administrator's browser, open the HTTPS URL printed on the server console. The browser should accept the certificate. Show the one-time setup code on the server, with the same settings and as the account the server runs as or as root:

```bash
node src/command.ts setup-code
```

Enter it, choose an administrator password and household timezone, and sign in. The server never prints the setup code: it keeps it in a file in the data directory readable only by the server's account, and deletes the file once the first administrator is claimed. The default data directory is `.openskyframe/`. Set `OPENSKYFRAME_DATA_DIR` to use another private directory. Keep that directory across restarts so the same password and timezone remain available. Sign in again after restarting the server.

To change the password, use **Administrator password** in Household administration. It asks for the current one, and signs out every other browser.

After five wrong passwords in a row, sign-in is refused for one minute even with the correct one, and for longer after each further wrong one, up to 15 minutes. A browser the administrator has signed in from within the last year keeps its own count, so wrong passwords entered elsewhere do not keep it out. Restarting the server clears every count, but if someone keeps entering wrong passwords and you have no such browser, block outside access to the sign-in page first, for example at your tunnel provider or firewall, then restart the server and sign in: otherwise the shared count is full again within seconds ([ADR-0019](docs/adr/0019-wrong-passwords-at-sign-in-counted-per-recognized-browser.md)).

The HTTPS port defaults to `8443`. Set `OPENSKYFRAME_PORT` to use a different port. If browsers use a different HTTPS hostname from the listener address, set `OPENSKYFRAME_ORIGIN` to that exact HTTPS origin and use a certificate that covers it.

Backup archives go to `backups/` inside the data directory by default, on the same disk as the household data. To keep them on a mounted drive or share instead, set `OPENSKYFRAME_BACKUP_DESTINATION` to its directory, for the server and for its commands alike. While it is mounted, choose **Use this destination** in the Backups section of administration once: that writes a marker file there. From then on a backup runs only while the marker is present, so an unmounted mount point is reported as unavailable and nothing is written to the disk beneath it; backups are tried again every 15 minutes until it returns. Archives already written to an earlier destination stay where they are. Setting up backups, keeping the recovery key, copying an archive off the server, restoring it onto a fresh server and opening it without OpenSkyframe, on the Compose path and the native server path, are in [Backups, restore, updates and recovery](docs/installation/backup-restore-and-update.md).

### Check that the server is working

The server answers `/health` without a sign-in, with its version, the schema version of the household database, whether it accepts changes, and the state of backups. The reply holds no household data. To ask from the server's own shell, run the health command with the same environment variables as the server:

```bash
node src/command.ts health
```

It needs no browser and no certificate setup: it accepts exactly the certificate in `OPENSKYFRAME_TLS_CERT`. It waits up to 10 seconds for the server to answer (`--wait <seconds>` changes that), and exits with status 0 when the server is working and a non-zero status with a one-line reason otherwise. `--expect-version <version>` and `--expect-schema-version <number>` also require the server to report that version. The signed-in **Household administration** page shows the running version.

The version is recorded in one place, `src/application-version.ts`. Run from the source directory, the server is a development build: it reports the package manifest's version with `-dev` appended. A release is assembled once into a release tree, from which the runtime image is built: `node packaging/release-tree.ts <destination> [--version-tag vX.Y.Z] [--commit <commit>]` copies the sources, the licence and a notices file, stamps the tag's version into the version file, and stamps the commit, or else the one checked out, as the build identity. Without a version tag the tree is a development build. A version never contains `+`.

A build of `main` for a household's own machine takes a number of its own, one more than the build before it, so that the installed one can be told from the others: `node packaging/packages.ts <output directory> --architecture amd64 --version-tag v0.1.0-dev.10` builds version `0.1.0-dev.10`, whose packages are `0.1.0~dev.10`, above `0.1.0~dev` and below `0.1.0`. The number is given to the build alone: push no git tag for it, because a pushed `v*` tag publishes a release.

The health reply carries the build identity, and the diagnostics report shows it, or says that none was supplied. A release tree carries its own. Run from the source directory, set `OPENSKYFRAME_BUILD_IDENTITY` to the commit, for the server and for its commands alike.

A running server holds its data directory. A second server started on the same directory stops with "A server is already using this data directory."

### Commands

Run each command from the server's shell as `node src/command.ts <command>`, with the same environment variables as the server. Each exits with status 0 when it did what was asked, 2 when it was not asked properly, and 1 with a one-line reason otherwise. Run with no command, it lists them all.

- `health`: asks the running server whether it is working, as described above.
- `diagnostics`: prints the diagnostics report without a running server.
- `back-up-now`: with the server stopped, writes an on-demand backup archive to the backup destination, as **Back up now** in administration does, and prints the archive's name. While the server is running it refuses: use **Back up now** in administration instead. It refuses until backups are set up.
- `open-archive <backup archive> <output file>`: opens a backup archive with the recovery key, asked for at the prompt or read from standard input, and writes the household database it holds.
- `restore <backup archive> [--replace-household]`: with the server stopped, restores a backup archive onto the data directory.
- `benchmark-household [--seed <number>]`: generates the benchmark household, the synthetic household of six household profiles and 2,100 events that performance is measured against, into a fresh data directory that no server is using, from seed 91 unless another is given. The same seed generates the same household. It claims the household with the household timezone America/Chicago and the administrator password asked for at the prompt or read from standard input, and leaves no wall display paired. Its events are spread around June 15, 2027, its "today".
- `reset-administrator-password`: with the server stopped, stores a new administrator password in place of a forgotten one. It asks for it twice at the prompt, or reads it as one line from standard input, and never takes it as an argument.
- `update --to <version>`, `prepare-update`, `complete-update` and `roll-back-update --reason <reason>`: update the installation, or end an update that did not finish.

## Install the native server package

The native server package (`openskyframe`, a `.deb` for Debian 13 on AMD64 and ARM64, provisional) runs the server as a systemd service with its own pinned Node.js. The GitHub release of each version carries the server package and the packaged client for both architectures, with a `SHA256SUMS` file; check the packages you downloaded with `sha256sum --check --ignore-missing SHA256SUMS`. Install the package and set the server up, as root:

```bash
apt install ./openskyframe_<version>_<architecture>.deb
openskyframe-setup <the LAN address browsers open the server at>
```

`openskyframe-setup` issues the certificate authority and the server certificate, starts the server at boot and now, and prints the server's address and the command that shows the setup code. Its commands are `openskyframe <command>`, run as root.

### Update the native server package

Update with the update script, as root, giving it the new version's package:

```bash
openskyframe-update openskyframe_<new version>_<architecture>.deb
```

The first update also needs the installed version's package as a second argument, so that a rollback can install it again. The update script takes a pre-update backup, installs the new version, checks the server's health, and rolls back to the installed version if the new one fails.

**Do not install a newer package directly** with `apt install` or `dpkg -i`. Installing a newer `.deb` directly restarts a running server on the new version straight away, with no backup taken first and nothing to roll back to if the new version fails. `openskyframe-update` is the supported way to update. What happens when an update fails, and how to finish or roll back an update a power cut interrupted, are in [Backups, restore, updates and recovery](docs/installation/backup-restore-and-update.md#update).

## Deploy a hosted preview with Coolify

Create a Docker Compose **Application** from the [OpenSkyframe Git repository](https://github.com/openskyframe/openskyframe). Select the branch to deploy, set the base directory to `/`, and set the Compose location to `/docker-compose.yml`. Coolify clones the repository so Compose can assemble the release tree from the clone and build the image from it with the repository's `Dockerfile`, as a development build whose build identity is the commit checked out. [Coolify Docker Compose guide](https://coolify.io/docs/applications/builds/docker-compose)

On the deployment host, provide `server.pem`, `server.key`, and `ca.pem` in `/srv/openskyframe/tls`. The server certificate must cover the public hostname. Make the server key readable by the container's Node user (UID 1000) and keep the CA private key outside that directory.

In the application's Environment Variables, set `OPENSKYFRAME_ORIGIN` to the exact public HTTPS origin and set `CLOUDFLARE_TUNNEL_TOKEN` to the tunnel token. The tunnel reaches OpenSkyframe through the Compose network.

In the Cloudflare dashboard, open the tunnel under **Networking** > **Tunnels** and add two published application routes on its **Routes** tab, in this order. `cloudflared` checks a request against the routes from first to last and uses the first one that matches, so the other way round the first would never be used. [Cloudflare: how traffic is matched](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/#how-traffic-is-matched)

1. **Refuse `/health`.** The public hostname, with **Path** `health`, **Service Type** `HTTP_STATUS` and the status code `404`. Enter the path without a slash or `^`: it is a regular expression looked for anywhere in the request's path, so it also refuses the address written in another way, such as `/wall/../health`, which the server answers too.
2. **Pass everything else to the server.** The same public hostname, without a path, to `https://openskyframe:8443`. Set **Origin Server Name** and **HTTP Host Header** to the public hostname, **Certificate Authority Pool** to `/etc/cloudflared/openskyframe-ca.pem`, and keep origin certificate verification enabled. [Cloudflare origin parameters](https://developers.cloudflare.com/tunnel/reference/origin-parameters/)

When the hostname is already routed to the server, first note that route's origin settings, since changing its service type may discard them. Then change it into the first route and add the second, with those settings. The preview does not answer until the second is saved.

Then check from outside that this prints `404`. Anything else means that `/health` is not refused, `503` included, which is the health reply of a failing server and gives the version too. Check then that the refusing route is there with the path above, and that it comes before the route to the server:

```bash
curl --silent --output /dev/null --write-out '%{http_code}\n' 'https://<public hostname>/health'
```

The server's [health reply](#check-that-the-server-is-working) gives its version and the commit it was built from to anyone who can ask for it, and on the internet that is everyone. The catch is that a packaged client cannot be set up through the public address, because it tests a server's address by asking for `/health`. Use a browser as the wall display there.

The preview's sign-in page is reachable from the internet, so a stranger's wrong passwords can keep refusing sign-in to browsers the administrator has not signed in from within the last year. A browser they have signed in from keeps its own count and is not affected. If you have no such browser, a restart alone does not help while the wrong passwords keep coming: they fill the shared count again within seconds. Block outside access first, then restart the application in Coolify, which clears the counts, and sign in. Stopping the tunnel would cut off your own route to the preview as well, so use a block that lets you through, such as a Cloudflare Access policy on the public hostname that admits only you, and remove it once you have signed in.

### Move an existing Compose service without losing its household

Create the Git-backed application on the same Docker host. On that host, identify the existing OpenSkyframe app container, then read its attached household volume name:

```bash
docker ps -a --filter name=openskyframe --format '{{.Names}}'
read -r -p 'Existing OpenSkyframe container name: ' openskyframe_container
openskyframe_volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/openskyframe"}}{{.Name}}{{end}}{{end}}' "$openskyframe_container")
printf '%s\n' "$openskyframe_volume"
```

Set `OPENSKYFRAME_DATA_VOLUME` on the new application to that exact volume name and `OPENSKYFRAME_EXTERNAL_VOLUME` to `true`. Confirm that the rendered Compose definition mounts the existing Docker volume as external. If your Coolify version rewrites the storage entry, use **Raw (deploy file as-is)** and confirm the resolved volume name before deploying. Fresh installations can leave both variables unset to use the application-managed volume. [Coolify volume documentation](https://coolify.io/docs/core/persistent-storage/storage-mounts/volume-mounts)

Before deploying the new application, choose **Back up now** in the old service's administration, with backups set up and the recovery key saved, and copy the newest backup archive, from `/var/lib/openskyframe/household/backups` in its container, off the host, as [Backups, restore, updates and recovery](docs/installation/backup-restore-and-update.md) describes. Then stop the old service in Coolify.

Start the new application with the same tunnel token and hostname. Sign in with the existing administrator password, verify the household timezone, and check the deployed Git commit in Coolify. Keep the stopped service and the backup archive until the new deployment is verified. To roll back, stop the Git-backed application before restarting the old service.

## Pair a wall display

Use a separate browser profile or device on the same trusted HTTPS server. On the wall browser, open the server's `/wall` page. Enter the server's HTTPS URL and choose **Connect display**. In the signed-in administrator browser, open Household administration, or choose **Check for waiting displays** there: **Waiting to pair**, under **Wall displays**, lists each waiting display with its pairing code and the time it asked. Choose **Approve** beside the code the wall shows, and approve no display whose code the wall does not show. At most 10 waiting displays are listed, and the list says how many more wait; typing the code and choosing **Approve display** works for any of them, listed or not. The code expires after five minutes and can be used once. In its last minute the wall says how long is left, and **Show a new code** there replaces it with one that lasts another five minutes, before it expires or after; the old code then approves nothing. At most 5 displays wait at once from one address: one more is told to try again in a few minutes, and gets a code once one of the 5 is approved or its code expires. Behind a proxy or a tunnel all displays can share one address.

Use a regular browser profile that keeps cookies and site data. When that profile reopens the server address, it goes directly to the current month and retains the server address for future pairing. For automatic launch, set that address as the wall browser's startup page. Each display's **Theme** (light or dark) and **Effects** (full or reduced) are set beside it in Household administration and apply to the next page the display opens. To remove a display's access, choose **Revoke** beside it in Household administration.

Turn off password saving in the wall browser's profile. In Firefox, open **Settings → Privacy & Security → Passwords** and clear **Ask to save passwords**. Editing or deleting an entire series at the wall display asks for the administrator password, and a browser that saved it would fill it in for anyone standing at the wall display.

### Use the packaged client as the wall display

The packaged client (`openskyframe-client`, a `.deb` for Debian 13 on AMD64 and ARM64, provisional) makes the machine behind the touchscreen a wall display. It opens the server's wall page full-screen in Debian's Firefox ESR, which it installs as a dependency, in a Firefox profile of its own that keeps the display pairing and the disconnected calendar snapshot across restarts and never offers to save a password.

On first launch, **OpenSkyframe wall display** (or `openskyframe-client`) opens the client's setup screen. Enter the server's HTTPS address and, when the server's certificate comes from the household's certificate authority, choose that authority's `ca.pem` file, which the server's certificate setup named. **Test and save** saves the address only when the server answers and its certificate verifies; otherwise it says whether the server could not be reached or its certificate could not be verified. There is no way to continue past a certificate that does not verify. The wall page then opens and shows the pairing code by itself, without asking for the address again: approve that code under **Wall displays** in the signed-in administrator browser, as above. Later launches open the saved address directly. When a pairing code expires unapproved, or the display pairing is revoked, the wall page shows a new pairing code by itself, again without asking for the address.

To change the server address, close the wall display and open **OpenSkyframe wall display setup** (or run `openskyframe-client --setup`). The setup screen shows the saved address; the address saved there is the one the next launch opens. `openskyframe-client --help` lists these options. The client keeps its configuration in `~/.config/openskyframe-client` and its profile in `~/.local/share/openskyframe-client/profile`, and serves its own start page and setup screen on `127.0.0.1:47380` while it runs; a second launch while one is running says so and exits.

Kiosk autostart is off after installation. `sudo openskyframe-client-kiosk-autostart on` makes the machine boot straight into the wall display from the next boot, with no login and no desktop, as the unprivileged `openskyframe-kiosk` account; `sudo openskyframe-client-kiosk-autostart off` gives the previous login back from the next boot. The kiosk has a setup screen of its own, shown on its first start, where its server address and an idle time are saved. Once the wall display is paired, the kiosk powers the screen off when the wall display goes dark, at the time in its idle settings, six hours after the last touch unless an administrator changed it, and a touch powers it on again. Approving a wall display that waits to pair powers its screen on too. When the wall page cannot tell it, as with the server lost, it powers the screen off about 2 minutes later. With night hours it is also off for the night, and on again as they end with no touch, even when Firefox has stopped or the server is lost by then. The idle time saved on the setup screen counts only while the wall display is not paired: 360 minutes (6 hours) unless another is saved, and 0 keeps the screen on. For maintenance, attach a keyboard and press Ctrl+Alt+F2 to switch to a console, and sign in there as an administrator of this machine; Ctrl+Alt+F1 returns to the kiosk. To change the kiosk's server address, or the idle time, which has no effect once the wall display is paired, run `sudo openskyframe-client-kiosk-setup` on that console: the kiosk starts again showing its setup screen, with the saved address and idle time. Left without saving, the kiosk keeps its saved address.

The kiosk starts the client again whenever it exits. It also does so when Firefox runs but shows no window: the screen then stays blank for about a minute, and the wall display appears by itself, still paired. The kiosk ends a client whose window has not appeared 60 seconds after it was started. If the next one shows no window either, it is given 120 seconds, then 240, then 480 each time, until a window appears. A display that is dark because nobody has touched it for the idle time is not affected. The kiosk also ends a Firefox that hangs and starts it again, still paired, once the wall display has shown no sign of life for 5 minutes; if that happens again and again, it waits longer each time, up to an hour. To see whether any of this has happened, sign in to a console as an administrator, as above, and run `sudo journalctl _UID=$(id -u openskyframe-kiosk) | grep -e kiosk-client: -e "has said nothing for"`. A Firefox that hung has a line there that says "The wall page has said nothing for 5 minutes", or for longer when it had to wait. Each start without a window has a line that begins "labwc listed no window for 60 seconds" and says how many there were in a row, and another line says when a window appeared again.

## Check setup and pairing

```bash
npm ci
npm run check
```

`npm run check` runs the typecheck and the application tests, their groups side by side; `npm ci` enables a pre-commit hook (`.githooks/pre-commit`) that runs the same command. Each group of `npm run check` and of `npm run test:browser` stops itself with GNU `timeout` (coreutils), which must be on the `PATH`; a run that reaches its limit exits with status 124, or with 137 where it did not stop when asked and had to be killed. `npm run check` has no limit around its groups: it takes up to about 5 minutes, runs every group to its end, names each that failed or ran out of time, and exits with the status of the first of them; the hook names them too. Each group's output is printed when the group ends, or as far as it goes when the check is stopped. Commits from every worktree of a clone take turns, where `flock` (util-linux) is installed: the hook says when it waits for another commit's check, and after 30 minutes of waiting refuses the commit with status 75 without running a test. A `timeout` around `git commit` counts that wait too, so commit without one. The application test files are in seven groups, which `npm test` runs one after the other: `npm run test:server` (the running server: administration, sign-in, the household database, its commands, its log and health, and backups and restoring), `npm run test:packaging` (what installs and updates it: certificates, the packages of the server and the wall display, updates and publishing, and the development tools, this check among them), `npm run test:kiosk` (the wall display's kiosk session: its setup command, its restarts, its window, and when its screen is powered off and on), `npm run test:household` (the household's events, lists, meals, chores and profiles, and the calendar's views), `npm run test:wall` (the wall display itself: its connection, scripts, layout, widgets and appearance, its PIN and profile filter, and when an idle display shows a picture, and the still one), `npm run test:falling-pieces` (how Falling pieces draws and moves over the month, and how much of it flashes) and `npm run test:falling-views` (the same over the week, the day and the agenda). `npm run check` runs `npm run check:server`, `npm run check:packaging`, `npm run check:kiosk`, `npm run check:household`, `npm run check:wall`, `npm run check:falling-pieces` and `npm run check:falling-views` at the same time, each stopping itself after 5 minutes, the household group after the typecheck, and CI runs each of the seven as a job of its own, but for the kiosk group, which runs beside the packaging group in one job. A new application test file joins the list of the group it fits, `test/groups/server.txt`, `test/groups/packaging.txt`, `test/groups/kiosk.txt`, `test/groups/household.txt`, `test/groups/wall.txt`, `test/groups/falling-pieces.txt` or `test/groups/falling-views.txt`, on a line of its own, in sorted order; the application tests fail when a file is in no list. The application tests of the health command start a server on a local TCP listener and use OpenSSL to issue its certificate from a temporary CA.

The wall pages and snapshot replies are recorded under `test/recorded/` and compared byte for byte with what the server renders, apart from inline script and style text. After changing wall page markup on purpose, record them again and review the diff:

```bash
npm run record
```

The comparison never writes. `npm run record` stops itself with `timeout` as the other commands do.

For the real-browser tests, use a host where local TCP listeners and Firefox can run. The tests use OpenSSL and the NSS `certutil` command to generate a temporary CA and trust it in isolated Firefox profiles. The suite needs Playwright's Firefox, which the first command installs, and usually takes 2 to 6 minutes for each group, about two hours for all of them one after the other, as timed on CI's runners. Its files are in groups, each run by a command of its own that stops itself after 10 minutes: `npm run test:browser:pages` (the keyboard, focus, text size and administration pages, a wall display refused a pairing code or whose code expires, and what the walk says of a page that does not load in time), `npm run test:browser:connection-and-dark` (the dark theme, pairing, and the disconnected calendar and what it keeps), `npm run test:browser:reconnect-and-posted-page` (reconnecting, a lists page that answers a form, and where a day or a week view with all-day events is scrolled to on the next page), `npm run test:browser:month-view-and-install` (today's day in the month view, the install check, the certificate setup, the day view's scroll position as its first meal comes or its last one goes, and the room that all-day events leave the hours in the day and week views), `npm run test:browser:month-fit` (the month fitting the screen without scrolling in every layout, and the profile filter), `npm run test:browser:appearance-and-view-sizes` (a wall display's appearance, and the sizes and marks of the week, day and agenda views), `npm run test:browser:events` (adding and changing events and series, list items, headings at narrow widths, and the month's events with forced colours), `npm run test:browser:event-time` (setting an event's day and time by touch and by keyboard, and what an event form says after a save whose answer was lost), `npm run test:browser:event-panel` (the panel over the calendar that an event is added, edited or deleted in, the on-screen keyboard, and where the day and week views are scrolled to as their all-day events change), `npm run test:browser:event-panel-drafts` (what that panel keeps of an unfinished event, what a page shows as it opens, and an event another wall display changed), `npm run test:browser:event-details-panel` (the same panel with an event's details, and an event form whose script fails), `npm run test:browser:light-walk`, `npm run test:browser:light-walk-continued` and `npm run test:browser:light-walk-last` (the three parts of the walk of every page in a light colour scheme), `npm run test:browser:dark-walk`, `npm run test:browser:dark-walk-continued` and `npm run test:browser:dark-walk-last` (its three parts in a dark colour scheme), `npm run test:browser:navigation-bar` (the navigation bar, and the calendar toolbar beside it), `npm run test:browser:layout` (the regions and their widgets, and the layout editor), `npm run test:browser:idle-display` (the picture that covers a month view nobody touches, moving or still, also while the server is lost), `npm run test:browser:idle-dark` (the black that covers any page of the wall display later, what counts as a touch, that the picture begins as the page it covers, and idle settings saved while a display is open), `npm run test:browser:idle-night` (a night of a wall display with night hours, and the controls for them; and the least height of the hours in the day and week views), `npm run test:browser:idle-picture` (that the picture has every date where the page has it, at any text size and after a change, and that the week and the view selector are whole in narrow windows), `npm run test:browser:idle-views` (the picture that covers the week, day and agenda views), `npm run test:browser:idle-changed` (the calendar that a touch of an idle wall display shows after it changed), `npm run test:browser:idle-reckoning` (where the rounds of the picture are reckoned, also with the server stopped, and that no frame waits for it), `npm run test:browser:screensaver-plugin` (what a screensaver plugin is given, when it ends, what takes its place when it fails or hangs, and a calendar view whose script fails), `npm run test:browser:screensaver-plugin-reach` (what a plugin can reach from its sandbox), `npm run test:browser:floating-bars` (what the wall display's pages scroll and focus, clear of the toolbar and the navigation bar, and a meal that just fits between the dates and that bar), `npm run test:browser:lost-server` (the layout editor, the series review and a list's deletion pressed while the server is lost or slow to answer), `npm run test:browser:lists-disconnected` (the lists pages when the server is lost, their Edit layout link as a wall PIN is set and removed, and a chore pressed as the server is lost), `npm run test:browser:meals-and-chores` (the meals and chores pages when the server is lost, the meal plan at narrow widths, and what a wall page sends the packaged client), `npm run test:browser:soak` (the soak test: what a run that passes or is stopped changes in a household and puts back), `npm run test:browser:soak-server-and-pairing` (the soak test when its server is down, and when it cannot tell which wall display is its own) and `npm run test:browser:measurement` (the measurement harness). `npm run test:browser` runs every group, one after the other. CI runs each group as a job of its own. A new file of the suite joins the list of the group it fits in `test/groups/browser/`, keeping each group well under its limit; the application tests fail when a file is in no list.

```bash
npx playwright-core install firefox
npm run test:browser
```

The packaged client's setup screen has a Firefox file group of its own, which CI runs in the packaged client's job: `npm run test:packaged-client`, also stopped after 10 minutes.

The browser tests use loopback by default. CI runs the reconnect checkpoint on a private test address in an isolated network namespace without WAN access.

For the native calendar checkpoint sign-off, use a separate wall device on the private LAN. Verify that it trusts the server's HTTPS certificate, that a native event survives a server restart, and that loss of the server shows the read-only snapshot. Record the separate-device result on [the native calendar checkpoint issue](https://github.com/openskyframe/openskyframe/issues/1).

### Run the install check against an installation

The install check drives the core flows through a real Firefox against a running installation it did not start. It asks the installation's health check and reports the version, makes sure a client without the certificate authority is refused, then claims the first administrator, signs in, connects a wall display and approves its display pairing, creates a native event, restarts, stops and starts the server, and revokes the display pairing, checking at each step what the wall display or the administrator's browser shows. Run it against a new installation whose household is not claimed yet, because it claims it. CI runs it against the Compose path on AMD64 and ARM64.

To run it from another machine on the LAN against a Compose installation, use a checkout of this repository after the `npm ci` and Firefox install commands above, with NSS `certutil` installed and SSH access to the server's Docker:

```bash
DOCKER_HOST=ssh://<account>@<server> npm run install-check -- https://<server address>:8443 \
  --certificate-authority ca.pem --adapter container --compose-project <Compose project name>
```

`ca.pem` is the installation's certificate authority file. The container adapter restarts, stops and starts the server, and shows the setup code, with `docker compose` for the project named, whose service is `openskyframe` unless `--service` names another. Leave out `DOCKER_HOST` when the check runs on the server itself. Add `--packaged-client <launcher>` to use the packaged client as the wall display: the check starts `<launcher>` (normally `/usr/bin/openskyframe-client`, run as the account that runs the wall display, with no address saved yet) headless as it would start a Firefox, gives it the address and `ca.pem` on its setup screen, and restarts it once with the server stopped and once with it running. CI runs it so on both architectures, with the client installed in Debian 13. The check exits with status 0 when every flow passed and 1 with a line naming the step that failed, and stops itself after 10 minutes.

### Measure the wall display against an installation

The measurement harness (PRD N-01 and N-02) drives a real browser as a wall display against a running installation that holds the benchmark household, and writes a measurement record: the time from a tap to the first visual change for a fixed list of controls, the time of each switch from one calendar view to another, until the view is shown and until it answers a tap at once, 100 samples for each of the 12 pairs of views, and the time from the client's launch to a calendar that accepts a tap. Each has its median, its 95th percentile, its extremes and every sample, and the record names the hardware, operating system, browser, artefact version, Node version, dataset seed and method. The times are read from the page's own performance timeline. The harness judges none of them: it fails only when an interaction does not complete, and names it. A view that is shown but then answers no tap for 30 seconds, and a page that never comes to rest, do not fail it either: the record counts them, beside the percentiles they are not in. The targets are judged only on the reference hardware, and the record says what its times leave out, such as what a touchscreen takes to report a touch.

Generate the benchmark household into the installation's fresh data directory before the server first starts, with the [`benchmark-household`](#commands) command, and keep the administrator password given to it. The harness signs in with that password, pairs a wall display of its own and unpairs it at the end, and refuses an installation that holds another household. With a checkout after the `npm ci` and Firefox install commands above, and NSS `certutil` installed:

```bash
OPENSKYFRAME_ADMINISTRATOR_PASSWORD='<administrator password>' npm run measure -- https://<server address>:8443 \
  --certificate-authority ca.pem --record measurement.json --report measurement.md
```

`--seed` names the seed of the benchmark household when it is not 91. The command exits with status 0 when every interaction it tried completed and 1 with a line naming the one that did not. The record is written as each sample is taken. The run ends by itself after 165 minutes, or after as many as `--minutes` says, with the samples it has by then, and the record says how many those are: while the views are slow, 100 samples of each pair take longer. Ctrl-C ends it at once, with its record, and its wall display is unpaired. Without `--packaged-client` the wall display is a headless Firefox of the harness's own.

To measure a wall display machine's own client, run the harness on that machine, which needs a checkout after `npm ci` and `ca.pem`, but not Playwright's Firefox. On a machine with kiosk autostart on, whose client is set to the measured server's address, touch the screen so that it is not dark, and run this one command:

```bash
sudo --preserve-env=OPENSKYFRAME_ADMINISTRATOR_PASSWORD test/client-package/measure-kiosk.sh https://<server address>:8443 \
  --certificate-authority ca.pem --record measurement.json --report measurement.md
```

It starts the kiosk session again with a debugging port on the machine's loopback, through which the harness drives the kiosk's own Firefox on its own screen, and starts it again without the port when the harness ends. A client that was paired keeps its display pairing. One with night hours is refused, as it goes dark in them after 2 minutes, and its settings are left as they are: empty them in Household administration for the run and set them again after it. The time from its launch includes the 2 seconds the kiosk session pauses before it starts the client again. On a machine without kiosk autostart, close the wall display and run `npm run measure` as the account that runs it, with `--packaged-client /usr/bin/openskyframe-client`. The client then runs as a new one, on temporary folders, and the account's own address, certificate authority and display pairing are left as they are; `--as-set-up` measures it on the account's own instead, and refuses, before it starts it, a client that is not set up for the measured server or is to open its setup screen next.

CI measures the Compose path on AMD64 and ARM64 on every change, in the soak rehearsal's job (`test/compose-path.sh measure`). It shows the report on the run's page and attaches the record to the run as `measurement-record-amd64` and `measurement-record-arm64`. A hosted runner's times vary with its load, so no job fails for a time, and the run ends there after 10 minutes, with as many samples as were taken. When a pair of views has none, a warning on the run's page names it.

### Run the soak test against an installation

The soak test (PRD N-06) runs for 72 hours beside a running installation, from another machine on the LAN, with the same address, certificate authority file and adapter flags as the install check. On a schedule fixed by its seed it restarts the wall display's browser, restarts the server, takes the wall display's network away for shorter and longer than it takes to show the disconnected calendar snapshot, and, where the adapter can, restarts the server's machine, while a second wall display of its own creates, renames and removes events between interruptions. After each interruption it reads the wall display without touching it until it shows the live calendar with the event created during the interruption or just before it, allowing five minutes. Every few minutes it samples the memory and storage of the server and of the wall display, and fails when one of them kept growing; one with fewer than 20 samples is not judged, and the result names it. The same seed gives the same schedule.

```bash
OPENSKYFRAME_ADMINISTRATOR_PASSWORD='<administrator password>' DOCKER_HOST=ssh://<account>@<server> npm run soak -- \
  https://<server address>:8443 --certificate-authority ca.pem --adapter container --compose-project <Compose project name> \
  --log soak.log
```

For the container-free installation, use `--adapter service --through "ssh root@<server address>"`, which also restarts the server's machine with `systemctl reboot`. That restart is over once the machine has booted anew and its service is active, and fails after ten minutes, saying why, such as when the reboot was refused and the machine never went down. The run claims a household that is not claimed yet, with the install check's administrator password; a claimed one it signs in to with the password in `OPENSKYFRAME_ADMINISTRATOR_PASSWORD`. It runs for 72 hours from seed 91 unless `--hours` or `--seed` say otherwise. Each line of `soak.log` is written as it happens, with its time: each interruption, when it ended and how long the wall display took to recover, each event changed and each sample. The last line is `result: pass` or `result: fail` with the reason, naming the interruption the wall display did not recover from, and the command exits with status 0 or 1. A `verdict:` line says the same as soon as it is known, before the run puts the household back as it was, which can take ten minutes when the server does not answer. Without `--log` the lines go to the terminal alone, and those written after it closes are lost: give `--log`, or start the run in a terminal multiplexer such as `tmux`. Each run titles its events as no other run does ("Soak event" and a number) and changes and removes only events it created, so it can run against a household in use and again after another run. It changes no setting of a household it did not claim, so "Allow wall editing" must be on there before the run: when it is off, the run stops at its start, saying so, before it pairs anything. Turn it on in Household administration, leave it on while the run lasts, and turn it off afterwards if it is to be off. In a household the run claims itself it turns it on, and leaves it on. For the run it pairs wall displays of its own; leave them paired while it runs. When it ends, whether it passed, failed or was stopped, it removes the last of its events and unpairs the wall displays it paired, trying for a few minutes when the server does not answer. It unpairs only a wall display it knows to be its own: when the household pairs one at the same moment, or the run's own pairing fails, the log names what was paired and it is left. The log names each of these it could not do, for a person to do, and the result stays as it was. A run that was killed leaves them all, with up to three events. An event of the run's that the household renames, moves, removes or makes repeat is the household's from then on: the log names it, and the run leaves it alone and goes on. Do not change the newest one, though: the wall display must show it after the interruption, which otherwise counts as not recovered from. Stopping the run early, with Ctrl-C or by closing its terminal, lets the interruption under way end, puts everything back in the same way and ends the log with a line that says it was stopped; a second Ctrl-C ends it at once, puts nothing back and leaves its browsers' profiles in the temporary directory (`openskyframe-soak-*`). A command that is restarting the server or a machine at that moment is left to finish, so that the server is not left down, and has no time limit any more; every other command ends with the run. The commands that reach the server run without a terminal, so ssh must need no password there: use a key. For the same reason `--restart engine` needs a sudo rule that lets the account run `systemctl restart docker.service` without a password (`NOPASSWD`): a password given to `sudo -v` beforehand is remembered for its terminal, and may not count. CI runs its compressed rehearsal, `--rehearsal`, which causes each kind of interruption once in a few minutes, against the Compose path on AMD64 and ARM64 (`test/compose-path.sh soak-rehearsal`), and a variant whose wall display never gets its network back, which must fail naming that interruption. A run with the kiosk adapter also blanks and wakes the wall display; without it, its log lists blank and wake among the kinds not caused in this run.

On the reference wall display, whose kiosk session alone can power its screen off, the 72-hour run uses the kiosk adapter. The run blanks the screen through the session's own idle path, by not touching it until the idle time passes, wakes it with a touch made through the compositor that must reach no page, and with `--restart-client-machine` restarts the wall display's machine with `systemctl reboot` and attaches again once the machine has booted anew and its kiosk session runs. The run reaches the wall display's machine as root over ssh with a key, and drives its Firefox through a debugging port that a household's machine never opens: a drop-in has the kiosk's Firefox listen on that machine's loopback for the run, and is removed afterwards. The run has the wall display it pairs go dark after 1 minute (When idle: Dark only), so that each blank and wake waits a minute rather than the hours a household sets, and the display is dark between interruptions as it is after any minute without a touch; its screensaver then never starts, and a longer network loss is not seen on it, as a dark display does not say that the server is lost. A wall display that was paired before keeps its pairing and its own idle settings, which the run leaves as they are: in Household administration, note them, set When idle to Dark only and Dark after to 1 minute and leave Night starts and Night ends empty before the run, and set them back after it. The run stops at its start, saying so, when such a display goes dark later than 5 minutes after its last touch, or never, or has night hours. Before the run, keep the wall display's settings aside, install the drop-in, save an idle time of 1 minute, which counts until the wall display is paired, with no server address, so that the run connects the display on its setup screen, and start the kiosk session again:

```bash
ssh root@<wall display> 'if [ -e ~openskyframe-kiosk/client.json.before-soak ]; then
    echo "client.json.before-soak already holds the settings of the wall display: put them back first." >&2; exit 1
  fi
  cp -p ~openskyframe-kiosk/.config/openskyframe-client/client.json ~openskyframe-kiosk/client.json.before-soak \
  && mkdir -p /etc/systemd/system/openskyframe-client-kiosk.service.d \
  && printf "[Service]\nExecStart=\nExecStart=/usr/lib/openskyframe-client/kiosk-session --remote-debugging-port=9222\n" \
    >/etc/systemd/system/openskyframe-client-kiosk.service.d/soak.conf \
  && printf "{\"idleMinutes\": 1}\n" >~openskyframe-kiosk/.config/openskyframe-client/client.json \
  && chown openskyframe-kiosk: ~openskyframe-kiosk/.config/openskyframe-client/client.json \
  && systemctl daemon-reload && systemctl restart openskyframe-client-kiosk.service'
```

The command refuses, changing nothing, when `client.json.before-soak` already exists: an earlier preparation kept the wall display's own settings there and they were never put back, so preparing again would replace them with the run's. If that earlier run is over, or was never started, run the last command of this section, which puts them back, and then this one again.

Then run the 72 hours, with the launcher that reaches the kiosk's Firefox over ssh:

```bash
OPENSKYFRAME_WALL_DISPLAY_SSH=root@<wall display> OPENSKYFRAME_ADMINISTRATOR_PASSWORD='<administrator password>' npm run soak -- \
  https://<server address>:8443 --certificate-authority ca.pem --adapter service --through "ssh root@<server address>" \
  --packaged-client test/client-package/kiosk-firefox-over-ssh.sh --kiosk "ssh root@<wall display>" --restart-client-machine \
  --log soak.log
```

Afterwards, remove the drop-in, so that the kiosk's Firefox opens no debugging port, put back the settings kept aside, with the idle time and the server address the wall display had before the run, and start the kiosk session again:

```bash
ssh root@<wall display> 'rm -f /etc/systemd/system/openskyframe-client-kiosk.service.d/soak.conf \
  && mv ~openskyframe-kiosk/client.json.before-soak ~openskyframe-kiosk/.config/openskyframe-client/client.json \
  && systemctl daemon-reload && systemctl restart openskyframe-client-kiosk.service'
```

The wall display's own Firefox profile keeps the display pairing it had. One that was paired with the server before the run is still paired after it; one that was not is paired by the run and unpaired again when it ends. The run's log says which.

CI's kiosk soak job runs a short run with the kiosk adapter in the kiosk session booted in Debian 13 on AMD64 and ARM64 (`test/client-package/check-kiosk-in-systemd.sh --soak`, which runs only on CI's runners), causing one blank and wake, and a run whose display is kept from waking, which must fail naming that interruption. The client machine restart is checked only on the reference hardware.

## License

OpenSkyframe is licensed under the [GNU Affero General Public License v3.0](LICENSE).

The server runs on Node's built-ins and installs no packages. The packages in `package.json` are development tools: they typecheck and test the code and never ship. They are recorded here for the licence audit (PRD A-02); the application tests fail when this table and the installed packages disagree.

| Package | Version | Licence | Used for |
| --- | --- | --- | --- |
| `@types/node` | 22.20.7 | MIT | Node's types for the typecheck |
| `axe-core` | 4.14.1 | MPL-2.0 | The accessibility rule engine of the Firefox suite's audit ([record](docs/accessibility/wcag-2.2-record.md)) |
| `playwright-core` | 1.62.1 | Apache-2.0 | Driving Firefox in the browser tests |
| `typescript` | 5.9.3 | Apache-2.0 | The typecheck |
