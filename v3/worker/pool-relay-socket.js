import { connect } from "cloudflare:sockets";
import { resolvePoolTransport } from "./pool-relay-config.js";

// The Worker environment is the sole authority for the fixed upstream endpoint.
// Browser WSS remains independent from this Worker-to-Public-Pool TCP/TLS setting.
export function connectPublicPool(env) {
  const { hostname, port, secureTransport } = resolvePoolTransport(env);
  return connect({ hostname, port }, { secureTransport, allowHalfOpen: true });
}
