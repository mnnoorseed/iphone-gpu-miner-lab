import test from "node:test";
import assert from "node:assert/strict";
import { rewritePoolRelayRequest, splitStratumFrames, PoolRelayFrameLimiter } from "../v3/pool/stratum-relay-policy.js";

const worker = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa.device-123";

test("pool relay pins authorize and submit usernames to the server-selected payout worker", () => {
  const authorize = rewritePoolRelayRequest(JSON.stringify({
    id: 1, method: "mining.authorize", params: ["attacker-wallet.worker", "password"]
  }), worker);
  assert.deepEqual(JSON.parse(authorize), {
    id: 1, method: "mining.authorize", params: [worker, "x"]
  });
  const submit = rewritePoolRelayRequest(JSON.stringify({
    id: 2, method: "mining.submit",
    params: ["attacker-wallet.worker", "job-1", "00000001", "65a0bc00", "01000000"]
  }), worker);
  assert.deepEqual(JSON.parse(submit).params, [worker, "job-1", "00000001", "65a0bc00", "01000000"]);
});

test("pool relay permits only the required bounded Stratum V1 methods", () => {
  assert.match(rewritePoolRelayRequest(JSON.stringify({ id: 1, method: "mining.subscribe", params: ["mini-miner/3"] }), worker), /mining.subscribe/);
  assert.match(rewritePoolRelayRequest(JSON.stringify({ id: 2, method: "mining.extranonce.subscribe", params: [] }), worker), /mining.extranonce.subscribe/);
  assert.match(rewritePoolRelayRequest(JSON.stringify({ id: 3, method: "mining.suggest_difficulty", params: [1] }), worker), /mining.suggest_difficulty/);
  for (const method of ["mining.configure", "server.shutdown", "admin.set_payout", "getblocktemplate"]) {
    assert.throws(() => rewritePoolRelayRequest(JSON.stringify({ id: 4, method, params: [] }), worker), /not allowed/);
  }
});

test("pool relay rejects malformed, oversized, or invalid share submissions", () => {
  for (const raw of ["{", "{}", "x".repeat(65537), JSON.stringify({ id: 0, method: "mining.subscribe", params: [] }),
    JSON.stringify({ id: 5, method: "mining.submit", params: ["x", "job", "0z", "65a0bc00", "01000000"] }),
    JSON.stringify({ id: 6, method: "mining.submit", params: ["x", "job", "00", "1234", "01000000"] })]) {
    assert.throws(() => rewritePoolRelayRequest(raw, worker));
  }
});

test("upstream Stratum framing preserves partial lines and emits complete messages only", () => {
  const first = splitStratumFrames("", "{\"id\":1,\"result\":");
  assert.deepEqual(first.frames, []);
  const second = splitStratumFrames(first.remainder, "true}\r\n{\"method\":\"mining.notify\",\"params\":[] }\npart");
  assert.deepEqual(second.frames, ["{\"id\":1,\"result\":true}\n", "{\"method\":\"mining.notify\",\"params\":[] }\n"]);
  assert.equal(second.remainder, "part");
  assert.throws(() => splitStratumFrames("", "x".repeat(65537)), /exceeds 64 KiB/);
});

test("V3 WebSocket authentication rejects extra or duplicate subprotocols", async () => {
  const { parseV3PoolWebSocketCredentials } = await import("../v3/pool/stratum-relay-policy.js");
  const auth = "mini-miner-v3-auth.12345678-1234-1234-1234-123456789abc." + "a".repeat(64);
  assert.equal(parseV3PoolWebSocketCredentials("mini-miner-v3, " + auth).deviceId,
    "12345678-1234-1234-1234-123456789abc");
  assert.throws(() => parseV3PoolWebSocketCredentials("mini-miner-v3, " + auth + ", extra"));
  assert.throws(() => parseV3PoolWebSocketCredentials("mini-miner-v3, " + auth + ", " + auth));
});

test("per-session relay limiter bounds request rate and queued frames", () => {
  const limiter = new PoolRelayFrameLimiter({
    maxRequestsPerMinute: 3, maxPendingFrames: 1, windowMs: 1000
  });
  assert.equal(limiter.beginFrame(2, 10000), true);
  assert.equal(limiter.beginFrame(1, 10001), false);
  limiter.finishFrame();
  assert.equal(limiter.beginFrame(1, 10002), true);
  assert.equal(limiter.beginFrame(1, 10003), false);
  limiter.finishFrame();
  assert.equal(limiter.beginFrame(1, 11000), true);
  assert.equal(limiter.snapshot().requestCount, 1);
  assert.equal(limiter.snapshot().pendingFrames, 1);
  assert.equal(limiter.beginFrame(0, 11001), false);
});
