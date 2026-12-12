CREATE TABLE bank_feeds (
  owner_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK(source IN ('sample','plaid')),
  link_key TEXT NOT NULL,
  cursor TEXT,
  as_of TEXT,
  stamp TEXT NOT NULL,
  history_status TEXT,
  provider_updated_at TEXT,
  PRIMARY KEY(owner_id,source)
);

CREATE TABLE bank_transactions (
  owner_id TEXT NOT NULL, source TEXT NOT NULL, transaction_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY(owner_id,source,transaction_id),
  FOREIGN KEY(owner_id,source) REFERENCES bank_feeds(owner_id,source) ON DELETE CASCADE
);
CREATE TABLE bank_match_choices (
  owner_id TEXT NOT NULL, source TEXT NOT NULL, transaction_id TEXT NOT NULL, bill_id TEXT NOT NULL,
  PRIMARY KEY(owner_id,source,transaction_id),
  FOREIGN KEY(owner_id,source) REFERENCES bank_feeds(owner_id,source) ON DELETE CASCADE
);
CREATE TABLE bank_sample_events (
  owner_id TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'sample', event_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
  PRIMARY KEY(owner_id,source,event_id),
  FOREIGN KEY(owner_id,source) REFERENCES bank_feeds(owner_id,source) ON DELETE CASCADE
);

CREATE TRIGGER bank_purge_on_revoke AFTER UPDATE ON plaid_sandbox_connections
WHEN NEW.revoking=1 OR (OLD.item_id IS NOT NULL AND OLD.item_id IS NOT NEW.item_id)
BEGIN
  DELETE FROM bank_feeds WHERE owner_id=NEW.owner_id AND source='plaid';
END;
CREATE TRIGGER bank_purge_on_sample_pause AFTER UPDATE OF snapshot ON households
WHEN json_extract(OLD.snapshot,'$.connection.enabled')=1 AND
  COALESCE(json_extract(NEW.snapshot,'$.connection.enabled'),0)<>1
BEGIN
  DELETE FROM bank_feeds WHERE owner_id=NEW.member_id AND source='sample';
END;
CREATE TRIGGER bank_purge_on_selection_change AFTER UPDATE OF snapshot ON households
WHEN json_extract(NEW.snapshot,'$.planning.source') IS NOT json_extract(OLD.snapshot,'$.planning.source')
  OR json_extract(NEW.snapshot,'$.planning.primaryAccountId') IS NOT json_extract(OLD.snapshot,'$.planning.primaryAccountId')
  OR json_extract(NEW.snapshot,'$.planning.savingsAccountIds') IS NOT json_extract(OLD.snapshot,'$.planning.savingsAccountIds')
BEGIN
  DELETE FROM bank_feeds WHERE owner_id=NEW.member_id AND source='plaid';
END;
