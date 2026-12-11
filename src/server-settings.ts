import { assembledBuildIdentity } from "./build-identity.ts";

/**
 * The settings the server and its commands read from the environment: the data directory, the listener, the
 * certificate, the address browsers use, the backup destination and the build identity when the deployment supplied
 * them, and the certificate authority's own directory, which only the certificate commands read and never the server. A
 * release tree carries the build identity stamped at assembly, which the setting does not replace. The port
 * is absent when the one set is not a port. Without a configured backup destination, backups go to the
 * default one inside the data directory. The command line is how the installation's administrator runs the
 * command-line entry point, as the server and its commands name it: an installation path whose own way differs, such
 * as a wrapper on the PATH, sets it. The certificate command line is how the administrator runs the certificate
 * commands, the same unless an installation path runs them its own way, such as in a one-off container of their own.
 */
export function readServerSettings(environment: Record<string, string | undefined>) {
  const {
    OPENSKYFRAME_DATA_DIR: directory = ".openskyframe",
    OPENSKYFRAME_HOST: host = "127.0.0.1",
    OPENSKYFRAME_PORT: portText = "8443",
    OPENSKYFRAME_TLS_CERT: certPath,
    OPENSKYFRAME_TLS_KEY: keyPath,
    OPENSKYFRAME_ORIGIN: origin,
    OPENSKYFRAME_BUILD_IDENTITY: buildIdentity,
    OPENSKYFRAME_BACKUP_DESTINATION: backupDestination,
    OPENSKYFRAME_CERTIFICATE_AUTHORITY_DIR: certificateAuthorityDirectory = ".openskyframe-certificate-authority",
    OPENSKYFRAME_COMMAND: commandLine,
    OPENSKYFRAME_CERTIFICATE_COMMAND: certificateCommandLine,
  } = environment;
  const port = Number(portText);
  const validPort = Number.isInteger(port) && port >= 1 && port <= 65535;
  return { directory, host, port: validPort ? port : undefined, certPath, keyPath, origin,
    buildIdentity: assembledBuildIdentity ?? (buildIdentity || undefined), backupDestination: backupDestination || undefined,
    certificateAuthorityDirectory, commandLine: commandLine || "node src/command.ts",
    certificateCommandLine: certificateCommandLine || commandLine || "node src/command.ts" };
}

/** The address browsers use when none is configured: the listener's own. */
export function listenerOrigin(host: string, port: number) {
  return `https://${host.includes(":") ? `[${host}]` : host}:${port}`;
}
