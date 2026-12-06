import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { firefox } from "playwright-core";

export function testCertificates(directory: string) {
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: directory, stdio: "ignore" });
  openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=OpenSkyframe Browser Test CA",
    "-keyout", "ca.key", "-out", "ca.pem", "-addext", "basicConstraints=critical,CA:TRUE",
    "-addext", "keyUsage=critical,keyCertSign,cRLSign");
  openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=OpenSkyframe browser test",
    "-keyout", "server.key", "-out", "server.csr");
  writeFileSync(join(directory, "server.ext"), "subjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\n");
  openssl("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
    "-days", "1", "-extfile", "server.ext", "-out", "server.pem");
  return { certPath: join(directory, "server.pem"), keyPath: join(directory, "server.key"), caPath: join(directory, "ca.pem") };
}

export function launchTrustedFirefox(profile: string, caPath: string) {
  mkdirSync(profile, { recursive: true });
  const trustStore = `sql:${profile}`;
  execFileSync("certutil", ["-N", "--empty-password", "-d", trustStore], { stdio: "ignore" });
  execFileSync("certutil", ["-A", "-d", trustStore, "-n", "OpenSkyframe Browser Test CA", "-t", "C,,", "-i", caPath], { stdio: "ignore" });
  return firefox.launchPersistentContext(profile, { ignoreHTTPSErrors: false });
}
