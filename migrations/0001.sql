CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS households (
  member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0,
  snapshot TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS request_windows (
  scope TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY(scope,window_start)
);
CREATE INDEX IF NOT EXISTS request_window_age ON request_windows(window_start);
