import test from "node:test";
import assert from "node:assert/strict";
import { resolvePoolTransport } from "../v3/worker/pool-relay-config.js";

test("Public Pool relay uses plain TCP when POOL_TLS is false", () => {
  assert.deepEqual(resolvePoolTransport({ POOL_HOST: "public-pool.io", POOL_PORT: "13333", POOL_TLS: "false" }), {
    hostname: "public-pool.io", port: 13333, tls: false, secureTransport: "off", transport: "TCP"
  });
});

test("Public Pool relay uses TLS when POOL_TLS is true", () => {
  assert.deepEqual(resolvePoolTransport({ POOL_HOST: "public-pool.io", POOL_PORT: "14333", POOL_TLS: "true" }), {
    hostname: "public-pool.io", port: 14333, tls: true, secureTransport: "on", transport: "TLS"
  });
});

test("Public Pool relay rejects missing or malformed transport configuration", () => {
  for (const env of [
    {}, { POOL_HOST: "public-pool.io", POOL_PORT: "13333" },
    { POOL_HOST: "public-pool.io", POOL_PORT: "13333", POOL_TLS: "off" },
    { POOL_HOST: "public-pool.io", POOL_PORT: "0", POOL_TLS: "false" }
  ]) assert.throws(() => resolvePoolTransport(env), /configuration is invalid/);
});
