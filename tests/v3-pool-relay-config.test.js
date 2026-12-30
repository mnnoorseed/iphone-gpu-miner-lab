import test from "node:test";
import assert from "node:assert/strict";
import { resolvePoolTransport } from "../v3/worker/pool-relay-config.js";

test("Public Pool relay uses published plain TCP endpoint", () => {
  assert.deepEqual(resolvePoolTransport({ POOL_HOST: "public-pool.io", POOL_PORT: "3333", POOL_TLS: "false" }), {
    hostname: "public-pool.io", port: 3333, tls: false, secureTransport: "off", transport: "TCP"
  });
});

test("Public Pool relay uses published TLS endpoint", () => {
  assert.deepEqual(resolvePoolTransport({ POOL_HOST: "public-pool.io", POOL_PORT: "4333", POOL_TLS: "true" }), {
    hostname: "public-pool.io", port: 4333, tls: true, secureTransport: "on", transport: "TLS"
  });
});

test("Public Pool relay rejects missing or malformed transport configuration", () => {
  for (const env of [
    {}, { POOL_HOST: "public-pool.io", POOL_PORT: "3333" },
    { POOL_HOST: "public-pool.io", POOL_PORT: "3333", POOL_TLS: "off" },
    { POOL_HOST: "public-pool.io", POOL_PORT: "0", POOL_TLS: "false" }
  ]) assert.throws(() => resolvePoolTransport(env), /configuration is invalid/);
});
