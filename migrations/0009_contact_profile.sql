CREATE TABLE IF NOT EXISTS contact_profiles (
  member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  encrypted_profile TEXT
);
