/**
 * The settings the server and its commands read from the environment: the data directory, the listener, the
 * certificate, the address browsers use, and the build identity when the deployment supplied one. The port is
 * absent when the one set is not a port.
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
  } = environment;
  const port = Number(portText);
  const validPort = Number.isInteger(port) && port >= 1 && port <= 65535;
  return { directory, host, port: validPort ? port : undefined, certPath, keyPath, origin, buildIdentity: buildIdentity || undefined };
}

/** The address browsers use when none is configured: the listener's own. */
export function listenerOrigin(host: string, port: number) {
  return `https://${host.includes(":") ? `[${host}]` : host}:${port}`;
}
