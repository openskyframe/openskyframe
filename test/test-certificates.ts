import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Makes, with OpenSSL, a private certificate authority and a server certificate it signed for a listener at an IP
 * address, in a directory: what a household that runs its own authority configures the server with.
 */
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
