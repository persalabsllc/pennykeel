CREATE TABLE IF NOT EXISTS credit_monitors (
  member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  enrollment_id TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  consent_at TEXT NOT NULL,
  alerts_enabled INTEGER NOT NULL CHECK(alerts_enabled IN (0,1)),
  updated_version INTEGER NOT NULL DEFAULT 0,
  demo_advanced INTEGER NOT NULL DEFAULT 0 CHECK(demo_advanced IN (0,1)),
  projection TEXT NOT NULL,
  last_checked_at TEXT NOT NULL,
  next_check_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS credit_monitors_due ON credit_monitors(next_check_at,member_id);
