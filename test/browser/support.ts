import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { firefox, type Page } from "playwright-core";

export function testCertificates(directory: string, serverHost = "127.0.0.1") {
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: directory, stdio: "ignore" });
  openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=OpenSkyframe Browser Test CA",
    "-keyout", "ca.key", "-out", "ca.pem", "-addext", "basicConstraints=critical,CA:TRUE",
    "-addext", "keyUsage=critical,keyCertSign,cRLSign");
  openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=OpenSkyframe browser test",
    "-keyout", "server.key", "-out", "server.csr");
  writeFileSync(join(directory, "server.ext"), `subjectAltName=IP:${serverHost}\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n`);
  openssl("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
    "-days", "1", "-extfile", "server.ext", "-out", "server.pem");
  execFileSync("openssl", ["verify", "-CAfile", "ca.pem", "-verify_ip", serverHost, "server.pem"], {
    cwd: directory, stdio: ["ignore", "ignore", "inherit"],
  });
  return { certPath: join(directory, "server.pem"), keyPath: join(directory, "server.key"), caPath: join(directory, "ca.pem") };
}

export function launchTrustedFirefox(profile: string, caPath: string) {
  mkdirSync(profile, { recursive: true });
  const trustStore = `sql:${profile}`;
  execFileSync("certutil", ["-N", "--empty-password", "-d", trustStore], { stdio: "ignore" });
  execFileSync("certutil", ["-A", "-d", trustStore, "-n", "OpenSkyframe Browser Test CA", "-t", "C,,", "-i", caPath], { stdio: "ignore" });
  return firefox.launchPersistentContext(profile, { ignoreHTTPSErrors: false });
}


const testAdministratorPassword = "window garden night lamp";

export async function signInTestAdministrator(admin: Page) {
  await admin.getByRole("heading", { name: "Administrator sign-in" }).waitFor();
  await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
  await admin.getByRole("button", { name: "Sign in" }).click();
  await admin.getByRole("heading", { name: "Household administration" }).waitFor();
}

export async function claimAndPairWall(admin: Page, wall: Page, origin: string, setupCode: string) {
  await admin.goto(origin);
  await admin.getByLabel("Setup code").fill(setupCode);
  await admin.getByLabel("Administrator password").fill(testAdministratorPassword);
  await admin.getByLabel("Household timezone").selectOption("America/Chicago");
  await admin.getByRole("button", { name: "Create administrator" }).click();
  await signInTestAdministrator(admin);
  await pairWall(admin, wall, origin);
}

export async function pairWall(admin: Page, wall: Page, origin: string) {
  await wall.goto(origin + "/wall");
  await wall.getByLabel("Server URL").fill(origin);
  await wall.getByRole("button", { name: "Connect display" }).click();
  await wall.getByRole("heading", { name: "Pair this wall display" }).waitFor();
  const code = (await wall.locator("code").innerText()).trim();
  await admin.getByLabel("Pairing code").fill(code);
  await admin.getByRole("button", { name: "Approve display" }).click();
  await admin.getByRole("status").filter({ hasText: "Wall display approved" }).waitFor();
  await wall.locator("[data-paired-calendar]").waitFor();
}
