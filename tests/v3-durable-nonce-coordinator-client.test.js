import test from "node:test";
import assert from "node:assert/strict";
import { DurableNonceCoordinatorClient } from "../v3/deep-core/durable-nonce-coordinator-client.js";

test("client sends bearer token server-side and parses durable epoch, lease, and invalidation responses", async () => {
  const calls = [];
  const responses = [
    { ok: true, epoch: { workId: "a".repeat(64), generation: 3, active: true } },
    { ok: true, lease: { leaseId: "lease-0001", workId: "a".repeat(64), generation: 3, owner: "device-a", startNonce: 0, endExclusive: 100, batchSize: 100 } },
    { ok: true, invalidated: true }
  ];
  const client = new DurableNonceCoordinatorClient({
    token: "0123456789abcdef0123456789abcdef",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(responses.shift()), { status: 200, headers: { "content-type": "application/json" } });
    }
  });
  const epoch = await client.startEpoch({ workId: "a".repeat(64) });
  const lease = await client.lease({ workId: epoch.workId, generation: epoch.generation, batchSize: 100, owner: "device-a", clientRequestId: "request-0000001" });
  const invalidated = await client.invalidateEpoch({ workId: epoch.workId, generation: epoch.generation });
  assert.equal(epoch.generation, 3);
  assert.equal(lease.batchSize, 100);
  assert.equal(invalidated, true);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.init.headers.authorization === "Bearer 0123456789abcdef0123456789abcdef"));
  assert.deepEqual(calls.map(call => new URL(call.url).pathname), ["/epoch/start", "/lease", "/epoch/invalidate"]);
});

test("client rejects weak tokens, non-HTTPS endpoints, and coordinator errors", async () => {
  assert.throws(() => new DurableNonceCoordinatorClient({ token: "short", fetchImpl: async () => {} }), /at least 16/);
  assert.throws(() => new DurableNonceCoordinatorClient({ token: "0123456789abcdef", url: "http://remote.invalid", fetchImpl: async () => {} }), /HTTPS/);
  const client = new DurableNonceCoordinatorClient({
    token: "0123456789abcdef",
    fetchImpl: async () => new Response(JSON.stringify({ ok: false, error: "stale epoch" }), { status: 400 })
  });
  await assert.rejects(client.startEpoch({ workId: "b".repeat(64) }), /stale epoch/);
});
