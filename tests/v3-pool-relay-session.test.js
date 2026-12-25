import test from "node:test";
import assert from "node:assert/strict";
import { V3PoolRelaySession } from "../v3/worker/pool-relay-session.js";

function stateFixture() {
  const calls = [];
  return {
    calls,
    blockConcurrencyWhile: fn => { calls.push("blockConcurrencyWhile"); return fn(); },
    waitUntil: promise => { calls.push("waitUntil"); promise.catch(() => {}); },
    storage: {
      async setAlarm(at) { calls.push(["setAlarm", at]); },
      async deleteAlarm() { calls.push("deleteAlarm"); }
    }
  };
}

test("V3 pool relay Durable Object rejects non-upgrade and missing internal identity", async () => {
  const state = stateFixture();
  const relay = new V3PoolRelaySession(state, {});
  const ordinary = await relay.fetch(new Request("https://do.test/pool"));
  assert.equal(ordinary.status, 426);
  const invalid = await relay.fetch({
    url: "https://do.test/pool",
    method: "GET",
    headers: { get: name => name.toLowerCase() === "upgrade" ? "websocket" : null }
  });
  assert.equal(invalid.status, 401);
});

test("V3 pool relay alarm rotates an active TCP/WebSocket session at the 14-minute boundary", async () => {
  const state = stateFixture();
  const relay = new V3PoolRelaySession(state, {});
  const closed = [];
  relay.session = {
    closed: false,
    server: { close(code, reason) { closed.push(["websocket", code, reason]); } },
    upstream: { close() { closed.push(["tcp"]); } }
  };
  await relay.alarm();
  assert.equal(relay.session, null);
  assert.deepEqual(closed, [
    ["websocket", 1012, "Scheduled 14-minute pool relay rotation"],
    ["tcp"]
  ]);
  assert.ok(state.calls.includes("deleteAlarm"));
});

test("new pool relay session identity must bind worker name to the authenticated device ID", async () => {
  const state = stateFixture();
  const relay = new V3PoolRelaySession(state, {});
  const headers = new Map([
    ["upgrade", "websocket"],
    ["x-v3-device-id", "123e4567-e89b-12d3-a456-426614174000"],
    ["x-v3-pool-worker", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa.other-device"]
  ]);
  const request = {
    url: "https://do.test/pool",
    method: "GET",
    headers: { get: name => headers.get(name.toLowerCase()) ?? null }
  };
  assert.equal((await relay.fetch(request)).status, 401);
});

test("newer pool relay connection supersedes an older in-flight TCP handshake without a concurrency gate", async () => {
  const state = stateFixture();
  const relay = new V3PoolRelaySession(state, {});
  const deviceId = "123e4567-e89b-12d3-a456-426614174000";
  const headers = new Map([
    ["upgrade", "websocket"],
    ["x-v3-device-id", deviceId],
    ["x-v3-pool-worker", "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa." + deviceId]
  ]);
  const request = { url: "https://do.test/pool", method: "GET", headers: { get: name => headers.get(name.toLowerCase()) ?? null } };
  const gates = new Map();
  relay.openSession = async (_request, _deviceId, _workerName, generation) => {
    await new Promise(resolve => gates.set(generation, resolve));
    return generation === relay.openGeneration
      ? new Response("current", { status: 200 })
      : new Response("superseded", { status: 409 });
  };
  const first = relay.fetch(request);
  await new Promise(resolve => setTimeout(resolve, 0));
  const second = relay.fetch(request);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(relay.openGeneration, 2);
  gates.get(2)();
  const current = await second;
  gates.get(1)();
  const stale = await first;
  assert.equal(current.status, 200);
  assert.equal(stale.status, 409);
  assert.equal(state.calls.includes("blockConcurrencyWhile"), false);
});

test("owner-only relay status reports idle and active device sessions", async () => {
  const state = stateFixture();
  const relay = new V3PoolRelaySession(state, {});
  const request = {
    url: "https://do.test/status", method: "GET",
    headers: { get: name => ({
      "x-v3-internal-admin": "owner-console",
      "x-v3-device-id": "123e4567-e89b-12d3-a456-426614174000"
    })[name.toLowerCase()] ?? null }
  };
  const idle = await relay.fetch(request);
  assert.equal(idle.status, 200);
  assert.equal((await idle.json()).active, false);
  relay.session = {
    closed: false, deviceId: "123e4567-e89b-12d3-a456-426614174000",
    workerName: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa.123e4567-e89b-12d3-a456-426614174000",
    startedAt: 1000, rotateAt: 841000,
    pendingSubmissions: new Map([[1, {}], [2, {}]])
  };
  const active = await relay.fetch(request);
  const payload = await active.json();
  assert.equal(payload.active, true);
  assert.equal(payload.startedAt, 1000);
  assert.equal(payload.rotateAt, 841000);
  assert.equal(payload.inFlightSubmissions, 2);
  const denied = await relay.fetch({
    url: "https://do.test/status", method: "GET", headers: { get: () => null }
  });
  assert.equal(denied.status, 401);
});

test("stale Durable Object alarm reschedules instead of closing a newer relay session", async () => {
  const state = stateFixture();
  const relay = new V3PoolRelaySession(state, {});
  const session = {
    closed: false, rotateAt: Date.now() + 60000,
    server: { close() { throw new Error("new session must remain open"); } },
    upstream: { close() { throw new Error("new session must remain open"); } }
  };
  relay.session = session;
  await relay.alarm();
  assert.equal(relay.session, session);
  assert.equal(session.closed, false);
  assert.ok(state.calls.some(call => Array.isArray(call) && call[0] === "setAlarm" && call[1] === session.rotateAt));
});

test("relay persists pending and resolved share outcomes through bounded aggregate counters", async () => {
  const writes = [];
  const DB = {
    prepare(sql) {
      return {
        bind(...values) {
          return { async run() { writes.push({ sql, values }); return { success: true }; } };
        }
      };
    }
  };
  const relay = new V3PoolRelaySession(stateFixture(), { DB });
  const deviceId = "123e4567-e89b-12d3-a456-426614174000";
  await relay.recordPoolSharePending(deviceId);
  await relay.recordPoolShareOutcome(deviceId, "accepted");
  await relay.recordPoolShareOutcome(deviceId, "rejected");
  await relay.recordPoolShareOutcome(deviceId, "unknown");
  await relay.markPendingPoolSharesUnknown(deviceId);
  assert.equal(writes.length, 5);
  assert.match(writes[0].sql, /pending_shares = pending_shares \+ 1/);
  assert.match(writes[1].sql, /accepted_shares = accepted_shares \+ excluded\.accepted_shares/);
  assert.match(writes[2].sql, /rejected_shares = rejected_shares \+ excluded\.rejected_shares/);
  assert.match(writes[3].sql, /unknown_shares = unknown_shares \+ excluded\.unknown_shares/);
  assert.match(writes[4].sql, /unknown_shares = unknown_shares \+ pending_shares/);
  assert.deepEqual(writes.slice(1, 4).map(write => write.values[1]), [1, 0, 0]);
  assert.deepEqual(writes.slice(1, 4).map(write => write.values[5]), ["accepted", "rejected", "unknown"]);
  await assert.rejects(relay.recordPoolShareOutcome(deviceId, "invalid"), /Invalid pool share outcome/);
});

test("idle owner status recovers any pending shares left by an interrupted relay instance", async () => {
  const writes = [];
  const DB = {
    prepare(sql) {
      return {
        bind(...values) {
          return { async run() { writes.push({ sql, values }); return { success: true }; } };
        }
      };
    }
  };
  const relay = new V3PoolRelaySession(stateFixture(), { DB });
  const response = await relay.fetch({
    url: "https://do.test/status", method: "GET",
    headers: { get: name => ({
      "x-v3-internal-admin": "owner-console",
      "x-v3-device-id": "123e4567-e89b-12d3-a456-426614174000"
    })[name.toLowerCase()] ?? null }
  });
  assert.equal(response.status, 200);
  assert.equal(writes.length, 1);
  assert.match(writes[0].sql, /pending_shares > 0/);
});

test("owner relay status waits for in-flight share counter persistence", async () => {
  const state = stateFixture();
  const relay = new V3PoolRelaySession(state, {});
  let release;
  const persistence = new Promise(resolve => { release = resolve; });
  relay.session = {
    closed: false, deviceId: "123e4567-e89b-12d3-a456-426614174000",
    workerName: "central.device", startedAt: 100, rotateAt: 200,
    pendingSubmissions: new Map(), persistenceTasks: new Set([persistence])
  };
  let finished = false;
  const responsePromise = relay.fetch({
    url: "https://do.test/status", method: "GET",
    headers: { get: name => ({
      "x-v3-internal-admin": "owner-console",
      "x-v3-device-id": "123e4567-e89b-12d3-a456-426614174000"
    })[name.toLowerCase()] ?? null }
  }).then(response => { finished = true; return response; });
  await Promise.resolve();
  assert.equal(finished, false);
  release();
  const response = await responsePromise;
  assert.equal(response.status, 200);
  assert.equal(finished, true);
});
