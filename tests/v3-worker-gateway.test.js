import test from "node:test";
import assert from "node:assert/strict";
import worker from "../v3/worker/index.js";

const ADMIN = "v3-admin-test-token-0123456789abcdef";
const ORIGIN = "https://mnnoorseed.github.io";

class FakeD1 {
  constructor() { this.devices = new Map(); this.works = new Map(); this.leases = new Map(); }
  prepare(sql) {
    const db = this;
    return {
      args: [],
      bind(...args) { this.args = args; return this; },
      async first() {
        const a = this.args;
        if (sql.includes("FROM v3_devices WHERE device_id")) return db.devices.get(a[0]) ?? null;
        if (sql.includes("FROM v3_work_templates WHERE work_id")) {
          const row = db.works.get(a[0]);
          return row && row.generation === a[1] && row.active === 1 ? { work_id: row.work_id, generation: row.generation } : null;
        }
        if (sql.includes("FROM v3_nonce_leases WHERE device_id")) {
          const row = [...db.leases.values()].find(item => item.device_id === a[0] && item.work_id === a[1] &&
            item.generation === a[2] && item.client_request_id === a[3]);
          return row ?? null;
        }
        if (sql.includes("JOIN v3_nonce_leases")) {
          const [workId, generation, leaseId, deviceId] = a;
          const work = db.works.get(workId), lease = db.leases.get(leaseId);
          if (!work || work.active !== 1 || work.generation !== generation || !lease ||
              lease.work_id !== workId || lease.generation !== generation || lease.device_id !== deviceId) return null;
          return { template_json: work.template_json, coinbase_options_json: work.coinbase_options_json,
            lease_id: lease.lease_id, work_id: lease.work_id, generation: lease.generation,
            device_id: lease.device_id, start_nonce: lease.start_nonce, end_exclusive: lease.end_exclusive,
            batch_size: lease.batch_size, issued_at: lease.issued_at };
        }
        return null;
      },
      async run() {
        const a = this.args;
        if (sql.includes("INSERT INTO v3_devices")) {
          db.devices.set(a[0], { device_id: a[0], owner_id: a[1], credential_hash: a[2], status: "active",
            max_batch_size: 0, created_at: a[3] });
          return { meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE v3_devices SET status")) {
          const row = db.devices.get(a[0]); if (row) row.status = "revoked";
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.includes("UPDATE v3_devices SET last_seen_at")) {
          const row = db.devices.get(a[1]); if (row) row.last_seen_at = a[0];
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.includes("UPDATE v3_devices SET max_batch_size")) {
          const row = db.devices.get(a[6]); if (row) Object.assign(row, {
            max_batch_size: a[0], backend: a[1], thermal_state: a[2], hardware_concurrency: a[3],
            measured_hps: a[4] ?? row.measured_hps ?? null, ema_hps: a[5] ?? row.ema_hps ?? null
          });
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.includes("INSERT INTO v3_nonce_leases")) {
          db.leases.set(a[0], { lease_id: a[0], client_request_id: a[1], plan_json: a[2],
            work_id: a[3], generation: a[4], device_id: a[5], start_nonce: a[6],
            end_exclusive: a[7], batch_size: a[8], issued_at: a[9] });
          return { meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE v3_work_templates SET active = 0")) {
          for (const row of db.works.values()) if (row.active === 1) { row.active = 0; row.invalidated_at = a[0]; }
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      }
    };
  }
}
function makeEnv(overrides = {}) {
  const DB = new FakeD1();
  const coordinatorCalls = [];
  const NONCE_COORDINATOR = {
    idFromName: name => name,
    get: () => ({
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        const body = init.body ? JSON.parse(init.body) : null;
        coordinatorCalls.push({ path, body, authorization: init.headers.authorization });
        if (path === "/status") {
          const active = [...DB.works.values()].find(row => row.active === 1);
          return Response.json({ ok: true, epoch: active ? {
            workId: active.work_id, generation: active.generation, active: true,
            startNonce: 0, nextNonce: 0, endExclusive: 0x100000000
          } : null });
        }
        if (path === "/lease") return Response.json({ ok: true, lease: {
          leaseId: "lease-device-0001", workId: body.workId, generation: body.generation,
          owner: body.owner, startNonce: 100, endExclusive: 100 + body.batchSize, batchSize: body.batchSize, issuedAt: 123
        } });
        if (path === "/epoch/invalidate") return Response.json({ ok: true, invalidated: true });
        if (path === "/epoch/start") return Response.json({ ok: true, epoch: {
          workId: body.workId, generation: 1, active: true
        } });
        return Response.json({ ok: true, epoch: null });
      }
    })
  };
  return {
    env: { DB, NONCE_COORDINATOR, COORDINATOR_TOKEN: "coordinator-token-0123456789abcdef",
      V3_ADMIN_TOKEN: ADMIN, V3_ALLOWED_ORIGIN: ORIGIN, ...overrides },
    DB, coordinatorCalls
  };
}
async function call(env, path, { method = "GET", body, token, deviceId, origin = ORIGIN } = {}) {
  const headers = { origin };
  if (token) headers.authorization = "Bearer " + token;
  if (deviceId) headers["x-mini-miner-device"] = deviceId;
  if (body !== undefined) headers["content-type"] = "application/json";
  return worker.fetch(new Request("https://v3.example.test" + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  }), env);
}

test("admin provisions a device credential once and stores only its hash", async () => {
  const { env, DB } = makeEnv();
  const response = await call(env, "/api/v3/admin/devices", { method: "POST", token: ADMIN, body: { ownerId: "owner-1" } });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.device.ownerId, "owner-1");
  assert.equal(payload.credential.length, 64);
  const stored = DB.devices.get(payload.device.deviceId);
  assert.equal(stored.status, "active");
  assert.notEqual(stored.credential_hash, payload.credential);
  assert.equal(stored.credential_hash.length, 64);
  const denied = await call(env, "/api/v3/admin/devices", { method: "POST", token: "wrong-admin-token", body: { ownerId: "owner-2" } });
  assert.equal(denied.status, 401);
});

test("device identity comes from authenticated credential, not a body-supplied owner", async () => {
  const { env, DB, coordinatorCalls } = makeEnv();
  const provision = await call(env, "/api/v3/admin/devices", { method: "POST", token: ADMIN, body: { ownerId: "owner-real" } });
  const created = await provision.json();
  const deviceId = created.device.deviceId, credential = created.credential;
  const bad = await call(env, "/api/v3/device/profile", { method: "POST", token: "not-the-device-token", deviceId, body: {
    maxBatchSize: 131072, backend: "webgl2"
  } });
  assert.equal(bad.status, 401);
  const profile = await call(env, "/api/v3/device/profile", { method: "POST", token: credential, deviceId, body: {
    maxBatchSize: 131072, backend: "webgl2", hardwareConcurrency: 6, thermalState: "nominal",
    benchmark: { hashes: 10000, elapsedMs: 1000 }
  } });
  assert.equal(profile.status, 200);
  assert.equal(DB.devices.get(deviceId).max_batch_size, 131072);
  const workId = "a".repeat(64);
  DB.works.set(workId, { work_id: workId, generation: 4, active: 1 });
  const lease = await call(env, "/api/v3/device/lease", { method: "POST", token: credential, deviceId, body: {
    workId, generation: 4, clientRequestId: "request-0000001", owner: "attacker-selected-owner"
  } });
  assert.equal(lease.status, 200);
  const payload = await lease.json();
  assert.equal(payload.lease.owner, deviceId);
  assert.equal(payload.lease.batchSize, 200000);
  assert.ok(payload.plan.dispatchBatchSize <= 131072);
  assert.equal(coordinatorCalls.at(-1).body.owner, deviceId);
  assert.notEqual(coordinatorCalls.at(-1).body.owner, "attacker-selected-owner");
  assert.equal(DB.leases.get(payload.lease.leaseId).device_id, deviceId);
  const retry = await call(env, "/api/v3/device/lease", { method: "POST", token: credential, deviceId, body: {
    workId, generation: 4, clientRequestId: "request-0000001"
  } });
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).lease.leaseId, payload.lease.leaseId);
  assert.equal(coordinatorCalls.filter(call => call.path === "/lease").length, 1);
});

test("device profile ceiling and revoked credentials are enforced", async () => {
  const { env, DB } = makeEnv();
  const created = await (await call(env, "/api/v3/admin/devices", { method: "POST", token: ADMIN, body: { ownerId: "owner-1" } })).json();
  const deviceId = created.device.deviceId, credential = created.credential;
  const profile = await call(env, "/api/v3/device/profile", { method: "POST", token: credential, deviceId, body: {
    maxBatchSize: 65536, backend: "webgl2"
  } });
  assert.equal(profile.status, 200);
  const workId = "b".repeat(64);
  DB.works.set(workId, { work_id: workId, generation: 2, active: 1 });
  const tooLarge = await call(env, "/api/v3/device/lease", { method: "POST", token: credential, deviceId, body: {
    workId, generation: 2, clientRequestId: "request-0000002"
  } });
  assert.equal(tooLarge.status, 200);
  const allocated = await tooLarge.json();
  assert.ok(allocated.plan.dispatchBatchSize <= 65536);
  assert.equal(allocated.plan.dispatchBatchSize, 65536);
  const revoke = await call(env, "/api/v3/admin/devices/revoke", { method: "POST", token: ADMIN, body: { deviceId } });
  assert.equal(revoke.status, 200);
  const afterRevoke = await call(env, "/api/v3/device/profile", { method: "POST", token: credential, deviceId, body: {
    maxBatchSize: 1024, backend: "webgl2"
  } });
  assert.equal(afterRevoke.status, 401);
});

test("origin policy rejects foreign browser origins", async () => {
  const { env } = makeEnv();
  const response = await call(env, "/healthz", { origin: "https://attacker.example" });
  assert.equal(response.status, 403);
});

test("request JSON is bounded and malformed JSON is rejected", async () => {
  const { env } = makeEnv();
  const response = await worker.fetch(new Request("https://v3.example.test/api/v3/admin/devices", {
    method: "POST", headers: { authorization: "Bearer " + ADMIN, "content-type": "application/json" },
    body: "{"
  }), env);
  assert.equal(response.status, 400);
});
