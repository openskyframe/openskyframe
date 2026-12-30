// What CI does as the administrator of a Compose installation after the install check has claimed it (spec #90):
// sets up backups, as an update needs them, keeping the recovery key in the file given; uses the configured backup
// destination; asks for a backup now; reads the Updates section of administration; and, after a restore (#104),
// checks that administration says the household was restored, and after a reset of the administrator password (#521)
// that the new one signs in and the old one does not. It signs in with the install check's administrator
// password, over HTTPS that trusts the certificate authority NODE_EXTRA_CA_CERTS names.
//
//   node test/compose-path.ts set-up-backups <address> [<recovery key file>]
//   node test/compose-path.ts use-destination | back-up-now | updates | restored <address>
//   node test/compose-path.ts password-reset <address>, with the new administrator password on standard input
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { testAdministratorPassword } from "./browser/support.ts";

/** Signs in as the install check's administrator and sends requests with the session, from the address's origin. */
async function administrator(address: string) {
  const origin = new URL(address).origin;
  const post = (path: string, fields: Record<string, string>, cookie = "") => fetch(origin + path, {
    method: "POST", redirect: "manual", body: new URLSearchParams(fields), headers: { Origin: origin, Cookie: cookie },
  });
  const signedIn = await post("/sign-in", { password: testAdministratorPassword });
  const cookie = signedIn.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, `Signing in was answered with ${signedIn.status} and no session`);
  return {
    post: (path: string, fields: Record<string, string> = {}) => post(path, fields, cookie),
    get: (path: string) => fetch(origin + path, { redirect: "manual", headers: { Cookie: cookie } }),
  };
}

/** Sets up backups as an administrator does: a recovery key, typed back, and the configured backup destination used. */
export async function setUpBackups(address: string, recoveryKeyFile?: string) {
  const admin = await administrator(address);
  const shown = await admin.post("/admin/backups/recovery-key");
  const recoveryKey = (await shown.text()).match(/<code class="recovery-key">([^<]+)<\/code>/)?.[1];
  assert.ok(recoveryKey, `Asking for a recovery key was answered with ${shown.status} and no key`);
  if (recoveryKeyFile) writeFileSync(recoveryKeyFile, recoveryKey + "\n", { mode: 0o600 });
  const confirmed = await admin.post("/admin/backups/recovery-key/confirm", { recoveryKey });
  assert.equal(confirmed.status, 303, "Expected the recovery key to be confirmed");
  const used = await admin.post("/admin/backups/destination");
  assert.equal(used.status, 303, "Expected the configured backup destination to be used");
  const backedUp = await admin.post("/admin/backups");
  assert.equal(backedUp.status, 303, "Expected Back up now to write a backup archive");
}

/** Asks administration for a backup now, or to use the configured backup destination. */
async function ask(address: string, path: "/admin/backups" | "/admin/backups/destination") {
  const answered = await (await administrator(address)).post(path);
  assert.equal(answered.status, 303, `Expected ${path} to be done, and it was answered with ${answered.status}`);
}

/** That administration says the household was restored, and that backups are set up with the archive's recovery key. */
export async function restored(address: string) {
  const page = await (await (await administrator(address)).get("/admin")).text();
  assert.match(page, /<h2>Restored household<\/h2>/, "Expected administration to say the household was restored");
  assert.match(page, /Backups are set up\. Recovery key fingerprint/, "Expected backups set up after the restore");
}

/** That a new administrator password signs in, and the one from before its reset is refused as wrong. */
export async function passwordReset(address: string, newPassword: string) {
  const origin = new URL(address).origin;
  const signIn = async (password: string) => (await fetch(origin + "/sign-in", {
    method: "POST", redirect: "manual", body: new URLSearchParams({ password }), headers: { Origin: origin },
  })).status;
  assert.equal(await signIn(newPassword), 303, "Expected the new administrator password to sign in");
  assert.equal(await signIn(testAdministratorPassword), 401, "Expected the old administrator password to be refused");
}

/** The Updates section of administration, as text. */
export async function updatesSection(address: string) {
  const page = await (await (await administrator(address)).get("/admin")).text();
  const section = page.match(/<h2>Updates<\/h2>([\s\S]*?)(?=<h2>|<\/section>)/)?.[1] ?? "";
  return section.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, address, recoveryKeyFile] = process.argv.slice(2);
  if (command === "set-up-backups" && address) {
    await setUpBackups(address, recoveryKeyFile);
    console.log("Backups are set up.");
  } else if (command === "use-destination" && address) {
    await ask(address, "/admin/backups/destination");
    console.log("The backup destination is confirmed.");
  } else if (command === "back-up-now" && address) {
    await ask(address, "/admin/backups");
    console.log("A backup archive was written.");
  } else if (command === "restored" && address) {
    await restored(address);
    console.log("Administration says the household was restored.");
  } else if (command === "password-reset" && address) {
    await passwordReset(address, readFileSync(0, "utf8").replace(/\n$/, ""));
    console.log("The new administrator password signs in, and the old one does not.");
  } else if (command === "updates" && address) {
    console.log(await updatesSection(address));
  } else {
    console.error("Usage: node test/compose-path.ts set-up-backups <address> [<recovery key file>] | use-destination | back-up-now | updates | restored | password-reset <address>");
    process.exitCode = 2;
  }
}
