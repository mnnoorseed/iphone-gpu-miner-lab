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
