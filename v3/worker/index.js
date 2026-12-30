// Mini Miner V3 server boundary.
// Device credentials, coordinator bearer token, and Bitcoin Core RPC credentials stay server-side.
import { DurableNonceCoordinator } from "../deep-core/durable-nonce-coordinator.js";
import { BitcoinCoreRpcClient } from "../deep-core/bitcoin-core-rpc.js";
import { BitcoinBlockWorkPackage } from "../deep-core/bitcoin-block-work-package.js";
import { AdaptiveDeviceScheduler } from "../deep-core/adaptive-device-scheduler.js";
import { V3TemplateService } from "./template-service.js";
import { decodeBitcoinAddress } from "../deep-core/bitcoin-address.js";
import { parseV3PoolWebSocketCredentials } from "../pool/stratum-relay-policy.js";
import { V3PoolRelaySession } from "./pool-relay-session.js";
import { testPublicPoolSocket } from "./pool-network-diagnostic.js";

// Fresh SQLite-backed Durable Object classes for the current Cloudflare plan.
// Existing class names remain exported for compatibility; the active bindings
// use these new names and leave the old namespaces untouched.
class DurableNonceCoordinatorV2 extends DurableNonceCoordinator {}
class V3TemplateServiceV2 extends V3TemplateService {}
class V3PoolRelaySessionV2 extends V3PoolRelaySession {}


const MAX_NONCE_SPACE = 0x100000000;
// A client-reported benchmark is not trusted as proof of throughput. Bound each lease server-side.
const MAX_DEVICE_LEASE_NONCES = 100_000_000;
const WORK_ID = /^[0-9a-f]{64}$/i;
const REQUEST_ID = /^[a-zA-Z0-9_-]{8,128}$/;
const encoder = new TextEncoder();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
  });
}
function fail(message, status = 400) { return json({ ok: false, error: message }, status); }
function safeEqual(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}
async function sha256(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", typeof value === "string" ? encoder.encode(value) : value));
}
function toHex(bytes) { return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(""); }
function randomHex(bytes = 32) {
  const value = new Uint8Array(bytes);
  crypto.getRandomValues(value);
  return toHex(value);
}
async function secretMatches(request, expected) {
  const header = request.headers.get("authorization") || "";
  if (typeof expected !== "string" || expected.length < 32 || !header.startsWith("Bearer ")) return false;
  const supplied = header.slice(7);
  const [actual, wanted] = await Promise.all([sha256(supplied), sha256(expected)]);
  return safeEqual(actual, wanted) && supplied.length === expected.length;
}

const OWNER_LOGIN_ATTEMPTS = new Map();
const OWNER_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
function b64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function unb64url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
async function ownerKey(env) {
  if (typeof env.V3_ADMIN_TOKEN !== "string" || env.V3_ADMIN_TOKEN.length < 32) throw new Error("Owner session signing key is not configured");
  return crypto.subtle.importKey("raw", encoder.encode(env.V3_ADMIN_TOKEN), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function ownerLogin(request, env) {
  if (typeof env.V3_OWNER_EMAIL !== "string" || !env.V3_OWNER_EMAIL.trim() ||
      typeof env.V3_OWNER_PASSWORD !== "string" || env.V3_OWNER_PASSWORD.length < 12 ||
      typeof env.V3_ADMIN_TOKEN !== "string" || env.V3_ADMIN_TOKEN.length < 32) return fail("Owner login is not configured correctly", 503);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const now = Date.now();
  const attempts = (OWNER_LOGIN_ATTEMPTS.get(ip) || []).filter(at => now - at < 900000);
  if (attempts.length >= 8) return fail("Too many login attempts. Try again later.", 429);
  let body;
  try { body = await readJson(request); } catch (error) { return fail(error.message || "Invalid login request", error.status || 400); }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const expectedEmail = env.V3_OWNER_EMAIL.trim().toLowerCase();
  const hashes = await Promise.all([sha256(email), sha256(expectedEmail), sha256(password), sha256(env.V3_OWNER_PASSWORD)]);
  const valid = email.length <= 254 && password.length >= 12 && password.length <= 1024 &&
    safeEqual(hashes[0], hashes[1]) && safeEqual(hashes[2], hashes[3]);
  if (!valid) {
    attempts.push(now);
    OWNER_LOGIN_ATTEMPTS.set(ip, attempts);
    return fail("Invalid email or password", 401);
  }
  OWNER_LOGIN_ATTEMPTS.delete(ip);
  const expiresAt = now + OWNER_SESSION_TTL_MS;
  const payload = b64url(encoder.encode(JSON.stringify({ sub: expectedEmail, aud: "mini-miner-v3-owner", iat: now, exp: expiresAt })));
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", await ownerKey(env), encoder.encode(payload)));
  return json({ ok: true, token: payload + "." + b64url(signature), expiresAt });
}
async function ownerSessionValid(request, env) {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) return false;
  const parts = header.slice(7).split(".");
  if (parts.length !== 2) return false;
  try {
    const payload = JSON.parse(new TextDecoder().decode(unb64url(parts[0])));
    if (payload.aud !== "mini-miner-v3-owner" ||
        payload.sub !== String(env.V3_OWNER_EMAIL || "").trim().toLowerCase() ||
        !Number.isFinite(payload.exp) || payload.exp <= Date.now() ||
        payload.iat > Date.now() + 60000) return false;
    return await crypto.subtle.verify("HMAC", await ownerKey(env), unb64url(parts[1]), encoder.encode(parts[0]));
  } catch { return false; }
}
async function adminAuthorized(request, env) {
  return await ownerSessionValid(request, env) || await secretMatches(request, env.V3_ADMIN_TOKEN);
}

async function readJson(request) {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > 65536) throw Object.assign(new Error("Request body exceeds 64 KiB"), { status: 413 });
  if (!request.body) throw Object.assign(new Error("Request body is required"), { status: 400 });
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 65536) {
        await reader.cancel("Request body exceeds 64 KiB");
        throw Object.assign(new Error("Request body exceeds 64 KiB"), { status: 413 });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let body;
  try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw Object.assign(new Error("Request body must be valid UTF-8 JSON"), { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw Object.assign(new Error("JSON body must be an object"), { status: 400 });
  return body;
}
function validText(value, label, max = 128) {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw Object.assign(new TypeError(label + " is required and must be at most " + max + " characters"), { status: 400 });
  return value.trim();
}
function rpcClient(env) {
  return new BitcoinCoreRpcClient({
    url: env.BITCOIN_RPC_URL,
    username: env.BITCOIN_RPC_USERNAME,
    password: env.BITCOIN_RPC_PASSWORD
  });
}
function coordinatorStub(env) {
  if (!env.NONCE_COORDINATOR || !env.COORDINATOR_TOKEN) throw new Error("V3 nonce coordinator binding or secret is not configured");
  const id = env.NONCE_COORDINATOR.idFromName("mini-miner-v3-global");
  return env.NONCE_COORDINATOR.get(id);
}
async function coordinatorRequest(env, path, body, method = "POST") {
  const response = await coordinatorStub(env).fetch("https://v3-coordinator.internal" + path, {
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
  if (!response.ok || !payload?.ok) {
    const error = new Error(payload?.error || "Nonce coordinator request failed");
    error.status = response.status;
    throw error;
  }
  return payload;
}
async function authenticateDevice(request, env, credentials = null) {
  const deviceId = credentials?.deviceId ?? request.headers.get("x-mini-miner-device");
  const token = credentials?.token ?? ((request.headers.get("authorization") || "").startsWith("Bearer ")
    ? request.headers.get("authorization").slice(7) : "");
  if (!deviceId || deviceId.length > 128 || !token || token.length > 512) return null;
  const device = await env.DB.prepare(
    "SELECT device_id, owner_id, credential_hash, status, max_batch_size, backend, hardware_concurrency, measured_hps, ema_hps, thermal_state, last_seen_at, last_lease_at FROM v3_devices WHERE device_id = ? LIMIT 1"
  ).bind(deviceId).first();
  if (!device || device.status !== "active") return null;
  const providedHash = await sha256(token);
  const storedHex = String(device.credential_hash || "");
  if (!/^[0-9a-f]{64}$/i.test(storedHex)) return null;
  const storedHash = Uint8Array.from(storedHex.match(/../g), pair => Number.parseInt(pair, 16));
  if (!safeEqual(providedHash, storedHash)) return null;
  const now = Date.now();
  if (!Number.isFinite(device.last_seen_at) || now - device.last_seen_at >= 30000) {
    await env.DB.prepare("UPDATE v3_devices SET last_seen_at = ? WHERE device_id = ?")
      .bind(now, deviceId).run();
  }
  return device;
}
function corsHeaders(request, env) {
  const origin = request.headers.get("origin");
  if (!origin) return {};
  if (!env.V3_ALLOWED_ORIGIN || origin !== env.V3_ALLOWED_ORIGIN) throw Object.assign(new Error("Origin is not allowed"), { status: 403 });
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, x-mini-miner-device",
    "access-control-max-age": "600",
    "vary": "Origin"
  };
}
async function approvedDeviceInventory(request, env) {
  if (!await adminAuthorized(request, env)) return fail("Unauthorized", 401);
  const rows = await env.DB.prepare(
    "SELECT device_id, owner_id, created_at, last_seen_at FROM v3_devices WHERE status = 'active' ORDER BY created_at LIMIT 100"
  ).all();
  const devices = (rows.results || []).map(device => ({
    deviceId: device.device_id, ownerId: device.owner_id, approved: true,
    status: "active", createdAt: device.created_at ?? null, lastSeenAt: device.last_seen_at ?? null
  }));
  return json({ ok: true, deviceCount: devices.length, devices });
}

async function adminDevices(request, env, path) {
  if (!await adminAuthorized(request, env)) return fail("Unauthorized", 401);
  const body = await readJson(request);
  if (path === "/api/v3/admin/devices") {
    const ownerId = validText(body.ownerId, "ownerId", 128);
    const deviceId = crypto.randomUUID();
    const credential = randomHex(32);
    const credentialHash = toHex(await sha256(credential));
    const inserted = await env.DB.prepare(
      "INSERT INTO v3_devices (device_id, owner_id, credential_hash, status, created_at) " +
      "SELECT ?, ?, ?, 'active', ? WHERE (SELECT COUNT(*) FROM v3_devices WHERE status = 'active') < 100 " +
      "RETURNING device_id"
    ).bind(deviceId, ownerId, credentialHash, Date.now()).first();
    if (!inserted) return fail("The V3 fleet is limited to 100 active devices; revoke an inactive device before provisioning another", 409);
    return json({ ok: true, device: { deviceId, ownerId, status: "active" }, credential });
  }
  if (path === "/api/v3/admin/devices/revoke") {
    const deviceId = validText(body.deviceId, "deviceId", 128);
    const result = await env.DB.prepare("UPDATE v3_devices SET status = 'revoked' WHERE device_id = ?")
      .bind(deviceId).run();
    return json({ ok: true, revoked: Number(result.meta?.changes || 0) === 1 });
  }
  return fail("Not found", 404);
}
async function templateServiceRequest(env, path, body = null, method = "POST") {
  if (!env.TEMPLATE_SERVICE || !env.V3_ADMIN_TOKEN) throw new Error("V3 template service binding or admin secret is not configured");
  const id = env.TEMPLATE_SERVICE.idFromName("mini-miner-v3-template-service");
  const response = await env.TEMPLATE_SERVICE.get(id).fetch("https://v3-template.internal" + path, {
    method,
    headers: {
      authorization: "Bearer " + env.V3_ADMIN_TOKEN,
      ...(method === "POST" ? { "content-type": "application/json" } : {})
    },
    ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {})
  });
  let payload;
  try { payload = await response.json(); }
  catch { throw new Error("V3 template service returned invalid JSON"); }
  if (!response.ok || !payload?.ok) {
    const error = new Error(payload?.error || "V3 template service request failed");
    error.status = response.status;
    throw error;
  }
  return payload;
}
async function startWork(request, env) {
  if (!await adminAuthorized(request, env)) return fail("Unauthorized", 401);
  try {
    return json(await templateServiceRequest(env, "/start"));
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Template service failed",
      Number.isInteger(error?.status) ? error.status : 500);
  }
}
async function stopWork(request, env) {
  if (!await adminAuthorized(request, env)) return fail("Unauthorized", 401);
  return json(await templateServiceRequest(env, "/stop"));
}
async function workStatus(request, env) {
  if (!await adminAuthorized(request, env)) return fail("Unauthorized", 401);
  return json(await templateServiceRequest(env, "/status", null, "GET"));
}
async function poolNetworkDiagnostic(request, env) {
  if (!await adminAuthorized(request, env)) return fail("Unauthorized", 401);
  const mainWorker = await testPublicPoolSocket(env);
  let durableObject;
  try {
    const id = env.POOL_RELAY.idFromName("v3-network-diagnostic");
    const response = await env.POOL_RELAY.get(id).fetch("https://pool-relay.internal/diagnostic", {
      method: "GET",
      headers: { "x-v3-internal-admin": "network-diagnostic" }
    });
    durableObject = await response.json();
  } catch (error) {
    durableObject = { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  return json({ ok: true, testedAt: new Date().toISOString(), mainWorker, durableObject });
}

async function poolRelayStatus(request, env) {
  if (!await adminAuthorized(request, env)) return fail("Unauthorized", 401);
  if (!env.POOL_RELAY) return fail("The V3 pool relay Durable Object binding is unavailable", 503);
  const rows = await env.DB.prepare(
    "SELECT device_id, owner_id, created_at, last_seen_at FROM v3_devices WHERE status = 'active' ORDER BY created_at LIMIT 100"
  ).all();
  const devices = Array.isArray(rows.results) ? rows.results : [];
  const statuses = await Promise.all(devices.map(async device => {
    try {
      const stub = env.POOL_RELAY.get(env.POOL_RELAY.idFromName(device.device_id));
      const response = await stub.fetch("https://pool-relay.internal/status", {
        method: "GET",
        headers: {
          "x-v3-internal-admin": "owner-console",
          "x-v3-device-id": device.device_id
        }
      });
      const payload = await response.json();
      if (!response.ok || payload?.ok !== true) {
        return { deviceId: device.device_id, ownerId: device.owner_id, approved: true, createdAt: device.created_at, lastSeenAt: device.last_seen_at, active: false, error: payload?.error || "Status unavailable" };
      }
      return { deviceId: device.device_id, ownerId: device.owner_id, approved: true, createdAt: device.created_at, lastSeenAt: device.last_seen_at, ...payload };
    } catch (error) {
      return {
        deviceId: device.device_id, ownerId: device.owner_id, approved: true, createdAt: device.created_at, lastSeenAt: device.last_seen_at, active: false,
        error: error instanceof Error ? error.message : "Pool relay status unavailable"
      };
    }
  }));
  const statsResult = await env.DB.prepare(
    "SELECT device_id, accepted_shares, rejected_shares, unknown_shares, pending_shares, last_share_at, last_share_status FROM v3_pool_device_stats"
  ).all();
  const statsByDevice = new Map((statsResult.results || []).map(row => [row.device_id, {
    accepted: row.accepted_shares,
    rejected: row.rejected_shares,
    unknown: row.unknown_shares,
    pending: row.pending_shares,
    lastShareAt: row.last_share_at,
    lastShareStatus: row.last_share_status
  }]));
  const enriched = statuses.map(item => ({
    ...item,
    shareStats: statsByDevice.get(item.deviceId) || {
      accepted: 0, rejected: 0, unknown: 0, pending: 0,
      lastShareAt: null, lastShareStatus: null
    }
  }));
  return json({
    ok: true,
    deviceCount: enriched.length,
    activeRelayCount: enriched.filter(item => item.active).length,
    acceptedShares: enriched.reduce((sum, item) => sum + item.shareStats.accepted, 0),
    rejectedShares: enriched.reduce((sum, item) => sum + item.shareStats.rejected, 0),
    unknownShares: enriched.reduce((sum, item) => sum + item.shareStats.unknown, 0),
    pendingShares: enriched.reduce((sum, item) => sum + item.shareStats.pending, 0),
    devices: enriched
  });
}

async function getWorkForDevice(env) {
  const row = await env.DB.prepare(
    "SELECT work_id, generation, template_json, coinbase_options_json FROM v3_work_templates WHERE active = 1 ORDER BY created_at DESC LIMIT 1"
  ).first();
  if (!row) return json({ ok: true, work: null });
  const status = await coordinatorRequest(env, "/status", null, "GET");
  const epoch = status.epoch;
  if (!epoch || epoch.active !== true || epoch.workId !== row.work_id || epoch.generation !== row.generation) {
    return json({ ok: true, work: null });
  }
  const template = JSON.parse(row.template_json);
  const coinbaseOptions = JSON.parse(row.coinbase_options_json);
  const work = await BitcoinBlockWorkPackage.create(template, coinbaseOptions);
  if (work.workId !== row.work_id) throw new Error("Stored active template does not reconstruct its registered workId");
  return json({ ok: true, work: {
    workId: row.work_id,
    generation: row.generation,
    height: template.height,
    bits: template.bits,
    target: template.target,
    headerPrefix: work.headerPrefixHex,
    remainingNonces: epoch.endExclusive - epoch.nextNonce
  } });
}
async function getDevicePoolConfig(env) {
  try {
    const { resolvePoolTransport } = await import("./pool-relay-config.js");
    const endpoint = resolvePoolTransport(env);
    return json({
      ok: true,
      poolMode: endpoint.poolMode,
      host: endpoint.hostname,
      port: endpoint.port,
      transport: endpoint.transport
    });
  } catch {
    return fail("V3 pool relay is not configured for Public Pool PPLNS over TLS", 503);
  }
}

async function updateDeviceProfile(request, env, device) {
  const body = await readJson(request);
  const maxBatchSize = body.maxBatchSize;
  const backend = body.backend ?? "webgl2";
  const thermalState = body.thermalState ?? "unknown";
  const hardwareConcurrency = body.hardwareConcurrency ?? null;
  if (!Number.isSafeInteger(maxBatchSize) || maxBatchSize < 1 || maxBatchSize > MAX_NONCE_SPACE) return fail("maxBatchSize must be a positive integer within the uint32 nonce space");
  if (!["webgl2", "native-arm64", "cpu"].includes(backend)) return fail("Unsupported device backend");
  if (!["unknown", "nominal", "fair", "serious", "critical"].includes(thermalState)) return fail("Invalid thermalState");
  if (hardwareConcurrency !== null && (!Number.isSafeInteger(hardwareConcurrency) || hardwareConcurrency < 1 || hardwareConcurrency > 1024)) return fail("Invalid hardwareConcurrency");
  let measuredHps = null, emaHps = null;
  if (body.benchmark !== undefined) {
    const hashes = body.benchmark?.hashes, elapsedMs = body.benchmark?.elapsedMs;
    if (!Number.isSafeInteger(hashes) || hashes < 1 || !Number.isFinite(elapsedMs) || elapsedMs < 100 || elapsedMs > 120000) {
      return fail("benchmark requires positive safe-integer hashes and elapsedMs between 100 and 120000");
    }
    measuredHps = hashes * 1000 / elapsedMs;
    if (!Number.isFinite(measuredHps) || measuredHps <= 0 || measuredHps > 1e12) return fail("Benchmark throughput is outside the supported range");
    const previous = Number(device.ema_hps);
    emaHps = Number.isFinite(previous) && previous > 0 ? 0.25 * measuredHps + 0.75 * previous : measuredHps;
  }
  await env.DB.prepare(
    "UPDATE v3_devices SET max_batch_size = ?, backend = ?, thermal_state = ?, hardware_concurrency = ?, measured_hps = COALESCE(?, measured_hps), ema_hps = COALESCE(?, ema_hps) WHERE device_id = ?"
  ).bind(maxBatchSize, backend, thermalState, hardwareConcurrency, measuredHps, emaHps, device.device_id).run();
  return json({ ok: true, deviceId: device.device_id, maxBatchSize, backend, thermalState, measuredHps, emaHps });
}
async function leaseForDevice(request, env, device) {
  const body = await readJson(request);
  const workId = String(body.workId || "").toLowerCase();
  const generation = body.generation;
  const clientRequestId = body.clientRequestId;
  if (!WORK_ID.test(workId)) return fail("workId must be 32-byte hex");
  if (!Number.isSafeInteger(generation) || generation < 1) return fail("generation must be a positive safe integer");
  if (!REQUEST_ID.test(clientRequestId || "")) return fail("clientRequestId must be 8–128 safe characters");
  if (!Number.isSafeInteger(device.max_batch_size) || device.max_batch_size < 1) return fail("Device capability profile must be submitted before requesting work", 409);
  if (!Number.isFinite(device.ema_hps) || device.ema_hps <= 0) return fail("A GPU benchmark sample is required before requesting nonce leases", 409);
  const work = await env.DB.prepare(
    "SELECT work_id, generation FROM v3_work_templates WHERE work_id = ? AND generation = ? AND active = 1 LIMIT 1"
  ).bind(workId, generation).first();
  if (!work) return fail("Work epoch is not active", 409);
  const coordinatorStatus = await coordinatorRequest(env, "/status", null, "GET");
  const epoch = coordinatorStatus.epoch;
  if (!epoch || epoch.active !== true || epoch.workId !== workId || epoch.generation !== generation) {
    return fail("Durable coordinator work epoch is not active", 409);
  }
  const prior = await env.DB.prepare(
    "SELECT lease_id, work_id, generation, device_id, start_nonce, end_exclusive, batch_size, issued_at, plan_json, completed_at FROM v3_nonce_leases WHERE device_id = ? AND work_id = ? AND generation = ? AND client_request_id = ? LIMIT 1"
  ).bind(device.device_id, workId, generation, clientRequestId).first();
  if (prior) {
    if (prior.completed_at != null) return fail("This idempotent lease request is already completed; use a new clientRequestId for new work", 409);
    const leaseStatus = await coordinatorRequest(env, "/lease/validate", {
      workId, generation, owner: device.device_id, leaseId: prior.lease_id
    });
    if (leaseStatus.valid !== true) return fail("The replayed nonce lease is no longer active", 409);
    await env.DB.prepare("UPDATE v3_devices SET last_lease_at = ? WHERE device_id = ?")
      .bind(Date.now(), device.device_id).run();
    return json({ ok: true, replayed: true, lease: {
      leaseId: prior.lease_id, workId: prior.work_id, generation: prior.generation,
      owner: prior.device_id, startNonce: prior.start_nonce, endExclusive: prior.end_exclusive,
      batchSize: prior.batch_size, issuedAt: prior.issued_at
    }, plan: JSON.parse(prior.plan_json) });
  }
  const remainingNonces = epoch.endExclusive - epoch.nextNonce;
  if (!Number.isSafeInteger(remainingNonces) || remainingNonces < 0) throw new Error("Coordinator returned invalid remaining nonce capacity");
  const fleetResult = await env.DB.prepare(
    "SELECT device_id, max_batch_size, backend, hardware_concurrency, ema_hps, thermal_state FROM v3_devices WHERE status = 'active' AND ema_hps > 0 AND last_lease_at >= ? ORDER BY CASE WHEN device_id = ? THEN 0 ELSE 1 END, device_id LIMIT 100"
  ).bind(Date.now() - 90000, device.device_id).all();
  const fleetRows = Array.isArray(fleetResult.results) ? fleetResult.results.slice() : [];
  if (!fleetRows.some(row => row.device_id === device.device_id)) fleetRows.push(device);
  const scheduler = new AdaptiveDeviceScheduler({
    targetDispatchMs: 180,
    minDispatchNonces: 256,
    maxDispatchNonces: device.max_batch_size,
    targetLeaseSeconds: 20,
    minLeaseNonces: Math.min(4096, Math.max(1, remainingNonces)),
    maxLeaseNonces: MAX_DEVICE_LEASE_NONCES
  });
  for (const row of fleetRows) {
    if (typeof row.device_id !== "string" || !Number.isSafeInteger(row.max_batch_size) ||
        row.max_batch_size < 1 || !Number.isFinite(row.ema_hps) || row.ema_hps <= 0) continue;
    scheduler.registerDevice(row.device_id, {
      backend: row.backend || "webgl2",
      maxBatchSize: row.max_batch_size,
      hardwareConcurrency: row.hardware_concurrency || undefined
    });
    scheduler.recordBenchmark(row.device_id, {
      hashes: Math.max(1, Math.round(row.ema_hps)),
      elapsedMs: 1000,
      thermalState: row.thermal_state || "unknown"
    });
  }
  const plan = scheduler.planLease(device.device_id, remainingNonces);
  if (!plan || plan.batchSize < 1) return fail("No nonce capacity remains in this work epoch", 409);
  const fleetProfiles = scheduler.listDevices();
  const fleetRates = fleetProfiles.map(profile => Math.max(1, profile.emaHps || 1)).sort((a, b) => a - b);
  const fleetMedianHps = fleetRates[Math.floor((fleetRates.length - 1) / 2)] || 1;
  // Self-reported benchmark data is useful for scheduling, not an authority to starve peers.
  // Clamp each device to 0.25x–4x the active-fleet median before assigning its epoch weight.
  const fleet = fleetProfiles.map(profile => ({
    owner: profile.deviceId,
    weight: Math.min(fleetMedianHps * 4, Math.max(fleetMedianHps / 4, profile.emaHps || 1))
  }));
  const result = await coordinatorRequest(env, "/lease", {
    workId, generation, batchSize: plan.batchSize,
    owner: device.device_id, clientRequestId, fleet
  });
  const lease = result.lease;
  const grantedBatchSize = Number.isSafeInteger(lease?.startNonce) && Number.isSafeInteger(lease?.endExclusive)
    ? lease.endExclusive - lease.startNonce : 0;
  if (!lease || lease.owner !== device.device_id || lease.workId !== workId || lease.generation !== generation ||
      grantedBatchSize < 1 || grantedBatchSize > plan.batchSize || lease.batchSize !== grantedBatchSize) {
    throw new Error("Coordinator returned a malformed or mismatched nonce lease");
  }
  const grantedPlan = Object.freeze({
    ...plan,
    batchSize: grantedBatchSize,
    dispatchBatchSize: Math.min(plan.dispatchBatchSize, grantedBatchSize),
    estimatedLeaseSeconds: plan.sustainableHps ? grantedBatchSize / plan.sustainableHps : null
  });
  await env.DB.prepare(
    "INSERT OR IGNORE INTO v3_nonce_leases (lease_id, client_request_id, plan_json, work_id, generation, device_id, start_nonce, end_exclusive, batch_size, issued_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(lease.leaseId, clientRequestId, JSON.stringify(grantedPlan), workId, generation, device.device_id, lease.startNonce, lease.endExclusive, grantedBatchSize, lease.issuedAt).run();
  await env.DB.prepare("UPDATE v3_devices SET last_lease_at = ? WHERE device_id = ?")
    .bind(Date.now(), device.device_id).run();
  return json({ ok: true, lease, plan: grantedPlan });
}
async function completeLeaseForDevice(request, env, device) {
  const body = await readJson(request);
  const workId = String(body.workId || "").toLowerCase();
  const generation = body.generation;
  const leaseId = validText(body.leaseId, "leaseId", 128);
  if (!WORK_ID.test(workId)) return fail("workId must be 32-byte hex");
  if (!Number.isSafeInteger(generation) || generation < 1) return fail("generation must be a positive safe integer");
  const row = await env.DB.prepare(
    "SELECT lease_id FROM v3_nonce_leases WHERE lease_id = ? AND work_id = ? AND generation = ? AND device_id = ? LIMIT 1"
  ).bind(leaseId, workId, generation, device.device_id).first();
  if (!row) return fail("Device-owned nonce lease not found", 404);
  const result = await coordinatorRequest(env, "/lease/complete", {
    workId, generation, owner: device.device_id, leaseId
  });
  if (result.completed !== true) return fail("Nonce lease is stale or already unavailable", 409);
  await env.DB.prepare(
    "UPDATE v3_nonce_leases SET completed_at = ? WHERE lease_id = ? AND device_id = ? AND completed_at IS NULL"
  ).bind(Date.now(), leaseId, device.device_id).run();
  return json({ ok: true, completed: true, replayed: result.replayed === true, activeLeaseCount: result.activeLeaseCount });
}
async function submitCandidate(request, env, device) {
  const body = await readJson(request);
  const workId = String(body.workId || "").toLowerCase();
  const generation = body.generation;
  const leaseId = validText(body.leaseId, "leaseId", 128);
  const nonce = body.nonce;
  if (!WORK_ID.test(workId)) return fail("workId must be 32-byte hex");
  if (!Number.isSafeInteger(generation) || generation < 1) return fail("generation must be a positive safe integer");
  if (!Number.isSafeInteger(nonce) || nonce < 0 || nonce > 0xffffffff) return fail("nonce must be uint32");
  const row = await env.DB.prepare(
    "SELECT w.template_json, w.coinbase_options_json, l.lease_id, l.work_id, l.generation, l.device_id, l.start_nonce, l.end_exclusive, l.batch_size, l.issued_at FROM v3_work_templates w JOIN v3_nonce_leases l ON l.work_id = w.work_id AND l.generation = w.generation WHERE w.work_id = ? AND w.generation = ? AND w.active = 1 AND l.lease_id = ? AND l.device_id = ? AND l.completed_at IS NULL LIMIT 1"
  ).bind(workId, generation, leaseId, device.device_id).first();
  if (!row) return fail("Active work or device-owned nonce lease not found", 404);
  const leaseStatus = await coordinatorRequest(env, "/lease/validate", {
    workId, generation, owner: device.device_id, leaseId
  });
  if (leaseStatus.valid !== true) return fail("Nonce lease is stale, completed, expired, or unavailable", 409);
  const template = JSON.parse(row.template_json);
  const coinbaseOptions = JSON.parse(row.coinbase_options_json);
  const work = await BitcoinBlockWorkPackage.create(template, coinbaseOptions);
  if (work.workId !== workId) throw new Error("Stored template no longer reconstructs the registered workId");
  const lease = {
    leaseId: row.lease_id, workId: row.work_id, generation: row.generation,
    owner: row.device_id, startNonce: row.start_nonce, endExclusive: row.end_exclusive,
    batchSize: row.batch_size, issuedAt: row.issued_at
  };
  work.adoptLease(lease);
  const candidate = await work.buildCandidate(lease, nonce);
  if (!candidate.found) return fail("Nonce does not meet the Bitcoin network target", 422);
  // Validate RPC configuration before fencing the fleet; after fencing, submitblock is one-shot.
  const rpc = rpcClient(env);
  const claim = await coordinatorRequest(env, "/lease/claim-candidate", {
    workId, generation, owner: device.device_id, leaseId
  });
  if (claim.claimed !== true) return fail("Candidate lease expired, completed, or lost the atomic fleet claim; candidate was not submitted", 409);
  await env.DB.prepare(
    "UPDATE v3_nonce_leases SET completed_at = ? WHERE lease_id = ? AND device_id = ? AND completed_at IS NULL"
  ).bind(Date.now(), leaseId, device.device_id).run();
  work.invalidate("candidate independently verified; coordinator atomically claimed the lease and fenced the fleet before submitblock");
  await env.DB.prepare("UPDATE v3_work_templates SET active = 0, invalidated_at = ? WHERE work_id = ? AND generation = ? AND active = 1")
    .bind(Date.now(), workId, generation).run();
  let submission;
  try {
    submission = await rpc.submitBlock(candidate.candidate.blockHex, template.workid ?? null);
  } catch (error) {
    console.error(JSON.stringify({
      message: "Bitcoin Core submitblock outcome is unknown; automatic retry prohibited",
      workId, generation, blockHash: candidate.independent.blockHash,
      error: error instanceof Error ? error.message : String(error)
    }));
    return json({
      ok: false, submitted: true, accepted: null, outcome: "unknown",
      retryAllowed: false,
      message: "The submitblock request may have reached Bitcoin Core, but no definitive response was received. Check the node before any manual retry.",
      blockHash: candidate.independent.blockHash,
      verification: candidate.independent
    }, 504);
  }
  return json({
    ok: true,
    submitted: true,
    accepted: submission.accepted,
    reason: submission.reason,
    blockHash: candidate.independent.blockHash,
    verification: candidate.independent
  });
}

async function openPoolSocket(request, env, device) {
  if (request.method !== "GET") return fail("WebSocket pool relay requires GET", 405);
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return fail("WebSocket upgrade required", 426);
  if (!env.POOL_RELAY) return fail("The V3 pool relay Durable Object binding is unavailable", 503);
  if (typeof env.V3_PAYOUT_ADDRESS !== "string" || !env.V3_PAYOUT_ADDRESS) {
    return fail("The central V3 payout address is not configured", 503);
  }
  let payout;
  try { payout = await decodeBitcoinAddress(env.V3_PAYOUT_ADDRESS); }
  catch { return fail("The configured V3 payout address is not a valid Bitcoin mainnet address", 503); }
  const workerName = payout.address + "." + device.device_id;
  const headers = new Headers(request.headers);
  // Internal identity is overwritten after device authentication; client-supplied values are ignored.
  headers.set("x-v3-device-id", device.device_id);
  headers.set("x-v3-pool-worker", workerName);
  const id = env.POOL_RELAY.idFromName(device.device_id);
  return env.POOL_RELAY.get(id).fetch(new Request(request, { headers }));
}

async function enforceDeviceRateLimit(env, device, route, limit, windowMs = 60000) {
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const row = await env.DB.prepare(
    "INSERT INTO v3_device_rate_limits (device_id, route, window_start, request_count) VALUES (?, ?, ?, 1) " +
    "ON CONFLICT(device_id, route) DO UPDATE SET " +
    "request_count = CASE WHEN excluded.window_start > window_start THEN 1 ELSE request_count + 1 END, " +
    "window_start = MAX(window_start, excluded.window_start) RETURNING request_count"
  ).bind(device.device_id, route, windowStart).first();
  const count = Number(row?.request_count);
  if (!Number.isSafeInteger(count) || count < 1) throw new Error("Device rate-limit counter returned an invalid result");
  if (count > limit) {
    const retryAfter = Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
    return json({ ok: false, error: "Device request rate limit exceeded", retryAfterSeconds: retryAfter },
      429, { "retry-after": String(retryAfter) });
  }
  return null;
}

async function handle(request, env, ctx) {
  const url = new URL(request.url);
  if (url.pathname === "/healthz" && request.method === "GET") return json({ ok: true, service: "mini-miner-v3-worker" });
  if (url.pathname === "/api/v3/admin/login" && request.method === "POST") return ownerLogin(request, env);
  if (request.method === "OPTIONS") {
    const headers = corsHeaders(request, env);
    return new Response(null, { status: 204, headers });
  }
  if (url.pathname === "/api/v3/admin/work/start" && request.method === "POST") return startWork(request, env);
  if (url.pathname === "/api/v3/admin/work/stop" && request.method === "POST") return stopWork(request, env);
  if (url.pathname === "/api/v3/admin/work/status" && request.method === "GET") return workStatus(request, env);
  if (url.pathname === "/api/v3/admin/pool/status" && request.method === "GET") return poolRelayStatus(request, env);
  if (url.pathname === "/api/v3/admin/pool/diagnostic" && request.method === "GET") return poolNetworkDiagnostic(request, env);
  if (url.pathname === "/api/v3/admin/devices" && request.method === "GET") return approvedDeviceInventory(request, env);
  if (url.pathname.startsWith("/api/v3/admin/devices/") || url.pathname === "/api/v3/admin/devices") {
    if (request.method !== "POST") return fail("Method not allowed", 405);
    return adminDevices(request, env, url.pathname);
  }
  if (url.pathname === "/api/v3/device/pool/socket") {
    let credentials;
    try { credentials = parseV3PoolWebSocketCredentials(request.headers.get("sec-websocket-protocol")); }
    catch { return fail("Invalid V3 pool WebSocket authentication", 401); }
    const device = await authenticateDevice(request, env, credentials);
    if (!device) return fail("Invalid or revoked device credential", 401);
    const limited = await enforceDeviceRateLimit(env, device, "pool_socket", 4);
    if (limited) return limited;
    return openPoolSocket(request, env, device);
  }
  if (url.pathname.startsWith("/api/v3/device/")) {
    const device = await authenticateDevice(request, env);
    if (!device) return fail("Invalid or revoked device credential", 401);
    const deviceRoutes = {
      "/api/v3/device/work": { method: "GET", key: "work", limit: 120 },
      "/api/v3/device/profile": { method: "POST", key: "profile", limit: 30 },
      "/api/v3/device/pool/config": { method: "GET", key: "pool_config", limit: 30 },
      "/api/v3/device/lease": { method: "POST", key: "lease", limit: 60 },
      "/api/v3/device/lease/complete": { method: "POST", key: "complete", limit: 60 },
      "/api/v3/device/candidate": { method: "POST", key: "candidate", limit: 10 }
    };
    const route = deviceRoutes[url.pathname];
    if (!route) return fail("Not found", 404);
    if (request.method !== route.method) return fail("Method not allowed", 405);
    const limited = await enforceDeviceRateLimit(env, device, route.key, route.limit);
    if (limited) return limited;
    if (route.key === "work") return getWorkForDevice(env);
    if (route.key === "profile") return updateDeviceProfile(request, env, device);
    if (route.key === "pool_config") return getDevicePoolConfig(env);
    if (route.key === "lease") return leaseForDevice(request, env, device);
    if (route.key === "complete") return completeLeaseForDevice(request, env, device);
    if (route.key === "candidate") return submitCandidate(request, env, device);
  }
  return fail("Not found", 404);
}

export { DurableNonceCoordinator, V3TemplateService, V3PoolRelaySession, DurableNonceCoordinatorV2, V3TemplateServiceV2, V3PoolRelaySessionV2 };
export default {
  async fetch(request, env, ctx) {
    let allowedHeaders = {};
    try {
      allowedHeaders = corsHeaders(request, env);
      const response = await handle(request, env, ctx);
      if (response.status === 101 || !Object.keys(allowedHeaders).length) return response;
      const merged = new Headers(response.headers);
      for (const [key, value] of Object.entries(allowedHeaders)) merged.set(key, value);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers: merged });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      console.error(JSON.stringify({
        message: "Mini Miner V3 request failed",
        path: new URL(request.url).pathname,
        status,
        error: error instanceof Error ? error.message : String(error)
      }));
      const response = fail(status >= 500 ? "Internal server error" : (error.message || "Request failed"), status);
      if (!Object.keys(allowedHeaders).length) return response;
      const merged = new Headers(response.headers);
      for (const [key, value] of Object.entries(allowedHeaders)) merged.set(key, value);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers: merged });
    }
  }
};
