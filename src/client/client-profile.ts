// The packaged client's own Firefox profile (ADR-0017): created by the client, kept across restarts, and holding the
// wall display's display pairing and disconnected calendar snapshot exactly where a browser keeps them.
import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

/**
 * The preferences the client's profile is created with: password saving off, no first-run or update pages, no
 * question on start, no check for Reader View, and cookies, site storage and the service worker kept between starts. A
 * certificate error page shows no button to continue past it.
 */
export const clientProfilePreferences: Readonly<Record<string, boolean | number | string>> = {
  "signon.rememberSignons": false,
  "signon.autofillForms": false,
  "signon.generation.enabled": false,
  "signon.management.page.breach-alerts.enabled": false,
  "security.certerror.hideAddException": true,
  "browser.aboutwelcome.enabled": false,
  "browser.startup.homepage_override.mstone": "ignore",
  "startup.homepage_welcome_url": "",
  "startup.homepage_welcome_url.additional": "",
  "browser.shell.checkDefaultBrowser": false,
  "browser.sessionstore.resume_from_crash": false,
  "browser.tabs.warnOnClose": false,
  "app.update.auto": false,
  "app.update.checkInstallTime": false,
  "datareporting.policy.dataSubmissionEnabled": false,
  "toolkit.telemetry.reportingpolicy.firstRun": false,
  "browser.privatebrowsing.autostart": false,
  "privacy.sanitize.sanitizeOnShutdown": false,
  "privacy.clearOnShutdown_v2.cookiesAndStorage": false,
  "dom.serviceWorkers.enabled": true,
  // Once a page is painted, Firefox checks whether it suits its Reader View, which a kiosk has no button for, and reads the
  // place of every paragraph to do so. On a page with thousands of them that holds the page for seconds.
  "reader.parse-on-load.enabled": false,
  // The wall page tells the client's page server on 127.0.0.1 when it goes dark (#405, ADR-0017). Firefox ESR 153 asks the
  // person at the screen before a page of another address space reaches the loopback address, and a kiosk has nobody to
  // answer. It asks nothing of a page from a private address, by a preference of its own that a later version may change,
  // but it does of one from a public address, as a server's IPv6 address can be. This leaves out one address, not the check.
  "network.lna.skip-domains": "127.0.0.1",
};

/** The nickname the household's certificate authority is kept under in the profile, one per certificate. */
function nickname(certificate: X509Certificate) {
  return `OpenSkyframe household certificate authority ${certificate.fingerprint256.replaceAll(":", "").slice(0, 16)}`;
}

/** Runs NSS's certutil with the arguments given. */
export type CertificateTool = (args: string[]) => Promise<void>;

const runProgram = promisify(execFile);

export const certutil: CertificateTool = async (args) => {
  await runProgram("certutil", args, { timeout: 30_000 });
};

/**
 * The preferences that depend on where the client runs. In the kiosk session, Firefox's full-screen mode, which
 * --kiosk enters with every toolbar hidden, fills Firefox's window and does not ask the compositor for the full-screen state:
 * labwc hides its top layer, where the on-screen keyboard is drawn, behind a full-screen window, and maximizes the
 * window instead, taking back the full-screen state Firefox's widget asks for once as it creates the window (#90). Elsewhere Firefox asks for the full-screen state as it does by default. The preference is written either
 * way, as Firefox keeps in its own preferences what user.js once set.
 */
function placePreferences({ kioskSession }: { kioskSession: boolean }): Readonly<Record<string, boolean>> {
  return { "full-screen-api.ignore-widgets": kioskSession };
}

/**
 * Creates the profile when it does not exist yet, with its own empty certificate store, and writes its preferences
 * on every start, so a profile the household changed by hand returns to what the client needs.
 */
export async function prepareClientProfile(profile: string, tool: CertificateTool = certutil, { kioskSession = false } = {}) {
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  if (!existsSync(join(profile, "cert9.db"))) await tool(["-N", "--empty-password", "-d", `sql:${profile}`]);
  const preferences = { ...clientProfilePreferences, ...placePreferences({ kioskSession }) };
  const lines = Object.entries(preferences).map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`);
  writeFileSync(join(profile, "user.js"), `// Written by the OpenSkyframe client on every start.\n${lines.join("\n")}\n`, { mode: 0o600 });
}

/**
 * Adds the household's certificate authority, from the file given, to the profile's certificate store as trusted to
 * identify servers. A Firefox running on the profile finds it at its next connection, so the wall page opens without
 * a restart. Adding the same certificate again changes nothing.
 */
export async function trustCertificateAuthority(profile: string, file: string, tool: CertificateTool = certutil) {
  const certificate = new X509Certificate(readFileSync(file));
  await tool(["-A", "-d", `sql:${profile}`, "-n", nickname(certificate), "-t", "C,,", "-i", file]);
}
