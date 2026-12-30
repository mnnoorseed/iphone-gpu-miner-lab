import test from "node:test";
import assert from "node:assert/strict";
import worker from "../v3/worker/index.js";
import { BitcoinBlockWorkPackage } from "../v3/deep-core/bitcoin-block-work-package.js";

const ADMIN = "v3-admin-test-token-0123456789abcdef";
const ORIGIN = "https://mnnoorseed.github.io";

class FakeD1 {
  constructor() { this.devices = new Map(); this.works = new Map(); this.leases = new Map(); this.rateLimits = new Map(); }
  prepare(sql) {
    const db = this;
    return {
      args: [],
      bind(...args) { this.args = args; return this; },
      async all() {
        const a = this.args;
        if (sql.includes("FROM v3_devices") && sql.includes("last_lease_at")) {
          return { results: [...db.devices.values()].filter(row => row.status === "active" &&
            Number.isFinite(row.ema_hps) && row.ema_hps > 0 &&
            Number.isFinite(row.last_lease_at) && row.last_lease_at >= a[0]).map(row => ({ ...row })) };
        }
        return { results: [] };
      },
      async first() {
        const a = this.args;
        if (sql.includes("INSERT INTO v3_devices")) {
          if ([...db.devices.values()].filter(row => row.status === "active").length >= 100) return null;
          db.devices.set(a[0], { device_id: a[0], owner_id: a[1], credential_hash: a[2], status: "active",
            max_batch_size: 0, created_at: a[3] });
          return { device_id: a[0] };
        }
        if (sql.includes("INSERT INTO v3_device_rate_limits")) {
          const key = a[0] + ":" + a[1];
          const current = db.rateLimits.get(key);
          const row = !current || a[2] > current.window_start
            ? { device_id: a[0], route: a[1], window_start: a[2], request_count: 1 }
            : { ...current, request_count: current.request_count + 1 };
          db.rateLimits.set(key, row);
          return { ...row };
        }
        if (sql.includes("FROM v3_devices WHERE device_id")) return db.devices.get(a[0]) ?? null;
        if (sql.includes("FROM v3_work_templates WHERE active = 1")) {
          return [...db.works.values()].find(row => row.active === 1) ?? null;
        }
        if (sql.includes("FROM v3_work_templates WHERE work_id")) {
          const row = db.works.get(a[0]);
          return row && row.generation === a[1] && row.active === 1 ? { work_id: row.work_id, generation: row.generation } : null;
        }
        if (sql.includes("FROM v3_nonce_leases WHERE device_id")) {
          const row = [...db.leases.values()].find(item => item.device_id === a[0] && item.work_id === a[1] &&
            item.generation === a[2] && item.client_request_id === a[3]);
          return row ?? null;
        }
        if (sql.includes("FROM v3_nonce_leases WHERE lease_id")) {
          const row = db.leases.get(a[0]);
          return row && row.work_id === a[1] && row.generation === a[2] && row.device_id === a[3]
            ? { lease_id: row.lease_id } : null;
        }
        if (sql.includes("JOIN v3_nonce_leases")) {
          const [workId, generation, leaseId, deviceId] = a;
          const work = db.works.get(workId), lease = db.leases.get(leaseId);
          if (!work || work.active !== 1 || work.generation !== generation || !lease ||
              lease.work_id !== workId || lease.generation !== generation || lease.device_id !== deviceId ||
              lease.completed_at != null) return null;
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
        if (sql.includes("UPDATE v3_devices SET last_lease_at")) {
          const row = db.devices.get(a[1]); if (row) row.last_lease_at = a[0];
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.includes("UPDATE v3_devices SET max_batch_size")) {
          const row = db.devices.get(a[6]); if (row) Object.assign(row, {
            max_batch_size: a[0], backend: a[1], thermal_state: a[2], hardware_concurrency: a[3],
            measured_hps: a[4] ?? row.measured_hps ?? null, ema_hps: a[5] ?? row.ema_hps ?? null
          });
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.includes("INTO v3_nonce_leases")) {
          db.leases.set(a[0], { lease_id: a[0], client_request_id: a[1], plan_json: a[2],
            work_id: a[3], generation: a[4], device_id: a[5], start_nonce: a[6],
            end_exclusive: a[7], batch_size: a[8], issued_at: a[9] });
          return { meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE v3_nonce_leases SET completed_at")) {
          const row = db.leases.get(a[1]); if (row && row.device_id === a[2]) row.completed_at = a[0];
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.includes("UPDATE v3_work_templates SET active = 0")) {
          for (const row of db.works.values()) if (row.active === 1) { row.active = 0; row.invalidated_at = a[0]; }
          return { meta: { changes: 1 } };
        }
        if (sql.includes("INSERT OR REPLACE INTO v3_work_templates")) {
          db.works.set(a[0], { work_id: a[0], generation: a[1], fingerprint: a[2], longpollid: a[3],
            template_json: a[4], coinbase_options_json: a[5], active: 1, created_at: a[6], invalidated_at: null });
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
  const templateServiceCalls = [];
  const TEMPLATE_SERVICE = {
    idFromName: name => name,
    get: () => ({
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        const body = init.body ? JSON.parse(init.body) : null;
        templateServiceCalls.push({ path, body, authorization: init.headers.authorization });
        if (path === "/start") return Response.json({ ok: true, work: { workId: "a".repeat(64), generation: 1 }, templateWatcher: { running: true } });
        if (path === "/stop") return Response.json({ ok: true, running: false });
        if (path === "/status") return Response.json({ ok: true, state: { running: true } });
        return Response.json({ ok: false, error: "not found" }, { status: 404 });
      }
    })
  };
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
        if (path === "/lease/complete") return Response.json({ ok: true, completed: true, replayed: false, activeLeaseCount: 0 });
        if (path === "/lease/validate") return Response.json({ ok: true, valid: true, lease: { leaseId: body.leaseId } });
        if (path === "/lease/claim-candidate") return Response.json({ ok: true, claimed: true, leaseId: body.leaseId });
        if (path === "/lease") {
          const grantedBatchSize = Math.min(body.batchSize, overrides.COORDINATOR_LEASE_CAP ?? body.batchSize);
          return Response.json({ ok: true, lease: {
            leaseId: "lease-device-0001", workId: body.workId, generation: body.generation,
            owner: body.owner, startNonce: 100, endExclusive: 100 + grantedBatchSize,
            batchSize: grantedBatchSize, issuedAt: 123
          } });
        }
        if (path === "/epoch/invalidate") return Response.json({ ok: true, invalidated: true });
        if (path === "/epoch/start") return Response.json({ ok: true, epoch: {
          workId: body.workId, generation: 1, active: true
        } });
        return Response.json({ ok: true, epoch: null });
      }
    })
  };
  return {
    env: { DB, NONCE_COORDINATOR, TEMPLATE_SERVICE, COORDINATOR_TOKEN: "coordinator-token-0123456789abcdef",
      V3_ADMIN_TOKEN: ADMIN, V3_OWNER_EMAIL: "owner@example.com", V3_OWNER_PASSWORD: "test-owner-password-123", V3_ALLOWED_ORIGIN: ORIGIN, ...overrides },
    DB, coordinatorCalls, templateServiceCalls
  };
}
async function call(env, path, { method = "GET", body, token, deviceId, protocols, origin = ORIGIN } = {}) {
  const headers = { origin };
  if (protocols) headers["sec-websocket-protocol"] = protocols;
  if (token) headers.authorization = "Bearer " + token;
  if (deviceId) headers["x-mini-miner-device"] = deviceId;
  if (body !== undefined) headers["content-type"] = "application/json";
  return worker.fetch(new Request("https://v3.example.test" + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  }), env);
}

test("owner email and password login issues a signed session for admin endpoints", async () => {
  const { env } = makeEnv();
  const denied = await call(env, "/api/v3/admin/login", { method: "POST", body: { email: "owner@example.com", password: "incorrect-password-123" } });
  assert.equal(denied.status, 401);
  const login = await call(env, "/api/v3/admin/login", { method: "POST", body: { email: "OWNER@example.com", password: "test-owner-password-123" } });
  assert.equal(login.status, 200);
  const session = await login.json();
  assert.equal(session.ok, true);
  assert.ok(session.expiresAt > Date.now());
  const status = await call(env, "/api/v3/admin/pool/status", { method: "GET", token: session.token });
  assert.notEqual(status.status, 401);
});
test("owner login fails closed when owner secrets are missing", async () => {
  const { env } = makeEnv({ V3_OWNER_EMAIL: "", V3_OWNER_PASSWORD: "" });
  const response = await call(env, "/api/v3/admin/login", { method: "POST", body: { email: "owner@example.com", password: "test-owner-password-123" } });
  assert.equal(response.status, 503);
});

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


test("owner cannot provision more than 100 active devices and can reuse a revoked slot", async () => {
  const { env, DB } = makeEnv();
  let last;
  for (let i = 0; i < 100; i++) {
    last = await call(env, "/api/v3/admin/devices", {
      method: "POST", token: ADMIN, body: { ownerId: "fleet-cap-" + i }
    });
    assert.equal(last.status, 200);
  }
  assert.equal([...DB.devices.values()].filter(row => row.status === "active").length, 100);
  const blocked = await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "fleet-cap-overflow" }
  });
  assert.equal(blocked.status, 409);
  const first = [...DB.devices.values()][0];
  const revoked = await call(env, "/api/v3/admin/devices/revoke", {
    method: "POST", token: ADMIN, body: { deviceId: first.device_id }
  });
  assert.equal(revoked.status, 200);
  const replacement = await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "fleet-cap-replacement" }
  });
  assert.equal(replacement.status, 200);
  assert.equal([...DB.devices.values()].filter(row => row.status === "active").length, 100);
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




test("authenticated native devices can verify PPLNS-only relay configuration before connecting", async () => {
  const badEnv = makeEnv({
    POOL_HOST: "public-pool.io", POOL_PORT: "3333", POOL_TLS: "false"
  });
  const badCreated = await (await call(badEnv.env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "pplns-preflight-bad" }
  })).json();
  const blocked = await call(badEnv.env, "/api/v3/device/pool/config", {
    method: "GET", token: badCreated.credential, deviceId: badCreated.device.deviceId
  });
  assert.equal(blocked.status, 503);

  const goodEnv = makeEnv({
    POOL_HOST: "public-pool.io", POOL_PORT: "14333", POOL_TLS: "true"
  });
  const created = await (await call(goodEnv.env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "pplns-preflight-good" }
  })).json();
  const unauthorized = await call(goodEnv.env, "/api/v3/device/pool/config", {
    method: "GET", token: "wrong-credential", deviceId: created.device.deviceId
  });
  assert.equal(unauthorized.status, 401);
  const response = await call(goodEnv.env, "/api/v3/device/pool/config", {
    method: "GET", token: created.credential, deviceId: created.device.deviceId
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, poolMode: "PPLNS", host: "public-pool.io", port: 14333, transport: "TLS"
  });
});

test("gateway reflects a coordinator-clamped batch in the device dispatch plan", async () => {
  const { env, DB } = makeEnv({ COORDINATOR_LEASE_CAP: 12345 });
  const created = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "owner-clamped-plan" }
  })).json();
  const deviceId = created.device.deviceId;
  const credential = created.credential;
  await call(env, "/api/v3/device/profile", {
    method: "POST", token: credential, deviceId,
    body: { maxBatchSize: 65536, backend: "webgl2", benchmark: { hashes: 10000, elapsedMs: 1000 } }
  });
  const workId = "9".repeat(64);
  DB.works.set(workId, { work_id: workId, generation: 7, active: 1 });
  const response = await call(env, "/api/v3/device/lease", {
    method: "POST", token: credential, deviceId,
    body: { workId, generation: 7, clientRequestId: "clamped-plan-req1" }
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.lease.batchSize, 12345);
  assert.equal(result.plan.batchSize, 12345);
  assert.ok(result.plan.dispatchBatchSize <= 12345);
  assert.equal(DB.leases.get(result.lease.leaseId).batch_size, 12345);
});

test("sends only recently active benchmarked devices into the weighted fleet scheduler", async () => {
  const { env, DB, coordinatorCalls } = makeEnv();
  const a = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "fleet-owner-a" }
  })).json();
  const b = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "fleet-owner-b" }
  })).json();
  const stale = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "fleet-owner-stale" }
  })).json();
  const inflated = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "fleet-owner-inflated" }
  })).json();
  for (const [item, hashes] of [[a, 10000], [b, 20000], [stale, 30000], [inflated, 1000000000000]]) {
    await call(env, "/api/v3/device/profile", {
      method: "POST", token: item.credential, deviceId: item.device.deviceId,
      body: { maxBatchSize: 65536, backend: "webgl2", benchmark: { hashes, elapsedMs: 1000 } }
    });
  }
  DB.devices.get(a.device.deviceId).last_lease_at = Date.now();
  DB.devices.get(b.device.deviceId).last_lease_at = Date.now();
  DB.devices.get(inflated.device.deviceId).last_lease_at = Date.now();
  DB.devices.get(stale.device.deviceId).last_lease_at = Date.now() - 120000;
  const workId = "f".repeat(64);
  DB.works.set(workId, { work_id: workId, generation: 6, active: 1 });
  const response = await call(env, "/api/v3/device/lease", {
    method: "POST", token: a.credential, deviceId: a.device.deviceId,
    body: { workId, generation: 6, clientRequestId: "fleet-profile-req1" }
  });
  assert.equal(response.status, 200);
  const fleet = coordinatorCalls.find(item => item.path === "/lease").body.fleet;
  assert.deepEqual(fleet.map(item => item.owner).sort(),
    [a.device.deviceId, b.device.deviceId, inflated.device.deviceId].sort());
  const weights = new Map(fleet.map(item => [item.owner, item.weight]));
  assert.equal(weights.get(b.device.deviceId), weights.get(a.device.deviceId) * 2);
  assert.equal(weights.get(inflated.device.deviceId), weights.get(b.device.deviceId) * 4);
  assert.equal(weights.has(stale.device.deviceId), false);
});

test("server caps lease size even when a device reports an implausibly high benchmark", async () => {
  const { env, DB } = makeEnv();
  const created = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "owner-benchmark-cap" }
  })).json();
  const deviceId = created.device.deviceId;
  const credential = created.credential;
  const profile = await call(env, "/api/v3/device/profile", {
    method: "POST", token: credential, deviceId,
    body: {
      maxBatchSize: 0x100000000,
      backend: "webgl2",
      benchmark: { hashes: 1000000000000, elapsedMs: 1000 }
    }
  });
  assert.equal(profile.status, 200);
  const workId = "e".repeat(64);
  DB.works.set(workId, { work_id: workId, generation: 5, active: 1 });
  const response = await call(env, "/api/v3/device/lease", {
    method: "POST", token: credential, deviceId,
    body: { workId, generation: 5, clientRequestId: "benchmark-cap-0001" }
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.lease.batchSize, 100000000);
  assert.equal(result.plan.batchSize, 100000000);
});

test("completed idempotent lease requests cannot be replayed as active work", async () => {
  const { env, DB, coordinatorCalls } = makeEnv();
  const created = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "owner-completed-replay" }
  })).json();
  const deviceId = created.device.deviceId;
  const profile = await call(env, "/api/v3/device/profile", {
    method: "POST", token: created.credential, deviceId,
    body: { maxBatchSize: 4096, backend: "webgl2", benchmark: { hashes: 10000, elapsedMs: 1000 } }
  });
  assert.equal(profile.status, 200);
  const workId = "d".repeat(64);
  DB.works.set(workId, { work_id: workId, generation: 9, active: 1 });
  DB.leases.set("completed-lease-0001", {
    lease_id: "completed-lease-0001", client_request_id: "completed-req-0001",
    plan_json: JSON.stringify({ batchSize: 4096, dispatchBatchSize: 4096 }),
    work_id: workId, generation: 9, device_id: deviceId, start_nonce: 0,
    end_exclusive: 4096, batch_size: 4096, issued_at: 123, completed_at: Date.now()
  });
  const response = await call(env, "/api/v3/device/lease", {
    method: "POST", token: created.credential, deviceId,
    body: { workId, generation: 9, clientRequestId: "completed-req-0001" }
  });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /already completed/);
  assert.equal(coordinatorCalls.some(item => item.path === "/lease"), false);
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
  const unbenchmarked = await call(env, "/api/v3/device/lease", { method: "POST", token: credential, deviceId, body: {
    workId, generation: 2, clientRequestId: "request-0000002"
  } });
  assert.equal(unbenchmarked.status, 409);
  const benchmarkedProfile = await call(env, "/api/v3/device/profile", { method: "POST", token: credential, deviceId, body: {
    maxBatchSize: 65536, backend: "webgl2", benchmark: { hashes: 10000, elapsedMs: 1000 }
  } });
  assert.equal(benchmarkedProfile.status, 200);
  const allocatedResponse = await call(env, "/api/v3/device/lease", { method: "POST", token: credential, deviceId, body: {
    workId, generation: 2, clientRequestId: "request-0000003"
  } });
  assert.equal(allocatedResponse.status, 200);
  const allocated = await allocatedResponse.json();
  assert.ok(allocated.plan.dispatchBatchSize > 0);
  assert.ok(allocated.plan.dispatchBatchSize <= 65536);
  const revoke = await call(env, "/api/v3/admin/devices/revoke", { method: "POST", token: ADMIN, body: { deviceId } });
  assert.equal(revoke.status, 200);
  const afterRevoke = await call(env, "/api/v3/device/profile", { method: "POST", token: credential, deviceId, body: {
    maxBatchSize: 1024, backend: "webgl2"
  } });
  assert.equal(afterRevoke.status, 401);
});


test("device endpoints enforce independent per-route request limits", async () => {
  const { env, DB } = makeEnv();
  const created = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "owner-rate-limit" }
  })).json();
  const deviceId = created.device.deviceId;
  let last;
  for (let i = 0; i < 121; i++) {
    last = await call(env, "/api/v3/device/work", {
      method: "GET", token: created.credential, deviceId
    });
    if (i < 120) assert.equal(last.status, 200);
  }
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get("retry-after")) >= 1);
  assert.equal(DB.rateLimits.get(deviceId + ":work").request_count, 121);
  const profile = await call(env, "/api/v3/device/profile", {
    method: "POST", token: created.credential, deviceId,
    body: { maxBatchSize: 1024, backend: "webgl2" }
  });
  assert.equal(profile.status, 200);
});

test("origin policy rejects foreign browser origins", async () => {
  const { env } = makeEnv();
  const response = await call(env, "/healthz", { origin: "https://attacker.example" });
  assert.equal(response.status, 403);
});

test("request JSON is bounded and malformed JSON is rejected", async () => {
  const { env } = makeEnv();
  const response = await worker.fetch(new Request("https://v3.example.test/api/v3/admin/devices", {
    method: "POST", headers: { origin: ORIGIN, authorization: "Bearer " + ADMIN, "content-type": "application/json" },
    body: "{"
  }), env);
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("access-control-allow-origin"), ORIGIN);
});

const GENESIS_COINBASE_TXID = "4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b";
const GENESIS_COINBASE_RAW = "0100000001" + "00".repeat(32) + "ffffffff4d" +
  "04ffff001d0104455468652054696d65732030332f4a616e2f32303039204368616e63656c6c6f72206f6e206272696e6b206f66207365636f6e64206261696c6f757420666f722062616e6b73" +
  "ffffffff01" + "00f2052a01000000" + "43" +
  "4104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac" +
  "00000000";
const GENESIS_TEMPLATE = {
  version: 1, height: 1, curtime: 1231006505, mintime: 1231006505,
  previousblockhash: "00".repeat(32), bits: "1d00ffff",
  target: "00000000ffff0000000000000000000000000000000000000000000000000000",
  transactions: [], rules: [], coinbasevalue: null,
  coinbasetxn: { data: GENESIS_COINBASE_RAW, txid: GENESIS_COINBASE_TXID, wtxid: null },
  workid: "genesis-test-work", defaultWitnessCommitment: null, coinbaseFlags: ""
};

test("server reconstructs, verifies and submits a full network-valid block candidate", async () => {
  const { env, DB, coordinatorCalls } = makeEnv({
    BITCOIN_RPC_URL: "https://node.example.test/rpc",
    BITCOIN_RPC_USERNAME: "test-user",
    BITCOIN_RPC_PASSWORD: "test-password"
  });
  const provision = await call(env, "/api/v3/admin/devices", { method: "POST", token: ADMIN, body: { ownerId: "owner-candidate" } });
  const created = await provision.json();
  const deviceId = created.device.deviceId, credential = created.credential;
  const work = await BitcoinBlockWorkPackage.create(GENESIS_TEMPLATE, {});
  DB.works.set(work.workId, {
    work_id: work.workId, generation: 1, active: 1,
    template_json: JSON.stringify(GENESIS_TEMPLATE), coinbase_options_json: "{}"
  });
  const nonce = 0x7c2bac1d;
  DB.leases.set("genesis-lease-0001", {
    lease_id: "genesis-lease-0001", client_request_id: "genesis-req-0001",
    work_id: work.workId, generation: 1, device_id: deviceId,
    start_nonce: nonce, end_exclusive: nonce + 1, batch_size: 1, issued_at: 1
  });
  const originalFetch = globalThis.fetch;
  let rpcCall = null;
  globalThis.fetch = async (url, init) => {
    rpcCall = { url: String(url), request: JSON.parse(init.body), authorization: init.headers.Authorization };
    return Response.json({ jsonrpc: "1.0", id: rpcCall.request.id, result: null, error: null });
  };
  try {
    const response = await call(env, "/api/v3/device/candidate", {
      method: "POST", token: credential, deviceId,
      body: { workId: work.workId, generation: 1, leaseId: "genesis-lease-0001", nonce }
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.submitted, true);
    assert.equal(result.accepted, true);
    assert.equal(result.blockHash, "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f");
    assert.equal(rpcCall.request.method, "submitblock");
    assert.equal(rpcCall.request.params[0].length / 2, 285);
    assert.equal(rpcCall.authorization, "Basic " + btoa("test-user:test-password"));
    assert.ok(coordinatorCalls.some(item => item.path === "/lease/claim-candidate"));
    assert.equal(coordinatorCalls.some(item => item.path === "/epoch/invalidate"), false);
    assert.equal(DB.leases.get("genesis-lease-0001").completed_at != null, true);
    assert.equal(DB.works.get(work.workId).active, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("server refuses a non-winning nonce without invalidating the epoch or calling Bitcoin Core", async () => {
  const { env, DB, coordinatorCalls } = makeEnv({
    BITCOIN_RPC_URL: "https://node.example.test/rpc",
    BITCOIN_RPC_USERNAME: "test-user",
    BITCOIN_RPC_PASSWORD: "test-password"
  });
  const created = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "owner-no-hit" }
  })).json();
  const work = await BitcoinBlockWorkPackage.create(GENESIS_TEMPLATE, {});
  DB.works.set(work.workId, {
    work_id: work.workId, generation: 1, active: 1,
    template_json: JSON.stringify(GENESIS_TEMPLATE), coinbase_options_json: "{}"
  });
  DB.leases.set("genesis-lease-0002", {
    lease_id: "genesis-lease-0002", client_request_id: "genesis-req-0002",
    work_id: work.workId, generation: 1, device_id: created.device.deviceId,
    start_nonce: 0, end_exclusive: 1, batch_size: 1, issued_at: 1
  });
  const originalFetch = globalThis.fetch;
  let rpcCalled = false;
  globalThis.fetch = async () => { rpcCalled = true; throw new Error("Unexpected RPC call"); };
  try {
    const response = await call(env, "/api/v3/device/candidate", {
      method: "POST", token: created.credential, deviceId: created.device.deviceId,
      body: { workId: work.workId, generation: 1, leaseId: "genesis-lease-0002", nonce: 0 }
    });
    assert.equal(response.status, 422);
    assert.equal(rpcCalled, false);
    assert.equal(coordinatorCalls.some(item => item.path === "/epoch/invalidate"), false);
    assert.equal(DB.works.get(work.workId).active, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("admin work-start delegates to the isolated durable template service", async () => {
  const { env, templateServiceCalls } = makeEnv();
  const response = await call(env, "/api/v3/admin/work/start", { method: "POST", token: ADMIN });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.templateWatcher.running, true);
  assert.ok(templateServiceCalls.some(item => item.path === "/start"));
  assert.equal(templateServiceCalls[0].authorization, "Bearer " + ADMIN);
});

test("ambiguous submitblock transport failure is reported as unknown and is never retried", async () => {
  const { env, DB, coordinatorCalls } = makeEnv({
    BITCOIN_RPC_URL: "https://node.example.test/rpc",
    BITCOIN_RPC_USERNAME: "test-user",
    BITCOIN_RPC_PASSWORD: "test-password"
  });
  const created = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "owner-ambiguous" }
  })).json();
  const work = await BitcoinBlockWorkPackage.create(GENESIS_TEMPLATE, {});
  DB.works.set(work.workId, {
    work_id: work.workId, generation: 1, active: 1,
    template_json: JSON.stringify(GENESIS_TEMPLATE), coinbase_options_json: "{}"
  });
  const nonce = 0x7c2bac1d;
  DB.leases.set("genesis-lease-unknown", {
    lease_id: "genesis-lease-unknown", client_request_id: "genesis-req-unknown",
    work_id: work.workId, generation: 1, device_id: created.device.deviceId,
    start_nonce: nonce, end_exclusive: nonce + 1, batch_size: 1, issued_at: 1
  });
  const originalFetch = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async () => { attempts++; throw new Error("connection reset after request write"); };
  try {
    const response = await call(env, "/api/v3/device/candidate", {
      method: "POST", token: created.credential, deviceId: created.device.deviceId,
      body: { workId: work.workId, generation: 1, leaseId: "genesis-lease-unknown", nonce }
    });
    assert.equal(response.status, 504);
    const result = await response.json();
    assert.equal(result.outcome, "unknown");
    assert.equal(result.retryAllowed, false);
    assert.equal(result.accepted, null);
    assert.equal(attempts, 1);
    assert.equal(DB.works.get(work.workId).active, 0);
    assert.ok(coordinatorCalls.some(item => item.path === "/lease/claim-candidate"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("authenticated device retrieves only the active coordinator-backed work header", async () => {
  const { env, DB } = makeEnv();
  const created = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "owner-work-read" }
  })).json();
  const work = await BitcoinBlockWorkPackage.create(GENESIS_TEMPLATE, {});
  DB.works.set(work.workId, {
    work_id: work.workId, generation: 1, active: 1,
    template_json: JSON.stringify(GENESIS_TEMPLATE), coinbase_options_json: "{}"
  });
  const response = await call(env, "/api/v3/device/work", {
    method: "GET", token: created.credential, deviceId: created.device.deviceId
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.work.workId, work.workId);
  assert.equal(payload.work.generation, 1);
  assert.equal(payload.work.headerPrefix, work.headerPrefixHex);
  assert.equal(payload.work.target, GENESIS_TEMPLATE.target);
  assert.equal(payload.work.remainingNonces, 0x100000000);
});

test("admin can inspect and stop the durable template watcher", async () => {
  const { env, templateServiceCalls } = makeEnv();
  const status = await call(env, "/api/v3/admin/work/status", { method: "GET", token: ADMIN });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).state.running, true);
  const stop = await call(env, "/api/v3/admin/work/stop", { method: "POST", token: ADMIN });
  assert.equal(stop.status, 200);
  assert.equal((await stop.json()).running, false);
  assert.ok(templateServiceCalls.some(item => item.path === "/status"));
  assert.ok(templateServiceCalls.some(item => item.path === "/stop"));
});

test("device can complete only its own nonce lease and release the outstanding count", async () => {
  const { env, DB, coordinatorCalls } = makeEnv();
  const created = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "owner-complete" }
  })).json();
  const workId = "d".repeat(64), deviceId = created.device.deviceId;
  DB.leases.set("device-lease-complete", {
    lease_id: "device-lease-complete", client_request_id: "complete-req-0001", plan_json: "{}",
    work_id: workId, generation: 2, device_id: deviceId,
    start_nonce: 0, end_exclusive: 4096, batch_size: 4096, issued_at: Date.now(), completed_at: null
  });
  const response = await call(env, "/api/v3/device/lease/complete", {
    method: "POST", token: created.credential, deviceId,
    body: { workId, generation: 2, leaseId: "device-lease-complete" }
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.completed, true);
  assert.equal(result.activeLeaseCount, 0);
  assert.equal(DB.leases.get("device-lease-complete").completed_at > 0, true);
  const completion = coordinatorCalls.find(item => item.path === "/lease/complete");
  assert.equal(completion.body.owner, deviceId);
});

test("pool relay endpoint requires an authenticated device and WebSocket upgrade", async () => {
  const { env } = makeEnv();
  const denied = await call(env, "/api/v3/device/pool/socket");
  assert.equal(denied.status, 401);
  const created = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "pool-relay-owner" }
  })).json();
  const protocolHeader = "mini-miner-v3, mini-miner-v3-auth." + created.device.deviceId + "." + created.credential;
  const requestHeaders = new Map([["origin", ORIGIN], ["sec-websocket-protocol", protocolHeader]]);
  const request = {
    url: "https://v3.example.test/api/v3/device/pool/socket",
    method: "GET",
    headers: { get: name => requestHeaders.get(String(name).toLowerCase()) ?? null }
  };
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 426);
  assert.match((await response.json()).error, /WebSocket upgrade required/);
});

test("owner can retrieve approved device IDs independently of relay status", async () => {
  const { env } = makeEnv();
  const deviceId = "123e4567-e89b-12d3-a456-426614174000";
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    if (sql.includes("SELECT device_id, owner_id, created_at, last_seen_at FROM v3_devices WHERE status = 'active'")) {
      return { async all() { return { results: [
        { device_id: deviceId, owner_id: "owner-1", created_at: 1700000000000, last_seen_at: 1700000100000 }
      ] }; } };
    }
    return originalPrepare(sql);
  };
  const denied = await call(env, "/api/v3/admin/devices", { method: "GET" });
  assert.equal(denied.status, 401);
  const response = await call(env, "/api/v3/admin/devices", { method: "GET", token: ADMIN });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.deviceCount, 1);
  assert.equal(payload.devices[0].deviceId, deviceId);
  assert.equal(payload.devices[0].approved, true);
});
test("pool relay fleet status is protected by the V3 admin token", async () => {
  const { env } = makeEnv();
  const denied = await call(env, "/api/v3/admin/pool/status", { method: "GET" });
  assert.equal(denied.status, 401);
  const unavailable = await call(env, "/api/v3/admin/pool/status", { method: "GET", token: ADMIN });
  assert.equal(unavailable.status, 503);
});

test("owner pool fleet status aggregates relay sessions and authoritative pool share counters", async () => {
  const { env } = makeEnv();
  const deviceId = "123e4567-e89b-12d3-a456-426614174000";
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    if (sql.includes("SELECT device_id, owner_id, created_at, last_seen_at FROM v3_devices")) {
      return { async all() { return { results: [{ device_id: deviceId, owner_id: "owner-1" }] }; } };
    }
    if (sql.includes("FROM v3_pool_device_stats")) {
      return { async all() { return { results: [{
        device_id: deviceId, accepted_shares: 12, rejected_shares: 2,
        unknown_shares: 1, pending_shares: 1, last_share_at: 1700000000000,
        last_share_status: "pending"
      }] }; } };
    }
    return originalPrepare(sql);
  };
  env.POOL_RELAY = {
    idFromName: id => id,
    get: id => ({
      async fetch(url, init) {
        assert.equal(id, deviceId);
        assert.equal(init.headers["x-v3-device-id"], deviceId);
        return Response.json({
          ok: true, active: true, deviceId, workerName: "central." + deviceId,
          startedAt: 1700000000000, rotateAt: 1700000840000
        });
      }
    })
  };
  const response = await call(env, "/api/v3/admin/pool/status", { method: "GET", token: ADMIN });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.deviceCount, 1);
  assert.equal(payload.activeRelayCount, 1);
  assert.equal(payload.acceptedShares, 12);
  assert.equal(payload.rejectedShares, 2);
  assert.equal(payload.unknownShares, 1);
  assert.equal(payload.pendingShares, 1);
  assert.equal(payload.devices[0].shareStats.accepted, 12);
});

test("owner pool fleet status aggregates the full 100-device ceiling", async () => {
  const { env } = makeEnv();
  const devices = Array.from({ length: 100 }, (_, index) => ({
    device_id: "00000000-0000-4000-8000-" + String(index + 1).padStart(12, "0"),
    owner_id: "owner-" + index
  }));
  const originalPrepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    if (sql.includes("SELECT device_id, owner_id, created_at, last_seen_at FROM v3_devices")) {
      return { async all() { return { results: devices }; } };
    }
    if (sql.includes("FROM v3_pool_device_stats")) {
      return { async all() { return { results: [] }; } };
    }
    return originalPrepare(sql);
  };
  env.POOL_RELAY = {
    idFromName: id => id,
    get: id => ({
      async fetch() {
        return Response.json({ ok: true, active: true, deviceId: id, startedAt: 1, rotateAt: 2 });
      }
    })
  };
  const response = await call(env, "/api/v3/admin/pool/status", { method: "GET", token: ADMIN });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.deviceCount, 100);
  assert.equal(payload.activeRelayCount, 100);
  assert.equal(payload.devices.length, 100);
});

test("pool relay identity is derived from authenticated device and central payout, never client headers", async () => {
  const { env } = makeEnv({ V3_PAYOUT_ADDRESS: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa" });
  const created = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "pool-central-owner" }
  })).json();
  let forwarded = null, selectedId = null;
  env.POOL_RELAY = {
    idFromName(id) { selectedId = id; return id; },
    get(id) {
      assert.equal(id, created.device.deviceId);
      return { async fetch(request) {
        forwarded = request;
        return Response.json({ ok: true, relayed: true });
      } };
    }
  };
  const protocols = "mini-miner-v3, mini-miner-v3-auth." +
    created.device.deviceId + "." + created.credential;
  const request = new Request("https://v3.example.test/api/v3/device/pool/socket", {
    method: "GET",
    headers: {
      origin: ORIGIN,
      upgrade: "websocket",
      "sec-websocket-protocol": protocols,
      "x-v3-device-id": "attacker-device",
      "x-v3-pool-worker": "attacker-payout.attacker-worker"
    }
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  assert.equal(selectedId, created.device.deviceId);
  assert.equal(forwarded.headers.get("x-v3-device-id"), created.device.deviceId);
  assert.equal(forwarded.headers.get("x-v3-pool-worker"),
    "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa." + created.device.deviceId);
});

test("pool relay refuses to open when central payout address is absent or invalid", async () => {
  const { env } = makeEnv({
    POOL_RELAY: { idFromName: id => id, get: () => ({ fetch: async () => Response.json({ ok: true }) }) }
  });
  const created = await (await call(env, "/api/v3/admin/devices", {
    method: "POST", token: ADMIN, body: { ownerId: "pool-no-payout" }
  })).json();
  const protocols = "mini-miner-v3, mini-miner-v3-auth." +
    created.device.deviceId + "." + created.credential;
  const request = new Request("https://v3.example.test/api/v3/device/pool/socket", {
    method: "GET", headers: {
      origin: ORIGIN, upgrade: "websocket", "sec-websocket-protocol": protocols
    }
  });
  const missing = await worker.fetch(request, env);
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /central V3 payout address/);
  env.V3_PAYOUT_ADDRESS = "not-a-mainnet-address";
  const invalid = await worker.fetch(request, env);
  assert.equal(invalid.status, 503);
  assert.match((await invalid.json()).error, /valid Bitcoin mainnet address/);
});
