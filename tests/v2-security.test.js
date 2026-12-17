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
