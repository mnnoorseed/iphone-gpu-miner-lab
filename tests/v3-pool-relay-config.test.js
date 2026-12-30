import test from "node:test";
import assert from "node:assert/strict";
import { resolvePoolTransport } from "../v3/worker/pool-relay-config.js";

test("V3 relay accepts only Public Pool PPLNS over TLS", () => {
  assert.deepEqual(resolvePoolTransport({
    POOL_HOST: "public-pool.io", POOL_PORT: "14333", POOL_TLS: "true"
  }), {
    hostname: "public-pool.io", port: 14333, tls: true,
    secureTransport: "on", transport: "TLS", poolMode: "PPLNS"
  });
});

test("V3 relay rejects Solo endpoints and plaintext PPLNS", () => {
  for (const env of [
    { POOL_HOST: "public-pool.io", POOL_PORT: "3333", POOL_TLS: "false" },
    { POOL_HOST: "public-pool.io", POOL_PORT: "4333", POOL_TLS: "true" },
    { POOL_HOST: "public-pool.io", POOL_PORT: "13333", POOL_TLS: "false" },
    { POOL_HOST: "example.com", POOL_PORT: "14333", POOL_TLS: "true" },
    { POOL_HOST: "public-pool.io", POOL_PORT: "14333", POOL_TLS: "false" },
    {}, { POOL_HOST: "public-pool.io", POOL_PORT: "14333" }
  ]) assert.throws(() => resolvePoolTransport(env), /PPLNS-only/);
});
