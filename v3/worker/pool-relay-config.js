// Mini Miner V3 is PPLNS-only. Solo endpoints and plaintext transport are rejected.
export function resolvePoolTransport(env) {
  const hostname = String(env?.POOL_HOST || "").trim().toLowerCase();
  const port = Number(env?.POOL_PORT);
  const tlsValue = env?.POOL_TLS;
  if (hostname !== "public-pool.io" || port !== 14333 || tlsValue !== "true") {
    throw new Error("V3 pool relay is PPLNS-only: public-pool.io:14333 with TLS is required");
  }
  return Object.freeze({
    hostname: "public-pool.io",
    port: 14333,
    tls: true,
    secureTransport: "on",
    transport: "TLS",
    poolMode: "PPLNS"
  });
}
