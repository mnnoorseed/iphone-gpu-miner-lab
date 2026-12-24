// Durable Object that keeps the V3 Bitcoin Core template lifecycle alive between Worker requests.
import { BitcoinCoreRpcClient } from "../deep-core/bitcoin-core-rpc.js";
import { BitcoinBlockWorkPackage } from "../deep-core/bitcoin-block-work-package.js";

const encoder = new TextEncoder();
const MAX_NONCE_SPACE = 0x100000000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
function safeEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}
async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", typeof value === "string" ? encoder.encode(value) : value));
}
function hex(bytes) { return Array.from(bytes, value => value.toString(16).padStart(2, "0")).join(""); }
function randomHex(size = 8) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return hex(bytes);
}
async function authorized(request, expected) {
  const header = request.headers.get("authorization") || "";
  if (typeof expected !== "string" || expected.length < 32 || !header.startsWith("Bearer ")) return false;
  const supplied = header.slice(7);
  const [a, b] = await Promise.all([digest(supplied), digest(expected)]);
  return safeEqual(a, b) && supplied.length === expected.length;
}
async function readBody(request) {
  try {
    const value = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw Object.assign(new Error("Request body must be a JSON object"), { status: 400 });
  }
}
function rpcClient(env) {
  return new BitcoinCoreRpcClient({
    url: env.BITCOIN_RPC_URL,
    username: env.BITCOIN_RPC_USERNAME,
    password: env.BITCOIN_RPC_PASSWORD,
    timeoutMs: 8000,
    longpollTimeoutMs: 12000
  });
}
export async function templateFingerprint(template) {
  const stable = {
    height: template.height,
    version: template.version,
    previousblockhash: template.previousblockhash,
    bits: template.bits,
    target: template.target,
    transactions: (template.transactions || []).map(tx => tx.txid),
    coinbasevalue: template.coinbasevalue,
    coinbasetxn: template.coinbasetxn?.txid ?? null,
    defaultWitnessCommitment: template.defaultWitnessCommitment ?? null,
    coinbaseFlags: template.coinbaseFlags ?? "",
    rules: template.rules || []
  };
  return hex(await digest(JSON.stringify(stable)));
}
async function coordinatorRequest(env, path, body, method = "POST") {
  if (!env.NONCE_COORDINATOR || !env.COORDINATOR_TOKEN) throw new Error("V3 nonce coordinator binding or secret is not configured");
  const id = env.NONCE_COORDINATOR.idFromName("mini-miner-v3-global");
  const response = await env.NONCE_COORDINATOR.get(id).fetch("https://v3-coordinator.internal" + path, {
    method,
    headers: {
      authorization: "Bearer " + env.COORDINATOR_TOKEN,
      ...(method === "POST" ? { "content-type": "application/json" } : {})
    },
    ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {})
  });
  let payload;
  try { payload = await response.json(); }
  catch { throw new Error("Nonce coordinator returned invalid JSON"); }
  if (!response.ok || !payload?.ok) throw new Error(payload?.error || "Nonce coordinator request failed");
  return payload;
}

export async function publishV3Template(env, template, longpollid = null) {
  if (!env.V3_PAYOUT_ADDRESS) throw new Error("V3_PAYOUT_ADDRESS is not configured");
  const fingerprint = await templateFingerprint(template);
  const coinbaseOptions = { payoutAddress: env.V3_PAYOUT_ADDRESS, extranonce2Hex: randomHex(8) };
  const work = await BitcoinBlockWorkPackage.create(template, coinbaseOptions);
  const started = await coordinatorRequest(env, "/epoch/start", { workId: work.workId });
  const epoch = started.epoch;
  if (!epoch || epoch.workId !== work.workId || epoch.active !== true || !Number.isSafeInteger(epoch.generation)) {
    throw new Error("Coordinator returned an invalid work epoch");
  }
  const now = Date.now();
  await env.DB.prepare("UPDATE v3_work_templates SET active = 0, invalidated_at = ? WHERE active = 1").bind(now).run();
  await env.DB.prepare(
    "INSERT OR REPLACE INTO v3_work_templates (work_id, generation, fingerprint, longpollid, template_json, coinbase_options_json, active, created_at, invalidated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, NULL)"
  ).bind(work.workId, epoch.generation, fingerprint, longpollid, JSON.stringify(template), JSON.stringify(coinbaseOptions), now).run();
  await env.DB.prepare(
    "DELETE FROM v3_nonce_leases WHERE work_id IN (SELECT work_id FROM v3_work_templates WHERE active = 0)"
  ).run();
  await env.DB.prepare(
    "DELETE FROM v3_work_templates WHERE active = 0 AND work_id NOT IN (SELECT work_id FROM v3_work_templates ORDER BY created_at DESC LIMIT 20)"
  ).run();
  return {
    workId: work.workId,
    generation: epoch.generation,
    height: template.height,
    bits: template.bits,
    target: template.target,
    headerPrefix: work.headerPrefixHex,
    fingerprint,
    longpollid
  };
}

export class V3TemplateService {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (!["/start", "/stop", "/status"].includes(url.pathname)) return json({ ok: false, error: "Not found" }, 404);
    if (request.method !== (url.pathname === "/status" ? "GET" : "POST")) return json({ ok: false, error: "Method not allowed" }, 405);
    if (!await authorized(request, this.env.V3_ADMIN_TOKEN)) return json({ ok: false, error: "Unauthorized" }, 401);

    const operation = async () => {
      if (url.pathname === "/start") {
        if (!this.env.V3_PAYOUT_ADDRESS) return json({ ok: false, error: "V3_PAYOUT_ADDRESS is not configured" }, 503);
        const rpc = rpcClient(this.env);
        const chain = await rpc.call("getblockchaininfo");
        if (chain?.chain !== "main") return json({ ok: false, error: "Configured Bitcoin Core node is not on Bitcoin mainnet" }, 409);
        if (chain.initialblockdownload === true) return json({ ok: false, error: "Bitcoin Core is still in initial block download" }, 503);
        const { raw, template } = await rpc.getBlockTemplate({ rules: ["segwit"] });
        const published = await publishV3Template(this.env, template, raw.longpollid ?? null);
        const state = {
          running: true, workId: published.workId, generation: published.generation,
          fingerprint: published.fingerprint, longpollid: published.longpollid,
          startedAt: Date.now(), lastPollAt: null, lastError: null
        };
        await this.ctx.storage.put("poller", state);
        await this.ctx.storage.setAlarm(Date.now() + 1000);
        return json({ ok: true, work: published, templateWatcher: { running: true } });
      }

      if (url.pathname === "/stop") {
        const state = await this.ctx.storage.get("poller") || { running: false };
        if (state.workId && Number.isSafeInteger(state.generation)) {
          await coordinatorRequest(this.env, "/epoch/invalidate", { workId: state.workId, generation: state.generation });
          await this.env.DB.prepare(
            "UPDATE v3_work_templates SET active = 0, invalidated_at = ? WHERE work_id = ? AND generation = ? AND active = 1"
          ).bind(Date.now(), state.workId, state.generation).run();
        }
        state.running = false;
        state.stoppedAt = Date.now();
        await this.ctx.storage.put("poller", state);
        await this.ctx.storage.deleteAlarm();
        return json({ ok: true, running: false, activeWorkInvalidated: true });
      }

      return json({ ok: true, state: await this.ctx.storage.get("poller") || { running: false } });
    };

    // Start/stop and alarm callbacks share one serialization gate. Without it, a
    // delayed getblocktemplate response can republish work after an admin stop.
    if ((url.pathname === "/start" || url.pathname === "/stop") &&
        typeof this.ctx.blockConcurrencyWhile === "function") {
      return this.ctx.blockConcurrencyWhile(operation);
    }
    return operation();
  }

  async alarm() {
    const run = () => this.runAlarm();
    if (typeof this.ctx.blockConcurrencyWhile === "function") {
      return this.ctx.blockConcurrencyWhile(run);
    }
    return run();
  }

  async runAlarm() {
    const state = await this.ctx.storage.get("poller");
    if (!state?.running) return;
    try {
      const rpc = rpcClient(this.env);
      const chain = await rpc.call("getblockchaininfo");
      if (chain?.chain !== "main" || chain.initialblockdownload === true) {
        if (state.workId && Number.isSafeInteger(state.generation)) {
          await coordinatorRequest(this.env, "/epoch/invalidate", { workId: state.workId, generation: state.generation });
          await this.env.DB.prepare(
            "UPDATE v3_work_templates SET active = 0, invalidated_at = ? WHERE work_id = ? AND generation = ? AND active = 1"
          ).bind(Date.now(), state.workId, state.generation).run();
        }
        state.running = false;
        state.lastError = chain?.chain !== "main" ? "Bitcoin Core left mainnet; template watcher stopped" : "Bitcoin Core entered initial block download; template watcher stopped";
        state.stoppedAt = Date.now();
        await this.ctx.storage.put("poller", state);
        await this.ctx.storage.deleteAlarm();
        return;
      }

      const coordinator = await coordinatorRequest(this.env, "/status", null, "GET");
      const epoch = coordinator.epoch;
      const exhausted = !epoch || epoch.active !== true || epoch.workId !== state.workId ||
        epoch.generation !== state.generation ||
        (epoch.endExclusive - epoch.nextNonce <= 0 && (epoch.activeLeaseCount ?? 0) === 0);
      const { raw, template } = await rpc.getBlockTemplate({
        rules: ["segwit"],
        ...(!exhausted && state.longpollid ? { longpollid: state.longpollid } : {})
      });
      const fingerprint = await templateFingerprint(template);
      let published = null;
      if (fingerprint !== state.fingerprint || exhausted) {
        published = await publishV3Template(this.env, template, raw.longpollid ?? null);
        state.workId = published.workId;
        state.generation = published.generation;
        state.fingerprint = published.fingerprint;
      }
      const nextLongpollId = raw.longpollid ?? state.longpollid ?? null;
      if (!published && nextLongpollId !== state.longpollid) {
        await this.env.DB.prepare(
          "UPDATE v3_work_templates SET longpollid = ? WHERE work_id = ? AND generation = ? AND active = 1"
        ).bind(nextLongpollId, state.workId, state.generation).run();
      }
      state.longpollid = nextLongpollId;
      state.lastPollAt = Date.now();
      state.lastError = null;
      state.lastWorkChangeAt = published ? Date.now() : state.lastWorkChangeAt ?? null;
      await this.ctx.storage.put("poller", state);
      await this.ctx.storage.setAlarm(Date.now() + (state.longpollid ? 1000 : 15000));
    } catch (error) {
      state.lastPollAt = Date.now();
      state.lastError = error instanceof Error ? error.message : String(error);
      await this.ctx.storage.put("poller", state);
      await this.ctx.storage.setAlarm(Date.now() + 5000);
    }
  }
}
