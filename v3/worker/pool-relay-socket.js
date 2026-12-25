import { connect } from "cloudflare:sockets";

// Fixed public endpoint and TLS mode. No device-controlled destination or transport options.
export function connectPublicPoolTls() {
  return connect({ hostname: "public-pool.io", port: 14333 }, { secureTransport: "on", allowHalfOpen: true });
}
