import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync("v3/worker/wrangler.jsonc", "utf8"));
const schema = readFileSync("v3/worker/schema.sql", "utf8");
const migration = readFileSync("v3/worker/migrations/0001_v3_core.sql", "utf8");
const poolStatsMigration = readFileSync("v3/worker/migrations/0002_v3_pool_share_stats.sql", "utf8");

assert.equal(config.name, "mini-miner-v3-worker");
assert.equal(config.main, "index.js");
const workerSource = readFileSync("v3/worker/index.js", "utf8");
assert.match(workerSource, /api\/v3\/device\/pool\/socket/);
const poolRelaySource = readFileSync("v3/worker/pool-relay-socket.js", "utf8");
assert.match(poolRelaySource, /env\?\.POOL_HOST/);
assert.match(poolRelaySource, /env\?\.POOL_PORT/);
assert.match(poolRelaySource, /env\?\.POOL_TLS === "true"/);
assert.match(poolRelaySource, /secureTransport: "on"/);
assert.equal(config.vars?.POOL_HOST, "public-pool.io");
assert.equal(config.vars?.POOL_PORT, "14333");
assert.equal(config.vars?.POOL_TLS, "true");
const poolPolicySource = readFileSync("v3/pool/stratum-relay-policy.js", "utf8");
assert.match(poolPolicySource, /rewritePoolRelayRequest/);
assert.match(workerSource, /response.status === 101/);
const poolRelaySessionSource = readFileSync("v3/worker/pool-relay-session.js", "utf8");
assert.match(poolRelaySessionSource, /rewritePoolRelayRequest/);
assert.match(poolRelaySessionSource, /ROTATE_AFTER_MS = 14 \* 60 \* 1000/);
assert.ok(poolRelaySessionSource.includes("new PoolRelayFrameLimiter()"));
assert.ok(poolRelaySessionSource.includes("recordPoolSharePending"));
assert.ok(poolRelaySessionSource.includes("recordPoolShareOutcome"));
assert.ok(poolRelaySessionSource.includes("markPendingPoolSharesUnknown"));
assert.ok(workerSource.includes("acceptedShares"));
assert.ok(poolStatsMigration.includes("pending_shares INTEGER NOT NULL DEFAULT 0"));
assert.match(poolPolicySource, /maxRequestsPerMinute = 120/);
assert.match(poolPolicySource, /maxPendingFrames = 64/);
assert.ok(poolRelaySessionSource.includes("async alarm()"));
assert.ok(workerSource.includes("POOL_RELAY.idFromName"));
const deviceSource = readFileSync("v3/device/client.js", "utf8");
assert.match(deviceSource, /Stop Deep Core block-template mining before starting Public Pool mode/);
assert.match(deviceSource, /Stop Public Pool mining before starting Deep Core block-template mode/);
assert.match(deviceSource, /state.poolAutoReconnect=true/);
assert.match(deviceSource, /state.poolWasMining/);
assert.match(deviceSource, /poolReconnectAttempts>=8/);
const adminSource = readFileSync("v3/admin/client.js", "utf8");
const adminHtml = readFileSync("v3/admin/index.html", "utf8");
assert.ok(workerSource.includes("/api/v3/admin/pool/status"));
assert.ok(workerSource.includes("/api/v3/admin/pool/diagnostic"));
assert.ok(poolRelaySessionSource.includes("/diagnostic"));
assert.ok(adminSource.includes("/api/v3/admin/pool/status"));
assert.ok(adminHtml.includes('id="poolStatus"'));
assert.ok(adminHtml.includes('id="poolResult"'));
const poolSessionSource = readFileSync("v3/pool/pool-mining-session.js", "utf8");
assert.match(poolSessionSource, /maxHeaderPrefixes = 10000/);
assert.match(poolSessionSource, /refusing to reuse a nonce prefix/);
assert.equal(config.compatibility_date, "2026-12-14");
assert.equal(config.d1_databases?.length, 1);
assert.equal(config.d1_databases[0].binding, "DB");
assert.match(config.d1_databases[0].database_id, /^[0-9a-f-]{36}$/i);
assert.equal(config.d1_databases[0].migrations_dir, "migrations");
assert.equal(config.vars?.V3_ALLOWED_ORIGIN, "https://mini-miner-v3-ui.pages.dev", "Worker CORS origin must match the isolated V3 Pages UI");
assert.deepEqual(config.durable_objects.bindings.map(binding => binding.class_name), ["DurableNonceCoordinatorV2", "V3TemplateServiceV2", "V3PoolRelaySessionV2"]);
assert.deepEqual(config.migrations[0].new_sqlite_classes, ["DurableNonceCoordinatorV2", "V3TemplateServiceV2", "V3PoolRelaySessionV2"]);
assert.equal(config.vars?.POOL_HOST, "public-pool.io");
assert.equal(config.vars?.POOL_PORT, "14333");
assert.equal(config.vars?.POOL_TLS, "true");
assert.equal(schema, migration.trimEnd() + "\n\n" + poolStatsMigration, "Readable V3 schema must equal the ordered D1 migrations");
assert.match(poolStatsMigration, /CREATE TABLE IF NOT EXISTS v3_pool_device_stats/);
assert.match(config.d1_databases[0].database_id,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  "Configure a valid Cloudflare D1 database UUID before provisioning or deployment");
assert.notEqual(config.d1_databases[0].database_id, "00000000-0000-0000-0000-000000000000",
  "Replace the non-deployable placeholder before provisioning or deployment");
for (const forbidden of ["V3_ADMIN_TOKEN", "COORDINATOR_TOKEN", "BITCOIN_RPC_USERNAME", "BITCOIN_RPC_PASSWORD", "BITCOIN_RPC_URL"]) {
  assert.equal(Object.hasOwn(config.vars || {}, forbidden), false, forbidden + " must be a Worker secret, not a source-controlled variable");
}
console.log("V3 Worker config/schema checks passed (D1 binding uses a provisioned database UUID).");
