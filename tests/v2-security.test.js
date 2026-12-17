import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../v2/worker/src/index.js", import.meta.url), "utf8");
const schema = readFileSync(new URL("../v2/worker/schema.sql", import.meta.url), "utf8");

test("owner logout invalidates the server-side session", () => {
  assert.match(worker, /p===\"\/api\/logout\"&&r\.method===\"POST\"/);
  assert.match(worker, /DELETE FROM sessions WHERE token_hash=\?/);
});

test("owner login has IP and email throttles and avoids unknown-user timing shortcut", () => {
  assert.match(worker, /INSERT INTO auth_limits/);
  assert.match(worker, /attempts\.get\(emailKey\)\|\|0\)>10/);
  assert.match(worker, /attempts\.get\(ipKey\)\|\|0\)>30/);
  assert.match(worker, /x\?\.password_salt\|\|\"mini-miner-v2-invalid-salt\"/);
});

test("enrollment enforces the fleet cap transactionally", () => {
  assert.match(worker, /status IN \('pending','active'\)\)<100/);
  assert.match(worker, /EXISTS\(SELECT 1 FROM devices WHERE id=\?\)/);
});

test("device credentials are accepted only for active devices", () => {
  assert.match(worker, /device_token_hash=\? AND status='active'/);
});

test("D1 schema includes persistent login rate-limit buckets", () => {
  assert.match(schema, /CREATE TABLE auth_limits \(bucket TEXT PRIMARY KEY, window_started INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0\)/);
});

test("Stratum relay requires a one-time hashed device ticket", () => {
  assert.match(worker, /UPDATE relay_tickets SET used_at=\? WHERE ticket_hash=\? AND used_at IS NULL AND expires_at>\? RETURNING device_id/);
  assert.match(worker, /RELAY_SESSIONS\.idFromName\(claim\.device_id\)/);
});

test("relay enforces central payout and records pool-confirmed share outcomes", () => {
  assert.match(worker, /message\.params=\[session\.payoutAddress,\"x\"\]/);
  assert.match(worker, /verification_source,request_id,job_id,nonce/);
  assert.match(worker, /'pool-response'/);
});

test("owner device revocation closes its active relay session", () => {
  assert.match(worker, /device_revoked/);
  assert.match(worker, /https:\/\/relay\.internal\/revoke/);
});

test("owner payout settings are authenticated and validated", () => {
  assert.match(worker, /p===\"\/api\/config\"&&r\.method===\"POST\"/);
  assert.match(worker, /Bitcoin mainnet address/);
});

test("V2 device page requires device verification, GPU validation and explicit start", () => {
  const page = readFileSync(new URL("../v2/worker/src/device-page.js", import.meta.url), "utf8");
  assert.match(page, /\/api\/device\/ticket/);
  assert.match(page, /\/api\/device\/revoke/);
  assert.match(page, /Run GPU self-test/);
  assert.match(page, /Start mining/);
  assert.match(page, /sessionStorage\.setItem\(KEY,credential\)/);
  assert.match(page, /document\.hidden&&running/);
});

test("participants can revoke their own active or pending credential", () => {
  assert.match(worker, /p===\"\/api\/device\/revoke\"&&r\.method===\"POST\"/);
  assert.match(worker, /device_self_revoked/);
});

test("relay closes sessions when the payout configuration changes", () => {
  assert.match(worker, /row\.payout!==session\.payoutAddress/);
});

test("device telemetry samples are throttled to five-minute intervals", () => {
  assert.match(worker, /created_at>datetime\('now','-5 minutes'\)/);
});

test("device verification distinguishes pending approval from revoked credentials", () => {
  assert.match(worker, /p===\"\/api\/device\/verify\"&&r\.method===\"POST\"/);
  assert.match(worker, /Device is pending owner approval/);
  assert.match(worker, /status:\"pending\"/);
});

test("pending device credentials are retained for later approval retry", () => {
  const page = readFileSync(new URL("../v2/worker/src/device-page.js", import.meta.url), "utf8");
  assert.match(page, /e\.message\.includes\("pending owner approval"\)/);
});
