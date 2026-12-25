# OpenSkyframe

OpenSkyframe is a self-hosted family calendar for a shared wall display. The first checkpoint starts with setting up the household administrator on a private LAN. See the [product requirements](docs/product/PRD.md) and [first-run decision](docs/adr/0006-first-run-administration-on-a-private-lan.md).

## Claim the first administrator

The supported runtime is the one Node.js 24 version pinned in [`.node-version`](.node-version), which the runtime image and the native server package carry. Running from source on Node.js 22.18 or later is a development configuration, not a supported installation. The server and every command refuse to run on a Node.js version outside `>=22.18.0 <25`, naming the version found and that range, before they read a setting or open the household's data ([ADR-0016](docs/adr/0016-supported-node-versions-are-pinned-and-bounded.md)). A Node.js too old to load the server's TypeScript sources fails in Node's own module loader before the check runs, with Node's error instead of that message, and never opens the household's data either. The server uses Node's built-in HTTPS and SQLite support and runs without installing npm packages. Its first line at start is its version.

Provide a TLS certificate and key for the LAN address that a browser will open. If you already have a trusted certificate for that address, use it in the start command below. Otherwise, run this on the server to issue a certificate from a private CA. Substitute the server's actual LAN address in `server_ip`.

```bash
server_ip=192.168.1.25
(
  umask 077
  mkdir -p .openskyframe/tls
  cd .openskyframe/tls
  openssl req -x509 -newkey rsa:3072 -nodes -days 3650 \
    -subj '/CN=OpenSkyframe LAN CA' -keyout ca.key -out ca.pem \
    -addext 'basicConstraints=critical,CA:TRUE' \
    -addext 'keyUsage=critical,keyCertSign,cRLSign'
  openssl req -new -newkey rsa:2048 -nodes -subj '/CN=OpenSkyframe LAN server' \
    -keyout server.key -out server.csr
  printf 'subjectAltName=IP:%s\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\n' \
    "$server_ip" > server.ext
  openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial \
    -days 365 -extfile server.ext -out server.pem
)
```

Copy `ca.pem` to the administrator's device over a trusted channel and import it into the browser or system trust store. In Firefox, open **Settings → Privacy & Security → Certificates → View Certificates → Authorities**. Import the CA and trust it to identify websites. Keep `ca.key` and `server.key` private on the server. [Firefox certificate authority setup](https://support.mozilla.org/en-US/kb/setting-certificate-authorities-firefox)

```bash
OPENSKYFRAME_HOST="$server_ip" \
OPENSKYFRAME_TLS_CERT=.openskyframe/tls/server.pem \
OPENSKYFRAME_TLS_KEY=.openskyframe/tls/server.key \
npm start
```

On the administrator's browser, open the HTTPS URL printed on the server console. The browser should accept the certificate. Enter the one-time setup code from the server console, choose an administrator password and household timezone, and sign in. The server writes the setup code to standard error, never to standard output, which carries the operational log: a service manager or container runtime that collects the log does not keep the code. Under Docker Compose, `docker compose logs` shows both streams. The default data directory is `.openskyframe/`. Set `OPENSKYFRAME_DATA_DIR` to use another private directory. Keep that directory across restarts so the same password and timezone remain available. Sign in again after restarting the server.

After five wrong passwords in a row, sign-in is refused for one minute even with the correct one, and for longer after each further wrong one, up to 15 minutes. A browser the administrator has signed in from within the last year keeps its own count, so wrong passwords entered elsewhere do not keep it out. Restarting the server clears every count, but if someone keeps entering wrong passwords and you have no such browser, block outside access to the sign-in page first, for example at your tunnel provider or firewall, then restart the server and sign in: otherwise the shared count is full again within seconds ([ADR-0019](docs/adr/0019-wrong-passwords-at-sign-in-counted-per-recognized-browser.md)).

The HTTPS port defaults to `8443`. Set `OPENSKYFRAME_PORT` to use a different port. If browsers use a different HTTPS hostname from the listener address, set `OPENSKYFRAME_ORIGIN` to that exact HTTPS origin and use a certificate that covers it.

Backup archives go to `backups/` inside the data directory by default, on the same disk as the household data. To keep them on a mounted drive or share instead, set `OPENSKYFRAME_BACKUP_DESTINATION` to its directory, for the server and for its commands alike. While it is mounted, choose **Use this destination** in the Backups section of administration once: that writes a marker file there. From then on a backup runs only while the marker is present, so an unmounted mount point is reported as unavailable and nothing is written to the disk beneath it; backups are tried again every 15 minutes until it returns. Archives already written to an earlier destination stay where they are.

### Check that the server is working

The server answers `/health` without a sign-in, with its version, the schema version of the household database, whether it accepts changes, and the state of backups. The reply holds no household data. To ask from the server's own shell, run the health command with the same environment variables as the server:

```bash
node src/command.ts health
```

It needs no browser and no certificate setup: it accepts exactly the certificate in `OPENSKYFRAME_TLS_CERT`. It waits up to 10 seconds for the server to answer (`--wait <seconds>` changes that), and exits with status 0 when the server is working and a non-zero status with a one-line reason otherwise. `--expect-version <version>` and `--expect-schema-version <number>` also require the server to report that version. The signed-in **Household administration** page shows the running version.

To say which build is running, set `OPENSKYFRAME_BUILD_IDENTITY` to the commit the build was made from, for the server and for its commands alike. The health reply carries it, and the diagnostics report shows it, or says that none was supplied.

A running server holds its data directory. A second server started on the same directory stops with "A server is already using this data directory."

### Commands

Run each command from the server's shell as `node src/command.ts <command>`, with the same environment variables as the server. Each exits with status 0 when it did what was asked, 2 when it was not asked properly, and 1 with a one-line reason otherwise. Run with no command, it lists them all.

- `health`: asks the running server whether it is working, as described above.
- `diagnostics`: prints the diagnostics report without a running server.
- `back-up-now`: with the server stopped, writes an on-demand backup archive to the backup destination, as **Back up now** in administration does, and prints the archive's name. While the server is running it refuses: use **Back up now** in administration instead. It refuses until backups are set up.
- `open-archive <backup archive> <output file>`: opens a backup archive with the recovery key, asked for at the prompt or read from standard input, and writes the household database it holds.
- `restore <backup archive> [--replace-household]`: with the server stopped, restores a backup archive onto the data directory.
- `update --to <version>`, `prepare-update`, `complete-update` and `roll-back-update --reason <reason>`: update the installation, or end an update that did not finish.

## Deploy a hosted preview with Coolify

Create a Docker Compose **Application** from the [OpenSkyframe Git repository](https://github.com/openskyframe/openskyframe). Select the branch to deploy, set the base directory to `/`, and set the Compose location to `/docker-compose.yml`. Coolify clones the repository so Compose can build the application from `src/`. [Coolify Docker Compose guide](https://coolify.io/docs/applications/builds/docker-compose)

On the deployment host, provide `server.pem`, `server.key`, and `ca.pem` in `/srv/openskyframe/tls`. The server certificate must cover the public hostname. Make the server key readable by the container's Node user (UID 1000) and keep the CA private key outside that directory.

In the application's Environment Variables, set `OPENSKYFRAME_ORIGIN` to the exact public HTTPS origin and set `CLOUDFLARE_TUNNEL_TOKEN` to the tunnel token. In Cloudflare, route the public hostname to `https://openskyframe:8443`. Set **Origin Server Name** and **HTTP Host Header** to the public hostname, **Certificate Authority Pool** to `/etc/cloudflared/openskyframe-ca.pem`, and keep origin certificate verification enabled. The tunnel reaches OpenSkyframe through the Compose network. [Cloudflare origin parameters](https://developers.cloudflare.com/tunnel/reference/origin-parameters/)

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

Before deploying the new application, stop the old service in Coolify. Back up the volume from the same shell while the database is stopped:

```bash
umask 077
openskyframe_backup="openskyframe-household-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
docker volume inspect "$openskyframe_volume" >/dev/null &&
  docker run --rm --network none \
    --mount "type=volume,src=$openskyframe_volume,dst=/household,readonly" \
    node:22-bookworm-slim tar -C /household -czf - . > "$openskyframe_backup" &&
  tar -tzf "$openskyframe_backup" | grep -Fx './household/household.sqlite3'
```

After verifying the backup, start the new application with the same tunnel token and hostname. Sign in with the existing administrator password, verify the household timezone, and check the deployed Git commit in Coolify. Keep the stopped service and backup until the new deployment is verified. To roll back, stop the Git-backed application before restarting the old service.

## Pair a wall display

Use a separate browser profile or device on the same trusted HTTPS server. On the wall browser, open the server's `/wall` page. Enter the server's HTTPS URL and choose **Connect display**. In the signed-in administrator browser, enter the displayed pairing code under **Wall displays** and choose **Approve display**. The code expires after five minutes and can be used once.

Use a regular browser profile that keeps cookies and site data. When that profile reopens the server address, it goes directly to the current month and retains the server address for future pairing. For automatic launch, set that address as the wall browser's startup page. Each display's **Theme** (light or dark) and **Effects** (full or reduced) are set beside it in Household administration and apply to the next page the display opens. To remove a display's access, choose **Revoke** beside it in Household administration.

Turn off password saving in the wall browser's profile. In Firefox, open **Settings → Privacy & Security → Passwords** and clear **Ask to save passwords**. Editing or deleting an entire series at the wall display asks for the administrator password, and a browser that saved it would fill it in for anyone standing at the wall display.

## Check setup and pairing

```bash
npm ci
npm run check
```

`npm run check` runs the typecheck and the application tests; `npm ci` enables a pre-commit hook (`.githooks/pre-commit`) that runs the same command. `npm run check` and each group of `npm run test:browser` stop themselves with GNU `timeout` (coreutils), which must be on the `PATH`; a run that reaches its limit exits with status 124. The application test files are in two groups, `npm run test:server` (the server, its commands, backups, updates and development tools) and `npm run test:household` (the calendar, lists, meals, chores and the wall), which `npm test` runs one after the other. CI runs each group as a job of its own, with `npm run check:server` and `npm run check:household`, each stopping itself after 5 minutes, the household group after the typecheck. A new application test file joins the group it fits; the application tests fail when a file is in no group. The application tests of the health command start a server on a local TCP listener and use OpenSSL to issue its certificate from a temporary CA.

The wall pages and snapshot replies are recorded under `test/recorded/` and compared byte for byte with what the server renders, apart from inline script and style text. After changing wall page markup on purpose, record them again and review the diff:

```bash
npm run record
```

The comparison never writes. `npm run record` stops itself with `timeout` as the other commands do.

For the real-browser tests, use a host where local TCP listeners and Firefox can run. The tests use OpenSSL and the NSS `certutil` command to generate a temporary CA and trust it in isolated Firefox profiles. The suite needs Playwright's Firefox, which the first command installs, and takes about 2 to 6 minutes for each group, about 23 minutes in all, on an idle machine. Its files are in groups, each run by a command of its own that stops itself after 10 minutes: `npm run test:browser:pages` (the keyboard, focus, text size and administration pages, and the profile filter), `npm run test:browser:connection-and-dark` (the dark theme, pairing, the disconnected calendar and what it keeps, reconnecting, an event another wall display changed, and the month view with the picture that covers it when nobody touches it), `npm run test:browser:appearance-and-view-sizes` (a wall display's appearance, and the sizes and marks of the week, day and agenda views), `npm run test:browser:events` (adding and changing events and series, list items, headings and the meal plan at narrow widths), `npm run test:browser:light-walk` and `npm run test:browser:light-walk-continued` (the two halves of the walk of every page in a light colour scheme), `npm run test:browser:dark-walk` and `npm run test:browser:dark-walk-continued` (its two halves in a dark colour scheme), `npm run test:browser:navigation-bar` (the navigation bar, and the calendar toolbar beside it), `npm run test:browser:layout` (the regions and their widgets, and the layout editor) and `npm run test:browser:lists-disconnected` (the lists pages when the server is lost, and their Edit layout link as a wall PIN is set and removed, and the meals and chores pages when the server is lost). `npm run test:browser` runs every group, one after the other. CI runs each group as a job of its own. A new file of the suite joins the group it fits, keeping each group well under its limit; the application tests fail when a file is in no group.

```bash
npx playwright-core install firefox
npm run test:browser
```

The browser tests use loopback by default. CI runs the reconnect checkpoint on a private test address in an isolated network namespace without WAN access.

For the native calendar checkpoint sign-off, use a separate wall device on the private LAN. Verify that it trusts the server's HTTPS certificate, that a native event survives a server restart, and that loss of the server shows the read-only snapshot. Record the separate-device result on [the native calendar checkpoint issue](https://github.com/openskyframe/openskyframe/issues/1).

## License

OpenSkyframe is licensed under the [GNU Affero General Public License v3.0](LICENSE).

The server runs on Node's built-ins and installs no packages. The packages in `package.json` are development tools: they typecheck and test the code and never ship. They are recorded here for the licence audit (PRD A-02); the application tests fail when this table and the installed packages disagree.

| Package | Version | Licence | Used for |
| --- | --- | --- | --- |
| `@types/node` | 22.20.7 | MIT | Node's types for the typecheck |
| `axe-core` | 4.14.1 | MPL-2.0 | The accessibility rule engine of the Firefox suite's audit ([record](docs/accessibility/wcag-2.2-record.md)) |
| `playwright-core` | 1.62.1 | Apache-2.0 | Driving Firefox in the browser tests |
| `typescript` | 5.9.3 | Apache-2.0 | The typecheck |
