CREATE TABLE mfa_factors (
  member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  factor_id TEXT NOT NULL UNIQUE,
  secret TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 0,
  enrollment_session TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  last_step INTEGER NOT NULL DEFAULT -1,
  proof_nonce TEXT
);
CREATE TABLE mfa_recovery_codes (
  factor_id TEXT NOT NULL REFERENCES mfa_factors(factor_id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_nonce TEXT,
  PRIMARY KEY(factor_id,code_hash)
);
CREATE TABLE mfa_challenges (
  challenge_hash TEXT PRIMARY KEY,
  factor_id TEXT NOT NULL REFERENCES mfa_factors(factor_id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_nonce TEXT
);
CREATE INDEX mfa_challenge_expiry ON mfa_challenges(expires_at);
CREATE INDEX mfa_challenge_factor ON mfa_challenges(factor_id);
