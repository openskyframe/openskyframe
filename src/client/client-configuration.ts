// The packaged client's configuration: the server address it opens and the household's certificate authority it was
// given. It holds no display pairing credential: that stays in the client's own browser profile (spec #90).
import { X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Where the client keeps its configuration and its browser profile, by the XDG base directory rules. */
export interface ClientDirectories {
  /** The configuration: the saved server address and certificate authority. */
  configuration: string;
  /** The client's own Firefox profile. */
  profile: string;
}

export function clientDirectories(environment: Readonly<Record<string, string | undefined>> = process.env): ClientDirectories {
  const home = environment.HOME || homedir();
  const configHome = environment.XDG_CONFIG_HOME || join(home, ".config");
  const dataHome = environment.XDG_DATA_HOME || join(home, ".local", "share");
  return { configuration: join(configHome, "openskyframe-client"), profile: join(dataHome, "openskyframe-client", "profile") };
}

const configurationFile = "client.json";
const certificateAuthorityFile = "certificate-authority.pem";

export interface ClientConfiguration {
  /** The server's HTTPS origin, such as https://192.168.1.20:8443. */
  serverAddress: string;
}

/** The saved configuration, or nothing before the first address was saved. */
export function readClientConfiguration(directory: string): ClientConfiguration | undefined {
  const file = join(directory, configurationFile);
  if (!existsSync(file)) return undefined;
  const { serverAddress } = JSON.parse(readFileSync(file, "utf8")) as { serverAddress?: unknown };
  if (typeof serverAddress !== "string") return undefined;
  return { serverAddress };
}

/** The saved certificate authority's file, when one was given. */
export function savedCertificateAuthority(directory: string) {
  const file = join(directory, certificateAuthorityFile);
  return existsSync(file) ? file : undefined;
}

/** Writes a file whole or not at all, readable by only its owner. */
function writeWhole(file: string, contents: string) {
  writeFileSync(`${file}.part`, contents, { mode: 0o600 });
  renameSync(`${file}.part`, file);
}

/**
 * Saves the server address and, when one was given, the certificate authority it was verified with. Returns the
 * saved certificate authority's file.
 */
export function saveClientConfiguration(directory: string, configuration: ClientConfiguration, certificateAuthority?: X509Certificate) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (certificateAuthority) writeWhole(join(directory, certificateAuthorityFile), certificateAuthority.toString());
  writeWhole(join(directory, configurationFile), `${JSON.stringify({ serverAddress: configuration.serverAddress }, null, 2)}\n`);
  return savedCertificateAuthority(directory);
}
