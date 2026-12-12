CREATE TABLE plaid_sandbox_connections (
  owner_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  provider_user TEXT,
  link_expires INTEGER,
  item_id TEXT UNIQUE,
  token_box TEXT,
  institution TEXT,
  snapshot TEXT,
  observed_at TEXT,
  revoking INTEGER NOT NULL DEFAULT 0,
  lock_id TEXT,
  lock_until INTEGER NOT NULL DEFAULT 0
);
