import { connect } from "cloudflare:sockets";

// Pool destination is controlled only by the deployed Worker environment.
// Keep TLS mandatory: this socket is the Worker-to-Stratum transport, not browser WSS.
export function connectPublicPoolTls(env) {
  const hostname = String(env?.POOL_HOST || "").trim();
  const port = Number(env?.POOL_PORT);
  const useTls = env?.POOL_TLS === "true";
  if (!hostname || !Number.isInteger(port) || port < 1 || port > 65535 || !useTls) {
    throw new Error("Public Pool endpoint configuration is invalid; POOL_HOST, POOL_PORT, and POOL_TLS=true are required");
  }
  return connect({ hostname, port }, { secureTransport: "on", allowHalfOpen: true });
}
