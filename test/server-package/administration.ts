// What the server package's CI check does in administration, from outside, over HTTPS that trusts only the
// household's certificate authority, signed in with the password the install check claimed the first administrator
// with: set up backups, keeping the recovery key in the file given, use the configured backup destination, ask for a
// backup now, print the Updates notice, and check that administration says the household was restored (#104). It
// exits 1 when administration refuses.
//
//   node test/server-package/administration.ts <address> <certificate authority file> <action> [<recovery key file>]
//
// where <action> is set-up-backups, use-destination, back-up-now, updates, restored or password-reset, which reads the
// new administrator password from standard input and checks that it signs in and the old one does not (#521).
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { testAdministratorPassword } from "../browser/support.ts";

const actions = ["set-up-backups", "use-destination", "back-up-now", "updates", "restored", "password-reset"];
const [address, certificateAuthority, action, recoveryKeyFile, ...rest] = process.argv.slice(2);
if (!address || !certificateAuthority || !actions.includes(action ?? "") || rest.length > 0 || (recoveryKeyFile && action !== "set-up-backups")) {
  console.error(`Usage: node test/server-package/administration.ts <address> <certificate authority file> ${actions.join(" | ")} [<recovery key file>]`);
  process.exit(2);
}
const origin = new URL(address).origin;
const ca = readFileSync(certificateAuthority);

function ask(path: string, method: "GET" | "POST", cookie = "", fields?: Record<string, string>) {
  const body = fields ? new URLSearchParams(fields).toString() : undefined;
  return new Promise<{ status: number; cookie?: string; text: string }>((resolve, reject) => {
    const asked = request(new URL(path, origin), {
      method, ca, timeout: 120_000,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" }),
      },
    }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, cookie: response.headers["set-cookie"]?.[0]?.split(";")[0], text }));
    });
    asked.on("timeout", () => asked.destroy(new Error(`${path} did not answer within 120 seconds`)));
    asked.on("error", reject);
    asked.end(body);
  });
}

if (action === "password-reset") {
  const signIn = async (password: string) => (await ask("/sign-in", "POST", "", { password })).status;
  const [renewed, old] = [await signIn(readFileSync(0, "utf8").replace(/\n$/, "")), await signIn(testAdministratorPassword)];
  if (renewed !== 303 || old !== 401) throw new Error(`The new password was answered with ${renewed}, and the old one with ${old}`);
  console.log("The new administrator password signs in, and the old one does not.");
  process.exit(0);
}

const signedIn = await ask("/sign-in", "POST", "", { password: testAdministratorPassword });
if (!signedIn.cookie) throw new Error(`The administrator could not sign in: ${signedIn.status}`);
const admin = signedIn.cookie;

if (action === "set-up-backups") {
  const shown = await ask("/admin/backups/recovery-key", "POST", admin, {});
  const recoveryKey = /<code class="recovery-key">([^<]+)<\/code>/.exec(shown.text)?.[1];
  if (!recoveryKey) throw new Error(`No recovery key was shown: ${shown.status}`);
  if (recoveryKeyFile) writeFileSync(recoveryKeyFile, recoveryKey + "\n", { mode: 0o600 });
  const confirmed = await ask("/admin/backups/recovery-key/confirm", "POST", admin, { recoveryKey });
  if (confirmed.status !== 303) throw new Error(`The recovery key was not confirmed: ${confirmed.status}`);
  console.log("Backups are set up.");
} else if (action === "use-destination") {
  const used = await ask("/admin/backups/destination", "POST", admin, {});
  if (used.status !== 303) {
    console.log(`The backup destination was not confirmed: ${used.status} ${/role="alert">([^<]*)</.exec(used.text)?.[1] ?? ""}`);
    process.exit(1);
  }
  console.log("The backup destination is confirmed.");
} else if (action === "back-up-now") {
  const backedUp = await ask("/admin/backups", "POST", admin, {});
  if (backedUp.status !== 303) {
    console.log(`The backup was not made: ${backedUp.status}`);
    process.exit(1);
  }
  console.log("A backup was made.");
} else if (action === "restored") {
  const page = await ask("/admin", "GET", admin);
  if (!page.text.includes("<h2>Restored household</h2>")) throw new Error(`Administration does not say the household was restored: ${page.status}`);
  if (!/Backups are set up\. Recovery key fingerprint/.test(page.text)) throw new Error("Backups are not set up after the restore");
  console.log("Administration says the household was restored.");
} else {
  const page = await ask("/admin", "GET", admin);
  const notice = /<h2>Updates<\/h2>([\s\S]*?)<h2>/.exec(page.text)?.[1];
  if (notice === undefined) throw new Error(`The administration page has no Updates notice: ${page.status}`);
  console.log(notice.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}
