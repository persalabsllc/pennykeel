CREATE TABLE IF NOT EXISTS agent_schedule (
  member_id TEXT PRIMARY KEY REFERENCES households(member_id) ON DELETE CASCADE,
  next_due_ms INTEGER NOT NULL DEFAULT 0,
  lease_id TEXT,
  failures INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS agent_schedule_due ON agent_schedule(next_due_ms, member_id);

-- An active grant and an active funding connection are both required for background runs.
CREATE TRIGGER agent_schedule_on_create AFTER INSERT ON households
WHEN json_extract(NEW.snapshot, '$.mandate.enabled') = 1
  AND json_extract(NEW.snapshot, '$.connection.enabled') = 1
BEGIN
  INSERT OR IGNORE INTO agent_schedule(member_id) VALUES (NEW.member_id);
END;

CREATE TRIGGER agent_schedule_on_enable AFTER UPDATE OF snapshot ON households
WHEN json_extract(NEW.snapshot, '$.mandate.enabled') = 1
  AND json_extract(NEW.snapshot, '$.connection.enabled') = 1
  AND NOT (
    COALESCE(json_extract(OLD.snapshot, '$.mandate.enabled'), 0) = 1 AND
    COALESCE(json_extract(OLD.snapshot, '$.connection.enabled'), 0) = 1
  )
BEGIN
  INSERT OR IGNORE INTO agent_schedule(member_id) VALUES (NEW.member_id);
END;

CREATE TRIGGER agent_schedule_on_disable AFTER UPDATE OF snapshot ON households
WHEN COALESCE(json_extract(NEW.snapshot, '$.mandate.enabled'), 0) <> 1
  OR COALESCE(json_extract(NEW.snapshot, '$.connection.enabled'), 0) <> 1
BEGIN
  DELETE FROM agent_schedule WHERE member_id = NEW.member_id;
END;

-- Install on an existing pilot database as well as fresh installations.
INSERT OR IGNORE INTO agent_schedule(member_id)
SELECT member_id FROM households
WHERE json_extract(snapshot, '$.mandate.enabled') = 1
  AND json_extract(snapshot, '$.connection.enabled') = 1;
