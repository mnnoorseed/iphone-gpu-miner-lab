-- Mini Miner V3 isolated persistence schema.
-- Apply only to a new V3 D1 database; do not apply to V1 or V2 databases.
CREATE TABLE IF NOT EXISTS v3_devices (
  device_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  credential_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
  max_batch_size INTEGER NOT NULL DEFAULT 0 CHECK (max_batch_size >= 0 AND max_batch_size <= 4294967296),
  backend TEXT NOT NULL DEFAULT 'webgl2' CHECK (backend IN ('webgl2', 'native-arm64', 'cpu')),
  hardware_concurrency INTEGER,
  measured_hps REAL,
  ema_hps REAL,
  thermal_state TEXT NOT NULL DEFAULT 'unknown' CHECK (thermal_state IN ('unknown', 'nominal', 'fair', 'serious', 'critical')),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  last_lease_at INTEGER
);

CREATE INDEX IF NOT EXISTS v3_devices_owner_status
  ON v3_devices(owner_id, status);

CREATE TABLE IF NOT EXISTS v3_device_rate_limits (
  device_id TEXT NOT NULL REFERENCES v3_devices(device_id) ON DELETE CASCADE,
  route TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count >= 0),
  PRIMARY KEY (device_id, route)
);

CREATE TABLE IF NOT EXISTS v3_work_templates (
  work_id TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  fingerprint TEXT,
  longpollid TEXT,
  template_json TEXT NOT NULL,
  coinbase_options_json TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL,
  invalidated_at INTEGER
);

CREATE INDEX IF NOT EXISTS v3_work_templates_active
  ON v3_work_templates(active, created_at);

CREATE TABLE IF NOT EXISTS v3_nonce_leases (
  lease_id TEXT PRIMARY KEY,
  client_request_id TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  work_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  device_id TEXT NOT NULL REFERENCES v3_devices(device_id),
  start_nonce INTEGER NOT NULL,
  end_exclusive INTEGER NOT NULL,
  batch_size INTEGER NOT NULL,
  issued_at INTEGER NOT NULL,
  completed_at INTEGER,
  CHECK (start_nonce >= 0 AND end_exclusive > start_nonce AND end_exclusive <= 4294967296),
  CHECK (batch_size = end_exclusive - start_nonce),
  UNIQUE(device_id, work_id, generation, client_request_id)
);

CREATE INDEX IF NOT EXISTS v3_nonce_leases_device_work
  ON v3_nonce_leases(device_id, work_id, generation);

CREATE TABLE IF NOT EXISTS v3_pool_device_stats (
  device_id TEXT PRIMARY KEY REFERENCES v3_devices(device_id) ON DELETE CASCADE,
  accepted_shares INTEGER NOT NULL DEFAULT 0 CHECK (accepted_shares >= 0),
  rejected_shares INTEGER NOT NULL DEFAULT 0 CHECK (rejected_shares >= 0),
  unknown_shares INTEGER NOT NULL DEFAULT 0 CHECK (unknown_shares >= 0),
  pending_shares INTEGER NOT NULL DEFAULT 0 CHECK (pending_shares >= 0),
  last_share_at INTEGER,
  last_share_status TEXT CHECK (last_share_status IS NULL OR last_share_status IN ('accepted', 'rejected', 'unknown', 'pending')),
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS v3_pool_device_stats_updated_idx
  ON v3_pool_device_stats(updated_at);
