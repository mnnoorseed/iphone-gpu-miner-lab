// Resolve the fixed Public Pool endpoint without silently upgrading or downgrading transport.
export function resolvePoolTransport(env) {
  const hostname = String(env?.POOL_HOST || "").trim();
  const port = Number(env?.POOL_PORT);
  const tlsValue = env?.POOL_TLS;
  if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535 ||
      (tlsValue !== "true" && tlsValue !== "false")) {
    throw new Error("Public Pool endpoint configuration is invalid; POOL_HOST, POOL_PORT, and POOL_TLS=true|false are required");
  }
  return Object.freeze({
    hostname,
    port,
    tls: tlsValue === "true",
    secureTransport: tlsValue === "true" ? "on" : "off",
    transport: tlsValue === "true" ? "TLS" : "TCP"
  });
}
