# OpenSkyframe

OpenSkyframe is a self-hosted family calendar for a shared wall display. The first checkpoint starts with setting up the household administrator on a private LAN. See the [product requirements](docs/product/PRD.md) and [first-run decision](docs/adr/0006-first-run-administration-on-a-private-lan.md).

## Claim the first administrator

Use Node.js 22.18 or later on the server. The server uses Node's built-in HTTPS and SQLite support. It runs without installing npm packages.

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

On the administrator's browser, open the HTTPS URL printed on the server console. The browser should accept the certificate. Enter the one-time setup code from the server console, choose an administrator password and household timezone, and sign in. The default data directory is `.openskyframe/`. Set `OPENSKYFRAME_DATA_DIR` to use another private directory. Keep that directory across restarts so the same password and timezone remain available. Sign in again after restarting the server.

The HTTPS port defaults to `8443`. Set `OPENSKYFRAME_PORT` to use a different port. If browsers use a different HTTPS hostname from the listener address, set `OPENSKYFRAME_ORIGIN` to that exact HTTPS origin and use a certificate that covers it.

## Pair a wall display

Use a separate browser profile or device on the same trusted HTTPS server. On the wall browser, open the server's `/wall` page. Enter the server's HTTPS URL and choose **Connect display**. In the signed-in administrator browser, enter the displayed pairing code under **Wall displays** and choose **Approve display**. The code expires after five minutes and can be used once.

Use a regular browser profile that keeps cookies and site data. When that profile reopens the server address, it goes directly to the current month and retains the server address for future pairing. For automatic launch, set that address as the wall browser's startup page. To remove a display's access, choose **Revoke** beside it in Household administration.

## Check setup and pairing

```bash
npm ci
npm run typecheck
npm test
```

For the real-browser tests, use a host where local TCP listeners and Firefox can run. The tests use OpenSSL and the NSS `certutil` command to generate a temporary CA and trust it in isolated Firefox profiles.

```bash
npx playwright-core install firefox
npm run test:browser
```

The browser tests use loopback and require no touchscreen. To verify direct LAN access, use the server's configured HTTPS address from another device. After claiming the administrator, restart the server and confirm that the same password opens the saved household timezone.
