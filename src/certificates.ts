// The household's private certificate authority and the server certificate it signs for the server's LAN address,
// issued with OpenSSL as the README's procedure once issued them by hand. The certificate authority's key is kept in
// a directory of its own that only the account running the command can enter, apart from every directory the server
// reads, so the server's account cannot read it; the server certificate and its key go where the server's settings
// name them, readable only by the account that owns the certificate directory, which is the server's.
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import {
  chmodSync, chownSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { isIP } from "node:net";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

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

/** A failure the certificate setup reports as its one-line reason. Nothing was changed by it. */
export class CertificateSetupRefused extends Error {}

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
      + "which the server reads. Nothing was changed.");
  }
  if (!existsSync(locations.authorityDirectory)) return;
  const status = lstatSync(locations.authorityDirectory);
  if (!status.isDirectory() || (process.getuid && status.uid !== process.getuid())) {
    throw new CertificateSetupRefused(
      `${locations.authorityDirectory} must be a directory that belongs to the account running this command. Nothing was changed.`);
  }
}

function openssl(args: readonly string[], environment: Record<string, string | undefined>) {
  try {
    execFileSync("openssl", args, { env: { PATH: process.env.PATH, ...environment }, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new CertificateSetupRefused("OpenSSL was not found. Install the openssl package and run the command again. Nothing was changed.");
    }
    const said = error instanceof Error && "stderr" in error ? String(error.stderr).trim().split("\n").at(-1) : "";
    throw new CertificateSetupRefused(`OpenSSL could not issue the certificate${said ? `: ${said}` : ""}. Nothing was changed.`);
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
function place(written: string, path: string, mode: number) {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o755 });
  const beside = `${path}.part`;
  writeFileSync(beside, readFileSync(written), { mode, flag: "w" });
  chmodSync(beside, mode);
  if (process.getuid?.() === 0) {
    const owner = statSync(directory);
    chownSync(beside, owner.uid, owner.gid);
  }
  renameSync(beside, path);
}

function issueAuthority(locations: CertificateLocations, environment: Record<string, string | undefined>) {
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
    renameSync(join(temporary, authorityCertificateFile), certificate);
  });
}

function issueServerCertificate(locations: CertificateLocations, address: string, environment: Record<string, string | undefined>) {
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
    place(key, locations.keyPath, 0o600);
    place(certificate, locations.certPath, 0o644);
  });
  publishAuthority(locations);
}

/** Writes the certificate authority file beside the server certificate, when it is not there already. */
function publishAuthority(locations: CertificateLocations) {
  const published = certificateAuthorityFile(locations);
  const certificate = readFileSync(authorityPaths(locations.authorityDirectory).certificate);
  if (existsSync(published) && readFileSync(published).equals(certificate)) return;
  place(authorityPaths(locations.authorityDirectory).certificate, published, 0o644);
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
 * authority and the server certificate for the address are both there, it does nothing and says so.
 */
export function setUpCertificates(locations: CertificateLocations, address: string, environment: Record<string, string | undefined>): CertificateSetup {
  checkAuthorityDirectory(locations);
  const authority = authorityPaths(locations.authorityDirectory);
  const present = (path: string) => existsSync(path);
  const authorityThere = [authority.key, authority.certificate].map(present);
  const serverThere = [locations.keyPath, locations.certPath].map(present);
  if (authorityThere.every(Boolean) && serverThere.every(Boolean)) {
    const issued = issuedFor(locations, address);
    if (!issued.signed) {
      throw new CertificateSetupRefused(
        `The server certificate ${locations.certPath} was not issued by the certificate authority in ${locations.authorityDirectory}. Nothing was changed.`);
    }
    if (!issued.covers) {
      throw new CertificateSetupRefused(`The server certificate is for ${issued.address ?? "another address"}, not ${address}. Nothing was changed. `
        + `To change the address, run renew-certificate --address ${address}.`);
    }
    publishAuthority(locations);
    return { outcome: "unchanged" };
  }
  const existing = [authority.key, authority.certificate, locations.keyPath, locations.certPath].filter(present);
  if ((authorityThere.some(Boolean) && !authorityThere.every(Boolean)) || serverThere.some(Boolean)) {
    throw new CertificateSetupRefused(`${existing.join(" and ")} exist${existing.length === 1 ? "s" : ""} already, `
      + "without the rest of a certificate setup. Nothing was changed.");
  }
  const kept = authorityThere.every(Boolean);
  if (!kept) issueAuthority(locations, environment);
  issueServerCertificate(locations, address, environment);
  return { outcome: "issued", authority: kept ? "kept" : "issued" };
}

/**
 * Issues a new server certificate and key from the certificate authority already there, for the address given or
 * else the one the server certificate in place is for, so that a device that trusts the authority needs no change.
 * Gives the address it was issued for.
 */
export function renewServerCertificate(locations: CertificateLocations, address: string | undefined, environment: Record<string, string | undefined>) {
  checkAuthorityDirectory(locations);
  const authority = authorityPaths(locations.authorityDirectory);
  if (!existsSync(authority.key) || !existsSync(authority.certificate)) {
    throw new CertificateSetupRefused(
      `There is no certificate authority in ${locations.authorityDirectory}. Run set-up-certificates first. Nothing was changed.`);
  }
  let renewedFor = address;
  if (!renewedFor && existsSync(locations.certPath)) renewedFor = addressOf(new X509Certificate(readFileSync(locations.certPath)));
  if (!renewedFor) {
    throw new CertificateSetupRefused("Give the server's address with --address: there is no server certificate to read it from. Nothing was changed.");
  }
  issueServerCertificate(locations, renewedFor, environment);
  return renewedFor;
}
