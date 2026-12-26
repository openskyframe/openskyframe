// The household's private certificate authority and the server certificate it signs for the server's LAN address,
// issued with OpenSSL as the README's procedure once issued them by hand. The certificate authority's key is kept in
// a directory of its own that only the account running the command can enter, apart from every directory the server
// reads, so the server's account cannot read it; the server certificate and its key go where the server's settings
// name them, readable only by the account that owns the certificate directory, which is the server's.
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { writeWholeSync } from "./part-written-file.ts";

/** Where the certificate setup reads and writes, from the settings the server and its commands read. */
export interface CertificateLocations {
  /** The certificate authority's own directory, which holds its key and its certificate. */
  authorityDirectory: string;
  /** The server certificate the server is configured with. */
  certPath: string;
  /** The server certificate's key the server is configured with. */
  keyPath: string;
  /** The data directory, which the server's account reads and writes. */
  dataDirectory: string;
}

/**
 * A failure the certificate setup reports in one line: its reason, then what it had written before it stopped, or
 * that nothing was changed, then what to do next, when there is something to say.
 */
export class CertificateSetupRefused extends Error {
  /** The reason alone, without what was written. */
  readonly reason: string;

  constructor(reason: string, written: readonly string[] = [], next = "") {
    super([reason, written.length === 0 ? "Nothing was changed."
      : `${written.join(" and ")} ${written.length === 1 ? "was" : "were"} written before it stopped, and nothing else was changed.`, next]
      .filter(Boolean).join(" "));
    this.reason = reason;
  }
}

/** The first line of what an error says, such as "EACCES: permission denied, open '/etc/openskyframe/tls/server.key'". */
function reasonOf(error: unknown) {
  if (error instanceof CertificateSetupRefused) return error.reason;
  const said = (error instanceof Error ? error.message : String(error)).split("\n")[0]?.trim();
  return said ? `${said}${/[.!?]$/.test(said) ? "" : "."}` : "The certificate setup failed.";
}

/**
 * Runs a certificate setup, keeping the files it writes as it goes, so that a failure says which of them it had
 * written before it stopped instead of that nothing was changed.
 */
function settingUp<T>(setUp: (written: string[]) => T): T {
  const written: string[] = [];
  try {
    return setUp(written);
  } catch (error) {
    if (error instanceof CertificateSetupRefused && written.length === 0) throw error;
    throw new CertificateSetupRefused(reasonOf(error), written);
  }
}

/** How long the certificate authority is valid, in days, as in the README's procedure. */
const authorityDays = 3650;
/** How long a server certificate is valid, in days: a renewal issues the next one from the same authority. */
const serverCertificateDays = 365;

const authorityKeyFile = "ca.key";
const authorityCertificateFile = "ca.pem";
const authoritySerialFile = "ca.srl";

function authorityPaths(directory: string) {
  return { key: join(directory, authorityKeyFile), certificate: join(directory, authorityCertificateFile) };
}

/**
 * The copy of the certificate authority file beside the server certificate, which an installer copies to each device
 * that opens OpenSkyframe. It holds no secret.
 */
export function certificateAuthorityFile(locations: CertificateLocations) {
  return join(dirname(locations.certPath), authorityCertificateFile);
}

/** Whether a name is an IP address or a host name a server certificate can be issued for. */
export function isServerAddress(address: string) {
  return isIP(address) !== 0
    || (address.length <= 253 && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(address));
}

function within(path: string, directory: string) {
  const relation = relative(resolve(directory), resolve(path));
  return relation === "" || (!relation.startsWith("..") && !isAbsolute(relation));
}

/** Refuses a certificate authority directory that the server's account reads: its key would be in the server's reach. */
function checkAuthorityDirectory(locations: CertificateLocations) {
  const read = [dirname(locations.certPath), dirname(locations.keyPath), locations.dataDirectory];
  if (read.some((directory) => within(locations.authorityDirectory, directory) || within(directory, locations.authorityDirectory))) {
    throw new CertificateSetupRefused(
      "Set OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR to a directory apart from the certificate directory and the data directory, "
      + "which the server reads.");
  }
  if (!existsSync(locations.authorityDirectory)) return;
  const status = lstatSync(locations.authorityDirectory);
  if (!status.isDirectory() || (process.getuid && status.uid !== process.getuid())) {
    throw new CertificateSetupRefused(
      `${locations.authorityDirectory} must be a directory that belongs to the account running this command.`);
  }
}

function openssl(args: readonly string[], environment: Record<string, string | undefined>) {
  try {
    execFileSync("openssl", args, { env: { PATH: process.env.PATH, ...environment }, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new CertificateSetupRefused("OpenSSL was not found. Install the openssl package and run the command again.");
    }
    const said = error instanceof Error && "stderr" in error ? String(error.stderr).trim().split("\n").at(-1) : "";
    throw new CertificateSetupRefused(`OpenSSL could not issue the certificate${said ? `: ${said}` : ""}.`);
  }
}

/** A private directory to write in beside the files' final place, removed whatever happens. */
function issuingIn<T>(directory: string, issue: (temporary: string) => T) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(directory, ".issuing-"));
  try {
    return issue(temporary);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

/** Puts a written file in its place, owner-only or readable by all, and, when run as root, owned as its directory is. */
function place(issued: string, path: string, mode: number, written: string[]) {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o755 });
  const owner = process.getuid?.() === 0 ? statSync(directory) : undefined;
  writeWholeSync(path, readFileSync(issued), { mode, owner: owner && { uid: owner.uid, gid: owner.gid } });
  written.push(path);
}

function issueAuthority(locations: CertificateLocations, environment: Record<string, string | undefined>, written: string[]) {
  const { key, certificate } = authorityPaths(locations.authorityDirectory);
  mkdirSync(locations.authorityDirectory, { recursive: true, mode: 0o700 });
  chmodSync(locations.authorityDirectory, 0o700);
  issuingIn(locations.authorityDirectory, (temporary) => {
    openssl(["req", "-x509", "-newkey", "rsa:3072", "-nodes", "-days", String(authorityDays), "-subj", "/CN=OpenSkyframe LAN CA",
      "-keyout", join(temporary, authorityKeyFile), "-out", join(temporary, authorityCertificateFile),
      "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign"], environment);
    chmodSync(join(temporary, authorityKeyFile), 0o600);
    chmodSync(join(temporary, authorityCertificateFile), 0o644);
    renameSync(join(temporary, authorityKeyFile), key);
    written.push(key);
    renameSync(join(temporary, authorityCertificateFile), certificate);
    written.push(certificate);
  });
}

function issueServerCertificate(locations: CertificateLocations, address: string, environment: Record<string, string | undefined>, written: string[]) {
  const authority = authorityPaths(locations.authorityDirectory);
  // Written in the certificate authority's own directory, which only the account running the command can enter.
  issuingIn(locations.authorityDirectory, (temporary) => {
    const key = join(temporary, "server.key");
    const request = join(temporary, "server.csr");
    const extensions = join(temporary, "server.ext");
    const certificate = join(temporary, "server.pem");
    openssl(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=OpenSkyframe LAN server", "-keyout", key, "-out", request],
      environment);
    const name = isIP(address) ? `IP:${address}` : `DNS:${address}`;
    writeFileSync(extensions, `subjectAltName=${name}\nbasicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\n`);
    openssl(["x509", "-req", "-in", request, "-CA", authority.certificate, "-CAkey", authority.key,
      "-CAserial", join(locations.authorityDirectory, authoritySerialFile), "-CAcreateserial",
      "-days", String(serverCertificateDays), "-extfile", extensions, "-out", certificate], environment);
    openssl(["verify", "-CAfile", authority.certificate, isIP(address) ? "-verify_ip" : "-verify_hostname", address, certificate],
      environment);
    place(key, locations.keyPath, 0o600, written);
    place(certificate, locations.certPath, 0o644, written);
  });
  publishAuthority(locations, written);
}

/** Writes the certificate authority file beside the server certificate, when it is not there already. */
function publishAuthority(locations: CertificateLocations, written: string[]) {
  const published = certificateAuthorityFile(locations);
  const certificate = readFileSync(authorityPaths(locations.authorityDirectory).certificate);
  if (existsSync(published) && readFileSync(published).equals(certificate)) return;
  place(authorityPaths(locations.authorityDirectory).certificate, published, 0o644, written);
}

/** The address a server certificate was issued for: its first IP address or host name. */
function addressOf(certificate: X509Certificate) {
  const name = certificate.subjectAltName?.split(", ").map((entry) => /^(?:IP Address|DNS):(.+)$/.exec(entry)?.[1]).find(Boolean);
  return name;
}

/** Whether the server certificate in place is one the certificate authority signed for the address. */
function issuedFor(locations: CertificateLocations, address: string) {
  const authority = new X509Certificate(readFileSync(authorityPaths(locations.authorityDirectory).certificate));
  const server = new X509Certificate(readFileSync(locations.certPath));
  const covers = isIP(address) ? server.checkIP(address) !== undefined : server.checkHost(address) !== undefined;
  return { signed: server.verify(authority.publicKey), covers, address: addressOf(server) };
}

export type CertificateSetup =
  | { outcome: "issued"; authority: "issued" | "kept" }
  | { outcome: "unchanged" };

/**
 * Issues the certificate authority and a server certificate for an address, where neither is there yet; with the
 * authority already there, the server certificate only. It changes no key or certificate that exists: when the
 * authority and the server certificate for the address are both there, it does nothing and says so. `renewCommandLine`
 * is how the administrator renews the server certificate on the installation, which a refusal names.
 */
export function setUpCertificates(
  locations: CertificateLocations, address: string, environment: Record<string, string | undefined>, renewCommandLine: string,
): CertificateSetup {
  return settingUp((written) => {
    checkAuthorityDirectory(locations);
    const authority = authorityPaths(locations.authorityDirectory);
    const present = (path: string) => existsSync(path);
    const authorityThere = [authority.key, authority.certificate].map(present);
    const serverThere = [locations.keyPath, locations.certPath].map(present);
    if (authorityThere.every(Boolean) && serverThere.every(Boolean)) {
      const issued = issuedFor(locations, address);
      if (!issued.signed) {
        throw new CertificateSetupRefused(
          `The server certificate ${locations.certPath} was not issued by the certificate authority in ${locations.authorityDirectory}.`);
      }
      if (!issued.covers) {
        throw new CertificateSetupRefused(`The server certificate is for ${issued.address ?? "another address"}, not ${address}.`, [],
          `To change the address, run ${renewCommandLine} --address ${address}.`);
      }
      publishAuthority(locations, written);
      return { outcome: "unchanged" };
    }
    const existing = [authority.key, authority.certificate, locations.keyPath, locations.certPath].filter(present);
    if ((authorityThere.some(Boolean) && !authorityThere.every(Boolean)) || serverThere.some(Boolean)) {
      throw new CertificateSetupRefused(`${existing.join(" and ")} exist${existing.length === 1 ? "s" : ""} already, `
        + "without the rest of a certificate setup.");
    }
    const kept = authorityThere.every(Boolean);
    if (!kept) issueAuthority(locations, environment, written);
    issueServerCertificate(locations, address, environment, written);
    return { outcome: "issued", authority: kept ? "kept" : "issued" };
  });
}

/**
 * Issues a new server certificate and key from the certificate authority already there, for the address given or
 * else the one the server certificate in place is for, so that a device that trusts the authority needs no change.
 * Gives the address it was issued for.
 */
export function renewServerCertificate(locations: CertificateLocations, address: string | undefined, environment: Record<string, string | undefined>) {
  return settingUp((written) => {
    checkAuthorityDirectory(locations);
    const authority = authorityPaths(locations.authorityDirectory);
    if (!existsSync(authority.key) || !existsSync(authority.certificate)) {
      throw new CertificateSetupRefused(`There is no certificate authority in ${locations.authorityDirectory}. Run set-up-certificates first.`);
    }
    let renewedFor = address;
    if (!renewedFor && existsSync(locations.certPath)) renewedFor = addressOf(new X509Certificate(readFileSync(locations.certPath)));
    if (!renewedFor) throw new CertificateSetupRefused("Give the server's address with --address: there is no server certificate to read it from.");
    issueServerCertificate(locations, renewedFor, environment, written);
    return renewedFor;
  });
}
