CREATE TABLE IF NOT EXISTS billing_members (
  member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  customer_id TEXT UNIQUE,
  checkout_key TEXT,
  checkout_until INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  access_until INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS billing_events (
  event_id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL
);
