import test from "node:test";
import assert from "node:assert/strict";
import { V3TemplateService, templateFingerprint } from "../v3/worker/template-service.js";
import { parseBitcoinCoreTemplate } from "../v3/deep-core/bitcoin-core-template.js";

const ADMIN = "v3-admin-test-token-0123456789abcdef";
const PAYOUT = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
const TARGET = "00000000ffff0000000000000000000000000000000000000000000000000000";

function rawTemplate(overrides = {}) {
  return {
    version: 1, height: 1, curtime: 1231006505, mintime: 1231006505,
    previousblockhash: "00".repeat(32), bits: "1d00ffff", target: TARGET,
    transactions: [], rules: ["segwit"], coinbasevalue: 5000000000,
    coinbaseaux: { flags: "" }, longpollid: "longpoll-1",
    ...overrides
  };
}
class FakeStorage {
  constructor() { this.values = new Map(); this.alarmAt = null; }
  async get(key) { return this.values.get(key); }
  async put(key, value) { this.values.set(key, structuredClone(value)); }
  async setAlarm(value) { this.alarmAt = value; }
  async deleteAlarm() { this.alarmAt = null; }
}
class FakeD1 {
  constructor() { this.works = new Map(); }
  prepare(sql) {
    const db = this;
    return {
      args: [],
      bind(...args) { this.args = args; return this; },
      async run() {
        const a = this.args;
        if (sql.includes("UPDATE v3_work_templates SET active = 0")) {
          for (const row of db.works.values()) if (row.active === 1) row.active = 0;
          return { meta: { changes: 1 } };
        }
        if (sql.includes("INSERT OR REPLACE INTO v3_work_templates")) {
          db.works.set(a[0], {
            work_id: a[0], generation: a[1], fingerprint: a[2], longpollid: a[3],
            template_json: a[4], coinbase_options_json: a[5], active: 1, created_at: a[6]
          });
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      }
    };
  }
}
function fixture(initialEpoch = null) {
  const storage = new FakeStorage(), DB = new FakeD1(), coordinatorCalls = [];
  let epoch = initialEpoch;
  let generation = initialEpoch?.generation || 0;
  const NONCE_COORDINATOR = {
    idFromName: name => name,
    get: () => ({
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        const body = init.body ? JSON.parse(init.body) : null;
        coordinatorCalls.push({ path, body });
        if (path === "/status") return Response.json({ ok: true, epoch });
        if (path === "/epoch/start") {
          generation++;
          epoch = { workId: body.workId, generation, active: true, nextNonce: 0, endExclusive: 0x100000000, activeLeaseCount: 0 };
          return Response.json({ ok: true, epoch });
        }
        if (path === "/epoch/invalidate") {
          if (epoch?.workId === body.workId && epoch?.generation === body.generation) epoch.active = false;
          return Response.json({ ok: true, invalidated: true });
        }
        return Response.json({ ok: false, error: "unknown coordinator path" }, { status: 404 });
      }
    })
  };
  const env = {
    DB, NONCE_COORDINATOR, COORDINATOR_TOKEN: "coordinator-token-0123456789abcdef",
    V3_ADMIN_TOKEN: ADMIN, V3_PAYOUT_ADDRESS: PAYOUT,
    BITCOIN_RPC_URL: "https://node.example.test/rpc",
    BITCOIN_RPC_USERNAME: "rpc-user", BITCOIN_RPC_PASSWORD: "rpc-password"
  };
  let exclusive = Promise.resolve();
  const ctx = {
    storage,
    blockConcurrencyWhile(callback) {
      const result = exclusive.then(callback, callback);
      exclusive = result.catch(() => {});
      return result;
    }
  };
  return { service: new V3TemplateService(ctx, env), storage, DB, env, coordinatorCalls, getEpoch: () => epoch };
}
async function authorizedRequest(path, body, method = "POST", token = ADMIN) {
  return new Request("https://template.internal" + path, {
    method, headers: { authorization: "Bearer " + token, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
}
function mockRpc(getTemplate) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    calls.push(request.method);
    const result = request.method === "getblockchaininfo"
      ? { chain: "main", initialblockdownload: false }
      : getTemplate(request);
    return Response.json({ jsonrpc: "1.0", id: request.id, result, error: null });
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("template fingerprint ignores wall-clock curtime but changes for new block or transaction set", async () => {
  const first = parseBitcoinCoreTemplate(rawTemplate());
  const clockOnly = parseBitcoinCoreTemplate(rawTemplate({ curtime: first.curtime + 20, longpollid: "longpoll-2" }));
  const nextBlock = parseBitcoinCoreTemplate(rawTemplate({ previousblockhash: "11".repeat(32), longpollid: "longpoll-3" }));
  assert.equal(await templateFingerprint(first), await templateFingerprint(clockOnly));
  assert.notEqual(await templateFingerprint(first), await templateFingerprint(nextBlock));
});

test("start endpoint requires admin auth, creates mainnet work and schedules an alarm", async () => {
  const { service, storage, DB, coordinatorCalls } = fixture();
  const denied = await service.fetch(await authorizedRequest("/start", {}, "POST", "wrong"));
  assert.equal(denied.status, 401);
  const rpc = mockRpc(() => rawTemplate());
  try {
    const response = await service.fetch(await authorizedRequest("/start", {}));
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.ok, true);
    assert.equal(payload.templateWatcher.running, true);
    assert.equal(payload.work.height, 1);
    assert.equal((await storage.get("poller")).running, true);
    assert.equal(DB.works.get(payload.work.workId).active, 1);
    assert.ok(coordinatorCalls.some(call => call.path === "/epoch/start"));
    assert.ok(storage.alarmAt > Date.now());
  } finally { rpc.restore(); }
});


test("admin stop waits for an in-flight start and cannot be undone by its delayed template response", async () => {
  const { service, storage, DB, getEpoch } = fixture();
  let releaseTemplate;
  let templateRequestedResolve;
  const templateRequested = new Promise(resolve => { templateRequestedResolve = resolve; });
  const templateGate = new Promise(resolve => { releaseTemplate = resolve; });
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    if (request.method === "getblockchaininfo") {
      return Response.json({ jsonrpc: "1.0", id: request.id,
        result: { chain: "main", initialblockdownload: false }, error: null });
    }
    templateRequestedResolve();
    await templateGate;
    return Response.json({ jsonrpc: "1.0", id: request.id, result: rawTemplate(), error: null });
  };
  try {
    const starting = service.fetch(await authorizedRequest("/start", {}));
    await templateRequested;
    const stopping = service.fetch(await authorizedRequest("/stop"));
    releaseTemplate();
    const startResponse = await starting;
    const stopResponse = await stopping;
    assert.equal(startResponse.status, 200);
    assert.equal(stopResponse.status, 200);
    assert.equal((await stopResponse.json()).running, false);
    assert.equal((await storage.get("poller")).running, false);
    assert.equal(getEpoch().active, false);
    assert.equal([...DB.works.values()].some(row => row.active === 1), false);
    assert.equal(storage.alarmAt, null);
  } finally {
    releaseTemplate?.();
    globalThis.fetch = original;
  }
});

test("start endpoint refuses testnet and initial-block-download nodes", async () => {
  const { service, storage, DB } = fixture();
  const original = globalThis.fetch;
  let methods = [];
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body); methods.push(request.method);
    return Response.json({ jsonrpc: "1.0", id: request.id,
      result: { chain: "test", initialblockdownload: false }, error: null });
  };
  try {
    const response = await service.fetch(await authorizedRequest("/start", {}));
    assert.equal(response.status, 409);
    assert.deepEqual(methods, ["getblockchaininfo"]);
    assert.equal(storage.alarmAt, null);
    assert.equal(DB.works.size, 0);
  } finally { globalThis.fetch = original; }
});

test("alarm keeps the current epoch when the long-poll template fingerprint is unchanged", async () => {
  const template = rawTemplate();
  const parsed = parseBitcoinCoreTemplate(template);
  const fingerprint = await templateFingerprint(parsed);
  const workId = "a".repeat(64);
  const { service, storage, coordinatorCalls, getEpoch } = fixture({
    workId, generation: 1, active: true, nextNonce: 0, endExclusive: 0x100000000
  });
  await storage.put("poller", {
    running: true, workId, generation: 1, fingerprint, longpollid: "longpoll-1"
  });
  const rpc = mockRpc(() => template);
  try {
    await service.alarm();
    const state = await storage.get("poller");
    assert.equal(state.running, true);
    assert.equal(state.workId, workId);
    assert.equal(state.fingerprint, fingerprint);
    assert.equal(getEpoch().generation, 1);
    assert.equal(coordinatorCalls.filter(call => call.path === "/epoch/start").length, 0);
    assert.ok(storage.alarmAt > Date.now());
  } finally { rpc.restore(); }
});

test("alarm publishes changed templates and rolls exhausted nonce epochs even without a new template", async () => {
  let current = rawTemplate();
  const firstFingerprint = await templateFingerprint(parseBitcoinCoreTemplate(current));
  const firstWorkId = "a".repeat(64);
  const { service, storage, DB, coordinatorCalls, getEpoch } = fixture({
    workId: firstWorkId, generation: 1, active: true, nextNonce: 0, endExclusive: 0x100000000
  });
  await storage.put("poller", {
    running: true, workId: firstWorkId, generation: 1, fingerprint: firstFingerprint, longpollid: "longpoll-1"
  });
  const rpc = mockRpc(() => current);
  try {
    current = rawTemplate({ previousblockhash: "22".repeat(32), longpollid: "longpoll-2" });
    await service.alarm();
    const changed = await storage.get("poller");
    assert.notEqual(changed.workId, firstWorkId);
    assert.equal(changed.generation, 2);
    assert.equal(changed.longpollid, "longpoll-2");
    assert.equal(DB.works.get(changed.workId).active, 1);
    assert.equal(coordinatorCalls.filter(call => call.path === "/epoch/start").length, 1);

    const changedWorkId = changed.workId;
    getEpoch().nextNonce = getEpoch().endExclusive;
    getEpoch().activeLeaseCount = 1;
    await service.alarm();
    const waiting = await storage.get("poller");
    assert.equal(waiting.workId, changedWorkId);
    assert.equal(coordinatorCalls.filter(call => call.path === "/epoch/start").length, 1);

    getEpoch().activeLeaseCount = 0;
    await service.alarm();
    const rolled = await storage.get("poller");
    assert.notEqual(rolled.workId, changedWorkId);
    assert.equal(rolled.generation, 3);
    assert.equal(DB.works.get(rolled.workId).active, 1);
    assert.equal(coordinatorCalls.filter(call => call.path === "/epoch/start").length, 2);
  } finally { rpc.restore(); }
});

test("template watcher stops and invalidates work if Bitcoin Core leaves mainnet", async () => {
  const workId = "c".repeat(64);
  const { service, storage, DB, coordinatorCalls } = fixture({
    workId, generation: 3, active: true, nextNonce: 0, endExclusive: 0x100000000
  });
  DB.works.set(workId, { work_id: workId, generation: 3, active: 1 });
  await storage.put("poller", { running: true, workId, generation: 3, fingerprint: "d".repeat(64), longpollid: "lp" });
  const rpc = mockRpc(() => { throw new Error("getblocktemplate must not run on testnet"); });
  // Replace the mock's chain result with testnet for this test.
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    return Response.json({ jsonrpc: "1.0", id: request.id,
      result: { chain: "test", initialblockdownload: false }, error: null });
  };
  try {
    await service.alarm();
    const state = await storage.get("poller");
    assert.equal(state.running, false);
    assert.match(state.lastError, /left mainnet/);
    assert.equal(DB.works.get(workId).active, 0);
    assert.ok(coordinatorCalls.some(call => call.path === "/epoch/invalidate"));
    assert.equal(storage.alarmAt, null);
  } finally { rpc.restore(); }
});

test("admin stop invalidates active nonce work and cancels the alarm", async () => {
  const workId = "e".repeat(64);
  const { service, storage, DB, getEpoch, coordinatorCalls } = fixture({
    workId, generation: 7, active: true, nextNonce: 0, endExclusive: 0x100000000
  });
  DB.works.set(workId, { work_id: workId, generation: 7, active: 1 });
  await storage.put("poller", { running: true, workId, generation: 7, fingerprint: "f".repeat(64), longpollid: "lp" });
  await storage.setAlarm(Date.now() + 1000);
  const response = await service.fetch(await authorizedRequest("/stop"));
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.running, false);
  assert.equal(payload.activeWorkInvalidated, true);
  assert.equal(getEpoch().active, false);
  assert.equal(DB.works.get(workId).active, 0);
  assert.equal(storage.alarmAt, null);
  assert.ok(coordinatorCalls.some(call => call.path === "/epoch/invalidate"));
});

test("start endpoint refuses a node that is still in initial block download", async () => {
  const { service, storage, DB } = fixture();
  const original = globalThis.fetch;
  let methods = [];
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body); methods.push(request.method);
    return Response.json({ jsonrpc: "1.0", id: request.id,
      result: { chain: "main", initialblockdownload: true }, error: null });
  };
  try {
    const response = await service.fetch(await authorizedRequest("/start", {}));
    assert.equal(response.status, 503);
    assert.deepEqual(methods, ["getblockchaininfo"]);
    assert.equal(storage.alarmAt, null);
    assert.equal(DB.works.size, 0);
  } finally { globalThis.fetch = original; }
});
